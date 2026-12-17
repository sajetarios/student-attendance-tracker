'use strict';

const { hashToken, logSecurityError } = require('./auth-security');
const { hasPermission } = require('./role-permissions');

function bearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || header.length > 520 || /[\r\n]/.test(header)) return '';
  const match = /^Bearer[\t ]+([A-Za-z0-9._~+\/-]+=*)[\t ]*$/i.exec(header);
  return match ? match[1] : '';
}

const burstSessionPaths = new Set([
  '/api/staff-attendance/lunch/redeem',
  '/api/staff-attendance/lunch/challenges',
  '/api/class-qr/check-in',
  '/api/offline/snapshot',
  '/api/class-qr/offline-check-in',
  '/api/gate/offline/reconcile'
]);

// Collect a bounded group before the database read starts. A request arriving
// after dispatch always joins a new read and observes current session state.
function batchSessionWork(work, { maxSize = 64, delayMs = 6, maxInFlight = Infinity, maxPending = Infinity } = {}) {
  const pending = new Map();
  let scheduled;
  let inFlight = 0;
  function schedule() {
    if (!pending.size || inFlight >= maxInFlight) return;
    if (pending.size >= maxSize) void flush();
    else if (!scheduled) scheduled = setTimeout(() => { void flush(); }, delayMs);
  }
  async function flush() {
    clearTimeout(scheduled);
    scheduled = undefined;
    const group = new Map();
    for (const [key, entry] of pending) {
      group.set(key, entry);
      pending.delete(key);
      if (group.size >= maxSize) break;
    }
    inFlight++;
    try {
      const results = await work([...group.keys()]);
      for (const [key, query] of group) query.resolve(results?.get(key) || null);
    } catch (error) {
      for (const query of group.values()) query.reject(error);
    } finally {
      inFlight--;
      schedule();
    }
  }
  return key => {
    const existing = pending.get(key);
    if (existing) return existing.promise;
    if (pending.size >= maxPending) {
      return Promise.reject(Object.assign(new Error('Session validation is busy.'), { code: 'AUTH_QUEUE_FULL' }));
    }
    let resolve, reject;
    const promise = new Promise((onSuccess, onFailure) => {
      resolve = onSuccess;
      reject = onFailure;
    });
    pending.set(key, { promise, resolve, reject });
    schedule();
    return promise;
  };
}

const schoolSessionSql = batch => `SELECT us.token_hash AS lookup_hash, us.session_id, us.principal_type, us.school_id,
         (us.last_seen_at IS NULL OR us.last_seen_at < NOW() - INTERVAL '5 minutes') AS needs_touch,
         su.user_id, su.role, su.username, su.display_name, su.teacher_designations,
         su.department_id, su.must_change_password, d.department_name, d.department_code,
         s.school_code, s.school_name
  FROM user_sessions us
  JOIN school_users su
    ON su.user_id = us.school_user_id
   AND su.school_id = us.school_id
   AND su.active = TRUE
  JOIN schools s ON s.school_id = us.school_id AND s.active = TRUE
  LEFT JOIN school_departments d
    ON d.school_id=su.school_id AND d.department_id=su.department_id
  WHERE us.token_hash ${batch ? '= ANY($1::text[])' : '= $1'}
    AND us.principal_type = 'SCHOOL'
    AND us.revoked_at IS NULL
    AND us.expires_at > NOW()
    AND us.mfa_version::text IS NOT DISTINCT FROM (su.privileged_mfa->>'version')
    AND (us.session_version IS NULL OR us.session_version = su.session_version)
  ${batch ? '' : 'LIMIT 1'}`;

const studentSessionSql = batch => `SELECT ss.token_hash AS lookup_hash, ss.session_id, ss.school_id, sa.student_account_id, sa.student_id,
         (ss.last_seen_at IS NULL OR ss.last_seen_at < NOW() - INTERVAL '5 minutes') AS needs_touch,
         sa.username, sa.must_change_password, st.full_name, st.grade_level, st.section,
         s.school_code, s.school_name
  FROM student_sessions ss
  JOIN student_accounts sa ON sa.school_id=ss.school_id AND sa.student_account_id=ss.student_account_id AND sa.active=TRUE
  JOIN students st ON st.school_id=sa.school_id AND st.student_id=sa.student_id AND st.active=TRUE
  JOIN schools s ON s.school_id=ss.school_id AND s.active=TRUE
  WHERE ss.token_hash ${batch ? '= ANY($1::text[])' : '= $1'}
    AND ss.revoked_at IS NULL AND ss.expires_at>NOW()
    AND ss.mfa_version::text IS NOT DISTINCT FROM (sa.privileged_mfa->>'version')
  ${batch ? '' : 'LIMIT 1'}`;

