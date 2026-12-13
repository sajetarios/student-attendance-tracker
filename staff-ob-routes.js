'use strict';
const {randomUUID}=require('node:crypto');
const express=require('express');
const {rolesForOperation}=require('./public/workspace-policy');
const {approvedObConflicts}=require('./attendance-authorization-conflicts');
const {queueCoverageOffer,getOffers,closeStale,cancelPendingOffers,flushExpiredIfNeeded,activateOffer,registerCoverageResponses}=require('./coverage-acknowledgment');
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const roles=['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'];
const validIsoStamp=value=>{
 const str=String(value||'');
 if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+08:00)$/.test(str))return false;
 const day=new Date(str.slice(0,10)+'T00:00:00Z');
 return Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===str.slice(0,10)&&Number.isFinite(Date.parse(str));
};
function formatDurationMinutes(minutes){
 const rounded=Math.round(Number(minutes||0)*100)/100;
 if(!Number.isFinite(rounded)||rounded<=0)return '0m';
 if(rounded<1)return Math.max(1,Math.round(rounded*60))+'s';
 const whole=Math.round(rounded),h=Math.floor(whole/60),m=whole%60;
 return h>0?(m>0?h+'h '+m+'m':h+'h'):m+'m';
}
function buildConflictDetail(row){
 const overlapMinutes=Math.round(Number(row.overlapMinutes||0)*100)/100;
 const durationText=formatDurationMinutes(overlapMinutes);
 const isCompletion=row.conflictMode==='COMPLETION';
 const kindLabel=row.kind==='OB'?'Approved Official Business':'Approved Leave';
 const label=row.label||(row.kind==='OB'?'Official Business':'Approved leave');
 const reason=isCompletion
  ?`Reported actual completion extends the effective OB interval and overlaps ${kindLabel} (${label}) by ${durationText}. Verification cannot proceed until reconciled.`
  :`Requested OB interval overlaps ${kindLabel} (${label}) by ${durationText}. Authorization cannot proceed until reconciled.`;
 const responsibleOfficer=isCompletion
  ?'Principal (correct actual completion using verified evidence, return completion to employee, or amend/cancel conflicting OB)'
  :'Principal (amend or cancel conflicting authorization) or Applicant (withdraw and revise request)';
 const resolutionActions=isCompletion
  ?['CORRECT_COMPLETION','RETURN_FOR_CORRECTION','AMEND_AUTHORIZATION','CANCEL_AUTHORIZATION']
  :['AMEND_AUTHORIZATION','CANCEL_AUTHORIZATION','DISAPPROVE'];
 return {
  requestId:row.requestId,conflictMode:row.conflictMode||'COMPLETION',
  kind:row.kind,conflictId:row.conflictId||null,label,destination:row.destination||null,
  startsAt:row.startsAt,endsAt:row.endsAt,
  affectedStartsAt:row.affectedStartsAt||null,affectedEndsAt:row.affectedEndsAt||null,
  authorizedEndsAt:row.authorizedEndsAt||null,
  overlapStartsAt:row.overlapStartsAt||null,overlapEndsAt:row.overlapEndsAt||null,
  overlapMinutes,durationText,reason,responsibleOfficer,resolutionActions
 };
}
function normalizeCoverageSummary(row){
 const total=Number(row?.coverageTotal||0);
 const upcomingUncovered=Number(row?.coverageUpcomingUncovered||0);
 const elapsedUncovered=Number(row?.coverageElapsedUncovered||0);
 const assigned=Number(row?.coverageAssigned||0);
 const documented=Number(row?.coverageDocumented||0);
 const noCoverageRequired=Number(row?.coverageNoRequired||0);
 const rescheduled=Number(row?.coverageRescheduled||0);
 const cancelled=Number(row?.coverageCancelled||0);
 const unresolvedCount=upcomingUncovered+elapsedUncovered;
 let status='NOT_APPLICABLE';
 if(row?.status==='APPROVED'){
  if(!total)status='NO_CLASSES_AFFECTED';
  else if(upcomingUncovered>0)status='NEEDS_COVERAGE';
  else if(elapsedUncovered>0)status='ELAPSED_DOCUMENTATION_NEEDED';
  else if(assigned>0)status='COVERED';
  else if(documented>0)status='ELAPSED_DOCUMENTED';
  else if(noCoverageRequired>0)status='NO_COVERAGE_REQUIRED';
  else status='RESOLVED';
 }
 return {total,upcomingUncovered,elapsedUncovered,assigned,documented,noCoverageRequired,rescheduled,cancelled,unresolvedCount,status};
}
function classifyObWorkflow(ob,now=Date.now(),{includeCoverage=true}={}){
 const conflicts=Array.isArray(ob.conflicts)?ob.conflicts:(Array.isArray(ob.completionConflicts)?ob.completionConflicts:[]);
 const hasConflict=conflicts.length>0;
 const coverageSummary=ob.coverageSummary||normalizeCoverageSummary(ob);
 const status=ob.status,role=ob.staffRole,completionStatus=ob.completionStatus||null;
 let primaryStatusCode='AUTHORIZED',primaryStatus='Authorized',stageStep=4,stageExplanation='Authorized by Principal.';
 if(hasConflict){
  primaryStatusCode='NEEDS_RESOLUTION';primaryStatus='Needs resolution';
  stageStep=status==='APPROVED'?6:3;
  stageExplanation=status==='APPROVED'
   ?'Reported OB completion overlaps another approved authorization. Review and resolve before verification.'
   :'OB authorization interval overlaps an approved authorization. Reconcile before approval.';
 }else if(status==='PENDING_HEAD'&&role!=='DEPARTMENT_HEAD'){
  primaryStatusCode='PENDING_RECOMMENDATION';primaryStatus='Pending Department Head';stageStep=2;
  stageExplanation=includeCoverage?'Awaiting Department Head recommendation and affected-class coverage review.':'Awaiting Department Head recommendation.';
 }else if(status==='PENDING_ADMIN'||(status==='PENDING_HEAD'&&role==='DEPARTMENT_HEAD')){
  primaryStatusCode='PENDING_AUTHORIZATION';primaryStatus='Pending Principal authorization';stageStep=3;
  stageExplanation='Awaiting Principal authorization after physical Locator Slip verification.';
 }else if(status==='REJECTED'){
  primaryStatusCode='DISAPPROVED';primaryStatus='Disapproved';stageStep=8;
  stageExplanation='Official Business request was disapproved.';
 }else if(status==='CANCELLED'){
  primaryStatusCode='CANCELLED';primaryStatus='Cancelled';stageStep=8;
  stageExplanation='Official Business request was withdrawn or cancelled.';
 }else if(status==='APPROVED'){
  if(completionStatus==='VERIFIED'){
   primaryStatusCode='COMPLETED';primaryStatus='Completed';stageStep=8;
   stageExplanation='Authorized and actual OB completion verified.';
  }else if(completionStatus==='PENDING_PRINCIPAL'){
   primaryStatusCode='PENDING_COMPLETION_VERIFICATION';primaryStatus='Pending completion verification';stageStep=6;
   stageExplanation='Authorized OB; reported completion awaits Principal evidence verification.';
  }else if(completionStatus==='PENDING_HEAD'){
   primaryStatusCode='PENDING_COMPLETION_RECOMMENDATION';primaryStatus='Pending completion review';stageStep=6;
   stageExplanation='Authorized OB; reported completion awaits Department Head recommendation.';
  }else if(completionStatus==='REJECTED'){
   primaryStatusCode='COMPLETION_CORRECTION_NEEDED';primaryStatus='Completion correction needed';stageStep=5;
   stageExplanation='Authorized OB; completion report was returned to the employee for correction.';
  }else if(includeCoverage&&coverageSummary.unresolvedCount>0){
   primaryStatusCode='COVERAGE_REQUIRED';
   primaryStatus=coverageSummary.upcomingUncovered>0?'Coverage required':'Elapsed coverage undocumented';
   stageStep=4;
   stageExplanation=coverageSummary.upcomingUncovered>0
    ?'Authorized OB; upcoming affected classes require substitute coverage.'
    :'Authorized OB; elapsed affected class periods require coverage documentation.';
  }else if(Number.isFinite(Date.parse(ob.endsAt))&&Date.parse(ob.endsAt)<=now){
   primaryStatusCode='AWAITING_COMPLETION_REPORT';primaryStatus='Awaiting completion report';stageStep=5;
   stageExplanation='Authorized OB period ended; awaiting employee completion report.';
  }else{
   primaryStatusCode='AUTHORIZED';primaryStatus='Authorized';stageStep=4;
   stageExplanation='Authorized by Principal; active or upcoming official business.';
  }
 }
 return {
  authorizationStatus:status,
  completionStatus,
  ...(includeCoverage?{coverageStatus:coverageSummary.status,coverageSummary}:{}),
  hasConflict,
  primaryStatusCode,
  primaryStatus,
  stageStep,
  stageExplanation
 };
}
function summarizeObRequests(requests){
 const counts={pendingAuthorization:0,pendingRecommendation:0,pendingCompletion:0,coverageRequired:0,needsResolution:0,completed:0,allPending:0};
 for(const r of requests){
  const isPendingAuth=r.status==='PENDING_ADMIN'||(r.status==='PENDING_HEAD'&&r.staffRole==='DEPARTMENT_HEAD');
  const isPendingRec=(r.status==='PENDING_HEAD'&&r.staffRole!=='DEPARTMENT_HEAD')||(r.status==='APPROVED'&&r.completionStatus==='PENDING_HEAD');
  const isPendingComp=r.status==='APPROVED'&&r.completionStatus==='PENDING_PRINCIPAL';
  const isCompleted=r.status==='APPROVED'&&r.completionStatus==='VERIFIED';
  const hasCoverageGap=r.status==='APPROVED'&&(r.coverageSummary?.unresolvedCount||0)>0;
  const needsRes=Boolean(r.hasConflict)||(r.status==='APPROVED'&&r.completionStatus==='REJECTED');
  if(isPendingAuth)counts.pendingAuthorization++;
  if(isPendingRec)counts.pendingRecommendation++;
  if(isPendingComp)counts.pendingCompletion++;
  if(hasCoverageGap)counts.coverageRequired++;
  if(r.conflictCheckUnavailable)counts.needsResolution=null;
  else if(needsRes&&counts.needsResolution!==null)counts.needsResolution++;
  if(isCompleted)counts.completed++;
  if(isPendingAuth||isPendingRec||isPendingComp)counts.allPending++;
 }
 return counts;
}
function registerStaffObRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const auth=[authenticateSchoolClient,requireSchoolRoles(...roles)];
 const respondError=(res,e)=>{console.error('Staff OB request error:',e.message);return res.status(503).json({error:'Official Business service unavailable.'});};
 const audit=(client,req,action,id,details)=>client.query(
  `INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details)
   VALUES($1,$2,$3,'STAFF_OFFICIAL_BUSINESS',$4,$5::jsonb)`,
  [req.auth.schoolId,req.auth.userId,action,id,JSON.stringify(details)]);
 const ownScope=req=>String(req.query?.scope||'').toLowerCase()==='mine';
 const scoped=(req)=>ownScope(req)?' AND o.staff_user_id=$2':req.auth.role==='DEPARTMENT_HEAD'?(req.query?.scope==='department'?' AND o.department_id=$2 AND o.staff_user_id<>$3':' AND o.department_id=$2'):' AND o.staff_user_id=$2';
 const params=(req)=>ownScope(req)?[req.auth.schoolId,req.auth.userId]:req.auth.role==='DEPARTMENT_HEAD'&&req.query?.scope==='department'?[req.auth.schoolId,req.auth.departmentId,req.auth.userId]:[req.auth.schoolId,req.auth.role==='DEPARTMENT_HEAD'?req.auth.departmentId:req.auth.userId];
 const coverageSubquerySelect=`
    COALESCE(cov.total,0)::int AS "coverageTotal",
    COALESCE(cov.upcoming_uncovered,0)::int AS "coverageUpcomingUncovered",
    COALESCE(cov.elapsed_uncovered,0)::int AS "coverageElapsedUncovered",
    COALESCE(cov.assigned,0)::int AS "coverageAssigned",
    COALESCE(cov.documented,0)::int AS "coverageDocumented",
    COALESCE(cov.no_required,0)::int AS "coverageNoRequired",
    COALESCE(cov.rescheduled,0)::int AS "coverageRescheduled",
    COALESCE(cov.cancelled,0)::int AS "coverageCancelled"`;
 const coverageLateralJoin=`
    LEFT JOIN LATERAL (
     SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE c.status='NEEDS_COVERAGE' AND ((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')>NOW())::int AS upcoming_uncovered,
      COUNT(*) FILTER (WHERE c.status='NEEDS_COVERAGE' AND ((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')<=NOW())::int AS elapsed_uncovered,
      COUNT(*) FILTER (WHERE c.status='SUBSTITUTE_ASSIGNED')::int AS assigned,
      COUNT(*) FILTER (WHERE c.status='ELAPSED_DOCUMENTED')::int AS documented,
      COUNT(*) FILTER (WHERE c.status='NO_COVERAGE_REQUIRED')::int AS no_required,
      COUNT(*) FILTER (WHERE c.status='RESCHEDULED')::int AS rescheduled,
      COUNT(*) FILTER (WHERE c.status='CANCELLED')::int AS cancelled
     FROM staff_ob_class_coverage c
     JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
     WHERE c.school_id=o.school_id AND c.request_id=o.request_id
    ) cov ON o.status='APPROVED'`;
 const completionHeadTimestampExpr=`COALESCE(o.completion_head_decided_at,(
     SELECT a.created_at FROM staff_attendance_audit a
     WHERE a.school_id=o.school_id AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS'
      AND a.action IN ('STAFF_OB_COMPLETION_RECOMMENDED','STAFF_OB_COMPLETION_HEAD_REJECTED')
      AND (o.completion_submitted_at IS NULL OR a.created_at>=o.completion_submitted_at)
     ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1)) AS "completionHeadDecidedAt"`;

 // Read-only genuine verified gate scans across each OB's Manila calendar dates.
 // Never alters attendance or synthesizes clock punches.
 async function loadObGateTimestamps(db,schoolId,requests){
  const valid=requests.filter(r=>uuid.test(r.requestId)&&uuid.test(r.staffUserId)&&r.startsAt&&r.endsAt);
  if(!valid.length)return new Map();
  const ids=valid.map(r=>r.requestId);
  const result=await db.query(`
   WITH target_obs AS (
    SELECT o.request_id,o.staff_user_id,
     (o.starts_at AT TIME ZONE 'Asia/Manila')::date AS from_date,
     (GREATEST(o.ends_at,COALESCE(o.completion_at,o.ends_at)) AT TIME ZONE 'Asia/Manila')::date AS to_date
    FROM staff_official_business_requests o
    WHERE o.school_id=$1 AND o.request_id=ANY($2::uuid[])
   ), verified_scans AS (
    SELECT t.request_id,to_char(e.school_date,'YYYY-MM-DD') AS "schoolDate",
     CASE WHEN e.gate_direction='OUT' THEN 'TIME_OUT' ELSE 'TIME_IN' END AS "eventType",
     e.occurred_at AS "occurredAt"
    FROM target_obs t
    JOIN staff_attendance_events e ON e.school_id=$1 AND e.staff_user_id=t.staff_user_id
     AND e.school_date BETWEEN t.from_date AND t.to_date
     AND e.event_kind='GATE_MOVEMENT' AND e.verification_status='VERIFIED'
    UNION ALL
    SELECT t.request_id,to_char(g.school_date,'YYYY-MM-DD') AS "schoolDate",
     g.event_type AS "eventType",g.occurred_at AS "occurredAt"
    FROM target_obs t
    JOIN teacher_gate_events g ON g.school_id=$1 AND g.teacher_user_id=t.staff_user_id
     AND g.school_date BETWEEN t.from_date AND t.to_date
     AND g.photo_verified=TRUE
     AND NOT EXISTS(SELECT 1 FROM staff_attendance_events e WHERE e.school_id=g.school_id AND e.legacy_gate_event_id=g.event_id)
   )
   SELECT request_id AS "requestId","schoolDate","eventType","occurredAt"
   FROM verified_scans
   ORDER BY request_id,"occurredAt" ASC`,[schoolId,ids]);
  const map=new Map();
  for(const row of result.rows){
   if(!map.has(row.requestId))map.set(row.requestId,[]);
   map.get(row.requestId).push({schoolDate:row.schoolDate,eventType:row.eventType,occurredAt:row.occurredAt});
  }
  return map;
 }

 // Evaluate half-open interval conflicts for both pending OB authorizations and OB completions.
 async function authorizationConflictDetails(db,schoolId,requestIds,{excludeStaffUserId=null,overrideRange=null}={}){
  const validIds=(requestIds||[]).filter(id=>uuid.test(id));
  if(!validIds.length)return [];
  const hasOverride=Boolean(overrideRange&&overrideRange.startsAt&&overrideRange.endsAt);
  const result=await db.query(`
   WITH current_ob AS (
    SELECT o.request_id,o.school_id,o.staff_user_id,o.status,o.completion_status,
     COALESCE($4::timestamptz,o.starts_at) AS current_start,
     COALESCE($5::timestamptz,CASE WHEN o.status='APPROVED' AND o.completion_at IS NOT NULL THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END) AS proposed_end,
     o.ends_at AS authorized_end,
     CASE WHEN $4::timestamptz IS NOT NULL THEN 'AUTHORIZATION'
          WHEN o.status='APPROVED' AND o.completion_status IN ('PENDING_HEAD','PENDING_PRINCIPAL','VERIFIED','REJECTED') THEN 'COMPLETION'
          ELSE 'AUTHORIZATION' END AS conflict_mode
    FROM staff_official_business_requests o
    JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    WHERE o.school_id=$1 AND o.request_id=ANY($2::uuid[])
     AND ($3::uuid IS NULL OR o.staff_user_id<>$3::uuid)
     AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
     AND (o.status IN ('PENDING_HEAD','PENDING_ADMIN')
      OR (o.status='APPROVED' AND (o.completion_status IN ('PENDING_HEAD','PENDING_PRINCIPAL','VERIFIED') OR $4::timestamptz IS NOT NULL)))
   ), candidates AS (
    SELECT c.request_id AS "requestId",c.conflict_mode AS "conflictMode",'OB'::text AS kind,
     other.request_id::text AS "conflictId",other.purpose AS label,other.destination,
     other.starts_at AS "startsAt",
     CASE WHEN other.completion_status='VERIFIED' THEN GREATEST(other.ends_at,other.completion_at) ELSE other.ends_at END AS "endsAt",
     c.current_start AS "affectedStartsAt",c.proposed_end AS "affectedEndsAt",c.authorized_end AS "authorizedEndsAt"
    FROM current_ob c JOIN staff_official_business_requests other
     ON other.school_id=c.school_id AND other.staff_user_id=c.staff_user_id
      AND other.request_id<>c.request_id AND other.status='APPROVED'
    UNION ALL
    SELECT c.request_id,c.conflict_mode,'LEAVE',l.leave_id::text,l.leave_type,NULL::text,
     (CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila',
     (CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila',
     c.current_start,c.proposed_end,c.authorized_end
    FROM current_ob c JOIN staff_form48_approved_leaves l
     ON l.school_id=c.school_id AND l.staff_user_id=c.staff_user_id AND l.revoked_at IS NULL
    UNION ALL
    SELECT c.request_id,c.conflict_mode,'LEAVE',NULL::text,'Recorded leave status',NULL::text,
     u.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila',
     (u.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila',
     c.current_start,c.proposed_end,c.authorized_end
    FROM current_ob c JOIN school_users u ON u.school_id=c.school_id AND u.user_id=c.staff_user_id
     AND u.teacher_status='ON_LEAVE' AND u.leave_start_date IS NOT NULL AND u.expected_return_date IS NOT NULL
   )
   SELECT "requestId","conflictMode",kind,"conflictId",label,destination,"startsAt","endsAt",
    "affectedStartsAt","affectedEndsAt","authorizedEndsAt",
    GREATEST("startsAt","affectedStartsAt") AS "overlapStartsAt",
    LEAST("endsAt","affectedEndsAt") AS "overlapEndsAt",
    EXTRACT(EPOCH FROM LEAST("endsAt","affectedEndsAt")-GREATEST("startsAt","affectedStartsAt"))/60 AS "overlapMinutes"
   FROM candidates WHERE "startsAt"<"affectedEndsAt" AND "endsAt">"affectedStartsAt"
   ORDER BY "requestId","startsAt",kind`,
   [schoolId,validIds,excludeStaffUserId||null,hasOverride?overrideRange.startsAt:null,hasOverride?overrideRange.endsAt:null]);
  return result.rows.map(buildConflictDetail);
 }
 async function completionConflictDetails(db,schoolId,requestIds,principalId){
  return authorizationConflictDetails(db,schoolId,requestIds,{excludeStaffUserId:principalId});
 }
 function classifyPendingCoverageItem(period,offer){
  const upcoming=period.isUpcoming!==false;
  const offerStatus=offer?.status||null;
  let coverageCategory='UNASSIGNED',coverageStatusLabel='Unassigned';
  if(offerStatus==='PROVISIONAL_ACCEPTED'){coverageCategory='PROVISIONAL_ACCEPTED';coverageStatusLabel='Accepted — awaiting official approval';}
  else if(offerStatus==='PENDING'){coverageCategory='AWAITING_ACKNOWLEDGMENT';coverageStatusLabel='Awaiting teacher response';}
  else if(offerStatus==='ACCEPTED'){coverageCategory='SUBSTITUTE_ASSIGNED';coverageStatusLabel='Confirmed coverage';}
  else if(offerStatus==='DECLINED'){coverageCategory='DECLINED';coverageStatusLabel='Declined — replacement needed';}
  else if(offerStatus==='UNAVAILABLE'){coverageCategory='UNAVAILABLE';coverageStatusLabel='Unavailable — replacement needed';}
  else if(offerStatus==='EXPIRED'||!upcoming){coverageCategory='EXPIRED';coverageStatusLabel='Expired';}
  else if(offerStatus==='CANCELLED'){coverageCategory='CANCELLED';coverageStatusLabel='Cancelled';}
  return {
   ...period,
   offerId:offer?.offerId||null,
   offerStatus,
   substituteUserId:offer?.substituteUserId||null,
   substituteName:offer?.substituteName||null,
   offeredSubstituteName:offer?.substituteName||null,
   coverageCategory,
   coverageStatusLabel
  };
 }
 function summarizeProvisionalCoverage(items){
  const list=Array.isArray(items)?items:[];
  const accepted=list.filter(i=>i.coverageCategory==='PROVISIONAL_ACCEPTED'||i.coverageCategory==='SUBSTITUTE_ASSIGNED').length;
  const pending=list.filter(i=>i.coverageCategory==='AWAITING_ACKNOWLEDGMENT').length;
  const declined=list.filter(i=>i.coverageCategory==='DECLINED').length;
  const unavailable=list.filter(i=>i.coverageCategory==='UNAVAILABLE').length;
  const expired=list.filter(i=>i.coverageCategory==='EXPIRED').length;
  const cancelled=list.filter(i=>i.coverageCategory==='CANCELLED').length;
  const unassigned=list.filter(i=>i.coverageCategory==='UNASSIGNED').length;
  const uncovered=list.filter(i=>['UNASSIGNED','DECLINED','UNAVAILABLE','EXPIRED'].includes(i.coverageCategory)).length;
  return {total:list.length,accepted,pending,uncovered,declined,unavailable,expired,cancelled,unassigned};
 }
 async function loadPendingObCoverageStatus(db,schoolId,requests){
  const pendingIds=requests
   .filter(r=>uuid.test(r.requestId)&&(r.status==='PENDING_ADMIN'||(r.status==='PENDING_HEAD'&&r.staffRole==='DEPARTMENT_HEAD')))
   .map(r=>r.requestId);
  if(!pendingIds.length)return new Map();
  const [periodsRes,offersRes]=await Promise.all([
   db.query(`
    SELECT DISTINCT ob.request_id AS "requestId",p.period_id AS "periodId",to_char(days.class_date,'YYYY-MM-DD') AS "classDate",
     p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
     to_char(p.start_time,'HH24:MI') AS "startTime",to_char(p.end_time,'HH24:MI') AS "endTime",
     ((days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()) AS "isUpcoming"
    FROM staff_official_business_requests ob
    JOIN LATERAL generate_series((ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
     (ob.ends_at AT TIME ZONE 'Asia/Manila')::date,interval '1 day') AS days(class_date) ON TRUE
    JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
     AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
     AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
    WHERE ob.school_id=$1 AND ob.request_id=ANY($2::uuid[])
     AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<ob.ends_at
     AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
     AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM days.class_date)::int)
       OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
        WHERE ce.school_id=p.school_id AND ce.calendar_date=days.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
     AND (EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE' AND a.teacher_user_id=ob.staff_user_id)
      OR (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id
        AND ta.teacher_user_id=ob.staff_user_id)
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
        AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE')))
     AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
      AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))
       OR (ex.exception_type='SHORTENED_DAY' AND ex.dismissal_time IS NOT NULL AND p.end_time>ex.dismissal_time)))
     AND (NOT EXISTS(SELECT 1 FROM school_operating_days op WHERE op.school_id=ob.school_id AND op.weekday=EXTRACT(DOW FROM days.class_date)::int AND op.is_operating_day=FALSE)
      OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=ob.school_id AND ce.calendar_date=days.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS','SHORTENED_DAY')))
     AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
    ORDER BY ob.request_id,"classDate","startTime","periodId"`,[schoolId,pendingIds]),
   db.query(`
    SELECT DISTINCT ON (q.request_id,q.period_id,q.class_date)
     q.request_id AS "requestId",q.offer_id AS "offerId",q.period_id AS "periodId",
     to_char(q.class_date,'YYYY-MM-DD') AS "classDate",q.status AS "rawStatus",
     CASE WHEN q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'<=clock_timestamp() THEN 'EXPIRED' ELSE q.status END AS status,
     q.substitute_user_id AS "substituteUserId",u.display_name AS "substituteName"
    FROM class_coverage_offers q
    JOIN school_users u ON u.school_id=q.school_id AND u.user_id=q.substitute_user_id
    WHERE q.school_id=$1 AND q.source='OB' AND q.request_id=ANY($2::uuid[])
    ORDER BY q.request_id,q.period_id,q.class_date,q.created_at DESC,q.offer_id DESC`,[schoolId,pendingIds])
  ]);
  await flushExpiredIfNeeded(db,schoolId,offersRes.rows);
  const offersByReq=new Map();
  for(const o of offersRes.rows){
   if(!offersByReq.has(o.requestId))offersByReq.set(o.requestId,new Map());
   offersByReq.get(o.requestId).set(o.periodId+':'+o.classDate,o);
  }
  const periodsByReq=new Map();
  for(const id of pendingIds)periodsByReq.set(id,[]);
  for(const p of periodsRes.rows){
   const offer=offersByReq.get(p.requestId)?.get(p.periodId+':'+p.classDate)||null;
   periodsByReq.get(p.requestId)?.push(classifyPendingCoverageItem(p,offer));
  }
  const out=new Map();
  for(const [reqId,items] of periodsByReq.entries()){
   out.set(reqId,{items,summary:summarizeProvisionalCoverage(items)});
  }
  return out;
 }
 async function enrichObRequests(db,schoolId,requests,{excludeStaffUserId=null,includeCoverage=true}={}){
  const activeIds=requests
   .filter(r=>uuid.test(r.requestId)&&(r.status==='PENDING_HEAD'||r.status==='PENDING_ADMIN'||(r.status==='APPROVED'&&['PENDING_HEAD','PENDING_PRINCIPAL'].includes(r.completionStatus))))
   .map(r=>r.requestId);
  let conflictMap=new Map(),conflictUnavailable=false;
  if(activeIds.length){
   try{
    const list=await authorizationConflictDetails(db,schoolId,activeIds,{excludeStaffUserId});
    for(const item of list){
     if(!conflictMap.has(item.requestId))conflictMap.set(item.requestId,[]);
     conflictMap.get(item.requestId).push(item);
    }
   }catch(e){
    console.error('OB conflict preview:',e.message);
    conflictUnavailable=true;
   }
  }
  let gateMap=new Map(),gateContextUnavailable=false;
  const gateIds=requests.filter(r=>uuid.test(r.requestId)&&uuid.test(r.staffUserId));
  if(gateIds.length){
   try{gateMap=await loadObGateTimestamps(db,schoolId,gateIds);}
   catch(e){gateContextUnavailable=true;console.error('OB gate context preview:',e.message);}
  }
  let provisionalMap=new Map();
  try{if(includeCoverage)provisionalMap=await loadPendingObCoverageStatus(db,schoolId,requests);}
  catch(e){console.error('OB provisional coverage preview:',e.message);}
  return requests.map(row=>{
   const coverageSummary=normalizeCoverageSummary(row);
   const conflicts=conflictMap.get(row.requestId)||[];
   const completionConflicts=row.status==='APPROVED'&&['PENDING_HEAD','PENDING_PRINCIPAL'].includes(row.completionStatus)?conflicts:[];
   const prov=provisionalMap.get(row.requestId);
   const enriched={
    ...row,
    ...(includeCoverage?{coverageSummary}:{}),
    ...(prov?{provisionalCoverage:prov.items,provisionalCoverageSummary:prov.summary}:{}),
    conflicts,
    completionConflicts,
    ...(conflictUnavailable&&activeIds.includes(row.requestId)?{completionConflictCheckUnavailable:true,conflictCheckUnavailable:true}:{}),
    gateMovements:gateMap.get(row.requestId)||[],
    ...(gateContextUnavailable?{gateContextUnavailable:true}:{})
   };
   const workflow=classifyObWorkflow(enriched,Date.now(),{includeCoverage});
   delete enriched.coverageTotal;delete enriched.coverageUpcomingUncovered;delete enriched.coverageElapsedUncovered;
   delete enriched.coverageAssigned;delete enriched.coverageDocumented;delete enriched.coverageNoRequired;
   delete enriched.coverageRescheduled;delete enriched.coverageCancelled;
   return {...enriched,...workflow};
  });
 }

 app.get('/api/staff-attendance/official-business',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.role==='DEPARTMENT_HEAD'&&!req.auth.departmentId&&!ownScope(req))return res.status(403).json({error:'Department assignment required.'});
  const includeCoverage=rolesForOperation('officialBusiness.coverageRead').includes(req.auth.role);
  try{
   const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
    u.display_name AS "staffName",u.role AS "staffRole",o.department_id AS "departmentId",
    d.department_name AS "departmentName",
    o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",
    o.status,o.submitted_at AS "submittedAt",o.decision_note AS "decisionNote",
    o.completion_status AS "completionStatus",o.completion_at AS "completionAt",
    o.completion_reason AS "completionReason",o.completion_reference AS "completionReference",
    o.completion_head_note AS "completionHeadNote",o.completion_decision_note AS "completionDecisionNote",
    o.completion_decided_at AS "completionDecidedAt",o.completion_submitted_at AS "completionSubmittedAt",
    ${completionHeadTimestampExpr},
    o.head_decided_at AS "headDecidedAt",o.admin_decided_at AS "decidedAt"
    ${includeCoverage?", "+coverageSubquerySelect:""}
    FROM staff_official_business_requests o
    JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    LEFT JOIN school_departments d ON d.school_id=o.school_id AND d.department_id=o.department_id
    ${includeCoverage?coverageLateralJoin:""}
    WHERE o.school_id=$1${scoped(req)}
    ORDER BY o.submitted_at DESC LIMIT 100`,params(req));
   const requests=result.rows.length
    ?await enrichObRequests(pool,req.auth.schoolId,result.rows,{includeCoverage}):[];
   const summary=summarizeObRequests(requests);
   if(!includeCoverage)delete summary.coverageRequired;
   return res.json({requests,summary,historyLimit:100});
  }catch(e){return respondError(res,e);}
 });
 // PENDING_ADMIN is the legacy persisted school-authorization stage. The
 // actor for internal OB is the Principal; principal-owned SDO requests stay separate.
 // Install only the exact approved public master; no arbitrary files or employee data.
 app.post('/api/staff-attendance/official-business/locator-template',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),
  express.raw({type:'application/pdf',limit:'120kb'}),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!Buffer.isBuffer(req.body))return res.status(415).json({error:'Select the original official PDF.'});
   const {installTemplate,TEMPLATE_SHA}=require('./locator-slip');
   if(require('node:crypto').createHash('sha256').update(req.body).digest('hex')!==TEMPLATE_SHA)
    return res.status(422).json({error:'This is not the exact original DepEd Revised Annex E PDF. Select the unmodified official form.'});
   try{await installTemplate(pool,req.body);return res.json({installed:true});}
   catch(e){return respondError(res,e);}
  });
 // The official form is available only after recommendation (or direct Head filing).
 app.get('/api/staff-attendance/official-business/:id/locator-slip',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid official business request.'});
   try{
    const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
     u.display_name AS "staffName",u.teacher_position AS position,s.school_name AS "schoolName",
     o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",o.submitted_at AS "submittedAt",
     o.status,s.document_branding AS "documentBranding",d.approved_by_name AS "approvedBy",d.approved_by_position AS "approvedPosition",
     history.identity AS "approvedIdentity"
     FROM staff_official_business_requests o
     JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
     JOIN schools s ON s.school_id=o.school_id
     LEFT JOIN staff_form48_school_defaults d ON d.school_id=o.school_id
     LEFT JOIN LATERAL (SELECT details->'locatorIdentity' AS identity FROM staff_attendance_audit a
      WHERE a.school_id=o.school_id AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS'
       AND a.action='STAFF_OB_APPROVED' AND a.details ? 'locatorIdentity'
      ORDER BY a.created_at DESC LIMIT 1) history ON TRUE
     WHERE o.school_id=$1 AND o.request_id=$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
     AND (o.staff_user_id=$3 OR $4='PRINCIPAL')
     AND (o.status IN ('PENDING_ADMIN','APPROVED') OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD'))`,
     [req.auth.schoolId,req.params.id,req.auth.userId,req.auth.role]);
    if(!result.rowCount)return res.status(404).json({error:'Locator Slip is unavailable for this request or approval stage.'});
    const data=result.rows[0];
    const {documentIdentity,matiFields}=require('./mati-locator-slip');
    // Existing approvals without a saved identity keep the original Annex E.
    const identity=data.status==='APPROVED'?(data.approvedIdentity||{layout:'ANNEX_E'}):documentIdentity(data.documentBranding,data);
    if(identity.layout==='CENTRAL'){
     try{
      const {loadCentralTemplate,centralValues}=require('./central-locator-templates');
      const selected=await loadCentralTemplate(pool,identity.templateId,identity);
      const preview=req.query?.preview==='1';
      const output=await require('./locator-slip-preview').renderCentralLocator(selected.pdf_bytes,selected.mapping,!preview,centralValues(data,identity));
      res.set('Content-Type',preview?'image/png':'application/pdf');
      if(!preview)res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
      res.set('X-Content-Type-Options','nosniff');
      return res.send(output);
     }catch(e){console.error('Central Locator generation:',e.message);return res.status(e.code==='PREVIEW_BUSY'?429:422).json({error:e.code==='PREVIEW_BUSY'?e.message:'The verified division form could not be filled. Check your school identity and request details.'});}
    }
    const {getTemplate,buildLocatorSlip}=require('./locator-slip');
    let template;
    try{template=await getTemplate(pool);}catch(e){console.error('Locator Slip template:',e.message);return res.status(503).json({code:e.code==='LOCATOR_TEMPLATE_REQUIRED'?'LOCATOR_TEMPLATE_REQUIRED':'LOCATOR_TEMPLATE_UNAVAILABLE',error:e.code==='LOCATOR_TEMPLATE_REQUIRED'?e.message:'The Locator Slip master could not be verified. Contact support.'});}
    if(identity.layout==='MATI'){
     let fields;try{fields=matiFields(data,identity);}catch(e){return res.status(422).json({error:e.message});}
     try{
      const preview=req.query?.preview==='1';
      const output=await require('./locator-slip-preview').renderMatiLocator(template,fields,!preview);
      res.set('Content-Type',preview?'image/png':'application/pdf');
      if(!preview)res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
      return res.send(output);
     }catch(e){console.error('Mati Locator Slip:',e.message);return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The Mati Locator Slip could not be prepared. Verify the document fields and retry.'});}
    }
    let pdf;
    try{pdf=buildLocatorSlip(template,data);}catch(e){console.error('Locator Slip generation:',e.message);return res.status(422).json({error:e.message});}
    if(req.query?.preview==='1'){
     try{
      const {renderLocatorPreview}=require('./locator-slip-preview');
      const png=await renderLocatorPreview(pdf);
      res.set('Content-Type','image/png');
      return res.send(png);
     }catch(e){
      console.error('Locator Slip preview:',e.message);
      return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The in-app preview is temporarily unavailable. The PDF can still be downloaded.'});
     }
    }
    // Export a fresh, conventional print PDF from the same verified official page.
    // Never send the incremental source PDF to mobile viewers.
    try{pdf=await require('./locator-slip-preview').renderLocatorPrintPdf(pdf);}
    catch(e){console.error('Locator Slip print PDF:',e.message);return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The printable Locator Slip could not be prepared. Please retry.'});}
    res.set('Content-Type','application/pdf');
    res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
    res.set('X-Content-Type-Options','nosniff');
    return res.send(pdf);
   }catch(e){return respondError(res,e);}
  });

 const conflictExistsSql=`(
  EXISTS (SELECT 1 FROM staff_official_business_requests other
   WHERE other.school_id=o.school_id AND other.staff_user_id=o.staff_user_id
    AND other.request_id<>o.request_id AND other.status='APPROVED'
    AND other.starts_at < (CASE WHEN o.status='APPROVED' AND o.completion_at IS NOT NULL THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END)
    AND (CASE WHEN other.completion_status='VERIFIED' THEN GREATEST(other.ends_at,other.completion_at) ELSE other.ends_at END) > o.starts_at)
  OR EXISTS (SELECT 1 FROM staff_form48_approved_leaves l
   WHERE l.school_id=o.school_id AND l.staff_user_id=o.staff_user_id AND l.revoked_at IS NULL
    AND o.starts_at < ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila')
    AND (CASE WHEN o.status='APPROVED' AND o.completion_at IS NOT NULL THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END) > ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila'))
  OR EXISTS (SELECT 1 FROM school_users lu
   WHERE lu.school_id=o.school_id AND lu.user_id=o.staff_user_id AND lu.teacher_status='ON_LEAVE'
    AND lu.leave_start_date IS NOT NULL AND lu.expected_return_date IS NOT NULL
    AND o.starts_at < ((lu.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila')
    AND (CASE WHEN o.status='APPROVED' AND o.completion_at IS NOT NULL THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END) > (lu.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila'))
 )`;

 app.get('/api/principal/ob-approvals',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const rawScope=String(req.query?.filter||req.query?.scope||'pending').toLowerCase();
  const validFilters=new Set(['pending','pending_authorization','pending_recommendation','pending_completion','coverage_required','needs_resolution','completed','history','all']);
  const filter=validFilters.has(rawScope)?rawScope:'pending';
  const offset=Math.min(100000,Math.max(0,Number.parseInt(req.query?.offset,10)||0));
  const search=String(req.query?.q||'').trim().slice(0,120);
  const departmentId=req.query?.departmentId&&uuid.test(String(req.query.departmentId))?String(req.query.departmentId):null;
  const focusRequestId=req.query?.requestId&&uuid.test(String(req.query.requestId))?String(req.query.requestId):null;
  const filterClauses={
   pending:"(o.status='PENDING_ADMIN' OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD') OR (o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL'))",
   pending_authorization:"(o.status='PENDING_ADMIN' OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD'))",
   pending_recommendation:"((o.status='PENDING_HEAD' AND u.role IN ('TEACHER','SCHOOL_ADMIN')) OR (o.status='APPROVED' AND o.completion_status='PENDING_HEAD'))",
   pending_completion:"(o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL')",
   coverage_required:"(o.status='APPROVED' AND EXISTS(SELECT 1 FROM staff_ob_class_coverage c WHERE c.school_id=o.school_id AND c.request_id=o.request_id AND c.status='NEEDS_COVERAGE'))",
   needs_resolution:`(((o.status IN ('PENDING_HEAD','PENDING_ADMIN') OR (o.status='APPROVED' AND o.completion_status IN ('PENDING_HEAD','PENDING_PRINCIPAL'))) AND ${conflictExistsSql}) OR (o.status='APPROVED' AND o.completion_status='REJECTED'))`,
   completed:"(o.status='APPROVED' AND o.completion_status='VERIFIED')",
   history:"(o.status IN ('APPROVED','REJECTED','CANCELLED') AND NOT (o.status='APPROVED' AND COALESCE(o.completion_status,'')='PENDING_PRINCIPAL'))",
   all:'TRUE'
  };
  const queryParams=[req.auth.schoolId,req.auth.userId,offset];
  let extraWhere='';
  if(departmentId){queryParams.push(departmentId);extraWhere+=` AND o.department_id=$${queryParams.length}::uuid`;}
  if(focusRequestId){queryParams.push(focusRequestId);extraWhere+=` AND o.request_id=$${queryParams.length}::uuid`;}
  if(search){
   queryParams.push('%'+search.toLowerCase()+'%');
   const p='$'+queryParams.length;
   extraWhere+=` AND (LOWER(u.display_name) LIKE ${p} OR LOWER(o.purpose) LIKE ${p} OR LOWER(o.destination) LIKE ${p} OR LOWER(COALESCE(d.department_name,'')) LIKE ${p} OR to_char(o.starts_at AT TIME ZONE 'Asia/Manila','YYYY-MM-DD') LIKE ${p} OR to_char(o.ends_at AT TIME ZONE 'Asia/Manila','YYYY-MM-DD') LIKE ${p})`;
  }
  const activeClause=focusRequestId?'TRUE':filterClauses[filter];
  try{
   const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
     u.display_name AS "staffName",u.role AS "staffRole",o.department_id AS "departmentId",
     d.department_name AS "departmentName",
     o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",
     o.status,o.submitted_at AS "submittedAt",o.decision_note AS "decisionNote",
    o.completion_status AS "completionStatus",o.completion_at AS "completionAt",
    o.completion_reason AS "completionReason",o.completion_reference AS "completionReference",
    o.completion_head_note AS "completionHeadNote",o.completion_decision_note AS "completionDecisionNote",
    o.completion_decided_at AS "completionDecidedAt",o.completion_submitted_at AS "completionSubmittedAt",
    ${completionHeadTimestampExpr},
     o.head_decided_at AS "headDecidedAt",o.admin_decided_at AS "decidedAt",
     ${coverageSubquerySelect},
     CASE WHEN o.status='PENDING_ADMIN' THEN COALESCE((
      SELECT a.details->'coveragePlan' FROM staff_attendance_audit a WHERE a.school_id=o.school_id
       AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS' AND a.action='STAFF_OB_RECOMMENDED'
      ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1),'[]'::jsonb) ELSE '[]'::jsonb END AS "coveragePlan"
    FROM staff_official_business_requests o
    JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    LEFT JOIN school_departments d ON d.school_id=o.school_id AND d.department_id=o.department_id
    ${coverageLateralJoin}
    WHERE o.school_id=$1 AND o.staff_user_id<>$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
      AND (${activeClause})${extraWhere}
    ORDER BY o.submitted_at DESC,o.request_id DESC LIMIT 21 OFFSET $3`,
    queryParams);
   const rawRequests=result.rows.slice(0,20);
   let summary={pendingAuthorization:0,pendingRecommendation:0,pendingCompletion:0,coverageRequired:0,needsResolution:0,completed:0,allPending:0};
   try{
    const sumParams=[req.auth.schoolId,req.auth.userId];
    let deptFilter='';
    if(departmentId){sumParams.push(departmentId);deptFilter=' AND o.department_id=$3::uuid';}
    const counts=await pool.query(`SELECT
      COUNT(*) FILTER (WHERE o.status='PENDING_ADMIN' OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD'))::int AS "pendingAuthorization",
      COUNT(*) FILTER (WHERE (o.status='PENDING_HEAD' AND u.role IN ('TEACHER','SCHOOL_ADMIN')) OR (o.status='APPROVED' AND o.completion_status='PENDING_HEAD'))::int AS "pendingRecommendation",
      COUNT(*) FILTER (WHERE o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL')::int AS "pendingCompletion",
      COUNT(*) FILTER (WHERE o.status='APPROVED' AND EXISTS(SELECT 1 FROM staff_ob_class_coverage c WHERE c.school_id=o.school_id AND c.request_id=o.request_id AND c.status='NEEDS_COVERAGE'))::int AS "coverageRequired",
      COUNT(*) FILTER (WHERE ((o.status IN ('PENDING_HEAD','PENDING_ADMIN') OR (o.status='APPROVED' AND o.completion_status IN ('PENDING_HEAD','PENDING_PRINCIPAL'))) AND ${conflictExistsSql}) OR (o.status='APPROVED' AND o.completion_status='REJECTED'))::int AS "needsResolution",
      COUNT(*) FILTER (WHERE o.status='APPROVED' AND o.completion_status='VERIFIED')::int AS "completed"
     FROM staff_official_business_requests o
     JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
     WHERE o.school_id=$1 AND o.staff_user_id<>$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')${deptFilter}`,sumParams);
    if(counts.rows[0]){
     const c=counts.rows[0];
     summary={
      pendingAuthorization:Number(c.pendingAuthorization||0),
      pendingRecommendation:Number(c.pendingRecommendation||0),
      pendingCompletion:Number(c.pendingCompletion||0),
      coverageRequired:Number(c.coverageRequired||0),
      needsResolution:Number(c.needsResolution||0),
      completed:Number(c.completed||0),
      allPending:Number(c.pendingAuthorization||0)+Number(c.pendingCompletion||0)
     };
    }
   }catch(e){console.error('OB principal summary counts:',e.message);}
   const requests=await enrichObRequests(pool,req.auth.schoolId,rawRequests,{excludeStaffUserId:req.auth.userId});
   return res.json({requests,hasMore:result.rows.length>20,offset,filter,summary});
  }catch(e){return respondError(res,e);}
 });

 // Read-only candidate assessment. The existing transactional assignment route
 // still revalidates eligibility and conflicts before changing a schedule.
 async function eligibleCoverageTeachers(client,{schoolId,departmentId,staffUserId,reviewerId,classDate,periodId,startTime,endTime,excludeOfferId=null}){
  const candidates=await client.query(`
   SELECT u.user_id AS "userId",u.display_name AS "displayName"
   FROM school_users u
   WHERE u.school_id=$1 AND u.department_id=$2 AND u.user_id<>$3 AND u.user_id<>$4
    AND $6::uuid IS NOT NULL AND u.role='TEACHER' AND u.active=TRUE AND COALESCE(u.teacher_status,'ACTIVE')='ACTIVE'
    AND 'SUBJECT_TEACHER'=ANY(COALESCE(u.teacher_designations,ARRAY[]::text[]))
    AND NOT EXISTS(SELECT 1 FROM staff_form48_approved_leaves l
     WHERE l.school_id=u.school_id AND l.staff_user_id=u.user_id AND l.revoked_at IS NULL
      AND $5::date BETWEEN l.start_date AND l.end_date
      AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL
       OR ($7::time<l.session_end AND $8::time>l.session_start)))
    AND NOT EXISTS(SELECT 1 FROM staff_official_business_requests ob
     WHERE ob.school_id=u.school_id AND ob.staff_user_id=u.user_id AND ob.status='APPROVED'
      AND ob.starts_at < (($5::date+$8::time) AT TIME ZONE 'Asia/Manila')
      AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at,ob.completion_at) ELSE ob.ends_at END)
       > (($5::date+$7::time) AT TIME ZONE 'Asia/Manila'))
    AND NOT EXISTS(SELECT 1 FROM class_coverage_offers q
     WHERE q.school_id=u.school_id AND q.substitute_user_id=u.user_id
      AND q.class_date=$5::date AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED')
      AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
      AND q.start_time<$8::time AND q.end_time>$7::time
      AND ($9::uuid IS NULL OR q.offer_id<>$9::uuid))
    AND NOT EXISTS(SELECT 1 FROM class_periods p
     WHERE p.school_id=u.school_id AND p.active=TRUE
      AND (p.effective_from IS NULL OR p.effective_from<=$5::date)
      AND (p.effective_to IS NULL OR p.effective_to>=$5::date)
      AND p.start_time<$8::time AND p.end_time>$7::time
      AND (EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id
       AND a.period_id=p.period_id AND a.school_date=$5::date AND a.teacher_user_id=u.user_id AND a.adjustment_type<>'CANCEL')
       OR (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id
         AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $5::date)::int)
        AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id
         AND ta.period_id=p.period_id AND ta.teacher_user_id=u.user_id)
         OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id
          AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=u.user_id
          AND ts.status='ACTIVE' AND $5::date BETWEEN ts.start_date AND ts.end_date)))))
    AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN class_periods p
     ON p.school_id=c.school_id AND p.period_id=c.period_id
     WHERE c.school_id=u.school_id AND c.class_date=$5::date AND c.status='SUBSTITUTE_ASSIGNED'
      AND c.substitute_user_id=u.user_id AND p.start_time<$8::time AND p.end_time>$7::time)
   ORDER BY u.display_name,u.user_id LIMIT 150`,[schoolId,departmentId,staffUserId,reviewerId,classDate,periodId,startTime,endTime,excludeOfferId||null]);
  return candidates.rows;
 }
 async function affectedPendingPeriods(client,schoolId,requestId,departmentId,reviewerId){
   return client.query(`
    SELECT DISTINCT p.period_id AS "periodId",to_char(days.class_date,'YYYY-MM-DD') AS "classDate",
     p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
     to_char(p.start_time,'HH24:MI') AS "startTime",to_char(p.end_time,'HH24:MI') AS "endTime",
     ((days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()) AS "isUpcoming"
    FROM staff_official_business_requests ob
    JOIN LATERAL generate_series((ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
     (ob.ends_at AT TIME ZONE 'Asia/Manila')::date,interval '1 day') AS days(class_date) ON TRUE
    JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
     AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
     AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
    WHERE ob.school_id=$1 AND ob.request_id=$2 AND ob.department_id=$3 AND ob.staff_user_id<>$4
     AND ob.status IN ('PENDING_HEAD','PENDING_ADMIN')
     AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<ob.ends_at
     AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
     AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM days.class_date)::int)
       OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
        WHERE ce.school_id=p.school_id AND ce.calendar_date=days.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
     AND (EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE' AND a.teacher_user_id=ob.staff_user_id)
      OR (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id
        AND ta.teacher_user_id=ob.staff_user_id)
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
        AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE')))
     AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
      AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))
       OR (ex.exception_type='SHORTENED_DAY' AND ex.dismissal_time IS NOT NULL AND p.end_time>ex.dismissal_time)))
     AND (NOT EXISTS(SELECT 1 FROM school_operating_days op WHERE op.school_id=ob.school_id AND op.weekday=EXTRACT(DOW FROM days.class_date)::int AND op.is_operating_day=FALSE)
      OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=ob.school_id AND ce.calendar_date=days.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS','SHORTENED_DAY')))
     AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
    ORDER BY "classDate","startTime","periodId" LIMIT 301`,[schoolId,requestId,departmentId,reviewerId]);
 }
 // Provisional plans are retained in the immutable recommendation audit, not in the active timetable.
 function coveragePlanInput(value){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>300)throw Error('Invalid proposed coverage plan.');
  const seen=new Set();
  return value.map(v=>{
   const periodId=String(v?.periodId||''),classDate=String(v?.classDate||''),substituteUserId=String(v?.substituteUserId||'');
   if(!uuid.test(periodId)||!uuid.test(substituteUserId)||!/^\d{4}-\d{2}-\d{2}$/.test(classDate))throw Error('Invalid proposed class coverage entry.');
   const key=periodId+':'+classDate;if(seen.has(key))throw Error('Duplicate proposed class coverage entry.');seen.add(key);
   return {periodId,classDate,substituteUserId};
  });
 }
 async function validateProposedCoverage(client,req,staffUserId,plan){
  if(!plan.length)return [];
  const affected=await affectedPendingPeriods(client,req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId);
  if(affected.rows.length>300)throw Error('Too many affected classes.');
  const confirmed=[];
  for(const choice of plan){
   const period=affected.rows.find(p=>p.periodId===choice.periodId&&p.classDate===choice.classDate);
   if(!period)throw Error('The affected class schedule changed. Refresh the OB review.');
   if(period.isUpcoming===false)throw Error('This class period has already started and cannot receive a new substitute request.');
   const existingActive=await client.query(`SELECT 1 FROM class_coverage_offers q
    WHERE q.school_id=$1 AND q.period_id=$2 AND q.class_date=$3::date
     AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED')
     AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp() LIMIT 1`,
    [req.auth.schoolId,period.periodId,period.classDate]);
   if(existingActive.rowCount)throw Error('This class already has an active coverage request or provisional acceptance. Refresh coverage.');
   const candidates=await eligibleCoverageTeachers(client,{schoolId:req.auth.schoolId,departmentId:req.auth.departmentId,
    staffUserId,reviewerId:req.auth.userId,...period});
   const teacher=candidates.find(t=>t.userId===choice.substituteUserId);
   if(!teacher)throw Error('A selected substitute is no longer available. Refresh the coverage plan.');
   if(confirmed.some(p=>p.substituteUserId===choice.substituteUserId&&p.classDate===period.classDate&&
    p.startTime<period.endTime&&p.endTime>period.startTime))throw Error('A substitute cannot cover overlapping periods.');
   confirmed.push({...period,substituteUserId:choice.substituteUserId,substituteName:teacher.displayName});
  }
  return confirmed;
 }
 app.get('/api/staff-attendance/official-business/:id/coverage-preview',authenticateSchoolClient,
  requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!uuid.test(req.params.id)||!req.auth.departmentId)return res.status(400).json({error:'Valid OB request and department required.'});
  try{
   const request=await pool.query(`SELECT staff_user_id,department_id,status FROM staff_official_business_requests
    WHERE school_id=$1 AND request_id=$2 AND department_id=$3 AND staff_user_id<>$4
     AND status IN ('PENDING_HEAD','PENDING_ADMIN')`,[req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId]);
   if(!request.rowCount)return res.status(404).json({error:'Pending department request not found.'});
   const obRow=request.rows[0];
   const affected=await affectedPendingPeriods(pool,req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId);
   if(affected.rows.length>300)return res.status(409).json({error:'Too many affected periods to preview safely. Review this request with the schedule administrator.'});
   const offers=obRow.status==='PENDING_ADMIN'?await getOffers(pool,req.auth.schoolId,'OB',req.params.id):[];
   await flushExpiredIfNeeded(pool,req.auth.schoolId,offers);
   const coverage=[];
   for(const period of affected.rows){
    const offer=offers.find(o=>o.periodId===period.periodId&&o.classDate===period.classDate)||null;
    const item=classifyPendingCoverageItem(period,offer);
    const hasActiveOffer=['PENDING','PROVISIONAL_ACCEPTED','ACCEPTED'].includes(item.offerStatus);
    const canAssign=period.isUpcoming!==false&&!hasActiveOffer;
    const substitutes=canAssign?await eligibleCoverageTeachers(pool,{schoolId:req.auth.schoolId,departmentId:req.auth.departmentId,
     staffUserId:obRow.staff_user_id,reviewerId:req.auth.userId,...period}):[];
    coverage.push({...item,substitutes,canAssign,status:obRow.status==='PENDING_HEAD'?'PREVIEW':item.coverageCategory});
   }
   return res.json({coverage,preview:obRow.status==='PENDING_HEAD',requestStatus:obRow.status,summary:summarizeProvisionalCoverage(coverage)});
  }catch(e){return respondError(res,e);}
 });
 // Allow Department Head to assign or reassign substitutes while an OB is awaiting Principal approval
 // without restarting the OB approval process or modifying the official timetable.
 app.post('/api/staff-attendance/official-business/:id/provisional-coverage',authenticateSchoolClient,
  requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!uuid.test(req.params.id)||!req.auth.departmentId)return res.status(400).json({error:'Valid OB request and department required.'});
  const rawPlan=Array.isArray(req.body?.coveragePlan)
   ?req.body.coveragePlan
   :(req.body?.periodId?[{periodId:req.body.periodId,classDate:req.body.classDate,substituteUserId:req.body.substituteUserId}]:[]);
  let plan;
  try{plan=coveragePlanInput(rawPlan);}catch(e){return res.status(400).json({error:e.message});}
  if(!plan.length)return res.status(400).json({error:'Select at least one affected class and eligible substitute.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
   await closeStale(client,req.auth.schoolId);
   const found=await client.query(`SELECT request_id,staff_user_id,department_id,status FROM staff_official_business_requests
    WHERE school_id=$1 AND request_id=$2 AND department_id=$3 AND staff_user_id<>$4 AND status='PENDING_ADMIN' FOR UPDATE`,
    [req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Recommended OB request awaiting Principal authorization in your department is required.'});}
   let validated;
   try{validated=await validateProposedCoverage(client,req,found.rows[0].staff_user_id,plan);}
   catch(e){await client.query('ROLLBACK').catch(()=>{});return res.status(409).json({error:e.message});}
   let sent=0,unavailable=0;
   for(const choice of validated){
    const queued=await queueCoverageOffer(client,{
     schoolId:req.auth.schoolId,source:'OB',requestId:req.params.id,coverageId:null,
     periodId:choice.periodId,classDate:choice.classDate,startTime:choice.startTime,endTime:choice.endTime,
     originalId:found.rows[0].staff_user_id,substituteId:choice.substituteUserId,assignedBy:req.auth.userId,provisional:true
    });
    if(queued)sent++;else unavailable++;
   }
   if(!sent){await client.query('ROLLBACK');return res.status(409).json({error:'Coverage request could not be sent. Refresh class availability and try again.'});}
   await audit(client,req,'STAFF_OB_PROVISIONAL_COVERAGE_REQUESTED',req.params.id,{sent,unavailable,coveragePlan:validated});
   await client.query('COMMIT');
   return res.json({requestId:req.params.id,sent,unavailable,status:'AWAITING_ACKNOWLEDGMENT'});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.get('/api/staff-attendance/official-business/:id/coverage',authenticateSchoolClient,
  requireSchoolRoles(...rolesForOperation('officialBusiness.coverageRead')),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!uuid.test(req.params.id))return res.status(400).json({error:'Valid OB request required.'});
  if(req.auth.role==='DEPARTMENT_HEAD'&&!req.auth.departmentId)
   return res.status(403).json({error:'Department assignment required.'});
  try{
   const result=await pool.query(`
    SELECT c.coverage_id AS "coverageId",c.class_date AS "classDate",
     c.period_id AS "periodId",p.period_name AS "periodName",
     p.grade_level AS "gradeLevel",p.section,
     p.start_time AS "startTime",p.end_time AS "endTime",
     c.status,c.substitute_user_id AS "substituteUserId",
     su.display_name AS "substituteName",c.assigned_at AS "assignedAt",ca.coverage_ack_status AS "coverageAckStatus",
     c.documentation_note AS "documentationNote",c.documented_at AS "documentedAt",
     du.display_name AS "documentedByName",
     (((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')<=NOW()) AS "isElapsed",
     EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=c.school_id
      AND ae.period_id=c.period_id AND ae.school_date=c.class_date) AS "hasAttendance"
    FROM staff_ob_class_coverage c
    JOIN staff_official_business_requests o ON o.school_id=c.school_id
     AND o.request_id=c.request_id
    JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
    LEFT JOIN school_users su ON su.school_id=c.school_id AND su.user_id=c.substitute_user_id
    LEFT JOIN school_users du ON du.school_id=c.school_id AND du.user_id=c.documented_by_user_id
    LEFT JOIN schedule_day_adjustments ca ON ca.school_id=c.school_id AND ca.period_id=c.period_id AND ca.school_date=c.class_date AND ca.teacher_user_id=c.substitute_user_id
    WHERE c.school_id=$1 AND c.request_id=$2
      AND ($3='PRINCIPAL' OR ($3='DEPARTMENT_HEAD' AND o.department_id=$4)
        OR ($3='TEACHER' AND o.staff_user_id=$5))
    ORDER BY c.class_date,p.start_time LIMIT 300`,
    [req.auth.schoolId,req.params.id,req.auth.role,req.auth.departmentId||null,req.auth.userId]);
   if(!result.rows.length)return res.json({coverage:[]});
   const offers=await getOffers(pool,req.auth.schoolId,'OB',req.params.id);
   await flushExpiredIfNeeded(pool,req.auth.schoolId,offers);
   const coverage=result.rows.map(row=>{
    const dateIso=String(row.classDate instanceof Date?row.classDate.toISOString():row.classDate||'').slice(0,10);
    const offer=offers.find(o=>o.coverageId===row.coverageId||(o.periodId===row.periodId&&o.classDate===dateIso));
    let coverageCategory='UPCOMING_NEEDS_COVERAGE',coverageStatusLabel='Unassigned';
    if(row.status==='SUBSTITUTE_ASSIGNED'){
     if(row.coverageAckStatus==='PENDING'){coverageCategory='AWAITING_ACKNOWLEDGMENT';coverageStatusLabel='Awaiting teacher response';}
     else {
      const confirmed=(offer?.status==='ACCEPTED'&&offer.substituteUserId===row.substituteUserId)||row.coverageAckStatus==='ACCEPTED';
      coverageCategory=confirmed?'SUBSTITUTE_ASSIGNED':'LEGACY_ASSIGNED';
      coverageStatusLabel=confirmed?'Confirmed coverage':'Assigned · response not recorded';
     }
    }
    else if(row.status==='ELAPSED_DOCUMENTED'){coverageCategory='ELAPSED_DOCUMENTED';coverageStatusLabel='Elapsed · Documented';}
    else if(row.status==='NO_COVERAGE_REQUIRED'){coverageCategory='NO_COVERAGE_REQUIRED';coverageStatusLabel='No coverage needed';}
    else if(row.status==='RESCHEDULED'){coverageCategory='RESCHEDULED';coverageStatusLabel='Rescheduled';}
    else if(row.status==='CANCELLED'){coverageCategory='CANCELLED';coverageStatusLabel='Cancelled';}
    else if(row.isElapsed){coverageCategory='ELAPSED_REQUIRES_DOCUMENTATION';coverageStatusLabel='Expired';}
    else if(offer?.status==='PROVISIONAL_ACCEPTED'){coverageCategory='PROVISIONAL_ACCEPTED';coverageStatusLabel='Accepted — awaiting official approval';}
    else if(offer?.status==='PENDING'){coverageCategory='AWAITING_ACKNOWLEDGMENT';coverageStatusLabel='Awaiting teacher response';}
    else if(offer?.status==='DECLINED'){coverageCategory='DECLINED';coverageStatusLabel='Declined — replacement needed';}
    else if(offer?.status==='UNAVAILABLE'){coverageCategory='UNAVAILABLE';coverageStatusLabel='Unavailable — replacement needed';}
    else if(offer?.status==='EXPIRED'){coverageCategory='EXPIRED';coverageStatusLabel='Expired';}
    return {...row,coverageCategory,coverageStatusLabel,offerStatus:offer?.status||null,offeredSubstituteName:offer?.substituteName||null};
   });
   return res.json({coverage});
  }catch(e){return respondError(res,e);}
 });
 app.get('/api/staff-attendance/official-business/:id/coverage/:coverageId/substitutes',
  authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id)||!uuid.test(req.params.coverageId)||!req.auth.departmentId)
    return res.status(400).json({error:'Valid OB request, coverage, and department required.'});
   try{
    const result=await pool.query(`
      SELECT o.staff_user_id AS "staffUserId",o.department_id AS "departmentId",
       to_char(c.class_date,'YYYY-MM-DD') AS "classDate",p.period_id AS "periodId",
       to_char(p.start_time,'HH24:MI') AS "startTime",to_char(p.end_time,'HH24:MI') AS "endTime",
       (((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')<=NOW()) AS "isElapsed"
      FROM staff_ob_class_coverage c
      JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
      JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
      WHERE c.school_id=$1 AND c.request_id=$2 AND c.coverage_id=$3
       AND o.department_id=$4 AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'`,
      [req.auth.schoolId,req.params.id,req.params.coverageId,req.auth.departmentId]);
    if(!result.rowCount)return res.status(404).json({error:'Approved uncovered class not found.'});
    if(result.rows[0].isElapsed)return res.status(409).json({code:'COVERAGE_PERIOD_ELAPSED',error:'This class period has already elapsed. Document actual coverage instead of creating a retroactive substitute assignment.'});
    const substitutes=await eligibleCoverageTeachers(pool,{schoolId:req.auth.schoolId,reviewerId:req.auth.userId,...result.rows[0]});
    return res.json({substitutes});
   }catch(e){return respondError(res,e);}
  });
 async function assignApprovedCoverage(client,req,coverageId,target,substituteId,assignedBy,accepted=false,respondedAt=null){
  if(!accepted)return queueCoverageOffer(client,{schoolId:req.auth.schoolId,source:'OB',requestId:req.params.id,coverageId,periodId:target.period_id,classDate:target.class_date,startTime:target.start_time,endTime:target.end_time,originalId:target.staff_user_id,substituteId,assignedBy});
  // Never overwrite a previously established schedule adjustment or attendance.
  const adjustment=await client.query(`
   INSERT INTO schedule_day_adjustments
    (adjustment_id,school_id,period_id,school_date,adjustment_type,teacher_user_id,reason_type,notes,created_by_user_id,coverage_ack_status,coverage_responded_at)
   SELECT $1,$2,$3,$4::date,'SUBSTITUTE',$5,'OFFICIAL_BUSINESS',$6,$7,'ACCEPTED',COALESCE($8::timestamptz,NOW())
   WHERE NOT EXISTS(SELECT 1 FROM teacher_period_substitutions s WHERE s.school_id=$2 AND s.period_id=$3 AND s.status='ACTIVE' AND $4::date BETWEEN s.start_date AND s.end_date)
    AND NOT EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=$2 AND e.period_id=$3 AND e.school_date=$4::date)
    AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=$2 AND m.period_id=$3 AND m.school_date=$4::date)
    AND NOT EXISTS(SELECT 1 FROM class_qr_sessions q WHERE q.school_id=$2 AND q.period_id=$3 AND q.school_date=$4::date)
    AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=$2 AND f.period_id=$3 AND f.school_date=$4::date AND f.finalized=TRUE)
   ON CONFLICT (school_id,period_id,school_date) DO NOTHING
   RETURNING adjustment_id`,[randomUUID(),req.auth.schoolId,target.period_id,target.class_date,substituteId,
    'OB coverage '+req.params.id,assignedBy,respondedAt||null]);
  if(!adjustment.rowCount)return false;
  await client.query(`UPDATE staff_ob_class_coverage SET status='SUBSTITUTE_ASSIGNED',substitute_user_id=$4,
    assigned_by_user_id=$5,assigned_at=NOW()
    WHERE school_id=$1 AND request_id=$2 AND coverage_id=$3 AND status='NEEDS_COVERAGE'`,
   [req.auth.schoolId,req.params.id,coverageId,substituteId,assignedBy]);
  await audit(client,req,'STAFF_OB_SUBSTITUTE_ASSIGNED',req.params.id,{coverageId,substituteUserId:substituteId,
   periodId:target.period_id,classDate:target.class_date,assignedBy});
  return true;
 }

 const activateObCoverage=async(client,req,o)=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(o.school_id)+':OB_COVERAGE']);
  const r=await client.query(`SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
  to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,
  ob.staff_user_id,ob.department_id
  FROM staff_ob_class_coverage c JOIN staff_official_business_requests ob ON ob.school_id=c.school_id AND ob.request_id=c.request_id
  JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
  WHERE c.school_id=$1 AND ($2::uuid IS NULL OR c.coverage_id=$2::uuid) AND c.request_id=$3 AND c.status='NEEDS_COVERAGE'
  AND ob.status='APPROVED' AND ob.staff_user_id=$4 AND c.period_id=$5 AND c.class_date=$6::date
  AND p.active=TRUE AND (p.effective_from IS NULL OR p.effective_from<=c.class_date) AND (p.effective_to IS NULL OR p.effective_to>=c.class_date)
  AND (c.class_date+p.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
  AND (c.class_date+p.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(ob.ends_at,COALESCE(CASE WHEN ob.completion_status='VERIFIED' THEN ob.completion_at END,ob.ends_at))
  AND (c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
  AND (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM c.class_date)::int)
    OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
     WHERE ce.school_id=p.school_id AND ce.calendar_date=c.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
  AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions e WHERE e.school_id=p.school_id AND e.calendar_date=c.class_date
   AND (e.exception_type='CLOSED' OR (e.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(e.suspension_time,e.resumption_time,p.start_time,p.end_time))
   OR (e.exception_type='SHORTENED_DAY' AND e.dismissal_time IS NOT NULL AND p.end_time>e.dismissal_time)))
  AND (NOT EXISTS(SELECT 1 FROM school_operating_days d WHERE d.school_id=p.school_id AND d.weekday=EXTRACT(DOW FROM c.class_date)::int AND d.is_operating_day=FALSE)
    OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=c.class_date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS','SHORTENED_DAY')))
  AND (EXISTS(SELECT 1 FROM teacher_period_assignments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=ob.staff_user_id)
    OR EXISTS(SELECT 1 FROM teacher_period_substitutions s WHERE s.school_id=p.school_id AND s.period_id=p.period_id AND s.substitute_teacher_user_id=ob.staff_user_id AND s.status='ACTIVE' AND c.class_date BETWEEN s.start_date AND s.end_date))
  AND NOT EXISTS(SELECT 1 FROM teacher_period_substitutions s WHERE s.school_id=p.school_id AND s.period_id=p.period_id AND s.substitute_teacher_user_id<>ob.staff_user_id AND s.status='ACTIVE' AND c.class_date BETWEEN s.start_date AND s.end_date)
  FOR UPDATE OF c,ob`,[o.school_id,o.coverage_id||null,o.request_id,o.original_user_id,o.period_id,o.class_date]);
  const target=r.rows[0];if(!target||target.start_time!==o.start_time||target.end_time!==o.end_time)return false;
  if(!o.coverage_id){
   await client.query(`UPDATE class_coverage_offers SET coverage_id=$3 WHERE school_id=$1 AND offer_id=$2 AND coverage_id IS NULL`,[o.school_id,o.offer_id,target.coverage_id]);
   o.coverage_id=target.coverage_id;
  }
  const candidates=await eligibleCoverageTeachers(client,{schoolId:o.school_id,departmentId:target.department_id,staffUserId:o.original_user_id,
    reviewerId:o.assigned_by_user_id,classDate:o.class_date,periodId:o.period_id,startTime:o.start_time,endTime:o.end_time,excludeOfferId:o.offer_id});
  if(!candidates.some(t=>t.userId===o.substitute_user_id))return false;
  const available=await require('./teacher-availability').checkTeacherAvailability(client,o.school_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time);
  if(!available.available)return false;
  const conflict=await client.query(`SELECT 1 FROM class_periods p JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id
    WHERE p.school_id=$1 AND a.school_date=$3::date AND a.teacher_user_id=$2 AND a.adjustment_type<>'CANCEL'
    AND COALESCE(a.start_time,p.start_time)<$5::time AND COALESCE(a.end_time,p.end_time)>$4::time LIMIT 1`,
    [o.school_id,o.substitute_user_id,o.class_date,o.start_time,o.end_time]);
  if(conflict.rowCount)return false;
  return assignApprovedCoverage(client,{...req,params:{id:o.request_id}},target.coverage_id,target,o.substitute_user_id,o.assigned_by_user_id,true,o.responded_at||null);
 };
 registerCoverageResponses(app,pool,{authenticateSchoolClient,requireSchoolRoles},activateObCoverage);
 app.post('/api/staff-attendance/official-business/:id/coverage/:coverageId/substitute',
  authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const substituteId=String(req.body?.substituteUserId||'');
   if(!uuid.test(req.params.id)||!uuid.test(req.params.coverageId)||!uuid.test(substituteId)||
      !req.auth.departmentId)return res.status(400).json({error:'Valid OB, coverage, substitute and department required.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    // Serialize against both OB coverage and scheduling/substitution writers.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    const coverage=await client.query(`
      SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
       to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,
       o.staff_user_id,o.department_id,
       (((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')<=NOW()) AS is_elapsed,
       (((c.class_date+p.start_time) AT TIME ZONE 'Asia/Manila')<=clock_timestamp()) AS has_started
      FROM staff_ob_class_coverage c
      JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
      JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
      WHERE c.school_id=$1 AND c.request_id=$2 AND c.coverage_id=$3
       AND o.department_id=$4 AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'
      FOR UPDATE OF c`,[req.auth.schoolId,req.params.id,req.params.coverageId,req.auth.departmentId]);
    if(!coverage.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Approved, uncovered class in your department required.'});}
    const target=coverage.rows[0];
    if(target.is_elapsed===true){
     await client.query('ROLLBACK');
     return res.status(409).json({code:'COVERAGE_PERIOD_ELAPSED',error:'This class period has already elapsed. Document actual coverage instead of creating a misleading retroactive substitute assignment.'});
    }
    if(target.has_started===true){
     await client.query('ROLLBACK');
     return res.status(409).json({code:'COVERAGE_PERIOD_STARTED',error:'This class period has already started. Record the actual outcome instead of sending a new substitute request.'});
    }
    if(substituteId===target.staff_user_id||substituteId===req.auth.userId){
     await client.query('ROLLBACK');return res.status(409).json({error:'Choose another eligible teacher, not yourself or the absent teacher.'});
    }
    const eligible=await client.query(`SELECT user_id FROM school_users
      WHERE school_id=$1 AND user_id=$2 AND department_id=$3
       AND role='TEACHER' AND active=TRUE AND COALESCE(teacher_status,'ACTIVE')='ACTIVE'
       AND 'SUBJECT_TEACHER'=ANY(COALESCE(teacher_designations,ARRAY[]::text[]))`,
      [req.auth.schoolId,substituteId,req.auth.departmentId]);
    if(!eligible.rowCount){await client.query('ROLLBACK');return res.status(403).json({error:'Substitute must be an active subject teacher in your department.'});}
    const {checkTeacherAvailability}=require('./teacher-availability');
    const availability=await checkTeacherAvailability(client,req.auth.schoolId,substituteId,
      target.class_date,target.start_time,target.end_time);
    if(!availability.available){
      await client.query('ROLLBACK');
      return res.status(409).json({error:availability.message||'Selected substitute teacher is unavailable during this class period.'});
    }
    // Reject overlapping recurring teaching assignments, current substitutions,
    // date-specific teacher changes, pending coverage requests, and already allocated OB coverage.
    const conflict=await client.query(`
      SELECT 1 FROM class_periods p
      WHERE p.school_id=$1 AND p.period_id<>$4 AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=$3::date)
       AND (p.effective_to IS NULL OR p.effective_to>=$3::date)
       AND p.start_time<$6::time AND p.end_time>$5::time
       AND EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id
        AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $3::date)::int)
       AND (
        EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id
          AND ta.period_id=p.period_id AND ta.teacher_user_id=$2)
        OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id
          AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$2
          AND ts.status='ACTIVE' AND $3::date BETWEEN ts.start_date AND ts.end_date)
        OR EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id
          AND a.period_id=p.period_id AND a.school_date=$3::date
          AND a.teacher_user_id=$2 AND a.adjustment_type<>'CANCEL')
       )
      UNION ALL
      SELECT 1 FROM staff_ob_class_coverage c
      WHERE c.school_id=$1 AND c.class_date=$3::date AND c.period_id<>$4
       AND c.status='SUBSTITUTE_ASSIGNED' AND c.substitute_user_id=$2
       AND EXISTS(SELECT 1 FROM class_periods p WHERE p.school_id=c.school_id
        AND p.period_id=c.period_id AND p.start_time<$6::time AND p.end_time>$5::time)
      UNION ALL
      SELECT 1 FROM class_coverage_offers q
      WHERE q.school_id=$1 AND q.class_date=$3::date AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED')
       AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>clock_timestamp()
       AND (q.period_id=$4 OR (q.substitute_user_id=$2 AND q.start_time<$6::time AND q.end_time>$5::time))
      LIMIT 1`,
      [req.auth.schoolId,substituteId,target.class_date,target.period_id,
       target.start_time,target.end_time]);
    if(conflict.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Substitute has a conflicting class or pending coverage request, or this class already has an active request awaiting response.'});}
    if(!await assignApprovedCoverage(client,req,req.params.coverageId,target,substituteId,req.auth.userId)){
     await client.query('ROLLBACK');return res.status(409).json({error:'This class already has a pending request, schedule adjustment, or attendance record. Review it before assigning coverage.'});
    }
    await client.query('COMMIT');
    return res.json({coverageId:req.params.coverageId,status:'AWAITING_ACKNOWLEDGMENT'});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 // Document actual coverage for elapsed periods or mark classes that require no coverage,
 // without creating misleading retroactive timetable substitute assignments or touching attendance.
 app.post('/api/staff-attendance/official-business/:id/coverage/:coverageId/document',
  authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD','PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const outcome=String(req.body?.outcome||'').toUpperCase();
   const note=String(req.body?.note||'').trim();
   const actualSubstituteId=req.body?.actualSubstituteUserId?String(req.body.actualSubstituteUserId):null;
   if(!uuid.test(req.params.id)||!uuid.test(req.params.coverageId)||
      !['ELAPSED_DOCUMENTED','NO_COVERAGE_REQUIRED','RESCHEDULED'].includes(outcome)||
      note.length<3||note.length>500||(actualSubstituteId&&!uuid.test(actualSubstituteId)))
    return res.status(400).json({error:'Select a valid coverage outcome and provide documentation notes (3–500 characters).'});
   if(req.auth.role==='DEPARTMENT_HEAD'&&!req.auth.departmentId)
    return res.status(403).json({error:'Department assignment required.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    const found=await client.query(`
      SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
       to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,
       o.staff_user_id,o.department_id,
       (((c.class_date+p.end_time) AT TIME ZONE 'Asia/Manila')<=NOW()) AS is_elapsed,
       EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=c.school_id
        AND ae.period_id=c.period_id AND ae.school_date=c.class_date) AS has_attendance
      FROM staff_ob_class_coverage c
      JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
      JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
      WHERE c.school_id=$1 AND c.request_id=$2 AND c.coverage_id=$3
       AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE' AND o.staff_user_id<>$4
       AND ($5='PRINCIPAL' OR o.department_id=$6)
      FOR UPDATE OF c`,[req.auth.schoolId,req.params.id,req.params.coverageId,req.auth.userId,req.auth.role,req.auth.departmentId||null]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Approved uncovered class not found, already resolved, outside your scope, or self-documentation prohibited.'});}
    const target=found.rows[0];
    if(outcome==='ELAPSED_DOCUMENTED'&&target.is_elapsed===false&&target.has_attendance!==true){
     await client.query('ROLLBACK');
     return res.status(409).json({error:'This class period has not elapsed yet. Assign a substitute for upcoming classes or document why no coverage is required.'});
    }
    let validSubId=null;
    if(actualSubstituteId){
     const checkSub=await client.query('SELECT user_id FROM school_users WHERE school_id=$1 AND user_id=$2 AND user_id<>$3',
      [req.auth.schoolId,actualSubstituteId,target.staff_user_id]);
     if(!checkSub.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'Recorded covering teacher must belong to this school and differ from the absent teacher.'});}
     validSubId=actualSubstituteId;
    }
    const updated=await client.query(`UPDATE staff_ob_class_coverage
      SET status=$4,documentation_note=$5,documented_by_user_id=$6,documented_at=NOW(),
          substitute_user_id=COALESCE($7::uuid,substitute_user_id)
      WHERE school_id=$1 AND request_id=$2 AND coverage_id=$3 AND status='NEEDS_COVERAGE'
      RETURNING coverage_id AS "coverageId",status,documentation_note AS "documentationNote",documented_at AS "documentedAt"`,
      [req.auth.schoolId,req.params.id,req.params.coverageId,outcome,note,req.auth.userId,validSubId]);
    if(!updated.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Class coverage status changed before saving. Refresh and try again.'});}
    await cancelPendingOffers(client,req.auth.schoolId,{source:'OB',requestId:req.params.id,coverageId:req.params.coverageId,periodId:target.period_id,classDate:target.class_date});
    await audit(client,req,'STAFF_OB_COVERAGE_DOCUMENTED',req.params.id,{
     coverageId:req.params.coverageId,periodId:target.period_id,classDate:target.class_date,
     outcome,note,actualSubstituteUserId:validSubId,elapsed:Boolean(target.is_elapsed)
    });
    await client.query('COMMIT');
    return res.json(updated.rows[0]);
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 app.post('/api/staff-attendance/official-business',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const purpose=String(req.body?.purpose||'').trim(),destination=String(req.body?.destination||'').trim();
  const start=new Date(req.body?.startsAt),end=new Date(req.body?.endsAt);
  if(purpose.length<3||purpose.length>1000||destination.length<2||destination.length>300||
    !Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start||
    end.getTime()-start.getTime()>14*86400000||start.getTime()<Date.now()-86400000)
   return res.status(400).json({error:'Valid purpose, destination and OB start/end (up to 14 days) required.'});
  if(!req.auth.departmentId)return res.status(403).json({error:'A school department must be assigned before requesting OB.'});
  const id=randomUUID(),client=await pool.connect();
  try{
   await client.query('BEGIN');
   const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
   await lockStaffAuthorization(client,req.auth.schoolId,req.auth.userId);
   const dupOb=await client.query(`SELECT request_id AS "conflictId",purpose AS label,destination,starts_at AS "startsAt",
     (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END) AS "endsAt",
     EXTRACT(EPOCH FROM LEAST(CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END,$4::timestamptz)-GREATEST(starts_at,$3::timestamptz))/60 AS "overlapMinutes"
    FROM staff_official_business_requests
    WHERE school_id=$1 AND staff_user_id=$2
      AND status IN ('PENDING_HEAD','PENDING_ADMIN','APPROVED')
      AND starts_at < $4::timestamptz
      AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END) > $3::timestamptz
    LIMIT 5`,[req.auth.schoolId,req.auth.userId,start,end]);
   if(dupOb.rowCount){
    const conflicts=dupOb.rows.map(r=>buildConflictDetail({
     requestId:null,conflictMode:'AUTHORIZATION',kind:'OB',...r,
     affectedStartsAt:start.toISOString(),affectedEndsAt:end.toISOString(),authorizedEndsAt:end.toISOString(),
     overlapStartsAt:new Date(Math.max(Date.parse(r.startsAt),start.getTime())).toISOString(),
     overlapEndsAt:new Date(Math.min(Date.parse(r.endsAt),end.getTime())).toISOString()
    }));
    await client.query('ROLLBACK');
    return res.status(409).json({code:'OB_AUTHORIZATION_CONFLICT',conflicts,error:'An overlapping pending or approved Official Business request already exists for these dates/times.'});
   }
   const leaveOverlap=await client.query(`SELECT l.leave_id::text AS "conflictId",l.leave_type AS label,
     ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila') AS "startsAt",
     ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila') AS "endsAt"
    FROM staff_form48_approved_leaves l
    WHERE l.school_id=$1 AND l.staff_user_id=$2 AND l.revoked_at IS NULL
      AND $3::timestamptz < ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila')
      AND $4::timestamptz > ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila')
    UNION ALL
    SELECT NULL::text,'Recorded leave status',
     (u.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila'),
     ((u.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila')
    FROM school_users u
    WHERE u.school_id=$1 AND u.user_id=$2 AND u.teacher_status='ON_LEAVE'
      AND u.leave_start_date IS NOT NULL AND u.expected_return_date IS NOT NULL
      AND $3::timestamptz < ((u.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila')
      AND $4::timestamptz > (u.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila')
    LIMIT 5`,[req.auth.schoolId,req.auth.userId,start,end]);
   if(leaveOverlap.rowCount){
    const conflicts=leaveOverlap.rows.map(r=>{
     const ovStart=Math.max(Date.parse(r.startsAt),start.getTime());
     const ovEnd=Math.min(Date.parse(r.endsAt),end.getTime());
     return buildConflictDetail({
      requestId:null,conflictMode:'AUTHORIZATION',kind:'LEAVE',...r,
      affectedStartsAt:start.toISOString(),affectedEndsAt:end.toISOString(),authorizedEndsAt:end.toISOString(),
      overlapStartsAt:Number.isFinite(ovStart)?new Date(ovStart).toISOString():null,
      overlapEndsAt:Number.isFinite(ovEnd)?new Date(ovEnd).toISOString():null,
      overlapMinutes:Number.isFinite(ovStart)&&Number.isFinite(ovEnd)?Math.max(0,(ovEnd-ovStart)/60000):0
     });
    });
    await client.query('ROLLBACK');
    return res.status(409).json({code:'OB_AUTHORIZATION_CONFLICT',conflicts,error:'This Official Business request overlaps an approved leave. Reconcile or revise the leave first.'});
   }
   let status=req.auth.role==='DEPARTMENT_HEAD'?'PENDING_ADMIN':'PENDING_HEAD';
   if(status==='PENDING_HEAD'){
    const deptHead=await client.query(
      "SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND role='DEPARTMENT_HEAD' AND active=TRUE AND user_id<>$3 LIMIT 1",
      [req.auth.schoolId,req.auth.departmentId,req.auth.userId]);
    if(!deptHead.rowCount)status='PENDING_ADMIN';
   }
   await client.query(`INSERT INTO staff_official_business_requests
    (request_id,school_id,staff_user_id,department_id,purpose,destination,starts_at,ends_at,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id,req.auth.schoolId,req.auth.userId,req.auth.departmentId,purpose,destination,start,end,status]);
   await audit(client,req,'STAFF_OB_SUBMITTED',id,{departmentId:req.auth.departmentId,startsAt:start.toISOString(),endsAt:end.toISOString(),status});

   await client.query('COMMIT');
   return res.status(201).json({requestId:id,status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/cancel',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id))return res.status(400).json({error:'Valid Official Business request required.'});
   const reason=String(req.body?.reason||'').trim();
   const isPrincipal=req.auth.role==='PRINCIPAL';
   if(isPrincipal&&(reason.length<10||reason.length>1000||req.body?.confirmCancel!==true))
    return res.status(400).json({error:'Cancelling an approved Official Business requires confirmation and a reason (10–1000 characters).'});
   if(reason.length>1000)return res.status(400).json({error:'Reason must be 1000 characters or fewer.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const found=await client.query(`SELECT request_id,staff_user_id,status,starts_at,ends_at
     FROM staff_official_business_requests WHERE school_id=$1 AND request_id=$2 FOR UPDATE`,
     [req.auth.schoolId,req.params.id]);
    const row=found.rows[0];
    if(!row){await client.query('ROLLBACK');return res.status(404).json({error:'Official Business request not found.'});}
    const isOwner=String(row.staff_user_id)===String(req.auth.userId);
    const canWithdraw=isOwner&&['PENDING_HEAD','PENDING_ADMIN'].includes(row.status);
    const canPrincipalCancel=isPrincipal&&!isOwner&&['PENDING_HEAD','PENDING_ADMIN','APPROVED'].includes(row.status);
    if(!canWithdraw&&!canPrincipalCancel){
     await client.query('ROLLBACK');
     return res.status(409).json({error:'Only pending requests can be withdrawn by the applicant, and approved requests require Principal cancellation.'});
    }
    const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
    await lockStaffAuthorization(client,req.auth.schoolId,row.staff_user_id);
    await client.query(`UPDATE staff_official_business_requests
     SET status='CANCELLED',decision_note=COALESCE($3,decision_note),admin_decided_at=CASE WHEN $4 THEN NOW() ELSE admin_decided_at END
     WHERE school_id=$1 AND request_id=$2`,
     [req.auth.schoolId,row.request_id,reason||null,isPrincipal]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    let clearedCoverage=0;
    if(row.status==='APPROVED'){
     const cov=await client.query(`UPDATE staff_ob_class_coverage
      SET status='CANCELLED'
      WHERE school_id=$1 AND request_id=$2 AND class_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
        AND status IN ('NEEDS_COVERAGE','SUBSTITUTE_ASSIGNED')
      RETURNING period_id,class_date`,[req.auth.schoolId,row.request_id]);
     clearedCoverage=cov.rowCount;
     for(const item of cov.rows){
      await client.query(`DELETE FROM schedule_day_adjustments a
       WHERE a.school_id=$1 AND a.period_id=$2 AND a.school_date=$3::date
         AND a.adjustment_type='SUBSTITUTE' AND a.reason_type='OFFICIAL_BUSINESS'
         AND NOT EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=a.school_id AND ae.period_id=a.period_id AND ae.school_date=a.school_date)
         AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=a.school_id AND m.period_id=a.period_id AND m.school_date=a.school_date)
         AND NOT EXISTS(SELECT 1 FROM class_qr_sessions q WHERE q.school_id=a.school_id AND q.period_id=a.period_id AND q.school_date=a.school_date)
         AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=a.school_id AND f.period_id=a.period_id AND f.school_date=a.school_date AND f.finalized=TRUE)`,
       [req.auth.schoolId,item.period_id,item.class_date]);
     }
    }
    const cancelledOffers=await cancelPendingOffers(client,req.auth.schoolId,{source:'OB',requestId:row.request_id});
    await audit(client,req,'STAFF_OB_CANCELLED',row.request_id,{
     previousStatus:row.status,reason:reason||'Withdrawn by applicant',clearedCoverage,cancelledOffers
    });
    await client.query('COMMIT');
    return res.json({requestId:row.request_id,status:'CANCELLED',clearedCoverage});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 // Completion records actual duty end separately from the signed authorization.
 app.post('/api/staff-attendance/official-business/:id/complete',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const input=String(req.body?.completedAt||''),reason=String(req.body?.reason||'').trim(),reference=String(req.body?.reference||'').trim();
  const returnOptions={HOME:'Returned directly home',SCHOOL:'Returned to school',OTHER:'Other arrangement'};
  const evidenceOptions={AVAILABLE:'Physical document available for verification',SUBMITTED:'Already submitted to the office',PENDING:'To be submitted'};
  const returnDisposition=req.body?.returnDisposition,evidenceStatus=req.body?.evidenceStatus;
  const structured=returnDisposition!==undefined||evidenceStatus!==undefined;
  if(structured&&(!Object.hasOwn(returnOptions,returnDisposition)||!Object.hasOwn(evidenceOptions,evidenceStatus)||reference.length>200||reason.length>900))
   return res.status(400).json({error:'Choose a valid return arrangement and supporting document status.'});
  const recordedReason=structured?'After OB: '+returnOptions[returnDisposition]+(reason?' | '+reason:''):reason;
  const recordedReference=structured?'Evidence reported: '+evidenceOptions[evidenceStatus]+(reference?' | Document reference: '+reference:''):reference;
  const completedAt=new Date(input);
  const calendarDate=new Date(input.slice(0,10)+'T00:00:00Z');
  if(!uuid.test(req.params.id)||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+08:00)$/.test(input)||
    !Number.isFinite(calendarDate.getTime())||calendarDate.toISOString().slice(0,10)!==input.slice(0,10)||
    !Number.isFinite(completedAt.getTime())||completedAt.getTime()>Date.now()||
    !recordedReference||recordedReference.length>300||recordedReason.length>1000)
   return res.status(400).json({error:'Enter a valid actual completion date/time, evidence reference and reason when the approved time changed.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   let nextCompletionStatus=req.auth.role==='DEPARTMENT_HEAD'?'PENDING_PRINCIPAL':'PENDING_HEAD';
   if(nextCompletionStatus==='PENDING_HEAD'&&req.auth.departmentId){
    const deptHead=await client.query(
      "SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND role='DEPARTMENT_HEAD' AND active=TRUE AND user_id<>$3 LIMIT 1",
      [req.auth.schoolId,req.auth.departmentId,req.auth.userId]);
    if(!deptHead.rowCount)nextCompletionStatus='PENDING_PRINCIPAL';
   }
   const result=await client.query(`UPDATE staff_official_business_requests o SET
     completion_at=$4,completion_status=$5,completion_reason=$6,completion_reference=$7,
     completion_submitted_at=NOW(),completion_head_note=NULL,completion_head_decided_at=NULL,completion_decision_note=NULL,completion_decided_at=NULL
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.staff_user_id=$3 AND o.status='APPROVED'
       AND (o.completion_status IS NULL OR o.completion_status='REJECTED')
       AND $4::timestamptz>=o.starts_at AND $4::timestamptz<=o.starts_at+INTERVAL '14 days'
       AND $4::timestamptz<=NOW()
       AND (date_trunc('minute',$4::timestamptz)=date_trunc('minute',o.ends_at) OR $8::boolean)
     RETURNING request_id,completion_status`,[req.auth.schoolId,req.params.id,req.auth.userId,completedAt,
      nextCompletionStatus,recordedReason,recordedReference,Boolean(reason)]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'OB unavailable, already under review, or invalid actual completion. A changed end time requires a reason.'});}
   await audit(client,req,'STAFF_OB_COMPLETION_SUBMITTED',req.params.id,{completedAt:completedAt.toISOString(),reason,reference,...(structured?{returnDisposition,evidenceStatus}:{}),status:result.rows[0].completion_status});
   await client.query('COMMIT');return res.status(201).json({requestId:req.params.id,completionStatus:result.rows[0].completion_status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/completion-recommend',authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
  if(!uuid.test(req.params.id)||!req.auth.departmentId||!['RECOMMEND','REJECT'].includes(decision)||note.length>1000||(decision==='REJECT'&&!note))
   return res.status(400).json({error:'Valid recommendation and department required; rejection requires a reason.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const result=await client.query(`UPDATE staff_official_business_requests o
     SET completion_status=$5,completion_head_note=$6,completion_head_decided_at=NOW(),completion_decided_at=CASE WHEN $5='REJECTED' THEN NOW() ELSE NULL END
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.department_id=$3 AND o.staff_user_id<>$4
      AND o.status='APPROVED' AND o.completion_status='PENDING_HEAD'
      AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','SCHOOL_ADMIN'))
     RETURNING completion_status,completion_head_decided_at`,[req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId,
      decision==='RECOMMEND'?'PENDING_PRINCIPAL':'REJECTED',note||null]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Completion unavailable, outside department, already reviewed, or self-review prohibited.'});}
   await audit(client,req,'STAFF_OB_COMPLETION_'+(decision==='RECOMMEND'?'RECOMMENDED':'HEAD_REJECTED'),req.params.id,{note});
   await client.query('COMMIT');return res.json({requestId:req.params.id,completionStatus:result.rows[0].completion_status,completionHeadDecidedAt:result.rows[0].completion_head_decided_at});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/completion-decide',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
  if(!uuid.test(req.params.id)||!['APPROVE','REJECT'].includes(decision)||note.length>1000||
     (decision==='APPROVE'&&req.body?.evidenceVerified!==true)||(decision==='REJECT'&&!note))
   return res.status(400).json({error:'Verify supporting evidence before approval or provide a reason for rejection.'});
  const wantsCorrection=req.body?.correctedCompletedAt!==undefined;
  const correctionReason=String(req.body?.correctionReason||'').trim();
  let correctedAt=null,expectedAt=null;
  if(wantsCorrection){
   const input=String(req.body.correctedCompletedAt||''),expected=String(req.body.expectedCompletionAt||'');
   if(decision!=='APPROVE'||!correctionReason||correctionReason.length>1000||!validIsoStamp(input)||!validIsoStamp(expected)||
    Date.parse(input)>Date.now()||Date.parse(input)===Date.parse(expected))
    return res.status(400).json({error:'Enter a different, valid actual completion time and a reason supported by verified evidence.'});
   correctedAt=new Date(input);expectedAt=new Date(expected);
  }
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const result=await client.query(`UPDATE staff_official_business_requests o
     SET completion_status=$4,completion_decision_note=$5,completion_decided_at=NOW(),
     completion_at=COALESCE($6::timestamptz,o.completion_at)
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.staff_user_id<>$3
      AND o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL'
      AND ($6::timestamptz IS NULL OR (o.completion_at=$7::timestamptz AND $6::timestamptz>=o.starts_at
       AND $6::timestamptz<=o.starts_at+INTERVAL '14 days' AND $6::timestamptz<=NOW()))
      AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'))
     RETURNING completion_status,completion_at,completion_decided_at,staff_user_id,starts_at,ends_at`,[req.auth.schoolId,req.params.id,req.auth.userId,
      decision==='APPROVE'?'VERIFIED':'REJECTED',wantsCorrection?('Evidence-based correction: '+correctionReason).slice(0,1000):note||null,correctedAt,expectedAt]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:wantsCorrection?'Completion changed, is outside the valid interval, or is no longer awaiting review. Refresh before correcting.':'Completion not awaiting Principal verification, already decided, or self-approval prohibited.'});}
   if(decision==='APPROVE'){
    if(await approvedObConflicts(client,req.auth.schoolId,result.rows[0].staff_user_id,req.params.id)){
     const conflicts=await completionConflictDetails(client,req.auth.schoolId,[req.params.id],req.auth.userId);
     await client.query('ROLLBACK');return res.status(409).json({code:'OB_COMPLETION_CONFLICT',conflicts,error:'Verified completion would overlap approved leave or another OB. Review the conflicting authorization, correct the completion using evidence, or return it for correction.'});}
    // If verified OB completion extended past original ends_at, flag any newly overlapped classes.
    const row=result.rows[0];
    if(row.completion_at&&new Date(row.completion_at)>new Date(row.ends_at)){
     const extra=await client.query(`
      INSERT INTO staff_ob_class_coverage
       (school_id,request_id,period_id,class_date,status)
      SELECT $1,$2,p.period_id,days.class_date,'NEEDS_COVERAGE'
      FROM staff_official_business_requests ob
      JOIN LATERAL generate_series(
       (ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
       (GREATEST(ob.ends_at,ob.completion_at) AT TIME ZONE 'Asia/Manila')::date,
       interval '1 day') AS days(class_date) ON TRUE
      JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
       AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
      JOIN teacher_period_assignments ta ON ta.school_id=p.school_id
       AND ta.period_id=p.period_id AND ta.teacher_user_id=ob.staff_user_id
      JOIN class_period_days w ON w.school_id=p.school_id
       AND w.period_id=p.period_id
       AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
      WHERE ob.school_id=$1 AND ob.request_id=$2
       AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(ob.ends_at,ob.completion_at)
       AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
       AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
         AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))))
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=ob.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
      ON CONFLICT(school_id,request_id,period_id,class_date) DO NOTHING
      RETURNING coverage_id`,[req.auth.schoolId,req.params.id]);
     if(extra.rowCount){
      await audit(client,req,'STAFF_OB_AFFECTED_CLASSES_FLAGGED',req.params.id,{affectedClasses:extra.rowCount,source:'OB_EXTENSION'});
     }
     const startDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(row.starts_at));
     const endDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(row.completion_at));
     await require('./teacher-availability').reopenAffectedSubstituteCoverages(client,{
      schoolId:req.auth.schoolId,teacherUserId:row.staff_user_id,fromDate:startDate,toDate:endDate,
      obStartsAt:row.starts_at,obEndsAt:row.completion_at,causeLabel:'Verified Official Business extension'
     });
     await closeStale(client,req.auth.schoolId);
    }
   }
   await audit(client,req,decision==='APPROVE'?'STAFF_OB_COMPLETION_VERIFIED':'STAFF_OB_COMPLETION_PRINCIPAL_REJECTED',req.params.id,
    {note,evidenceVerified:decision==='APPROVE',completedAt:result.rows[0].completion_at,...(wantsCorrection?{previousCompletedAt:expectedAt.toISOString(),correctionReason}:{} )});
   await client.query('COMMIT');
   return res.json({requestId:req.params.id,completionStatus:result.rows[0].completion_status,completionAt:result.rows[0].completion_at,completionDecidedAt:result.rows[0].completion_decided_at});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/recommend',authenticateSchoolClient,
  requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id)||!req.auth.departmentId)return res.status(400).json({error:'Valid request and department required.'});
   const recommendation=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
   if(!['RECOMMEND','REJECT'].includes(recommendation)||note.length>1000||(recommendation==='REJECT'&&!note))
    return res.status(400).json({error:'Choose RECOMMEND or REJECT with a note up to 1000 characters; rejection requires a reason.'});
   let plan;try{plan=coveragePlanInput(req.body?.coveragePlan);}catch(e){return res.status(400).json({error:e.message});}
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    const result=await client.query(`UPDATE staff_official_business_requests o
      SET status=$5,head_user_id=$4,head_decided_at=NOW(),decision_note=$6
      WHERE o.school_id=$1 AND o.request_id=$2 AND o.department_id=$3
       AND o.status='PENDING_HEAD' AND o.staff_user_id<>$4
       AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','SCHOOL_ADMIN'))
      RETURNING request_id,status,staff_user_id`,
      [req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId,
       recommendation==='RECOMMEND'?'PENDING_ADMIN':'REJECTED',note||null]);
    if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Request unavailable, already reviewed, outside your department, or self-review prohibited.'});}
    let coveragePlan=[],coverageRequestsSent=0,coverageUnavailable=0;
    if(recommendation==='RECOMMEND'&&plan.length){
     await closeStale(client,req.auth.schoolId);
     try{coveragePlan=await validateProposedCoverage(client,req,result.rows[0].staff_user_id,plan);}
     catch(e){await client.query('ROLLBACK').catch(()=>{});return res.status(409).json({error:e.message});}
     for(const choice of coveragePlan){
      const queued=await queueCoverageOffer(client,{
       schoolId:req.auth.schoolId,source:'OB',requestId:req.params.id,coverageId:null,
       periodId:choice.periodId,classDate:choice.classDate,startTime:choice.startTime,endTime:choice.endTime,
       originalId:result.rows[0].staff_user_id,substituteId:choice.substituteUserId,assignedBy:req.auth.userId,provisional:true
      });
      if(queued)coverageRequestsSent++;else coverageUnavailable++;
     }
    }else if(recommendation==='REJECT'){
     await cancelPendingOffers(client,req.auth.schoolId,{source:'OB',requestId:req.params.id});
    }
    await audit(client,req,recommendation==='RECOMMEND'?'STAFF_OB_RECOMMENDED':'STAFF_OB_HEAD_REJECTED',req.params.id,{note,coveragePlan,coverageRequestsSent,coverageUnavailable});

    await client.query('COMMIT');
    return res.json({requestId:req.params.id,status:result.rows[0].status,coverageRequestsSent,coverageUnavailable});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 app.post('/api/staff-attendance/official-business/:id/decide',authenticateSchoolClient,
  requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
   if(!uuid.test(req.params.id)||!['APPROVE','REJECT'].includes(decision)||note.length>1000||(decision==='REJECT'&&!note))
    return res.status(400).json({error:'Valid request, APPROVE/REJECT decision and note required; disapproval requires a reason.'});
   if(decision==='APPROVE'&&req.body?.signedAuthorization!==true)
    return res.status(400).json({error:'Confirm that you have physically signed the required travel document before authorizing.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    let confirmedCoverage=0,pendingCoverage=0,unavailableCoverage=0,cancelledOffers=0;
    const result=await client.query(`UPDATE staff_official_business_requests
      SET status=$4,admin_user_id=$3,admin_decided_at=NOW(),decision_note=$5
      WHERE school_id=$1 AND request_id=$2 AND staff_user_id<>$3
       AND EXISTS (SELECT 1 FROM school_users u WHERE u.school_id=$1 AND u.user_id=staff_official_business_requests.staff_user_id
        AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
        AND (staff_official_business_requests.status='PENDING_ADMIN'
         OR (staff_official_business_requests.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD')))
       RETURNING request_id,status,staff_user_id,department_id,head_user_id,starts_at,ends_at,
        (SELECT document_branding FROM schools WHERE school_id=$1) AS "documentBranding",
        (SELECT approved_by_name FROM staff_form48_school_defaults WHERE school_id=$1) AS "approvedBy",
        (SELECT approved_by_position FROM staff_form48_school_defaults WHERE school_id=$1) AS "approvedPosition"`,
      [req.auth.schoolId,req.params.id,req.auth.userId,
       decision==='APPROVE'?'APPROVED':'REJECTED',note||null]);
    if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Request not awaiting Principal authorization, already decided, or self-approval prohibited.'});}
    // Flag each affected class date without modifying the recurring timetable.
    // Exclude closed/suspended/cancelled classes; check lesson-time overlap in Asia/Manila.
    if(decision==='APPROVE'){
      if(await approvedObConflicts(client,req.auth.schoolId,result.rows[0].staff_user_id,req.params.id)){
       const conflicts=await authorizationConflictDetails(client,req.auth.schoolId,[req.params.id],{excludeStaffUserId:req.auth.userId,overrideRange:{startsAt:result.rows[0].starts_at,endsAt:result.rows[0].ends_at}});
       await client.query('ROLLBACK');return res.status(409).json({code:'OB_AUTHORIZATION_CONFLICT',conflicts,error:'OB overlaps approved leave or another approved OB. Review the conflicting authorization and reconcile it first.'});}
      const affected=await client.query(`
       INSERT INTO staff_ob_class_coverage
        (school_id,request_id,period_id,class_date,status)
       SELECT $1,$2,p.period_id,days.class_date,'NEEDS_COVERAGE'
       FROM staff_official_business_requests ob
       JOIN LATERAL generate_series(
        (ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
        (ob.ends_at AT TIME ZONE 'Asia/Manila')::date,
        interval '1 day') AS days(class_date) ON TRUE
       JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
        AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
        AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
       JOIN teacher_period_assignments ta ON ta.school_id=p.school_id
        AND ta.period_id=p.period_id AND ta.teacher_user_id=ob.staff_user_id
       JOIN class_period_days w ON w.school_id=p.school_id
        AND w.period_id=p.period_id
        AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
       WHERE ob.school_id=$1 AND ob.request_id=$2
        AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<ob.ends_at
        AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
        AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
          AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))))
        AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=ob.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
       ON CONFLICT(school_id,request_id,period_id,class_date) DO NOTHING
       RETURNING coverage_id`,[req.auth.schoolId,req.params.id]);
      const approved=result.rows[0];
      // Link active provisional offers created before approval to their newly generated coverage rows.
      await client.query(`UPDATE class_coverage_offers q SET coverage_id=c.coverage_id
       FROM staff_ob_class_coverage c
       WHERE q.school_id=$1 AND q.source='OB' AND q.request_id=$2
        AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND q.coverage_id IS NULL
        AND c.school_id=q.school_id AND c.request_id=q.request_id
        AND c.period_id=q.period_id AND c.class_date=q.class_date AND c.status='NEEDS_COVERAGE'`,
       [req.auth.schoolId,req.params.id]);
      if(approved.starts_at&&approved.ends_at){
       const startDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(approved.starts_at));
       const endDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(approved.ends_at));
       await require('./teacher-availability').reopenAffectedSubstituteCoverages(client,{
        schoolId:req.auth.schoolId,teacherUserId:approved.staff_user_id,
        fromDate:startDate,toDate:endDate,obStartsAt:approved.starts_at,
        obEndsAt:approved.ends_at,causeLabel:'Approved Official Business'
       });
      }
      await closeStale(client,req.auth.schoolId);
      // Automatically validate and activate provisionally accepted offers; preserve pending offers.
      const activeOffers=await client.query(`SELECT q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date,
       to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time
       FROM class_coverage_offers q
       WHERE q.school_id=$1 AND q.source='OB' AND q.request_id=$2 AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED')
       ORDER BY q.class_date,q.start_time,q.offer_id FOR UPDATE`,[req.auth.schoolId,req.params.id]);
      for(const offer of activeOffers.rows){
       if(!offer?.offer_id)continue;
       if(offer.status==='PROVISIONAL_ACCEPTED'){
        const outcome=await activateOffer(client,req,offer,activateObCoverage);
        if(outcome.activated)confirmedCoverage++;else unavailableCoverage++;
       }else if(offer.status==='PENDING'){
        pendingCoverage++;
       }
      }
      // Backward compatibility for legacy pending OBs whose coveragePlan never generated offers.
      const existingKeysRes=await client.query(`SELECT DISTINCT period_id::text||':'||to_char(class_date,'YYYY-MM-DD') AS key
       FROM class_coverage_offers WHERE school_id=$1 AND source='OB' AND request_id=$2`,[req.auth.schoolId,req.params.id]);
      const seenKeys=new Set(existingKeysRes.rows.map(r=>r.key).filter(Boolean));
      const planRecord=await client.query(`SELECT details->'coveragePlan' AS plan FROM staff_attendance_audit
       WHERE school_id=$1 AND target_id=$2 AND target_type='STAFF_OFFICIAL_BUSINESS'
        AND action='STAFF_OB_RECOMMENDED' AND actor_user_id=$3
       ORDER BY created_at DESC,audit_id DESC LIMIT 1`,[req.auth.schoolId,req.params.id,approved.head_user_id||null]);
      const plan=Array.isArray(planRecord.rows[0]?.plan)?planRecord.rows[0].plan:[];
      for(const choice of plan){
       if(seenKeys.has(choice.periodId+':'+choice.classDate))continue;
       const found=await client.query(`SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
        to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,o.staff_user_id
        FROM staff_ob_class_coverage c JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
        JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
        WHERE c.school_id=$1 AND c.request_id=$2 AND c.period_id=$3 AND c.class_date=$4::date
         AND c.status='NEEDS_COVERAGE' AND o.status='APPROVED' FOR UPDATE OF c`,
        [req.auth.schoolId,req.params.id,choice.periodId,choice.classDate]);
       if(!found.rowCount){unavailableCoverage++;continue;}
       const target=found.rows[0];
       if(target.start_time!==choice.startTime||target.end_time!==choice.endTime){unavailableCoverage++;continue;}
       const candidates=await eligibleCoverageTeachers(client,{schoolId:req.auth.schoolId,departmentId:approved.department_id,
        staffUserId:approved.staff_user_id,reviewerId:approved.head_user_id,classDate:target.class_date,periodId:target.period_id,
        startTime:target.start_time,endTime:target.end_time});
       if(!candidates.some(t=>t.userId===choice.substituteUserId)){unavailableCoverage++;continue;}
       if(await assignApprovedCoverage(client,req,target.coverage_id,target,choice.substituteUserId,approved.head_user_id))pendingCoverage++;
       else unavailableCoverage++;
      }
      if(unavailableCoverage&&approved.head_user_id){
       await client.query(`SELECT attendigo_notify($1,'SCHOOL_USER',$2,'ob-coverage-review:'||$3::text,'APPROVAL',
        'OB coverage requires review',$4,'OFFICIAL_BUSINESS',$3,'NEEDS_COVERAGE','/portal.html?view=officialBusiness')`,
        [req.auth.schoolId,approved.head_user_id,req.params.id,unavailableCoverage+' proposed coverage assignment(s) could not be activated or sent. Review the affected classes.']);
      }
      await audit(client,req,'STAFF_OB_AFFECTED_CLASSES_FLAGGED',req.params.id,
        {affectedClasses:affected.rowCount,confirmedCoverage,pendingCoverage,unavailableCoverage});
    }else{
      cancelledOffers=await cancelPendingOffers(client,req.auth.schoolId,{source:'OB',requestId:req.params.id});
    }
    await audit(client,req,decision==='APPROVE'?'STAFF_OB_APPROVED':'STAFF_OB_PRINCIPAL_REJECTED',req.params.id,{note,authority:'PRINCIPAL',signedAuthorization:decision==='APPROVE',...(decision==='REJECT'?{cancelledOffers}:{}),...(decision==='APPROVE'?{locatorIdentity:require('./mati-locator-slip').documentIdentity(result.rows[0].documentBranding,result.rows[0])}:{})});

    await client.query('COMMIT');
    return res.json({requestId:req.params.id,status:result.rows[0].status,confirmedCoverage,pendingCoverage,unavailableCoverage});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 // Audited Principal authorization schedule amendment for reconciling documented interval inaccuracies.
 // Preserves original timestamps in immutable audit history, enforces overlap guards, and never alters gate/DTR punches.
 app.post('/api/staff-attendance/official-business/:id/amend',authenticateSchoolClient,
  requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const startsInput=String(req.body?.startsAt||''),endsInput=String(req.body?.endsAt||'');
   const expectedStarts=String(req.body?.expectedStartsAt||''),expectedEnds=String(req.body?.expectedEndsAt||'');
   const amendmentReason=String(req.body?.amendmentReason||'').trim();
   if(!uuid.test(req.params.id)||req.body?.confirmAmendment!==true||
      amendmentReason.length<10||amendmentReason.length>1000||
      !validIsoStamp(startsInput)||!validIsoStamp(endsInput)||
      !validIsoStamp(expectedStarts)||!validIsoStamp(expectedEnds))
    return res.status(400).json({error:'Enter valid amended OB start/end times, confirm the amendment, and provide a reason (10–1000 characters).'});
   const newStart=new Date(startsInput),newEnd=new Date(endsInput);
   const prevStart=new Date(expectedStarts),prevEnd=new Date(expectedEnds);
   if(newEnd<=newStart||newEnd.getTime()-newStart.getTime()>14*86400000||
      (newStart.getTime()===prevStart.getTime()&&newEnd.getTime()===prevEnd.getTime()))
    return res.status(400).json({error:'Amended end time must be after start time (within 14 days) and differ from the existing schedule.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    const existing=await client.query(`SELECT o.request_id,o.staff_user_id,o.status,o.starts_at,o.ends_at,o.completion_status,o.completion_at
      FROM staff_official_business_requests o
      JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
      WHERE o.school_id=$1 AND o.request_id=$2 AND o.staff_user_id<>$3
       AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
       AND o.status IN ('PENDING_HEAD','PENDING_ADMIN','APPROVED')
      FOR UPDATE OF o`,[req.auth.schoolId,req.params.id,req.auth.userId]);
    if(!existing.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Official Business request unavailable for amendment or self-amendment prohibited.'});}
    const row=existing.rows[0];
    if(new Date(row.starts_at).getTime()!==prevStart.getTime()||new Date(row.ends_at).getTime()!==prevEnd.getTime()){
     await client.query('ROLLBACK');return res.status(409).json({error:'The OB schedule changed while you were reviewing it. Refresh before amending.'});
    }
    if(row.completion_at&&(new Date(row.completion_at)<newStart||new Date(row.completion_at)>new Date(newStart.getTime()+14*86400000))){
     await client.query('ROLLBACK');return res.status(409).json({error:'Existing completion timestamp falls outside the amended OB start window. Return or correct the completion first.'});
    }
    const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
    await lockStaffAuthorization(client,req.auth.schoolId,row.staff_user_id);
    const updated=await client.query(`UPDATE staff_official_business_requests
      SET starts_at=$3,ends_at=$4,decision_note=$5
      WHERE school_id=$1 AND request_id=$2
      RETURNING request_id,status,starts_at,ends_at`,
      [req.auth.schoolId,req.params.id,newStart,newEnd,('Authorized amendment: '+amendmentReason).slice(0,1000)]);
    if(row.status==='APPROVED'){
     if(await approvedObConflicts(client,req.auth.schoolId,row.staff_user_id,req.params.id)){
      const conflicts=await authorizationConflictDetails(client,req.auth.schoolId,[req.params.id],{excludeStaffUserId:req.auth.userId,overrideRange:{startsAt:newStart.toISOString(),endsAt:newEnd.toISOString()}});
      await client.query('ROLLBACK');return res.status(409).json({code:'OB_AUTHORIZATION_CONFLICT',conflicts,error:'Amended schedule still overlaps an approved leave or another OB. Review the conflicting interval first.'});
     }
     await client.query(`
      INSERT INTO staff_ob_class_coverage (school_id,request_id,period_id,class_date,status)
      SELECT $1,$2,p.period_id,days.class_date,'NEEDS_COVERAGE'
      FROM staff_official_business_requests ob
      JOIN LATERAL generate_series(
       (ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
       (GREATEST(ob.ends_at,COALESCE(CASE WHEN ob.completion_status='VERIFIED' THEN ob.completion_at END,ob.ends_at)) AT TIME ZONE 'Asia/Manila')::date,
       interval '1 day') AS days(class_date) ON TRUE
      JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
       AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
      JOIN teacher_period_assignments ta ON ta.school_id=p.school_id
       AND ta.period_id=p.period_id AND ta.teacher_user_id=ob.staff_user_id
      JOIN class_period_days w ON w.school_id=p.school_id AND w.period_id=p.period_id
       AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
      WHERE ob.school_id=$1 AND ob.request_id=$2
       AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(ob.ends_at,COALESCE(CASE WHEN ob.completion_status='VERIFIED' THEN ob.completion_at END,ob.ends_at))
       AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
       AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
         AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ex.suspension_time,ex.resumption_time,p.start_time,p.end_time))))
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=ob.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
      ON CONFLICT(school_id,request_id,period_id,class_date) DO NOTHING`,[req.auth.schoolId,req.params.id]);
    }
    await closeStale(client,req.auth.schoolId);
    await audit(client,req,'STAFF_OB_AUTHORIZATION_AMENDED',req.params.id,{
     previousStartsAt:prevStart.toISOString(),previousEndsAt:prevEnd.toISOString(),
     startsAt:newStart.toISOString(),endsAt:newEnd.toISOString(),amendmentReason
    });
    await client.query('COMMIT');
    return res.json({requestId:req.params.id,status:updated.rows[0].status,startsAt:updated.rows[0].starts_at,endsAt:updated.rows[0].ends_at});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
}
module.exports={registerStaffObRoutes,classifyObWorkflow,buildConflictDetail,summarizeObRequests};
