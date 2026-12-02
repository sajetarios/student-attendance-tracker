'use strict';
// Conservative automatic Form 48 slot capture from an actual, photo-verified
// SERVER-timestamped gate movement. Never infer a missing lunch scan or OB.
const {randomUUID}=require('node:crypto');
const {effectiveStaffSchedule,isConfiguredSchedule}=require('./staff-attendance-schedule');
const {getEmployeeForm48Schedule}=require('./form48-employee-schedules');
const {getSchoolForm48Defaults}=require('./form48-bulk-routes');
const {reconcileGateVerification,APPROVED_OB_DTR_INTERVALS_SQL}=require('./gate-dtr-reconciliation');
const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
const {partialDutySlotAllowed}=require('./staff-leave-sessions');
const {validHours}=require('./form48-calculations');
const SLOT_KIND={AM_IN:'TIME_IN',AM_OUT:'TIME_OUT',PM_IN:'TIME_IN',PM_OUT:'TIME_OUT'};

function chooseSafeAutoSlot({movements=[],existingSlots={},hours={},gateEventId,halfDayLeaveSession=null,approvedOb=[]}={}){
  if(!movements.length||movements.length>4||movements[0].eventType!=='TIME_IN')
    return {status:'REVIEW_REQUIRED',reason:'UNUSUAL_GATE_SEQUENCE'};
  const latest=movements[movements.length-1];
  if(String(latest.eventId)!==String(gateEventId))
    return {status:'REVIEW_REQUIRED',reason:'GATE_EVENT_NOT_LATEST'};
  const result=reconcileGateVerification({movements,existingSlots,hours,approvedOb});
  const blockers=(result.review||[]).filter(reason=>reason!=='SLOT_ALREADY_VERIFIED');
  if(blockers.length)return {status:'REVIEW_REQUIRED',reason:blockers[0]};
  const choices=Object.entries(result.suggestions||{}).filter(([slot,proposal])=>
    SLOT_KIND[slot]===latest.eventType&&proposal.time===latest.time);
  if(choices.length!==1)return {status:'REVIEW_REQUIRED',reason:'UNMATCHED_DTR_SLOT'};
  const [slot]=choices[0];
  if(halfDayLeaveSession==='AM'&&slot.startsWith('AM_'))
    return {status:'REVIEW_REQUIRED',reason:'LEAVE_REQUIRES_REVIEW'};
  if(halfDayLeaveSession==='PM'&&slot.startsWith('PM_'))
    return {status:'REVIEW_REQUIRED',reason:'LEAVE_REQUIRES_REVIEW'};
  // The first entry must be a morning arrival, unless the employee has a
  // certified AM half-day leave and is arriving for afternoon duty.
  if(movements.length===1&&slot!=='AM_IN'&&!(halfDayLeaveSession==='AM'&&slot==='PM_IN'))
    return {status:'REVIEW_REQUIRED',reason:'MORNING_ARRIVAL_UNCONFIRMED'};
  if(existingSlots[slot])return {status:'REVIEW_REQUIRED',reason:'SLOT_ALREADY_VERIFIED'};
  return {status:'MATCHED',slot};
}

