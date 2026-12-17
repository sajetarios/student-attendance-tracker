'use strict';

const {isConfiguredSchedule}=require('./staff-attendance-schedule');

// One consistent read. Progress is derived from saved records, never a client checkbox.
const setupSql = `
WITH year AS (
  SELECT * FROM school_years WHERE school_id=$1 AND status='ACTIVE'
), departments AS (
  SELECT department_id,department_name FROM school_departments
  WHERE school_id=$1 AND active AND department_code<>'UNASSIGNED'
), staff AS (
  SELECT * FROM school_users WHERE school_id=$1 AND active AND department_id IN (SELECT department_id FROM departments)
), enrolled AS (
  SELECT DISTINCT e.grade_level,e.section FROM student_enrollments e
  JOIN year y ON y.school_year_id=e.school_year_id AND y.school_id=e.school_id
  JOIN students s ON s.school_id=e.school_id AND s.student_id=e.student_id AND s.active
  WHERE e.school_id=$1 AND e.enrollment_status='ENROLLED'
), periods AS (
  SELECT p.*, EXISTS(SELECT FROM teacher_period_assignments a JOIN staff t ON t.user_id=a.teacher_user_id
    WHERE a.school_id=$1 AND a.period_id=p.period_id AND t.role='TEACHER') staffed,
    EXISTS(SELECT FROM class_period_days d JOIN school_operating_days o USING(school_id,weekday)
      WHERE d.school_id=$1 AND d.period_id=p.period_id AND o.is_operating_day) scheduled
  FROM class_periods p JOIN year y ON y.school_id=p.school_id
  WHERE p.school_id=$1 AND p.active AND p.schedule_type IN ('CLASS','ADVISORY')
    AND (p.effective_to IS NULL OR p.effective_to>=greatest(y.start_date,(now() AT TIME ZONE 'Asia/Manila')::date))
    AND (p.effective_from IS NULL OR p.effective_from<=y.end_date)
)
SELECT school_name AS name,school_code AS code,brand_color AS color,
 (logo_data IS NOT NULL OR nullif(logo_path,'') IS NOT NULL) AS logo,
 (SELECT school_year_label FROM year LIMIT 1) AS year,
 (SELECT count(*)=1 AND bool_and(start_date IS NOT NULL AND end_date>start_date AND end_date>=(now() AT TIME ZONE 'Asia/Manila')::date) FROM year) AS dates,
 EXISTS(SELECT FROM school_operating_days WHERE school_id=$1 AND is_operating_day) operating,
 EXISTS(SELECT FROM timetable_templates t JOIN timetable_template_periods b USING(school_id,template_id)
   WHERE t.school_id=$1 AND t.active AND b.block_type IN ('CLASS','ADVISORY')) timetable,
 (SELECT coalesce(json_agg(json_build_object('id',department_id,'name',department_name) ORDER BY department_name),'[]') FROM departments) departments,
 EXISTS(SELECT FROM parent_student_links l JOIN school_users u ON u.school_id=l.school_id AND u.user_id=l.parent_user_id
   JOIN students st ON st.school_id=l.school_id AND st.student_id=l.student_id
   WHERE l.school_id=$1 AND l.status='APPROVED' AND u.active AND u.role='PARENT' AND st.active) AS linked,
 EXISTS(SELECT FROM school_users WHERE school_id=$1 AND active AND role='GATE_KEEPER') AS gatekeeper,
 EXISTS(SELECT FROM school_users WHERE school_id=$1 AND active AND role='SCHOOL_ADMIN' AND NOT must_change_password) AS secure_admin,
 (SELECT device_checked_at IS NOT NULL FROM school_service_settings WHERE school_id=$1) AS device_review,
 (SELECT notify_setup FROM school_service_settings WHERE school_id=$1) AS notification_review,
 (SELECT security_checked_at IS NOT NULL FROM school_service_settings WHERE school_id=$1) AS security_review,
 EXISTS(SELECT FROM staff WHERE role='DEPARTMENT_HEAD') head,
 EXISTS(SELECT FROM staff WHERE role='TEACHER' AND 'SUBJECT_TEACHER'=ANY(teacher_designations)) teacher,
 EXISTS(SELECT FROM school_subjects WHERE school_id=$1 AND active AND department_id IN (SELECT department_id FROM departments)) subjects,
 EXISTS(SELECT FROM school_sections WHERE school_id=$1 AND active) sections,
 EXISTS(SELECT FROM enrolled) enrollment,
 (SELECT count(*)::int FROM enrolled e WHERE NOT EXISTS(SELECT FROM school_sections s WHERE s.school_id=$1 AND s.active
   AND s.grade_level=e.grade_level AND school_section_identity_key(s.section_name)=school_section_identity_key(e.section))) unknown_sections,
 EXISTS(SELECT FROM periods WHERE schedule_type='CLASS') classes,
 (SELECT count(*)::int FROM periods WHERE NOT staffed) unstaffed,
 (SELECT count(*)::int FROM periods WHERE NOT scheduled) unscheduled,
 (SELECT count(*)::int FROM enrolled e WHERE NOT EXISTS(SELECT FROM periods p WHERE p.grade_level=e.grade_level
   AND school_section_identity_key(p.section)=school_section_identity_key(e.section) AND p.schedule_type='CLASS' AND staffed AND scheduled)) uncovered,
 EXISTS(SELECT FROM school_settings WHERE school_id=$1 AND setting_key='school_start_time' AND setting_value->>'time' IS NOT NULL) arrival,
 EXISTS(SELECT FROM staff_missing_scan_policies WHERE school_id=$1 AND configured_by IS NOT NULL) policy,
 (SELECT json_build_object('workdays',workdays,'regularHours',regular_hours,'saturdayHours',saturday_hours)
   FROM staff_form48_school_defaults WHERE school_id=$1) hours,
 ARRAY(SELECT 'Grade '||g FROM generate_series(1,12) g WHERE school_offers_grade($1,'Grade '||g)) grades
FROM schools WHERE school_id=$1 AND active`;

