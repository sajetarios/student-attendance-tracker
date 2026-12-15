'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {options,register}=require('../gate-exceptions');
const {classifyGateRecord,saveGateClassification}=require('../gate-record-classification');
const {buildSmartOverview}=require('../smart-attendance-overview');
const scan={staffUserId:'teacher',time:'09:58',eventType:'TIME_IN'};
const day=gate=>buildSmartOverview({date:'2026-12-15',staff:[{userId:'teacher'}],
 defaults:{workdays:[2],regularHours:{AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'}},gate});
test('09:58 stays evidence only, closing one review preserves other exceptions',()=>{
 const open=day([{...scan,reviewId:'first'}]);
 assert.equal(open.reviewCount,1);
 assert.ok(open.items[0].review.includes('OUTSIDE_SCHEDULE_WINDOW'));
 assert.equal(open.items[0].dtrCount,0);
 const resolved={...scan,reviewClosed:true};
 assert.equal(day([resolved]).reviewCount,0);
 assert.equal(day([resolved]).verifiedGateEvents,1);
 assert.equal(day([resolved]).officialDtrStaff,0);
 assert.equal(day([resolved,{...scan,reviewId:'second'}]).reviewCount,1);
});
const row={staffId:'teacher',requester_role:'TEACHER',department_id:'dept',direction:'IN',
 date:'2026-12-15',time:'09:58',status:'OPEN',dtrStatus:'NOT_RECORDED',revision:0};
const teacher={role:'TEACHER',userId:'teacher',schoolId:'school'};
const head={role:'DEPARTMENT_HEAD',userId:'head',departmentId:'dept'};
test('only authorized department reviewer can close, no self-approval or duplicate filing',()=>{
 assert.deepEqual(options(teacher,row),['EXPLAIN','CORRECTION']);
 assert.ok(options(head,row).includes('AUTHORIZED'));
 assert.deepEqual(options({...head,departmentId:'other'},row),[]);
 assert.deepEqual(options({...head,userId:'teacher'},row),['EXPLAIN','CORRECTION']);
 assert.deepEqual(options({...head,role:'SCHOOL_ADMIN'},row),['CLARIFY','ESCALATE']);
 assert.deepEqual(options(head,{...row,requestId:'linked'}),[]);
 assert.deepEqual(options(teacher,{...row,status:'GATE_ONLY'}),[]);
});
test('repeat alerts use the same unique recipient key, normal gate entries produce no notice',async()=>{
 const notices=[];
 const c={query:async(sql,args)=>{if(sql.includes('INSERT INTO user_notifications')){
  assert.match(sql,/ON CONFLICT\(recipient_kind,recipient_id,event_key\) DO NOTHING/);
  assert.match(sql,/r.school_id=u.school_id/);
  assert.match(sql,/r.department_id=u.department_id/);
  notices.push(args);
 }}};
 const save=autoDtr=>saveGateClassification(c,{schoolId:'school',gateEventId:'event',classification:classifyGateRecord({autoDtr})});
 await save({status:'AUTO_RECORDED',eventId:'a',slot:'AM_IN'});
 assert.equal(notices.length,0);
 for(let i=0;i<2;i++)await save({status:'REVIEW_REQUIRED',reason:'OUTSIDE_SCHEDULE_WINDOW'});
 assert.equal(notices.length,2);assert.deepEqual(notices[0],notices[1]);
});
test('notification failure is isolated from the recorded movement',async()=>{
 const calls=[];
 await saveGateClassification({query:async sql=>{calls.push(sql);if(sql.includes('user_notifications'))throw Error('unavailable');}},
 {classification:classifyGateRecord({})});
 assert.match(calls[0],/staff_attendance_audit/);
 assert.deepEqual(calls.slice(-2),['ROLLBACK TO SAVEPOINT gate_alert','RELEASE SAVEPOINT gate_alert']);
});
async function submit(values){
 let post;
 const calls=[];
 const client={query:async(sql,args)=>{calls.push({sql,args});return {rowCount:sql.includes('SELECT 1 FROM staff_attendance_events')?0:1,rows:[row]};},release(){}};
 register({get(){},post(path,handler){post=handler;}},{connect:async()=>client},[],()=>true);
 const res={code:200,status(n){this.code=n;return this;},json(data){this.data=data;}};
 await post({auth:teacher,params:{id:'12345678-1234-1234-1234-123456789abc'},body:{
 action:'CORRECTION',slot:'AM_IN',note:'Arrived after my schedule.',revision:0,time:'07:30',...values}},res);
 return {res,calls};
}
test('linked correction uses original time, never writes an official DTR punch',async()=>{
 const {res,calls}=await submit({});
 assert.equal(res.data.status,'PENDING_HEAD');
 assert.equal(calls.find(x=>x.sql.includes('INSERT INTO staff_missing_scan_requests')).args[6],'09:58');
 assert.ok(!calls.some(x=>x.sql.includes('INSERT INTO staff_attendance_events')));
});
test('stale, reversed and unauthorized submissions are rolled back',async()=>{
 for(const change of [{revision:1},{slot:'AM_OUT'},{action:'AUTHORIZED',reference:'doc'}]){
  const {res,calls}=await submit(change);assert.ok(res.code>=400);assert.equal(calls.at(-1).sql,'ROLLBACK');
 }
});
test('a signed offline movement produces an alert only after successful promotion',async t=>{
 const crypto=require('node:crypto');
 const {issueOfflineLease}=require('../offline-authorization-lease');
 const {captureBytes,photoProjection,promoteGateCapture}=require('../verified-offline-gate');
 const bytes=Buffer.from([255,216,255,0,0,0,0,0,0,0,0,0]);
 const issuer=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const key=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
 const auth={role:'GATE_KEEPER',schoolId:'school-A',userId:'guard-A',departmentId:null};
 const now=Date.now(),devicePublicKey=device.publicKey.export({format:'jwk'});
 const lease=issueOfflineLease({user:auth,sessionId:'session-A',expiresAt:new Date(now+3600000).toISOString(),devicePublicKey,privateKey:key,now:now-1000});
 const original={eventId:crypto.randomUUID(),qr:'TCH:'+crypto.randomUUID(),capturedAtDevice:new Date(now).toISOString(),direction:'TIME_IN',photoVerified:true,photoDigest:photoProjection(bytes).photoDigest};
 const signature=crypto.sign('sha256',Buffer.from(captureBytes(original)),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 original.proof={lease,devicePublicKey,signature};
 const prior=process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
 const mod=require.resolve('../staff-gate-dtr-auto'),old=require.cache[mod];
 t.after(()=>{
  if(prior===undefined)delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
  else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=prior;
  if(old)require.cache[mod]=old;else delete require.cache[mod];
 });
 process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=key;
 require.cache[mod]={loaded:true,exports:{autoRecordVerifiedGateDtr:async()=>({status:'REVIEW_REQUIRED',reason:'OUTSIDE_SCHEDULE_WINDOW'})}};
 const calls=[];
 const db={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.includes('FROM user_sessions'))return {rows:[{role:'GATE_KEEPER',session_id:'session-A'}]};
  if(sql.includes('FROM official_profile_photos'))return {rows:[{thumb_data:bytes}],rowCount:1};
  return {rows:[]};
 }};
 const run=record=>promoteGateCapture(db,{item:{kind:'STAFF',timestamp:original.capturedAtDevice,eventId:original.eventId,original:record},auth,subject:{id:'teacher'},schoolDate:'2026-12-15'});
 assert.equal((await run({...original,direction:'TIME_OUT'})).status,'REVIEW_REQUIRED');
 assert.equal(calls.length,0);
 assert.equal((await run(original)).status,'GATE_RECORDED');
 const gate=calls.findIndex(x=>x.sql.includes('INSERT INTO staff_attendance_events'));
 const bell=calls.findIndex(x=>x.sql.includes('INSERT INTO user_notifications'));
 assert.ok(gate>=0&&bell>gate);
 assert.equal(calls[bell].args[1],original.eventId);
});
test('Scan evidence scopes review IDs by school, staff and date and keeps closed reviews distinct',async()=>{
 const {evidenceReviews}=require('../gate-exceptions');
 const db={query:async(sql,args)=>{
  assert.deepEqual(args,['school','teacher','2026-12-15']);
  assert.match(sql,/g.school_id=\$1/);
  assert.match(sql,/g.staff_user_id=\$2 AND g.school_date=\$3::date/);
  assert.match(sql,/n.recipient_id=g.staff_user_id/);
  assert.doesNotMatch(sql,/LIMIT 101/);
  return {rows:[{id:'early',time:'09:58',status:'OPEN',notified:false},{id:'later',status:'DOCUMENTED',notified:true}]};
 }};
 const rows=await evidenceReviews(db,'school','teacher','2026-12-15');
 assert.equal(rows[0].id,'early');assert.equal(rows[0].closed,false);
 assert.equal(rows[1].closed,true);
});
