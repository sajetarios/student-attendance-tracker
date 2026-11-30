'use strict';
require('dotenv').config();

const express = require('express');
const { createPool } = require('./db');
const { createAsyncApp } = require('./async-app');
const { isUuid, isValidSchoolDate, timestampError, validateAttendanceEvent, isLateForPeriod, sameEvent } = require('./attendance-domain');
const { configureProxy, httpsRedirect, createRateLimiter } = require('./http-security');
const { STUDENT_PHOTO_ROOT, TEACHER_PHOTO_ROOT } = require('./storage-paths');
const { runMigrations } = require('./scripts/migrate');
const QRCode = require('qrcode');
const path = require('path');
const https = require('https');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { registerAuthRoutes } = require('./auth-routes');
const { hashPassword } = require('./auth-security');
const { createAuthMiddleware } = require('./auth-middleware');
const { registerParentRoutes } = require('./parent-routes');
const { registerStudentRoutes } = require('./student-routes');
const { registerCalendarRoutes } = require('./calendar-routes');
const { storePhoto } = require('./private-storage');

function createApplication({ pool = createPool() } = {}) {
const app = createAsyncApp(express);
app.locals.pool = pool;
app.disable('x-powered-by');
configureProxy(app);
app.use(httpsRedirect);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '2mb' }));

// Slow down password guessing per client address, on top of the per-account lockout.
const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, max: Number(process.env.LOGIN_RATE_LIMIT || 30),
  message: 'Too many sign-in attempts from this device. Please wait a few minutes and try again.'
});
app.use(['/api/auth/school/login', '/api/auth/student/login', '/api/auth/platform/login'], loginLimiter);
registerAuthRoutes(app, pool);
const { authenticateSchoolClient, requireSchoolRoles, requireSchoolPermission, requireTeacherDesignations, requireSchoolClient } = createAuthMiddleware(pool);
const requireSchoolAdmin = requireSchoolRoles('SCHOOL_ADMIN');
const requireSchoolAdminOrTeacher = requireSchoolRoles('SCHOOL_ADMIN', 'TEACHER');
const requireSchoolUser = requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER');
const requireSchoolAdminOrDepartmentHead = requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD');
const validText = value => typeof value === 'string' && value.trim().length > 0;
// Administrative schedule changes are infrequent. Serialize them within a school
// so conflict checks and their writes cannot race across app processes.
const lockSchoolSchedules = (client, schoolId) => client.query(
  'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`school-schedules:${schoolId}`]
);
registerParentRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles });
registerStudentRoutes(app, pool, { authenticateSchoolClient, requireSchoolAdmin });
const registerSf2Routes = require('./sf2-routes');
registerSf2Routes(app, pool, { authenticateSchoolClient, requireSchoolUser, requireSchoolAdmin, requireSchoolAdminOrDepartmentHead });
registerCalendarRoutes(app, pool, { authenticateSchoolClient, requireSchoolUser, requireSchoolAdmin });



// Teacher management is available only to the authenticated School Administrator.
// All reads/writes are scoped to req.auth.schoolId; callers cannot submit a school_id.
app.get('/api/teachers', authenticateSchoolClient, requireSchoolAdminOrDepartmentHead, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT su.user_id AS "userId", su.username,
              su.display_name AS "displayName", su.active,
              su.teacher_designations AS "teacherDesignations",
              (su.teacher_photo_path IS NOT NULL) AS "hasTeacherPhoto",
              COALESCE((SELECT json_agg(json_build_object('gradeLevel', ca.grade_level, 'section', ca.section) ORDER BY ca.grade_level, ca.section)
                        FROM class_adviser_assignments ca
                        WHERE ca.school_id=su.school_id AND ca.adviser_user_id=su.user_id), '[]'::json) AS "adviserSections",
              CASE
                WHEN UPPER(COALESCE(su.teacher_status, '')) = 'ON_LEAVE'
                  OR (su.active = FALSE AND su.leave_type IS NOT NULL
                      AND su.expected_return_date IS NOT NULL)
                  THEN 'ON_LEAVE'
                WHEN su.active = TRUE THEN 'ACTIVE'
                ELSE COALESCE(NULLIF(UPPER(su.teacher_status), ''), 'INACTIVE')
              END AS "teacherStatus",
              su.leave_type AS "leaveType",
              su.leave_start_date AS "leaveStartDate",
              su.expected_return_date AS "expectedReturnDate",
              su.leave_auto_reactivate AS "leaveAutoReactivate",
              su.created_at AS "createdAt", su.last_login_at AS "lastLoginAt",
              COALESCE(
                json_agg(json_build_object(
                  'periodId', p.period_id,
                  'periodName', p.period_name,
                  'subjectName', p.subject_name,
                  'gradeLevel', p.grade_level,
                  'section', p.section,
                  'startTime', to_char(p.start_time, 'HH24:MI'),
                  'endTime', to_char(p.end_time, 'HH24:MI')
                ) ORDER BY p.start_time)
                FILTER (WHERE p.period_id IS NOT NULL), '[]'::json
              ) AS "assignedPeriods"
       FROM school_users su
       LEFT JOIN teacher_period_assignments a
         ON a.school_id=su.school_id AND a.teacher_user_id=su.user_id
       LEFT JOIN class_periods p
         ON p.school_id=a.school_id AND p.period_id=a.period_id AND p.active=TRUE
       WHERE su.school_id=$1 AND su.role='TEACHER'
       GROUP BY su.user_id
       ORDER BY su.active DESC, su.display_name, su.username`,
      [req.auth.schoolId]
    );
    const substitutionResult = await pool.query(
      `SELECT ts.substitution_id AS "substitutionId", ts.period_id AS "periodId",
              ts.original_teacher_user_id AS "originalTeacherUserId",
              ts.substitute_teacher_user_id AS "substituteTeacherUserId",
              original.display_name AS "originalTeacherName",
              substitute.display_name AS "substituteTeacherName",
              p.period_name AS "periodName", p.subject_name AS "subjectName",
              p.grade_level AS "gradeLevel", p.section,
              to_char(ts.start_date, 'YYYY-MM-DD') AS "startDate",
              to_char(ts.end_date, 'YYYY-MM-DD') AS "endDate"
       FROM teacher_period_substitutions ts
       JOIN school_users original
         ON original.school_id=ts.school_id AND original.user_id=ts.original_teacher_user_id
       JOIN school_users substitute
         ON substitute.school_id=ts.school_id AND substitute.user_id=ts.substitute_teacher_user_id
       JOIN class_periods p
         ON p.school_id=ts.school_id AND p.period_id=ts.period_id
       WHERE ts.school_id=$1 AND ts.status='ACTIVE'
         AND ts.end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
       ORDER BY ts.start_date, p.start_time`,
      [req.auth.schoolId]
    );
    const teacherById = new Map(result.rows.map(teacher => {
      teacher.substitutionAssignments = [];
      return [String(teacher.userId), teacher];
    }));
    for (const sub of substitutionResult.rows) {
      const shared = {
        substitutionId: sub.substitutionId,
        periodId: sub.periodId,
        periodName: sub.periodName,
        subjectName: sub.subjectName,
        gradeLevel: sub.gradeLevel,
        section: sub.section,
        startDate: sub.startDate,
        endDate: sub.endDate,
        originalTeacherUserId: sub.originalTeacherUserId,
        substituteTeacherUserId: sub.substituteTeacherUserId,
        originalTeacherName: sub.originalTeacherName,
        substituteTeacherName: sub.substituteTeacherName
      };
      const originalRow = teacherById.get(String(sub.originalTeacherUserId));
      const substituteRow = teacherById.get(String(sub.substituteTeacherUserId));
      if (originalRow) originalRow.substitutionAssignments.push({ ...shared, relationship: 'ORIGINAL' });
      if (substituteRow) substituteRow.substitutionAssignments.push({ ...shared, relationship: 'SUBSTITUTE' });
    }
    return res.json({ teachers: result.rows });
  } catch (err) {
    console.error('Teacher list failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load teachers.' });
  }
});

// School account directory and creation. Parent accounts use the dedicated parent workflow.
app.get('/api/school-users', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT user_id AS "userId", username, display_name AS "displayName", role,
              teacher_designations AS "teacherDesignations", active,
              created_at AS "createdAt", last_login_at AS "lastLoginAt"
       FROM school_users
       WHERE school_id=$1 AND role <> 'PARENT'
       ORDER BY CASE role WHEN 'SCHOOL_ADMIN' THEN 1 WHEN 'DEPARTMENT_HEAD' THEN 2
                          WHEN 'TEACHER' THEN 3 WHEN 'GATE_KEEPER' THEN 4 ELSE 5 END,
                display_name, username`,
      [req.auth.schoolId]
    );
    return res.json({ users: result.rows });
  } catch (err) {
    console.error('School account list failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load school accounts.' });
  }
});

app.post('/api/school-users', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  const { username, displayName, password } = req.body || {};
  const role = String(req.body?.role || '').toUpperCase();
  const allowedRoles = ['TEACHER', 'DEPARTMENT_HEAD', 'GATE_KEEPER'];
  let designations = [];
  if (role === 'TEACHER') {
    const supplied = Array.isArray(req.body?.teacherDesignations) ? req.body.teacherDesignations : ['SUBJECT_TEACHER'];
    designations = [...new Set(supplied.map(value => String(value).toUpperCase()))];
    if (!designations.length || designations.some(value => !['CLASS_ADVISER', 'SUBJECT_TEACHER'].includes(value))) {
      return res.status(400).json({ error: 'Select Subject Teacher, Class Adviser, or both.' });
    }
  }
  if (!allowedRoles.includes(role) || !validText(username) || username.trim().length > 80 ||
      !validText(displayName) || displayName.trim().length > 160 ||
      typeof password !== 'string' || password.length < 12 || password.length > 256) {
    return res.status(400).json({ error: 'Provide a valid account role, username, display name, and password of at least 12 characters.' });
  }
  let passwordHash;
  try { passwordHash = await hashPassword(password); }
  catch (err) { return res.status(400).json({ error: err.message || 'Password does not meet requirements.' }); }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const created = await client.query(
      `INSERT INTO school_users (school_id, username, display_name, password_hash, role, teacher_designations, teacher_qr_token)
       VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $5='TEACHER' THEN gen_random_uuid() ELSE NULL END)
       RETURNING user_id AS "userId", username, display_name AS "displayName", role,
                 teacher_designations AS "teacherDesignations", active, created_at AS "createdAt"`,
      [req.auth.schoolId, username.trim(), displayName.trim(), passwordHash, role, designations]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_CREATE_ACCOUNT','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, created.rows[0].userId,
       JSON.stringify({ username: username.trim(), role, teacherDesignations: designations })]
    );
    await client.query('COMMIT');
    return res.status(201).json({ user: created.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already used by an account in this school.' });
    console.error('School account creation failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not create school account.' });
  } finally { client.release(); }
});

