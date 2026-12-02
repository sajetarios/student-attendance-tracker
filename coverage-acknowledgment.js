'use strict';
const {randomUUID}=require('node:crypto');
const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const lock=(db,school)=>db.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[school]);
const labels={ACCEPTED:'Coverage accepted',DECLINED:'Coverage declined — reassign',EXPIRED:'Coverage not accepted before class',CANCELLED:'Coverage request cancelled',UNAVAILABLE:'Coverage needs reassignment'};
async function notice(db,school,user,id,kind,title,body,status){
 if(!user)return;
 await db.query(`SELECT attendigo_notify($1,'SCHOOL_USER',$2,$3,'SYSTEM',$4,$5,'COVERAGE_ACK',$6,$7,'/portal.html#classCoverageRequests')`,
 [school,user,'class-cover:'+id+':'+kind+':'+user,title,body,id,status]);
}
async function report(db,o,status){
 const text=(o.source==='OB'?'Official Business':'Leave')+' class on '+String(o.class_date).slice(0,10)+' at '+String(o.start_time).slice(0,5)+' — '+labels[status]+'.';
 for(const u of new Set([o.assigned_by_user_id,o.original_user_id,o.substitute_user_id])) {
  await notice(db,o.school_id,u,o.offer_id,status,labels[status],text,status);
 }
 // The request remains actionable until a real decision, not merely a read.
 await db.query(`UPDATE user_notifications SET status=$3,updated_at=NOW()
 WHERE school_id=$1 AND request_id=$2 AND request_type='COVERAGE_ACK' AND status='PENDING'`,
 [o.school_id,o.offer_id,status]);
}
async function closeStale(db,school){
 const rows=await db.query(`UPDATE class_coverage_offers q SET status=CASE
 WHEN (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED' ELSE 'CANCELLED' END,
 responded_at=NOW()
 WHERE q.school_id=$1 AND q.status='PENDING' AND (
 (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp()
 OR (q.source='OB' AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN staff_official_business_requests o
 ON o.school_id=c.school_id AND o.request_id=c.request_id WHERE c.school_id=q.school_id AND c.coverage_id=q.coverage_id
 AND o.request_id=q.request_id AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'))
 OR (q.source='LEAVE' AND NOT EXISTS(SELECT 1 FROM staff_leave_requests r WHERE r.school_id=q.school_id
 AND r.request_id=q.request_id AND r.status='APPROVED' AND q.class_date BETWEEN r.start_date AND r.end_date)))
 RETURNING q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date`,[school]);
 for(const o of rows.rows)await report(db,o,o.status);
}
async function queueCoverageOffer(db,o){
 if(!o.assignedBy)return false;
 await closeStale(db,o.schoolId);
 const id=randomUUID();
 const r=await db.query(`INSERT INTO class_coverage_offers
 (offer_id,school_id,source,request_id,coverage_id,period_id,class_date,start_time,end_time,original_user_id,substitute_user_id,assigned_by_user_id)
 SELECT $1,$2,$3,$4,$5,$6,$7::date,$8::time,$9::time,$10,$11,$12
 WHERE ($7::date+$8::time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM class_coverage_offers q WHERE q.school_id=$2 AND q.substitute_user_id=$11 AND q.class_date=$7::date AND q.status='PENDING' AND q.start_time<$9::time AND q.end_time>$8::time)
 AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=$2 AND a.period_id=$6 AND a.school_date=$7::date)
 AND NOT EXISTS(SELECT 1 FROM attendance_events a WHERE a.school_id=$2 AND a.period_id=$6 AND a.school_date=$7::date)
 AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks a WHERE a.school_id=$2 AND a.period_id=$6 AND a.school_date=$7::date)
 AND NOT EXISTS(SELECT 1 FROM class_qr_sessions a WHERE a.school_id=$2 AND a.period_id=$6 AND a.school_date=$7::date)
 AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations a WHERE a.school_id=$2 AND a.period_id=$6 AND a.school_date=$7::date AND a.finalized=TRUE)
 ON CONFLICT DO NOTHING RETURNING offer_id`,
 [id,o.schoolId,o.source,o.requestId,o.coverageId||null,o.periodId,o.classDate,o.startTime,o.endTime,o.originalId,o.substituteId,o.assignedBy]);
 if(!r.rowCount)return false;
 await notice(db,o.schoolId,o.substituteId,id,'request','New class coverage request',
 'Please accept or decline the class on '+o.classDate+' at '+o.startTime+'–'+o.endTime+' before it starts.','PENDING');
 return true;
}
async function getOffers(db,school,source,requestId){
 const r=await db.query(`SELECT DISTINCT ON (q.period_id,q.class_date) q.period_id AS "periodId",to_char(q.class_date,'YYYY-MM-DD') AS "classDate",
 q.coverage_id AS "coverageId",CASE WHEN q.status='PENDING' AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED' ELSE q.status END AS status,
 q.substitute_user_id AS "substituteUserId",u.display_name AS "substituteName"
 FROM class_coverage_offers q JOIN school_users u ON u.school_id=q.school_id AND u.user_id=q.substitute_user_id
 WHERE q.school_id=$1 AND q.source=$2 AND q.request_id=$3
 ORDER BY q.period_id,q.class_date,q.created_at DESC,q.offer_id DESC`,[school,source,requestId]);
 return r.rows;
}
function registerCoverageResponses(app,pool,{authenticateSchoolClient,requireSchoolRoles},activateOb){
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER','DEPARTMENT_HEAD')];
 app.get('/api/class-coverage/requests',...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const db=await pool.connect();
  try{
   await db.query('BEGIN');await lock(db,req.auth.schoolId);await closeStale(db,req.auth.schoolId);
   const r=await db.query(`SELECT q.offer_id AS "offerId",q.source,q.status,to_char(q.class_date,'YYYY-MM-DD') AS "classDate",
   to_char(q.start_time,'HH24:MI') AS "startTime",to_char(q.end_time,'HH24:MI') AS "endTime",q.created_at AS "createdAt",
   p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
   original.display_name AS "originalName",sub.display_name AS "substituteName",head.display_name AS "headName",
   (q.substitute_user_id=$2) AS "canRespond", ($3='DEPARTMENT_HEAD' AND q.assigned_by_user_id=$2 AND p.department_id=$4) AS "canManage"
   FROM class_coverage_offers q JOIN class_periods p ON p.school_id=q.school_id AND p.period_id=q.period_id
   JOIN school_users original ON original.school_id=q.school_id AND original.user_id=q.original_user_id
   JOIN school_users sub ON sub.school_id=q.school_id AND sub.user_id=q.substitute_user_id
   JOIN school_users head ON head.school_id=q.school_id AND head.user_id=q.assigned_by_user_id
   WHERE q.school_id=$1 AND (q.substitute_user_id=$2 OR q.original_user_id=$2 OR ($3='DEPARTMENT_HEAD' AND q.assigned_by_user_id=$2 AND p.department_id=$4))
   AND (q.status='PENDING' OR q.responded_at>NOW()-interval '7 days')
   ORDER BY (q.status='PENDING') DESC,q.class_date,q.start_time LIMIT 100`,[req.auth.schoolId,req.auth.userId,req.auth.role,req.auth.departmentId||null]);
   await db.query('COMMIT');return res.json({offers:r.rows});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});console.error('Coverage inbox:',e.code||e.name);return res.status(503).json({error:'Coverage requests are temporarily unavailable.'});}
  finally{db.release();}
 });
 app.post('/api/class-coverage/requests/:id/respond',authenticateSchoolClient,requireSchoolRoles('TEACHER'),async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const decision=String(req.body?.decision||'');
  if(!UUID.test(req.params.id)||!['ACCEPT','DECLINE'].includes(decision))return res.status(400).json({error:'Select Accept or Decline.'});
  const db=await pool.connect();try{
   await db.query('BEGIN');await lock(db,req.auth.schoolId);
   await closeStale(db,req.auth.schoolId);
   const r=await db.query(`SELECT q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date,to_char(q.start_time,'HH24:MI') AS start_time,
    to_char(q.end_time,'HH24:MI') AS end_time FROM class_coverage_offers q
    WHERE q.school_id=$1 AND q.offer_id=$2 AND q.substitute_user_id=$3 FOR UPDATE`,[req.auth.schoolId,req.params.id,req.auth.userId]);
   const o=r.rows[0];if(!o){await db.query('COMMIT');return res.status(404).json({error:'Coverage request not found.'});}
   if(o.status!=='PENDING'){await db.query('COMMIT');return res.json({status:o.status,alreadyResponded:true});}
   let status='DECLINED';
   if(decision==='ACCEPT'){
    await lockStaffAuthorization(db,o.school_id,o.original_user_id);
    await lockStaffAuthorization(db,o.school_id,o.substitute_user_id);
    let ok=false;
    // A failed validation must never leave a partial schedule change.
    await db.query('SAVEPOINT coverage_response');
    try{
     if(o.source==='OB')ok=await activateOb(db,req,o);
     else{
      const leave=require('./staff-leave-coverage');
      const q=await db.query(`SELECT r.*,to_char(r.start_date,'YYYY-MM-DD') AS start_date,to_char(r.end_date,'YYYY-MM-DD') AS end_date
       FROM staff_leave_requests r WHERE r.school_id=$1 AND r.request_id=$2 AND r.status='APPROVED' AND r.staff_user_id=$3 FOR UPDATE`,
       [o.school_id,o.request_id,o.original_user_id]);
      if(q.rowCount){
       const row=q.rows[0],session=await leave.sessionFor(db,o.school_id,row);
       const plan=await leave.validatePlan(db,o.school_id,row,o.assigned_by_user_id,[{periodId:o.period_id,classDate:o.class_date,substituteUserId:o.substitute_user_id}]);
       if(plan[0]?.startTime===o.start_time&&plan[0]?.endTime===o.end_time)
        ok=(await leave.applyPlan(db,o.school_id,row,o.assigned_by_user_id,plan,session,true)).assigned===1;
      }
     }
    }catch(e){if(e.code)throw e;ok=false;}
    if(!ok)await db.query('ROLLBACK TO SAVEPOINT coverage_response');
    await db.query('RELEASE SAVEPOINT coverage_response');
    status=ok?'ACCEPTED':'UNAVAILABLE';
   }
   await db.query('UPDATE class_coverage_offers SET status=$4,responded_at=NOW() WHERE school_id=$1 AND offer_id=$2 AND substitute_user_id=$3 AND status=\'PENDING\'',[o.school_id,o.offer_id,o.substitute_user_id,status]);
   await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
   [o.school_id,req.auth.userId,'CLASS_COVERAGE_'+status,o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status})]);
   await report(db,o,status);await db.query('COMMIT');return res.json({status});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});console.error('Coverage response:',e.code||e.name);return res.status(503).json({error:'Response not saved. Please retry; the schedule was not changed.'});}
  finally{db.release();}
 });
}
module.exports={queueCoverageOffer,getOffers,registerCoverageResponses};
