'use strict';

const { hashPassword, verifyPassword, hashToken, rollbackTransaction, logSecurityError } = require('./auth-security');
const { bearerToken } = require('./auth-middleware');
const { createIpRateLimiter } = require('./request-limiter');
const crypto = require('node:crypto');

const validText = (value, max = 160) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

function registerStudentRoutes(app, pool, auth) {
  const { authenticateSchoolClient, requireSchoolAdmin } = auth;
  const limitStudentPasswordChange = createIpRateLimiter({
    windowMs: 15 * 60 * 1000, maxRequests: 20, countOnlyFailures: true,
    message: 'Too many password update attempts. Please wait before trying again.'
  });
  const requireStudent = (req, res, next) => {
    if (req.auth?.type !== 'STUDENT') return res.status(403).json({ error: 'A student portal session is required.' });
    return next();
  };
  const requireStudentPasswordChanged = (req, res, next) => {
    if (req.auth?.mustChangePassword) return res.status(428).json({ error: 'Change your initial password before viewing attendance.' });
    return next();
  };

  app.get('/api/student/profile', authenticateSchoolClient, requireStudent, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT st.student_id AS "studentId", st.full_name AS "fullName",
                COALESCE(en.grade_level,st.grade_level) AS "gradeLevel",
                COALESCE(en.section,st.section) AS section, st.sex
         FROM students st
         LEFT JOIN LATERAL (SELECT e.grade_level,e.section FROM student_enrollments e
           JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
           WHERE e.school_id=st.school_id AND e.student_id=st.student_id
             AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED'
           ORDER BY e.created_at DESC LIMIT 1) en ON TRUE
         WHERE st.school_id=$1 AND st.student_id=$2 AND st.active=TRUE`,
        [req.auth.schoolId, req.auth.studentId]
      );
      if (!result.rowCount) return res.status(404).json({ error: 'Student profile not found.' });
      return res.json({ student: result.rows[0], school: { schoolCode: req.auth.schoolCode, schoolName: req.auth.schoolName } });
    } catch (err) {
      logSecurityError('Student profile failed', err);
      return res.status(500).json({ error: 'Could not load student profile.' });
    }
  });

  app.get('/api/student/attendance', authenticateSchoolClient, requireStudent, requireStudentPasswordChanged, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT e.event_id AS "eventId", e.school_date::text AS "schoolDate",
                e.attendance_scope AS scope, e.event_type AS "eventType",
                e.occurred_at_device AS "occurredAt", e.late, e.sync_status AS "syncStatus",
                p.period_name AS "periodName", p.subject_name AS "subjectName",
                COALESCE(ss.subject_category, 'ACADEMIC_SUBJECT') AS "subjectCategory"
         FROM attendance_events e
         LEFT JOIN class_periods p ON p.school_id=e.school_id AND p.period_id=e.period_id
         LEFT JOIN school_subjects ss ON ss.school_id=p.school_id AND ss.subject_id=p.subject_id
         WHERE e.school_id=$1 AND e.student_id=$2 AND e.sync_status='ACCEPTED'
         ORDER BY e.school_date DESC, e.occurred_at_device DESC
         LIMIT 200`, [req.auth.schoolId, req.auth.studentId]
      );
      return res.json({ attendance: result.rows });
    } catch (err) {
      logSecurityError('Student attendance history failed', err);
      return res.status(500).json({ error: 'Could not load your attendance history.' });
    }
  });

  app.post('/api/student/change-password', limitStudentPasswordChange, authenticateSchoolClient, requireStudent, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 256) {
      return res.status(400).json({ error: 'Enter your current password and a new password of at least 12 characters.' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'Choose a new password different from your current password.' });
    }
    const cookieItem = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('__Host-attendigo-student='));
    const activeToken = (cookieItem ? cookieItem.slice('__Host-attendigo-student='.length) : '') || bearerToken(req);
    const currentHash = activeToken ? hashToken(activeToken) : '';
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT a.password_hash, a.locked_until, ss.mfa_version FROM student_accounts a
         JOIN student_sessions ss USING(school_id,student_account_id)
         WHERE a.school_id=$1 AND a.student_account_id=$2 AND a.active=TRUE AND ss.token_hash=$3
           AND ss.revoked_at IS NULL AND ss.expires_at>NOW()
           AND ss.mfa_version::text IS NOT DISTINCT FROM (a.privileged_mfa->>'version')
         FOR UPDATE OF a,ss`,
        [req.auth.schoolId, req.auth.studentAccountId, currentHash]
      );
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student account not found.' });
      }
      if (result.rows[0].locked_until && new Date(result.rows[0].locked_until).getTime() > Date.now()) {
        await client.query('ROLLBACK');
        return res.status(423).json({ error: 'Account temporarily locked. Try again later.' });
      }
      if (!(await verifyPassword(currentPassword, result.rows[0].password_hash))) {
        await client.query('ROLLBACK');
        await pool.query(
          `UPDATE student_accounts
           SET failed_login_attempts = failed_login_attempts + 1,
               locked_until = CASE WHEN failed_login_attempts + 1 >= 5 THEN NOW() + INTERVAL '15 minutes' ELSE locked_until END
           WHERE school_id=$1 AND student_account_id=$2`,
          [req.auth.schoolId, req.auth.studentAccountId]
        ).catch(() => {});
        return res.status(400).json({ error: 'Your current password is incorrect.' });
      }
      const passwordHash = await hashPassword(newPassword);
      await client.query(
        `UPDATE student_accounts SET password_hash=$3, must_change_password=FALSE,
           failed_login_attempts=0, locked_until=NULL, updated_at=NOW()
         WHERE school_id=$1 AND student_account_id=$2`,
        [req.auth.schoolId, req.auth.studentAccountId, passwordHash]
      );
      const revoked = await client.query(
        `UPDATE student_sessions SET revoked_at=NOW()
         WHERE school_id=$1 AND student_account_id=$2 AND revoked_at IS NULL`,
        [req.auth.schoolId, req.auth.studentAccountId]
      );
      const { createOpaqueToken } = require('./auth-security');
      const studentSessionDays = Math.min(30, Math.max(1, Number(process.env.STUDENT_SESSION_DAYS || 7)));
      const nextToken = createOpaqueToken();
      const nextExpiresAt = new Date(Date.now() + studentSessionDays * 86400000);
      await client.query(
        `INSERT INTO student_sessions(token_hash, school_id, student_account_id, expires_at, mfa_version)
         VALUES($1,$2,$3,$4,$5)`,
        [hashToken(nextToken), req.auth.schoolId, req.auth.studentAccountId, nextExpiresAt, result.rows[0].mfa_version]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'STUDENT',NULL,'STUDENT_CHANGE_OWN_PASSWORD','student_account',$2,$3::jsonb)`,
        [req.auth.schoolId, String(req.auth.studentAccountId), JSON.stringify({ revokedOtherSessions: Math.max(0, revoked.rowCount - 1), sessionRotated: true })]
      );
      await client.query('COMMIT');
      const maxAge = Math.max(1, Math.floor((nextExpiresAt.getTime() - Date.now()) / 1000));
      const prev = res.getHeader?.('Set-Cookie');
      const cookies = Array.isArray(prev) ? prev : prev ? [prev] : [];
      res.setHeader?.('Set-Cookie', [...cookies.filter(x => !String(x).startsWith('__Host-attendigo-student=')), '__Host-attendigo-student=' + nextToken + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAge]);
      return res.json({ ok: true, mustChangePassword: false, sessionRotated: true, expiresAt: nextExpiresAt.toISOString() });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Student password update failed', err);
      return res.status(500).json({ error: 'Could not update student password.' });
    } finally {
      client?.release();
    }
  });

  // Admin-only demonstration: issue one strong student portal credential for a
  // synthetic learner. The password is returned ONCE and never logged or stored
  // as plaintext. No ordinary student or real-school accounts can use this route.
  app.post('/api/admin/demo-student-login', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const studentId = 'DEMO-G8-002';
    let school;
    try {
      school = await pool.query("SELECT school_id FROM schools WHERE school_id=$1 AND school_code='DEMO001' AND active=TRUE", [req.auth.schoolId]);
    } catch (error) {
      console.error('Demo school authorization lookup failed:', error.message);
      return res.status(500).json({ error: 'Could not verify the demo school.' });
    }
    if (!school.rowCount) return res.status(404).json({ error: 'Demo student logins are available only for the DEMO001 test school.' });
    const username = studentId;
    const temporaryPassword = 'Demo-' + crypto.randomBytes(18).toString('base64url') + '-8x';
    let passwordHash;
    try { passwordHash = await hashPassword(temporaryPassword); }
    catch (err) { return res.status(500).json({ error: 'Could not generate a demo login.' }); }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const student = await client.query(
        "SELECT student_id FROM students WHERE school_id=$1 AND student_id=$2 AND active=TRUE AND grade_level='Grade 8' AND section='Rizal - DEMO' FOR UPDATE",
        [req.auth.schoolId, studentId]
      );
      if (!student.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'The Grade 8 demo student is missing.' }); }
      const existing = await client.query('SELECT username FROM student_accounts WHERE school_id=$1 AND student_id=$2',[req.auth.schoolId,studentId]);
      if (existing.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This demo learner already has a login. Use Student Management to reset their password if necessary.' });
      }
      await client.query(
        `INSERT INTO student_accounts (school_id,student_id,username,password_hash,must_change_password)
         VALUES ($1,$2,$3,$4,TRUE)`, [req.auth.schoolId,studentId,username,passwordHash]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES ($1,'SCHOOL',$2,'SCHOOL_ADMIN_CREATE_DEMO_STUDENT_LOGIN','student_account',$3,$4::jsonb)`,
        [req.auth.schoolId,req.auth.userId,studentId,JSON.stringify({ demo:true, username })]
      );
      await client.query('COMMIT');
      return res.status(201).json({
        studentId, username, temporaryPassword, mustChangePassword:true,
        note:'Copy this temporary password now. It is displayed only once and must be changed at first sign-in.'
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') return res.status(409).json({ error:'A student login already exists for this demo learner.' });
      console.error('Demo student login creation failed:', err.message);
      return res.status(500).json({ error:'Could not create demo student login.' });
    } finally { client.release(); }
  });

  // School Administrator creates the first student login. Username defaults to Student ID.
  app.post('/api/students/:studentId/account', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const username = validText(req.body?.username, 80) ? req.body.username.trim() : String(req.params.studentId || '').trim();
    const password = req.body?.password;
    if (!validText(username, 80) || typeof password !== 'string' || password.length < 12 || password.length > 256) {
      return res.status(400).json({ error: 'Provide a username and initial password of at least 12 characters.' });
    }
    try {
      const student = await pool.query(
        `SELECT student_id FROM students WHERE school_id=$1 AND student_id=$2 AND active=TRUE`,
        [req.auth.schoolId, req.params.studentId]
      );
      if (!student.rowCount) return res.status(404).json({ error: 'Active student not found.' });
      const passwordHash = await hashPassword(password);
      const created = await pool.query(
        `INSERT INTO student_accounts(school_id, student_id, username, password_hash, must_change_password)
         VALUES($1,$2,$3,$4,TRUE)
         RETURNING student_account_id AS "studentAccountId", student_id AS "studentId", username, active, must_change_password AS "mustChangePassword"`,
        [req.auth.schoolId, req.params.studentId, username, passwordHash]
      );
      await pool.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_CREATE_STUDENT_LOGIN','student_account',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, created.rows[0].studentAccountId,
          JSON.stringify({ studentId: req.params.studentId, username })]
      );
      return res.status(201).json({ account: created.rows[0] });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'A student account or username already exists.' });
      console.error('Student account creation failed:', err.message);
      return res.status(500).json({ error: 'Could not create student account.' });
    }
  });

  app.put('/api/students/:studentId/account/password', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const password = req.body?.password;
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
      return res.status(400).json({ error: 'New password must contain at least 12 characters.' });
    }
    let client;
    try {
      const passwordHash = await hashPassword(password);
      client = await pool.connect();
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE student_accounts SET password_hash=$3, must_change_password=TRUE,
           failed_login_attempts=0, locked_until=NULL, updated_at=NOW()
         WHERE school_id=$1 AND student_id=$2 AND active=TRUE
         RETURNING student_account_id AS "studentAccountId", username`,
        [req.auth.schoolId, req.params.studentId, passwordHash]
      );
      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student account not found.' });
      }
      await client.query(
        `UPDATE student_sessions SET revoked_at=NOW()
         WHERE school_id=$1 AND student_account_id=$2 AND revoked_at IS NULL`,
        [req.auth.schoolId, updated.rows[0].studentAccountId]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_RESET_STUDENT_PASSWORD','student_account',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, updated.rows[0].studentAccountId,
          JSON.stringify({ studentId: req.params.studentId, username: updated.rows[0].username })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, username: updated.rows[0].username, mustChangePassword: true });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Student password reset failed', err);
      return res.status(500).json({ error: 'Could not reset student password.' });
    } finally {
      client?.release();
    }
  });
}

module.exports = { registerStudentRoutes };
