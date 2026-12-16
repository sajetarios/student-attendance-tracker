'use strict';
const {scopeParams}=require('./principal-overview-routes');
const {schoolDays,computeRiskIndicators,manilaToday}=require('./sardo-routes');
const {departmentAdviserSectionScope}=require('./section-identity');
const {evaluateClassSchedulePolicy}=require('./attendance-schedule-policy');
const shift=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
function lastWeek(date){
  const weekday=new Date(date+'T00:00:00Z').getUTCDay()||7;
  return {from:shift(date,-weekday-6),through:shift(date,-weekday)};
}

// A learner contributes at most once to a period, even with both QR and manual marks.
// Count only submitted registers. An explicit absence conflicting with presence is omitted.
const trendSql=`
WITH signed AS MATERIALIZED (
 SELECT f.school_id,f.school_date,f.period_id
 FROM class_attendance_finalizations f JOIN class_periods p USING(school_id,period_id)
 WHERE f.school_id=$1 AND f.finalized AND f.school_date BETWEEN $2 AND $3
 AND ($4::uuid IS NULL OR p.department_id=$4)
), marks AS (
 SELECT m.school_date,m.period_id,m.student_id,m.status FROM signed f
 JOIN manual_attendance_marks m USING(school_id,school_date,period_id)
 UNION ALL
 SELECT a.school_date,a.period_id,a.student_id,'PRESENT' FROM signed f
 JOIN attendance_events a USING(school_id,school_date,period_id)
 WHERE a.event_type='TIME_IN' AND a.attendance_scope IN ('CLASS','ADVISORY') AND a.sync_status='ACCEPTED'
), reconciled AS (
 SELECT school_date,period_id,student_id,bool_or(status IN ('PRESENT','LATE')) present,
 bool_or(status='ABSENT') absent,bool_or(status='EXCUSED') excused
 FROM marks GROUP BY school_date,period_id,student_id
), daily AS (
 SELECT school_date,count(*) FILTER(WHERE present AND NOT absent AND NOT excused)::int present,
 count(*) FILTER(WHERE absent AND NOT present AND NOT excused)::int absent
 FROM reconciled GROUP BY school_date
), teachers AS (
 SELECT e.school_date,count(DISTINCT u.user_id) FILTER(WHERE e.verification_status='VERIFIED')::int verified,
 count(DISTINCT u.user_id) FILTER(WHERE e.verification_status='PENDING_VERIFICATION')::int pending
 FROM staff_attendance_events e JOIN school_users u ON u.school_id=e.school_id AND u.user_id=e.staff_user_id
 WHERE e.school_id=$1 AND e.school_date BETWEEN $2 AND $3 AND e.event_kind='DTR_SLOT'
 AND u.active AND u.role='TEACHER' AND ($4::uuid IS NULL OR u.department_id=$4)
 GROUP BY e.school_date
), registers AS (SELECT school_date,count(*)::int submitted FROM signed GROUP BY school_date)
SELECT day::date::text AS date,present,absent,verified,pending,submitted
FROM generate_series($2::date::timestamp,$3::date::timestamp,'1 day') day
LEFT JOIN daily d ON d.school_date=day::date LEFT JOIN teachers t ON t.school_date=day::date
LEFT JOIN registers r ON r.school_date=day::date ORDER BY day`;

