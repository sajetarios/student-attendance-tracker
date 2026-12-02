'use strict';
const {randomUUID}=require('node:crypto');
const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const lock=(db,school)=>db.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[school]);
const labels={ACCEPTED:'Coverage accepted',DECLINED:'Coverage declined — reassign',EXPIRED:'Coverage expired — review class',CANCELLED:'Coverage request cancelled',UNAVAILABLE:'Coverage unavailable — reassign'};
const formatClock=value=>{
 const m=/^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(value||''));
 if(!m)return String(value||'').slice(0,5);
 const h=Number(m[1]);
 return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');
};
async function loadOfferContext(db,schoolId,periodId,originalId,substituteId,assignedBy){
 try{
  const r=await db.query(`SELECT p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
   orig.display_name AS "originalName",sub.display_name AS "substituteName",head.display_name AS "headName"
   FROM class_periods p
   LEFT JOIN school_users orig ON orig.school_id=p.school_id AND orig.user_id=$3
   LEFT JOIN school_users sub ON sub.school_id=p.school_id AND sub.user_id=$4
   LEFT JOIN school_users head ON head.school_id=p.school_id AND head.user_id=$5
   WHERE p.school_id=$1 AND p.period_id=$2 LIMIT 1`,
   [schoolId,periodId,originalId,substituteId,assignedBy]);
  return r.rows?.[0]||{};
 }catch{return {};}
}
async function notice(db,school,user,id,kind,category,title,body,status){
 if(!user)return;
 await db.query(`SELECT attendigo_notify($1,'SCHOOL_USER',$2,$3,$4,$5,$6,'COVERAGE_ACK',$7,$8,'/portal.html#classCoverageRequests')`,
 [school,user,'class-cover:'+id+':'+kind+':'+user,category,title,body,id,status]);
}
async function report(db,o,status){
 const ctx=await loadOfferContext(db,o.school_id,o.period_id,o.original_user_id,o.substitute_user_id,o.assigned_by_user_id);
 const sourceLabel=o.source==='OB'?'Official Business':'Leave';
 const classDesc=[ctx.gradeLevel,ctx.section,ctx.periodName].filter(Boolean).join(' · ');
 const when=String(o.class_date).slice(0,10)+' ('+formatClock(o.start_time)+'–'+formatClock(o.end_time)+')';
 const subName=ctx.substituteName||'Assigned substitute';
 const origName=ctx.originalName||'original teacher';
 const subjectPart=(classDesc?classDesc+' · ':'')+sourceLabel+' class on '+when;
 const bodyFor=recipient=>{
  if(status==='ACCEPTED')return subName+' accepted '+subjectPart+' for '+origName+'. Teaching schedule is now active.';
  if(status==='DECLINED')return recipient===o.assigned_by_user_id
   ?subName+' declined '+subjectPart+' for '+origName+'. Assign another eligible substitute.'
   :subName+' declined '+subjectPart+'.';
  if(status==='EXPIRED')return recipient===o.assigned_by_user_id
   ?'No response from '+subName+' before '+subjectPart+'. Review the class to reassign or record outcome.'
   :'Coverage request for '+subjectPart+' expired without response before class started.';
  if(status==='UNAVAILABLE')return recipient===o.assigned_by_user_id
   ?subName+' is no longer available for '+subjectPart+'. Assign another eligible substitute.'
   :'Coverage request for '+subjectPart+' could not be activated because the teacher or class is no longer available.';
  return subjectPart+' — '+(labels[status]||status)+'.';
 };
 const needsHeadAction=['DECLINED','EXPIRED','UNAVAILABLE'].includes(status);
 for(const u of new Set([o.assigned_by_user_id,o.original_user_id,o.substitute_user_id])) {
  const category=u===o.assigned_by_user_id&&needsHeadAction?'APPROVAL':status==='CANCELLED'?'SYSTEM':'REQUEST';
  await notice(db,o.school_id,u,o.offer_id,status,category,labels[status]||'Coverage update',bodyFor(u),status);
 }
 // The request remains actionable until a real decision, not merely a read.
 await db.query(`UPDATE user_notifications SET status=$3,updated_at=NOW()
 WHERE school_id=$1 AND request_id=$2 AND request_type='COVERAGE_ACK' AND status='PENDING'`,
 [o.school_id,o.offer_id,status]);
}
async function closeStale(db,school){
 const rows=await db.query(`UPDATE class_coverage_offers q SET status=CASE
 WHEN (q.source='OB' AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN staff_official_business_requests o
  ON o.school_id=c.school_id AND o.request_id=c.request_id WHERE c.school_id=q.school_id AND c.coverage_id=q.coverage_id
  AND o.request_id=q.request_id AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'
  AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(o.ends_at,COALESCE(CASE WHEN o.completion_status='VERIFIED' THEN o.completion_at END,o.ends_at))
  AND (q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila'>o.starts_at))
  OR (q.source='LEAVE' AND NOT EXISTS(SELECT 1 FROM staff_leave_requests r WHERE r.school_id=q.school_id
  AND r.request_id=q.request_id AND r.status='APPROVED' AND q.class_date BETWEEN r.start_date AND r.end_date)) THEN 'CANCELLED'
 WHEN (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED'
 ELSE 'UNAVAILABLE' END,
 responded_at=NOW()
 WHERE q.school_id=$1 AND q.status='PENDING' AND (
 (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp()
 OR (q.source='OB' AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN staff_official_business_requests o
 ON o.school_id=c.school_id AND o.request_id=c.request_id WHERE c.school_id=q.school_id AND c.coverage_id=q.coverage_id
 AND o.request_id=q.request_id AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'
 AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(o.ends_at,COALESCE(CASE WHEN o.completion_status='VERIFIED' THEN o.completion_at END,o.ends_at))
 AND (q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila'>o.starts_at))
 OR (q.source='LEAVE' AND NOT EXISTS(SELECT 1 FROM staff_leave_requests r WHERE r.school_id=q.school_id
 AND r.request_id=q.request_id AND r.status='APPROVED' AND q.class_date BETWEEN r.start_date AND r.end_date))
 OR NOT EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=q.school_id AND u.user_id=q.substitute_user_id AND u.active=TRUE AND COALESCE(u.teacher_status,'ACTIVE')='ACTIVE')
 OR EXISTS(SELECT 1 FROM staff_form48_approved_leaves l WHERE l.school_id=q.school_id AND l.staff_user_id=q.substitute_user_id AND l.revoked_at IS NULL
  AND q.class_date BETWEEN l.start_date AND l.end_date
  AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL OR (q.start_time<l.session_end AND q.end_time>l.session_start)))
 OR EXISTS(SELECT 1 FROM staff_official_business_requests ob WHERE ob.school_id=q.school_id AND ob.staff_user_id=q.substitute_user_id AND ob.status='APPROVED'
  AND ob.starts_at<((q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila')
  AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at,ob.completion_at) ELSE ob.ends_at END)>((q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'))
 OR EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=q.school_id AND a.period_id=q.period_id AND a.school_date=q.class_date))
 RETURNING q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date,to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time`,[school]);
 for(const o of rows.rows)await report(db,o,o.status);
 return rows.rowCount||0;
}
async function cancelPendingOffers(db,schoolId,{source,requestId,coverageId=null,afterDate=null}){
 const rows=await db.query(`UPDATE class_coverage_offers q
  SET status='CANCELLED',responded_at=NOW()
  WHERE q.school_id=$1 AND q.status='PENDING' AND q.source=$2 AND q.request_id=$3
   AND ($4::uuid IS NULL OR q.coverage_id=$4::uuid)
   AND ($5::date IS NULL OR q.class_date>$5::date)
  RETURNING q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date,to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time`,
  [schoolId,source,requestId,coverageId||null,afterDate||null]);
 for(const o of rows.rows)await report(db,o,'CANCELLED');
 return rows.rowCount||0;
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
 const ctx=await loadOfferContext(db,o.schoolId,o.periodId,o.originalId,o.substituteId,o.assignedBy);
 const classDesc=[ctx.gradeLevel,ctx.section,ctx.periodName].filter(Boolean).join(' · ');
 const sourceLabel=o.source==='OB'?'Official Business':'Leave';
 const body=classDesc
  ?`${sourceLabel} coverage for ${ctx.originalName||'a colleague'}: ${classDesc} on ${o.classDate} (${formatClock(o.startTime)}–${formatClock(o.endTime)}). Accept Coverage or Decline before class starts.`
  :`Please accept or decline the ${sourceLabel} class on ${o.classDate} at ${formatClock(o.startTime)}–${formatClock(o.endTime)} before it starts.`;
 await notice(db,o.schoolId,o.substituteId,id,'request','APPROVAL','Class coverage request — response needed',body,'PENDING');
 return true;
}
async function getOffers(db,school,source,requestId){
 const r=await db.query(`SELECT DISTINCT ON (q.period_id,q.class_date) q.period_id AS "periodId",to_char(q.class_date,'YYYY-MM-DD') AS "classDate",
 q.coverage_id AS "coverageId",q.status AS "rawStatus",
 CASE WHEN q.status='PENDING' AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED' ELSE q.status END AS status,
 q.substitute_user_id AS "substituteUserId",u.display_name AS "substituteName"
 FROM class_coverage_offers q JOIN school_users u ON u.school_id=q.school_id AND u.user_id=q.substitute_user_id
 WHERE q.school_id=$1 AND q.source=$2 AND q.request_id=$3
 ORDER BY q.period_id,q.class_date,q.created_at DESC,q.offer_id DESC`,[school,source,requestId]);
 return r.rows;
}
async function flushExpiredIfNeeded(pool,schoolId,offers){
 if(!pool?.connect||!Array.isArray(offers))return false;
 if(!offers.some(o=>o.rawStatus==='PENDING'&&o.status==='EXPIRED'))return false;
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await lock(db,schoolId);
  const closed=await closeStale(db,schoolId);
  await db.query('COMMIT');
  return closed>0;
 }catch{await db.query('ROLLBACK').catch(()=>{});return false;}
 finally{db.release();}
}
function registerCoverageResponses(app,pool,{authenticateSchoolClient,requireSchoolRoles},activateOb){
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER','DEPARTMENT_HEAD')];
 app.get('/api/class-coverage/requests',...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const db=await pool.connect();
  try{
   await db.query('BEGIN');await lock(db,req.auth.schoolId);await closeStale(db,req.auth.schoolId);
   const r=await db.query(`SELECT q.offer_id AS "offerId",q.source,q.request_id AS "requestId",q.coverage_id AS "coverageId",
   q.period_id AS "periodId",q.status,to_char(q.class_date,'YYYY-MM-DD') AS "classDate",
   to_char(q.start_time,'HH24:MI') AS "startTime",to_char(q.end_time,'HH24:MI') AS "endTime",
   q.created_at AS "createdAt",q.responded_at AS "respondedAt",
   p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
   original.display_name AS "originalName",sub.display_name AS "substituteName",head.display_name AS "headName",
   ($3='TEACHER' AND q.substitute_user_id=$2) AS "canRespond",
   ($3='DEPARTMENT_HEAD' AND COALESCE(p.department_id,original.department_id)=$4 AND (q.assigned_by_user_id=$2 OR original.department_id=$4)) AS "canManage"
   FROM class_coverage_offers q JOIN class_periods p ON p.school_id=q.school_id AND p.period_id=q.period_id
   JOIN school_users original ON original.school_id=q.school_id AND original.user_id=q.original_user_id
   JOIN school_users sub ON sub.school_id=q.school_id AND sub.user_id=q.substitute_user_id
   JOIN school_users head ON head.school_id=q.school_id AND head.user_id=q.assigned_by_user_id
   WHERE q.school_id=$1 AND (q.substitute_user_id=$2 OR q.original_user_id=$2 OR ($3='DEPARTMENT_HEAD' AND COALESCE(p.department_id,original.department_id)=$4 AND (q.assigned_by_user_id=$2 OR original.department_id=$4)))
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
   if(o.status!=='PENDING'){await db.query('COMMIT');return res.json({status:o.status,offerId:o.offer_id,source:o.source,alreadyResponded:true});}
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
      const available=await require('./teacher-availability').checkTeacherAvailability(db,o.school_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time);
      const q=available.available?await db.query(`SELECT r.*,to_char(r.start_date,'YYYY-MM-DD') AS start_date,to_char(r.end_date,'YYYY-MM-DD') AS end_date
       FROM staff_leave_requests r WHERE r.school_id=$1 AND r.request_id=$2 AND r.status='APPROVED' AND r.staff_user_id=$3 FOR UPDATE`,
       [o.school_id,o.request_id,o.original_user_id]):{rowCount:0};
      if(q.rowCount){
       const row=q.rows[0],session=await leave.sessionFor(db,o.school_id,row);
       const plan=await leave.validatePlan(db,o.school_id,row,o.assigned_by_user_id,[{periodId:o.period_id,classDate:o.class_date,substituteUserId:o.substitute_user_id}],o.offer_id);
       if(plan[0]?.startTime===o.start_time&&plan[0]?.endTime===o.end_time)
        ok=(await leave.applyPlan(db,o.school_id,row,o.assigned_by_user_id,plan,session,true,o.offer_id)).assigned===1;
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
   await report(db,o,status);await db.query('COMMIT');return res.json({status,offerId:o.offer_id,source:o.source});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});console.error('Coverage response:',e.code||e.name);return res.status(503).json({error:'Response not saved. Please retry; the schedule was not changed.'});}
  finally{db.release();}
 });
}
module.exports={queueCoverageOffer,getOffers,closeStale,cancelPendingOffers,flushExpiredIfNeeded,registerCoverageResponses};
