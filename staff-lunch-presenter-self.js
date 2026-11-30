'use strict';
const {randomUUID}=require('node:crypto');
const {localTime,withinWindow,officialScheduleDecision}=require('./staff-lunch-windows');
const {trustedDepartmentPoint}=require('./staff-lunch-campus');
const {classifyDepartmentPresence}=require('./staff-lunch-location');
const {partialDutySlotAllowed}=require('./staff-leave-sessions');
const UUID=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function manilaDate(now=new Date()){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(x=>[x.type,x.value]));
 return p.year+'-'+p.month+'-'+p.day;
}
function registerPresenterSelfLunchRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER')];
 app.get('/api/staff-attendance/lunch/self/status',...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const date=manilaDate(),dept=String(req.auth.departmentId||'');
  if(!UUID.test(dept))return res.status(403).json({error:'Assigned department required.'});
  try{
   const [g,e]=await Promise.all([
    pool.query(`SELECT dtr_slot FROM staff_lunch_presenter_assignments WHERE school_id=$1 AND presenter_user_id=$2 AND department_id=$3 AND school_date=$4::date AND revoked_at IS NULL`,[req.auth.schoolId,req.auth.userId,dept,date]),
    pool.query(`SELECT dtr_slot AS slot,verification_status AS status,occurred_at AS "occurredAt" FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND event_kind='DTR_SLOT' AND dtr_slot IN ('AM_OUT','PM_IN') AND verification_status IN ('VERIFIED','PENDING_VERIFICATION')`,[req.auth.schoolId,req.auth.userId,date])
   ]);
   return res.json({schoolDate:date,authorizedSlots:g.rows.map(x=>x.dtr_slot),events:e.rows});
  }catch(e){console.error('Presenter lunch status:',e.message);return res.status(503).json({error:'Attendance status unavailable.'});}
 });
 app.post('/api/staff-attendance/lunch/self',...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const slot=String(req.body?.slot||''),dept=String(req.auth.departmentId||''),date=manilaDate();
  if(!['AM_OUT','PM_IN'].includes(slot))return res.status(400).json({error:'Invalid lunch slot.'});
  if(!UUID.test(dept)||req.auth.type!=='SCHOOL_USER')return res.status(403).json({error:'Authorized teacher account required.'});
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[req.auth.schoolId+':lunch:'+req.auth.userId+':'+date+':'+slot]);
   const grant=await db.query(`SELECT 1 FROM staff_lunch_presenter_assignments a JOIN school_users u ON u.school_id=a.school_id AND u.user_id=a.presenter_user_id AND u.department_id=a.department_id AND u.active=TRUE AND u.role='TEACHER' JOIN school_departments d ON d.school_id=a.school_id AND d.department_id=a.department_id AND d.active=TRUE AND d.department_code<>'UNASSIGNED' WHERE a.school_id=$1 AND a.presenter_user_id=$2 AND a.department_id=$3 AND a.school_date=$4::date AND a.dtr_slot=$5 AND a.revoked_at IS NULL LIMIT 1 FOR SHARE OF u,d`,[req.auth.schoolId,req.auth.userId,dept,date,slot]);
   if(!grant.rowCount){await db.query('ROLLBACK');return res.status(403).json({error:'You are not an authorized presenter for this slot today.'});}
   const prior=await db.query(`SELECT 1 FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND dtr_slot=$4 AND event_kind='DTR_SLOT' AND verification_status IN ('VERIFIED','PENDING_VERIFICATION') LIMIT 1`,[req.auth.schoolId,req.auth.userId,date,slot]);
   if(prior.rowCount){await db.query('ROLLBACK');return res.status(409).json({error:'This lunch slot is already recorded or pending review.',alreadyRecorded:true});}
   const cfg=await db.query('SELECT setting_value FROM school_settings WHERE school_id=$1 AND setting_key=$2',[req.auth.schoolId,'staff_lunch_config_'+dept]);
   if(cfg.rows[0]?.setting_value?.enabled===false){await db.query('ROLLBACK');return res.status(403).json({error:'Department lunch QR is disabled.'});}
   const clock=await db.query('SELECT clock_timestamp() AS now');
   const serverNow=new Date(clock.rows[0].now),time=localTime(serverNow);
   if(!withinWindow(cfg.rows[0]?.setting_value?.windows,slot,time)){await db.query('ROLLBACK');return res.status(403).json({error:'Outside the department lunch attendance window.'});}
   const official=await officialScheduleDecision(db,{schoolId:req.auth.schoolId,staffUserId:req.auth.userId,date,slot,time});
   if(official){await db.query('ROLLBACK');return res.status(403).json({error:'Outside the official DTR schedule.',code:official});}
   const loc=await db.query('SELECT setting_value AS point FROM school_settings WHERE school_id=$1 AND setting_key=$2',[req.auth.schoolId,'staff_lunch_geo_'+dept]);
   const trusted=await trustedDepartmentPoint(db,req.auth.schoolId,loc.rows[0]?.point);
   const presence=classifyDepartmentPresence(trusted,req.body?.location,serverNow.getTime());
   if(!presence.verified){await db.query('ROLLBACK');return res.status(422).json({error:'Fresh, precise department GPS verification required. Retry or use supervised Gatekeeper scanning.',code:presence.reason});}
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[req.auth.schoolId+':leave:'+req.auth.userId]);
   const leave=await db.query(`SELECT 1,leave_session FROM staff_form48_approved_leaves WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$3::date AND end_date>=$3::date UNION ALL SELECT 1,'FULL' AS leave_session FROM school_users WHERE school_id=$1 AND user_id=$2 AND teacher_status='ON_LEAVE' AND leave_start_date<=$3::date AND expected_return_date>=$3::date LIMIT 1`,[req.auth.schoolId,req.auth.userId,date]);
   if(leave.rowCount&&!(['AM','PM'].includes(leave.rows[0]?.leave_session)&&await partialDutySlotAllowed(db,req.auth.schoolId,req.auth.userId,date,slot,serverNow))){await db.query('ROLLBACK');return res.status(409).json({error:'Approved leave conflicts with this DTR slot.'});}
   const [ob,closed]=await Promise.all([
    db.query(`SELECT 1 FROM staff_official_business_requests WHERE school_id=$1 AND staff_user_id=$2 AND status='APPROVED' AND starts_at<=$3 AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END)>$3 LIMIT 1`,[req.auth.schoolId,req.auth.userId,serverNow]),
    db.query(`SELECT 1 FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date AND exception_type='CLOSED' LIMIT 1`,[req.auth.schoolId,date])
   ]);
   if(ob.rowCount||closed.rowCount){await db.query('ROLLBACK');return res.status(409).json({error:'Approved Official Business or a closed school day conflicts with this punch.'});}
   const eventId=randomUUID();
   const added=await db.query(`INSERT INTO staff_attendance_events(event_id,school_id,staff_user_id,event_kind,dtr_slot,school_date,occurred_at,source,verification_status,verification_method,actor_user_id,client_event_key,notes) VALUES($1,$2,$3,'DTR_SLOT',$4,$5,NOW(),'SELF_SERVICE','VERIFIED','PRESENTER_GPS',$3,$6,$7) ON CONFLICT DO NOTHING RETURNING occurred_at AS "occurredAt"`,[eventId,req.auth.schoolId,req.auth.userId,slot,date,randomUUID(),'Presenter self-punch verified by department GPS and assigned presenter grant']);
   if(!added.rowCount){await db.query('ROLLBACK');return res.status(409).json({error:'This lunch slot was already recorded.',alreadyRecorded:true});}
   await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,'LUNCH_PRESENTER_SELF_VERIFIED','STAFF_ATTENDANCE_EVENT',$3,$4::jsonb)`,[req.auth.schoolId,req.auth.userId,eventId,JSON.stringify({slot,schoolDate:date,departmentId:dept,presence:presence.reason,distanceMeters:presence.distanceMeters??null,accuracyMeters:presence.accuracyMeters??null})]);
   await db.query('COMMIT');
   return res.status(201).json({eventId,slot,schoolDate:date,status:'VERIFIED',occurredAt:added.rows[0].occurredAt});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});if(e.code==='23505')return res.status(409).json({error:'This DTR slot is already recorded.',alreadyRecorded:true});console.error('Presenter self punch:',e.message);return res.status(503).json({error:'Unable to record lunch attendance.'});}
  finally{db.release();}
 });
}
module.exports={registerPresenterSelfLunchRoutes};