function readiness(r) {
  const steps = [];
  function step(title,checks) {
    const missing=checks.filter(([ok])=>!ok).map(([,label])=>label);
    steps.push({title,missing,complete:missing.length===0});
  }
  step('School information and branding',[[r.name?.trim() && r.code?.trim(),'Confirm the school name and code.']]);
  step('Academic year and calendar',[[r.dates,'Activate one school year with valid dates.'],[r.operating,'Set the school operating days.'],[r.timetable,'Save an active timetable with a teaching period.']]);
  step('Departments, grades and sections',[[r.departments.length,'Create a department.'],[r.grades?.length,'Check which grades this school offers.'],[r.sections,'Register a section.']]);
  step('Staff registration',[[r.head,'Assign a Department Head.'],[r.teacher,'Add a subject teacher to a department.']]);
  step('Student enrollment',[[r.enrollment,'Enroll learners in the active school year.'],[r.unknown_sections===0,r.unknown_sections+' enrolled sections need a matching active section.']]);
  step('Parent account linking',[[r.linked,'Link an authorized parent to an active learner.']]);
  step('Subjects and teaching assignments',[[r.subjects,'Add an active department subject.'],[r.classes,'Have a Department Head create classes for this school year.'],[r.unstaffed===0,r.unstaffed+' periods need an active teacher.'],[r.unscheduled===0,r.unscheduled+' periods need a teaching day.']]);
  step('Attendance policies',[[r.arrival,'Set the learner arrival time and grace period.'],[r.policy,'Save how missing staff scans are handled.'],[isConfiguredSchedule(r.hours),'Set personnel working hours.']]);
  step('QR and device setup',[[r.gatekeeper,'Assign an active Gatekeeper.'],[r.device_review,'Verify the scanner and offline setup on the intended device.']]);
  step('Notification preferences',[[r.notification_review,'Review notification preferences and approval routing.']]);
  step('Security configuration',[[r.secure_admin,'Finish administrator password setup.'],[r.security_review,'Review account access and recovery arrangements.']]);
  step('System readiness verification',[[steps.every(s=>s.complete),'Complete the outstanding steps and check again.'],[r.uncovered===0,r.uncovered+' enrolled sections need a staffed class on an operating day.']]);
  const done=steps.filter(s=>s.complete).length;
  return {steps,done,percent:Math.round(100*done/steps.length),ready:done===steps.length,
    school:{name:r.name,code:r.code,logo:r.logo,color:r.color,year:r.year},departments:r.departments,grades:r.grades};
}

function registerOnboarding(app,pool,{authenticateSchoolClient,requireSchoolRoles}) {
  app.get('/api/admin/onboarding',authenticateSchoolClient,requireSchoolRoles('SCHOOL_ADMIN'),async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try {
      const {rows}=await pool.query(setupSql,[req.auth.schoolId]);
      if(!rows.length)return res.status(404).json({error:'School unavailable.'});
      res.json(readiness(rows[0]));
    } catch {
      res.status(503).json({error:'School setup could not be verified. Reconnect and check again.'});
    }
  });
}
module.exports={registerOnboarding,readiness,setupSql};