const registerSql=`
SELECT p.grade_level AS grade,p.section,coalesce(sub.subject_name,p.subject_name) subject,
 d.department_name AS department,p.department_id AS "departmentId",u.display_name AS teacher,
 coalesce(f.finalized,false) submitted,
 to_char(coalesce(a.start_time,p.start_time),'HH24:MI') AS "effectiveStartTime",
 to_char(coalesce(a.end_time,p.end_time),'HH24:MI') AS "effectiveEndTime",
 a.adjustment_type AS "adjustmentType",a.adjustment_id IS NOT NULL AS "hasScheduleAdjustment",
 days.weekdays IS NOT NULL AS "hasPeriodDays",
 coalesce(extract(dow from $2::date)::int=ANY(days.weekdays),false) AS "scheduledWeekday",
 od.weekday IS NOT NULL AS "hasOperatingDays",coalesce(od.is_operating_day,true) AS "isOperatingDay",
 json_build_object('type',ce.exception_type,'resumptionTime',to_char(ce.resumption_time,'HH24:MI'),
   'suspensionTime',to_char(ce.suspension_time,'HH24:MI'),'dismissalTime',to_char(ce.dismissal_time,'HH24:MI')) AS "calendarException",
 EXISTS(SELECT FROM school_calendar_exception_periods ep WHERE ep.school_id=p.school_id AND ep.exception_id=ce.exception_id AND ep.period_id=p.period_id) AS "exceptionAllowsPeriod"
FROM class_periods p
LEFT JOIN school_departments d ON d.school_id=p.school_id AND d.department_id=p.department_id
LEFT JOIN class_attendance_finalizations f ON f.school_id=p.school_id AND f.period_id=p.period_id AND f.school_date=$2
LEFT JOIN school_operating_days od ON od.school_id=p.school_id AND od.weekday=extract(dow from $2::date)
LEFT JOIN school_calendar_exceptions ce ON ce.school_id=p.school_id AND ce.calendar_date=$2
LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$2
LEFT JOIN school_subjects sub ON sub.school_id=p.school_id AND sub.subject_id=a.subject_id
LEFT JOIN LATERAL (SELECT array_agg(weekday) weekdays FROM class_period_days WHERE school_id=p.school_id AND period_id=p.period_id) days ON TRUE
LEFT JOIN LATERAL (SELECT teacher_user_id FROM teacher_period_assignments WHERE school_id=p.school_id AND period_id=p.period_id ORDER BY assignment_id LIMIT 1) regular ON TRUE
LEFT JOIN LATERAL (SELECT substitute_teacher_user_id FROM teacher_period_substitutions WHERE school_id=p.school_id AND period_id=p.period_id
 AND original_teacher_user_id=regular.teacher_user_id AND status='ACTIVE' AND $2::date BETWEEN start_date AND end_date ORDER BY created_at DESC LIMIT 1) cover ON TRUE
LEFT JOIN school_users u ON u.school_id=p.school_id AND u.user_id=CASE WHEN a.coverage_ack_status IN ('PENDING','DECLINED') THEN NULL
 ELSE coalesce(a.teacher_user_id,cover.substitute_teacher_user_id,regular.teacher_user_id) END
WHERE p.school_id=$1 AND p.active AND p.schedule_type IN ('CLASS','ADVISORY')
 AND ($3::uuid IS NULL OR p.department_id=$3)
 AND (p.effective_from IS NULL OR p.effective_from<=$2) AND (p.effective_to IS NULL OR p.effective_to>=$2)
 AND $2::date+coalesce(a.end_time,p.end_time)<=now() AT TIME ZONE 'Asia/Manila'
ORDER BY coalesce(a.end_time,p.end_time),p.grade_level,p.section,p.subject_name`;

function registers(rows,date){
  const groups=new Map(),missing=[];
  for(const row of rows){
    if(!evaluateClassSchedulePolicy({...row,date}).eligible)continue;
    const {grade,section,subject,teacher,department,departmentId,effectiveEndTime:end}=row;
    if(!groups.has(departmentId))groups.set(departmentId,{name:department||'Unassigned',departmentId,total:0,submitted:0});
    const group=groups.get(departmentId);
    group.total++;
    if(row.submitted)group.submitted++;
    else missing.push({grade,section,subject,teacher,department,end});
  }
  const departments=[...groups.values()].sort((a,b)=>a.submitted/a.total-b.submitted/b.total);
  return {departments,missing,total:departments.reduce((sum,g)=>sum+g.total,0)};
}

