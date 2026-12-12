/* Student-only encrypted device outbox. A queued QR is not proof of presence.
 * No password, PIN, cookie, bearer token or private dashboard data is stored. */
(()=>{'use strict';
 const DB='attendigo-student-class-outbox-v1',MARKER='attendigo.studentQrCapture',MAX=50,encoder=new TextEncoder(),decoder=new TextDecoder();
 let owner=null,syncing=false,prepared=false,retryTimer=null,retryAttempt=0,nextRetryAt=0;
 const guard=window.AttendigoOfflineAccount;
 const allowed=o=>!!guard?.matches('STUDENT',o?.schoolId,o?.accountId);
 const scope=u=>u?.role==='STUDENT'&&!u.mustChangePassword&&u.schoolId&&u.studentAccountId?{schoolId:String(u.schoolId),accountId:String(u.studentAccountId)}:null;
 const same=(a,b)=>!!a&&!!b&&a.schoolId===b.schoolId&&a.accountId===b.accountId;
 const ownerId=o=>o.schoolId+':'+o.accountId;
 function open(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB,1);req.onupgradeneeded=()=>{const db=req.result;const scans=db.createObjectStore('scans',{keyPath:'id'});scans.createIndex('owner','owner');db.createObjectStore('keys',{keyPath:'id'});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
 async function tx(name,mode,fn){const db=await open();try{return await new Promise((resolve,reject)=>{const t=db.transaction(name,mode),st=t.objectStore(name);let value;t.oncomplete=()=>resolve(value);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error||Error('Storage aborted'));try{const req=fn(st,t);if(req)req.onsuccess=()=>{value=req.result;};}catch(e){t.abort();reject(e);}});}finally{db.close();}}
 async function key(id){let row=await tx('keys','readonly',st=>st.get(id));if(row)return row.key;
  const candidate=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  try{await tx('keys','readwrite',st=>st.add({id,key:candidate}));return candidate;}
  catch(e){row=await tx('keys','readonly',st=>st.get(id));if(row)return row.key;throw e;}
 }
 const list=o=>tx('scans','readonly',st=>st.index('owner').getAll(ownerId(o)));
 const save=row=>tx('scans','readwrite',st=>st.put(row));
 const remove=id=>tx('scans','readwrite',st=>st.delete(id));
 const temporaryFailure=r=>r.status===408||r.status===425||r.status===429||r.status>=500;
 async function request(url,options){
  const controller=typeof AbortController==='function'?new AbortController():null;
  const timer=controller?setTimeout(()=>controller.abort(),12000):null;
  try{return await fetch(url,{...options,...(controller?{signal:controller.signal}:{})});}
  finally{if(timer!==null)clearTimeout(timer);}
 }
 function clearRetry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}nextRetryAt=0;}
 function retryLater(o){
  if(retryTimer!==null||retryAttempt>=6||!same(o,owner)||!allowed(o)||navigator.onLine===false||typeof setTimeout!=='function')return;
  const delay=Math.min(60000,2500*2**retryAttempt++);nextRetryAt=Date.now()+delay;
  retryTimer=setTimeout(()=>{retryTimer=null;nextRetryAt=0;void sync();},delay);
 }
 async function verify(){const res=await request('/api/auth/me',{credentials:'same-origin',cache:'no-store'});if([401,403,428].includes(res.status)){guard?.clear();disable();return null;}if(!res.ok)throw Error('Session verification unavailable');const d=await res.json();guard?.record(d.user,d.expiresAt);return scope(d.user);}
 async function enable(user,expiresAt){
  const next=scope(user);if(!next)return false;
  guard?.record(user,expiresAt);if(!allowed(next))return false;
  if(!same(next,owner)){clearRetry();retryAttempt=0;}
  owner=next;prepared=true;try{const end=Date.parse(expiresAt||'');sessionStorage.setItem(MARKER,JSON.stringify({...next,until:Math.min(Date.now()+12*60*60*1000,Number.isFinite(end)?end:Infinity)}));}catch{}
  void render().catch(()=>{});void sync().catch(()=>{});return true;
 }
 async function enableForVerifiedClaims(claims){
  const current=await window.AttendigoOfflineAuthorizationStore?.authorize?.('STUDENT');
  if(!current||current.role!=='STUDENT'||current.schoolId!==claims?.schoolId||current.accountId!==claims?.accountId||current.epoch!==claims?.epoch)return false;
  return enable({role:'STUDENT',schoolId:current.schoolId,studentAccountId:current.accountId},new Date(current.expiresAt).toISOString());
 }
 function disable(){clearRetry();retryAttempt=0;owner=null;prepared=false;try{sessionStorage.removeItem(MARKER);}catch{}}
 function restoreCapture(){try{const marker=JSON.parse(sessionStorage.getItem(MARKER)||'null');if(!marker?.schoolId||!marker.accountId||marker.until<Date.now()||!allowed(marker))return false;owner={schoolId:marker.schoolId,accountId:marker.accountId};prepared=true;return true;}catch{return false;}}
 async function enqueue(qr){
  if(!prepared||!owner||!allowed(owner))throw Error('Open the Student Portal online first.');
  if((qr.expectedStudentAccountId&&String(qr.expectedStudentAccountId)!==owner.accountId)||(qr.expectedSchoolId&&String(qr.expectedSchoolId)!==owner.schoolId))throw Error('Student account changed. Reopen your Student Portal and scan again.');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(qr.sessionId||'')||!/^[a-f0-9]{64}$/i.test(qr.token||''))throw Error('Invalid QR.');
  // Reserve within one read/write transaction, including legacy mixed-case IDs.
  // Never replace the first encrypted capture, its timestamp or review status.
  const o=owner,sessionId=qr.sessionId.toLowerCase(),id=ownerId(o)+':'+sessionId,createdAt=Date.now();
  const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(id)},await key(ownerId(o)),encoder.encode(JSON.stringify({sessionId,token:qr.token})));
  let failure;
  try{
   await tx('scans','readwrite',(store,transaction)=>{
    const request=store.index('owner').getAll(ownerId(o));
    request.onsuccess=()=>{
     if(!same(o,owner)||!allowed(o))failure=Error('Student account changed. Scan again.');
     else if(request.result.some(row=>row.sessionId?.toLowerCase()===sessionId))failure=Object.assign(Error('This class already has a saved scan on this device. Check the attendance queue.'),{code:'ALREADY_SAVED'});
     else if(request.result.length>=MAX)failure=Error('Offline queue is full. Reconnect or ask your teacher.');
     if(failure){transaction.abort();return;}
     store.add({id,owner:ownerId(o),sessionId,iv:Array.from(iv),cipher:Array.from(new Uint8Array(cipher)),createdAt,state:'PENDING'});
    };
   });
  }catch(error){throw failure||error;}
  void render().catch(()=>{});
  return id;
 }
 async function decrypt(row){const saved=await tx('keys','readonly',st=>st.get(row.owner));if(!saved)throw Error('Device key unavailable');const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(row.iv),additionalData:encoder.encode(row.id)},saved.key,new Uint8Array(row.cipher));return JSON.parse(decoder.decode(data));}
 async function render(){
  const status=document.getElementById('studentQrQueueStatus'),items=document.getElementById('studentQrQueueItems');if(!status||!items||!owner||!allowed(owner))return;
  const o=owner;let rows,unified=[],claims;
  try{
   rows=await list(o);
   claims=await window.AttendigoOfflineAuthorizationStore?.authorize?.('STUDENT');
   if(claims&&String(claims.schoolId)===o.schoolId&&String(claims.accountId)===o.accountId&&window.AttendigoOffline?.listForVerifiedClaims){
    const queued=await window.AttendigoOffline.listForVerifiedClaims(claims);
    unified=(queued.items||[]).filter(x=>x.type==='STUDENT_OFFLINE_QR');
   }
  }catch{
   if(same(o,owner)&&allowed(o)){status.textContent='Saved scans could not be read. Retry without clearing browser data.';for(const id of ['studentQrPendingCount','studentQrReviewCount']){const el=document.getElementById(id);if(el)el.textContent='—';}}
   return;
  }
  if(!same(o,owner)||!allowed(o))return;
  rows=rows.concat(unified.map(x=>({...x,state:x.status,unified:true})));
  const pending=rows.filter(x=>x.state==='PENDING').length,review=rows.length-pending;

  const pendingCount=document.getElementById('studentQrPendingCount'),reviewCount=document.getElementById('studentQrReviewCount');if(pendingCount)pendingCount.textContent=String(pending);if(reviewCount)reviewCount.textContent=String(review);
  status.textContent=pendingCount&&reviewCount?'Pending scans are not official attendance.':pending+' waiting to sync · '+review+' need teacher review. Pending scans are not official attendance.';
  items.replaceChildren();
  for(const row of rows.filter(x=>x.state==='REVIEW')){
   const item=document.createElement('li');item.textContent=new Date(row.createdAt).toLocaleString()+' (device time) — '+row.reason+' Show your teacher; use the existing manual class register.';
   const dismiss=document.createElement('button');dismiss.type='button';dismiss.textContent='Dismiss after teacher review';dismiss.addEventListener('click',async()=>{if(!same(o,owner)||!allowed(o))return;if(row.unified){const current=await window.AttendigoOfflineAuthorizationStore?.authorize?.('STUDENT');if(!current||current.schoolId!==claims.schoolId||current.accountId!==claims.accountId)return;await window.AttendigoOffline.cancelForVerifiedClaims(current,row.id);}else await remove(row.id);await render();});item.append(' ',dismiss);items.append(item);
  }
 }
 async function sync(){
  if(syncing||!owner||!allowed(owner)||navigator.onLine===false||Date.now()<nextRetryAt)return;syncing=true;const o=owner;let retryPending=false;
  try{
   const verified=await verify();if(!same(o,verified)||!same(o,owner))return;
   for(const row of (await list(o)).sort((a,b)=>a.createdAt-b.createdAt)){
    if(!same(o,owner)||!allowed(o))break;
    const expectedStudentAccountId=o.accountId,expectedSchoolId=o.schoolId;
    const query=new URLSearchParams({sessionId:row.sessionId,expectedStudentAccountId,expectedSchoolId});
    try{
     // Check server first: an earlier attempt or teacher check-in may have succeeded.
     const status=await request('/api/class-qr/check-in/status?'+query,{credentials:'same-origin',cache:'no-store'});
     if(!same(o,owner)||!allowed(o))break;
     if(temporaryFailure(status)){retryPending=true;break;}
     if([401,403,409,428].includes(status.status))break;
     const info=await status.json().catch(()=>({}));
     if(!same(o,owner)||!allowed(o))break;
     if(status.ok&&info.recorded){await remove(row.id);window.dispatchEvent(new Event('student-class-attendance-recorded'));continue;}
     if(row.state==='REVIEW')continue;
     if(!status.ok){await save({...row,state:'REVIEW',reason:'Class could not be verified by the server.'});continue;}
     let qr;try{qr=await decrypt(row);}catch{await save({...row,state:'REVIEW',reason:'Saved QR could not be read.'});continue;}
     if(!same(o,owner)||!allowed(o))break;
     const response=await request('/api/class-qr/check-in',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({...qr,expectedStudentAccountId,expectedSchoolId})});
     const data=(await response.json().catch(()=>null))||{};
     if(!same(o,owner)||!allowed(o))break;
     const accepted=response.ok&&data.ok===true&&['PRESENT','LATE'].includes(data.status);
     const alreadyRecorded=response.status===409&&data.alreadyRecorded===true;
     if(accepted||alreadyRecorded){await remove(row.id);window.dispatchEvent(new Event('student-class-attendance-recorded'));continue;}
     // An incomplete acknowledgement leaves the original encrypted record
     // untouched. The bounded retry begins with independent server readback.
     if(temporaryFailure(response)||response.ok){retryPending=true;break;}
     if([401,428].includes(response.status)||data.code==='ACCOUNT_CHANGED'||(response.status===409&&!['FINALIZED_REGISTER','ATTENDANCE_CONFLICT'].includes(data.code)))break;
     if(response.status>=400&&response.status<500)await save({...row,state:'REVIEW',reason:response.status===410?'QR expired or class closed before synchronization.':'Server could not accept this scan.'});
     else break;
    }catch{retryPending=true;break;}
   }
  }catch{retryPending=true;}finally{syncing=false;if(retryPending)retryLater(o);else retryAttempt=0;await render().catch(()=>{});}
 }
 function resumeSync(){clearRetry();retryAttempt=0;void sync();}
 window.addEventListener('online',resumeSync);
 window.addEventListener('attendigo:connectivity-restored',resumeSync);
 window.addEventListener('attendigo-offline-status',()=>{void render();});
 window.addEventListener('student-class-attendance-recorded',()=>{void render();});
 window.addEventListener('pageshow',()=>{void sync();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void sync();});
 document.getElementById('studentQrSync')?.addEventListener('click',async()=>{const feedback=document.getElementById('studentQrSyncFeedback');clearRetry();retryAttempt=0;if(!feedback){void sync();return;}if(!owner){feedback.textContent='Sign in online to prepare this scanner.';return;}if(navigator.onLine===false){feedback.textContent='You are offline. Reconnect to sync saved scans.';return;}feedback.textContent='Checking pending scans…';await Promise.allSettled([sync(),window.AttendigoOffline?.sync?.()]);await render();feedback.textContent=retryTimer!==null?'School server unavailable. Saved scans are retained and will retry automatically.':'Sync check finished. See the queue above for remaining scans.';});
 guard?.watch(()=>{if(owner&&!allowed(owner)){disable();const items=document.getElementById('studentQrQueueItems');items?.replaceChildren();for(const id of ['studentQrPendingCount','studentQrReviewCount']){const el=document.getElementById(id);if(el)el.textContent='—';}const scan=document.getElementById('studentScanQr');if(scan)scan.disabled=true;}});
 window.StudentQrOffline={enable,enableForVerifiedClaims,disable,restoreCapture,enqueue,sync,render,ready:()=>prepared&&allowed(owner)};
})();
