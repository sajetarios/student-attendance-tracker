'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {issueOfflineLease}=require('../offline-authorization-lease');
const mocks={
 '../staff-lunch-windows':{localTime:()=> '12:00',withinWindow:()=>true,officialScheduleDecision:async client=>client.state.scheduleReason||null},
 '../staff-lunch-campus':{trustedDepartmentPoint:async()=>({latitude:7,longitude:125,radiusMeters:120})},
 '../staff-lunch-location':{classifyDepartmentPresence:(_point,location)=>({verified:location?.valid===true,reason:location?.valid?'DEPARTMENT_LOCATION_VERIFIED':'LOCATION_NOT_AVAILABLE'})},
 '../staff-leave-sessions':{partialDutySlotAllowed:async()=>false}
};
const previous=[];
for(const [name,exports]of Object.entries(mocks)){const path=require.resolve(name);previous.push([path,require.cache[path]]);require.cache[path]={id:path,filename:path,loaded:true,exports};}
const {registerStaffLunchOfflineRoutes,verifyCaptureProof,captureBytes,payloadDigest,sessionEpoch}=require('../staff-lunch-offline');
for(const [path,value]of previous){if(value)require.cache[path]=value;else delete require.cache[path];}
const issuer=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const encodedKey=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
const priorKey=process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=encodedKey;
test.after(()=>{if(priorKey===undefined)delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=priorKey;});
function fixture(options={}){
 const now=Date.now(),capture=now-30000;
 const school=crypto.randomUUID(),user=crypto.randomUUID(),department=crypto.randomUUID(),session=crypto.randomUUID(),challenge=crypto.randomUUID();
 const auth={type:'SCHOOL_USER',role:'TEACHER',schoolId:school,userId:user,departmentId:department};
 const lease=issueOfflineLease({user:{role:'TEACHER',schoolId:school,userId:user,departmentId:department},sessionId:session,
  expiresAt:new Date(now+3600000).toISOString(),privateKey:encodedKey,devicePublicKey:device.publicKey.export({format:'jwk'}),now:now-60000});
 const item={operationId:crypto.randomUUID(),challengeId:challenge,token:crypto.randomBytes(32).toString('base64url'),capturedAtDevice:new Date(capture).toISOString(),
  location:{valid:true},expectedSchoolId:school,expectedStaffUserId:user};
 const sign=()=>{item.proof={lease:{payload:lease.payload,signature:lease.signature},devicePublicKey:device.publicKey.export({format:'jwk'}),
  signature:crypto.sign('sha256',Buffer.from(captureBytes(item)),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};};sign();
 const state={...options,queries:[],receipt:null,writes:[],released:0};
 const client={state,async query(sql,args){
  state.queries.push({sql,args});
  if(sql.startsWith('SELECT receipt_id,operation_id'))return {rowCount:state.receipt?1:0,rows:state.receipt?[state.receipt]:[]};
  if(sql.startsWith('SELECT us.session_id'))return {rowCount:state.revoked?0:1,rows:state.revoked?[]:[{session_id:session,role:'TEACHER',department_id:department}]};
  if(sql.startsWith('SELECT c.challenge_id'))return {rowCount:1,rows:[{challenge_id:challenge,dtr_slot:'AM_OUT',school_date:new Date(capture+28800000).toISOString().slice(0,10),
   challenge_hash:crypto.createHash('sha256').update(item.token).digest('hex'),issued_at:new Date(capture-(state.expired?300000:10000)),expires_at:new Date(capture+(state.expired?-100000:50000)),
   department_id:department,presenter_department_id:department,presenter_active:true,presenter_role:'TEACHER',department_active:true,assigned:!state.presenterRevoked,revoked_at:null}]};
  if(sql.startsWith('SELECT e.event_id'))return {rowCount:state.existing?1:0,rows:state.existing?[{event_id:'existing-event',verification_status:state.existing,occurred_at:new Date(capture)}]:[]};
  if(sql.startsWith('SELECT setting_key'))return {rowCount:0,rows:[]};
  if(sql.startsWith('SELECT leave_session'))return {rowCount:state.leave?1:0,rows:state.leave?[{leave_session:'FULL'}]:[]};
  if(sql.startsWith('SELECT 1 FROM staff_official_business_requests'))return {rowCount:state.ob?1:0,rows:state.ob?[{}]:[]};
  if(sql.startsWith('SELECT 1 FROM school_calendar_exceptions'))return {rowCount:state.closed?1:0,rows:state.closed?[{}]:[]};
  if(sql.startsWith('INSERT INTO staff_attendance_events')){state.writes.push({sql,args});return {rowCount:1,rows:[{event_id:args[0],verification_status:'PENDING_VERIFICATION',occurred_at:args[5]}]};}
  if(sql.startsWith('INSERT INTO offline_sync_receipts')){
   state.receipt={receipt_id:crypto.randomUUID(),operation_id:args[1],actor_type:'SCHOOL_USER',actor_id:user,operation_type:'LUNCH_OFFLINE_QR',payload_sha256:args[3],outcome:args[4],details:JSON.parse(args[5])};
   return {rowCount:1,rows:[state.receipt]};
  }
  if(sql==='COMMIT'&&state.commitFailure)throw Object.assign(Error('fixture commit failure'),{code:'08006'});
  return {rowCount:1,rows:[]};
 },release(){state.released++;}};
 const routes=new Map(),pool={connect:async()=>{if(state.poolUnavailable)throw Error('fixture pool unavailable');return client;}};
 registerStaffLunchOfflineRoutes({post(path,...handlers){routes.set(path,handlers);}},pool,{authenticateSchoolClient:(req,res,next)=>next(),requireSchoolRoles:()=>((req,res,next)=>next())});
 async function run(){const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  for(const handler of routes.values().next().value){let next=false;await handler({auth,body:item},res,()=>{next=true;});if(!next)break;}return res;}
 return {auth,item,sign,state,run,lease,session};
}
test('offline capture proof binds account, school, challenge, token, time, location and operation',()=>{
 const h=fixture(),publicIssuer=issuer.publicKey.export({format:'jwk'});
 assert.ok(verifyCaptureProof(h.item,h.auth,publicIssuer));
 for(const [key,value]of Object.entries({operationId:crypto.randomUUID(),challengeId:crypto.randomUUID(),token:'Z'.repeat(43),capturedAtDevice:new Date(Date.now()-1000).toISOString(),location:{valid:false},expectedSchoolId:crypto.randomUUID(),expectedStaffUserId:crypto.randomUUID()})){
  assert.equal(verifyCaptureProof({...h.item,[key]:value},h.auth,publicIssuer),null,key+' must be signed');
 }
 assert.equal(verifyCaptureProof({...h.item,proof:null},h.auth,publicIssuer),null);
 assert.equal(verifyCaptureProof(h.item,{...h.auth,role:'SCHOOL_ADMIN'},publicIssuer),null);
 assert.equal(payloadDigest(h.item).length,64);assert.equal(sessionEpoch(h.session),JSON.parse(Buffer.from(h.lease.payload,'base64url')).epoch);
});
test('valid device capture saves pending review, immutable audit/redemption and exact scoped receipt',async()=>{
 const h=fixture(),r=await h.run();assert.equal(r.code,201);assert.equal(r.body.recorded,true);assert.equal(r.body.pendingVerification,true);
 assert.equal(r.body.status,'PENDING_VERIFICATION');assert.equal(r.body.receipt.outcome,'REVIEW_REQUIRED');
 assert.equal(r.body.receipt.payloadSha256,payloadDigest(h.item));assert.equal(r.body.receipt.accountId,h.auth.userId);
 assert.equal(r.body.receipt.schoolId,h.auth.schoolId);assert.equal(r.body.receipt.operationId,h.item.operationId);
 assert.equal(h.state.writes.length,1);assert.match(h.state.writes[0].sql,/'SELF_SERVICE','PENDING_VERIFICATION',NULL/);
 assert.equal(h.state.writes[0].args[5].toISOString(),h.item.capturedAtDevice);
 assert.ok(h.state.queries.some(q=>q.sql.startsWith('INSERT INTO staff_attendance_challenge_redemptions')));
 assert.ok(h.state.queries.some(q=>q.sql.startsWith('INSERT INTO staff_attendance_audit')));
 assert.ok(!JSON.stringify(h.state.queries).includes(h.item.token));assert.equal(h.state.queries.at(-1).sql,'COMMIT');
});
test('idempotent replay returns same receipt without duplicate attendance or audit',async()=>{
 const h=fixture(),first=await h.run(),again=await h.run();assert.equal(again.code,200);
 assert.deepEqual(again.body.receipt,first.body.receipt);assert.equal(h.state.writes.length,1);
 assert.equal(h.state.queries.filter(q=>q.sql.startsWith('INSERT INTO staff_attendance_audit')).length,1);
 h.item.location={valid:false};h.sign();const conflicting=await h.run();assert.equal(conflicting.code,409);assert.equal(conflicting.body.code,'OPERATION_ID_CONFLICT');
});
test('existing pending or verified slot yields truthful duplicate receipt without a new event',async()=>{
 for(const status of ['VERIFIED','PENDING_VERIFICATION']){
  const h=fixture({existing:status}),r=await h.run();assert.equal(r.code,200);assert.equal(r.body.alreadyRecorded,true);
  assert.equal(r.body.status,status);assert.equal(r.body.pendingVerification,status!=='VERIFIED');assert.equal(r.body.receipt.outcome,'DUPLICATE');assert.equal(h.state.writes.length,0);
 }
});
test('revoked original authorization, revoked presenter and expired challenge never create attendance',async()=>{
 for(const [options,code]of [[{revoked:true},'CAPTURE_SESSION_REVOKED'],[{presenterRevoked:true},'PRESENTER_REVOKED'],[{expired:true},'QR_EXPIRED_AT_CAPTURE'],[{existing:'REJECTED'},'SCAN_PREVIOUSLY_REJECTED']]){
  const h=fixture(options),r=await h.run();assert.equal(r.body.code,code);assert.equal(h.state.writes.length,0);assert.equal(h.state.queries.at(-1).sql,'ROLLBACK');
 }
});
test('calendar, leave, OB and schedule conflicts remain visible as pending evidence, never verified',async()=>{
 const h=fixture({closed:true,leave:true,ob:true,scheduleReason:'PERSONNEL_SUSPENSION'}),r=await h.run();assert.equal(r.code,201);
 assert.equal(r.body.pendingVerification,true);assert.equal(r.body.status,'PENDING_VERIFICATION');
 const flags=h.state.receipt.details.flags;for(const flag of ['CLOSED_SCHOOL_DAY','APPROVED_LEAVE_CONFLICT','APPROVED_OB_CONFLICT','PERSONNEL_SUSPENSION'])assert.ok(flags.includes(flag),flag);
});
test('invalid, missing, wrong-school or tampered proof fails before a database transaction',async()=>{
 for(const change of [h=>{h.item.proof=null;},h=>{h.item.token='B'.repeat(43);},h=>{h.item.expectedSchoolId=crypto.randomUUID();},h=>{h.item.operationId='bad';}]){
  const h=fixture();change(h);const r=await h.run();assert.ok([400,403,409].includes(r.code));assert.equal(h.state.queries.length,0);
 }
});
test('connection or failed commit returns no receipt or false confirmation',async()=>{
 for(const options of [{poolUnavailable:true},{commitFailure:true}]){
  const h=fixture(options),r=await h.run();assert.equal(r.code,503);assert.equal(r.body.receipt,undefined);assert.equal(r.body.recorded,undefined);
  if(options.commitFailure)assert.deepEqual(h.state.queries.slice(-2).map(q=>q.sql),['COMMIT','ROLLBACK']);
 }
});

test('missing or wrong-curve server signing configuration remains a retryable service failure',async()=>{
 const wrong=crypto.generateKeyPairSync('ec',{namedCurve:'secp384r1'}).privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
 for(const value of ['',wrong]){
  const h=fixture();process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=value;
  try{const r=await h.run();assert.equal(r.code,503);assert.equal(r.body.code,'OFFLINE_SIGNING_UNAVAILABLE');assert.equal(h.state.queries.length,0);}
  finally{process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=encodedKey;}
 }
});