const riskSql=`SELECT o.student_id AS "studentId",o.school_date::text AS date,o.absence_type AS "absenceType",
 s.full_name AS "fullName",e.grade_level AS "gradeLevel",e.section,e.enrollment_date::text AS "enrolledFrom"
 FROM sf2_daily_overrides o JOIN students s USING(school_id,student_id)
 JOIN student_enrollments e ON e.school_id=o.school_id AND e.student_id=o.student_id
 JOIN school_years y ON y.school_id=e.school_id AND y.school_year_id=e.school_year_id
 WHERE o.school_id=$1 AND o.school_date=ANY($2::date[]) AND o.status='ABSENT' AND s.active
 AND y.status='ACTIVE' AND e.enrollment_status='ENROLLED' AND o.school_date>=e.enrollment_date
 AND o.school_date BETWEEN y.start_date AND y.end_date AND coalesce(o.note,'') NOT ILIKE 'SYNTHETIC DEMO%'
 AND ($3::uuid IS NULL OR ${departmentAdviserSectionScope({school:'o.school_id',grade:'e.grade_level',section:'e.section',department:'$3'})})
 AND NOT EXISTS(SELECT FROM attendance_events a WHERE a.school_id=o.school_id AND a.student_id=o.student_id
   AND a.school_date=o.school_date AND a.attendance_scope IN ('CLASS','ADVISORY') AND a.event_type='TIME_IN' AND a.sync_status='ACCEPTED')
 AND NOT EXISTS(SELECT FROM manual_attendance_marks m WHERE m.school_id=o.school_id AND m.student_id=o.student_id
   AND m.school_date=o.school_date AND m.status IN ('PRESENT','LATE'))`;

async function riskList(db,school,date,dept,year){
  if(!year || date<year.start || date>year.end)return null;
  const cutoff=date===manilaToday()?date:shift(date,1);
  const operating=await db.query('SELECT weekday,is_operating_day AS "isOperatingDay" FROM school_operating_days WHERE school_id=$1',[school]);
  const calendar=await db.query(`SELECT calendar_date::text AS date,exception_type AS type,
    resumption_time AS "resumptionTime",suspension_time AS "suspensionTime" FROM school_calendar_exceptions
    WHERE school_id=$1 AND calendar_date BETWEEN $2::date-180 AND $2::date`,[school,cutoff]);
  const days=schoolDays(cutoff,operating.rows,calendar.rows).filter(day=>day>=year.start).slice(-30);
  if(!days.length)return null;
  const {rows}=await db.query(riskSql,[school,days,dept]);
  const enrollment=new Map(rows.map(r=>[r.studentId,r.enrolledFrom]));
  const items=computeRiskIndicators(days,rows).map(r=>({
    name:r.fullName,grade:r.gradeLevel,section:r.section,absences:r.confirmedAbsences,
    days:days.filter(d=>d>=enrollment.get(r.studentId)).length
  }));
  return {through:days.at(-1),items};
}

const gradesSql=`
 SELECT r.term,round(avg(g.value::numeric),1)::float AS mean,count(*)::int AS entries
 FROM jhs_class_records r
 CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(r.submitted)='object' THEN r.submitted ELSE '{}'::jsonb END) g
 WHERE r.school_id=$1 AND r.year_id=$2 AND ($3::uuid IS NULL OR r.department_id=$3)
 AND g.value ~ '^([0-9]{1,2}|100)$' GROUP BY r.term ORDER BY r.term`;