async function autoRecordVerifiedGateDtr(client,{schoolId,staffUserId,gateEventId,occurredAt,schoolDate,actorUserId},previewMovement=null){
  const date=new Date(schoolDate+'T12:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==schoolDate)
    return {status:'REVIEW_REQUIRED',reason:'INVALID_DATE'};
  // Defense in depth: a source timestamp must belong to this Manila school
  // date. A next-day arrival can never fill an earlier day's PM_OUT.
  const instant=new Date(occurredAt);
  const parts=Number.isFinite(instant.getTime())?Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'
  }).formatToParts(instant).map(p=>[p.type,p.value])):null;
  if(!parts||`${parts.year}-${parts.month}-${parts.day}`!==schoolDate)
    return {status:'REVIEW_REQUIRED',reason:'GATE_DATE_MISMATCH'};
  const weekday=date.getUTCDay();

  // Serialize automatic DTR capture against concurrent leave/OB approvals.
  if(!previewMovement)await lockStaffAuthorization(client,schoolId,staffUserId);

  // Never silently reinterpret an already reviewed absence/excusal.
  const month=await client.query(
    'SELECT workdays,regular_hours AS "regularHours",saturday_hours AS "saturdayHours",'+
    ' day_reviews AS "dayReviews" FROM staff_form48_monthly_reviews '+
    'WHERE school_id=$1 AND staff_user_id=$2 AND report_month=date_trunc(\'month\',$3::date)::date',
    [schoolId,staffUserId,schoolDate]);
  const monthly=month.rows[0]||null;
  if(['ABSENT','EXCUSED'].includes(monthly?.dayReviews?.[schoolDate]))
    return {status:'REVIEW_REQUIRED',reason:'DAY_ALREADY_REVIEWED'};

  const employee=await getEmployeeForm48Schedule(client,schoolId,staffUserId);
  const defaults=await getSchoolForm48Defaults(client,schoolId);
  const inherited=effectiveStaffSchedule(employee,defaults);
  const schedule=monthly&&isConfiguredSchedule(monthly)?monthly:inherited.schedule;
  const source=monthly&&isConfiguredSchedule(monthly)?'MONTHLY_REVIEW':inherited.source;
  if(!schedule)return {status:'REVIEW_REQUIRED',reason:'SCHEDULE_UNAVAILABLE'};

  // Only full school closure (CLOSED) halts staff DTR auto-capture.
  // Student class suspensions or shortened student classes do NOT excuse staff.
  const calendar=await client.query(
    "SELECT exception_type FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date",
    [schoolId,schoolDate]);
  const exception=calendar.rows[0]?.exception_type;
  if(exception==='CLOSED')return {status:'REVIEW_REQUIRED',reason:'CALENDAR_EXCEPTION'};

  if(exception!=='OPEN'&&!schedule.workdays.includes(weekday))
    return {status:'REVIEW_REQUIRED',reason:'NOT_SCHEDULED_WORKDAY'};

  // Overlay any active Principal temporary prescribed DTR hours memorandum.
  const dtrMemos=await client.query(
    "SELECT dtr_hours AS hours FROM school_memoranda WHERE school_id=$1 AND dtr_hours IS NOT NULL "+
    "AND audience IN ('ALL_USERS','SCHOOL_STAFF') AND category='SCHEDULE_NOTICE' "+
    "AND effective_date<=$2::date AND end_date>=$2::date "+
    "AND (archived_at IS NULL OR (archived_at AT TIME ZONE 'Asia/Manila')::date>$2::date)",
    [schoolId,schoolDate]);
  if(dtrMemos.rowCount>1)return {status:'REVIEW_REQUIRED',reason:'CONFLICTING_DTR_MEMORANDA'};
  const memoHours=dtrMemos.rows[0]?.hours&&validHours(dtrMemos.rows[0].hours)?dtrMemos.rows[0].hours:null;

  if((dtrMemos.rowCount||exception==='SHORTENED_DAY')&&!memoHours)
    return {status:'REVIEW_REQUIRED',reason:'SCHEDULE_UNAVAILABLE'};

  const ob=await client.query(APPROVED_OB_DTR_INTERVALS_SQL,[schoolId,staffUserId,schoolDate]);

  const leave=await client.query(
    'SELECT (EXISTS(SELECT 1 FROM staff_form48_approved_leaves WHERE school_id=$1 '+
    'AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$3::date AND end_date>=$3::date '+
    "AND COALESCE(leave_session,'FULL')='FULL') "+
    'OR EXISTS(SELECT 1 FROM school_users WHERE school_id=$1 AND user_id=$2 '+
    'AND teacher_status=\'ON_LEAVE\' AND leave_start_date<=$3::date '+
    'AND expected_return_date>=$3::date)) AS blocked, '+
    '(SELECT leave_session FROM staff_form48_approved_leaves WHERE school_id=$1 '+
    'AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$3::date AND end_date>=$3::date '+
    "AND leave_session IN ('AM','PM') LIMIT 1) AS \"halfDaySession\", "+
    '(SELECT COUNT(*)::int FROM staff_form48_approved_leaves WHERE school_id=$1 '+
    'AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$3::date AND end_date>=$3::date '+
    "AND leave_session IN ('AM','PM')) AS \"halfDayCount\"",
    [schoolId,staffUserId,schoolDate]);
  if(leave.rows[0]?.blocked||Number(leave.rows[0]?.halfDayCount||0)>1)
    return {status:'REVIEW_REQUIRED',reason:'LEAVE_REQUIRES_REVIEW'};
  const halfDayLeaveSession=Number(leave.rows[0]?.halfDayCount||0)===1?leave.rows[0]?.halfDaySession:null;

  if(halfDayLeaveSession&&ob.rowCount)return {status:'REVIEW_REQUIRED',reason:'LEAVE_REQUIRES_REVIEW'};

  const gate=await client.query(
    'SELECT "eventId","eventType",time,"confirmedMissingReturnExit" FROM ('+
    ' SELECT event_id AS "eventId",CASE WHEN gate_direction=\'IN\' THEN \'TIME_IN\' '+
    ' ELSE \'TIME_OUT\' END AS "eventType",'+
    ' to_char(occurred_at AT TIME ZONE \'Asia/Manila\',\'HH24:MI\') AS time,occurred_at, '+
    ' COALESCE(notes=\'GUARD_CONFIRMED_EXIT_MISSING_RETURN\',FALSE) AS "confirmedMissingReturnExit" '+
    ' FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date '+
    ' AND event_kind=\'GATE_MOVEMENT\' AND verification_status=\'VERIFIED\' '+
    ' UNION ALL '+
    ' SELECT t.event_id AS "eventId",t.event_type AS "eventType",'+
    ' to_char(t.occurred_at AT TIME ZONE \'Asia/Manila\',\'HH24:MI\') AS time,t.occurred_at,FALSE AS "confirmedMissingReturnExit" '+
    ' FROM teacher_gate_events t WHERE t.school_id=$1 AND t.teacher_user_id=$2 AND t.school_date=$3::date '+
    ' AND t.photo_verified=TRUE AND NOT EXISTS (SELECT 1 FROM staff_attendance_events e '+
    ' WHERE e.school_id=t.school_id AND e.legacy_gate_event_id=t.event_id)'+
    ') all_gate ORDER BY occurred_at,"eventId"',
    [schoolId,staffUserId,schoolDate]);
  const dtr=await client.query(
    'SELECT dtr_slot AS slot,to_char(occurred_at AT TIME ZONE \'Asia/Manila\',\'HH24:MI\') AS time '+
    'FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date '+
    'AND event_kind=\'DTR_SLOT\' AND verification_status=\'VERIFIED\'',
    [schoolId,staffUserId,schoolDate]);
  const existingSlots=Object.fromEntries(dtr.rows.map(x=>[x.slot,x.time]));
  const hours=memoHours||(weekday===6?schedule.saturdayHours:schedule.regularHours);
  const decision=chooseSafeAutoSlot({
    movements:previewMovement?[...gate.rows,previewMovement]:gate.rows,existingSlots,hours,gateEventId,halfDayLeaveSession,approvedOb:ob.rows
  });
  if(decision.status!=='MATCHED')return decision;
  if(halfDayLeaveSession){
    const allowed=await partialDutySlotAllowed(client,schoolId,staffUserId,schoolDate,decision.slot,occurredAt);
    if(!allowed)return {status:'REVIEW_REQUIRED',reason:'LEAVE_REQUIRES_REVIEW'};
  }

  if(previewMovement)return decision;

  const eventId=randomUUID();
  const recorded=await client.query(
    'INSERT INTO staff_attendance_events '+
    '(event_id,school_id,staff_user_id,event_kind,dtr_slot,school_date,occurred_at,'+
    'source,verification_status,verification_method,actor_user_id,client_event_key,notes) '+
    'VALUES($1,$2,$3,\'DTR_SLOT\',$4,$5::date,$6,\'GATEKEEPER\',\'VERIFIED\',\'GUARD_PHOTO\',$7,$8,$9) '+
    'ON CONFLICT DO NOTHING RETURNING event_id',
    [eventId,schoolId,staffUserId,decision.slot,schoolDate,occurredAt,actorUserId,
     randomUUID(),'AUTO_MATCHED_VERIFIED_GATE']);
  if(!recorded.rowCount)return {status:'REVIEW_REQUIRED',reason:'DTR_SLOT_CONFLICT'};
  await client.query(
    'INSERT INTO staff_attendance_audit '+
    '(school_id,actor_user_id,action,target_type,target_id,details) '+
    'VALUES($1,$2,\'AUTO_GATE_TO_DTR_VERIFIED\',\'STAFF_ATTENDANCE_EVENT\',$3,$4::jsonb)',
    [schoolId,actorUserId,eventId,JSON.stringify({
      sourceGateEventId:gateEventId,staffUserId,schoolDate,slot:decision.slot,
      verificationMethod:'GUARD_PHOTO',scheduleSource:memoHours?'PRINCIPAL_MEMORANDUM':source
    })]);
  return {status:'AUTO_RECORDED',slot:decision.slot,eventId};
}
module.exports={chooseSafeAutoSlot,autoRecordVerifiedGateDtr};
