const { hashPassword, verifyPassword, createOpaqueToken, hashToken, logSecurityError, rollbackTransaction } = require('./auth-security');
const { bearerToken } = require('./auth-middleware');

function validString(value, max = 160) {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}

// SQL identifiers below are fixed application metadata, never request values.
const LOGIN_ACCOUNTS = Object.freeze({
  school: { table: 'school_users', id: 'user_id', principalType: 'SCHOOL' },
  student: { table: 'student_accounts', id: 'student_account_id', principalType: 'STUDENT' },
  platform: { table: 'platform_users', id: 'user_id', principalType: 'PLATFORM' }
});

function registerAuthRoutes(app, pool) {
  const sessionHours = Number(process.env.AUTH_SESSION_HOURS || 12);
  if (!Number.isFinite(sessionHours) || sessionHours < 1 || sessionHours > 24) {
    throw new Error('AUTH_SESSION_HOURS must be a number between 1 and 24.');
  }
  let dummyPasswordHash;
  async function checkUnknownAccount(password) {
    dummyPasswordHash ||= hashPassword(createOpaqueToken());
    await verifyPassword(password, await dummyPasswordHash);
  }

  async function issueSession(client, account, school, config) {
    const token = createOpaqueToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + sessionHours * 60 * 60 * 1000);
    if (config.principalType === 'STUDENT') {
      await client.query(
        `INSERT INTO student_sessions(token_hash, school_id, student_account_id, expires_at)
         VALUES($1,$2,$3,$4)`,
        [tokenHash, school.school_id, account.student_account_id, expiresAt]
      );
    } else {
      await client.query(
        `INSERT INTO user_sessions
         (token_hash, principal_type, school_id, school_user_id, platform_user_id, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [tokenHash, config.principalType, school?.school_id || null,
          config.principalType === 'SCHOOL' ? account.user_id : null,
          config.principalType === 'PLATFORM' ? account.user_id : null, expiresAt]
      );
    }
    return { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString() };
  }

  async function recordFailedLogin(client, config, accountId) {
    await client.query(
      `UPDATE ${config.table}
       SET failed_login_attempts = CASE
             WHEN locked_until IS NOT NULL AND locked_until <= statement_timestamp() THEN 1
             ELSE LEAST(failed_login_attempts + 1, 5)
           END,
           locked_until = CASE
             WHEN locked_until IS NOT NULL AND locked_until <= statement_timestamp() THEN NULL
             WHEN failed_login_attempts + 1 >= 5 THEN statement_timestamp() + INTERVAL '15 minutes'
             ELSE locked_until
           END
       WHERE ${config.id} = $1`,
      [accountId]
    );
  }

  function login(kind) {
    const config = LOGIN_ACCOUNTS[kind];
    return async (req, res) => {
      const { schoolCode, username, password } = req.body || {};
      if (!validString(username, 80) || typeof password !== 'string' ||
          password.length < 1 || password.length > 256 ||
          (kind !== 'platform' && !validString(schoolCode, 80))) {
        return res.status(400).json({ error: kind === 'platform'
          ? 'Username and password are required.' : 'School code, username, and password are required.' });
      }
      let client;
      try {
        client = await pool.connect();
        await client.query('BEGIN');
        const finish = async (status, body) => {
          await client.query('COMMIT');
          return res.status(status).json(body);
        };
        let school;
        if (kind !== 'platform') {
          const result = await client.query(
            `SELECT school_id, school_code, school_name
             FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE`,
            [schoolCode.trim()]
          );
          if (!result.rowCount) {
            await checkUnknownAccount(password);
            return await finish(401, { error: 'Invalid login credentials.' });
          }
          school = result.rows[0];
        }
        let result;
        if (kind === 'student') {
          result = await client.query(
            `SELECT sa.student_account_id, sa.student_id, sa.username, sa.password_hash,
                    sa.active, sa.must_change_password, sa.failed_login_attempts, sa.locked_until,
                    st.full_name, st.grade_level, st.section
             FROM student_accounts sa
             JOIN students st ON st.school_id=sa.school_id AND st.student_id=sa.student_id AND st.active=TRUE
             WHERE sa.school_id=$1 AND lower(sa.username)=lower($2)
             LIMIT 1 FOR UPDATE OF sa`,
            [school.school_id, username.trim()]
          );
        } else if (kind === 'school') {
          result = await client.query(
            `SELECT user_id, username, display_name, password_hash, role, teacher_designations,
                    active, failed_login_attempts, locked_until
             FROM school_users WHERE school_id=$1 AND lower(username)=lower($2)
             LIMIT 1 FOR UPDATE`,
            [school.school_id, username.trim()]
          );
        } else {
          result = await client.query(
            `SELECT user_id, username, display_name, password_hash, active, failed_login_attempts, locked_until
             FROM platform_users WHERE lower(username)=lower($1)
             LIMIT 1 FOR UPDATE`,
            [username.trim()]
          );
        }
        if (!result.rowCount || !result.rows[0].active) {
          await checkUnknownAccount(password);
          return await finish(401, { error: 'Invalid login credentials.' });
        }
        const account = result.rows[0];
        if (account.locked_until && new Date(account.locked_until).getTime() > Date.now()) {
          return await finish(423, { error: 'Account temporarily locked. Try again later.' });
        }
        if (!(await verifyPassword(password, account.password_hash))) {
          await recordFailedLogin(client, config, account[config.id]);
          return await finish(401, { error: 'Invalid login credentials.' });
        }
        await client.query(
          `UPDATE ${config.table} SET failed_login_attempts=0, locked_until=NULL,
             last_login_at=NOW(), updated_at=NOW() WHERE ${config.id}=$1`,
          [account[config.id]]
        );
        // Keep the account row locked through session creation, so password resets
        // cannot finish between password verification and issuing a fresh session.
        const session = await issueSession(client, account, school, config);
        const user = {
          userId: account[config.id], username: account.username,
          displayName: kind === 'student' ? account.full_name : account.display_name,
          role: kind === 'platform' ? 'SUPER_ADMIN' : kind === 'student' ? 'STUDENT' : account.role
        };
        if (school) Object.assign(user, {
          schoolId: school.school_id, schoolCode: school.school_code, schoolName: school.school_name
        });
        if (kind === 'school') user.teacherDesignations = Array.isArray(account.teacher_designations) ? account.teacher_designations : [];
        if (kind === 'student') Object.assign(user, {
          studentAccountId: account.student_account_id, studentId: account.student_id,
          gradeLevel: account.grade_level, section: account.section,
          mustChangePassword: Boolean(account.must_change_password)
        });
        return await finish(200, { ...session, user });
      } catch (error) {
        client = await rollbackTransaction(client);
        logSecurityError(`${kind} login failed`, error);
        return res.status(500).json({ error: 'Login service unavailable.' });
      } finally {
        client?.release();
      }
    };
  }

  app.post('/api/auth/school/login', login('school'));
  app.post('/api/auth/student/login', login('student'));
  app.post('/api/auth/platform/login', login('platform'));

  app.get('/api/auth/me', async (req, res) => {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    try {
      const tokenHash = hashToken(token);
      const result = await pool.query(
        `SELECT us.session_id, us.principal_type, us.school_id,
                pu.user_id AS platform_user_id, pu.username AS platform_username,
                pu.display_name AS platform_display_name,
                su.user_id AS school_user_id, su.username AS school_username,
                su.display_name AS school_display_name, su.role AS school_role,
                su.teacher_designations AS school_teacher_designations,
                s.school_code, s.school_name
         FROM user_sessions us
         LEFT JOIN platform_users pu ON pu.user_id=us.platform_user_id AND pu.active=TRUE
         LEFT JOIN school_users su ON su.user_id=us.school_user_id AND su.school_id=us.school_id AND su.active=TRUE
         LEFT JOIN schools s ON s.school_id=us.school_id AND s.active=TRUE
         WHERE us.token_hash=$1 AND us.revoked_at IS NULL AND us.expires_at>NOW()
           AND ((us.principal_type='PLATFORM' AND pu.user_id IS NOT NULL)
             OR (us.principal_type='SCHOOL' AND su.user_id IS NOT NULL AND s.school_id IS NOT NULL))`,
        [tokenHash]
      );
      if (!result.rowCount) {
        const studentSession = await pool.query(
          `SELECT ss.session_id, ss.school_id, sa.student_account_id, sa.student_id,
                  sa.username, sa.must_change_password, st.full_name, st.grade_level, st.section,
                  s.school_code, s.school_name
           FROM student_sessions ss
           JOIN student_accounts sa ON sa.school_id=ss.school_id AND sa.student_account_id=ss.student_account_id AND sa.active=TRUE
           JOIN students st ON st.school_id=sa.school_id AND st.student_id=sa.student_id AND st.active=TRUE
           JOIN schools s ON s.school_id=ss.school_id AND s.active=TRUE
           WHERE ss.token_hash=$1 AND ss.revoked_at IS NULL AND ss.expires_at>NOW()
           LIMIT 1`, [tokenHash]
        );
        if (!studentSession.rowCount) return res.status(401).json({ error: 'Session is invalid or expired.' });
        const student = studentSession.rows[0];
        await pool.query('UPDATE student_sessions SET last_seen_at=NOW() WHERE session_id=$1', [student.session_id]);
        return res.json({ user: {
          userId: student.student_account_id, studentAccountId: student.student_account_id,
          studentId: student.student_id, username: student.username, displayName: student.full_name,
          role: 'STUDENT', gradeLevel: student.grade_level, section: student.section,
          mustChangePassword: Boolean(student.must_change_password), schoolId: student.school_id,
          schoolCode: student.school_code, schoolName: student.school_name
        }});
      }
      const row = result.rows[0];
      await pool.query('UPDATE user_sessions SET last_seen_at=NOW() WHERE session_id=$1', [row.session_id]);
      if (row.principal_type === 'PLATFORM') {
        return res.json({ user: {
          userId: row.platform_user_id,
          username: row.platform_username,
          displayName: row.platform_display_name,
          role: 'SUPER_ADMIN'
        }});
      }
      return res.json({ user: {
        userId: row.school_user_id,
        username: row.school_username,
        displayName: row.school_display_name,
        role: row.school_role,
        teacherDesignations: Array.isArray(row.school_teacher_designations) ? row.school_teacher_designations : [],
        schoolId: row.school_id,
        schoolCode: row.school_code,
        schoolName: row.school_name
      }});
    } catch (err) {
      logSecurityError('Session lookup failed', err);
      return res.status(500).json({ error: 'Session service unavailable.' });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = bearerToken(req);
    if (!token) return res.status(204).end();
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query(
        'UPDATE user_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',
        [hashToken(token)]
      );
      await client.query(
        'UPDATE student_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',
        [hashToken(token)]
      );
      await client.query('COMMIT');
      return res.status(204).end();
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Logout failed', err);
      return res.status(500).json({ error: 'Logout service unavailable.' });
    } finally { client?.release(); }
  });
}

module.exports = { registerAuthRoutes };
