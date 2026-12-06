'use strict';

const { nextDepartmentCode, followingDepartmentCode } = require('./generated-record-ids');

const isSchoolDate = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function registerDepartmentRoutes(app, pool, auth) {
  const { authenticateSchoolClient, requireSchoolRoles } = auth;
  const schoolManagers = requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD');
  const schoolAdmin = requireSchoolRoles('SCHOOL_ADMIN');
  const departmentHead = requireSchoolRoles('DEPARTMENT_HEAD');

  app.get('/api/departments', authenticateSchoolClient, schoolManagers, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT department_id AS "departmentId", department_code AS code, department_name AS name, description, active
         FROM school_departments
         WHERE school_id=$1 AND ($2::boolean=TRUE OR active=TRUE)
         ORDER BY CASE WHEN department_code='UNASSIGNED' THEN 1 ELSE 0 END, department_name`,
        [req.auth.schoolId, req.auth.role === 'SCHOOL_ADMIN']
      );
      return res.json({ departments: result.rows, ownDepartmentId: req.auth.departmentId || null });
    } catch (err) {
      console.error('Department list failed:', err.message);
      return res.status(500).json({ error: 'Could not load departments.' });
    }
  });

  app.post('/api/departments', authenticateSchoolClient, schoolAdmin, async (req, res) => {
    const { code, name, description } = req.body || {};
    // A supplied code remains supported for legacy imports and administrative workflows.
    // Leaving it empty creates the next school-scoped code automatically.
    const requestedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if ((code != null && typeof code !== 'string') ||
        (requestedCode && !/^[A-Z0-9_-]{2,20}$/.test(requestedCode)) ||
        typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        (description != null && (typeof description !== 'string' || description.length > 500))) {
      return res.status(400).json({ error: 'Provide a department name (up to 100 characters). A manually entered code must have 2–20 letters, numbers, underscores or hyphens.' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      let departmentCode = requestedCode || await nextDepartmentCode(client, req.auth.schoolId);
      let created;
      // The database uniqueness constraint and transaction lock prevent two
      // automated creations from ever assigning the same school department code.
      for (let attempt = 0; attempt < (requestedCode ? 1 : 10); attempt++) {
        const result = await client.query(
          `INSERT INTO school_departments(school_id, department_code, department_name, description)
           VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING
           RETURNING department_id AS "departmentId", department_code AS code, department_name AS name, description, active`,
          [req.auth.schoolId, departmentCode, name.trim(), description?.trim() || null]
        );
        if (result.rowCount) {
          created = result.rows[0];
          break;
        }
        if (!requestedCode) departmentCode = followingDepartmentCode(departmentCode);
      }
      if (!created) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: requestedCode
          ? 'A department with that code already exists.'
          : 'Could not allocate a unique department code. Please retry.' });
      }
      await client.query('COMMIT');
      return res.status(201).json({ department: created });
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Department creation failed:', err.message);
      return res.status(500).json({ error: 'Could not create department.' });
    } finally {
      client?.release();
    }
  });

  app.patch('/api/departments/:departmentId', authenticateSchoolClient, schoolAdmin, async (req, res) => {
    const { code, name, description, active } = req.body || {};
    const cleanCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanDescription = typeof description === 'string' ? description.trim() : '';
    if (!/^[A-Z0-9_-]{2,20}$/.test(cleanCode) ||
        !cleanName || cleanName.length > 100 ||
        cleanDescription.length > 500 ||
        typeof active !== 'boolean') {
      return res.status(400).json({ error: 'Provide a valid department code, name, description, and active status.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT department_id AS "departmentId", department_code AS code,
                department_name AS name, description, active
         FROM school_departments
         WHERE school_id=$1 AND department_id=$2 AND department_code<>'UNASSIGNED'
         FOR UPDATE`,
        [req.auth.schoolId, req.params.departmentId]
      );
      if (!existing.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Department not found or cannot be changed.' });
      }
      if (!active) {
        const references = await client.query(
          `SELECT
             EXISTS(SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND active=TRUE) AS "hasActiveStaff",
             EXISTS(SELECT 1 FROM class_periods WHERE school_id=$1 AND department_id=$2 AND active=TRUE) AS "hasActiveSchedules"`,
          [req.auth.schoolId, req.params.departmentId]
        );
        if (references.rows[0].hasActiveStaff || references.rows[0].hasActiveSchedules) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This department still has active staff or class schedules. Reassign or deactivate those records before deactivating the department.' });
        }
      }
      const updated = await client.query(
        `UPDATE school_departments
         SET department_code=$3, department_name=$4, description=$5, active=$6, updated_at=NOW()
         WHERE school_id=$1 AND department_id=$2 AND department_code<>'UNASSIGNED'
         RETURNING department_id AS "departmentId", department_code AS code,
                   department_name AS name, description, active`,
        [req.auth.schoolId, req.params.departmentId, cleanCode, cleanName, cleanDescription || null, active]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UPDATE_DEPARTMENT','school_department',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, req.params.departmentId,
         JSON.stringify({ before: existing.rows[0], after: updated.rows[0] })]
      );
      await client.query('COMMIT');
      return res.json({ department: updated.rows[0] });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') return res.status(409).json({ error: 'A department with that code already exists.' });
      console.error('Department update failed:', err.message);
      return res.status(500).json({ error: 'Could not update department.' });
    } finally {
      client.release();
    }
  });

  app.post('/api/school-users/bulk-department', authenticateSchoolClient, schoolAdmin, async (req, res) => {
    const userIds = [...new Set((Array.isArray(req.body?.userIds) ? req.body.userIds : []).filter(value =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ))];
    const departmentId = req.body?.departmentId;
    if (!userIds.length || userIds.length > 200 || userIds.length !== (req.body?.userIds || []).length ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i.test(departmentId || '')) {
      return res.status(400).json({ error: 'Select 1–200 valid teacher/Department Head accounts and an active department.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const department = await client.query(
        'SELECT department_id FROM school_departments WHERE school_id=$1 AND department_id=$2 AND active=TRUE',
        [req.auth.schoolId, departmentId]
      );
      if (!department.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Active department not found.' });
      }
      const staff = await client.query(
        `SELECT user_id,role FROM school_users
         WHERE school_id=$1 AND user_id=ANY($2::uuid[]) AND role IN ('TEACHER','DEPARTMENT_HEAD') FOR UPDATE`,
        [req.auth.schoolId, userIds]
      );
      if (staff.rowCount !== userIds.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'One or more selected accounts are not eligible staff in this school.' });
      }
      const conflict = await client.query(
        `SELECT p.period_name,su.display_name
         FROM teacher_period_assignments a
         JOIN class_periods p ON p.school_id=a.school_id AND p.period_id=a.period_id
         JOIN school_users su ON su.school_id=a.school_id AND su.user_id=a.teacher_user_id
         WHERE a.school_id=$1 AND a.teacher_user_id=ANY($2::uuid[]) AND p.department_id<>$3
         UNION ALL
         SELECT p.period_name,su.display_name
         FROM teacher_period_substitutions ts
         JOIN class_periods p ON p.school_id=ts.school_id AND p.period_id=ts.period_id
         JOIN school_users su ON su.school_id=ts.school_id AND su.user_id=ts.substitute_teacher_user_id
         WHERE ts.school_id=$1 AND ts.substitute_teacher_user_id=ANY($2::uuid[])
           AND ts.status='ACTIVE' AND ts.end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
           AND p.department_id<>$3 LIMIT 1`,
        [req.auth.schoolId, userIds, departmentId]
      );
      if (conflict.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: conflict.rows[0].display_name + ' has a permanent or substitute schedule in another department (' + conflict.rows[0].period_name + '). Reclassify that schedule first.' });
      }
      await client.query(
        `UPDATE school_users SET department_id=$3
         WHERE school_id=$1 AND user_id=ANY($2::uuid[]) AND role IN ('TEACHER','DEPARTMENT_HEAD')`,
        [req.auth.schoolId, userIds, departmentId]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_BULK_CHANGE_STAFF_DEPARTMENT','school_users',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, departmentId, JSON.stringify({ userIds, departmentId })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, updated: userIds.length });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Bulk staff department assignment failed:', err.message);
      return res.status(500).json({ error: 'Could not complete bulk department assignment.' });
    } finally { client.release(); }
  });

  app.patch('/api/school-users/:userId/department', authenticateSchoolClient, schoolAdmin, async (req, res) => {
    const { departmentId } = req.body || {};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.userId || '') ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(departmentId || '')) {
      return res.status(400).json({ error: 'Choose a valid staff account and department.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const conflicts = await client.query(
        `SELECT p.period_name
         FROM teacher_period_assignments a
         JOIN class_periods p ON p.school_id=a.school_id AND p.period_id=a.period_id
         WHERE a.school_id=$1 AND a.teacher_user_id=$2 AND p.department_id<>$3
         UNION ALL
         SELECT p.period_name
         FROM teacher_period_substitutions ts
         JOIN class_periods p ON p.school_id=ts.school_id AND p.period_id=ts.period_id
         WHERE ts.school_id=$1 AND ts.substitute_teacher_user_id=$2
           AND ts.status='ACTIVE' AND ts.end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
           AND p.department_id<>$3
         LIMIT 1`,
        [req.auth.schoolId, req.params.userId, departmentId]
      );
      if (conflicts.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: `Remove or reclassify the teacher's existing schedule "${conflicts.rows[0].period_name}" before changing the teacher's department.` });
      }
      const result = await client.query(
        `UPDATE school_users su SET department_id=$3
         FROM school_departments d
         WHERE su.school_id=$1 AND su.user_id=$2 AND su.role IN ('TEACHER','DEPARTMENT_HEAD')
           AND d.school_id=su.school_id AND d.department_id=$3 AND d.active=TRUE
         RETURNING su.user_id AS "userId", su.role, su.department_id AS "departmentId", d.department_name AS "departmentName"`,
        [req.auth.schoolId, req.params.userId, departmentId]
      );
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Staff account or active department was not found.' });
      }
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_CHANGE_STAFF_DEPARTMENT','school_user',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, req.params.userId, JSON.stringify({ departmentId })]
      );
      await client.query('COMMIT');
      return res.json({ user: result.rows[0] });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Staff department update failed:', err.message);
      return res.status(500).json({ error: 'Could not update staff department.' });
    } finally {
      client.release();
    }
  });

  app.patch('/api/periods/:periodId/department', authenticateSchoolClient, schoolAdmin, async (req, res) => {
    const { departmentId } = req.body || {};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.periodId || '') ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(departmentId || '')) {
      return res.status(400).json({ error: 'Choose a valid class schedule and department.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const target = await client.query(
        'SELECT 1 FROM school_departments WHERE school_id=$1 AND department_id=$2 AND active=TRUE',
        [req.auth.schoolId, departmentId]
      );
      if (!target.rowCount) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Choose an active department in this school.' });
      }
      const assignment = await client.query(
        'SELECT 1 FROM teacher_period_assignments WHERE school_id=$1 AND period_id=$2 LIMIT 1',
        [req.auth.schoolId, req.params.periodId]
      );
      const coverage = await client.query(
        "SELECT 1 FROM teacher_period_substitutions WHERE school_id=$1 AND period_id=$2 AND status='ACTIVE' AND end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date LIMIT 1",
        [req.auth.schoolId, req.params.periodId]
      );
      if (assignment.rowCount || coverage.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Remove the current teacher assignment and active cover before changing this schedule department.' });
      }
      const currentPeriod = await client.query(
        'SELECT period_id, department_id, subject_name, subject_id FROM class_periods WHERE school_id=$1 AND period_id=$2 AND active=TRUE FOR UPDATE',
        [req.auth.schoolId, req.params.periodId]
      );
      if (!currentPeriod.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Active class schedule not found.' });
      }
      const periodRow = currentPeriod.rows[0];
      let nextSubjectId = periodRow.subject_id || null;
      if (String(periodRow.department_id || '') !== String(departmentId)) {
        const destMatch = await client.query(
          `SELECT subject_id FROM school_subjects
           WHERE school_id=$1 AND department_id=$2 AND active=TRUE
             AND lower(btrim(subject_name))=lower(btrim($3))
           LIMIT 2`,
          [req.auth.schoolId, departmentId, String(periodRow.subject_name || '')]
        );
        nextSubjectId = destMatch.rowCount === 1 ? destMatch.rows[0].subject_id : null;
      }
      const changed = await client.query(
        'UPDATE class_periods SET department_id=$3, subject_id=$4 WHERE school_id=$1 AND period_id=$2 AND active=TRUE RETURNING period_id',
        [req.auth.schoolId, req.params.periodId, departmentId, nextSubjectId]
      );
      if (!changed.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Active class schedule not found.' });
      }
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_CHANGE_SCHEDULE_DEPARTMENT','class_period',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, req.params.periodId, JSON.stringify({ departmentId, subjectId: nextSubjectId })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, departmentId, subjectId: nextSubjectId });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Schedule department update failed:', err.message);
      return res.status(500).json({ error: 'Could not change schedule department.' });
    } finally {
      client.release();
    }
  });

  app.get('/api/admin/teacher-coverage', authenticateSchoolClient, departmentHead, async (req, res) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    const schoolDate = typeof req.query.date === 'string' ? req.query.date : today;
    if (!isSchoolDate(schoolDate)) return res.status(400).json({ error: 'Provide a valid school date (YYYY-MM-DD).' });
    try {
      const result = await pool.query(
        `SELECT p.period_id AS "periodId", p.period_name AS "periodName", p.grade_level AS "gradeLevel",
                p.section, COALESCE(sub.subject_name, p.subject_name) AS "subjectName",
                COALESCE(adj.classroom, p.classroom) AS classroom, p.department_id AS "departmentId",
                COALESCE(d.department_name, 'Unassigned') AS "departmentName",
                to_char(COALESCE(adj.start_time, p.start_time),'HH24:MI') AS "startTime",
                to_char(COALESCE(adj.end_time, p.end_time),'HH24:MI') AS "endTime",
                p.grace_minutes AS "graceMinutes", a.teacher_user_id AS "teacherUserId",
                teacher.display_name AS "teacherName", teacher.active AS "teacherActive",
                teacher.teacher_status AS "teacherStatus", teacher.leave_type AS "leaveType",
                to_char(teacher.leave_start_date,'YYYY-MM-DD') AS "leaveStartDate",
                to_char(teacher.expected_return_date,'YYYY-MM-DD') AS "expectedReturnDate",
                teacher.leave_auto_reactivate AS "leaveAutoReactivate",
                cover.substitution_id AS "substitutionId",
                COALESCE(adj.coverage_ack_status, pending_offer.offer_status) AS "coverageAckStatus",
                CASE WHEN ob_request.request_id IS NOT NULL THEN 'OB' WHEN leave_request.request_id IS NOT NULL THEN 'LEAVE' END AS "coverageSource",
                COALESCE(ob_request.request_id,leave_request.request_id) AS "coverageRequestId",
                COALESCE(ob_request.status,leave_request.status) AS "coverageRequestStatus",
                (($2::date+COALESCE(adj.end_time,p.end_time)) AT TIME ZONE 'Asia/Manila'<=NOW()) AS "isElapsed",
                COALESCE(adj_teacher.user_id, cover.substitute_teacher_user_id, pending_offer.substitute_user_id) AS "substituteTeacherUserId",
                COALESCE(adj_teacher.display_name, substitute.display_name, pending_offer.substitute_name) AS "substituteTeacherName",
                gate.event_id AS "effectiveTeacherTimeInId",
                CASE
                  WHEN a.teacher_user_id IS NULL AND adj_teacher.user_id IS NULL THEN 'NO_TEACHER'
                  WHEN adj_teacher.user_id IS NOT NULL AND adj.coverage_ack_status='PENDING' AND (($2::date+COALESCE(adj.end_time,p.end_time)) AT TIME ZONE 'Asia/Manila')>NOW() THEN 'AWAITING_ACCEPTANCE'
                  WHEN adj_teacher.user_id IS NULL AND cover.substitute_teacher_user_id IS NULL AND pending_offer.offer_status='PENDING' THEN 'AWAITING_ACCEPTANCE'
                  WHEN adj_teacher.user_id IS NULL AND cover.substitute_teacher_user_id IS NULL AND pending_offer.offer_status='PROVISIONAL_ACCEPTED' THEN 'AUTHORIZATION_PENDING'
                  WHEN COALESCE(adj_teacher.user_id, cover.substitute_teacher_user_id) IS NOT NULL
                       AND $2::date=(NOW() AT TIME ZONE 'Asia/Manila')::date
                       AND (NOW() AT TIME ZONE 'Asia/Manila')::time > COALESCE(adj.start_time, p.start_time) + make_interval(mins => p.grace_minutes)
                       AND gate.event_id IS NULL THEN 'COVERAGE_CHECK_IN_NOT_RECORDED'
                  WHEN COALESCE(adj_teacher.user_id, cover.substitute_teacher_user_id) IS NOT NULL THEN 'COVERED'
                  WHEN ob_request.coverage_status IN ('ELAPSED_DOCUMENTED','NO_COVERAGE_REQUIRED','RESCHEDULED','CANCELLED') THEN 'COVERAGE_DOCUMENTED'
                  WHEN COALESCE(ob_request.status,leave_request.status) IN ('PENDING_HEAD','PENDING_ADMIN','PENDING_EXTERNAL') THEN 'AUTHORIZATION_PENDING'
                  WHEN (
                    (teacher.teacher_status='ON_LEAVE' AND $2::date BETWEEN teacher.leave_start_date AND teacher.expected_return_date)
                    OR EXISTS(SELECT 1 FROM staff_form48_approved_leaves fl
                      WHERE fl.school_id=p.school_id AND fl.staff_user_id=a.teacher_user_id AND fl.revoked_at IS NULL
                        AND $2::date BETWEEN fl.start_date AND fl.end_date
                        AND (COALESCE(fl.leave_session,'FULL')='FULL'
                          OR (fl.session_start IS NOT NULL AND fl.session_end IS NOT NULL
                              AND COALESCE(adj.start_time, p.start_time) < fl.session_end
                              AND COALESCE(adj.end_time, p.end_time) > fl.session_start)))
                    OR EXISTS(SELECT 1 FROM staff_official_business_requests ob
                      WHERE ob.school_id=p.school_id AND ob.staff_user_id=a.teacher_user_id AND ob.status='APPROVED'
                        AND ob.starts_at < (($2::date + COALESCE(adj.end_time, p.end_time)) AT TIME ZONE 'Asia/Manila')
                        AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at, ob.completion_at) ELSE ob.ends_at END) > (($2::date + COALESCE(adj.start_time, p.start_time)) AT TIME ZONE 'Asia/Manila'))
                  ) THEN 'ON_LEAVE_UNCOVERED'
                  WHEN teacher.active=FALSE THEN 'TEACHER_INACTIVE'
                  WHEN $2::date > (NOW() AT TIME ZONE 'Asia/Manila')::date THEN 'SCHEDULED'
                  WHEN $2::date=(NOW() AT TIME ZONE 'Asia/Manila')::date
                       AND (NOW() AT TIME ZONE 'Asia/Manila')::time <= COALESCE(adj.start_time, p.start_time) + make_interval(mins => p.grace_minutes) THEN 'WAITING_FOR_START'
                  WHEN $2::date=(NOW() AT TIME ZONE 'Asia/Manila')::date AND gate.event_id IS NULL THEN 'CHECK_IN_NOT_RECORDED'
                  ELSE 'ASSIGNED'
                END AS "coverageStatus"
         FROM class_periods p
         LEFT JOIN school_departments d ON d.school_id=p.school_id AND d.department_id=p.department_id
         LEFT JOIN teacher_period_assignments a ON a.school_id=p.school_id AND a.period_id=p.period_id
         LEFT JOIN school_users teacher ON teacher.school_id=a.school_id AND teacher.user_id=a.teacher_user_id
         LEFT JOIN schedule_day_adjustments adj ON adj.school_id=p.school_id AND adj.period_id=p.period_id AND adj.school_date=$2::date
         LEFT JOIN school_subjects sub ON sub.school_id=adj.school_id AND sub.subject_id=adj.subject_id
         LEFT JOIN school_users adj_teacher ON adj_teacher.school_id=p.school_id AND adj_teacher.user_id=adj.teacher_user_id
           AND adj.adjustment_type IN ('SUBSTITUTE','REPLACE')
         LEFT JOIN LATERAL (
           SELECT ts.substitution_id, ts.substitute_teacher_user_id FROM teacher_period_substitutions ts
           WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.status='ACTIVE'
             AND $2::date BETWEEN ts.start_date AND ts.end_date
           ORDER BY ts.created_at DESC LIMIT 1
         ) cover ON TRUE
         LEFT JOIN school_users substitute ON substitute.school_id=p.school_id AND substitute.user_id=cover.substitute_teacher_user_id
         LEFT JOIN LATERAL (
           SELECT q.offer_id, q.substitute_user_id, su.display_name AS substitute_name, q.status AS offer_status
           FROM class_coverage_offers q
           JOIN school_users su ON su.school_id=q.school_id AND su.user_id=q.substitute_user_id
           WHERE q.school_id=p.school_id AND q.period_id=p.period_id AND q.class_date=$2::date
             AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED') AND (q.class_date+q.start_time) AT TIME ZONE 'Asia/Manila'>NOW()
           ORDER BY q.created_at DESC LIMIT 1
         ) pending_offer ON TRUE
         LEFT JOIN LATERAL (
           SELECT o.request_id,o.status,c.status AS coverage_status FROM staff_official_business_requests o
           LEFT JOIN staff_ob_class_coverage c ON c.school_id=o.school_id AND c.request_id=o.request_id AND c.period_id=p.period_id AND c.class_date=$2::date
           WHERE o.school_id=p.school_id AND o.staff_user_id=a.teacher_user_id AND o.status IN ('APPROVED','PENDING_HEAD','PENDING_ADMIN')
             AND o.starts_at < (($2::date+COALESCE(adj.end_time,p.end_time)) AT TIME ZONE 'Asia/Manila')
             AND (CASE WHEN o.completion_status='VERIFIED' THEN GREATEST(o.ends_at,o.completion_at) ELSE o.ends_at END) > (($2::date+COALESCE(adj.start_time,p.start_time)) AT TIME ZONE 'Asia/Manila')
           ORDER BY (o.status='APPROVED') DESC,o.request_id LIMIT 1
         ) ob_request ON TRUE
         LEFT JOIN LATERAL (
           SELECT r.request_id,r.status FROM staff_leave_requests r
           LEFT JOIN staff_form48_approved_leaves fl ON fl.school_id=r.school_id AND fl.leave_id=r.form48_leave_id AND fl.staff_user_id=r.staff_user_id AND fl.revoked_at IS NULL
           WHERE r.school_id=p.school_id AND r.staff_user_id=a.teacher_user_id AND r.status IN ('APPROVED','PENDING_HEAD','PENDING_ADMIN','PENDING_EXTERNAL')
             AND $2::date BETWEEN r.start_date AND r.end_date
             AND ((r.status='APPROVED' AND fl.leave_id IS NOT NULL AND $2::date BETWEEN fl.start_date AND fl.end_date
               AND (COALESCE(fl.leave_session,'FULL')='FULL' OR (fl.session_start IS NOT NULL AND fl.session_end IS NOT NULL
                 AND COALESCE(adj.start_time,p.start_time)<fl.session_end AND COALESCE(adj.end_time,p.end_time)>fl.session_start)))
               OR r.status<>'APPROVED')
           ORDER BY (r.status='APPROVED') DESC,r.request_id LIMIT 1
         ) leave_request ON TRUE
         LEFT JOIN LATERAL (
           SELECT event_id FROM (
             SELECT e.event_id, e.occurred_at FROM staff_attendance_events e
             WHERE e.school_id=p.school_id
               AND e.staff_user_id=COALESCE(adj_teacher.user_id, cover.substitute_teacher_user_id, a.teacher_user_id)
               AND e.school_date=$2::date AND e.event_kind='GATE_MOVEMENT' AND e.gate_direction='IN'
               AND e.verification_status='VERIFIED'
             UNION ALL
             SELECT t.event_id, t.occurred_at FROM teacher_gate_events t
             WHERE t.school_id=p.school_id
               AND t.teacher_user_id=COALESCE(adj_teacher.user_id, cover.substitute_teacher_user_id, a.teacher_user_id)
               AND t.school_date=$2::date AND t.event_type='TIME_IN'
           ) g ORDER BY g.occurred_at ASC LIMIT 1
         ) gate ON TRUE
         WHERE p.school_id=$1 AND p.active=TRUE
           AND COALESCE(adj.adjustment_type,'')<>'CANCEL'
           AND (p.effective_from IS NULL OR p.effective_from<=$2::date)
           AND (p.effective_to IS NULL OR p.effective_to>=$2::date)
           AND (
             NOT EXISTS(SELECT 1 FROM class_period_days any_d WHERE any_d.school_id=p.school_id AND any_d.period_id=p.period_id)
             OR EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $2::date)::int)
             OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce
               JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
               WHERE ce.school_id=p.school_id AND ce.calendar_date=$2::date AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id)
           )
           AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=$2::date
             AND (ce.exception_type='CLOSED' OR (ce.exception_type='CLASS_SUSPENSION' AND suspension_overlaps(ce.suspension_time,ce.resumption_time,COALESCE(adj.start_time, p.start_time),COALESCE(adj.end_time, p.end_time)))))
         ORDER BY d.department_name, p.grade_level, p.section, COALESCE(adj.start_time, p.start_time), p.period_name`,
        [req.auth.schoolId, schoolDate]
      );
      // The server derives each tab's scope from the authenticated Department Head.
      // Never accept a department ID or scope supplied by the browser for this split.
      const rows = result.rows.map(row => ({
        ...row,
        departmentScope: req.auth.departmentCode !== 'UNASSIGNED' &&
          String(row.departmentId || '') === String(req.auth.departmentId || '')
          ? 'MY_DEPARTMENT' : 'OTHER_DEPARTMENTS',
        coverageRequestId: req.auth.departmentCode !== 'UNASSIGNED' && String(row.departmentId || '') === String(req.auth.departmentId || '') ? row.coverageRequestId : null,
        effectiveTeacherName: row.substituteTeacherName || row.teacherName || null,
        effectiveTeacherUserId: row.substituteTeacherUserId || row.teacherUserId || null,
        checkInRecorded: Boolean(row.effectiveTeacherTimeInId)
      }));
      const countScope = scopedRows => ({
        totalSchedules: scopedRows.length,
        noTeacher: scopedRows.filter(row => row.coverageStatus === 'NO_TEACHER').length,
        onLeaveUncovered: scopedRows.filter(row => row.coverageStatus === 'ON_LEAVE_UNCOVERED').length,
        checkInNotRecorded: scopedRows.filter(row => ['CHECK_IN_NOT_RECORDED','COVERAGE_CHECK_IN_NOT_RECORDED'].includes(row.coverageStatus)).length,
        activeAlerts: scopedRows.filter(row => ['NO_TEACHER','ON_LEAVE_UNCOVERED','CHECK_IN_NOT_RECORDED','COVERAGE_CHECK_IN_NOT_RECORDED','TEACHER_INACTIVE','AWAITING_ACCEPTANCE'].includes(row.coverageStatus)).length
      });
      return res.json({
        schoolDate, isToday: schoolDate === today, coverage: rows,
        summary: {
          ...countScope(rows),
          covered: rows.filter(row => row.coverageStatus === 'COVERED').length,
          awaitingAcceptance: rows.filter(row => row.coverageStatus === 'AWAITING_ACCEPTANCE').length
        }
      });
    } catch (err) {
      console.error('Teacher coverage monitoring failed:', err.message);
      return res.status(500).json({ error: 'Could not load class coverage.' });
    }
  });
}

module.exports = { registerDepartmentRoutes };
