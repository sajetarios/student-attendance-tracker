'use strict';
const {randomUUID}=require('node:crypto');
const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ACTIVE_STATUSES=['PENDING','PROVISIONAL_ACCEPTED'];
const lock=(db,school)=>db.query('SELECT pg_advisory_xact_lock(hashtext($1::text),16016)',[String(school)]);
const labels={
 PROVISIONAL_ACCEPTED:'Accepted — awaiting official approval',
 ACCEPTED:'Confirmed coverage',
 DECLINED:'Declined — replacement needed',
 EXPIRED:'Coverage expired — review class',
 CANCELLED:'Coverage request cancelled',
 UNAVAILABLE:'Unavailable — replacement needed'
};
const STATUS_DISPLAY={
 PENDING:'Awaiting teacher response',
 PROVISIONAL_ACCEPTED:'Accepted — awaiting official approval',
 ACCEPTED:'Confirmed coverage',
 DECLINED:'Declined — replacement needed',
 UNAVAILABLE:'Unavailable — replacement needed',
 EXPIRED:'Expired',
 CANCELLED:'Cancelled',
 UNASSIGNED:'Unassigned'
};
const formatClock=value=>{
 const m=/^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(value||''));
 if(!m)return String(value||'').slice(0,5);
 const h=Number(m[1]);
 return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');
};
async function lockBothStaff(db,schoolId,a,b){
 const ids=[...new Set([a,b].filter(Boolean).map(String))].sort();
 for(const id of ids)await lockStaffAuthorization(db,schoolId,id);
}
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
async function report(db,o,status,opts={}){
 const ctx=await loadOfferContext(db,o.school_id,o.period_id,o.original_user_id,o.substitute_user_id,o.assigned_by_user_id);
 const sourceLabel=o.source==='OB'?'Official Business':'Leave';
 const classDesc=[ctx.gradeLevel,ctx.section,ctx.periodName].filter(Boolean).join(' · ');
 const when=String(o.class_date).slice(0,10)+' ('+formatClock(o.start_time)+'–'+formatClock(o.end_time)+')';
 const subName=ctx.substituteName||'Assigned substitute';
 const origName=ctx.originalName||'original teacher';
 const subjectPart=(classDesc?classDesc+' · ':'')+sourceLabel+' class on '+when;
 const fromProvisional=Boolean(opts.fromProvisional);
 const wasProvisional=Boolean(opts.wasProvisional);
 const bodyFor=recipient=>{
  if(status==='PROVISIONAL_ACCEPTED'){
   return subName+' provisionally accepted '+subjectPart+' for '+origName+'. Awaiting official approval before timetable activation.';
  }
  if(status==='ACCEPTED'){
   if(fromProvisional){
    return recipient===o.substitute_user_id
     ?'Official approval recorded — your coverage for '+subjectPart+' ('+origName+') is now confirmed and active on your teaching schedule.'
     :'Official approval recorded — '+subName+'\'s coverage for '+subjectPart+' ('+origName+') is now confirmed and active on the teaching schedule.';
   }
   return subName+' accepted '+subjectPart+' for '+origName+'. Teaching schedule is now active.';
  }
  if(status==='DECLINED')return recipient===o.assigned_by_user_id
   ?subName+' declined '+subjectPart+' for '+origName+'. Select another eligible substitute without restarting the application.'
   :subName+' declined '+subjectPart+'.';
  if(status==='EXPIRED')return recipient===o.assigned_by_user_id
   ?(wasProvisional?'Official approval was not recorded before '+subjectPart+' started. Review the class to record outcome.'
    :'No response from '+subName+' before '+subjectPart+'. Review the class to reassign or record outcome.')
   :'Coverage request for '+subjectPart+' expired before class started.';
  if(status==='UNAVAILABLE')return recipient===o.assigned_by_user_id
   ?(wasProvisional?subName+' is no longer available for '+subjectPart+' (previously accepted provisionally). The class has been reopened — assign another eligible substitute.'
    :subName+' is no longer available for '+subjectPart+'. Assign another eligible substitute.')
   :'Coverage request for '+subjectPart+' could not be activated because the teacher or class is no longer available.';
  if(status==='CANCELLED'&&wasProvisional){
   return 'Provisional coverage for '+subjectPart+' was cancelled because the underlying '+sourceLabel+' application was disapproved, cancelled, or amended.';
  }
  return subjectPart+' — '+(labels[status]||status)+'.';
 };
 const needsHeadAction=['DECLINED','EXPIRED','UNAVAILABLE'].includes(status);
 const recipients=status==='PROVISIONAL_ACCEPTED'
  ?new Set([o.assigned_by_user_id,o.original_user_id])
  :new Set([o.assigned_by_user_id,o.original_user_id,o.substitute_user_id]);
 for(const u of recipients) {
  const category=u===o.assigned_by_user_id&&needsHeadAction?'APPROVAL':status==='CANCELLED'?'SYSTEM':'REQUEST';
  await notice(db,o.school_id,u,o.offer_id,status,category,labels[status]||'Coverage update',bodyFor(u),status);
 }
 // Keep the substitute's actionable request notification synchronized without overwriting prior status-change notifications.
 await db.query(`UPDATE user_notifications SET status=$3,read_at=CASE WHEN $3='PROVISIONAL_ACCEPTED' THEN COALESCE(read_at,NOW()) ELSE read_at END,updated_at=NOW()
 WHERE school_id=$1 AND request_id=$2 AND request_type='COVERAGE_ACK' AND event_key LIKE 'class-cover:'||$2::text||':request:%' AND status IN ('PENDING','PROVISIONAL_ACCEPTED')`,
 [o.school_id,o.offer_id,status]);
}
async function closeStale(db,school){
 const obValidSql=`EXISTS(SELECT 1 FROM staff_official_business_requests o
  WHERE o.school_id=q.school_id AND o.request_id=q.request_id AND o.staff_user_id=q.original_user_id
   AND (
    (o.status='PENDING_ADMIN'
     AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<o.ends_at
     AND (q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila'>o.starts_at)
    OR (o.status='APPROVED'
     AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(o.ends_at,COALESCE(CASE WHEN o.completion_status='VERIFIED' THEN o.completion_at END,o.ends_at))
     AND (q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila'>o.starts_at
     AND EXISTS(SELECT 1 FROM staff_ob_class_coverage c WHERE c.school_id=q.school_id AND c.request_id=q.request_id
      AND c.period_id=q.period_id AND c.class_date=q.class_date
      AND (q.coverage_id IS NULL OR c.coverage_id=q.coverage_id)
      AND c.status='NEEDS_COVERAGE'))
   ))`;
 const leaveValidSql=`EXISTS(SELECT 1 FROM staff_leave_requests r
  LEFT JOIN staff_form48_approved_leaves l ON l.school_id=r.school_id AND l.leave_id=r.form48_leave_id AND l.staff_user_id=r.staff_user_id AND l.revoked_at IS NULL
  WHERE r.school_id=q.school_id AND r.request_id=q.request_id AND r.staff_user_id=q.original_user_id
   AND r.status IN ('PENDING_ADMIN','PENDING_EXTERNAL','APPROVED')
   AND q.class_date BETWEEN r.start_date AND r.end_date
   AND (r.status<>'APPROVED' OR (l.leave_id IS NOT NULL
    AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL
     OR (q.start_time<l.session_end AND q.end_time>l.session_start)))))`;
 const periodInvalidSql=`NOT EXISTS(SELECT 1 FROM class_periods p
  WHERE p.school_id=q.school_id AND p.period_id=q.period_id AND p.active=TRUE
   AND (p.effective_from IS NULL OR p.effective_from<=q.class_date)
   AND (p.effective_to IS NULL OR p.effective_to>=q.class_date)
   AND p.start_time=q.start_time AND p.end_time=q.end_time)`;
 const calendarCancelledSql=`(EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=q.school_id AND ex.calendar_date=q.class_date
   AND (ex.exception_type='CLOSED'
    OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,q.start_time,q.end_time))
    OR (ex.exception_type='SHORTENED_DAY' AND ex.dismissal_time IS NOT NULL AND q.end_time>ex.dismissal_time)))
  OR EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=q.school_id AND a.period_id=q.period_id AND a.school_date=q.class_date AND a.adjustment_type='CANCEL'))`;
 const parentCancelledSql=`((q.source='OB' AND NOT ${obValidSql}) OR (q.source='LEAVE' AND NOT ${leaveValidSql}) OR ${periodInvalidSql} OR ${calendarCancelledSql})`;
 const rows=await db.query(`UPDATE class_coverage_offers q SET status=CASE
 WHEN ${parentCancelledSql} THEN 'CANCELLED'
 WHEN (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED'
 ELSE 'UNAVAILABLE' END,
 responded_at=COALESCE(q.responded_at,NOW())
 FROM (SELECT offer_id,status AS prev_status FROM class_coverage_offers WHERE school_id=$1 AND status IN ('PENDING','PROVISIONAL_ACCEPTED')) prev
 WHERE q.offer_id=prev.offer_id AND q.school_id=$1 AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (
 (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp()
 OR ${parentCancelledSql}
 OR NOT EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=q.school_id AND u.user_id=q.substitute_user_id AND u.active=TRUE AND COALESCE(u.teacher_status,'ACTIVE')='ACTIVE')
 OR EXISTS(SELECT 1 FROM staff_form48_approved_leaves l WHERE l.school_id=q.school_id AND l.staff_user_id=q.substitute_user_id AND l.revoked_at IS NULL
  AND q.class_date BETWEEN l.start_date AND l.end_date
  AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL OR (q.start_time<l.session_end AND q.end_time>l.session_start)))
 OR EXISTS(SELECT 1 FROM staff_official_business_requests ob WHERE ob.school_id=q.school_id AND ob.staff_user_id=q.substitute_user_id AND ob.status='APPROVED'
  AND ob.starts_at<((q.class_date+q.end_time) AT TIME ZONE 'Asia/Manila')
  AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at,ob.completion_at) ELSE ob.ends_at END)>((q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'))
 OR EXISTS(SELECT 1 FROM class_periods cp
  LEFT JOIN schedule_day_adjustments ca ON ca.school_id=cp.school_id AND ca.period_id=cp.period_id AND ca.school_date=q.class_date
  WHERE cp.school_id=q.school_id AND cp.active=TRUE AND COALESCE(ca.adjustment_type,'')<>'CANCEL'
   AND (cp.effective_from IS NULL OR cp.effective_from<=q.class_date)
   AND (cp.effective_to IS NULL OR cp.effective_to>=q.class_date)
   AND COALESCE(ca.start_time,cp.start_time)<q.end_time AND COALESCE(ca.end_time,cp.end_time)>q.start_time
   AND (ca.teacher_user_id=q.substitute_user_id OR (ca.teacher_user_id IS NULL
    AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=cp.school_id AND w.period_id=cp.period_id AND w.weekday=EXTRACT(DOW FROM q.class_date)::int)
     OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
      WHERE ce.school_id=cp.school_id AND ce.calendar_date=q.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=cp.period_id))
    AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=cp.school_id AND ta.period_id=cp.period_id AND ta.teacher_user_id=q.substitute_user_id)
     OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=cp.school_id AND ts.period_id=cp.period_id AND ts.substitute_teacher_user_id=q.substitute_user_id AND ts.status='ACTIVE' AND q.class_date BETWEEN ts.start_date AND ts.end_date)))))
 OR EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=q.school_id AND a.period_id=q.period_id AND a.school_date=q.class_date)
 OR EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=q.school_id AND ae.period_id=q.period_id AND ae.school_date=q.class_date)
 OR EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=q.school_id AND m.period_id=q.period_id AND m.school_date=q.class_date)
 OR EXISTS(SELECT 1 FROM class_qr_sessions qr WHERE qr.school_id=q.school_id AND qr.period_id=q.period_id AND qr.school_date=q.class_date)
 OR EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=q.school_id AND f.period_id=q.period_id AND f.school_date=q.class_date AND f.finalized=TRUE))
 RETURNING q.*,prev.prev_status,to_char(q.class_date,'YYYY-MM-DD') AS class_date,to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time`,[school]);
 for(const o of rows.rows){if(o?.offer_id)await report(db,o,o.status,{wasProvisional:o.prev_status==='PROVISIONAL_ACCEPTED'});}
 return rows.rowCount||0;
}
async function cancelPendingOffers(db,schoolId,{source,requestId,coverageId=null,afterDate=null,periodId=null,classDate=null}){
 const rows=await db.query(`UPDATE class_coverage_offers q
  SET status='CANCELLED',responded_at=COALESCE(q.responded_at,NOW())
  FROM (SELECT offer_id,status AS prev_status FROM class_coverage_offers WHERE school_id=$1 AND status IN ('PENDING','PROVISIONAL_ACCEPTED')) prev
  WHERE q.offer_id=prev.offer_id AND q.school_id=$1 AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND q.source=$2 AND q.request_id=$3
   AND ($4::uuid IS NULL OR q.coverage_id=$4::uuid OR ($6::uuid IS NOT NULL AND $7::date IS NOT NULL AND q.period_id=$6::uuid AND q.class_date=$7::date))
   AND ($5::date IS NULL OR q.class_date>$5::date)
  RETURNING q.*,prev.prev_status,to_char(q.class_date,'YYYY-MM-DD') AS class_date,to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time`,
  [schoolId,source,requestId,coverageId||null,afterDate||null,periodId||null,classDate||null]);
 for(const o of rows.rows){if(o?.offer_id)await report(db,o,'CANCELLED',{wasProvisional:o.prev_status==='PROVISIONAL_ACCEPTED'});}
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
 AND NOT EXISTS(SELECT 1 FROM class_coverage_offers q WHERE q.school_id=$2 AND q.period_id=$6 AND q.class_date=$7::date AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED'))
 AND NOT EXISTS(SELECT 1 FROM class_coverage_offers q WHERE q.school_id=$2 AND q.substitute_user_id=$11 AND q.class_date=$7::date AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND q.start_time<$9::time AND q.end_time>$8::time)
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
 const tail=o.provisional
  ?'Respond before class starts. If accepted before official approval, your teaching schedule activates automatically once official approval is recorded.'
  :'Accept Coverage or Decline before class starts.';
 const body=classDesc
  ?`${sourceLabel} coverage for ${ctx.originalName||'a colleague'}: ${classDesc} on ${o.classDate} (${formatClock(o.startTime)}–${formatClock(o.endTime)}). ${tail}`
  :`Please accept or decline the ${sourceLabel} class on ${o.classDate} at ${formatClock(o.startTime)}–${formatClock(o.endTime)} before it starts. ${o.provisional?'Accepted requests remain provisional until official approval.':''}`.trim();
 await notice(db,o.schoolId,o.substituteId,id,'request','APPROVAL','Class coverage request — response needed',body,'PENDING');
 return true;
}
async function getOffers(db,school,source,requestId){
 const r=await db.query(`SELECT DISTINCT ON (q.period_id,q.class_date) q.offer_id AS "offerId",q.period_id AS "periodId",to_char(q.class_date,'YYYY-MM-DD') AS "classDate",
 q.coverage_id AS "coverageId",q.status AS "rawStatus",
 CASE WHEN q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED' ELSE q.status END AS status,
 q.substitute_user_id AS "substituteUserId",u.display_name AS "substituteName",q.responded_at AS "respondedAt",q.activated_at AS "activatedAt"
 FROM class_coverage_offers q JOIN school_users u ON u.school_id=q.school_id AND u.user_id=q.substitute_user_id
 WHERE q.school_id=$1 AND q.source=$2 AND q.request_id=$3
 ORDER BY q.period_id,q.class_date,q.created_at DESC,q.offer_id DESC`,[school,source,requestId]);
 return r.rows;
}
async function flushExpiredIfNeeded(pool,schoolId,offers){
 if(!pool?.connect||!Array.isArray(offers))return false;
 if(!offers.some(o=>ACTIVE_STATUSES.includes(o.rawStatus)&&o.status==='EXPIRED'))return false;
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await lock(db,schoolId);
  const closed=await closeStale(db,schoolId);
  await db.query('COMMIT');
  return closed>0;
 }catch{await db.query('ROLLBACK').catch(()=>{});return false;}
 finally{db.release();}
}
async function checkProvisionalEligibility(db,o){
 const available=await require('./teacher-availability').checkTeacherAvailability(db,o.school_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time);
 if(!available.available)return false;
  const check=await db.query(`SELECT 1
  FROM class_periods p
  JOIN school_users sub ON sub.school_id=p.school_id AND sub.user_id=$3
  JOIN school_users orig ON orig.school_id=p.school_id AND orig.user_id=$7
  WHERE p.school_id=$1 AND p.period_id=$2 AND p.active=TRUE
   AND (p.effective_from IS NULL OR p.effective_from<=$4::date)
   AND (p.effective_to IS NULL OR p.effective_to>=$4::date)
   AND p.start_time=$5::time AND p.end_time=$6::time
   AND ($4::date+$5::time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
   AND sub.role='TEACHER' AND sub.active=TRUE AND COALESCE(sub.teacher_status,'ACTIVE')='ACTIVE'
   AND 'SUBJECT_TEACHER'=ANY(COALESCE(sub.teacher_designations,ARRAY[]::text[]))
   AND sub.user_id<>$7 AND sub.user_id<>$8
   AND (COALESCE(p.department_id,orig.department_id) IS NULL OR sub.department_id=COALESCE(p.department_id,orig.department_id))
   AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $4::date)::int)
     OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
      WHERE ce.school_id=p.school_id AND ce.calendar_date=$4::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
   AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=p.school_id AND ex.calendar_date=$4::date
    AND (ex.exception_type='CLOSED'
     OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))
     OR (ex.exception_type='SHORTENED_DAY' AND ex.dismissal_time IS NOT NULL AND p.end_time>ex.dismissal_time)))
   AND (NOT EXISTS(SELECT 1 FROM school_operating_days op WHERE op.school_id=p.school_id AND op.weekday=EXTRACT(DOW FROM $4::date)::int AND op.is_operating_day=FALSE)
     OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=$4::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS','SHORTENED_DAY')))
   AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id AND ta.teacher_user_id=$7)
     OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$7 AND ts.status='ACTIVE' AND $4::date BETWEEN ts.start_date AND ts.end_date))
   AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=p.school_id AND ae.period_id=p.period_id AND ae.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=p.school_id AND m.period_id=p.period_id AND m.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM class_qr_sessions qr WHERE qr.school_id=p.school_id AND qr.period_id=p.period_id AND qr.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=p.school_id AND f.period_id=p.period_id AND f.school_date=$4::date AND f.finalized=TRUE)
   AND NOT EXISTS(SELECT 1 FROM class_coverage_offers other WHERE other.school_id=p.school_id AND other.substitute_user_id=$3
    AND other.class_date=$4::date AND other.status IN ('PENDING','PROVISIONAL_ACCEPTED')
    AND (other.class_date+other.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
    AND other.start_time<$6::time AND other.end_time>$5::time AND other.offer_id<>$9::uuid)
   AND NOT EXISTS(SELECT 1 FROM class_periods cp
    LEFT JOIN schedule_day_adjustments ca ON ca.school_id=cp.school_id AND ca.period_id=cp.period_id AND ca.school_date=$4::date
    WHERE cp.school_id=p.school_id AND cp.active=TRUE AND COALESCE(ca.adjustment_type,'')<>'CANCEL'
     AND (cp.effective_from IS NULL OR cp.effective_from<=$4::date) AND (cp.effective_to IS NULL OR cp.effective_to>=$4::date)
     AND COALESCE(ca.start_time,cp.start_time)<$6::time AND COALESCE(ca.end_time,cp.end_time)>$5::time
     AND (ca.teacher_user_id=$3 OR (ca.teacher_user_id IS NULL
      AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=cp.school_id AND w.period_id=cp.period_id AND w.weekday=EXTRACT(DOW FROM $4::date)::int)
       OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
        WHERE ce.school_id=cp.school_id AND ce.calendar_date=$4::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=cp.period_id))
      AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=cp.school_id AND ta.period_id=cp.period_id AND ta.teacher_user_id=$3)
       OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=cp.school_id AND ts.period_id=cp.period_id AND ts.substitute_teacher_user_id=$3 AND ts.status='ACTIVE' AND $4::date BETWEEN ts.start_date AND ts.end_date)))))
   AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN class_periods cp ON cp.school_id=c.school_id AND cp.period_id=c.period_id
    WHERE c.school_id=p.school_id AND c.class_date=$4::date AND c.status='SUBSTITUTE_ASSIGNED'
     AND c.substitute_user_id=$3 AND cp.start_time<$6::time AND cp.end_time>$5::time)
  LIMIT 1`,[o.school_id,o.period_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time,o.original_user_id,o.assigned_by_user_id,o.offer_id]);
 return check.rowCount>0;
}
async function activateOffer(db,req,o,activateFn){
 const wasProvisional=o.status==='PROVISIONAL_ACCEPTED';
 await lockBothStaff(db,o.school_id,o.original_user_id,o.substitute_user_id);
 // Never retroactively activate coverage for elapsed classes.
 const timing=await db.query(`SELECT (($1::date+$2::time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp()) AS expired`,[o.class_date,o.start_time]);
 if(timing.rows?.[0]?.expired===true){
  await db.query(`UPDATE class_coverage_offers SET status='EXPIRED',responded_at=COALESCE(responded_at,NOW())
   WHERE school_id=$1 AND offer_id=$2 AND status IN ('PENDING','PROVISIONAL_ACCEPTED')`,[o.school_id,o.offer_id]);
  await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
   [o.school_id,req.auth.userId,'CLASS_COVERAGE_EXPIRED',o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status:'EXPIRED',wasProvisional})]);
  await report(db,o,'EXPIRED',{wasProvisional});
  return {status:'EXPIRED',activated:false};
 }
 let ok=false;
 // A failed validation must never leave a partial schedule change or abort legitimate official approval.
 await db.query('SAVEPOINT coverage_response');
 try{
  ok=Boolean(await activateFn(db,req,o));
 }catch(e){
  if(e.code&&!['23505','23503','23514'].includes(e.code)){
   await db.query('ROLLBACK TO SAVEPOINT coverage_response').catch(()=>{});
   await db.query('RELEASE SAVEPOINT coverage_response').catch(()=>{});
   throw e;
  }
  ok=false;
 }
 if(!ok)await db.query('ROLLBACK TO SAVEPOINT coverage_response');
 await db.query('RELEASE SAVEPOINT coverage_response');
 const status=ok?'ACCEPTED':'UNAVAILABLE';
 if(ok){
  await db.query(`UPDATE class_coverage_offers SET status='ACCEPTED',responded_at=COALESCE(responded_at,NOW()),activated_at=NOW()
   WHERE school_id=$1 AND offer_id=$2 AND status IN ('PENDING','PROVISIONAL_ACCEPTED')`,[o.school_id,o.offer_id]);
 }else{
  await db.query(`UPDATE class_coverage_offers SET status='UNAVAILABLE',responded_at=COALESCE(responded_at,NOW())
   WHERE school_id=$1 AND offer_id=$2 AND status IN ('PENDING','PROVISIONAL_ACCEPTED')`,[o.school_id,o.offer_id]);
 }
 await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
  [o.school_id,req.auth.userId,'CLASS_COVERAGE_'+status,o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,
   JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status,fromProvisional:wasProvisional&&ok,wasProvisional})]);
 await report(db,o,status,{fromProvisional:wasProvisional&&ok,wasProvisional});
 return {status,activated:ok};
}
async function activateLeaveOffer(db,req,o){
 const leave=require('./staff-leave-coverage');
 const available=await require('./teacher-availability').checkTeacherAvailability(db,o.school_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time);
 if(!available.available)return false;
 const q=await db.query(`SELECT r.*,to_char(r.start_date,'YYYY-MM-DD') AS start_date,to_char(r.end_date,'YYYY-MM-DD') AS end_date
  FROM staff_leave_requests r WHERE r.school_id=$1 AND r.request_id=$2 AND r.status='APPROVED' AND r.staff_user_id=$3 FOR UPDATE`,
  [o.school_id,o.request_id,o.original_user_id]);
 if(!q.rowCount)return false;
 const row=q.rows[0],session=await leave.sessionFor(db,o.school_id,row);
 const plan=await leave.validatePlan(db,o.school_id,row,o.assigned_by_user_id,[{periodId:o.period_id,classDate:o.class_date,substituteUserId:o.substitute_user_id}],o.offer_id);
 if(plan[0]?.startTime!==o.start_time||plan[0]?.endTime!==o.end_time)return false;
 return (await leave.applyPlan(db,o.school_id,row,o.assigned_by_user_id,plan,session,true,o.offer_id,{respondedAt:o.responded_at||null})).assigned===1;
}
async function reconcilePendingProvisionalCoverage(pool,{schoolId=null}={}){
 if(!pool?.connect)return {schools:0,offersQueued:0,staleClosed:0};
 const targets=schoolId
  ?{rows:[{school_id:schoolId}]}
  :await pool.query(`
   SELECT DISTINCT school_id FROM (
    SELECT school_id FROM staff_official_business_requests WHERE status='PENDING_ADMIN' AND head_user_id IS NOT NULL
    UNION
    SELECT school_id FROM staff_leave_requests WHERE status IN ('PENDING_ADMIN','PENDING_EXTERNAL') AND head_user_id IS NOT NULL
    UNION
    SELECT school_id FROM class_coverage_offers WHERE status IN ('PENDING','PROVISIONAL_ACCEPTED')
   ) pending_schools`);
 let offersQueued=0,staleClosed=0;
 const leave=require('./staff-leave-coverage');
 for(const {school_id:sid} of targets.rows){
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   await lock(db,sid);
   staleClosed+=await closeStale(db,sid);
   // 1. Reconcile eligible pending OB applications already awaiting Principal approval.
   const pendingObs=await db.query(`
    SELECT o.request_id,o.staff_user_id,o.department_id,o.head_user_id,o.starts_at,o.ends_at,
     (SELECT a.details->'coveragePlan' FROM staff_attendance_audit a
      WHERE a.school_id=o.school_id AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS'
       AND a.action='STAFF_OB_RECOMMENDED' AND a.actor_user_id=o.head_user_id
      ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1) AS plan
    FROM staff_official_business_requests o
    WHERE o.school_id=$1 AND o.status='PENDING_ADMIN' AND o.head_user_id IS NOT NULL
     AND o.ends_at>clock_timestamp()`,[sid]);
   for(const ob of pendingObs.rows){
    const plan=Array.isArray(ob.plan)?ob.plan:[];
    for(const choice of plan){
     const periodId=String(choice?.periodId||''),classDate=String(choice?.classDate||''),substituteId=String(choice?.substituteUserId||'');
     if(!UUID.test(periodId)||!UUID.test(substituteId)||!/^\d{4}-\d{2}-\d{2}$/.test(classDate))continue;
     // Idempotent: if ANY offer already exists for this OB class slot (pending, accepted, declined, expired, etc.), never duplicate.
     const exists=await db.query(`SELECT 1 FROM class_coverage_offers WHERE school_id=$1 AND source='OB' AND request_id=$2 AND period_id=$3 AND class_date=$4::date LIMIT 1`,
      [sid,ob.request_id,periodId,classDate]);
     if(exists.rowCount)continue;
     const periodCheck=await db.query(`SELECT to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time
      FROM class_periods p
      WHERE p.school_id=$1 AND p.period_id=$2 AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=$3::date)
       AND (p.effective_to IS NULL OR p.effective_to>=$3::date)
       AND ($3::date+p.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
       AND ($3::date+p.start_time) AT TIME ZONE 'Asia/Manila'<$4::timestamptz
       AND ($3::date+p.end_time) AT TIME ZONE 'Asia/Manila'>$5::timestamptz
       AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $3::date)::int)
         OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
          WHERE ce.school_id=p.school_id AND ce.calendar_date=$3::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
       AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id AND ta.teacher_user_id=$6)
         OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$6 AND ts.status='ACTIVE' AND $3::date BETWEEN ts.start_date AND ts.end_date))
      LIMIT 1`,[sid,periodId,classDate,ob.ends_at,ob.starts_at,ob.staff_user_id]);
     if(!periodCheck.rowCount)continue;
     const {start_time:startTime,end_time:endTime}=periodCheck.rows[0];
     const eligible=await checkProvisionalEligibility(db,{
      offer_id:randomUUID(),school_id:sid,period_id:periodId,class_date:classDate,
      start_time:startTime,end_time:endTime,original_user_id:ob.staff_user_id,
      substitute_user_id:substituteId,assigned_by_user_id:ob.head_user_id
     });
     if(!eligible)continue;
     const queued=await queueCoverageOffer(db,{
      schoolId:sid,source:'OB',requestId:ob.request_id,coverageId:null,periodId,classDate,
      startTime,endTime,originalId:ob.staff_user_id,substituteId,assignedBy:ob.head_user_id,provisional:true
     });
     if(queued)offersQueued++;
    }
   }
   // 2. Reconcile eligible pending Leave applications already awaiting Principal or official approval.
   const pendingLeaves=await db.query(`
    SELECT r.*,to_char(r.start_date,'YYYY-MM-DD') AS start_date,to_char(r.end_date,'YYYY-MM-DD') AS end_date,
     (SELECT a.details->'coveragePlan' FROM staff_attendance_audit a
      WHERE a.school_id=r.school_id AND a.target_id=r.request_id AND a.target_type='STAFF_LEAVE_REQUEST'
       AND a.action='LEAVE_HEAD_REVIEWED' AND a.actor_user_id=r.head_user_id
      ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1) AS plan
    FROM staff_leave_requests r
    WHERE r.school_id=$1 AND r.status IN ('PENDING_ADMIN','PENDING_EXTERNAL')
     AND r.head_user_id IS NOT NULL AND r.end_date>=(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date`,[sid]);
   for(const row of pendingLeaves.rows){
    const plan=Array.isArray(row.plan)?row.plan:[];
    if(!plan.length)continue;
    let session=null;
    try{session=await leave.sessionFor(db,sid,row);}catch{continue;}
    const {periods}=await leave.affectedPeriods(db,sid,row,session);
    for(const choice of plan){
     const periodId=String(choice?.periodId||''),classDate=String(choice?.classDate||''),substituteId=String(choice?.substituteUserId||'');
     if(!UUID.test(periodId)||!UUID.test(substituteId)||!/^\d{4}-\d{2}-\d{2}$/.test(classDate))continue;
     const exists=await db.query(`SELECT 1 FROM class_coverage_offers WHERE school_id=$1 AND source='LEAVE' AND request_id=$2 AND period_id=$3 AND class_date=$4::date LIMIT 1`,
      [sid,row.request_id,periodId,classDate]);
     if(exists.rowCount)continue;
     const p=periods.find(x=>x.periodId===periodId&&x.classDate===classDate&&x.canAssign);
     if(!p)continue;
     const candidates=await leave.availableTeachers(db,sid,row,p,row.head_user_id);
     if(!candidates.some(t=>t.userId===substituteId))continue;
     const queued=await queueCoverageOffer(db,{
      schoolId:sid,source:'LEAVE',requestId:row.request_id,coverageId:null,periodId:p.periodId,classDate:p.classDate,
      startTime:p.startTime,endTime:p.endTime,originalId:row.staff_user_id,substituteId,assignedBy:row.head_user_id,provisional:true
     });
     if(queued)offersQueued++;
    }
   }
   await db.query('COMMIT');
  }catch(e){
   await db.query('ROLLBACK').catch(()=>{});
   console.error('Coverage reconciliation failed for school:',e.code||e.name||'UNKNOWN');
  }finally{db.release();}
 }
 return {schools:targets.rows.length,offersQueued,staleClosed};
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
   q.created_at AS "createdAt",q.responded_at AS "respondedAt",q.activated_at AS "activatedAt",
   COALESCE(ob.status,lr.status) AS "parentStatus",
   p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
   original.display_name AS "originalName",sub.display_name AS "substituteName",head.display_name AS "headName",
   ($3='TEACHER' AND q.substitute_user_id=$2) AS "canRespond",
   ($3='DEPARTMENT_HEAD' AND COALESCE(p.department_id,original.department_id)=$4 AND (q.assigned_by_user_id=$2 OR original.department_id=$4)) AS "canManage"
   FROM class_coverage_offers q JOIN class_periods p ON p.school_id=q.school_id AND p.period_id=q.period_id
   JOIN school_users original ON original.school_id=q.school_id AND original.user_id=q.original_user_id
   JOIN school_users sub ON sub.school_id=q.school_id AND sub.user_id=q.substitute_user_id
   JOIN school_users head ON head.school_id=q.school_id AND head.user_id=q.assigned_by_user_id
   LEFT JOIN staff_official_business_requests ob ON q.source='OB' AND ob.school_id=q.school_id AND ob.request_id=q.request_id
   LEFT JOIN staff_leave_requests lr ON q.source='LEAVE' AND lr.school_id=q.school_id AND lr.request_id=q.request_id
   WHERE q.school_id=$1 AND (q.substitute_user_id=$2 OR q.original_user_id=$2 OR ($3='DEPARTMENT_HEAD' AND COALESCE(p.department_id,original.department_id)=$4 AND (q.assigned_by_user_id=$2 OR original.department_id=$4)))
   AND (q.status IN ('PENDING','PROVISIONAL_ACCEPTED') OR q.responded_at>NOW()-interval '7 days')
   ORDER BY (q.status='PENDING') DESC,(q.status='PROVISIONAL_ACCEPTED') DESC,q.class_date,q.start_time LIMIT 100`,[req.auth.schoolId,req.auth.userId,req.auth.role,req.auth.departmentId||null]);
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
   if(o.status!=='PENDING'){await db.query('COMMIT');return res.json({status:o.status,provisional:o.status==='PROVISIONAL_ACCEPTED',offerId:o.offer_id,source:o.source,alreadyResponded:true});}
   if(decision==='DECLINE'){
    await db.query(`UPDATE class_coverage_offers SET status='DECLINED',responded_at=NOW() WHERE school_id=$1 AND offer_id=$2 AND substitute_user_id=$3 AND status='PENDING'`,[o.school_id,o.offer_id,o.substitute_user_id]);
    await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
     [o.school_id,req.auth.userId,'CLASS_COVERAGE_DECLINED',o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status:'DECLINED'})]);
    await report(db,o,'DECLINED');await db.query('COMMIT');
    return res.json({status:'DECLINED',provisional:false,offerId:o.offer_id,source:o.source});
   }
   // Lock parent request row to prevent any race between Principal approval and teacher acceptance.
   const parent=await db.query(o.source==='OB'
    ?`SELECT status FROM staff_official_business_requests WHERE school_id=$1 AND request_id=$2 AND staff_user_id=$3 FOR SHARE`
    :`SELECT status FROM staff_leave_requests WHERE school_id=$1 AND request_id=$2 AND staff_user_id=$3 FOR SHARE`,
    [o.school_id,o.request_id,o.original_user_id]);
   const parentStatus=parent.rows?.[0]?.status||null;
   const awaitingOfficial=(o.source==='OB'&&parentStatus==='PENDING_ADMIN')||(o.source==='LEAVE'&&['PENDING_ADMIN','PENDING_EXTERNAL'].includes(parentStatus));
   if(awaitingOfficial){
    await lockBothStaff(db,o.school_id,o.original_user_id,o.substitute_user_id);
    const eligible=await checkProvisionalEligibility(db,o);
    const status=eligible?'PROVISIONAL_ACCEPTED':'UNAVAILABLE';
    await db.query(`UPDATE class_coverage_offers SET status=$4,responded_at=NOW() WHERE school_id=$1 AND offer_id=$2 AND substitute_user_id=$3 AND status='PENDING'`,
     [o.school_id,o.offer_id,o.substitute_user_id,status]);
    await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
     [o.school_id,req.auth.userId,'CLASS_COVERAGE_'+status,o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,
      JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status,provisional:eligible})]);
    await report(db,o,status);await db.query('COMMIT');
    return res.json({status,provisional:eligible,offerId:o.offer_id,source:o.source});
   }
   if(parentStatus!=='APPROVED'){
    await db.query(`UPDATE class_coverage_offers SET status='CANCELLED',responded_at=NOW() WHERE school_id=$1 AND offer_id=$2 AND substitute_user_id=$3 AND status='PENDING'`,
     [o.school_id,o.offer_id,o.substitute_user_id]);
    await db.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
     [o.school_id,req.auth.userId,'CLASS_COVERAGE_CANCELLED',o.source==='OB'?'STAFF_OFFICIAL_BUSINESS':'STAFF_LEAVE_REQUEST',o.request_id,JSON.stringify({offerId:o.offer_id,periodId:o.period_id,classDate:o.class_date,status:'CANCELLED'})]);
    await report(db,o,'CANCELLED');await db.query('COMMIT');
    return res.json({status:'CANCELLED',provisional:false,offerId:o.offer_id,source:o.source});
   }
   const outcome=await activateOffer(db,req,o,o.source==='OB'?activateOb:activateLeaveOffer);
   await db.query('COMMIT');
   return res.json({status:outcome.status,provisional:false,offerId:o.offer_id,source:o.source});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});console.error('Coverage response:',e.code||e.name);return res.status(503).json({error:'Response not saved. Please retry; the schedule was not changed.'});}
  finally{db.release();}
 });
}
module.exports={
 ACTIVE_STATUSES,STATUS_DISPLAY,lock,
 queueCoverageOffer,getOffers,closeStale,cancelPendingOffers,flushExpiredIfNeeded,
 checkProvisionalEligibility,activateOffer,activateLeaveOffer,
 reconcilePendingProvisionalCoverage,registerCoverageResponses
};