// Gate Keeper monitoring is available to the School Administrator only.
// This summary counts actual gate events recorded by each Gate Keeper, not login activity.
app.get('/api/admin/gatekeeper-monitoring', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT su.user_id AS "userId", su.username, su.display_name AS "displayName", su.active,
              COALESCE((SELECT COUNT(*)::int FROM attendance_events e
                        WHERE e.school_id=su.school_id AND e.recorded_by_user_id=su.user_id
                          AND e.attendance_scope='SCHOOL' AND e.sync_status='ACCEPTED'
                          AND e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date),0) AS "studentScansToday",
              COALESCE((SELECT COUNT(*)::int FROM teacher_gate_events tge
                        WHERE tge.school_id=su.school_id AND tge.recorded_by_user_id=su.user_id
                          AND tge.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date),0) AS "teacherPunchesToday",
              GREATEST(
                (SELECT MAX(e.received_at_server) FROM attendance_events e
                 WHERE e.school_id=su.school_id AND e.recorded_by_user_id=su.user_id AND e.attendance_scope='SCHOOL'),
                (SELECT MAX(tge.created_at) FROM teacher_gate_events tge
                 WHERE tge.school_id=su.school_id AND tge.recorded_by_user_id=su.user_id)
              ) AS "lastActivityAt"
       FROM school_users su
       WHERE su.school_id=$1 AND su.role='GATE_KEEPER'
       ORDER BY su.active DESC, su.display_name, su.username`,
      [req.auth.schoolId]
    );
    return res.json({ gateKeepers: result.rows, schoolDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()) });
  } catch (err) {
    console.error('Gate Keeper monitoring failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load Gate Keeper monitoring.' });
  }
});

// Read-only teacher gate attendance history for the School Administrator and Department Head.
app.get('/api/admin/teacher-gate-attendance', authenticateSchoolClient, requireSchoolAdminOrDepartmentHead, async (req, res) => {
  const requestedDate = typeof req.query.date === 'string' ? req.query.date : '';
  const schoolDate = requestedDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  if (!isValidSchoolDate(schoolDate)) return res.status(400).json({ error: 'Provide a valid school date (YYYY-MM-DD).' });
  try {
    const result = await pool.query(
      `SELECT tge.event_id AS "eventId", tge.teacher_user_id AS "teacherUserId",
              teacher.display_name AS "teacherName", teacher.username,
              tge.event_type AS "eventType", tge.school_date AS "schoolDate",
              tge.occurred_at AS "occurredAt", tge.photo_verified AS "photoVerified",
              gatekeeper.display_name AS "recordedBy"
       FROM teacher_gate_events tge
       JOIN school_users teacher ON teacher.school_id=tge.school_id AND teacher.user_id=tge.teacher_user_id
       JOIN school_users gatekeeper ON gatekeeper.school_id=tge.school_id AND gatekeeper.user_id=tge.recorded_by_user_id
       WHERE tge.school_id=$1 AND tge.school_date=$2::date
       ORDER BY tge.occurred_at DESC, teacher.display_name`,
      [req.auth.schoolId, schoolDate]
    );
    return res.json({ events: result.rows, schoolDate });
  } catch (err) {
    console.error('Teacher gate attendance list failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load teacher gate attendance.' });
  }
});

app.get('/api/class-adviser-assignments', authenticateSchoolClient,
  requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER'), async (req, res) => {
    try {
      const params = [req.auth.schoolId];
      let teacherFilter = '';
      if (req.auth.role === 'TEACHER') {
        params.push(req.auth.userId);
        teacherFilter = ' AND ca.adviser_user_id=$2';
      }
      const result = await pool.query(
        `SELECT ca.assignment_id AS "assignmentId", ca.adviser_user_id AS "adviserUserId",
                su.display_name AS "adviserName", ca.grade_level AS "gradeLevel", ca.section,
                ca.assigned_at AS "assignedAt"
         FROM class_adviser_assignments ca
         JOIN school_users su ON su.school_id=ca.school_id AND su.user_id=ca.adviser_user_id
         WHERE ca.school_id=$1${teacherFilter}
         ORDER BY ca.grade_level, ca.section`, params
      );
      return res.json({ assignments: result.rows });
    } catch (err) {
      console.error('Class adviser assignments load failed:', err.code || err.name);
      return res.status(500).json({ error: 'Could not load class adviser assignments.' });
    }
  });

app.post('/api/class-adviser-assignments', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  const { adviserUserId, gradeLevel, section } = req.body || {};
  if (!isUuid(adviserUserId) || !validText(gradeLevel) || gradeLevel.trim().length > 40 ||
      !validText(section) || section.trim().length > 100) {
    return res.status(400).json({ error: 'Select an active Class Adviser and provide a valid grade and section.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO class_adviser_assignments(school_id, adviser_user_id, grade_level, section, assigned_by)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(school_id,grade_level,section) DO UPDATE
       SET adviser_user_id=EXCLUDED.adviser_user_id, assigned_by=EXCLUDED.assigned_by, assigned_at=NOW()
       RETURNING assignment_id AS "assignmentId", adviser_user_id AS "adviserUserId",
                 grade_level AS "gradeLevel", section`,
      [req.auth.schoolId, adviserUserId, gradeLevel.trim(), section.trim(), req.auth.userId]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_ASSIGN_CLASS_ADVISER','class_adviser_assignment',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, result.rows[0].assignmentId,
       JSON.stringify({ adviserUserId, gradeLevel: gradeLevel.trim(), section: section.trim() })]
    );
    await client.query('COMMIT');
    return res.status(201).json({ assignment: result.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23514') return res.status(400).json({ error: 'Choose an active teacher with the Class Adviser designation.' });
    console.error('Class adviser assignment failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not assign the Class Adviser.' });
  } finally { client.release(); }
});

app.delete('/api/class-adviser-assignments/:assignmentId', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.assignmentId)) return res.status(400).json({ error: 'Invalid class adviser assignment ID.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `DELETE FROM class_adviser_assignments
       WHERE school_id=$1 AND assignment_id=$2
       RETURNING grade_level, section, adviser_user_id`, [req.auth.schoolId, req.params.assignmentId]
    );
    if (!result.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Class adviser assignment not found.' }); }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UNASSIGN_CLASS_ADVISER','class_adviser_assignment',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.assignmentId, JSON.stringify(result.rows[0])]
    );
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Class adviser unassignment failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not remove the Class Adviser assignment.' });
  } finally { client.release(); }
});

app.patch('/api/teachers/:userId/designations', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid teacher account ID.' });
  const incoming = req.body?.teacherDesignations;
  if (!Array.isArray(incoming)) return res.status(400).json({ error: 'Provide teacherDesignations as an array.' });
  const designations = [...new Set(incoming.map(value => String(value).toUpperCase()))];
  if (!designations.length || designations.some(value => !['CLASS_ADVISER', 'SUBJECT_TEACHER'].includes(value))) {
    return res.status(400).json({ error: 'Select Subject Teacher, Class Adviser, or both.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!designations.includes('CLASS_ADVISER')) {
      const assigned = await client.query(
        'SELECT 1 FROM class_adviser_assignments WHERE school_id=$1 AND adviser_user_id=$2 LIMIT 1',
        [req.auth.schoolId, req.params.userId]
      );
      if (assigned.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Remove this teacher\'s Class Adviser section assignments before removing the designation.' }); }
    }
    const updated = await client.query(
      `UPDATE school_users SET teacher_designations=$3, updated_at=NOW()
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER'
       RETURNING user_id AS "userId", teacher_designations AS "teacherDesignations"`,
      [req.auth.schoolId, req.params.userId, designations]
    );
    if (!updated.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Teacher account not found in this school.' }); }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UPDATE_TEACHER_DESIGNATIONS','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.userId, JSON.stringify({ teacherDesignations: designations })]
    );
    await client.query('COMMIT');
    return res.json({ teacher: updated.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23514') return res.status(409).json({ error: 'Remove or reassign the teacher’s schedules and advisory sections before removing a designation.' });
    console.error('Teacher designation update failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not update teacher designations.' });
  } finally { client.release(); }
});

app.post('/api/teachers', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  const { username, displayName, password } = req.body || {};
  const teacherDesignations = Array.isArray(req.body?.teacherDesignations) ? [...new Set(req.body.teacherDesignations.map(value => String(value).toUpperCase()))] : ['SUBJECT_TEACHER'];
  if (!teacherDesignations.length || teacherDesignations.some(value => !['CLASS_ADVISER', 'SUBJECT_TEACHER'].includes(value))) {
    return res.status(400).json({ error: 'Select Subject Teacher, Class Adviser, or both.' });
  }
  if (!validText(username) || username.trim().length > 80 ||
      !validText(displayName) || displayName.trim().length > 160 ||
      typeof password !== 'string' || password.length < 12 || password.length > 256) {
    return res.status(400).json({ error: 'Provide a username (1–80 characters), display name (1–160 characters), and password (12–256 characters).' });
  }
  let passwordHash;
  try {
    passwordHash = await hashPassword(password);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Password does not meet requirements.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const created = await client.query(
      `INSERT INTO school_users (school_id, username, display_name, password_hash, role, teacher_designations, teacher_qr_token)
       VALUES ($1,$2,$3,$4,'TEACHER',$5,gen_random_uuid())
       RETURNING user_id AS "userId", username, display_name AS "displayName", teacher_designations AS "teacherDesignations", active, created_at AS "createdAt"`,
      [req.auth.schoolId, username.trim(), displayName.trim(), passwordHash, teacherDesignations]
    );
    const teacher = created.rows[0];
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_CREATE_TEACHER','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, teacher.userId,
       JSON.stringify({ username: teacher.username, role: 'TEACHER' })]
    );
    await client.query('COMMIT');
    return res.status(201).json({ teacher });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already used by an account in this school.' });
    console.error('Teacher creation failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not create teacher account.' });
  } finally {
    client.release();
  }
});

app.patch('/api/teachers/:userId', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid teacher account ID.' });
  const { active, displayName } = req.body || {};
  if ((active === undefined && displayName === undefined) ||
      (active !== undefined && typeof active !== 'boolean') ||
      (displayName !== undefined && (!validText(displayName) || displayName.trim().length > 160))) {
    return res.status(400).json({ error: 'Provide a valid active value or display name.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE school_users
       SET active=COALESCE($3,active),
           teacher_status=CASE
             WHEN $3 IS FALSE THEN 'INACTIVE'
             WHEN $3 IS TRUE THEN 'ACTIVE'
             ELSE teacher_status
           END,
           leave_type=CASE WHEN $3 IS NOT NULL THEN NULL ELSE leave_type END,
           leave_start_date=CASE WHEN $3 IS NOT NULL THEN NULL ELSE leave_start_date END,
           expected_return_date=CASE WHEN $3 IS NOT NULL THEN NULL ELSE expected_return_date END,
           leave_auto_reactivate=CASE WHEN $3 IS NOT NULL THEN TRUE ELSE leave_auto_reactivate END,
           display_name=COALESCE($4,display_name),
           updated_at=NOW(),
           session_version=CASE WHEN $3 IS FALSE THEN session_version+1 ELSE session_version END
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER'
       RETURNING user_id AS "userId", username, display_name AS "displayName",
                 active, teacher_status AS "teacherStatus"`,
      [req.auth.schoolId, req.params.userId,
       typeof active === 'boolean' ? active : null,
       typeof displayName === 'string' ? displayName.trim() : null]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher account not found in this school.' });
    }
    if (active === false) {
      await client.query(
        `UPDATE user_sessions SET revoked_at=NOW()
         WHERE principal_type='SCHOOL' AND school_id=$1 AND school_user_id=$2 AND revoked_at IS NULL`,
        [req.auth.schoolId, req.params.userId]
      );
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UPDATE_TEACHER','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.userId,
       JSON.stringify({ active: typeof active === 'boolean' ? active : undefined,
                        displayName: typeof displayName === 'string' ? displayName.trim() : undefined })]
    );
    await client.query('COMMIT');
    return res.json({ teacher: updated.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Teacher update failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not update teacher account.' });
  } finally {
    client.release();
  }
});


// Put a teacher on temporary leave without deleting their account or schedule assignments.
app.post('/api/teachers/:userId/leave', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid teacher account ID.' });
  const { leaveType, startDate, expectedReturnDate, autoReactivate = true } = req.body || {};
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  const allowedTypes = ['MATERNITY', 'SICK', 'VACATION', 'PERSONAL', 'OTHER'];
  if (!allowedTypes.includes(leaveType) || !validDate(startDate) ||
      !validDate(expectedReturnDate) || expectedReturnDate < startDate ||
      typeof autoReactivate !== 'boolean') {
    return res.status(400).json({ error: 'Provide a valid leave type, start date, expected return date, and automatic return preference.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE school_users
       SET active=FALSE, teacher_status='ON_LEAVE', leave_type=$3,
           leave_start_date=$4::date, expected_return_date=$5::date,
           leave_auto_reactivate=$6, session_version=session_version+1, updated_at=NOW()
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER'
       RETURNING user_id AS "userId", username, display_name AS "displayName",
                 active, teacher_status AS "teacherStatus", leave_type AS "leaveType",
                 leave_start_date AS "leaveStartDate", expected_return_date AS "expectedReturnDate",
                 leave_auto_reactivate AS "leaveAutoReactivate"`,
      [req.auth.schoolId, req.params.userId, leaveType, startDate, expectedReturnDate, autoReactivate]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher account not found in this school.' });
    }
    await client.query(
      `UPDATE user_sessions SET revoked_at=NOW()
       WHERE principal_type='SCHOOL' AND school_id=$1 AND school_user_id=$2 AND revoked_at IS NULL`,
      [req.auth.schoolId, req.params.userId]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_PLACE_TEACHER_ON_LEAVE','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.userId,
       JSON.stringify({ leaveType, startDate, expectedReturnDate, autoReactivate })]
    );
    await client.query('COMMIT');
    return res.json({ teacher: result.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Teacher leave update failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not place teacher on leave.' });
  } finally {
    client.release();
  }
});

// Manual early/late return from leave, or manual reactivation of an inactive teacher.
app.post('/api/teachers/:userId/return', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid teacher account ID.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE school_users
       SET active=TRUE, teacher_status='ACTIVE', leave_type=NULL,
           leave_start_date=NULL, expected_return_date=NULL,
           leave_auto_reactivate=TRUE, updated_at=NOW()
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER'
       RETURNING user_id AS "userId", username, display_name AS "displayName",
                 active, teacher_status AS "teacherStatus"`,
      [req.auth.schoolId, req.params.userId]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher account not found in this school.' });
    }
    const endedCovers = await client.query(
      `UPDATE teacher_period_substitutions
       SET status='CANCELLED', cancelled_at=NOW(), updated_at=NOW()
       WHERE school_id=$1 AND original_teacher_user_id=$2 AND status='ACTIVE'
       RETURNING substitution_id, period_id, substitute_teacher_user_id`,
      [req.auth.schoolId, req.params.userId]
    );
    for (const cover of endedCovers.rows) {
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_END_COVER_ON_TEACHER_RETURN','teacher_period_substitution',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, cover.substitution_id,
         JSON.stringify({ periodId: cover.period_id, substituteTeacherUserId: cover.substitute_teacher_user_id, reason: 'Original teacher returned' })]
      );
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_RETURN_TEACHER','school_user',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.userId,
       JSON.stringify({ endedTemporaryCovers: endedCovers.rowCount })]
    );
    await client.query('COMMIT');
    return res.json({ teacher: result.rows[0], endedTemporaryCovers: endedCovers.rowCount });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Teacher return failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not reactivate teacher account.' });
  } finally {
    client.release();
  }
});