function createAuthMiddleware(pool) {
  function batchLookup(sql, options) {
    return batchSessionWork(async hashes => {
      const { rows } = await pool.query(sql, [hashes]);
      return new Map(rows.map(row => [row.lookup_hash, row]));
    }, options);
  }
  function sessionActivity(table) {
    const stale = "last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '5 minutes'";
    const batch = batchSessionWork(async ids => {
      await pool.query(`WITH due AS (
        SELECT session_id FROM ${table}
         WHERE session_id=ANY($1::uuid[]) AND (${stale})
         ORDER BY session_id FOR UPDATE
      )
      UPDATE ${table} s SET last_seen_at=NOW() FROM due WHERE s.session_id=due.session_id`, [ids]);
    });
    return (sessionId, burst) => burst ? batch(sessionId)
      : pool.query(`UPDATE ${table} SET last_seen_at=NOW() WHERE session_id=$1 AND (${stale})`, [sessionId]);
  }
  const schoolSessionBatch = batchLookup(schoolSessionSql(true), { maxSize: 64, delayMs: 6, maxInFlight: 4, maxPending: 2048 });
  const studentSessionBatch = batchLookup(studentSessionSql(true), { maxSize: 64, delayMs: 6, maxInFlight: 4, maxPending: 2048 });
  // Lunch redemptions and presenter rotations without an outbox owner check can read the current
  // session and refresh stale activity in one database statement.
  // Keep excess work in the batching queue so it can share a read when a
  // connection becomes available instead of queuing many small pool requests.
  const lunchSessionBatch = batchLookup(`WITH authorized AS MATERIALIZED (
    ${schoolSessionSql(true)}
  ), due AS (
    SELECT s.session_id FROM user_sessions s JOIN authorized a USING (session_id)
    WHERE a.needs_touch AND (s.last_seen_at IS NULL OR s.last_seen_at < NOW() - INTERVAL '5 minutes')
    ORDER BY s.session_id FOR UPDATE OF s
  ), touched AS (
    UPDATE user_sessions s SET last_seen_at=NOW() FROM due WHERE s.session_id=due.session_id
  )
  SELECT * FROM authorized`, { maxSize: 128, delayMs: 9, maxInFlight: 2, maxPending: 2048 });
  // On classroom bursts, validate student sessions and refresh due activity
  // in one bounded read/write. A possible staff credential always goes through
  // the normal staff-first path. No identity is cached between dispatches.
  const classStudentBatch = batchLookup(`WITH authorized AS MATERIALIZED (
    ${studentSessionSql(true)}
    AND NOT EXISTS (SELECT 1 FROM user_sessions us WHERE us.token_hash=ss.token_hash)
  ), due AS (
    SELECT s.session_id FROM student_sessions s JOIN authorized a USING (session_id)
    WHERE a.needs_touch AND NOT a.must_change_password
      AND (s.last_seen_at IS NULL OR s.last_seen_at < NOW() - INTERVAL '5 minutes')
    ORDER BY s.session_id FOR UPDATE OF s
  ), touched AS (
    UPDATE student_sessions s SET last_seen_at=NOW() FROM due WHERE s.session_id=due.session_id
  )
  SELECT * FROM authorized`, { maxSize: 128, delayMs: 6, maxInFlight: 2, maxPending: 2048 });
  const touchSchoolSession = sessionActivity('user_sessions');
  const touchStudentSession = sessionActivity('student_sessions');
  const staffBrowserToken=req=>{const item=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-attendigo-staff='));return item?item.slice('__Host-attendigo-staff='.length):'';};
  const studentBrowserToken=req=>{const item=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-attendigo-student='));return item?item.slice('__Host-attendigo-student='.length):'';};
  const staffBrowserMismatch=(req)=>{const browser=staffBrowserToken(req),bearer=bearerToken(req);return Boolean(browser&&bearer&&browser!==bearer);};
  const studentBrowserMismatch=(req)=>{const browser=studentBrowserToken(req),bearer=bearerToken(req);return Boolean(browser&&bearer&&browser!==bearer);};

  async function authenticatePlatform(req, res, next) {
    const token = staffBrowserToken(req) || bearerToken(req);
    if (!token || staffBrowserMismatch(req)) return res.status(401).json({ error: 'Platform authentication required.' });
    try {
      const result = await pool.query(
        `SELECT us.session_id, pu.user_id, pu.username, pu.display_name
         FROM user_sessions us
         JOIN platform_users pu ON pu.user_id=us.platform_user_id AND pu.active=TRUE
         WHERE us.token_hash=$1 AND us.principal_type='PLATFORM'
           AND us.revoked_at IS NULL AND us.expires_at>NOW()
           AND us.mfa_version::text IS NOT DISTINCT FROM (pu.privileged_mfa->>'version')
           AND (us.session_version IS NULL OR us.session_version = pu.session_version)
         LIMIT 1`, [hashToken(token)]
      );
      if (!result.rowCount) return res.status(401).json({ error: 'Platform session is invalid or expired.' });
      const row = result.rows[0];
      await pool.query("UPDATE user_sessions SET last_seen_at=NOW() WHERE session_id=$1 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '5 minutes')", [row.session_id]);
      req.auth = { type: 'PLATFORM_USER', principalType: 'PLATFORM', userId: row.user_id, sessionId: row.session_id,
        username: row.username, displayName: row.display_name, role: 'SUPER_ADMIN' };
      return next();
    } catch (err) {
      logSecurityError('Platform authentication failed:', err);
      return res.status(500).json({ error: 'Platform authentication service unavailable.' });
    }
  }

  function requirePlatformAdmin(req, res, next) {
    if (req.auth?.type !== 'PLATFORM_USER' || req.auth.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Platform Administrator access is required.' });
    }
    return next();
  }

  async function authenticateSchoolClient(req, res, next) {
    const expectedOwner=req.headers['x-attendigo-queue-owner'];
    const staffToken = staffBrowserToken(req);
    const studentToken = studentBrowserToken(req);
    const bearer = bearerToken(req);
    const token = staffToken || studentToken || bearer;
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    if (staffBrowserMismatch(req) || studentBrowserMismatch(req)) {
      return res.status(401).json({ error: 'Another account is active in this browser. Sign in again.' });
    }
    const tokenHash = hashToken(token);
    const studentCookieOnly = !staffToken && Boolean(studentToken);
    try {
      const burst = burstSessionPaths.has(req.path);
      const touchedWithLookup = !studentCookieOnly && (req.path === '/api/staff-attendance/lunch/redeem' || req.path === '/api/staff-attendance/lunch/challenges') && expectedOwner === undefined;
      const classroom = !staffToken && expectedOwner === undefined && req.path === '/api/class-qr/check-in'
        ? await classStudentBatch(tokenHash) : null;
      const schoolRow = studentCookieOnly || classroom ? null
        : touchedWithLookup ? await lunchSessionBatch(tokenHash)
        : burst ? await schoolSessionBatch(tokenHash)
          : (await pool.query(schoolSessionSql(false), [tokenHash])).rows[0];
      if (schoolRow) {
        const row = schoolRow;
        if(expectedOwner!==undefined && expectedOwner!==String(row.school_id)+':'+String(row.user_id))return res.status(401).json({error:'Sign in as the owner of these device records.'});
        // The authenticated read uses the database clock. Keep the update's
        // time predicate so concurrent requests cannot both touch the row.
        if (row.needs_touch && !touchedWithLookup) await touchSchoolSession(row.session_id, burst);
        req.auth = {
          type: 'SCHOOL_USER',
          principalType: 'SCHOOL',
          sessionId: row.session_id,
          mustChangePassword: Boolean(row.must_change_password),
          schoolId: row.school_id,
          userId: row.user_id,
          role: row.role,
          teacherDesignations: Array.isArray(row.teacher_designations) ? row.teacher_designations : [],
          departmentId: row.department_id || null,
          departmentName: row.department_name || null,
          departmentCode: row.department_code || null,
          username: row.username,
          displayName: row.display_name,
          schoolCode: row.school_code,
          schoolName: row.school_name
        };
        if (row.must_change_password &&
            !['/api/auth/school/change-password', '/api/school/branding', '/api/school/logo'].includes(req.path)) {
          return res.status(428).json({ error: 'Password update required before accessing this account.' });
        }
        return next();
      }

      const studentRow = classroom || (burst ? await studentSessionBatch(tokenHash)
        : (await pool.query(studentSessionSql(false), [tokenHash])).rows[0]);
      if (studentRow) {
        const row = studentRow;
        if (expectedOwner !== undefined && expectedOwner !== String(row.school_id) + ':' + String(row.student_account_id)) {
          return res.status(401).json({ error: 'Sign in as the owner of these device records.' });
        }
        const allowedBeforeStudentPasswordChange = new Set([
          '/api/student/change-password',
          '/api/student/profile',
          '/api/auth/me',
          '/api/auth/logout',
          '/api/school/branding',
          '/api/school/logo'
        ]);
        if (row.must_change_password && (expectedOwner !== undefined || !allowedBeforeStudentPasswordChange.has(req.path))) {
          return res.status(428).json({ error: 'Password update required before accessing this account.' });
        }
        if (row.needs_touch && !classroom) await touchStudentSession(row.session_id, burst);
        req.auth = {
          type: 'STUDENT', principalType: 'STUDENT', schoolId: row.school_id,
          sessionId: row.session_id,
          studentAccountId: row.student_account_id, studentId: row.student_id,
          role: 'STUDENT', username: row.username, displayName: row.full_name,
          mustChangePassword: Boolean(row.must_change_password), gradeLevel: row.grade_level, section: row.section,
          schoolCode: row.school_code, schoolName: row.school_name
        };
        return next();
      }

      if (expectedOwner !== undefined) return res.status(401).json({ error: 'A matching staff or student session is required to synchronize device records.' });

      const device = await pool.query(
        `SELECT c.credential_id, c.school_id, c.device_id, c.device_name,
                s.school_code, s.school_name
         FROM device_api_credentials c
         JOIN schools s ON s.school_id=c.school_id AND s.active=TRUE
         JOIN attendance_devices d
           ON d.school_id=c.school_id AND d.device_id=c.device_id AND d.active=TRUE
         WHERE c.token_hash=$1 AND c.active=TRUE AND c.revoked_at IS NULL
           AND (c.expires_at IS NULL OR c.expires_at > NOW())
         LIMIT 1`,
        [tokenHash]
      );
      if (!device.rowCount) return res.status(401).json({ error: 'Invalid or expired credentials.' });
      const row = device.rows[0];
      await pool.query(
        "UPDATE device_api_credentials SET last_used_at=NOW() WHERE credential_id=$1 AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '5 minutes')",
        [row.credential_id]
      );
      await pool.query(
        "UPDATE attendance_devices SET last_seen_at=NOW() WHERE school_id=$1 AND device_id=$2 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '5 minutes')",
        [row.school_id, row.device_id]
      );
      req.auth = {
        type: 'DEVICE',
        principalType: 'DEVICE',
        schoolId: row.school_id,
        deviceId: row.device_id,
        deviceName: row.device_name,
        schoolCode: row.school_code,
        schoolName: row.school_name
      };
      return next();
    } catch (err) {
      if (err?.code === 'AUTH_QUEUE_FULL') return res.status(503).json({ error: 'Authentication service unavailable.' });
      logSecurityError('Authentication middleware failed:', err);
      return res.status(500).json({ error: 'Authentication service unavailable.' });
    }
  }

  function requireSchoolRoles(...roles) {
    return (req, res, next) => {
      if (!req.auth || req.auth.type !== 'SCHOOL_USER') {
        return res.status(401).json({ error: 'A school user session is required.' });
      }
      if (!roles.includes(req.auth.role)) {
        return res.status(403).json({ error: 'You do not have permission to perform this action.' });
      }
      return next();
    };
  }

  function requireSchoolPermission(permission) {
    return (req, res, next) => {
      if (req.auth?.type === 'DEVICE' && permission === 'students.view.all') return next();
      if (!req.auth || req.auth.type !== 'SCHOOL_USER') {
        return res.status(401).json({ error: 'A school user session is required.' });
      }
      const scopedRosterPermission = permission === 'students.view.all' && hasPermission(req.auth.role, 'students.view.assigned');
      if (!hasPermission(req.auth.role, permission) && !scopedRosterPermission) {
        return res.status(403).json({ error: 'You do not have permission to perform this action.' });
      }
      return next();
    };
  }

  function requireTeacherDesignations(...designations) {
    return (req, res, next) => {
      if (!req.auth || req.auth.type !== 'SCHOOL_USER' || req.auth.role !== 'TEACHER') {
        return res.status(403).json({ error: 'A teacher account is required for this action.' });
      }
      const granted = Array.isArray(req.auth.teacherDesignations) ? req.auth.teacherDesignations : [];
      if (!designations.every(item => granted.includes(item))) {
        return res.status(403).json({ error: 'Your teacher account does not have the required designation.' });
      }
      return next();
    };
  }

  function requireSchoolClient(req, res, next) {
    if (!req.auth || !['SCHOOL_USER', 'DEVICE'].includes(req.auth.type)) {
      return res.status(401).json({ error: 'School authentication is required.' });
    }
    return next();
  }

  return { authenticateSchoolClient, requireSchoolRoles, requireSchoolPermission, requireTeacherDesignations, requireSchoolClient, authenticatePlatform, requirePlatformAdmin };
}

module.exports = { createAuthMiddleware, bearerToken };
