/* Persistent, fail-closed offline authorization state. Isolated from attendance
 * records and legacy fallback; no access token, password or snapshot stored here.
 * Callers must supply independently authenticated online context. This module
 * is not yet connected to login, logout or dashboard rendering. */
(()=>{'use strict';
 const DB='attendigo-offline-authorization-v1', STORE='roles';
 const ROLES=new Set(['SCHOOL_ADMIN','DEPARTMENT_HEAD','PRINCIPAL','TEACHER','GATE_KEEPER','PARENT','STUDENT']);
 const roleKey=role=>{if(!ROLES.has(role))throw Error('Invalid offline role');return role;};
 const pause=ms=>typeof setTimeout==='function'?new Promise(r=>setTimeout(r,ms)):Promise.resolve();
 const isTransient=err=>{const n=String(err?.name||'');if(n==='ConstraintError'||n==='QuotaExceededError'||n==='VersionError')return false;return n==='AbortError'||n==='InvalidStateError'||n==='UnknownError'||/connection.*lost|database.*closing|transaction.*aborted|indexed database server/i.test(String(err?.message||''));};
 const open=()=>new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB,1);
  req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE,{keyPath:'role'});};
  req.onblocked=()=>reject(Object.assign(Error('Authorization storage busy in another tab'),{name:'AbortError'}));
  req.onsuccess=()=>{const db=req.result;try{db.onversionchange=()=>{try{db.close();}catch{}};}catch{}resolve(db);};
  req.onerror=()=>reject(req.error||Error('Authorization storage unavailable'));
 });
 // Read/modify/write is atomic across tabs. Async cryptography runs outside
 // transactions; generation comparisons prevent a late result undoing revocation.
 async function transact(role,mode,action){
  roleKey(role);
  for(let attempt=0;attempt<3;attempt++){
   try{
    const db=await open();
    try{return await new Promise((resolve,reject)=>{
     const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);
     let result, failure;
     tx.oncomplete=()=>resolve(result);
     tx.onabort=()=>reject(failure||tx.error||Object.assign(Error('Authorization storage aborted'),{name:'AbortError'}));
     tx.onerror=()=>reject(tx.error||Error('Authorization storage failed'));
     const req=store.get(role);
     req.onsuccess=()=>{try{result=action(req.result||null,store);}catch(error){failure=error;try{tx.abort();}catch{}}};
    });}finally{try{db.close();}catch{}}
   }catch(err){if(!isTransient(err)||attempt===2)throw err;await pause(60*(attempt+1));}
  }
 }
 const read=role=>transact(role,'readonly',row=>row);
 const generation=()=>crypto.randomUUID();
 const sameScope=(a,b)=>a&&b&&a.role===b.role&&a.schoolId===b.schoolId&&a.accountId===b.accountId&&
  Object.hasOwn(a,'departmentId')&&Object.hasOwn(b,'departmentId')&&a.departmentId===b.departmentId&&a.epoch===b.epoch;
 const validScope=(role,s)=>s?.role===role&&typeof s.schoolId==='string'&&!!s.schoolId&&
  typeof s.accountId==='string'&&!!s.accountId&&typeof s.epoch==='string'&&!!s.epoch&&
  Object.hasOwn(s,'departmentId')&&(s.departmentId===null||typeof s.departmentId==='string');
 // Call only after a successful authenticated context fetch. A new attempt
 // locks the previous role authorization; incomplete provisioning fails closed.
 async function checkpoint(role){const row=await read(role);return row?.generation??null;}
 const MAX_CLOCK_SKEW_MS=10*60*1000;
 async function begin(role,context,expectedGeneration){
  roleKey(role);
  if(!validScope(role,context?.expected)||!Number.isSafeInteger(context.serverTime)||
     !Number.isSafeInteger(context.expiresAt)||context.expiresAt<=context.serverTime||
     !context.trustedIssuer||!context.kid)throw Error('Invalid online authorization context');
  const localNow=Date.now(),clockOffsetMs=context.serverTime-localNow;
  if(Math.abs(clockOffsetMs)>MAX_CLOCK_SKEW_MS)throw Error('Device clock differs from school server time by more than 10 minutes');
  const id=generation();
  const started=await transact(role,'readwrite',(old,store)=>{
   if(expectedGeneration!==undefined&&(old?.generation??null)!==expectedGeneration)return false;
   store.put({role,generation:id,state:'PROVISIONING'});return true;
  });
  if(!started)throw Error('Offline provisioning superseded');
  const device=await window.AttendigoOfflineLeaseCrypto.createDeviceKey();
  const ok=await transact(role,'readwrite',(row,store)=>{
   if(row?.generation!==id||row.state!=='PROVISIONING')return false;
   store.put({...row,device,expected:context.expected,trustedIssuer:context.trustedIssuer,
    kid:context.kid,contextExpiresAt:context.expiresAt,serverTime:context.serverTime,clockOffsetMs});
   return true;
  });
  if(!ok)throw Error('Offline provisioning superseded');
  return {generation:id,devicePublicKey:device.publicKey};
 }
 async function complete(role,id,lease,confirmedContext){
  const row=await read(role),localNow=Date.now();
  if(row?.generation!==id||row.state!=='PROVISIONING'||!row.device||
     !sameScope(row.expected,confirmedContext?.expected)||row.kid!==confirmedContext.kid||
     !Number.isSafeInteger(confirmedContext.serverTime)||!Number.isSafeInteger(confirmedContext.expiresAt)||
     confirmedContext.serverTime<row.serverTime)return false;
  const clockOffsetMs=confirmedContext.serverTime-localNow;
  if(Math.abs(clockOffsetMs)>MAX_CLOCK_SKEW_MS)return false;
  const effectiveNow=localNow+clockOffsetMs;
  if(effectiveNow<row.serverTime||effectiveNow<confirmedContext.serverTime)return false;
  const verifier=window.AttendigoOfflineLeaseCrypto;
  if(await verifier.thumbprint(row.trustedIssuer)!==row.kid||
     await verifier.thumbprint(confirmedContext.trustedIssuer)!==row.kid)return false;
  const c=await verifier.verifyLease({lease,trustedIssuer:row.trustedIssuer,expected:row.expected,
   device:row.device,now:effectiveNow,lastObservedAt:row.serverTime});
  if(!c||c.expiresAt>confirmedContext.expiresAt||c.issuedAt<row.serverTime)return false;
  return transact(role,'readwrite',(latest,store)=>{
   const commitLocal=Date.now();
   if(latest?.generation!==id||latest.state!=='PROVISIONING')return false;
   if(commitLocal<localNow||commitLocal+clockOffsetMs>=c.expiresAt)return false;
   store.put({...latest,state:'AUTHORIZED',lease,clockOffsetMs,lastObservedAt:commitLocal});return true;
  });
 }
 async function authorize(role){
  try{
   const row=await read(role),localNow=Date.now();
   if(row?.state!=='AUTHORIZED'||!validScope(role,row.expected)||!Number.isSafeInteger(row.lastObservedAt))return null;
   const clockOffsetMs=Number.isSafeInteger(row.clockOffsetMs)&&Math.abs(row.clockOffsetMs)<=MAX_CLOCK_SKEW_MS?row.clockOffsetMs:0;
   if(localNow<row.lastObservedAt)return null;
   const c=await window.AttendigoOfflineLeaseCrypto.verifyLease({lease:row.lease,
    trustedIssuer:row.trustedIssuer,expected:row.expected,device:row.device,
    now:localNow+clockOffsetMs,lastObservedAt:row.lastObservedAt+clockOffsetMs});
   if(!c)return null;
   return await transact(role,'readwrite',(latest,store)=>{
    const currentLocal=Date.now();
    if(latest?.generation!==row.generation||latest.state!=='AUTHORIZED'||
       !Number.isSafeInteger(latest.lastObservedAt)||currentLocal<localNow||currentLocal<latest.lastObservedAt||
       currentLocal+clockOffsetMs>=c.expiresAt)return null;
    store.put({...latest,lastObservedAt:currentLocal});return c;
   });
  }catch{return null;}
 }
 async function revoke(role,expectedGeneration){
  // Never delete any attendance queue or legacy profile. Tombstone prevents
  // in-flight provisioning from restoring an authorization after sign-out.
  return transact(role,'readwrite',(row,store)=>{
   if(expectedGeneration!==undefined&&(row?.generation??null)!==expectedGeneration)return false;
   store.put({role,generation:generation(),state:'REVOKED'});return true;
  });
 }
 // The existing cookie session is browser-wide. Sign-out must invalidate every
 // role slot in one IndexedDB transaction, including incomplete provisioning.
 async function revokeAll(role='TEACHER',expectedGeneration){
  return transact(role,'readwrite',(row,store)=>{
   if(expectedGeneration!==undefined&&(row?.generation??null)!==expectedGeneration)return false;
   for(const role of ROLES)store.put({role,generation:generation(),state:'REVOKED'});
   return true;
  });
 }
 // Online account switching must not leave previous role grants accessible.
 // The current role's checkpoint prevents a stale request revoking other roles
 // after an intervening sign-out or replacement of that role.
 async function revokeOtherRoles(role,expectedGeneration){
  return transact(role,'readwrite',(row,store)=>{
   if((row?.generation??null)!==expectedGeneration)return false;
   for(const other of ROLES)if(other!==role)store.put({role:other,generation:generation(),state:'REVOKED'});
   return true;
  });
 }
 async function getDevicePublicKey(role){
  const claims=await authorize(role);
  if(!claims)return null;
  const row=await read(role);
  if(row?.state!=='AUTHORIZED'||!row.device?.publicKey)return null;
  return {...row.device.publicKey};
 }
 async function signWithDeviceKey(role,bytes){
  const claims=await authorize(role);
  if(!claims||!bytes)return null;
  const row=await read(role);
  if(row?.state!=='AUTHORIZED'||!row.device?.privateKey||row.device.privateKey.extractable)return null;
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},row.device.privateKey,bytes);
  return new Uint8Array(sig);
 }
 // Export only public proof of a specific verified capture, never the private key.
 async function signGateCapture(item){
  const role='GATE_KEEPER';
  const claims=await authorize(role);
  if(!claims||!item||!['TIME_IN','TIME_OUT'].includes(item.direction))return null;
  const row=await read(role);
  if(row?.state!=='AUTHORIZED'||!row.device?.privateKey||row.device.privateKey.extractable||!row.lease)return null;
  const capture=Date.parse(item.capturedAtDevice);
  if(!Number.isFinite(capture)||capture<claims.issuedAt||capture>=claims.expiresAt)return null;
  const bytes=new TextEncoder().encode(JSON.stringify(['attendigo:offline-gate:v1',item.eventId,item.qr,item.capturedAtDevice,item.direction,item.photoDigest]));
  const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},row.device.privateKey,bytes);
  const latest=await read(role);
  if(latest?.generation!==row.generation||latest.state!=='AUTHORIZED'||!await authorize(role))return null;
  return {lease:{payload:row.lease.payload,signature:row.lease.signature},devicePublicKey:row.device.publicKey,
   signature:btoa(String.fromCharCode(...new Uint8Array(signature))).split('+').join('-').split('/').join('_').replace(/=+$/,'')};
 }
 async function getClockOffsetMs(role){
  try{
   const row=await read(role);
   if(row?.state!=='AUTHORIZED')return 0;
   return Number.isSafeInteger(row.clockOffsetMs)&&Math.abs(row.clockOffsetMs)<=MAX_CLOCK_SKEW_MS?row.clockOffsetMs:0;
  }catch{return 0;}
 }
 // Export only public cryptographic proof of an offline Lunch QR claim; never expose the private key.
 async function signLunchClaim(role,{operationId,grantPayload,tokenPayload,capturedAtDevice}){
  if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(role))return null;
  const claims=await authorize(role);
  if(!claims||!operationId||!grantPayload||!tokenPayload||!capturedAtDevice)return null;
  const row=await read(role);
  if(row?.state!=='AUTHORIZED'||!row.device?.privateKey||row.device.privateKey.extractable||!row.lease)return null;
  const capture=Date.parse(capturedAtDevice);
  if(!Number.isFinite(capture)||capture<claims.issuedAt-60000||capture>=claims.expiresAt)return null;
  const bytes=new TextEncoder().encode(JSON.stringify(['attendigo:offline-lunch-claim:v1',String(operationId),String(grantPayload),String(tokenPayload),String(capturedAtDevice)]));
  const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},row.device.privateKey,bytes);
  const latest=await read(role);
  if(latest?.generation!==row.generation||latest.state!=='AUTHORIZED'||!await authorize(role))return null;
  return {
   lease:{payload:row.lease.payload,signature:row.lease.signature},
   devicePublicKey:row.device.publicKey,
   signature:btoa(String.fromCharCode(...new Uint8Array(signature))).split('+').join('-').split('/').join('_').replace(/=+$/,'')
  };
 }
 window.AttendigoOfflineAuthorizationStore=Object.freeze({MAX_CLOCK_SKEW_MS,checkpoint,begin,complete,authorize,revoke,revokeAll,revokeOtherRoles,getDevicePublicKey,signWithDeviceKey,signGateCapture,getClockOffsetMs,signLunchClaim});
})();