function executiveSummary(rows,week){
  const sum=(list,key)=>list.reduce((n,r)=>n+(r[key]||0),0);
  const current=rows.filter(r=>r.date>=week.from&&r.date<=week.through);
  const prior=rows.filter(r=>r.date>=shift(week.from,-7)&&r.date<week.from);
  const rate=list=>{
    const present=sum(list,'present'),total=present+sum(list,'absent');
    return total?Math.round(1000*present/total)/10:null;
  };
  const value=rate(current),before=rate(prior);
  const delta=value!=null&&before!=null?Math.round((value-before)*10)/10:null;
  const attendance=value==null?'No comparable learner marks were submitted.':
    value+'% present or late across '+sum(current,'submitted')+' submitted registers.'+
    (delta==null?'':delta===0?' Unchanged from the previous week.':' '+Math.abs(delta)+' percentage points '+(delta>0?'higher':'lower')+' than the previous week.');
  const pending=sum(current,'pending');
  const staffing=sum(current,'verified')+' teacher-days with verified DTR entries.';
  const action=pending?(' Review pending entries across '+pending+' teacher-days.'):
    delta<0?' Check which sections need attendance follow-up.':'';
  return {...week,text:attendance+' '+staffing+action};
}

async function insights(db,school,{schoolDate:date,departmentId:dept,range}){
  const year=(await db.query(`SELECT school_year_id id,school_year_label label,start_date::text AS start,end_date::text AS end
    FROM school_years WHERE school_id=$1 AND status='ACTIVE'`,[school])).rows[0];
  const week=lastWeek(date);
  const trendStart=shift(date,1-range);
  const start=[trendStart,shift(week.from,-7)].sort()[0];
  const daily=(await db.query(trendSql,[school,start,date,dept])).rows;
  const ended=(await db.query(registerSql,[school,date,dept])).rows;
  const risk=await riskList(db,school,date,dept,year);
  const grades=year?(await db.query(gradesSql,[school,year.id,dept])).rows:[];
  return {date,daily:daily.filter(r=>r.date>=trendStart),weekly:executiveSummary(daily,week),
    registers:registers(ended,date),risk,year:year?.label||null,grades};
}

function registerInsights(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
  app.get('/api/principal/insights',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const params=scopeParams(req.auth,req.query);
    if(!params)return res.status(400).json({error:'Check the date, period and department.'});
    const school=req.auth.schoolId;
    try{
      if(params.departmentId){
        const dept=await pool.query("SELECT 1 FROM school_departments WHERE school_id=$1 AND department_id=$2 AND active AND department_code<>'UNASSIGNED'",[school,params.departmentId]);
        if(!dept.rowCount)return res.status(404).json({error:'Department unavailable.'});
      }
      res.json(await insights(pool,school,params));
    }catch(error){
      console.warn('Principal insights unavailable',error.code||'READ_FAILED');
      res.status(503).json({error:'Could not verify this report. Refresh to try again.'});
    }
  });
}

// Catch up after sleep. The existing inbox uniqueness constraint also handles overlapping deploys.
async function publishWeekly(pool,date=manilaToday()){
  const week=lastWeek(date),key='principal-week:'+week.from;
  const targets=await pool.query(`SELECT DISTINCT u.school_id FROM school_users u JOIN schools s USING(school_id)
    WHERE s.active AND u.active AND u.role='PRINCIPAL' AND NOT EXISTS (SELECT FROM user_notifications n
     WHERE n.recipient_kind='SCHOOL_USER' AND n.recipient_id=u.user_id AND n.school_id=u.school_id AND n.event_key=$1)
    ORDER BY u.school_id LIMIT 50`,[key]);
  let failed=0;
  for(const {school_id:school} of targets.rows){
    try{
      const {rows}=await pool.query(trendSql,[school,shift(week.from,-7),week.through,null]);
      const brief=executiveSummary(rows,week);
      await pool.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,action_url)
        SELECT school_id,'SCHOOL_USER',user_id,$2,'SYSTEM',$3,$4,'/principal.html#schoolInsights' FROM school_users
        WHERE school_id=$1 AND active AND role='PRINCIPAL'
        ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,
        [school,key,'Weekly summary · '+week.from+' to '+week.through,brief.text]);
    }catch{failed++;}
  }
  return {failed};
}
module.exports={registerInsights,insights,executiveSummary,lastWeek,registers,publishWeekly,trendSql};
