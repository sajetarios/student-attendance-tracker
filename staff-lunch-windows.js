'use strict';
// Department windows control QR availability only. Official hours and Form 48
// calculations remain owned by the existing school/employee/month/memo engine.
const {isTime,summarizeForm48}=require('./form48-calculations');
const {isConfiguredSchedule}=require('./staff-attendance-schedule');
const {getSchoolForm48Defaults,mergeSchoolForm48Defaults}=require('./form48-bulk-routes');
const slots=['AM_OUT','PM_IN'];
const manilaClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function readWindows(value){
 if(value===null)return null;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2)return undefined;
 const clean={};
 for(const slot of slots){
  const entry=value[slot];
  if(!entry||!isTime(entry.start)||!isTime(entry.end)||entry.start>=entry.end)return undefined;
  clean[slot]={start:entry.start,end:entry.end};
 }
 return clean;
}
function localTime(now=new Date()){
 const parts=manilaClock.formatToParts(now);
 return parts.find(x=>x.type==='hour').value+':'+parts.find(x=>x.type==='minute').value;
}
function withinWindow(windows,slot,time){
 if(windows==null)return true;
 const clean=readWindows(windows);
 return !!(clean&&clean[slot]&&isTime(time)&&time>=clean[slot].start&&time<=clean[slot].end);
}
function scheduleDecision({date,slot,time,settings,calendar=[],adjustments=[]}){
 if(!isConfiguredSchedule(settings))return 'OFFICIAL_SCHEDULE_UNAVAILABLE';
 if(!slots.includes(slot)||!isTime(time))return 'INVALID_LUNCH_SLOT';
 const assessment=summarizeForm48({month:date.slice(0,7),today:date,settings,calendar,
  scheduleAdjustments:adjustments,records:[{date,slots:{[slot]:time}}]}).assessments.find(x=>x.date===date);
 if(!assessment?.scheduled)return 'NOT_SCHEDULED_WORKDAY';
 if(assessment.calendarException==='CLOSED'||(assessment.calendarException==='SHORTENED_DAY'&&!assessment.temporaryHours))return 'CALENDAR_EXCEPTION_REVIEW';
 if(['ABSENT','EXCUSED'].includes(assessment.review))return 'DAY_ALREADY_REVIEWED';
 if(assessment.timeAnomaly)return 'OUTSIDE_OFFICIAL_DTR_SLOT';
 return null;
}
async function officialScheduleDecisions(client,schoolId,requests){
 if(!requests.length)return new Map();
 // Every employee receives their own current schedule, review and waiver.
 const {rows}=await client.query(`SELECT entry.staff_user_id,
   CASE WHEN m.staff_user_id IS NOT NULL THEN jsonb_build_object('workdays',m.workdays,
     'regularHours',m.regular_hours,'saturdayHours',m.saturday_hours,'dayReviews',m.day_reviews) END AS monthly,
   CASE WHEN e.staff_user_id IS NOT NULL THEN jsonb_build_object('workdays',e.workdays,
     'regularHours',e.regular_hours,'saturdayHours',e.saturday_hours) END AS employee,
   EXISTS (SELECT 1 FROM personnel_suspension($1,entry.staff_user_id,entry.school_date)
     WHERE (cutoff IS NULL OR cutoff<=entry.scan_time) AND (resumption IS NULL OR entry.scan_time<resumption)) AS waived
  FROM jsonb_to_recordset($2::jsonb) AS entry(staff_user_id uuid,school_date date,scan_time time)
  LEFT JOIN staff_form48_monthly_reviews m ON m.school_id=$1 AND m.staff_user_id=entry.staff_user_id
    AND m.report_month=date_trunc('month',entry.school_date)::date
  LEFT JOIN staff_form48_employee_schedules e ON e.school_id=$1 AND e.staff_user_id=entry.staff_user_id`,
  [schoolId,JSON.stringify(requests.map(({staffUserId,date,time})=>({staff_user_id:staffUserId,school_date:date,scan_time:time})))]);
 const byStaff=new Map(rows.map(row=>[row.staff_user_id,row]));
 const decisions=new Map(rows.filter(row=>row.waived).map(row=>[row.staff_user_id,'PERSONNEL_SUSPENSION']));
 const active=requests.filter(({staffUserId})=>!decisions.has(staffUserId));
 if(!active.length)return decisions;
 const defaults=await getSchoolForm48Defaults(client,schoolId);
 const dates=new Map();
 for(const date of new Set(active.map(request=>request.date))){
  const calendar=await client.query("SELECT to_char(calendar_date,'YYYY-MM-DD') AS date,exception_type AS type FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date",[schoolId,date]);
  const adjustments=await client.query("SELECT memo_id AS \"memoId\",to_char(effective_date,'YYYY-MM-DD') AS \"from\",to_char(end_date,'YYYY-MM-DD') AS \"to\",to_char((archived_at AT TIME ZONE 'Asia/Manila')::date,'YYYY-MM-DD') AS \"archivedDate\",dtr_hours AS hours FROM school_memoranda WHERE school_id=$1 AND dtr_hours IS NOT NULL AND audience IN ('ALL_USERS','SCHOOL_STAFF') AND category='SCHEDULE_NOTICE' AND effective_date<=$2::date AND end_date>=$2::date ORDER BY effective_date,published_at",[schoolId,date]);
  dates.set(date,{calendar:calendar.rows,adjustments:adjustments.rows});
 }
 for(const {staffUserId,date,slot,time} of active){
  const {monthly=null,employee=null}=byStaff.get(staffUserId)||{};
  const saved=monthly?{...monthly,configured:isConfiguredSchedule(monthly)}:null;
  const settings=mergeSchoolForm48Defaults(saved,defaults,employee);
  decisions.set(staffUserId,scheduleDecision({date,slot,time,settings,...dates.get(date)}));
 }
 return decisions;
}
async function officialScheduleDecision(client,{schoolId,staffUserId,date,slot,time}){
 return (await officialScheduleDecisions(client,schoolId,[{staffUserId,date,slot,time}])).get(staffUserId);
}
module.exports={readWindows,localTime,withinWindow,scheduleDecision,officialScheduleDecision,officialScheduleDecisions};
