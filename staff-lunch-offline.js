'use strict';
// Reconcile device-signed captures of existing Lunch QR challenges. A valid
// device proof is evidence for independent review, never a trusted DTR clock.
const crypto=require('node:crypto');
const {verifyOfflineLease}=require('./offline-authorization-lease');
const {hashLunchChallenge}=require('./staff-lunch-challenge');
const {trustedDepartmentPoint}=require('./staff-lunch-campus');
const {classifyDepartmentPresence}=require('./staff-lunch-location');
const {localTime,withinWindow,officialScheduleDecision}=require('./staff-lunch-windows');
const {partialDutySlotAllowed}=require('./staff-leave-sessions');
const {rollbackTransaction,logSecurityError}=require('./auth-security');
const UUID=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const OP_ID=/^[A-Za-z0-9_.:-]{8,160}$/;
const ROLES=new Set(['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN']);
const MAX_SYNC_MS=7*24*60*60*1000;
const captureBytes=item=>JSON.stringify(['attendigo:offline-lunch-capture:v1',item.operationId,
 item.challengeId,item.token,item.capturedAtDevice,JSON.stringify(item.location??null),item.expectedSchoolId,item.expectedStaffUserId]);
const payloadDigest=item=>crypto.createHash('sha256').update(JSON.stringify([item.operationId,item.challengeId,
 item.token,item.capturedAtDevice,item.location??null,item.expectedSchoolId,item.expectedStaffUserId,item.proof])).digest('hex');
