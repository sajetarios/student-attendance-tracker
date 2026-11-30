'use strict';
// A synchronized offline capture is not a server-clock event. Preserve its
// provenance; only a valid school/device lease, explicit guard direction,
// current registered image, and conflict-free history permit promotion.
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {verifyOfflineLease}=require('./offline-authorization-lease');
const {decideNextGateEvent}=require('./gate-event-decision');
const MAX_PHOTO=256*1024;
const MAX_SNAPSHOT_PHOTOS=24*1024*1024;
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
function mimeOf(b){
 if(!Buffer.isBuffer(b)||b.length<12||b.length>MAX_PHOTO)return null;
 if(b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
 if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';
 return null;
}
function photoProjection(bytes){
 const mime=mimeOf(bytes);
 return mime?{photoDataUrl:'data:'+mime+';base64,'+bytes.toString('base64'),photoDigest:sha(bytes)}:null;
}
async function registeredPhoto(db,schoolId,kind,id,legacyPath){
 const p=await db.query('SELECT thumb_data FROM official_profile_photos WHERE school_id=$1 AND subject_kind=$2 AND subject_id=$3',[schoolId,kind,String(id)]);
 if(p.rowCount)return photoProjection(p.rows[0].thumb_data);
 if(typeof legacyPath!=='string'||!legacyPath)return null;
 const root=path.join(__dirname,'storage',kind==='STAFF'?'teacher-photos':'student-photos');
 const file=path.resolve(root,legacyPath);
 if(!file.startsWith(root+path.sep))return null;
 try{
  const real=await fs.realpath(file);
  if(!real.startsWith(root+path.sep)||(await fs.stat(real)).size>MAX_PHOTO)return null;
  return photoProjection(await fs.readFile(real));
 }catch{return null;}
}
async function addGatePhotos(db,schoolId,directory,learners,staff){
 // Keep photos in the role-scoped encrypted snapshot; never public SW caches.
 // Read in one query, not one request per learner. Allocate a deterministic
 // budget, prioritizing staff. Missing/oversized photos remain review-only.
 const ids=[...learners.map(r=>String(r.studentId)),...staff.map(r=>String(r.userId))];
 const rows=ids.length?(await db.query(
  'SELECT subject_kind,subject_id,thumb_data FROM official_profile_photos WHERE school_id=$1 AND subject_kind IN (\'STAFF\',\'STUDENT\') AND subject_id=ANY($2::text[]) AND octet_length(thumb_data)<=$3',
  [schoolId,ids,MAX_PHOTO])).rows:[];
 const map=new Map(rows.map(r=>[r.subject_kind+':'+r.subject_id,r.thumb_data]));
 const legacy=new Map([...staff.map(r=>['STAFF:'+r.userId,r.legacyPhotoPath]),...learners.map(r=>['STUDENT:'+r.studentId,r.legacyPhotoPath])]);
 let budget=MAX_SNAPSHOT_PHOTOS,count=0,missing=0;
 for(const item of [...directory.staff,...directory.learners]){
  const key=item.kind+':'+item.id;
  let photo=photoProjection(map.get(key));
  if(!photo&&item.hasPhoto&&legacy.get(key)&&budget>0)photo=await registeredPhoto(db,schoolId,item.kind,item.id,legacy.get(key));
  if(photo&&photo.photoDataUrl.length<=budget){Object.assign(item,photo);budget-=photo.photoDataUrl.length;count++;}
  else if(item.hasPhoto)missing++;
 }
 directory.photoCoverage={cached:count,unavailable:missing};
}
const captureBytes=item=>JSON.stringify(['attendigo:offline-gate:v1',item.eventId,item.qr,item.capturedAtDevice,item.direction,item.photoDigest]);
function verifyCapture(item,auth,now=Date.now(),key=process.env.ATTENDIGO_OFFLINE_SIGNING_KEY){
 try{
  const proof=item.proof;
  if(!proof||item.photoVerified!==true||!['TIME_IN','TIME_OUT'].includes(item.direction)||
     !/^[a-f0-9]{64}$/.test(item.photoDigest)||!/^[-_A-Za-z0-9]{86}$/.test(proof.signature))return false;
  const capture=Date.parse(item.capturedAtDevice);
  if(!Number.isFinite(capture)||capture>now||now-capture>12*3600000)return false;
  const issuer=crypto.createPublicKey(crypto.createPrivateKey({key:Buffer.from(key,'base64'),format:'der',type:'pkcs8'})).export({format:'jwk'});
  if(typeof proof.lease?.payload!=='string'||proof.lease.payload.length>4096)return false;
  const claims=JSON.parse(Buffer.from(proof.lease.payload,'base64url').toString('utf8'));
  const expected={role:'GATE_KEEPER',schoolId:String(auth.schoolId),accountId:String(auth.userId),
   departmentId:auth.departmentId==null?null:String(auth.departmentId),epoch:claims.epoch};
  const verified=verifyOfflineLease({lease:proof.lease,trustedIssuer:issuer,expected,devicePublicKey:proof.devicePublicKey,now:capture,lastObservedAt:capture});
  if(!verified)return false;
  const publicKey=crypto.createPublicKey({key:proof.devicePublicKey,format:'jwk'});
  return crypto.verify('sha256',Buffer.from(captureBytes(item)),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(proof.signature,'base64url'));
 }catch{return false;}
}
async function promoteGateCapture(client,{item,auth,subject,schoolDate}){
 const schoolId=auth.schoolId,actor=auth.userId,staff=item.kind==='STAFF',id=subject.id;
 const time=item.timestamp,original=item.original;
 if(!verifyCapture(original,auth))return {status:'REVIEW_REQUIRED',reason:'Unverified offline identity or capture proof.'};
 const photo=await registeredPhoto(client,schoolId,item.kind,id,subject.legacy_photo_path);
 if(!photo||photo.photoDigest!==original.photoDigest)return {status:'REVIEW_REQUIRED',reason:'Registered photo missing or changed since offline verification.'};
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[String(schoolId),staff?String(id):'STUDENT_GATE:'+id]);
 const calendar=await client.query('SELECT exception_type,dismissal_time FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date',[schoolId,schoolDate]);
 const localTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(time));
 if(calendar.rows.some(r=>r.exception_type==='CLOSED'||(!staff&&r.exception_type==='SHORTENED_DAY'&&original.direction==='TIME_IN'&&r.dismissal_time&&localTime>String(r.dismissal_time).slice(0,5))))return {status:'REVIEW_REQUIRED',reason:'School calendar requires review.'};
 const history=staff?await client.query(`SELECT "eventType","occurredAt" FROM (
  SELECT CASE WHEN gate_direction='IN' THEN 'TIME_IN' ELSE 'TIME_OUT' END AS "eventType",occurred_at AS "occurredAt",event_id
  FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND event_kind='GATE_MOVEMENT' AND verification_status='VERIFIED'
  UNION ALL SELECT t.event_type,t.occurred_at,t.event_id FROM teacher_gate_events t WHERE t.school_id=$1 AND t.teacher_user_id=$2 AND t.school_date=$3::date AND t.photo_verified=TRUE
  AND NOT EXISTS(SELECT 1 FROM staff_attendance_events e WHERE e.school_id=t.school_id AND e.legacy_gate_event_id=t.event_id)
 ) history ORDER BY "occurredAt",event_id`,[schoolId,id,schoolDate]):
 await client.query(`SELECT event_type AS "eventType",occurred_at_device AS "occurredAt" FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND school_date=$3::date AND attendance_scope='SCHOOL' AND sync_status='ACCEPTED' ORDER BY occurred_at_device,event_id`,[schoolId,id,schoolDate]);
 const decision=decideNextGateEvent(history.rows),last=history.rows.at(-1);
 if(decision.status!=='READY'||decision.eventType!==original.direction||(!staff&&history.rows.length>=2)||
    (last&&Date.parse(time)-Date.parse(last.occurredAt)<90000))return {status:'REVIEW_REQUIRED',reason:'Duplicate, out-of-order or conflicting gate movement; authorized review required.'};
 if(staff){
  await client.query(`INSERT INTO staff_attendance_events(event_id,school_id,staff_user_id,event_kind,gate_direction,school_date,occurred_at,source,verification_status,verification_method,actor_user_id,client_event_key,notes)
   VALUES($1,$2,$3,'GATE_MOVEMENT',$4,$5::date,$6,'GATEKEEPER','VERIFIED','GUARD_PHOTO',$7,$1,'OFFLINE_DEVICE_SIGNED_CAPTURE')`,[item.eventId,schoolId,id,original.direction==='TIME_IN'?'IN':'OUT',schoolDate,time,actor]);
 }else{
  const meta={source:'gatekeeper-offline-verified',photoVerified:true,timestampSource:'SIGNED_DEVICE_CAPTURE'};
  await client.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date,late,metadata,recorded_by_user_id)
   VALUES($1,$2,$3,$4,'SCHOOL',$5,$6,$7::date,FALSE,$8,$9)`,[item.eventId,schoolId,'PORTAL-'+actor,id,original.direction,time,schoolDate,meta,actor]);
  await client.query(`INSERT INTO school_cloud_sync_outbox(school_id,event_id,payload) SELECT $1,$2,$3::jsonb WHERE EXISTS(SELECT 1 FROM school_cloud_sync_settings WHERE school_id=$1 AND enabled=TRUE) ON CONFLICT(school_id,event_id) DO NOTHING`,
   [schoolId,item.eventId,JSON.stringify({eventId:item.eventId,studentId:id,eventType:original.direction,attendanceScope:'SCHOOL',occurredAt:time,schoolDate,late:false,metadata:meta,student:{studentId:id,fullName:subject.full_name,gradeLevel:subject.grade_level,section:subject.section},period:null})]);
 }
 let autoDtr={status:'NOT_APPLICABLE'};
 if(staff){
  await client.query('SAVEPOINT offline_gate_dtr');
  try{
   autoDtr=await require('./staff-gate-dtr-auto').autoRecordVerifiedGateDtr(client,{schoolId,staffUserId:id,gateEventId:item.eventId,occurredAt:time,schoolDate,actorUserId:actor});
   await client.query('RELEASE SAVEPOINT offline_gate_dtr');
  }catch{
   await client.query('ROLLBACK TO SAVEPOINT offline_gate_dtr');
   await client.query('RELEASE SAVEPOINT offline_gate_dtr');
   autoDtr={status:'REVIEW_REQUIRED',reason:'AUTO_MATCH_UNAVAILABLE'};
  }
 }
 return {status:'GATE_RECORDED',autoDtr,eventType:original.direction,reason:'Verified offline gate movement recorded; timestamp from signed device capture.'};
}
module.exports={addGatePhotos,registeredPhoto,verifyCapture,captureBytes,promoteGateCapture,photoProjection};