// Create a date-limited substitute cover. The original teacher's permanent assignment is never changed.
app.post('/api/teachers/:userId/substitutions', authenticateSchoolClient, requireSchoolAdminOrDepartmentHead, async (req, res) => {
  if (!isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid original teacher account ID.' });
  const { substituteTeacherUserId, periodId, startDate, endDate } = req.body || {};
  if (!isUuid(substituteTeacherUserId) || !isUuid(periodId) ||
      !isValidSchoolDate(startDate) || !isValidSchoolDate(endDate) || endDate < startDate ||
      String(req.params.userId).toLowerCase() === String(substituteTeacherUserId).toLowerCase()) {
    return res.status(400).json({ error: 'Select a substitute teacher, class schedule, and valid coverage dates.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockSchoolSchedules(client, req.auth.schoolId);
    const original = await client.query(
      `SELECT user_id, display_name, teacher_status, active,
              to_char(leave_start_date, 'YYYY-MM-DD') AS leave_start_date,
              to_char(expected_return_date, 'YYYY-MM-DD') AS expected_return_date,
              leave_auto_reactivate
       FROM school_users
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER'
       FOR UPDATE`,
      [req.auth.schoolId, req.params.userId]
    );
    if (!original.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Original teacher was not found in this school.' });
    }
    const absent = original.rows[0];
    if (absent.active || absent.teacher_status !== 'ON_LEAVE' ||
        !absent.leave_start_date || !absent.expected_return_date ||
        startDate < absent.leave_start_date || endDate > absent.expected_return_date ||
        (absent.leave_auto_reactivate && endDate >= absent.expected_return_date)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Coverage dates must fall within this teacher’s saved leave period.' });
    }
    const permanentAssignment = await client.query(
      `SELECT 1 FROM teacher_period_assignments
       WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3`,
      [req.auth.schoolId, req.params.userId, periodId]
    );
    if (!permanentAssignment.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'The selected class schedule is not permanently assigned to the teacher on leave.' });
    }
    const substitute = await client.query(
      `SELECT user_id, username, display_name FROM school_users
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER' AND active=TRUE
         AND COALESCE(teacher_status, 'ACTIVE')='ACTIVE'
         AND 'SUBJECT_TEACHER'=ANY(teacher_designations)
       FOR UPDATE`,
      [req.auth.schoolId, substituteTeacherUserId]
    );
    if (!substitute.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'The substitute must be an active teacher in this school.' });
    }
    const period = await client.query(
      `SELECT period_id, period_name, subject_name, grade_level, section, start_time, end_time
       FROM class_periods WHERE school_id=$1 AND period_id=$2 AND active=TRUE`,
      [req.auth.schoolId, periodId]
    );
    if (!period.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'The selected class schedule is not active.' });
    }
    const alreadyPermanent = await client.query(
      `SELECT 1 FROM teacher_period_assignments
       WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3`,
      [req.auth.schoolId, substituteTeacherUserId, periodId]
    );
    if (alreadyPermanent.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This teacher already has a permanent assignment to that class schedule.' });
    }
    const overlap = await client.query(
      `SELECT 1 WHERE EXISTS (SELECT 1
       FROM teacher_period_substitutions existing
       JOIN class_periods existing_period
         ON existing_period.school_id=existing.school_id AND existing_period.period_id=existing.period_id
       WHERE existing.school_id=$1 AND existing.status='ACTIVE'
         AND daterange(existing.start_date, existing.end_date, '[]') && daterange($4::date, $5::date, '[]')
         AND (
           (existing.period_id=$3 AND existing.original_teacher_user_id=$2)
           OR (existing.substitute_teacher_user_id=$6
               AND existing_period.start_time < $8::time AND $7::time < existing_period.end_time)
         )
       ) OR EXISTS (
             SELECT 1 FROM teacher_period_assignments permanent
             JOIN class_periods permanent_period
               ON permanent_period.school_id=permanent.school_id AND permanent_period.period_id=permanent.period_id
             WHERE permanent.school_id=$1 AND permanent.teacher_user_id=$6
               AND permanent.period_id <> $3 AND permanent_period.active=TRUE
               AND permanent_period.start_time < $8::time AND $7::time < permanent_period.end_time
           )`,
      [req.auth.schoolId, req.params.userId, periodId, startDate, endDate,
       substituteTeacherUserId, period.rows[0].start_time, period.rows[0].end_time]
    );
    if (overlap.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'The selected teacher or class already has an overlapping permanent or substitute assignment.' });
    }
    const inserted = await client.query(
      `INSERT INTO teacher_period_substitutions
         (school_id, period_id, original_teacher_user_id, substitute_teacher_user_id,
          start_date, end_date, created_by_user_id)
       VALUES($1,$2,$3,$4,$5::date,$6::date,$7)
       RETURNING substitution_id AS "substitutionId",
                 to_char(start_date,'YYYY-MM-DD') AS "startDate",
                 to_char(end_date,'YYYY-MM-DD') AS "endDate"`,
      [req.auth.schoolId, periodId, req.params.userId, substituteTeacherUserId,
       startDate, endDate, req.auth.userId]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_OR_DEPARTMENT_HEAD_ASSIGN_TEMPORARY_SUBSTITUTE','teacher_period_substitution',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, inserted.rows[0].substitutionId,
       JSON.stringify({ originalTeacher: absent.display_name,
         substituteTeacher: substitute.rows[0].display_name,
         periodName: period.rows[0].period_name, startDate, endDate })]
    );
    await client.query('COMMIT');
    return res.status(201).json({
      ok: true,
      substitution: {
        ...inserted.rows[0], periodId,
        periodName: period.rows[0].period_name,
        substituteTeacherName: substitute.rows[0].display_name
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Temporary teacher substitution failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not assign the temporary substitute.' });
  } finally {
    client.release();
  }
});

// Cancel future/current coverage while retaining the audit record and the original assignment.
app.delete('/api/teacher-substitutions/:substitutionId', authenticateSchoolClient, requireSchoolAdminOrDepartmentHead, async (req, res) => {
  if (!isUuid(req.params.substitutionId)) return res.status(400).json({ error: 'Invalid substitution ID.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockSchoolSchedules(client, req.auth.schoolId);
    const cancelled = await client.query(
      `UPDATE teacher_period_substitutions
       SET status='CANCELLED', cancelled_at=NOW(), updated_at=NOW()
       WHERE school_id=$1 AND substitution_id=$2 AND status='ACTIVE'
       RETURNING substitution_id, period_id, original_teacher_user_id, substitute_teacher_user_id,
                 to_char(start_date,'YYYY-MM-DD') AS start_date,
                 to_char(end_date,'YYYY-MM-DD') AS end_date`,
      [req.auth.schoolId, req.params.substitutionId]
    );
    if (!cancelled.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active substitute assignment was not found.' });
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_OR_DEPARTMENT_HEAD_CANCEL_TEMPORARY_SUBSTITUTE','teacher_period_substitution',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.substitutionId,
       JSON.stringify({ periodId: cancelled.rows[0].period_id,
         startDate: cancelled.rows[0].start_date, endDate: cancelled.rows[0].end_date })]
    );
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Temporary substitute cancellation failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not cancel the substitute assignment.' });
  } finally {
    client.release();
  }
});

app.post('/api/periods/:periodId/assignments', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  const { teacherUserId } = req.body || {};
  if (!isUuid(req.params.periodId) || !isUuid(teacherUserId)) {
    return res.status(400).json({ error: 'A valid schedule ID and teacher account ID are required.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockSchoolSchedules(client, req.auth.schoolId);
    const period = await client.query(
      `SELECT period_id, period_name, start_time, end_time FROM class_periods
       WHERE school_id=$1 AND period_id=$2 AND active=TRUE FOR UPDATE`,
      [req.auth.schoolId, req.params.periodId]
    );
    if (!period.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active class schedule not found in this school.' });
    }
    const teacher = await client.query(
      `SELECT user_id, username, display_name FROM school_users
       WHERE school_id=$1 AND user_id=$2 AND role='TEACHER' AND active=TRUE
         AND 'SUBJECT_TEACHER'=ANY(teacher_designations) FOR UPDATE`,
      [req.auth.schoolId, teacherUserId]
    );
    if (!teacher.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active teacher account not found in this school.' });
    }
    // A class schedule has one permanent owner. Use the temporary-substitute workflow
    // when the permanent teacher is away; never create a second permanent owner.
    const existingOwner = await client.query(
      `SELECT su.display_name
       FROM teacher_period_assignments a
       JOIN school_users su ON su.school_id=a.school_id AND su.user_id=a.teacher_user_id
       WHERE a.school_id=$1 AND a.period_id=$2 AND a.teacher_user_id<>$3
       LIMIT 1`,
      [req.auth.schoolId, req.params.periodId, teacherUserId]
    );
    if (existingOwner.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `This schedule already has a permanent teacher (${existingOwner.rows[0].display_name}). Use temporary substitute coverage from that teacher’s On Leave row instead.`
      });
    }
    const overlapping = await client.query(
      `SELECT 1 WHERE EXISTS (
         SELECT 1 FROM teacher_period_assignments a
         JOIN class_periods p ON p.school_id=a.school_id AND p.period_id=a.period_id
         WHERE a.school_id=$1 AND a.teacher_user_id=$2 AND a.period_id<>$3 AND p.active=TRUE
           AND p.start_time < $5::time AND $4::time < p.end_time
       ) OR EXISTS (
         SELECT 1 FROM teacher_period_substitutions s
         JOIN class_periods p ON p.school_id=s.school_id AND p.period_id=s.period_id
         WHERE s.school_id=$1 AND s.substitute_teacher_user_id=$2 AND s.status='ACTIVE'
           AND s.end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date AND p.active=TRUE
           AND p.start_time < $5::time AND $4::time < p.end_time
       )`,
      [req.auth.schoolId, teacherUserId, req.params.periodId, period.rows[0].start_time, period.rows[0].end_time]
    );
    if (overlapping.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This teacher already has an overlapping permanent or substitute assignment.' });
    }
    const assignment = await client.query(
      `INSERT INTO teacher_period_assignments(school_id, teacher_user_id, period_id)
       VALUES($1,$2,$3)
       ON CONFLICT(school_id,teacher_user_id,period_id) DO NOTHING
       RETURNING assignment_id`,
      [req.auth.schoolId, teacherUserId, req.params.periodId]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_ASSIGN_TEACHER_PERIOD','teacher_period_assignment',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, `${teacherUserId}:${req.params.periodId}`,
       JSON.stringify({ teacherUsername: teacher.rows[0].username, periodName: period.rows[0].period_name })]
    );
    await client.query('COMMIT');
    return res.status(201).json({
      ok: true,
      alreadyAssigned: assignment.rowCount === 0,
      teacher: { userId: teacher.rows[0].user_id, username: teacher.rows[0].username, displayName: teacher.rows[0].display_name },
      period: { periodId: period.rows[0].period_id, periodName: period.rows[0].period_name }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Teacher schedule assignment failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not assign teacher to schedule.' });
  } finally {
    client.release();
  }
});

