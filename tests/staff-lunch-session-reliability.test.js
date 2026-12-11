'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const source=fs.readFileSync('public/staff-lunch-checkin.js','utf8');
const id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',token='A'.repeat(43);
const response=(status,body)=>({status,ok:status>=200&&status<300,json:async()=>body});
const signedIn=()=>response(200,{user:{role:'TEACHER',displayName:'Teacher Fixture'}});
async function harness(responses,{online=true,position=null,offlineStore=null,queue=null,hash='#'+new URLSearchParams({id,token})}={}){
 const elements={},calls=[],events={},documentEvents={},replaced=[],copied=[],reloaded=[],storage=new Map();
 const get=id=>elements[id]??={hidden:true,disabled:true,value:'',dataset:{},events:{},addEventListener(type,fn){this.events[type]=fn;},focus(){},select(){}};
 const document={hidden:false,getElementById:get,addEventListener(type,fn){documentEvents[type]=fn;}};
 const navigator={onLine:online,clipboard:{writeText:async text=>{copied.push(text);}}};
 const location={hash,pathname:'/staff-lunch-checkin.html',origin:'https://attendigo.tech',reload(){reloaded.push(this.hash);}};
 const window={addEventListener(type,fn){events[type]=fn;},attendigoPreciseLocation:{collectPreciseLocation:async()=>position}};
 if(offlineStore)window.AttendigoOfflineAuthorizationStore=offlineStore;
 if(queue)window.AttendigoOffline=queue;
 const sessionStorage={setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)};
 const context={document,window,navigator,location,crypto,sessionStorage,history:{replaceState(...args){replaced.push(args);}},URLSearchParams,AbortController,setTimeout,clearTimeout,fetch:async(url,options)=>{
  calls.push({url,options});const result=responses.shift();if(result instanceof Error)throw result;
  if(typeof result==='function')return result(url,options);if(!result)throw Error('Unexpected request');return result;
 }};
 await vm.runInNewContext(source,context);
 const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
 return {elements,calls,events,documentEvents,replaced,copied,reloaded,location,navigator,window,flush,storage};
}
test('signed-in staff reuse the HttpOnly cookie without another login or premature attendance write',async()=>{
 const h=await harness([signedIn()]);
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'/api/auth/me');
 assert.equal(h.calls[0].options.credentials,'same-origin');assert.equal(h.calls[0].options.cache,'no-store');
 assert.equal(h.elements.lunchLogin.hidden,true);assert.equal(h.elements.lunchConfirm.hidden,false);
 assert.equal(h.elements.lunchConfirm.disabled,false);assert.match(h.elements.lunchName.textContent,/Teacher Fixture/);
 assert.equal(h.replaced[0][2],'/staff-lunch-checkin.html');
});
test('separate browser session offers transfer into signed-in portal with fragment-only QR',async()=>{
 const h=await harness([response(401,{})]);assert.equal(h.elements.lunchLogin.hidden,false);
 assert.equal(h.elements.lunchCopyLink.hidden,false);assert.match(h.elements.lunchStatus.textContent,/My Attendance/);
 await h.elements.lunchCopyLink.events.click();
 assert.equal(h.copied[0],'https://attendigo.tech/staff-lunch-checkin.html#'+new URLSearchParams({id,token}));
 assert.match(h.elements.lunchLogin.href,/^\/portal-login\.html#lunchId=/);
 assert.ok(!h.elements.lunchLogin.href.includes('?'));
});
test('offline and unreachable session checks never report a logout',async()=>{
 const off=await harness([],{online:false});assert.equal(off.calls.length,0);
 assert.equal(off.elements.lunchLogin.hidden,true);assert.equal(off.elements.lunchRetry.hidden,false);
 assert.match(off.elements.lunchStatus.textContent,/offline/);
 for(const result of [response(503,{}),new TypeError('network'),response(200,{})]){
  const h=await harness([result]);assert.equal(h.elements.lunchLogin.hidden,true);
  assert.equal(h.elements.lunchRetry.hidden,false);assert.equal(h.elements.lunchConfirm.hidden,true);
 }
});
test('session retry and back-forward restore keep in-memory QR and reuse the session',async()=>{
 const h=await harness([response(503,{}),signedIn(),signedIn()]);
 await h.elements.lunchRetry.events.click();assert.equal(h.elements.lunchConfirm.disabled,false);
 h.events.pageshow({persisted:true});await h.flush();
 assert.equal(h.calls.length,3);assert.equal(h.replaced.length,1);assert.equal(h.elements.lunchLogin.hidden,true);
});
test('same-tab new QR fragment reloads the public shell from completed or initially empty pages',async()=>{
 for(const initialValid of [true,false]){
  const h=await harness(initialValid?[signedIn(),response(201,{status:'VERIFIED',slot:'AM_OUT'})]:[],initialValid?{}:{hash:''});
  if(initialValid)await h.elements.lunchConfirm.events.click();
  const nextId='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',nextToken='B'.repeat(43);
  h.location.hash='#'+new URLSearchParams({id:nextId,token:nextToken});h.events.hashchange();
  assert.equal(h.reloaded.length,1);assert.equal(h.replaced.at(-1)[2],'/staff-lunch-checkin.html'+h.location.hash);
  assert.equal(h.elements.lunchConfirm.hidden,true);assert.match(h.elements.lunchStatus.textContent,/new Lunch QR/);
 }
});
test('new QR invalidates an in-flight old response and never reports the old attendance result',async()=>{
 let release;
 const h=await harness([signedIn(),()=>new Promise(resolve=>{release=resolve;})]);
 const saving=h.elements.lunchConfirm.events.click();await h.flush();
 h.location.hash='#'+new URLSearchParams({id:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',token:'B'.repeat(43)});h.events.hashchange();
 assert.equal(h.calls[1].options.signal.aborted,true);
 release(response(201,{status:'VERIFIED',slot:'AM_OUT'}));await saving;
 assert.equal(h.elements.lunchStatus.textContent,'Opening the new Lunch QR…');assert.equal(h.elements.lunchConfirm.hidden,true);
});
test('invalid replacement QR fails closed and a late GPS result cannot submit the previous QR',async()=>{
 let release;const h=await harness([signedIn()]);
 h.window.attendigoPreciseLocation.collectPreciseLocation=()=>new Promise(resolve=>{release=resolve;});
 const saving=h.elements.lunchConfirm.events.click();await h.flush();
 h.location.hash='#id=invalid&token=invalid';h.events.hashchange();
 release(null);await saving;
 assert.equal(h.reloaded.length,0);assert.equal(h.calls.length,1);assert.equal(h.elements.lunchConfirm.hidden,true);
 assert.match(h.elements.lunchStatus.textContent,/new lunch QR link is invalid/);
 assert.equal(h.replaced.at(-1)[2],'/staff-lunch-checkin.html');
});
test('successful confirmed and pending scans finish once with distinct outcomes',async()=>{
 for(const status of ['VERIFIED','PENDING_VERIFICATION']){
  const h=await harness([signedIn(),response(201,{status,slot:'AM_OUT'})]);
  await h.elements.lunchConfirm.events.click();await h.elements.lunchConfirm.events.click();
  assert.equal(h.calls.length,2);assert.equal(h.elements.lunchConfirm.hidden,true);
  assert.equal(h.elements.lunchStatus.dataset.kind,status==='VERIFIED'?'success':'info');
  assert.equal(h.calls[1].options.method,'POST');assert.equal(h.calls[1].options.credentials,'same-origin');
  assert.deepEqual(JSON.parse(h.calls[1].options.body),{challengeId:id,token,location:null});
 }
});
test('lost-response retry recognizes already recorded or already pending without repetitive errors',async()=>{
 for(const [alreadyRecorded,status] of [[true,'VERIFIED'],[false,'PENDING_VERIFICATION']]){
  const h=await harness([signedIn(),new TypeError('lost response'),response(409,{alreadyRecorded,status})]);
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchConfirm.disabled,false);
  assert.match(h.elements.lunchStatus.textContent,/may already have saved/);
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchConfirm.hidden,true);
  assert.match(h.elements.lunchStatus.textContent,/already/);
  assert.equal(h.elements.lunchStatus.dataset.kind,alreadyRecorded?'success':'info');
  assert.equal(h.elements.lunchLogin.hidden,true);
 }
});
test('service outage, rate limit, or malformed acknowledgement keeps retry available',async()=>{
 for(const status of [503,429,200]){
  const h=await harness([signedIn(),response(status,{}),response(201,{status:'VERIFIED',slot:'AM_OUT'})]);
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchConfirm.disabled,false);
  assert.notEqual(h.elements.lunchStatus.dataset.kind,'success');assert.equal(h.elements.lunchLogin.hidden,true);
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchStatus.dataset.kind,'success');
 }
});
test('QR policy rejection and expiration do not ask an authenticated teacher to sign in',async()=>{
 for(const status of [403,410]){
  const h=await harness([signedIn(),response(status,{error:'Use a fresh department QR.'})]);
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchConfirm.hidden,true);
  assert.equal(h.elements.lunchLogin.hidden,true);assert.match(h.elements.lunchStatus.textContent,/department QR/);
 }
});
test('definitively denied QR cannot become an offline capture after disconnect or reconnect',async()=>{
 for(const status of [403,409,410,428]){
  let saves=0;
  const user={role:'TEACHER',schoolId:'school-a',userId:'staff-a'};
  const h=await harness([response(200,{user}),response(status,{error:'This scan is not permitted.'})],{
   offlineStore:preparedStore(),queue:{enqueueForVerifiedClaims:async()=>{saves++;return {committed:true};}}
  });
  await h.elements.lunchConfirm.events.click();assert.equal(h.elements.lunchConfirm.hidden,true);
  h.navigator.onLine=false;h.events.offline();await h.flush();
  assert.equal(h.elements.lunchConfirm.hidden,true);assert.match(h.elements.lunchStatus.textContent,/not permitted/);
  h.navigator.onLine=true;h.events.pageshow({persisted:true});await h.flush();
  await h.elements.lunchConfirm.events.click();assert.equal(saves,0);assert.equal(h.calls.length,2);
 }
});
test('session expiry during GPS capture rechecks auth without repeatedly submitting',async()=>{
 const h=await harness([signedIn(),response(401,{}),response(401,{})]);
 await h.elements.lunchConfirm.events.click();await h.flush();
 assert.equal(h.calls.filter(x=>x.options.method==='POST').length,1);
 assert.equal(h.elements.lunchLogin.hidden,false);assert.equal(h.elements.lunchConfirm.hidden,true);
});
test('double confirmation callback while GPS is starting submits only once',async()=>{
 let release;const h=await harness([signedIn(),response(201,{status:'VERIFIED',slot:'PM_IN'})]);
 h.window.attendigoPreciseLocation.collectPreciseLocation=()=>new Promise(resolve=>{release=resolve;});
 const first=h.elements.lunchConfirm.events.click();await h.elements.lunchConfirm.events.click();
 release(null);await first;assert.equal(h.calls.filter(x=>x.options.method==='POST').length,1);
});
test('wrong role or required password update cannot submit lunch attendance',async()=>{
 for(const user of [{role:'STUDENT'},{role:'TEACHER',mustChangePassword:true}]){
  const h=await harness([response(200,{user})]);assert.equal(h.elements.lunchConfirm.hidden,true);
  await h.elements.lunchConfirm.events.click();assert.equal(h.calls.length,1);
 }
});

