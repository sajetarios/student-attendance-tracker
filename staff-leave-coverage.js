'use strict';
// Leave and OB use date-specific schedule adjustments, never the recurring timetable.
// Only the final signed leave decision activates a proposed coverage plan.
const {randomUUID}=require('node:crypto');
const {certifiedSession}=require('./staff-leave-sessions');
const {checkTeacherAvailability}=require('./teacher-availability');
const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
const {queueCoverageOffer,getOffers}=require('./coverage-acknowledgment');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE=/^\d{4}-\d{2}-\d{2}$/;
const MAX=300;
// Conservative, school-scoped applicability check for request lists and approval.
// A true result means possible coverage; affectedPeriods remains the authority
// for the actual dates, calendar exceptions, session and substitute availability.
// Keep existing coverage history and substitute obligations visible after edits.
const COVERAGE_SCOPE_SQL=`(
 EXISTS (SELECT 1 FROM teacher_period_assignments ta JOIN class_periods cp
   ON cp.school_id=ta.school_id AND cp.period_id=ta.period_id
   WHERE ta.school_id=r.school_id AND ta.teacher_user_id=r.staff_user_id
   AND cp.active=TRUE AND (cp.effective_from IS NULL OR cp.effective_from<=r.end_date)
   AND (cp.effective_to IS NULL OR cp.effective_to>=r.start_date))
 OR EXISTS (SELECT 1 FROM teacher_period_substitutions ts JOIN class_periods cp
   ON cp.school_id=ts.school_id AND cp.period_id=ts.period_id
   WHERE ts.school_id=r.school_id AND ts.substitute_teacher_user_id=r.staff_user_id
   AND ts.status='ACTIVE' AND ts.start_date<=r.end_date AND ts.end_date>=r.start_date
   AND cp.active=TRUE AND (cp.effective_from IS NULL OR cp.effective_from<=r.end_date)
   AND (cp.effective_to IS NULL OR cp.effective_to>=r.start_date))
 OR EXISTS (SELECT 1 FROM schedule_day_adjustments da
   WHERE da.school_id=r.school_id AND da.school_date BETWEEN r.start_date AND r.end_date
   AND (da.teacher_user_id=r.staff_user_id OR (da.reason_type='LEAVE' AND da.notes='Leave coverage '||r.request_id::text)))
 OR EXISTS (SELECT 1 FROM staff_ob_class_coverage oc
   WHERE oc.school_id=r.school_id AND oc.substitute_user_id=r.staff_user_id
   AND oc.status='SUBSTITUTE_ASSIGNED' AND oc.class_date BETWEEN r.start_date AND r.end_date)
 OR EXISTS (SELECT 1 FROM class_coverage_offers co
   WHERE co.school_id=r.school_id AND co.source='LEAVE' AND co.request_id=r.request_id)
 OR r.head_user_id IS NOT NULL
)`;
function parseCoveragePlan(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>MAX)throw Error('Invalid coverage plan.');
 const seen=new Set();
 return value.map(v=>{
  const periodId=String(v?.periodId||''),classDate=String(v?.classDate||''),substituteUserId=String(v?.substituteUserId||'');
  if(!UUID.test(periodId)||!DATE.test(classDate)||!UUID.test(substituteUserId))throw Error('Invalid coverage choice.');
  const key=periodId+':'+classDate;
  if(seen.has(key))throw Error('Duplicate coverage choice.');
  seen.add(key);return {periodId,classDate,substituteUserId};
 });
}
async function lockCoverage(db,schoolId){
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1::text),16016)',[schoolId]);
}
async function affectedPeriods(db,schoolId,row,session){
 const r=await db.query(`
  WITH effective AS (
   SELECT p.period_id,p.period_name,p.grade_level,p.section,p.department_id,days.class_date::date AS class_date,
    COALESCE(a.start_time,p.start_time) AS starts,COALESCE(a.end_time,p.end_time) AS ends,
    a.adjustment_id,a.reason_type,a.notes,a.coverage_ack_status,
    COALESCE(a.teacher_user_id,sub.substitute_teacher_user_id,reg.teacher_user_id) AS effective_teacher,
    reg.teacher_user_id AS original_teacher
   FROM class_periods p
   CROSS JOIN LATERAL generate_series($3::date,$4::date,interval '1 day') days(class_date)
   LEFT JOIN LATERAL (SELECT teacher_user_id FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id ORDER BY assignment_id LIMIT 1) reg ON TRUE
   LEFT JOIN LATERAL (SELECT substitute_teacher_user_id FROM teacher_period_substitutions s
    WHERE s.school_id=p.school_id AND s.period_id=p.period_id AND s.original_teacher_user_id=reg.teacher_user_id
    AND s.status='ACTIVE' AND days.class_date::date BETWEEN s.start_date AND s.end_date ORDER BY s.created_at DESC LIMIT 1) sub ON TRUE
   LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date::date
   WHERE p.school_id=$1 AND p.active=TRUE AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
    AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
    AND COALESCE(a.adjustment_type,'')<>'CANCEL'
    AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM days.class_date)::int)
      OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
       WHERE ce.school_id=p.school_id AND ce.calendar_date=days.class_date::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
    AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=days.class_date::date
       AND (ce.exception_type='CLOSED' OR (ce.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ce.suspension_time,ce.resumption_time,COALESCE(a.start_time,p.start_time),COALESCE(a.end_time,p.end_time)))
        OR (ce.exception_type='SHORTENED_DAY' AND ce.dismissal_time IS NOT NULL AND COALESCE(a.start_time,p.start_time)>=ce.dismissal_time)))
    AND (NOT EXISTS(SELECT 1 FROM school_operating_days op WHERE op.school_id=p.school_id AND op.weekday=EXTRACT(DOW FROM days.class_date)::int AND op.is_operating_day=FALSE)
      OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=days.class_date::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS','SHORTENED_DAY')))
  )
  SELECT e.period_id AS "periodId",to_char(e.class_date,'YYYY-MM-DD') AS "classDate",
    e.period_name AS "periodName",e.grade_level AS "gradeLevel",e.section,e.department_id AS "departmentId",
    to_char(e.starts,'HH24:MI') AS "startTime",to_char(e.ends,'HH24:MI') AS "endTime",
    e.effective_teacher AS "effectiveTeacherId",e.original_teacher AS "originalTeacherId",
    u.display_name AS "effectiveTeacherName",e.coverage_ack_status AS "coverageAckStatus",
    (e.effective_teacher=$2 AND e.adjustment_id IS NULL AND e.department_id=$7
      AND (e.class_date+e.starts) AT TIME ZONE 'Asia/Manila'>clock_timestamp()) AS "canAssign",
    ((e.class_date+e.starts) AT TIME ZONE 'Asia/Manila'>clock_timestamp()) AS "isUpcoming",
    (e.reason_type='LEAVE' AND e.notes=$8 AND e.effective_teacher<>$2) AS "assignedByRequest"
  FROM effective e LEFT JOIN school_users u ON u.school_id=$1 AND u.user_id=e.effective_teacher
  WHERE (e.original_teacher=$2 OR e.effective_teacher=$2)
   AND ($5::time IS NULL OR (e.starts<$6::time AND e.ends>$5::time))
  ORDER BY e.class_date,e.starts,e.period_id LIMIT ${MAX+1}`,
  [schoolId,row.staff_user_id,row.start_date,row.end_date,session?.start||null,session?.end||null,row.department_id,'Leave coverage '+row.request_id]);
 return {periods:r.rows.slice(0,MAX),limited:r.rows.length>MAX};
}
async function availableTeachers(db,schoolId,row,p,reviewerId,excludeOfferId=null,{subjectHints=false}={}){
 if(!p.canAssign)return [];
 // Effective times and assignments, including date-specific changes and active substitutes.
 const q=await db.query(`
 SELECT u.user_id AS "userId",u.display_name AS "displayName",
   CASE WHEN $9::uuid IS NOT NULL THEN EXISTS (
    SELECT 1
    FROM class_periods target
    JOIN class_periods assigned ON assigned.school_id=target.school_id
      AND assigned.subject_id=target.subject_id AND assigned.department_id=target.department_id
    JOIN teacher_period_assignments teaching ON teaching.school_id=assigned.school_id
      AND teaching.period_id=assigned.period_id AND teaching.teacher_user_id=u.user_id
    WHERE target.school_id=u.school_id AND target.period_id=$9 AND target.department_id=u.department_id
      AND assigned.active=TRUE AND (assigned.effective_from IS NULL OR assigned.effective_from<=$5::date)
      AND (assigned.effective_to IS NULL OR assigned.effective_to>=$5::date)
   ) END AS "teachesSubject"
 FROM school_users u
 WHERE u.school_id=$1 AND u.department_id=$2 AND u.active=TRUE AND u.role='TEACHER'
 AND 'SUBJECT_TEACHER'=ANY(u.teacher_designations) AND COALESCE(u.teacher_status,'ACTIVE')='ACTIVE'
 AND u.user_id<>$3 AND u.user_id<>$4
 AND NOT EXISTS(SELECT 1 FROM staff_form48_approved_leaves l WHERE l.school_id=u.school_id AND l.staff_user_id=u.user_id
  AND l.revoked_at IS NULL AND $5::date BETWEEN l.start_date AND l.end_date
  AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL OR ($6::time<l.session_end AND $7::time>l.session_start)))
 AND NOT EXISTS(SELECT 1 FROM staff_official_business_requests o WHERE o.school_id=u.school_id AND o.staff_user_id=u.user_id AND o.status='APPROVED'
  AND o.starts_at<(($5::date+$7::time) AT TIME ZONE 'Asia/Manila')
  AND (CASE WHEN o.completion_status='VERIFIED' THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END)>(($5::date+$6::time) AT TIME ZONE 'Asia/Manila'))
 AND NOT EXISTS(SELECT 1 FROM class_coverage_offers q WHERE q.school_id=u.school_id AND q.substitute_user_id=u.user_id
  AND q.class_date=$5::date AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
  AND q.start_time<$7::time AND q.end_time>$6::time AND ($8::uuid IS NULL OR q.offer_id<>$8::uuid))
 AND NOT EXISTS(
  SELECT 1 FROM class_periods p
  LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$5::date
  WHERE p.school_id=u.school_id AND p.active=TRUE AND COALESCE(a.adjustment_type,'')<>'CANCEL'
   AND (p.effective_from IS NULL OR p.effective_from<=$5::date) AND (p.effective_to IS NULL OR p.effective_to>=$5::date)
   AND COALESCE(a.start_time,p.start_time)<$7::time AND COALESCE(a.end_time,p.end_time)>$6::time
   AND (a.teacher_user_id=u.user_id OR (a.teacher_user_id IS NULL AND
    (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $5::date)::int)
      OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
       WHERE ce.school_id=p.school_id AND ce.calendar_date=$5::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
    AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id AND ta.teacher_user_id=u.user_id)
     OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=u.user_id AND ts.status='ACTIVE' AND $5::date BETWEEN ts.start_date AND ts.end_date))))
 )
 ORDER BY u.display_name,u.user_id LIMIT 150`,[schoolId,row.department_id,row.staff_user_id,reviewerId||row.staff_user_id,p.classDate,p.startTime,p.endTime,excludeOfferId||null,subjectHints?p.periodId:null]);
 return q.rows;
}
async function sessionFor(db,schoolId,row){
 if(!row.leave_session||row.leave_session==='FULL')return null;
 if(row.status==='APPROVED'){
  const q=await db.query(`SELECT left(session_start::text,5) AS start,left(session_end::text,5) AS "end" FROM staff_form48_approved_leaves
   WHERE school_id=$1 AND leave_id=$2 AND staff_user_id=$3 AND revoked_at IS NULL`,[schoolId,row.form48_leave_id,row.staff_user_id]);
  if(!q.rows[0]?.start||!q.rows[0]?.end)throw Error('Certified half-day leave hours unavailable.');
  return q.rows[0];
 }
 const s=await certifiedSession(db,schoolId,row.staff_user_id,row.start_date,row.leave_session);
 if(!s)throw Error('Prescribed half-day working hours unavailable.');
 return s;
}
async function preview(db,schoolId,row,reviewerId,includeCandidates){
 const session=await sessionFor(db,schoolId,row);
 const {periods,limited}=await affectedPeriods(db,schoolId,row,session);
 const coverage=[];
 const offers=['PENDING_ADMIN','PENDING_EXTERNAL','APPROVED','REJECTED','CANCELLED'].includes(row.status)
  ?await getOffers(db,schoolId,'LEAVE',row.request_id):[];
 for(const p of periods){
  const offer=offers.find(o=>o.periodId===p.periodId&&o.classDate===p.classDate);
  const other=p.effectiveTeacherId&&p.effectiveTeacherId!==row.staff_user_id;
  const available=other?await checkTeacherAvailability(db,schoolId,p.effectiveTeacherId,p.classDate,p.startTime,p.endTime):null;
  const covered=!!available?.available;
  const provisionalAccepted=offer?.status==='PROVISIONAL_ACCEPTED'&&!covered;
  const pending=offer?.status==='PENDING'&&!covered;
  const hasActiveOffer=pending||provisionalAccepted;
  const pendingLegacy=covered&&p.coverageAckStatus==='PENDING';
  const acknowledged=Boolean(covered&&((offer?.status==='ACCEPTED'&&offer.substituteUserId===p.effectiveTeacherId)||p.coverageAckStatus==='ACCEPTED'));
  const upcoming=p.isUpcoming!==false;
  let status,coverageStatusLabel;
  if(pendingLegacy){status='AWAITING_ACKNOWLEDGMENT';coverageStatusLabel='Awaiting teacher response';}
  else if(covered){status='COVERED';coverageStatusLabel=acknowledged?'Confirmed coverage':'Assigned · teacher response not recorded';}
  else if(provisionalAccepted){status='PROVISIONAL_ACCEPTED';coverageStatusLabel='Accepted — awaiting official approval';}
  else if(pending){status='AWAITING_ACKNOWLEDGMENT';coverageStatusLabel='Awaiting teacher response';}
  else if(offer?.status==='DECLINED'){status=p.canAssign?'NEEDS_COVERAGE':'REVIEW_REQUIRED';coverageStatusLabel='Declined — replacement needed';}
  else if(offer?.status==='UNAVAILABLE'){status=p.canAssign?'NEEDS_COVERAGE':'REVIEW_REQUIRED';coverageStatusLabel='Unavailable — replacement needed';}
  else if(offer?.status==='EXPIRED'||!upcoming){status='REVIEW_REQUIRED';coverageStatusLabel='Expired';}
  else if(offer?.status==='CANCELLED'){status=p.canAssign?'NEEDS_COVERAGE':'REVIEW_REQUIRED';coverageStatusLabel='Cancelled';}
  else {status=p.canAssign?'NEEDS_COVERAGE':'REVIEW_REQUIRED';coverageStatusLabel='Unassigned';}
  const substitutes=includeCandidates&&p.canAssign&&!hasActiveOffer&&!pendingLegacy
   ?await availableTeachers(db,schoolId,row,p,reviewerId,null,{subjectHints:true}):[];
  // Keep the current eligible set. Prefer teachers already assigned to the
  // linked subject without choosing a substitute on the reviewer's behalf.
  const orderedSubstitutes=[...substitutes].sort((left,right)=>
   Number(right.teachesSubject===true)-Number(left.teachesSubject===true));
  coverage.push({...p,status,coverageStatusLabel,
    acknowledged,offerId:offer?.offerId||null,offerStatus:offer?.status||(pendingLegacy?'PENDING':null),
    offeredSubstituteName:offer?.substituteName||(pendingLegacy?p.effectiveTeacherName:null),
    canAssign:!!p.canAssign&&!hasActiveOffer&&!pendingLegacy,
    substitutes:orderedSubstitutes});
 }
 const summary={
  affected:coverage.length,
  accepted:coverage.filter(c=>c.status==='COVERED'||c.status==='PROVISIONAL_ACCEPTED').length,
  confirmed:coverage.filter(c=>c.status==='COVERED').length,
  provisionalAccepted:coverage.filter(c=>c.status==='PROVISIONAL_ACCEPTED').length,
  pending:coverage.filter(c=>c.status==='AWAITING_ACKNOWLEDGMENT').length,
  uncovered:coverage.filter(c=>!['COVERED','PROVISIONAL_ACCEPTED','AWAITING_ACKNOWLEDGMENT'].includes(c.status)).length,
  declined:coverage.filter(c=>c.offerStatus==='DECLINED'&&c.status!=='COVERED').length,
  unavailable:coverage.filter(c=>c.offerStatus==='UNAVAILABLE'&&c.status!=='COVERED').length,
  expired:coverage.filter(c=>c.coverageStatusLabel==='Expired').length,
  cancelled:coverage.filter(c=>c.coverageStatusLabel==='Cancelled').length,
  unassigned:coverage.filter(c=>c.coverageStatusLabel==='Unassigned').length
 };
 return {coverage,limited,offers,summary};
}
async function validatePlan(db,schoolId,row,reviewerId,choices,excludeOfferId=null){
 if(!choices.length)return [];
 const session=await sessionFor(db,schoolId,row);
 const {periods}=await affectedPeriods(db,schoolId,row,session);
 const checked=[];
 for(const choice of choices){
  const p=periods.find(p=>p.periodId===choice.periodId&&p.classDate===choice.classDate&&p.canAssign);
  if(!p)throw Error('Class changed or cannot safely be reassigned. Refresh coverage.');
  const activeOffer=await db.query(`SELECT 1 FROM class_coverage_offers q WHERE q.school_id=$1 AND q.period_id=$2 AND q.class_date=$3::date
   AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
   AND ($4::uuid IS NULL OR q.offer_id<>$4::uuid) LIMIT 1`,[schoolId,p.periodId,p.classDate,excludeOfferId||null]);
  if(activeOffer.rowCount)throw Error('This class already has an active coverage request or provisional acceptance. Refresh coverage.');
  const t=(await availableTeachers(db,schoolId,row,p,reviewerId,excludeOfferId)).find(t=>t.userId===choice.substituteUserId);
  if(!t)throw Error('Substitute no longer available. Refresh coverage.');
  if(checked.some(c=>c.classDate===p.classDate&&c.substituteUserId===choice.substituteUserId&&c.startTime<p.endTime&&c.endTime>p.startTime))throw Error('Substitute has overlapping coverage choices.');
  checked.push({...choice,startTime:p.startTime,endTime:p.endTime,substituteName:t.displayName});
 }
 return checked;
}
async function applyPlan(db,schoolId,row,reviewerId,plan,session,accepted=false,excludeOfferId=null,opts={}){
 if(!plan.length)return {assigned:0,pending:0,unavailable:0};
 const {periods}=await affectedPeriods(db,schoolId,row,session);
 let assigned=0,pending=0,unavailable=0;
 for(const c of plan){
  const p=periods.find(p=>p.periodId===c.periodId&&p.classDate===c.classDate&&p.canAssign&&p.startTime===c.startTime&&p.endTime===c.endTime);
  if(!p){unavailable++;continue;}
  await lockStaffAuthorization(db,schoolId,c.substituteUserId);
  if(!(await availableTeachers(db,schoolId,row,p,reviewerId,excludeOfferId)).some(t=>t.userId===c.substituteUserId)){unavailable++;continue;}
  if(!accepted){
   const queued=await queueCoverageOffer(db,{schoolId,source:'LEAVE',requestId:row.request_id,periodId:p.periodId,classDate:p.classDate,startTime:p.startTime,endTime:p.endTime,originalId:row.staff_user_id,substituteId:c.substituteUserId,assignedBy:reviewerId,provisional:Boolean(opts.provisional)});
   if(queued)pending++;else unavailable++;
   continue;
  }
  const id=randomUUID();
  const result=await db.query(`INSERT INTO schedule_day_adjustments
    (adjustment_id,school_id,period_id,school_date,adjustment_type,teacher_user_id,reason_type,notes,created_by_user_id,coverage_ack_status,coverage_responded_at)
   SELECT $1,$2,$3,$4::date,'SUBSTITUTE',$5,'LEAVE',$6,$7,'ACCEPTED',COALESCE($8::timestamptz,NOW())
   WHERE NOT EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=$2 AND e.period_id=$3 AND e.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=$2 AND m.period_id=$3 AND m.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM class_qr_sessions q WHERE q.school_id=$2 AND q.period_id=$3 AND q.school_date=$4::date)
   AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=$2 AND f.period_id=$3 AND f.school_date=$4::date AND f.finalized=TRUE)
   ON CONFLICT(school_id,period_id,school_date) DO NOTHING RETURNING adjustment_id`,
   [id,schoolId,p.periodId,p.classDate,c.substituteUserId,'Leave coverage '+row.request_id,reviewerId,opts.respondedAt||null]);
  if(!result.rowCount){unavailable++;continue;}
  assigned++;
 }
 return {assigned,pending,unavailable};
}
async function removeUnusedCoverage(db,schoolId,row,endDate){
 // Only linked, untouched future assignments are released; existing attendance is immutable.
 return db.query(`DELETE FROM schedule_day_adjustments a USING class_periods p
 WHERE a.school_id=$1 AND a.reason_type='LEAVE' AND a.notes=$2 AND a.adjustment_type='SUBSTITUTE'
  AND p.school_id=a.school_id AND p.period_id=a.period_id
  AND (a.school_date+COALESCE(a.start_time,p.start_time)) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
  AND ($3::date IS NULL OR a.school_date>$3::date)
  AND NOT EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=a.school_id AND e.period_id=a.period_id AND e.school_date=a.school_date)
  AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=a.school_id AND m.period_id=a.period_id AND m.school_date=a.school_date)
  AND NOT EXISTS(SELECT 1 FROM class_qr_sessions q WHERE q.school_id=a.school_id AND q.period_id=a.period_id AND q.school_date=a.school_date)
  AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=a.school_id AND f.period_id=a.period_id AND f.school_date=a.school_date AND f.finalized=TRUE)
 RETURNING a.adjustment_id,a.teacher_user_id`,[schoolId,'Leave coverage '+row.request_id,endDate||null]);
}
module.exports={COVERAGE_SCOPE_SQL,parseCoveragePlan,lockCoverage,affectedPeriods,availableTeachers,sessionFor,preview,validatePlan,applyPlan,removeUnusedCoverage};