app.delete('/api/periods/:periodId/assignments/:teacherUserId', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  if (!isUuid(req.params.periodId) || !isUuid(req.params.teacherUserId)) {
    return res.status(400).json({ error: 'Invalid schedule or teacher account ID.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockSchoolSchedules(client, req.auth.schoolId);
    const activeCover = await client.query(
      `SELECT 1 FROM teacher_period_substitutions
       WHERE school_id=$1 AND period_id=$2 AND original_teacher_user_id=$3
         AND status='ACTIVE' AND end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
       LIMIT 1`,
      [req.auth.schoolId, req.params.periodId, req.params.teacherUserId]
    );
    if (activeCover.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This permanent assignment has temporary coverage. End the substitute cover before removing the original assignment.' });
    }
    const removed = await client.query(
      `DELETE FROM teacher_period_assignments a
       USING class_periods p, school_users su
       WHERE a.school_id=$1 AND a.period_id=$2 AND a.teacher_user_id=$3
         AND p.school_id=a.school_id AND p.period_id=a.period_id
         AND su.school_id=a.school_id AND su.user_id=a.teacher_user_id AND su.role='TEACHER'
       RETURNING a.assignment_id`,
      [req.auth.schoolId, req.params.periodId, req.params.teacherUserId]
    );
    if (!removed.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher assignment not found in this school.' });
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UNASSIGN_TEACHER_PERIOD','teacher_period_assignment',$3,'{}'::jsonb)`,
      [req.auth.schoolId, req.auth.userId, `${req.params.teacherUserId}:${req.params.periodId}`]
    );
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Teacher schedule unassignment failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not remove teacher assignment.' });
  } finally {
    client.release();
  }
});

const TEACHER_STUDENT_SCOPE = `
  (
    EXISTS (
      SELECT 1
      FROM teacher_period_assignments a
      JOIN class_periods p
        ON p.school_id = a.school_id AND p.period_id = a.period_id AND p.active = TRUE
      WHERE a.school_id = s.school_id
        AND a.teacher_user_id = $2
        AND p.grade_level = s.grade_level
        AND (p.section IS NULL OR p.section = s.section)
    )
    OR EXISTS (
      SELECT 1
      FROM class_adviser_assignments ca
      WHERE ca.school_id=s.school_id
        AND ca.adviser_user_id=$2
        AND ca.grade_level=s.grade_level
        AND ca.section=s.section
    )
    OR EXISTS (
      SELECT 1
      FROM teacher_period_substitutions ts
      JOIN class_periods sp
        ON sp.school_id=ts.school_id AND sp.period_id=ts.period_id AND sp.active=TRUE
      WHERE ts.school_id=s.school_id
        AND ts.substitute_teacher_user_id=$2
        AND ts.status='ACTIVE'
        AND (NOW() AT TIME ZONE 'Asia/Manila')::date BETWEEN ts.start_date AND ts.end_date
        AND sp.grade_level=s.grade_level
        AND (sp.section IS NULL OR sp.section=s.section)
    )
  )`;

async function isTeacherAssigned(client, schoolId, teacherId, periodId, schoolDate, occurredAt) {
  const result = await client.query(
    `SELECT 1
     WHERE EXISTS (
       SELECT 1 FROM teacher_period_assignments
       WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3
     )
     OR EXISTS (
       SELECT 1 FROM teacher_period_substitutions ts
       WHERE ts.school_id=$1 AND ts.substitute_teacher_user_id=$2 AND ts.period_id=$3
         AND $4::date BETWEEN ts.start_date AND ts.end_date
         AND (
           ts.status='ACTIVE'
           OR (ts.status='CANCELLED' AND ts.cancelled_at IS NOT NULL AND $5::timestamptz <= ts.cancelled_at)
         )
     )`,
    [schoolId, teacherId, periodId, schoolDate, occurredAt]
  );
  return result.rowCount > 0;
}

app.get('/health', async (_req, res) => {
  if (app.locals.stopping) return res.status(503).json({ status: 'stopping' });
  let database = 'up';
  try { await pool.query('SELECT 1'); } catch { database = 'down'; }
  return res.status(database === 'up' ? 200 : 503).json({
    ok: database === 'up', database, service: 'school-attendance-api',
    build: require('./package.json').version, security: 'session-and-school-device-auth'
  });
});

// Grade-to-section options for student registration. Sections are derived from active class schedules.
app.get('/api/client-context', authenticateSchoolClient, requireSchoolClient, (req, res) => {
  return res.json({ schoolId: req.auth.schoolId, schoolName: req.auth.schoolName,
    principalId: req.auth.userId || req.auth.deviceId, role: req.auth.role || 'DEVICE',
    ...(req.auth.deviceId ? { deviceId: req.auth.deviceId } : {}) });
});

app.get('/api/sections', authenticateSchoolClient, requireSchoolUser, async (req, res) => {
  const gradeLevel = typeof req.query.gradeLevel === 'string' ? req.query.gradeLevel.trim() : '';
  if (!gradeLevel || gradeLevel.length > 40) return res.status(400).json({ error: 'Select a valid grade level.' });
  try {
    const params = [req.auth.schoolId, gradeLevel];
    let teacherSections = '';
    if (req.auth.role === 'TEACHER') {
      params.push(req.auth.userId);
      teacherSections = `
        SELECT TRIM(p.section) AS section
        FROM class_periods p
        WHERE p.school_id=$1 AND p.grade_level=$2 AND p.active=TRUE
          AND p.section IS NOT NULL AND TRIM(p.section) <> ''
          AND (
            EXISTS (SELECT 1 FROM teacher_period_assignments a
                    WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$3)
            OR EXISTS (SELECT 1 FROM teacher_period_substitutions ts
                       WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id
                         AND ts.substitute_teacher_user_id=$3 AND ts.status='ACTIVE'
                         AND (NOW() AT TIME ZONE 'Asia/Manila')::date BETWEEN ts.start_date AND ts.end_date)
          )
        UNION
        SELECT ca.section
        FROM class_adviser_assignments ca
        WHERE ca.school_id=$1 AND ca.grade_level=$2 AND ca.adviser_user_id=$3`;
    } else {
      teacherSections = `SELECT TRIM(p.section) AS section FROM class_periods p
        WHERE p.school_id=$1 AND p.grade_level=$2 AND p.active=TRUE
          AND p.section IS NOT NULL AND TRIM(p.section) <> ''`;
    }
    const result = await pool.query(`SELECT DISTINCT section FROM (${teacherSections}) available_sections ORDER BY section`, params);
    return res.json({ sections: result.rows.map(row => row.section) });
  } catch (err) {
    console.error('Section options failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load sections.' });
  }
});
// Gate Keeper lookup resolves only the QR token presented at the entrance; it never downloads the full learner roster.
app.post('/api/gate/lookup', authenticateSchoolClient, requireSchoolRoles('GATE_KEEPER'), async (req, res) => {
  const qrToken = String(req.body?.qrToken || '').trim();
  if (!isUuid(qrToken)) return res.status(400).json({ error: 'A valid student QR token is required.' });
  try {
    const result = await pool.query(
      `SELECT student_id AS "studentId", full_name AS "fullName",
              grade_level AS "gradeLevel", section, qr_token AS "qrToken",
              (photo_path IS NOT NULL) AS "hasPhoto"
       FROM students WHERE school_id=$1 AND qr_token=$2 AND active=TRUE LIMIT 1`,
      [req.auth.schoolId, qrToken]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'QR code not found or learner is inactive.' });
    const student = result.rows[0];
    if (!student.hasPhoto) return res.status(409).json({ error: 'No registered learner photo is available. Ask the School Administrator to upload a photo before recording gate attendance.' });
    return res.json({ student: {
      studentId: student.studentId, fullName: student.fullName,
      gradeLevel: student.gradeLevel, section: student.section,
      qrToken: student.qrToken,
      photoUrl: `/api/gate/photo/${encodeURIComponent(qrToken)}`
    }});
  } catch (err) {
    console.error('Gate QR lookup failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not verify this student QR code.' });
  }
});

app.get('/api/gate/photo/:qrToken', authenticateSchoolClient, requireSchoolRoles('GATE_KEEPER'), async (req, res) => {
  const qrToken = String(req.params.qrToken || '').trim();
  if (!isUuid(qrToken)) return res.status(404).end();
  try {
    const result = await pool.query(
      `SELECT photo_path FROM students
       WHERE school_id=$1 AND qr_token=$2 AND active=TRUE`,
      [req.auth.schoolId, qrToken]
    );
    if (!result.rowCount || !result.rows[0].photo_path) return res.status(404).end();
    const relative = result.rows[0].photo_path;
    const absolute = path.resolve(STUDENT_PHOTO_ROOT, relative);
    if (!absolute.startsWith(STUDENT_PHOTO_ROOT + path.sep)) return res.status(404).end();
    await fsp.access(absolute, fs.constants.R_OK);
    const ext = path.extname(absolute).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : null;
    if (!mime) return res.status(404).end();
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('Content-Disposition', 'inline');
    return fs.createReadStream(absolute).on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); }).pipe(res);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Gate photo retrieval failed:', err.code || err.name);
    return res.status(404).end();
  }
});

// Gate Keeper teacher lookup is token-based; it never exposes a downloadable staff roster.
app.post('/api/gate/teacher-lookup', authenticateSchoolClient, requireSchoolRoles('GATE_KEEPER'), async (req, res) => {
  const qrToken = String(req.body?.qrToken || '').trim();
  if (!isUuid(qrToken)) return res.status(400).json({ error: 'A valid teacher QR token is required.' });
  try {
    const result = await pool.query(
      `SELECT user_id AS "userId", username, display_name AS "fullName",
              teacher_designations AS "teacherDesignations", teacher_status AS "teacherStatus",
              (teacher_photo_path IS NOT NULL) AS "hasPhoto"
       FROM school_users
       WHERE school_id=$1 AND teacher_qr_token=$2 AND role='TEACHER' AND active=TRUE LIMIT 1`,
      [req.auth.schoolId, qrToken]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Teacher QR code not found or account is inactive.' });
    const teacher = result.rows[0];
    if (!teacher.hasPhoto) return res.status(409).json({ error: 'No registered teacher photo is available. Ask the School Administrator to upload a photo before recording teacher gate attendance.' });
    return res.json({ teacher: {
      userId: teacher.userId, username: teacher.username, fullName: teacher.fullName,
      teacherDesignations: teacher.teacherDesignations || [], teacherStatus: teacher.teacherStatus,
      photoUrl: `/api/gate/teacher/photo/${encodeURIComponent(qrToken)}`
    }});
  } catch (err) {
    console.error('Gate teacher QR lookup failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not verify this teacher QR code.' });
  }
});

app.get('/api/gate/teacher/photo/:qrToken', authenticateSchoolClient, requireSchoolRoles('GATE_KEEPER'), async (req, res) => {
  const qrToken = String(req.params.qrToken || '').trim();
  if (!isUuid(qrToken)) return res.status(404).end();
  try {
    const result = await pool.query(
      `SELECT teacher_photo_path FROM school_users
       WHERE school_id=$1 AND teacher_qr_token=$2 AND role='TEACHER' AND active=TRUE`,
      [req.auth.schoolId, qrToken]
    );
    if (!result.rowCount || !result.rows[0].teacher_photo_path) return res.status(404).end();
    const absolute = path.resolve(TEACHER_PHOTO_ROOT, result.rows[0].teacher_photo_path);
    if (!absolute.startsWith(TEACHER_PHOTO_ROOT + path.sep)) return res.status(404).end();
    await fsp.access(absolute, fs.constants.R_OK);
    const ext = path.extname(absolute).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : null;
    if (!mime) return res.status(404).end();
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('Content-Disposition', 'inline');
    return fs.createReadStream(absolute).on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); }).pipe(res);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Teacher gate photo retrieval failed:', err.code || err.name);
    return res.status(404).end();
  }
});