const sessionEpoch=id=>crypto.createHash('sha256').update('attendigo-offline-session-v1:'+String(id)).digest('base64url');
function verifyCaptureProof(item,auth,issuer,now=Date.now()){
 try{
  const proof=item.proof,capture=Date.parse(item.capturedAtDevice);
  if(!proof||typeof proof.lease?.payload!=='string'||proof.lease.payload.length>4096||
   !/^[A-Za-z0-9_-]{86}$/.test(proof.signature)||!Number.isFinite(capture)||capture>now||now-capture>MAX_SYNC_MS||
   !ROLES.has(auth.role)||item.expectedSchoolId!==String(auth.schoolId)||item.expectedStaffUserId!==String(auth.userId))return null;
  const decoded=JSON.parse(Buffer.from(proof.lease.payload,'base64url').toString('utf8'));
  const expected={role:auth.role,schoolId:String(auth.schoolId),accountId:String(auth.userId),
   departmentId:auth.departmentId==null?null:String(auth.departmentId),epoch:decoded.epoch};
  const claims=verifyOfflineLease({lease:proof.lease,trustedIssuer:issuer,expected,devicePublicKey:proof.devicePublicKey,
   now:capture,lastObservedAt:capture});
  if(!claims)return null;
  const key=crypto.createPublicKey({key:proof.devicePublicKey,format:'jwk'});
  if(!crypto.verify('sha256',Buffer.from(captureBytes(item)),{key,dsaEncoding:'ieee-p1363'},Buffer.from(proof.signature,'base64url')))return null;
  return claims;
 }catch{return null;}
}
function receiptResponse(row,auth){
 const details=row.details||{};
 return {recorded:true,pendingVerification:details.status!=='VERIFIED',status:details.status||'PENDING_VERIFICATION',
  eventId:details.eventId,slot:details.slot,schoolDate:details.schoolDate,occurredAt:details.occurredAt,
  alreadyRecorded:row.outcome==='DUPLICATE',
  receipt:{receiptId:row.receipt_id,schoolId:String(auth.schoolId),accountId:String(auth.userId),
   operationId:row.operation_id,operationType:'LUNCH_OFFLINE_QR',outcome:row.outcome,payloadSha256:row.payload_sha256}};
}
function registerStaffLunchOfflineRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 app.post('/api/staff-attendance/lunch/offline-redeem',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'),async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const auth=req.auth,item=req.body||{};
  if(auth?.type!=='SCHOOL_USER'||!ROLES.has(auth.role)||auth.mustChangePassword)
   return res.status(403).json({error:'An active staff account is required.',code:'AUTH_REQUIRED'});
  if(typeof item.challengeId!=='string'||!OP_ID.test(String(item.operationId||''))||!UUID.test(String(item.challengeId||''))||
   typeof item.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(item.token)||
   typeof item.capturedAtDevice!=='string'||!Number.isFinite(Date.parse(item.capturedAtDevice))||
   (item.location!=null&&(typeof item.location!=='object'||Array.isArray(item.location)))||
   JSON.stringify(item.location??null).length>4096||JSON.stringify(item.proof??null).length>8192)
   return res.status(400).json({error:'Invalid saved lunch scan.',code:'INVALID_CAPTURE'});
  if(item.expectedSchoolId!==String(auth.schoolId)||item.expectedStaffUserId!==String(auth.userId))
   return res.status(409).json({error:'Sign in to the original staff account to synchronize this scan.',code:'ACCOUNT_MISMATCH'});
  let issuer;
  try{
   const privateKey=crypto.createPrivateKey({key:Buffer.from(process.env.ATTENDIGO_OFFLINE_SIGNING_KEY||'','base64'),format:'der',type:'pkcs8'});
   if(privateKey.asymmetricKeyType!=='ec'||privateKey.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error('Unavailable issuer');
   issuer=crypto.createPublicKey(privateKey).export({format:'jwk'});
  }catch{return res.status(503).json({error:'Offline scan verification is temporarily unavailable.',code:'OFFLINE_SIGNING_UNAVAILABLE'});}
  const claims=verifyCaptureProof(item,auth,issuer);
  if(!claims)return res.status(403).json({error:'The saved scan has no valid staff device proof or its capture authorization expired.',code:'INVALID_CAPTURE_PROOF'});
  const digest=payloadDigest(item),capture=new Date(item.capturedAtDevice);
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   const deny=async(status,error,code)=>{await client.query('ROLLBACK');return res.status(status).json({error,code});};
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',
    [String(auth.schoolId),'offline-lunch-operation:'+item.operationId]);
   const prior=await client.query(`SELECT receipt_id,operation_id,actor_type,actor_id,operation_type,payload_sha256,outcome,details
    FROM offline_sync_receipts WHERE school_id=$1 AND operation_id=$2`,[auth.schoolId,item.operationId]);
   if(prior.rowCount){
    const row=prior.rows[0];
    if(row.actor_type!=='SCHOOL_USER'||row.actor_id!==String(auth.userId)||row.operation_type!=='LUNCH_OFFLINE_QR'||row.payload_sha256!==digest)
     return await deny(409,'This operation ID belongs to different saved data.','OPERATION_ID_CONFLICT');
    await client.query('COMMIT');return res.json(receiptResponse(row,auth));
   }
   // Expiry after the capture is allowed. Explicit sign-out, password/MFA
   // revocation or account reassignment is not. No session token is read.
   const sessions=await client.query(`SELECT us.session_id,su.role,su.department_id,su.must_change_password
    FROM user_sessions us
    JOIN school_users su ON su.school_id=us.school_id AND su.user_id=us.school_user_id AND su.active=TRUE
    WHERE us.school_id=$1 AND us.school_user_id=$2 AND us.principal_type='SCHOOL'
      AND us.revoked_at IS NULL AND us.created_at<=$3 AND us.expires_at>$3
      AND us.mfa_version::text IS NOT DISTINCT FROM (su.privileged_mfa->>'version')
    FOR SHARE OF us,su`,[auth.schoolId,auth.userId,capture]);
   const original=sessions.rows.find(row=>sessionEpoch(row.session_id)===claims.epoch);
   if(!original||original.must_change_password||original.role!==auth.role||String(original.department_id||'')!==String(auth.departmentId||''))
    return await deny(403,'The original scan session was revoked or the staff account changed. Ask your attendance reviewer.','CAPTURE_SESSION_REVOKED');
   const hybrid=item.challengeId[14]==='8';
   if(hybrid&&!await require('./staff-lunch-hybrid').materialize(client,auth,item,capture.getTime()))
    return await deny(403,'This offline QR expired or its presenter access changed. Ask your attendance reviewer.','INVALID_LUNCH_QR');
   const challengeResult=await client.query(`SELECT c.challenge_id,c.dtr_slot,c.school_date::text AS school_date,
    c.challenge_hash,c.issued_at,c.expires_at,c.revoked_at,c.department_id,c.presenter_user_id,
    p.active AS presenter_active,p.role AS presenter_role,p.department_id AS presenter_department_id,
    d.active AS department_active,
    EXISTS(SELECT 1 FROM staff_lunch_presenter_assignments a
     WHERE a.school_id=c.school_id AND a.presenter_user_id=c.presenter_user_id AND a.department_id=c.department_id
       AND a.school_date=c.school_date AND a.dtr_slot=c.dtr_slot AND a.revoked_at IS NULL AND a.assigned_at<=$3) AS assigned
    FROM staff_attendance_challenges c
    JOIN school_users p ON p.school_id=c.school_id AND p.user_id=c.presenter_user_id
    JOIN school_departments d ON d.school_id=c.school_id AND d.department_id=c.department_id
    WHERE c.school_id=$1 AND c.challenge_id=$2 FOR SHARE OF c,p,d`,[auth.schoolId,item.challengeId,capture]);
   const challenge=challengeResult.rows[0];
   if(!challenge)return await deny(403,'The saved QR does not belong to this school.','INVALID_LUNCH_QR');
   const received=Buffer.from(hashLunchChallenge(item.token),'hex');
   const expected=Buffer.from(String(challenge.challenge_hash||''),'hex');
   if(expected.length!==32||!crypto.timingSafeEqual(expected,received))return await deny(403,'The saved QR token is invalid.','INVALID_LUNCH_QR');
   if(!auth.departmentId||challenge.department_id!==auth.departmentId)
    return await deny(403,'Use your own department Lunch QR.','DEPARTMENT_MISMATCH');
   if(challenge.revoked_at||!challenge.assigned||!challenge.presenter_active||challenge.presenter_role!=='TEACHER'||
    challenge.presenter_department_id!==challenge.department_id||!challenge.department_active)
    return await deny(409,'The presenter authorization was revoked or changed. Ask your attendance reviewer.','PRESENTER_REVOKED');
   const issued=Date.parse(challenge.issued_at),expires=Date.parse(challenge.expires_at);
   const captureDate=new Date(capture.getTime()+8*60*60*1000).toISOString().slice(0,10);
   if(!['AM_OUT','PM_IN'].includes(challenge.dtr_slot)||!Number.isFinite(issued)||!Number.isFinite(expires)||
    expires<=issued||expires-issued>300000||capture.getTime()<issued||capture.getTime()>=expires+90000||captureDate!==challenge.school_date)
    return await deny(410,'This QR was not valid at the saved capture time. Ask your attendance reviewer.','QR_EXPIRED_AT_CAPTURE');
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
    [auth.schoolId+':lunch:'+auth.userId+':'+challenge.school_date+':'+challenge.dtr_slot]);
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[auth.schoolId+':leave:'+auth.userId]);
   const existing=await client.query(`SELECT e.event_id,e.verification_status,e.occurred_at
    FROM staff_attendance_events e
    WHERE e.school_id=$1 AND e.staff_user_id=$2 AND e.event_kind='DTR_SLOT' AND e.school_date=$3::date AND e.dtr_slot=$4
      AND (e.verification_status IN ('VERIFIED','PENDING_VERIFICATION') OR EXISTS(
       SELECT 1 FROM staff_attendance_challenge_redemptions r WHERE r.school_id=e.school_id AND r.event_id=e.event_id
        AND r.challenge_id=$5 AND r.staff_user_id=$2))
    ORDER BY CASE e.verification_status WHEN 'VERIFIED' THEN 0 WHEN 'PENDING_VERIFICATION' THEN 1 ELSE 2 END,e.created_at
    LIMIT 1`,[auth.schoolId,auth.userId,challenge.school_date,challenge.dtr_slot,item.challengeId]);
   const saveReceipt=async(event,outcome,flags=[])=>{
    const details={eventId:event.event_id,status:event.verification_status,slot:challenge.dtr_slot,
     schoolDate:challenge.school_date,occurredAt:event.occurred_at,provenance:'OFFLINE_DEVICE_SIGNED_CAPTURE',flags};
    const result=await client.query(`INSERT INTO offline_sync_receipts(school_id,operation_id,actor_type,actor_id,operation_type,payload_sha256,outcome,details)
     VALUES($1,$2,'SCHOOL_USER',$3,'LUNCH_OFFLINE_QR',$4,$5,$6::jsonb)
     RETURNING receipt_id,operation_id,payload_sha256,outcome,details`,[auth.schoolId,item.operationId,String(auth.userId),digest,outcome,JSON.stringify(details)]);
    return result.rows[0];
   };
   if(existing.rowCount){
    if(existing.rows[0].verification_status==='REJECTED')return await deny(409,'This lunch scan was already rejected. Ask your attendance reviewer.','SCAN_PREVIOUSLY_REJECTED');
    const receipt=await saveReceipt(existing.rows[0],'DUPLICATE');
    await client.query('COMMIT');return res.json(receiptResponse(receipt,auth));
   }
   const settings=await client.query(`SELECT setting_key,setting_value FROM school_settings WHERE school_id=$1 AND setting_key=ANY($2::text[])`,
    [auth.schoolId,['staff_lunch_config_'+challenge.department_id,'staff_lunch_geo_'+challenge.department_id]]);
   const config=settings.rows.find(row=>row.setting_key==='staff_lunch_config_'+challenge.department_id)?.setting_value||{};
   const point=settings.rows.find(row=>row.setting_key==='staff_lunch_geo_'+challenge.department_id)?.setting_value;
   const trusted=await trustedDepartmentPoint(client,auth.schoolId,point);
   const presence=classifyDepartmentPresence(trusted,item.location,capture.getTime());
   const flags=['OFFLINE_CAPTURE_REQUIRES_INDEPENDENT_REVIEW'];
   if(hybrid)flags.push('OFFLINE_PRESENTER_GPS_NOT_SERVER_VERIFIED');
   if(config.enabled===false)flags.push('LUNCH_QR_DISABLED');
   if(challenge.presenter_user_id===auth.userId)flags.push('SELF_SCAN_BY_PRESENTER');
   if(!withinWindow(config.windows,challenge.dtr_slot,localTime(capture)))flags.push('OUTSIDE_DEPARTMENT_QR_WINDOW');
   if(!presence.verified)flags.push(presence.reason);
   const schedule=await officialScheduleDecision(client,{schoolId:auth.schoolId,staffUserId:auth.userId,
    date:challenge.school_date,slot:challenge.dtr_slot,time:localTime(capture)});
   if(schedule)flags.push(schedule);
   const leave=await client.query(`SELECT leave_session FROM staff_form48_approved_leaves
    WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$3::date AND end_date>=$3::date
    UNION ALL SELECT 'FULL' FROM school_users WHERE school_id=$1 AND user_id=$2 AND teacher_status='ON_LEAVE'
     AND leave_start_date<=$3::date AND expected_return_date>=$3::date LIMIT 1`,[auth.schoolId,auth.userId,challenge.school_date]);
   if(leave.rowCount&&!(['AM','PM'].includes(leave.rows[0].leave_session)&&await partialDutySlotAllowed(client,auth.schoolId,auth.userId,challenge.school_date,challenge.dtr_slot,capture)))flags.push('APPROVED_LEAVE_CONFLICT');
   const ob=await client.query(`SELECT 1 FROM staff_official_business_requests WHERE school_id=$1 AND staff_user_id=$2 AND status='APPROVED'
    AND starts_at<=$3 AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END)>$3 LIMIT 1`,[auth.schoolId,auth.userId,capture]);
   if(ob.rowCount)flags.push('APPROVED_OB_CONFLICT');
   const closed=await client.query(`SELECT 1 FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date AND exception_type='CLOSED' LIMIT 1`,[auth.schoolId,challenge.school_date]);
   if(closed.rowCount)flags.push('CLOSED_SCHOOL_DAY');
   const eventId=crypto.randomUUID();
   const inserted=await client.query(`INSERT INTO staff_attendance_events(event_id,school_id,staff_user_id,event_kind,dtr_slot,school_date,
    occurred_at,source,verification_status,verification_method,actor_user_id,client_event_key,device_capture_at,notes)
    VALUES($1,$2,$3,'DTR_SLOT',$4,$5::date,$6,'SELF_SERVICE','PENDING_VERIFICATION',NULL,$3,$1,$6,$7)
    RETURNING event_id,verification_status,occurred_at`,[eventId,auth.schoolId,auth.userId,challenge.dtr_slot,challenge.school_date,capture,
    'OFFLINE_DEVICE_SIGNED_CAPTURE: '+[...new Set(flags)].join(', ')]);
   await client.query(`INSERT INTO staff_attendance_challenge_redemptions(school_id,challenge_id,staff_user_id,event_id) VALUES($1,$2,$3,$4)`,
    [auth.schoolId,item.challengeId,auth.userId,eventId]);
   await client.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details)
    VALUES($1,$2,'LUNCH_OFFLINE_SCAN_REVIEW_REQUIRED','STAFF_ATTENDANCE_EVENT',$3,$4::jsonb)`,[auth.schoolId,auth.userId,eventId,JSON.stringify({
     operationId:item.operationId,challengeId:item.challengeId,capturedAtDevice:item.capturedAtDevice,payloadSha256:digest,
     provenance:'OFFLINE_DEVICE_SIGNED_CAPTURE',departmentId:challenge.department_id,slot:challenge.dtr_slot,
     schoolDate:challenge.school_date,flags:[...new Set(flags)],locationEvidence:presence,
     device:claims.device,sessionEpoch:claims.epoch})]);
   const receipt=await saveReceipt(inserted.rows[0],'REVIEW_REQUIRED',[...new Set(flags)]);
   await client.query('COMMIT');return res.status(201).json(receiptResponse(receipt,auth));
  }catch(error){
   client=await rollbackTransaction(client);logSecurityError('Offline lunch reconciliation failed:',error);
   return res.status(503).json({error:'Saved lunch scan could not be confirmed. Keep it on this device and retry.',code:'TEMPORARY_SERVICE_FAILURE'});
  }finally{client?.release();}
 });
}
module.exports={registerStaffLunchOfflineRoutes,verifyCaptureProof,captureBytes,payloadDigest,sessionEpoch};
