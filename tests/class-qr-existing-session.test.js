'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'..','public/class-qr-checkin.html'),'utf8').split('<script>')[1].split('</script>')[0];
const sid='12345678-1234-1234-1234-123456789abc',token='a'.repeat(64);
const response=(status,data)=>({status,ok:status>=200&&status<300,json:async()=>data});
async function harness(responses){
 const elements={},calls=[],storage=new Map(),revoked=[];
 const document={getElementById(id){return elements[id]??={hidden:false,disabled:id==='checkin',value:'',dataset:{},events:{},addEventListener(name,fn){this.events[name]=fn;}};}};
 const sessionStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const context={document,location:{pathname:'/class-qr-checkin.html',search:'?sessionId='+sid+'&token='+token},sessionStorage,localStorage:sessionStorage,URLSearchParams,AttendigoOfflineAuthorizationStore:{async revokeAll(role){revoked.push(role);}},fetch:async(url,options)=>{calls.push({url,options});const next=responses.shift();if(!next)throw Error('Unexpected request');return next;}};
 vm.runInNewContext(script,context);for(let i=0;i<40;i++)await Promise.resolve();return {elements,calls,storage,revoked};
}
const student=()=>response(200,{user:{role:'STUDENT',displayName:'Learner'}});
test('active student session bypasses sign-in and PIN',async()=>{const h=await harness([student(),response(200,{recorded:false}),response(201,{ok:true,status:'PRESENT'})]);assert.equal(h.elements.studentSignIn.hidden,true);assert.equal(h.elements.pinForm.hidden,true);assert.equal(h.elements.checkin.disabled,false);assert.equal(h.calls.length,2);assert.equal(h.calls[0].url,'/api/auth/me');await h.elements.checkin.events.click();assert.equal(h.elements.message.dataset.state,'success');assert.equal(h.calls[2].options.credentials,'same-origin');});
test('signed-out browser offers configured PIN or sign-in with QR continuation',async()=>{for(const pinEnabled of [true,false]){const h=await harness([response(401,{}),response(200,{pinEnabled})]);assert.equal(h.elements.pinForm.hidden,!pinEnabled);assert.equal(h.elements.studentSignIn.hidden,pinEnabled);assert.ok(h.elements.useStudentLogin.href.includes('returnTo='));}});
test('server failure is retryable, not mistaken for logout',async()=>{const h=await harness([response(503,{})]);assert.equal(h.elements.studentSignIn.hidden,true);assert.equal(h.elements.retryCheckin.hidden,false);});
test('authoritative account checks block capture and revoke prepared access without pretending there is an outage',async()=>{for(const status of [403,428]){const h=await harness([response(status,{})]);assert.equal(h.calls.length,1);assert.equal(h.elements.checkin.disabled,true);assert.equal(h.elements.retryCheckin.hidden,true);assert.equal(h.elements.studentSignIn.hidden,true);assert.match(h.elements.message.textContent,/required account check/);assert.deepEqual(h.revoked,['STUDENT']);}});
test('known signed-out state remains explicit when the PIN-method lookup is unavailable',async()=>{const h=await harness([response(401,{}),response(503,{})]);assert.equal(h.elements.studentSignIn.hidden,false);assert.equal(h.elements.pinForm.hidden,true);assert.match(h.elements.message.textContent,/No active student session/);assert.deepEqual(h.revoked,['STUDENT']);});
test('terminal QR status rejects a repeat confirmation and clears the denied portal continuation',async()=>{for(const status of [403,404,409,410]){const h=await harness([student(),response(status,{error:'This QR needs teacher review.'})]);await h.elements.checkin.events.click();assert.equal(h.calls.length,2);assert.equal(h.elements.retryCheckin.hidden,true);assert.equal(h.elements.checkin.disabled,true);assert.equal(h.elements.openStudentScanner.hidden,true);assert.equal(h.storage.has('schoolAttendance.pendingClassQr'),false);assert.match(h.elements.message.textContent,/teacher review/);}});
test('already recorded and wrong-school QR do not prompt for sign-in',async()=>{for(const status of [200,404]){const h=await harness([student(),response(status,{recorded:true})]);assert.equal(h.elements.studentSignIn.hidden,true);assert.equal(h.elements.checkin.disabled,true);}});
test('expired QR is distinct from expired authentication',async()=>{const h=await harness([student(),response(200,{recorded:false}),response(410,{})]);await h.elements.checkin.events.click();assert.equal(h.elements.studentSignIn.hidden,true);assert.match(h.elements.message.textContent,/QR code expired/);});
test('canonical production origin preserves staging isolation',()=>{const {classQrOrigin}=require('../class-qr-routes');assert.equal(classQrOrigin('https://student-attendance-tracker-jmp4.onrender.com','production'),'https://attendigo.tech');assert.equal(classQrOrigin('https://attendigo-staging.onrender.com','production'),'https://attendigo-staging.onrender.com');});
test('standalone malformed success retains QR continuation and permits a safe duplicate retry',async()=>{
 for(const body of [{},null,{ok:false,status:'PRESENT'},{ok:true},{ok:true,status:'PENDING_VERIFICATION'}]){
  const h=await harness([student(),response(200,{recorded:false}),response(200,body),response(409,{alreadyRecorded:true,status:'PRESENT'})]);
  await h.elements.checkin.events.click();
  assert.notEqual(h.elements.message.dataset.state,'success');
  assert.match(h.elements.message.textContent,/not.*confirmed|not been confirmed/i);
  assert.equal(h.elements.checkin.disabled,false);
  assert.equal(h.storage.has('schoolAttendance.pendingClassQr'),true);
  await h.elements.checkin.events.click();
  assert.equal(h.elements.message.dataset.state,'success');
  assert.equal(h.storage.has('schoolAttendance.pendingClassQr'),false);
  assert.deepEqual(h.calls[2].options.body,h.calls[3].options.body);
 }
});
test('PIN check-in never confirms an incomplete acknowledgement or a denial with a duplicate flag',async()=>{
 for(const [code,body] of [[200,{}],[200,null],[200,{ok:true}],[200,{ok:false,status:'PRESENT'}],[403,{alreadyRecorded:true}]]){
  const h=await harness([response(401,{}),response(200,{pinEnabled:true}),response(code,body)]);
  h.elements.studentId.value='Fixture-01';h.elements.attendancePin.value='123456';
  await h.elements.pinForm.events.submit({preventDefault(){}});
  assert.notEqual(h.elements.message.dataset.state,'success');
  assert.equal(h.elements.pinForm.hidden,false);
  assert.equal(h.elements.attendancePin.value,'');
  assert.equal(h.storage.has('schoolAttendance.pendingClassQr'),true);
 }
});