app.post('/api/gate/teacher-events', authenticateSchoolClient, requireSchoolRoles('GATE_KEEPER'), async (req, res) => {
  const teacherUserId = String(req.body?.teacherUserId || '').trim().toLowerCase();
  const eventType = String(req.body?.eventType || '').toUpperCase();
  const occurredAt = req.body?.occurredAt;
  const schoolDate = req.body?.schoolDate;
  const eventId = String(req.body?.eventId || crypto.randomUUID()).toLowerCase();
  if (!isUuid(teacherUserId) || !isUuid(eventId) || !['TIME_IN', 'TIME_OUT'].includes(eventType) || req.body?.photoVerified !== true) {
    return res.status(400).json({ error: 'A verified teacher photo, valid event ID, teacher and time-in/time-out action are required.' });
  }
  const timeError = timestampError(occurredAt, schoolDate);
  if (timeError) return res.status(400).json({ error: timeError });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`teacher-attendance:${req.auth.schoolId}:${teacherUserId}`]);
    const teacher = await client.query(
      `SELECT display_name FROM school_users WHERE school_id=$1 AND user_id=$2 AND role='TEACHER' AND active=TRUE AND teacher_photo_path IS NOT NULL`,
      [req.auth.schoolId, teacherUserId]
    );
    if (!teacher.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Active teacher or registered teacher photo not found.' }); }
    const replay = await client.query('SELECT *, school_date::text AS date FROM teacher_gate_events WHERE event_id=$1', [eventId]);
    if (replay.rowCount) {
      const row = replay.rows[0];
      const matches = row.school_id === req.auth.schoolId && row.teacher_user_id === teacherUserId.toLowerCase() &&
        row.recorded_by_user_id === req.auth.userId && row.event_type === eventType && row.date === schoolDate && new Date(row.occurred_at).getTime() === Date.parse(occurredAt);
      await client.query('COMMIT');
      if (!matches) return res.status(409).json({ error: 'This event ID has already been used for a different record.' });
      return res.json({ event: { eventId: row.event_id, eventType: row.event_type, occurredAt: row.occurred_at }, teacherName: teacher.rows[0].display_name, alreadySynced: true, status: 'ALREADY_SYNCED' });
    }
    if (eventType === 'TIME_OUT') {
      const timeIn = await client.query(
        `SELECT occurred_at FROM teacher_gate_events WHERE school_id=$1 AND teacher_user_id=$2 AND school_date=$3::date AND event_type='TIME_IN'`,
        [req.auth.schoolId, teacherUserId, schoolDate]
      );
      if (!timeIn.rowCount || Date.parse(occurredAt) <= new Date(timeIn.rows[0].occurred_at).getTime()) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Record an earlier teacher time-in before this time-out.' });
      }
    }
    const saved = await client.query(
      `INSERT INTO teacher_gate_events(event_id, school_id, teacher_user_id, event_type, occurred_at, school_date, recorded_by_user_id, photo_verified)
       VALUES($1,$2,$3,$4,$5,$6::date,$7,TRUE)
       ON CONFLICT (school_id, teacher_user_id, school_date, event_type) DO NOTHING
       RETURNING event_id AS "eventId", event_type AS "eventType", occurred_at AS "occurredAt"`,
      [eventId, req.auth.schoolId, teacherUserId, eventType, occurredAt, schoolDate, req.auth.userId]
    );
    if (!saved.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Teacher ${eventType.replace('_', ' ').toLowerCase()} has already been recorded for this date.` }); }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'GATE_KEEPER_RECORD_TEACHER_ATTENDANCE','teacher_gate_event',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, saved.rows[0].eventId, JSON.stringify({ teacherUserId, eventType, schoolDate })]
    );
    await client.query('COMMIT');
    return res.status(201).json({ event: saved.rows[0], teacherName: teacher.rows[0].display_name, status: 'ACCEPTED' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Teacher gate event failed:', error.code || error.name);
    return res.status(error.code === '23505' ? 409 : 500).json({ error: error.code === '23505' ? 'An event with this ID already exists.' : 'Could not record teacher gate attendance.' });
  } finally { client.release(); }
});

// Roster: school-scoped for all principals; teacher results are limited to their assigned grade/sections.
// Device clients receive only the fields needed for offline QR matching (no parent contact data).
app.get('/api/students', authenticateSchoolClient, requireSchoolClient, requireSchoolPermission('students.view.all'), async (req, res) => {
  if (req.auth.type === 'SCHOOL_USER' && !['SCHOOL_ADMIN', 'TEACHER'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'Parent accounts may only access their approved linked children.' });
  }
  try {
    const params = [req.auth.schoolId];
    let scope = '';
    if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER') {
      params.push(req.auth.userId);
      scope = ` AND ${TEACHER_STUDENT_SCOPE}`;
    }
    const includeParentFields = req.auth.type === 'SCHOOL_USER' && req.auth.role === 'SCHOOL_ADMIN';
    const isGateKeeper = req.auth.type === 'SCHOOL_USER' && req.auth.role === 'GATE_KEEPER';
    const canScanQr = req.auth.type === 'DEVICE' || req.auth.role === 'SCHOOL_ADMIN' ||
      (req.auth.role === 'TEACHER' && req.auth.teacherDesignations?.includes('SUBJECT_TEACHER'));
    if (isGateKeeper) return res.status(403).json({ error: 'Gate Keeper accounts use QR lookup only and cannot download the learner roster.' });
    const parentFields = includeParentFields
      ? ', s.lrn, s.parent_name AS "parentName", s.parent_mobile AS "parentMobile", sa.username AS "studentAccountUsername", sa.active AS "studentAccountActive", sa.must_change_password AS "studentMustChangePassword"'
      : '';
    const qrField = canScanQr ? ', s.qr_token AS "qrToken"' : '';
    const result = await pool.query(
      `SELECT s.student_id AS "studentId", s.full_name AS "fullName",
              s.grade_level AS "gradeLevel", s.section${qrField},
               (s.photo_path IS NOT NULL) AS "hasPhoto", s.updated_at AS "updatedAt"${parentFields}
       FROM students s
       ${includeParentFields ? 'LEFT JOIN student_accounts sa ON sa.school_id=s.school_id AND sa.student_id=s.student_id' : ''}
       WHERE s.school_id=$1 AND s.active=TRUE${scope}
       ORDER BY s.full_name`,
      params
    );
    res.json({ students: result.rows.map(student => ({
      ...student,
      photoUrl: student.hasPhoto ? `/api/students/${encodeURIComponent(student.studentId)}/photo?v=${encodeURIComponent(student.updatedAt?.toISOString?.() || student.updatedAt || '')}` : null
    })), fetchedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Student roster failed:', err.code || err.name);
    res.status(500).json({ error: 'Could not load students.' });
  }
});

// School admins and teachers may add students for continuity when an administrator is unavailable.
// Teachers may add ONLY new students to a grade/section covered by one of their assigned periods.
// A teacher cannot use this endpoint to edit an existing student or move a learner between sections.
// The school ID is always derived from the authenticated session, never from the request body.
app.post('/api/students', authenticateSchoolClient, requireSchoolAdminOrTeacher, async (req, res) => {
  const { studentId, lrn, fullName, gradeLevel, section, parentName, parentMobile } = req.body || {};
  if (![studentId, fullName, gradeLevel, section, parentMobile].every(validText) ||
      studentId.trim().length > 200 || fullName.trim().length > 200 || gradeLevel.trim().length > 40 || section.trim().length > 100 ||
      parentMobile.trim().length > 30 || (lrn != null && (typeof lrn !== 'string' || lrn.trim().length > 30)) ||
      (parentName != null && (typeof parentName !== 'string' || parentName.trim().length > 160))) {
    return res.status(400).json({ error: 'Student ID, full name, grade, section, and parent mobile are required.' });
  }
  const isTeacher = req.auth.role === 'TEACHER';
  if (isTeacher && !req.auth.teacherDesignations?.includes('CLASS_ADVISER')) {
    return res.status(403).json({ error: 'Only a designated Class Adviser may register learners in an assigned section.' });
  }
  const cleanGrade = gradeLevel.trim();
  const cleanSection = section.trim();
  const cleanStudentId = studentId.trim();
  try {
    if (isTeacher) {
      const allowed = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM class_adviser_assignments ca
           WHERE ca.school_id=$1 AND ca.adviser_user_id=$2
             AND ca.grade_level=$3 AND ca.section=$4
         ) AS allowed`,
        [req.auth.schoolId, req.auth.userId, cleanGrade, cleanSection]
      );
      if (!allowed.rows[0]?.allowed) {
        return res.status(403).json({ error: 'You may register learners only in a section assigned to you as Class Adviser.' });
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const qrToken = require('crypto').randomUUID();
      // Registration is insert-only; corrections use the audited PATCH workflow.
      const conflictAction = 'ON CONFLICT(student_id) DO NOTHING';
      const result = await client.query(
        `INSERT INTO students(school_id, student_id, lrn, full_name, grade_level, section,
                             parent_name, parent_mobile, qr_token)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ${conflictAction}
         RETURNING student_id AS "studentId", full_name AS "fullName",
                   grade_level AS "gradeLevel", section, qr_token AS "qrToken"`,
        [req.auth.schoolId, cleanStudentId, lrn || null, fullName.trim(), cleanGrade,
         cleanSection, parentName || null, parentMobile.trim(), qrToken]
      );
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: isTeacher
          ? 'That student ID is already in use. Teachers cannot edit existing student records.'
          : 'That student ID is already registered. Use Edit to change an existing learner.' });
      }
      {
        await client.query(
          `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
           VALUES($1,'SCHOOL',$2,'REGISTER_STUDENT','student',$3,$4::jsonb)`,
          [req.auth.schoolId, req.auth.userId, cleanStudentId,
           JSON.stringify({ gradeLevel: cleanGrade, section: cleanSection })]
        );
      }
      await client.query('COMMIT');
      return res.status(201).json({ student: result.rows[0] });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Student save failed:', err.code || err.name);
    if (err.code === '23505') return res.status(409).json({ error: 'That LRN is already registered.' });
    return res.status(500).json({ error: 'Could not save student.' });
  }
});

// Student IDs and private QR tokens are stable. Teachers may edit only learners within their own assignment scope.
// Subject Teachers may correct the learner name only. Class Advisers may also correct grade/section within their assigned section.
app.patch('/api/students/:studentId', authenticateSchoolClient, requireSchoolAdminOrTeacher, async (req, res) => {
  const isTeacher = req.auth.role === 'TEACHER';
  const designations = Array.isArray(req.auth.teacherDesignations) ? req.auth.teacherDesignations : [];
  const isClassAdviser = isTeacher && designations.includes('CLASS_ADVISER');
  const isSubjectTeacher = isTeacher && designations.includes('SUBJECT_TEACHER');
  const { lrn, fullName, gradeLevel, section, parentName, parentMobile } = req.body || {};
  if (!validText(fullName) || fullName.trim().length > 200) {
    return res.status(400).json({ error: 'Provide a valid student full name.' });
  }
  if (!isTeacher && (!validText(gradeLevel) || gradeLevel.trim().length > 40 ||
      !validText(section) || section.trim().length > 100 ||
      !validText(parentMobile) || parentMobile.trim().length > 30 ||
      (lrn != null && (typeof lrn !== 'string' || lrn.trim().length > 30)) ||
      (parentName != null && (typeof parentName !== 'string' || parentName.trim().length > 160)))) {
    return res.status(400).json({ error: 'Provide valid student name, grade, section, and permitted student details.' });
  }
  if (isTeacher && !isClassAdviser && !isSubjectTeacher) {
    return res.status(403).json({ error: 'Your teacher account is not assigned to manage learner records.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (isTeacher) {
      const scoped = await client.query(
        `SELECT s.grade_level AS "gradeLevel", s.section,
                EXISTS (SELECT 1 FROM class_adviser_assignments ca
                        WHERE ca.school_id=s.school_id AND ca.adviser_user_id=$3
                          AND ca.grade_level=s.grade_level AND ca.section=s.section) AS "isAdviserSection"
         FROM students s
         WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE
           AND ${TEACHER_STUDENT_SCOPE.replace(/\$2/g, '$3')}`,
        [req.auth.schoolId, req.params.studentId, req.auth.userId]
      );
      if (!scoped.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student not found in your assigned subject classes or advisory section.' });
      }

      const canChangePlacement = isClassAdviser && scoped.rows[0].isAdviserSection;
      let updated;
      if (canChangePlacement) {
        if (!validText(gradeLevel) || gradeLevel.trim().length > 40 || !validText(section) || section.trim().length > 100) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Provide a valid grade and section.' });
        }
        const targetAllowed = await client.query(
          `SELECT EXISTS (SELECT 1 FROM class_adviser_assignments ca
                          WHERE ca.school_id=$1 AND ca.adviser_user_id=$2
                            AND ca.grade_level=$3 AND ca.section=$4) AS allowed`,
          [req.auth.schoolId, req.auth.userId, gradeLevel.trim(), section.trim()]
        );
        if (!targetAllowed.rows[0]?.allowed) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'You may move learners only within sections assigned to you as Class Adviser.' });
        }
        updated = await client.query(
          `UPDATE students s SET full_name=$4, grade_level=$5, section=$6, updated_at=NOW()
           WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE
             AND EXISTS (SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=s.school_id AND ca.adviser_user_id=$3 AND ca.grade_level=s.grade_level AND ca.section=s.section)
           RETURNING s.student_id AS "studentId", s.full_name AS "fullName",
                     s.grade_level AS "gradeLevel", s.section, s.qr_token AS "qrToken"`,
          [req.auth.schoolId, req.params.studentId, req.auth.userId, fullName.trim(), gradeLevel.trim(), section.trim()]
        );
      } else {
        // Subject-only edit; the submitted payload cannot change placement or parent/LRN data.
        updated = await client.query(
          `UPDATE students s SET full_name=$4, updated_at=NOW()
           WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE
             AND ${TEACHER_STUDENT_SCOPE.replace(/\$2/g, '$3')}
           RETURNING s.student_id AS "studentId", s.full_name AS "fullName",
                     s.grade_level AS "gradeLevel", s.section, s.qr_token AS "qrToken"`,
          [req.auth.schoolId, req.params.studentId, req.auth.userId, fullName.trim()]
        );
      }
      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student was not found in your authorized classes.' });
      }
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'TEACHER_UPDATE_ASSIGNED_STUDENT','student',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, req.params.studentId,
         JSON.stringify({ nameUpdated: true, placementUpdated: canChangePlacement })]
      );
      await client.query('COMMIT');
      return res.json({ student: updated.rows[0], qrTokenPreserved: true, placementEditable: canChangePlacement });
    }

    const updated = await client.query(
      `UPDATE students
       SET lrn=$3, full_name=$4, grade_level=$5, section=$6,
           parent_name=$7, parent_mobile=$8, updated_at=NOW()
       WHERE school_id=$1 AND student_id=$2 AND active=TRUE
       RETURNING student_id AS "studentId", lrn, full_name AS "fullName",
                 grade_level AS "gradeLevel", section, parent_name AS "parentName",
                 parent_mobile AS "parentMobile", qr_token AS "qrToken"`,
      [req.auth.schoolId, req.params.studentId, lrn?.trim() || null,
       fullName.trim(), gradeLevel.trim(), section.trim(),
       parentName?.trim() || null, parentMobile.trim()]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Student not found in your authorized school.' });
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UPDATE_STUDENT','student',$3,$4::jsonb)`,
      [req.auth.schoolId, req.auth.userId, req.params.studentId,
       JSON.stringify({ gradeLevel: gradeLevel.trim(), section: section.trim() })]
    );
    await client.query('COMMIT');
    return res.json({ student: updated.rows[0], qrTokenPreserved: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'That LRN is already registered.' });
    console.error('Student update failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not update student information.' });
  } finally {
    client.release();
  }
});

