'use strict';
// Real HTTP, authentication, cryptographic proofs, transactions and existing
// attendance/notification tables. Synthetic disposable local databases only.
const assert=require('node:assert/strict'),crypto=require('node:crypto'),express=require('express');
const {Pool}=require('pg');
const {createOpaqueToken,hashToken}=require('../auth-security');
const {createAuthMiddleware}=require('../auth-middleware');
const {registerStaffLunchRoutes}=require('../staff-lunch-routes');
const {issueOfflineLease}=require('../offline-authorization-lease');
const {captureBytes,payloadDigest}=require('../staff-lunch-offline');
async function main(){
 const target=new URL(process.env.DATABASE_URL||'http://invalid');
 assert.ok(['localhost','127.0.0.1','[::1]'].includes(target.hostname)&&target.pathname==='/school_attendance_test','Only disposable local school_attendance_test is allowed');
 const pool=new Pool({connectionString:target.href,max:10});let server,failReceipt=false;
 const issuer=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const key=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
 process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=key;
 const now=Date.now(),capture=now-180000,date=new Date(capture+28800000).toISOString().slice(0,10);
 const suffix=crypto.randomBytes(4).toString('hex');
 let total=0;
 const passed=name=>{total++;console.log('PASS '+name);};
 try{
  async function tenant(prefix){
   const school=(await pool.query('INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',[prefix+suffix,'Synthetic offline lunch test'])).rows[0].school_id;
   const department=(await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'TEST','Synthetic department') RETURNING department_id",[school])).rows[0].department_id;
   await pool.query('INSERT INTO school_settings(school_id,setting_key,setting_value) VALUES($1,$2,$3::jsonb)',[school,'staff_lunch_geo_'+department,JSON.stringify({latitude:7,longitude:125,radiusMeters:120})]);
   return {school,department};
  }
  async function login(user){
   const token=createOpaqueToken();
   const session=(await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,created_at,expires_at)
    VALUES($1,'SCHOOL',$2,$3,$4,$5) RETURNING session_id`,[hashToken(token),user.school,user.id,new Date(capture-600000),new Date(now+3600000)])).rows[0].session_id;
   return {...user,token,session};
  }
  async function staff(t,role='TEACHER'){
   const code=crypto.randomBytes(4).toString('hex');
   const id=(await pool.query(`INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations)
    VALUES($1,$2,$3,'Synthetic staff','synthetic-no-password',$4,CASE WHEN $4='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END) RETURNING user_id`,[t.school,t.department,'offline_'+code,role])).rows[0].user_id;
   return login({...t,id,role});
  }
  const a=await tenant('OFFL_A_'),b=await tenant('OFFL_B_');
  const head=await staff(a,'DEPARTMENT_HEAD'),presenter=await staff(a),teacher=await staff(a),outsider=await staff(b);
  async function challenge(slot='AM_OUT',options={}){
   const id=crypto.randomUUID(),token=crypto.randomBytes(32).toString('base64url');
   await pool.query(`INSERT INTO staff_lunch_presenter_assignments(school_id,presenter_user_id,department_id,school_date,dtr_slot,assigned_by_user_id,assigned_at)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[a.school,presenter.id,a.department,date,slot,head.id,new Date(capture-60000)]);
   const start=options.expired?capture-300000:capture-10000,end=options.expired?capture-100000:capture+50000;
   await pool.query(`INSERT INTO staff_attendance_challenges(challenge_id,school_id,presenter_user_id,department_id,dtr_slot,school_date,challenge_hash,issued_at,expires_at,revoked_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,a.school,presenter.id,a.department,slot,date,crypto.createHash('sha256').update(token).digest('hex'),new Date(start),new Date(end),options.revoked?new Date(now-1000):null]);
   return {id,token};
  }
  function saved(user,qr){
   const item={operationId:crypto.randomUUID(),challengeId:qr.id,token:qr.token,capturedAtDevice:new Date(capture).toISOString(),
    location:{latitude:7,longitude:125,accuracyMeters:5,capturedAt:capture},expectedSchoolId:user.school,expectedStaffUserId:user.id};
   const lease=issueOfflineLease({user:{role:user.role,schoolId:user.school,userId:user.id,departmentId:user.department},sessionId:user.session,
    expiresAt:new Date(user.captureSessionExpiresAt||now+3600000).toISOString(),privateKey:key,devicePublicKey:device.publicKey.export({format:'jwk'}),now:capture-60000});
   item.proof={lease:{payload:lease.payload,signature:lease.signature},devicePublicKey:device.publicKey.export({format:'jwk'}),
    signature:crypto.sign('sha256',Buffer.from(captureBytes(item)),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
   return item;
  }
  const wrappedPool={query:pool.query.bind(pool),async connect(){const client=await pool.connect();return {release:(...args)=>client.release(...args),query:async(sql,args)=>{
   if(failReceipt&&sql.startsWith('INSERT INTO offline_sync_receipts'))throw Object.assign(Error('Synthetic receipt persistence interruption'),{code:'08006'});
   return client.query(sql,args);
  }};}};
  const app=express();app.use(express.json());registerStaffLunchRoutes(app,wrappedPool,createAuthMiddleware(pool));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  async function post(path,body,user){const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+user.token},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return {status:r.status,body:await r.json()};}
  const route='/api/staff-attendance/lunch/offline-redeem',qr=await challenge();
  const item=saved(teacher,qr);
  const accepted=await post(route,item,teacher);assert.equal(accepted.status,201,JSON.stringify(accepted.body));assert.equal(accepted.body.status,'PENDING_VERIFICATION');assert.equal(accepted.body.pendingVerification,true);assert.equal(accepted.body.receipt.payloadSha256,payloadDigest(item));
  const stored=(await pool.query('SELECT * FROM staff_attendance_events WHERE school_id=$1 AND event_id=$2',[a.school,accepted.body.eventId])).rows[0];
  assert.equal(stored.verification_status,'PENDING_VERIFICATION');assert.equal(stored.verification_method,null);assert.equal(stored.device_capture_at.toISOString(),item.capturedAtDevice);assert.match(stored.notes,/OFFLINE_DEVICE_SIGNED_CAPTURE/);assert.equal(stored.occurred_at.toISOString(),item.capturedAtDevice);
  const notices=await pool.query("SELECT 1 FROM user_notifications WHERE school_id=$1 AND request_type='LUNCH_QR_REVIEW' AND request_id=$2",[a.school,stored.event_id]);assert.ok(notices.rowCount>=2,'Existing independent-review notifications must be created');
  passed('already-issued QR can synchronize after online expiry as pending review with original signed time and notifications');
  const replay=await post(route,item,teacher);assert.equal(replay.status,200);assert.equal(replay.body.receipt.receiptId,accepted.body.receipt.receiptId);
  const counts=await pool.query('SELECT count(*)::int AS n FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2',[a.school,teacher.id]);assert.equal(counts.rows[0].n,1);
  passed('identical replay returns one immutable receipt and no duplicate attendance');
  const pending=await fetch(base+'/api/staff-attendance/lunch/pending',{headers:{Authorization:'Bearer '+head.token}});const pendingBody=await pending.json();
  const pendingItem=pendingBody.items.find(x=>x.eventId===accepted.body.eventId);assert.equal(pendingItem.deviceCaptureAt,item.capturedAtDevice);assert.ok(pendingItem.receivedAt);assert.equal(pendingItem.occurredAt,item.capturedAtDevice);
  const own=await post('/api/staff-attendance/lunch/review',{eventId:stored.event_id,decision:'VERIFY',note:'Synthetic independent evidence verified'},teacher);assert.equal(own.status,403);
  const reviewed=await post('/api/staff-attendance/lunch/review',{eventId:stored.event_id,decision:'VERIFY',note:'Synthetic independent evidence verified'},head);assert.equal(reviewed.status,200,JSON.stringify(reviewed.body));assert.equal(reviewed.body.status,'VERIFIED');
  passed('existing department reviewer sees capture/receipt times and controls independent verification');
  const duplicate=await post(route,saved(teacher,qr),teacher);assert.equal(duplicate.status,200);assert.equal(duplicate.body.status,'VERIFIED');assert.equal(duplicate.body.pendingVerification,false);assert.equal(duplicate.body.receipt.outcome,'DUPLICATE');
  passed('new operation against a verified slot acknowledges the existing event without another write');
  const concurrentTeacher=await staff(a),concurrentItem=saved(concurrentTeacher,qr);
  const concurrent=await Promise.all(Array.from({length:8},()=>post(route,concurrentItem,concurrentTeacher)));
  assert.ok(concurrent.every(r=>[200,201].includes(r.status)));assert.equal(new Set(concurrent.map(r=>r.body.receipt.receiptId)).size,1);
  const concurrentCount=(await pool.query('SELECT count(*)::int AS n FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2',[a.school,concurrentTeacher.id])).rows[0].n;assert.equal(concurrentCount,1);
  passed('eight concurrent retries produce one attendance event and one receipt');
  const denied=saved(outsider,qr);assert.equal((await post(route,denied,outsider)).status,403);
  const tamperedUser=await staff(a),tampered=saved(tamperedUser,qr);tampered.location.accuracyMeters=1;
  const badProof=await post(route,tampered,tamperedUser);assert.equal(badProof.status,403);assert.equal(badProof.body.code,'INVALID_CAPTURE_PROOF');
  assert.equal((await post(route,saved(teacher,qr),tamperedUser)).status,409);
  const unsigned=saved(concurrentTeacher,qr);delete unsigned.proof;assert.equal((await post(route,unsigned,concurrentTeacher)).status,403);
  passed('cross-school, wrong-account, tampered GPS and missing device proof fail closed');
  const expiryTeacher=await staff(a),expired=saved(expiryTeacher,await challenge('PM_IN',{expired:true}));
  const expiredResult=await post(route,expired,expiryTeacher);assert.equal(expiredResult.status,410);assert.equal(expiredResult.body.code,'QR_EXPIRED_AT_CAPTURE');
  const revokedQr=saved(expiryTeacher,await challenge('PM_IN',{revoked:true}));assert.equal((await post(route,revokedQr,expiryTeacher)).body.code,'PRESENTER_REVOKED');
  passed('QR expired at capture or explicitly revoked cannot create a pending DTR record');
  const revokedUser=await staff(a),revokedItem=saved(revokedUser,qr),newLogin=await login(revokedUser);
  await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE session_id=$1',[revokedUser.session]);
  const revoked=await post(route,revokedItem,newLogin);assert.equal(revoked.status,403);assert.equal(revoked.body.code,'CAPTURE_SESSION_REVOKED');
  passed('a new live session cannot revive a capture from an explicitly revoked original session');
  const expiredSessionUser=await staff(a);
  expiredSessionUser.captureSessionExpiresAt=capture+60000;
  await pool.query('UPDATE user_sessions SET expires_at=$2 WHERE session_id=$1',[expiredSessionUser.session,new Date(expiredSessionUser.captureSessionExpiresAt)]);
  const validBeforeExpiry=saved(expiredSessionUser,qr),renewedSession=await login(expiredSessionUser);
  const expiredSessionResult=await post(route,validBeforeExpiry,renewedSession);
  assert.equal(expiredSessionResult.status,201,JSON.stringify(expiredSessionResult.body));assert.equal(expiredSessionResult.body.status,'PENDING_VERIFICATION');
  const capturedRow=(await pool.query('SELECT device_capture_at FROM staff_attendance_events WHERE school_id=$1 AND event_id=$2',[a.school,expiredSessionResult.body.eventId])).rows[0];
  assert.equal(capturedRow.device_capture_at.toISOString(),validBeforeExpiry.capturedAtDevice);
  passed('same-account renewed login can synchronize a valid capture after its original session naturally expires');
  const policyTeacher=await staff(a),policyItem=saved(policyTeacher,qr);
  await pool.query("INSERT INTO school_calendar_exceptions(school_id,calendar_date,title,exception_type) VALUES($1,$2,'Synthetic closed day','CLOSED')",[a.school,date]);
  await pool.query(`INSERT INTO staff_form48_approved_leaves(leave_id,school_id,staff_user_id,leave_type,start_date,end_date,approval_reference,recorded_by_user_id)
   VALUES($1,$2,$3,'OTHER',$4,$4,'Synthetic approved leave',$5)`,[crypto.randomUUID(),a.school,policyTeacher.id,date,head.id]);
  const policyResult=await post(route,policyItem,policyTeacher);assert.equal(policyResult.status,201);assert.equal(policyResult.body.status,'PENDING_VERIFICATION');
  const policyReceipt=(await pool.query('SELECT details FROM offline_sync_receipts WHERE school_id=$1 AND operation_id=$2',[a.school,policyItem.operationId])).rows[0].details;
  assert.ok(policyReceipt.flags.includes('CLOSED_SCHOOL_DAY'));assert.ok(policyReceipt.flags.includes('APPROVED_LEAVE_CONFLICT'));
  const blockedReview=await post('/api/staff-attendance/lunch/review',{eventId:policyResult.body.eventId,decision:'VERIFY',note:'Synthetic evidence cannot override approved leave'},head);assert.equal(blockedReview.status,409);
  passed('calendar/leave conflicts remain pending and existing authorized review refuses conflicting verification');
  const interruptedTeacher=await staff(a),interruptedItem=saved(interruptedTeacher,qr);failReceipt=true;
  const failed=await post(route,interruptedItem,interruptedTeacher);failReceipt=false;assert.equal(failed.status,503);assert.equal(failed.body.receipt,undefined);
  const rolledBack=(await pool.query('SELECT count(*)::int AS n FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2',[a.school,interruptedTeacher.id])).rows[0].n;assert.equal(rolledBack,0);
  const lostNotifications=(await pool.query("SELECT count(*)::int AS n FROM user_notifications WHERE school_id=$1 AND recipient_id=$2 AND request_type='LUNCH_QR_REVIEW'",[a.school,interruptedTeacher.id])).rows[0].n;assert.equal(lostNotifications,0);
  assert.equal((await post(route,interruptedItem,interruptedTeacher)).status,201);
  passed('interruption before receipt rolls back event, redemption, audit and notification; same saved operation retries safely');
  const pass=async user=>(await fetch(base+'/api/staff-attendance/lunch/offline-pass',{headers:{Authorization:'Bearer '+user.token}})).json();
  assert.deepEqual((await pass(teacher)).slots,{});
  const prepared=await pass(presenter);
  assert.ok(prepared.slots?.AM_OUT,JSON.stringify(Object.keys(prepared)));
  const codes=Object.values(prepared.slots.AM_OUT.codes);
  const hybrid=codes[0];
  assert.equal(hybrid.id[14],'8');
  const hybridUser=await staff(a);
  const signedNow=(user,code)=>{
   const record=saved(user,code);
   record.capturedAtDevice=new Date().toISOString();
   record.location.capturedAt=Date.parse(record.capturedAtDevice);
   record.proof.signature=crypto.sign('sha256',Buffer.from(captureBytes(record)),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
   return record;
  };
  const payload=signedNow(hybridUser,hybrid);
  assert.equal((await post('/api/staff-attendance/lunch/redeem',payload,hybridUser)).status,409);
  if(codes.length>2)assert.equal((await post(route,signedNow(hybridUser,codes[2]),hybridUser)).status,403);
  const changed={...hybrid,token:hybrid.token.slice(0,30)+(hybrid.token[30]==='a'?'b':'a')+hybrid.token.slice(31)};
  assert.equal((await post(route,signedNow(hybridUser,changed),hybridUser)).status,403);
  const scan=await post(route,payload,hybridUser);
  assert.equal(scan.status,201,JSON.stringify(scan.body));
  assert.equal(scan.body.status,'PENDING_VERIFICATION');
  assert.equal((await post(route,payload,hybridUser)).body.eventId,scan.body.eventId);
  const ownHybrid=await post(route,signedNow(presenter,hybrid),presenter);
  assert.equal(ownHybrid.body.status,'PENDING_VERIFICATION',JSON.stringify(ownHybrid.body));
  assert.equal((await post(route,signedNow(presenter,hybrid),presenter)).body.eventId,ownHybrid.body.eventId);
  await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE session_id=$1',[presenter.session]);
  assert.equal((await post(route,signedNow(head,hybrid),head)).status,403);
  passed('hybrid QR and personal punches require review, prevent replay and reject altered, future and revoked passes');
  console.log(JSON.stringify({passed:total,failed:0,synthetic:true,automaticVerifiedOfflineEvents:0}));
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await pool.end();}
}
main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
