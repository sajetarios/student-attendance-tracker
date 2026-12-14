'use strict';
const crypto=require('node:crypto');
const {trustedDepartmentPoint}=require('./staff-lunch-campus');
const {withinWindow,localTime}=require('./staff-lunch-windows');
const {hashLunchChallenge}=require('./staff-lunch-challenge');
const uuid=hex=>[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);

// A separate key per session, date, slot and location. Only short-lived
// outputs leave the server. A reserved UUID version forces review on all paths.
function rotationKey(row){
 const secret=Buffer.from(process.env.ATTENDIGO_OFFLINE_SIGNING_KEY||'','base64');
 if(secret.length<32)throw Error('Offline issuer unavailable');
 return crypto.hkdfSync('sha256',secret,'attendigo:lunch:review:v1',JSON.stringify([
  row.school_id,row.department_id,row.presenter_user_id,row.assignment_id,row.session_id,
  row.school_date,row.dtr_slot,row.point,row.config]),32);
}
function rotation(key,assignment,seconds){
 const mac=crypto.createHmac('sha256',key).update(String(seconds)).digest();
 const hex=seconds.toString(16).padStart(8,'0')+mac.subarray(0,12).toString('hex');
 const id=uuid(hex.slice(0,12)+'8'+hex.slice(13,16)+'a'+hex.slice(17));
 const token=Buffer.concat([Buffer.from(assignment.replaceAll('-',''),'hex'),mac.subarray(12,28)]).toString('base64url');
 return {id,token};
}
async function grants(db,auth,date,assignment=null){
 const result=await db.query(`SELECT a.school_id,a.department_id,a.presenter_user_id,a.assignment_id,
  a.school_date::text AS school_date,a.dtr_slot,a.assigned_at,s.session_id,s.created_at,s.expires_at,
  g.setting_value AS point,c.setting_value AS config
  FROM staff_lunch_presenter_assignments a
  JOIN school_users u ON u.school_id=a.school_id AND u.user_id=a.presenter_user_id AND u.department_id=a.department_id
  JOIN school_departments d ON d.school_id=a.school_id AND d.department_id=a.department_id
  JOIN user_sessions s ON s.school_id=a.school_id AND s.school_user_id=u.user_id AND s.principal_type='SCHOOL'
  JOIN school_settings g ON g.school_id=a.school_id AND g.setting_key='staff_lunch_geo_'||a.department_id::text
  LEFT JOIN school_settings c ON c.school_id=a.school_id AND c.setting_key='staff_lunch_config_'||a.department_id::text
  WHERE a.school_id=$1 AND a.department_id=$2 AND a.school_date=$3 AND a.revoked_at IS NULL
  AND u.active AND u.role='TEACHER' AND NOT u.must_change_password AND d.active AND d.department_code<>'UNASSIGNED'
  AND s.revoked_at IS NULL AND s.mfa_version::text IS NOT DISTINCT FROM (u.privileged_mfa->>'version')
  AND (($4::uuid IS NULL AND a.presenter_user_id=$5 AND s.session_id=$6) OR a.assignment_id=$4)
  FOR SHARE OF a,u,d,s,g`,[auth.schoolId,auth.departmentId,date,assignment,auth.userId,auth.sessionId]);
 const valid=[];
 for(const row of result.rows){
  if(row.config?.enabled===false||!await trustedDepartmentPoint(db,row.school_id,row.point))continue;
  valid.push(row);
 }
 return valid;
}
function registerHybrid(app,pool,authenticate,presenter){
 app.get('/api/staff-attendance/lunch/offline-pass',authenticate,presenter,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const auth=req.auth;
  if(auth.type!=='SCHOOL_USER'||auth.role!=='TEACHER'||auth.mustChangePassword||!auth.sessionId||!auth.departmentId)
   return res.status(403).json({error:'A current teacher assignment is required.'});
  try{
   const now=Date.now(),date=day(now),slots={};
   const end=Date.parse(date+'T00:00:00+08:00')+86400000;
   for(const row of await grants(pool,auth,date)){
    const key=rotationKey(row),codes={},until=Math.min(end,Date.parse(row.expires_at));
    for(let t=Math.floor(now/30000)*30000;t<until;t+=30000){
     if(!withinWindow(row.config?.windows,row.dtr_slot,localTime(new Date(t))))continue;
     codes[t/1000]=rotation(key,row.assignment_id,t/1000);
    }
    const {latitude,longitude,radiusMeters}=row.point;
    if(Object.keys(codes).length)slots[row.dtr_slot]={codes,until,point:{latitude,longitude,radiusMeters}};
   }
   return res.json({date,schoolId:auth.schoolId,accountId:auth.userId,departmentId:auth.departmentId,
    epoch:crypto.createHash('sha256').update('attendigo-offline-session-v1:'+auth.sessionId).digest('base64url'),slots});
  }catch{return res.status(503).json({error:'Offline Lunch QR preparation unavailable.'});}
 });
}
async function materialize(db,auth,item,capture){
 const seconds=parseInt(item.challengeId.slice(0,8),16),start=seconds*1000;
 if(seconds%30||capture<start||capture>=start+90000||day(start)!==day(capture))return false;
 const assignment=uuid(Buffer.from(item.token,'base64url').subarray(0,16).toString('hex'));
 for(const row of await grants(db,auth,day(start),assignment)){
  if(capture<Date.parse(row.assigned_at)||capture<Date.parse(row.created_at)||capture>=Date.parse(row.expires_at)||
    !withinWindow(row.config?.windows,row.dtr_slot,localTime(new Date(start)))||
    !withinWindow(row.config?.windows,row.dtr_slot,localTime(new Date(capture))))continue;
  const code=rotation(rotationKey(row),assignment,seconds);
  if(code.id!==item.challengeId||!crypto.timingSafeEqual(Buffer.from(code.token),Buffer.from(item.token)))continue;
  await db.query(`INSERT INTO staff_attendance_challenges
   (challenge_id,school_id,presenter_user_id,dtr_slot,school_date,challenge_hash,issued_at,expires_at,department_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(challenge_id) DO NOTHING`,
   [code.id,row.school_id,row.presenter_user_id,row.dtr_slot,row.school_date,hashLunchChallenge(code.token),
    new Date(start),new Date(start+60000),row.department_id]);
  return true;
 }
 return false;
}
module.exports={registerHybrid,materialize,rotation};