// Student photos are stored outside /public and served only after school authentication.
function photoMimeFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mime: 'image/png', ext: '.png' };
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  return null;
}

// Authenticated photo retrieval also supports gate devices so photos can be cached for offline use.
app.get('/api/students/:studentId/photo', authenticateSchoolClient, requireSchoolClient, async (req, res) => {
  if (req.auth.type === 'SCHOOL_USER' && !['SCHOOL_ADMIN', 'TEACHER'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'This account cannot access the school student photo roster.' });
  }
  try {
    const params = [req.auth.schoolId, req.params.studentId];
    let teacherScope = '';
    if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER') {
      params.push(req.auth.userId);
      teacherScope = ` AND ${TEACHER_STUDENT_SCOPE.replace(/\$2/g, '$3')}`;
    }
    const result = await pool.query(
      `SELECT photo_path FROM students s WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE${teacherScope}`,
      params
    );
    if (!result.rowCount || !result.rows[0].photo_path) return res.status(404).json({ error: 'Student photo not found.' });
    const relative = result.rows[0].photo_path;
    const absolute = path.resolve(STUDENT_PHOTO_ROOT, relative);
    if (!absolute.startsWith(STUDENT_PHOTO_ROOT + path.sep)) return res.status(404).json({ error: 'Student photo not found.' });
    await fsp.access(absolute, fs.constants.R_OK);
    const ext = path.extname(absolute).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : null;
    if (!mime) return res.status(404).json({ error: 'Student photo not found.' });
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String((await fsp.stat(absolute)).size));
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('Content-Disposition', 'inline');
    return fs.createReadStream(absolute).on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); }).pipe(res);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Student photo retrieval failed:', err.code || err.name);
    return res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: 'Could not retrieve student photo.' });
  }
});

// Private photo writes lock their record and commit the file reference with its audit.
function uploadPhoto(kind) {
  return async (req, res) => {
    if (kind === 'student' && req.auth.role === 'TEACHER' && !req.auth.teacherDesignations?.includes('CLASS_ADVISER')) {
      return res.status(403).json({ error: 'Only an assigned Class Adviser may replace learner photos.' });
    }
    if (kind === 'teacher' && !isUuid(req.params.userId)) return res.status(400).json({ error: 'Invalid teacher ID.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Select a JPG, PNG, or WebP photo up to 5 MB.' });
    const detected = photoMimeFromBuffer(req.body);
    if (!detected || req.headers['content-type'] !== detected.mime) return res.status(415).json({ error: 'Upload a valid JPG, PNG, or WebP image.' });
    try {
      await storePhoto({ pool, schoolId: req.auth.schoolId, actorId: req.auth.userId, kind,
        entityId: kind === 'student' ? req.params.studentId : req.params.userId,
        buffer: req.body, ...detected, adviserId: req.auth.role === 'TEACHER' ? req.auth.userId : null });
      return res.json(kind === 'student'
        ? { ok: true, photoUrl: `/api/students/${encodeURIComponent(req.params.studentId)}/photo?v=${Date.now()}` }
        : { ok: true, hasTeacherPhoto: true });
    } catch (error) {
      console.error('Private photo write failed:', error.code || error.name);
      return res.status(error.status === 404 ? 404 : 500).json({ error: error.status === 404 ? error.message : 'Could not save the photo. Your previous photo is preserved.' });
    }
  };
}
app.put('/api/students/:studentId/photo', authenticateSchoolClient, requireSchoolAdminOrTeacher,
  express.raw({ type: '*/*', limit: '5mb' }), uploadPhoto('student'));
app.put('/api/teachers/:userId/photo', authenticateSchoolClient, requireSchoolAdmin,
  express.raw({ type: '*/*', limit: '5mb' }), uploadPhoto('teacher'));

app.get('/api/teachers/:userId/qr', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT user_id AS "userId", username, display_name AS "displayName",
              teacher_qr_token AS "qrToken", (teacher_photo_path IS NOT NULL) AS "hasTeacherPhoto"
       FROM school_users WHERE school_id=$1 AND user_id=$2 AND role='TEACHER' AND active=TRUE`,
      [req.auth.schoolId, req.params.userId]
    );
    if (!result.rowCount || !result.rows[0].qrToken) return res.status(404).json({ error: 'Active teacher QR badge is not available.' });
    const teacher = result.rows[0];
    const qrCode = await QRCode.toDataURL(`TCH:${teacher.qrToken}`, { width: 360, margin: 2, errorCorrectionLevel: 'H' });
    return res.json({ teacher: { userId: teacher.userId, username: teacher.username, displayName: teacher.displayName, hasTeacherPhoto: teacher.hasTeacherPhoto }, qrCode });
  } catch (err) {
    console.error('Teacher QR generation failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not generate teacher gate QR.' });
  }
});

// QR images are returned only for a student in the authenticated school; teachers must be assigned to that student's class.
app.get('/api/students/:studentId/qr', authenticateSchoolClient, requireSchoolAdminOrTeacher, async (req, res) => {
  try {
    if (
  req.auth.role === 'TEACHER' &&
  !req.auth.teacherDesignations?.some(d =>
    ['CLASS_ADVISER', 'SUBJECT_TEACHER'].includes(d)
  )
) {
  return res.status(403).json({ error: 'Only authorized teachers may view QR codes.' });
}
    const params = [req.auth.schoolId, req.params.studentId];
    let teacherScope = '';
    if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER') {
      params.push(req.auth.userId);
      teacherScope = ` AND ${TEACHER_STUDENT_SCOPE.replace(/\$2/g, '$3')}`;
    }
    const result = await pool.query(
      `SELECT s.qr_token AS token FROM students s
       WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE${teacherScope}`,
      params
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Student not found in your authorized school/classes.' });
    const dataUrl = await QRCode.toDataURL(`JHS:${result.rows[0].token}`, {
      errorCorrectionLevel: 'H', margin: 2, width: 320
    });
    return res.json({ qrDataUrl: dataUrl });
  } catch (err) {
    console.error('QR generation failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not generate student QR code.' });
  }
});

app.get('/api/settings', authenticateSchoolClient, requireSchoolUser, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT setting_key, setting_value FROM school_settings WHERE school_id=$1',
      [req.auth.schoolId]
    );
    const settings = Object.fromEntries(result.rows.map(row => [row.setting_key, row.setting_value]));
    return res.json({
      schoolStartTime: settings.school_start_time?.time || null,
      schoolGraceMinutes: settings.school_start_time?.graceMinutes ?? 0,
      officialSchoolId: typeof settings.school_id === 'string' ? settings.school_id : (settings.school_id?.value || ''),
      schoolYear: typeof settings.school_year === 'string' ? settings.school_year : (settings.school_year?.value || ''),
      schoolName: req.auth.schoolName
    });
  } catch (err) {
    console.error('Settings read failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load settings.' });
  }
});

app.put('/api/settings', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
  const { schoolStartTime, schoolGraceMinutes = 0, officialSchoolId, schoolYear } = req.body || {};
  if (!validText(schoolStartTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schoolStartTime) ||
      !Number.isInteger(Number(schoolGraceMinutes)) || Number(schoolGraceMinutes) < 0 || Number(schoolGraceMinutes) > 240 ||
      (officialSchoolId !== undefined && officialSchoolId !== '' && (typeof officialSchoolId !== 'string' || !/^\d{6}$/.test(officialSchoolId))) ||
      (schoolYear !== undefined && schoolYear !== '' && (typeof schoolYear !== 'string' || !/^\d{4}-\d{4}$/.test(schoolYear) || Number(schoolYear.slice(5)) !== Number(schoolYear.slice(0, 4)) + 1))) {
    return res.status(400).json({ error: 'Provide a valid start time, grace minutes (0–240), six-digit official school ID, and consecutive school year (for example 2026-2027).' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const settings = [['school_start_time', { time: schoolStartTime, graceMinutes: Number(schoolGraceMinutes) }]];
    if (officialSchoolId !== undefined) settings.push(['school_id', officialSchoolId]);
    if (schoolYear !== undefined) settings.push(['school_year', schoolYear]);
    for (const [key, value] of settings) await client.query(
      `INSERT INTO school_settings(school_id, setting_key, setting_value) VALUES($1,$2,$3::jsonb)
       ON CONFLICT(school_id,setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value, updated_at=NOW()`,
      [req.auth.schoolId, key, JSON.stringify(value)]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
       VALUES($1,'SCHOOL',$2,'SCHOOL_SETTINGS_UPDATE','school',$4,$3::jsonb)`,
      [req.auth.schoolId, req.auth.userId, JSON.stringify({ keys: settings.map(([key]) => key) }), req.auth.schoolId]
    );
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/periods', authenticateSchoolClient, requireSchoolUser, async (req, res) => {
  try {
    const params = [req.auth.schoolId];
    let teacherScope = '';
    if (req.auth.role === 'TEACHER') {
      params.push(req.auth.userId);
      teacherScope = ` AND (
        EXISTS (
          SELECT 1 FROM teacher_period_assignments a
          WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$2
        )
        OR EXISTS (
          SELECT 1 FROM teacher_period_substitutions ts
          WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id
            AND ts.substitute_teacher_user_id=$2 AND ts.status='ACTIVE'
            AND (NOW() AT TIME ZONE 'Asia/Manila')::date BETWEEN ts.start_date AND ts.end_date
        )
        OR EXISTS (
          SELECT 1 FROM class_adviser_assignments ca
          WHERE ca.school_id=p.school_id AND ca.adviser_user_id=$2
            AND ca.grade_level=p.grade_level AND ca.section=p.section
        )
      )`;
    }
    const result = await pool.query(
      `SELECT p.period_id AS "periodId", p.period_name AS "periodName",
              p.grade_level AS "gradeLevel", p.section, p.subject_name AS "subjectName",
              to_char(p.start_time,'HH24:MI') AS "startTime",
              to_char(p.end_time,'HH24:MI') AS "endTime", p.grace_minutes AS "graceMinutes"
       FROM class_periods p
       WHERE p.school_id=$1 AND p.active=TRUE${teacherScope}
       ORDER BY p.start_time`,
      params
    );
    return res.json({ periods: result.rows });
  } catch (err) {
    console.error('Period list failed:', err.code || err.name);
    return res.status(500).json({ error: 'Could not load periods.' });
  }
});

// School Administrators create school schedules. Subject Teachers may create a schedule only for their own account.
app.post('/api/periods', authenticateSchoolClient, requireSchoolAdminOrTeacher, async (req, res) => {
  const isTeacher = req.auth.role === 'TEACHER';
  if (isTeacher && !req.auth.teacherDesignations?.includes('SUBJECT_TEACHER')) {
    return res.status(403).json({ error: 'Only a Subject Teacher may create a personal class schedule.' });
  }
  const { periodName, gradeLevel, section, subjectName, startTime, endTime, graceMinutes = 0 } = req.body || {};
  if (![periodName, gradeLevel, startTime, endTime].every(validText) ||
      (isTeacher && !validText(section)) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) ||
      startTime >= endTime || !Number.isInteger(Number(graceMinutes)) || Number(graceMinutes) < 0 || Number(graceMinutes) > 240 ||
      String(periodName).trim().length > 120 || String(gradeLevel).trim().length > 40 || String(section || '').trim().length > 100 || String(subjectName || '').trim().length > 120) {
    return res.status(400).json({ error: 'Provide a valid schedule name, grade, section, time range, and grace period.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockSchoolSchedules(client, req.auth.schoolId);
    if (isTeacher) {
      const conflict = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM class_periods p
           LEFT JOIN teacher_period_assignments a ON a.school_id=p.school_id AND a.period_id=p.period_id
           WHERE p.school_id=$1 AND p.active=TRUE
             AND p.start_time < $4::time AND $3::time < p.end_time
             AND (
               a.teacher_user_id=$2
               OR (p.grade_level=$5 AND (p.section IS NULL OR p.section=$6))
             )
         ) OR EXISTS (
           SELECT 1 FROM teacher_period_substitutions s
           JOIN class_periods p ON p.school_id=s.school_id AND p.period_id=s.period_id
           WHERE s.school_id=$1 AND s.substitute_teacher_user_id=$2 AND s.status='ACTIVE'
             AND s.end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date AND p.active=TRUE
             AND p.start_time < $4::time AND $3::time < p.end_time
         ) AS conflict`,
        [req.auth.schoolId, req.auth.userId, startTime, endTime, gradeLevel.trim(), section.trim()]
      );
      if (conflict.rows[0]?.conflict) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This time overlaps another active schedule for you or the selected class section.' });
      }
    }
    const result = await client.query(
      `INSERT INTO class_periods(school_id, period_name, grade_level, section, subject_name,
                                 start_time, end_time, grace_minutes)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING period_id AS "periodId", period_name AS "periodName",
                 grade_level AS "gradeLevel", section, subject_name AS "subjectName",
                 to_char(start_time,'HH24:MI') AS "startTime", to_char(end_time,'HH24:MI') AS "endTime"`,
      [req.auth.schoolId, periodName.trim(), gradeLevel.trim(), section?.trim() || null,
       subjectName?.trim() || null, startTime, endTime, Number(graceMinutes)]
    );
    const period = result.rows[0];
    if (isTeacher) {
      await client.query(
        `INSERT INTO teacher_period_assignments(school_id, teacher_user_id, period_id)
         VALUES($1,$2,$3)`,
        [req.auth.schoolId, req.auth.userId, period.periodId]
      );
    }
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
       VALUES($1,'SCHOOL',$2,$3,'class_period',$4,$5::jsonb)`,
      [req.auth.schoolId, req.auth.userId,
       isTeacher ? 'TEACHER_CREATE_OWN_PERIOD' : 'SCHOOL_ADMIN_CREATE_PERIOD',
       period.periodId,
       JSON.stringify({ periodName: period.periodName, gradeLevel: period.gradeLevel, section: period.section, selfAssigned: isTeacher })]
    );
    await client.query('COMMIT');
    return res.status(201).json({ period, assignedToCreator: isTeacher });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Period creation failed:', err.code || err.name);
    return res.status(400).json({ error: 'Could not create schedule. Check for duplicate or conflicting entries.' });
  } finally {
    client.release();
  }
});