function preparedStore(){
 const claims={role:'TEACHER',schoolId:'school-a',accountId:'staff-a'};
 return {authorize:async role=>role==='TEACHER'?claims:null,captureTimestamp:async()=>new Date().toISOString(),
  signLunchCapture:async()=>({lease:{payload:'lease',signature:'signature'},devicePublicKey:{x:'x'},signature:'capture-signature'})};
}
test('prepared offline capture waits for durable commit and preserves its signed payload for retry',async()=>{
 let commit,payload,attempts=0;
 const queue={enqueueForVerifiedClaims:async(claims,item)=>{attempts++;payload=item.payload;return new Promise(resolve=>{commit=resolve;});}};
 const h=await harness([],{online:false,offlineStore:preparedStore(),queue});
 assert.equal(h.elements.lunchConfirm.hidden,false);assert.match(h.elements.lunchConfirm.textContent,/Save/);
 const saving=h.elements.lunchConfirm.events.click();await h.flush();
 assert.doesNotMatch(h.elements.lunchStatus.textContent,/Saved on this device/);assert.equal(attempts,1);
 commit({committed:true});await saving;
 assert.match(h.elements.lunchStatus.textContent,/Saved on this device for review/);
 assert.match(h.elements.lunchStatus.textContent,/DTR is not confirmed/);assert.equal(h.elements.lunchStatus.dataset.kind,'info');
 assert.equal(payload.challengeId,id);assert.equal(payload.token,token);assert.equal(payload.expectedStaffUserId,'staff-a');
 assert.ok(payload.proof);assert.equal(h.calls.length,0);assert.equal(h.storage.size,0);
 await h.elements.lunchConfirm.events.click();assert.equal(attempts,1);
});
test('quota failure never reports saved and a manual retry reuses the same immutable operation',async()=>{
 const payloads=[];let fail=true;
 const queue={enqueueForVerifiedClaims:async(claims,item)=>{payloads.push(JSON.stringify(item));if(fail)throw Error('Quota exceeded');return {committed:true};}};
 const h=await harness([],{online:false,offlineStore:preparedStore(),queue});
 await h.elements.lunchConfirm.events.click();assert.match(h.elements.lunchStatus.textContent,/could not be saved/);
 assert.equal(h.elements.lunchConfirm.disabled,false);assert.equal(payloads.length,1);
 fail=false;await h.elements.lunchConfirm.events.click();assert.equal(payloads.length,2);assert.equal(payloads[0],payloads[1]);
 assert.match(h.elements.lunchStatus.textContent,/Saved on this device/);
});
test('unavailable prepared capture time cannot silently queue a raw device timestamp',async()=>{
 let signed=0,saves=0;
 const store=preparedStore();store.captureTimestamp=async()=>null;
 const sign=store.signLunchCapture;store.signLunchCapture=async item=>{signed++;return sign(item);};
 const h=await harness([],{online:false,offlineStore:store,queue:{enqueueForVerifiedClaims:async()=>{saves++;return {committed:true};}}});
 await h.elements.lunchConfirm.events.click();
 assert.equal(signed,0);assert.equal(saves,0);assert.equal(h.calls.length,0);
 assert.match(h.elements.lunchStatus.textContent,/could not be saved/);assert.equal(h.elements.lunchConfirm.disabled,false);
 store.captureTimestamp=async()=>new Date().toISOString();
 await h.elements.lunchConfirm.events.click();assert.equal(signed,1);assert.equal(saves,1);
 assert.match(h.elements.lunchStatus.textContent,/Saved on this device/);
});
test('offline capture reconnects using live cookie identity and reports independent review after receipt',async()=>{
 let saved,syncs=0;
 const queue={enqueueForVerifiedClaims:async(claims,item)=>{saved=item;return {committed:true};},sync:async()=>{syncs++;return {confirmations:{[saved.operationId]:{status:'REVIEW_REQUIRED',result:{status:'PENDING_VERIFICATION'}}}};}};
 const h=await harness([response(200,{user:{role:'TEACHER',displayName:'Teacher Fixture',schoolId:'school-a',userId:'staff-a'}})],{online:false,offlineStore:preparedStore(),queue});
 await h.elements.lunchConfirm.events.click();h.navigator.onLine=true;h.events.online();await h.flush();
 assert.equal(h.calls.length,1);assert.equal(syncs,1);assert.match(h.elements.lunchStatus.textContent,/server received/);
 assert.equal(h.elements.lunchConfirm.hidden,true);assert.equal(h.elements.lunchStatus.dataset.kind,'info');
 assert.deepEqual([...h.storage.keys()],['schoolAttendance.user']);assert.ok(!JSON.stringify([...h.storage.values()]).includes(token));
});
test('missing receipt remains actionable and manual connection retry can obtain a scoped confirmation',async()=>{
 let saved,ack=false;const options=[];
 const queue={enqueueForVerifiedClaims:async(claims,item)=>{saved=item;return {committed:true};},
  inspect:async()=>({status:'PENDING'}),sync:async option=>{options.push(option);return {confirmations:ack?{[saved.operationId]:{status:'REVIEW_REQUIRED',result:{status:'PENDING_VERIFICATION'}}}:{}};}};
 const user={role:'TEACHER',schoolId:'school-a',userId:'staff-a'};
 const h=await harness([response(200,{user}),response(200,{user})],{online:false,offlineStore:preparedStore(),queue});
 await h.elements.lunchConfirm.events.click();h.navigator.onLine=true;h.events.online();await h.flush();
 assert.match(h.elements.lunchStatus.textContent,/waiting for a complete/);assert.equal(h.elements.lunchRetry.hidden,false);
 assert.equal(h.elements.lunchStatus.dataset.kind,'info');assert.equal(options[0].manual,false);
 ack=true;await h.elements.lunchRetry.events.click();
 assert.equal(options[1].manual,true);assert.match(h.elements.lunchStatus.textContent,/server received/);
 assert.equal(h.elements.lunchRetry.hidden,true);
});
test('permanent offline-sync refusal displays the retained scan review reason without repeated upload prompts',async()=>{
 const queue={enqueueForVerifiedClaims:async()=>({committed:true}),sync:async()=>({confirmations:{}}),
  inspect:async()=>({status:'REVIEW',reason:'The presenter authorization changed.'})};
 const h=await harness([response(200,{user:{role:'TEACHER',schoolId:'school-a',userId:'staff-a'}})],{online:false,offlineStore:preparedStore(),queue});
 await h.elements.lunchConfirm.events.click();h.navigator.onLine=true;h.events.online();await h.flush();
 assert.match(h.elements.lunchStatus.textContent,/presenter authorization changed/);
 assert.equal(h.elements.lunchStatus.dataset.kind,'error');assert.equal(h.elements.lunchRetry.hidden,true);
 assert.equal(h.elements.lunchConfirm.hidden,true);
});
test('known server authentication denial cannot fall back to stale offline authorization',async()=>{
 for(const status of [401,403,428]){
  let saves=0,revoked=0;const store=preparedStore(),authorize=store.authorize;
  store.revokeAll=async()=>{revoked++;};store.authorize=async role=>revoked?null:authorize(role);
  const queue={enqueueForVerifiedClaims:async()=>{saves++;return {committed:true};}};
  const h=await harness([response(status,{})],{offlineStore:store,queue});
  assert.equal(h.elements.lunchConfirm.hidden,true);assert.equal(h.elements.lunchRetry.hidden,false);
  assert.equal(revoked,1);
  h.navigator.onLine=false;h.events.offline();await h.flush();assert.equal(h.elements.lunchConfirm.hidden,true);
  await h.elements.lunchConfirm.events.click();assert.equal(saves,0);
  const nextPage=await harness([],{online:false,offlineStore:store,queue});
  assert.equal(nextPage.elements.lunchConfirm.hidden,true);assert.equal(saves,0);
 }
});
test('redeem authentication expiry revokes prepared access before session retry without deleting saved queue',async()=>{
 let revoked=0,queuedDeletes=0;
 const store=preparedStore();store.revokeAll=async()=>{revoked++;};
 const user={role:'TEACHER',schoolId:'school-a',userId:'staff-a'};
 const h=await harness([response(200,{user}),response(401,{}),response(503,{})],{offlineStore:store,
  queue:{enqueueForVerifiedClaims:async()=>{throw Error('Unexpected save');},cancelPending:async()=>{queuedDeletes++;}}});
 await h.elements.lunchConfirm.events.click();await h.flush();
 assert.equal(revoked,1);assert.equal(queuedDeletes,0);assert.equal(h.elements.lunchConfirm.hidden,true);
});