// School-scoped idempotent event ingestion. Teacher sessions can submit only assigned class periods;
// school devices can submit gate/school events only; school admins can submit either scope.
app.post('/api/sync/events', authenticateSchoolClient, requireSchoolClient, async (req, res) => {
  if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'PARENT') {
    return res.status(403).json({ error: 'Parent accounts cannot submit or modify attendance events.' });
  }
  if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'DEPARTMENT_HEAD') {
    return res.status(403).json({ error: 'Department Head accounts are read-only and cannot submit attendance punches.' });
  }
  const events = req.body && req.body.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > 500) {
    return res.status(400).json({ error: 'events must be an array containing 1 to 500 records.' });
  }
  const client = await pool.connect();
  const results = [];
  try {
    await client.query('BEGIN');
    // Deterministic lock order prevents concurrent multi-student batches from
    // deadlocking. The database unique index remains the final guard.
    const lockKeys = new Set();
    for (const event of events) {
      if (!validateAttendanceEvent(event)) {
        lockKeys.add(`attendance:${req.auth.schoolId}:${event.studentId}`);
        lockKeys.add(`attendance-event:${event.eventId.toLowerCase()}`);
      }
    }
    for (const key of [...lockKeys].sort()) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    }
    for (const event of events) {
      const validationError = validateAttendanceEvent(event);
      if (validationError) {
        results.push({ eventId: typeof event?.eventId === 'string' ? event.eventId : null, status: 'REJECTED', reason: validationError });
        continue;
      }
      event.eventId = event.eventId.toLowerCase();
      if (event.periodId) event.periodId = event.periodId.toLowerCase();
      const rawDeviceId = req.auth.type === 'DEVICE'
        ? req.auth.deviceId : (validText(event.deviceId) ? event.deviceId.trim() : `USER-${req.auth.userId}`);
      const actorUserId = req.auth.type === 'SCHOOL_USER' ? req.auth.userId : null;
      if (req.auth.type === 'DEVICE' && event.attendanceScope !== 'SCHOOL') {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Gate device credentials may submit school-level attendance only.' });
        continue;
      }
      if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER' && event.attendanceScope !== 'CLASS') {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Teachers may submit assigned class attendance only.' });
        continue;
      }
      if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER' &&
          !req.auth.teacherDesignations?.includes('SUBJECT_TEACHER')) {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'This teacher account is not designated to record subject attendance.' });
        continue;
      }
      if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'GATE_KEEPER' && event.attendanceScope !== 'SCHOOL') {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Gate Keeper accounts may submit school-gate attendance only.' });
        continue;
      }

      const already = await client.query(
        `SELECT school_id, student_id, event_type, attendance_scope, period_id, school_date::text,
                occurred_at_device, device_id, recorded_by_user_id, sync_status, duplicate_of
         FROM attendance_events WHERE event_id=$1`, [event.eventId]
      );
      if (already.rowCount) {
        if (already.rows[0].school_id === req.auth.schoolId && sameEvent(already.rows[0], event, actorUserId, rawDeviceId)) {
          results.push({ eventId: event.eventId, status: 'ALREADY_SYNCED', storedStatus: already.rows[0].sync_status });
        } else {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'This event ID has already been used for a different record.' });
        }
        continue;
      }

      const student = await client.query(
        `SELECT student_id, full_name, parent_mobile, grade_level, section, photo_path
         FROM students WHERE school_id=$1 AND student_id=$2 AND active=TRUE`,
        [req.auth.schoolId, event.studentId]
      );
      if (!student.rowCount) {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Unknown or inactive student in this school.' });
        continue;
      }
      if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'GATE_KEEPER' &&
          (!student.rows[0].photo_path || event.metadata?.photoVerified !== true)) {
        results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'A registered student photo and explicit photo-match confirmation are required for Gate Keeper attendance.' });
        continue;
      }

      let period = null;
      let late = false;
      if (event.attendanceScope === 'CLASS') {
        const periodResult = await client.query(
          `SELECT * FROM class_periods
           WHERE school_id=$1 AND period_id=$2 AND active=TRUE`,
          [req.auth.schoolId, event.periodId]
        );
        if (!periodResult.rowCount) {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Unknown class period in this school.' });
          continue;
        }
        period = periodResult.rows[0];
        if (period.grade_level !== student.rows[0].grade_level ||
            (period.section && period.section !== student.rows[0].section)) {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Student is not enrolled in this period section.' });
          continue;
        }
        if (req.auth.type === 'SCHOOL_USER' && req.auth.role === 'TEACHER' &&
            !(await isTeacherAssigned(client, req.auth.schoolId, req.auth.userId, event.periodId, event.schoolDate, event.occurredAt))) {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Teacher is not assigned to this class period.' });
          continue;
        }
        late = event.eventType === 'TIME_IN' && isLateForPeriod(event.occurredAt, period);
      } else if (event.eventType === 'TIME_IN') {
        const setting = await client.query(
          `SELECT setting_value FROM school_settings
           WHERE school_id=$1 AND setting_key='school_start_time'`,
          [req.auth.schoolId]
        );
        if (setting.rowCount && setting.rows[0].setting_value.time) {
          late = isLateForPeriod(event.occurredAt, {
            start_time: setting.rows[0].setting_value.time,
            grace_minutes: setting.rows[0].setting_value.graceMinutes || 0
          });
        }
      }

      const duplicate = await client.query(
        `SELECT event_id FROM attendance_events
         WHERE school_id=$1 AND student_id=$2 AND school_date=$3 AND attendance_scope=$4
           AND COALESCE(period_id::text,'SCHOOL')=COALESCE($5::text,'SCHOOL')
           AND event_type=$6 AND sync_status='ACCEPTED'
         LIMIT 1`,
        [req.auth.schoolId, event.studentId, event.schoolDate, event.attendanceScope, event.periodId || null, event.eventType]
      );
      const safeMetadata = event.metadata && typeof event.metadata === 'object' && !Array.isArray(event.metadata)
        ? event.metadata : {};

      if (duplicate.rowCount) {
        await client.query(
          `INSERT INTO attendance_events
           (event_id, school_id, device_id, student_id, attendance_scope, period_id, event_type,
            occurred_at_device, school_date, sync_status, duplicate_of, metadata, recorded_by_user_id)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'DUPLICATE',$10,$11,$12)
           ON CONFLICT(event_id) DO NOTHING`,
          [event.eventId, req.auth.schoolId, rawDeviceId, event.studentId, event.attendanceScope,
           event.periodId || null, event.eventType, event.occurredAt, event.schoolDate,
           duplicate.rows[0].event_id, safeMetadata, actorUserId]
        );
        results.push({ eventId: event.eventId, status: 'DUPLICATE', duplicateOf: duplicate.rows[0].event_id });
        continue;
      }

      if (event.eventType === 'TIME_OUT') {
        const timeIn = await client.query(
          `SELECT occurred_at_device FROM attendance_events
           WHERE school_id=$1 AND student_id=$2 AND school_date=$3 AND attendance_scope=$4
             AND period_id IS NOT DISTINCT FROM $5::uuid AND event_type='TIME_IN' AND sync_status='ACCEPTED'`,
          [req.auth.schoolId, event.studentId, event.schoolDate, event.attendanceScope, event.periodId || null]
        );
        if (!timeIn.rowCount || Date.parse(event.occurredAt) <= new Date(timeIn.rows[0].occurred_at_device).getTime()) {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'Record an earlier time-in before this time-out.' });
          continue;
        }
      }
      if (event.attendanceScope === 'CLASS' && event.eventType === 'TIME_IN') {
        const absence = await client.query(
          'SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2 AND school_date=$3',
          [req.auth.schoolId, event.studentId, event.schoolDate]
        );
        if (absence.rowCount) {
          results.push({ eventId: event.eventId, status: 'REJECTED', reason: 'A confirmed absence exists. Ask the Class Adviser to review and remove it before retrying this check-in.' });
          continue;
        }
      }

      await client.query(
        `INSERT INTO attendance_events
         (event_id, school_id, device_id, student_id, attendance_scope, period_id, event_type,
          occurred_at_device, school_date, late, metadata, recorded_by_user_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [event.eventId, req.auth.schoolId, rawDeviceId, event.studentId, event.attendanceScope,
         event.periodId || null, event.eventType, event.occurredAt, event.schoolDate,
         late, safeMetadata, actorUserId]
      );

      if (student.rows[0].parent_mobile) {
        const time = new Date(event.occurredAt).toLocaleTimeString('en-PH', {
          timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit'
        });
        const action = event.eventType === 'TIME_IN' ? 'checked in' : 'checked out';
        const context = event.attendanceScope === 'CLASS'
          ? ` for ${period.period_name}${period.subject_name ? ` (${period.subject_name})` : ''}`
          : ' at school';
        const lateText = late ? 'LATE ARRIVAL: ' : '';
        const message = `${lateText}${student.rows[0].full_name} ${action}${context} at ${time}.`;
        await client.query(
          `INSERT INTO sms_outbox(event_id,recipient,message)
           VALUES($1,$2,$3) ON CONFLICT(event_id) DO NOTHING`,
          [event.eventId, student.rows[0].parent_mobile, message]
        );
      }
      results.push({ eventId: event.eventId, status: 'ACCEPTED', late });
    }
    await client.query('COMMIT');
    return res.json({ results, serverTime: new Date().toISOString() });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Attendance sync failed:', err.code || err.name);
    return res.status(500).json({ error: 'Attendance synchronization failed.' });
  } finally {
    client.release();
  }
});

// School dashboard: school admins see their school; teachers see only assigned class data.
app.get('/api/admin/dashboard', authenticateSchoolClient, requireSchoolUser, async (req, res) => {
  const isSchoolWideViewer = ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD'].includes(req.auth.role);
  try {
    const studentSql = isSchoolWideViewer
      ? `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active)::int AS active
         FROM students WHERE school_id=$1`
      : `SELECT COUNT(DISTINCT s.student_id)::int AS total,
                COUNT(DISTINCT s.student_id) FILTER (WHERE s.active)::int AS active
         FROM students s WHERE s.school_id=$1 AND s.active=TRUE AND ${TEACHER_STUDENT_SCOPE}`;
    const attendanceSql = isSchoolWideViewer
      ? `SELECT
           COUNT(*) FILTER (WHERE attendance_scope='SCHOOL' AND event_type='TIME_IN' AND sync_status='ACCEPTED')::int AS school_arrivals,
           COUNT(*) FILTER (WHERE attendance_scope='SCHOOL' AND event_type='TIME_IN' AND late AND sync_status='ACCEPTED')::int AS late_arrivals,
           COUNT(*) FILTER (WHERE attendance_scope='CLASS' AND event_type='TIME_IN' AND sync_status='ACCEPTED')::int AS class_checkins
         FROM attendance_events
         WHERE school_id=$1 AND school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date`
      : `SELECT
           0::int AS school_arrivals, 0::int AS late_arrivals,
           COUNT(*) FILTER (WHERE e.attendance_scope='CLASS' AND e.event_type='TIME_IN' AND e.sync_status='ACCEPTED')::int AS class_checkins
         FROM attendance_events e
         WHERE e.school_id=$1 AND e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date
           AND (
             EXISTS (SELECT 1 FROM teacher_period_assignments a
                     WHERE a.school_id=e.school_id AND a.period_id=e.period_id AND a.teacher_user_id=$2)
             OR EXISTS (SELECT 1 FROM teacher_period_substitutions ts
                        WHERE ts.school_id=e.school_id AND ts.period_id=e.period_id
                          AND ts.substitute_teacher_user_id=$2 AND ts.status='ACTIVE'
                          AND e.school_date BETWEEN ts.start_date AND ts.end_date)
           )`;
    const params = isSchoolWideViewer ? [req.auth.schoolId] : [req.auth.schoolId, req.auth.userId];
    const smsSql = isSchoolWideViewer
      ? `SELECT o.status, COUNT(*)::int AS count FROM sms_outbox o
         JOIN attendance_events e ON e.event_id=o.event_id AND e.school_id=$1 GROUP BY o.status`
      : `SELECT o.status, COUNT(*)::int AS count FROM sms_outbox o
         JOIN attendance_events e ON e.event_id=o.event_id AND e.school_id=$1
         WHERE (
           EXISTS (SELECT 1 FROM teacher_period_assignments a
                   WHERE a.school_id=e.school_id AND a.period_id=e.period_id AND a.teacher_user_id=$2)
           OR EXISTS (SELECT 1 FROM teacher_period_substitutions ts
                      WHERE ts.school_id=e.school_id AND ts.period_id=e.period_id
                        AND ts.substitute_teacher_user_id=$2 AND ts.status='ACTIVE'
                        AND e.school_date BETWEEN ts.start_date AND ts.end_date)
         )
         GROUP BY o.status`;
    const devicesSql = isSchoolWideViewer
      ? `SELECT COUNT(*)::int AS registered,
                COUNT(*) FILTER (WHERE active)::int AS active
         FROM attendance_devices WHERE school_id=$1`
      : `SELECT 0::int AS registered, 0::int AS active`;
    const recentSql = isSchoolWideViewer
      ? `SELECT e.event_id AS "eventId", e.student_id AS "studentId", s.full_name AS "fullName",
                e.attendance_scope AS scope, e.event_type AS "eventType", e.late,
                e.occurred_at_device AS "occurredAt", e.sync_status AS "syncStatus"
         FROM attendance_events e JOIN students s
           ON s.school_id=e.school_id AND s.student_id=e.student_id
         WHERE e.school_id=$1
         ORDER BY e.received_at_server DESC LIMIT 20`
      : `SELECT e.event_id AS "eventId", e.student_id AS "studentId", s.full_name AS "fullName",
                e.attendance_scope AS scope, e.event_type AS "eventType", e.late,
                e.occurred_at_device AS "occurredAt", e.sync_status AS "syncStatus"
         FROM attendance_events e JOIN students s
           ON s.school_id=e.school_id AND s.student_id=e.student_id
         WHERE e.school_id=$1 AND e.attendance_scope='CLASS'
           AND (
             EXISTS (SELECT 1 FROM teacher_period_assignments a
                     WHERE a.school_id=e.school_id AND a.period_id=e.period_id AND a.teacher_user_id=$2)
             OR EXISTS (SELECT 1 FROM teacher_period_substitutions ts
                        WHERE ts.school_id=e.school_id AND ts.period_id=e.period_id
                          AND ts.substitute_teacher_user_id=$2 AND ts.status='ACTIVE'
                          AND e.school_date BETWEEN ts.start_date AND ts.end_date)
           )
         ORDER BY e.received_at_server DESC LIMIT 20`;

    const learnerSummarySql = isSchoolWideViewer
      ? `SELECT
           COUNT(DISTINCT s.student_id) FILTER (WHERE s.active)::int AS active_learners,
           COUNT(DISTINCT e.student_id) FILTER (
             WHERE e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS confirmed_present_today,
           COUNT(DISTINCT (e.student_id, e.school_date)) FILTER (
             WHERE e.school_date >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.school_date <= (NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS confirmed_learner_days_month,
           COUNT(*) FILTER (
             WHERE e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS subject_checkins_today
         FROM students s
         LEFT JOIN attendance_events e ON e.school_id=s.school_id AND e.student_id=s.student_id
         WHERE s.school_id=$1`
      : `SELECT
           COUNT(DISTINCT s.student_id) FILTER (WHERE s.active)::int AS active_learners,
           COUNT(DISTINCT e.student_id) FILTER (
             WHERE e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS confirmed_present_today,
           COUNT(DISTINCT (e.student_id, e.school_date)) FILTER (
             WHERE e.school_date >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.school_date <= (NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS confirmed_learner_days_month,
           COUNT(*) FILTER (
             WHERE e.school_date=(NOW() AT TIME ZONE 'Asia/Manila')::date
               AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
               AND e.sync_status='ACCEPTED'
           )::int AS subject_checkins_today
         FROM students s
         LEFT JOIN attendance_events e ON e.school_id=s.school_id AND e.student_id=s.student_id
         WHERE s.school_id=$1 AND s.active=TRUE AND ${TEACHER_STUDENT_SCOPE}`;

    const [students, attendance, sms, devices, recent, learnerSummary] = await Promise.all([
      pool.query(studentSql, params),
      pool.query(attendanceSql, params),
      pool.query(smsSql, params),
      pool.query(devicesSql, isSchoolWideViewer ? params : []),
      pool.query(recentSql, params),
      pool.query(learnerSummarySql, params)
    ]);
    const learner = learnerSummary.rows[0] || {};
    const activeLearners = Number(learner.active_learners || 0);
    const confirmedPresent = Number(learner.confirmed_present_today || 0);
    return res.json({
      students: students.rows[0],
      today: attendance.rows[0],
      learnerAttendance: {
        activeLearners,
        confirmedPresentToday: confirmedPresent,
        pendingConfirmationToday: Math.max(0, activeLearners - confirmedPresent),
        confirmedLearnerDaysMonth: Number(learner.confirmed_learner_days_month || 0),
        subjectCheckinsToday: Number(learner.subject_checkins_today || 0),
        absenceFinalizationAvailable: false
      },
      sardo: {
        alerts: null,
        monitoringEnabled: false,
        message: 'SARDO alerts will activate after teachers can finalize subject attendance and advisers can classify absences as excused or unexcused.'
      },
      sms: Object.fromEntries(sms.rows.map(row => [row.status, row.count])),
      devices: devices.rows[0],
      recent: recent.rows,
      school: { schoolId: req.auth.schoolId, schoolCode: req.auth.schoolCode, schoolName: req.auth.schoolName },
      viewerRole: req.auth.role
    });
  } catch (err) {
    console.error('School dashboard failed:', err.code || err.name);
    return res.status(500).json({ error: 'Dashboard data unavailable.' });
  }
});

app.get('/vendor/html5-qrcode.min.js', (_req, res) =>
  res.sendFile(path.join(__dirname, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js'))
);
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));

// Final error handler: malformed JSON, oversized bodies and unexpected throws return JSON, never a stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) console.error('Unhandled request error:', err.code || err.name);
  const message = err.type === 'entity.parse.failed' ? 'Request body is not valid JSON.'
    : err.type === 'entity.too.large' ? 'Request body is too large.'
    : status >= 500 ? 'Unexpected server error.' : 'Bad request.';
  return res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
});

return app;
}

async function processDueTeacherReturns(pool) {
  try {
    const result = await pool.query(
      `WITH due AS (
         UPDATE school_users
         SET active=TRUE, teacher_status='ACTIVE', leave_type=NULL,
             leave_start_date=NULL, expected_return_date=NULL,
             updated_at=NOW()
         WHERE role='TEACHER' AND teacher_status='ON_LEAVE'
           AND leave_auto_reactivate=TRUE
           AND expected_return_date <= (NOW() AT TIME ZONE 'Asia/Manila')::date
         RETURNING school_id, user_id, username
       ), cancelled_covers AS (
         UPDATE teacher_period_substitutions ts
         SET status='CANCELLED', cancelled_at=NOW(), updated_at=NOW()
         FROM due d
         WHERE ts.school_id=d.school_id
           AND ts.original_teacher_user_id=d.user_id
           AND ts.status='ACTIVE'
         RETURNING ts.school_id, ts.substitution_id, ts.original_teacher_user_id,
                   ts.substitute_teacher_user_id, ts.period_id
       ), teacher_audit AS (
         INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         SELECT school_id, 'SYSTEM', NULL, 'SYSTEM_AUTO_RETURN_TEACHER',
                'school_user', user_id::text,
                jsonb_build_object('username', username, 'returnedOn', (NOW() AT TIME ZONE 'Asia/Manila')::date)
         FROM due
         RETURNING entity_id
       ), cover_audit AS (
         INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         SELECT school_id, 'SYSTEM', NULL, 'SYSTEM_END_SUBSTITUTE_ON_TEACHER_RETURN',
                'teacher_period_substitution', substitution_id::text,
                jsonb_build_object('originalTeacherUserId', original_teacher_user_id,
                                   'substituteTeacherUserId', substitute_teacher_user_id,
                                   'periodId', period_id,
                                   'reason', 'Original teacher automatically returned')
         FROM cancelled_covers
         RETURNING entity_id
       )
       SELECT (SELECT COUNT(*) FROM due)::int AS returned_count,
              (SELECT COUNT(*) FROM cancelled_covers)::int AS cancelled_cover_count`
    );
    const returned = result.rows[0]?.returned_count || 0;
    const cancelled = result.rows[0]?.cancelled_cover_count || 0;
    if (returned) console.log(`Automatically returned ${returned} teacher account(s) from leave.`);
    if (cancelled) console.log(`Automatically ended ${cancelled} temporary substitute cover(s).`);
  } catch (err) {
    console.error('Automatic teacher return check failed:', err.code || err.name);
  }
}

async function start({ pool = createPool(), port = Number(process.env.PORT || 3000), host = process.env.HOST || '0.0.0.0' } = {}) {
  let app;
  let server;
  let secureServer;
  let teacherReturnTimer;
  let teacherReturnTask;
  let closing;
  function close({ force = false } = {}) {
    if (closing) return closing;
    if (app) app.locals.stopping = true;
    clearInterval(teacherReturnTimer);
    closing = (async () => {
      try {
        await Promise.all([server, secureServer].filter(Boolean).map(listener => new Promise(resolve => {
          listener.close(resolve);
          listener.closeIdleConnections?.();
          if (force) listener.closeAllConnections?.();
        })));
        await teacherReturnTask;
      } finally { await pool.end(); }
    })();
    return closing;
  }
  try {
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
    const certPath = process.env.HTTPS_CERT_PATH || path.join(__dirname, 'localhost+ip.pem');
    const keyPath = process.env.HTTPS_KEY_PATH || path.join(__dirname, 'localhost+ip-key.pem');
    const hasCert = fs.existsSync(certPath);
    const hasKey = fs.existsSync(keyPath);
    const localHttps = hasCert && hasKey;
    if (!localHttps && (hasCert || hasKey || process.env.HTTPS_CERT_PATH || process.env.HTTPS_KEY_PATH)) {
      throw new Error('Local HTTPS requires both a readable certificate and a private key.');
    }
    const httpsPort = Number(process.env.HTTPS_PORT || 3443);
    if (localHttps && (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535)) {
      throw new Error('HTTPS_PORT must be a valid port.');
    }
    app = createApplication({ pool });
    // Parse the certificate/key and validate configuration before opening any listener.
    if (localHttps) secureServer = https.createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, app);
    console.log('Checking database migrations...');
    const migrationResult = await runMigrations(pool);
    console.log(`Database migrations ready: ${migrationResult.applied.length} applied, ${migrationResult.total} total.`);
    await Promise.all([fsp.mkdir(STUDENT_PHOTO_ROOT, { recursive: true }), fsp.mkdir(TEACHER_PHOTO_ROOT, { recursive: true })]);
    await processDueTeacherReturns(pool);
    await new Promise((resolve, reject) => {
      server = app.listen(port, host, resolve);
      server.once('error', reject);
    });
    if (secureServer) {
      await new Promise((resolve, reject) => { secureServer.once('error', reject); secureServer.listen(httpsPort, host, resolve); });
      console.log(`Secure HTTPS server listening on ${httpsPort}`);
    } else {
      console.warn('Local HTTPS certificates are not configured. Use a trusted HTTPS reverse proxy for school LAN clients.');
    }
    teacherReturnTimer = setInterval(() => {
      if (teacherReturnTask || app.locals.stopping) return;
      teacherReturnTask = processDueTeacherReturns(pool).finally(() => { teacherReturnTask = undefined; });
    }, 60000);
    teacherReturnTimer.unref();
    console.log(`AttendiGo listening on ${host}:${server.address().port}`);
    return { app, server, secureServer, pool, close };
  } catch (error) {
    await close({ force: true }).catch(() => {});
    throw error;
  }
}

if (require.main === module) {
  const pool = createPool();
  start({ pool }).then(runtime => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
      const deadline = setTimeout(() => process.exit(1), 15000);
      deadline.unref();
      runtime.close().then(() => { clearTimeout(deadline); process.exitCode = 0; })
        .catch(() => { console.error('Shutdown failed.'); process.exit(1); });
    });
  }).catch(async error => {
    console.error('Server startup failed:', error.code || error.name || 'Error');
    process.exitCode = 1;
  });
}

module.exports = { createApplication, start, processDueTeacherReturns };
