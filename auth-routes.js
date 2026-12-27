const workspacePolicy = require('./public/workspace-policy');
const { hashPassword, verifyPassword, createOpaqueToken, hashToken, rollbackTransaction, logSecurityError } = require('./auth-security');
const { createIpRateLimiter } = require('./request-limiter');
const { canonicalStudentLoginUsername } = require('./generated-record-ids');
const { issueOfflineLease, offlineAuthorizationContext, LeaseError } = require('./offline-authorization-lease');
const { principal, verifyLoginFactor } = require('./privileged-mfa');

function validString(value, max = 160) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
}

function bearerToken(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return match ? match[1].trim() : '';
}

function registerAuthRoutes(app, pool, {
  passwords = {hashPassword, verifyPassword},
  limiter = createIpRateLimiter
} = {}) {
  const sessionHours = Math.min(24, Math.max(1, Number(process.env.AUTH_SESSION_HOURS || 12)));
  const studentSessionDays = Math.min(30,Math.max(1,Number(process.env.STUDENT_SESSION_DAYS||7)));
  const studentCookie='__Host-attendigo-student';
  const staffCookie='__Host-attendigo-staff';
  const staffCookieToken=req=>{const item=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(staffCookie+'='));return item?item.slice(staffCookie.length+1):'';};
  const clearStaffCookie=res=>{
    const previous=res.getHeader('Set-Cookie');
    const cookies=Array.isArray(previous)?previous:previous?[previous]:[];
    res.setHeader('Set-Cookie',[...cookies.filter(x=>!String(x).startsWith(staffCookie+'=')),staffCookie+'=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0']);
  };
  async function checkStaffBrowserAccount(req,principalType,userId){
    const existing=staffCookieToken(req);
    if(!existing)return true;
    const result=await pool.query('SELECT principal_type,school_user_id,platform_user_id FROM user_sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>NOW() LIMIT 1',[hashToken(existing)]);
    if(!result.rowCount)return true;
    const row=result.rows[0];
    return row.principal_type===principalType && String(principalType==='SCHOOL'?row.school_user_id:row.platform_user_id)===String(userId);
  }
  async function revokePriorStaffBrowserSession(req){
    const existing=staffCookieToken(req);
    if(existing)await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',[hashToken(existing)]);
  }
  function setStaffCookie(res,token){
    const previous=res.getHeader('Set-Cookie');
    const cookies=Array.isArray(previous)?previous:previous?[previous]:[];
    // A persistent HttpOnly cookie survives a browser restart, but never outlives
    // the server-side session. Logout and revocation still invalidate the token.
    const maxAgeSeconds = Math.floor(sessionHours * 60 * 60);
    res.setHeader('Set-Cookie',[...cookies.filter(x=>!String(x).startsWith(staffCookie+'=')),staffCookie+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+maxAgeSeconds]);
  }
  
  const cookieOptions='Path=/; HttpOnly; Secure; SameSite=Lax';
  const cookieToken=req=>{const raw=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(studentCookie+'='));return raw?raw.slice(studentCookie.length+1):'';};
  function clearStudentCookie(res){
    const previous=res.getHeader('Set-Cookie');
    const cookies=Array.isArray(previous)?previous:previous?[previous]:[];
    res.setHeader('Set-Cookie',[...cookies.filter(x=>!String(x).startsWith(studentCookie+'=')),studentCookie+'=; '+cookieOptions+'; Max-Age=0']);
  }
  async function endStudentBrowserSession(req,res){
    const token=cookieToken(req);
    if(token)await pool.query('UPDATE student_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',[hashToken(token)]);
    clearStudentCookie(res);
  }
  async function ensureNoOtherStudent(req){
    const existing=cookieToken(req);
    if(!existing)return true;
    const active=await pool.query('SELECT session_id FROM student_sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>NOW() LIMIT 1',[hashToken(existing)]);
    return !active.rowCount;
  }
  // Normal school-day sign-ins must not exhaust a shared school/proxy IP
  // quota. Keep a bounded aggregate failure budget and a separate account
  // budget, in addition to the existing database-backed five-failure lock.
  // Do not trust arbitrary forwarded IP headers.
  const loginWindowMs = 15 * 60 * 1000;
  const message = 'Too many sign-in attempts. Please wait before trying again.';
  const limitSchoolNetwork = limiter({
    windowMs: loginWindowMs, maxRequests: 300, countOnlyFailures: true, message
  });
  const limitPlatformNetwork = limiter({
    windowMs: loginWindowMs, maxRequests: 60, countOnlyFailures: true, message
  });
  const normalize = value => validString(value, 256) ? value.trim().toLowerCase() : '';
  const limitAccount = limiter({
    windowMs: loginWindowMs, maxRequests: 10, countOnlyFailures: true, message,
    keyForRequest: req => JSON.stringify([
      req.path, req.path === '/api/auth/platform/login' ? '' : normalize(req.body?.schoolCode),
      req.path === '/api/auth/student/login' ? normalize(canonicalStudentLoginUsername(normalize(req.body?.username))) : normalize(req.body?.username)
    ])
  });
  function accountLockResponse(res, lockedUntil) {
    const seconds = Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 1000));
    res.setHeader('Retry-After', String(seconds));
    return res.status(423).json({ error: 'Account temporarily locked. Try again later.' });
  }

  const wantsCookieOnly = req => String(req.get?.('x-attendigo-cookie-auth') || req.headers?.['x-attendigo-cookie-auth'] || '') === '1';
  const sessionResponse = (req, session) => wantsCookieOnly(req)
    ? { cookieAuthenticated: true, tokenType: 'Cookie', expiresAt: session.expiresAt }
    : session;
  // Valid scrypt format hash used to equalize response timing on missing principals.
  const DUMMY_PASSWORD_HASH = ['scrypt',16384,8,1,Buffer.alloc(16).toString('base64url'),Buffer.alloc(64).toString('base64url')].join('$');
  const timingEqualize = () => passwords.verifyPassword('timing-equalization-probe', DUMMY_PASSWORD_HASH).catch(() => false);
  async function recordAuthAudit({ schoolId = null, actorType = 'SCHOOL', actorUserId = null, action, entityType = 'auth_session', entityId = null, details = {} }) {
    try {
      await pool.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [schoolId, actorType, actorUserId, action, entityType, entityId ? String(entityId) : null, JSON.stringify(details)]
      );
    } catch { /* Never break login/logout if audit table is unavailable in minimal mocks */ }
  }
  const privilegedMfaRoles = new Set(['SCHOOL_ADMIN', 'PRINCIPAL', 'DEPARTMENT_HEAD', 'SUPER_ADMIN']);
  const mfaRequiredForRole = role => process.env.ATTENDIGO_REQUIRE_PRIVILEGED_MFA === 'true' && Boolean(process.env.ATTENDIGO_MFA_KEY_BASE64) && privilegedMfaRoles.has(role);

  async function issueSession({ principalType, schoolId = null, schoolUserId = null, platformUserId = null, mfaVersion = null, sessionVersion = null }) {
    const token = createOpaqueToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + sessionHours * 60 * 60 * 1000);
    await pool.query(
      `INSERT INTO user_sessions
       (token_hash, principal_type, school_id, school_user_id, platform_user_id, expires_at, mfa_version, session_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tokenHash, principalType, schoolId, schoolUserId, platformUserId, expiresAt, mfaVersion, sessionVersion]
    );
    return { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString() };
  }

  function factorRequired(res, factor) {
    if (factor.unavailable) return res.status(503).json({error:'Second-factor verification is unavailable.'});
    if (factor.required) return res.status(202).json({mfaRequired:true});
    return res.status(401).json({mfaRequired:true,error:'Invalid or already used authenticator or recovery code.'});
  }

  async function recordFailedLogin(table, userId) {
    // Student accounts use student_account_id, unlike staff/platform user_id.
    // Selecting the primary key explicitly prevents a missing-column error
    // from turning invalid student credentials into an HTTP 500 response.
    const primaryKeys = Object.freeze({
      school_users: 'user_id',
      platform_users: 'user_id',
      student_accounts: 'student_account_id'
    });
    const primaryKey = primaryKeys[table];
    if (!primaryKey) throw new Error('Unsupported login principal.');
    await pool.query(
      `UPDATE ${table}
       SET failed_login_attempts = LEAST(failed_login_attempts + 1, 5),
           locked_until = CASE
             WHEN failed_login_attempts + 1 >= 5 THEN NOW() + INTERVAL '15 minutes'
             ELSE locked_until
           END
       WHERE ${primaryKey} = $1`,
      [userId]
    );
  }

  app.post('/api/auth/school/login', limitSchoolNetwork, limitAccount, async (req, res) => {
    const { schoolCode, username, password } = req.body || {};
    if (![schoolCode, username, password].every(v => validString(v, 256))) {
      return res.status(400).json({ error: 'School code, username, and password are required.' });
    }
    try {
      const schoolResult = await pool.query(
        `SELECT school_id, school_code, school_name
         FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE`,
        [schoolCode.trim()]
      );
      if (!schoolResult.rowCount) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      const school = schoolResult.rows[0];
      const userResult = await pool.query(
        `SELECT su.user_id, su.username, su.display_name, su.password_hash, su.role, su.teacher_designations, su.department_id, d.department_code, su.active, su.must_change_password,
                failed_login_attempts, locked_until, su.privileged_mfa, su.session_version
         FROM school_users su
         LEFT JOIN school_departments d ON d.school_id=su.school_id AND d.department_id=su.department_id
         WHERE su.school_id=$1 AND lower(su.username)=lower($2)
         LIMIT 1`,
        [school.school_id, username.trim()]
      );
      if (!userResult.rowCount) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      const user = userResult.rows[0];
      if (!user.active) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
        await recordAuthAudit({ schoolId: school.school_id, actorType: 'SCHOOL', actorUserId: user.user_id, action: 'AUTH_LOGIN_LOCKED', entityId: user.user_id, details: { role: user.role } });
        return accountLockResponse(res, user.locked_until);
      }
      const correct = await passwords.verifyPassword(password, user.password_hash);
      if (!correct) {
        await recordFailedLogin('school_users', user.user_id);
        await recordAuthAudit({ schoolId: school.school_id, actorType: 'SCHOOL', actorUserId: user.user_id, action: 'AUTH_LOGIN_FAILED', entityId: user.user_id, details: { role: user.role } });
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      if(!await checkStaffBrowserAccount(req,'SCHOOL',user.user_id))
        return res.status(409).json({error:'Another staff account is signed in on this browser. Sign out before switching accounts.',accountSwitchRequired:true});
      if(!await ensureNoOtherStudent(req))
        return res.status(409).json({error:'A student is signed in on this browser. Sign out before switching accounts.',accountSwitchRequired:true});
      const factor = await verifyLoginFactor(pool, principal(user.user_id,school.school_id), user, req.body.factor);
      if (factor.version === undefined) {
        if (factor.invalid) {
          await recordFailedLogin('school_users', user.user_id);
          await recordAuthAudit({ schoolId: school.school_id, actorType: 'SCHOOL', actorUserId: user.user_id, action: 'AUTH_MFA_FAILED', entityId: user.user_id, details: { role: user.role } });
        }
        return factorRequired(res,factor);
      }
      await pool.query(
        `UPDATE school_users
         SET failed_login_attempts=0, locked_until=NULL, last_login_at=NOW()
         WHERE user_id=$1`,
        [user.user_id]
      );
      await revokePriorStaffBrowserSession(req);
      await endStudentBrowserSession(req,res);
      const session = await issueSession({
        principalType: 'SCHOOL', schoolId: school.school_id, schoolUserId: user.user_id,
        mfaVersion: factor.version, sessionVersion: user.session_version ?? null
      });
      await recordAuthAudit({ schoolId: school.school_id, actorType: 'SCHOOL', actorUserId: user.user_id, action: 'AUTH_LOGIN_SUCCESS', entityId: user.user_id, details: { role: user.role, mfaEnrolled: Boolean(factor.version) } });
      setStaffCookie(res,session.accessToken);
      return res.json({
        ...sessionResponse(req, session),
        user: {
          userId: user.user_id,
          username: user.username,
          displayName: user.display_name,
          role: user.role,
          teacherDesignations: Array.isArray(user.teacher_designations) ? user.teacher_designations : [],
          departmentId: user.department_id || null,
          departmentCode: user.department_code || null,
          schoolId: school.school_id,
          schoolCode: school.school_code,
          schoolName: school.school_name,
          mustChangePassword: Boolean(user.must_change_password),
          ...(mfaRequiredForRole(user.role) && !factor.version ? { mfaEnrollmentRequired: true } : {})
        }
      });
    } catch (err) {
      logSecurityError('School login failed:', err);
      return res.status(500).json({ error: 'Login service unavailable.' });
    }
  });

  // Student accounts are separate principals and never receive staff or parent permissions.
  app.post('/api/auth/student/login', limitSchoolNetwork, limitAccount, async (req, res) => {
    const { schoolCode, username, password } = req.body || {};
    if (![schoolCode, username, password].every(v => validString(v, 256))) {
      return res.status(400).json({ error: 'School code, student ID/username, and password are required.' });
    }
    try {
      const schoolResult = await pool.query(
        `SELECT school_id, school_code, school_name
         FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE`,
        [schoolCode.trim()]
      );
      if (!schoolResult.rowCount) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      const school = schoolResult.rows[0];
      const accountResult = await pool.query(
        `SELECT sa.student_account_id, sa.student_id, sa.username, sa.password_hash,
                sa.active, sa.must_change_password, sa.failed_login_attempts, sa.locked_until, sa.privileged_mfa,
                s.full_name, s.grade_level, s.section
         FROM student_accounts sa
         JOIN students s ON s.school_id=sa.school_id AND s.student_id=sa.student_id AND s.active=TRUE
         WHERE sa.school_id=$1
           AND (lower(sa.username)=lower($2) OR lower(sa.username)=lower($3))
         ORDER BY CASE WHEN lower(sa.username)=lower($2) THEN 0 ELSE 1 END
         LIMIT 1`,
        [school.school_id, username.trim(), canonicalStudentLoginUsername(username)]
      );
      if (!accountResult.rowCount) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      const account = accountResult.rows[0];
      if (!account.active) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      if (account.locked_until && new Date(account.locked_until).getTime() > Date.now()) {
        await recordAuthAudit({ schoolId: school.school_id, actorType: 'SYSTEM', actorUserId: null, action: 'AUTH_STUDENT_LOGIN_LOCKED', entityType: 'student_account', entityId: account.student_account_id });
        return accountLockResponse(res, account.locked_until);
      }
      const correct = await passwords.verifyPassword(password, account.password_hash);
      if (!correct) {
        await recordFailedLogin('student_accounts', account.student_account_id);
        await recordAuthAudit({ schoolId: school.school_id, actorType: 'SYSTEM', actorUserId: null, action: 'AUTH_STUDENT_LOGIN_FAILED', entityType: 'student_account', entityId: account.student_account_id });
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }

      if(staffCookieToken(req)) {
      const existingStaff=await pool.query('SELECT session_id FROM user_sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>NOW() LIMIT 1',[hashToken(staffCookieToken(req))]);
      if(existingStaff.rowCount)return res.status(409).json({error:'A staff account is signed in on this browser. Sign out before switching to a student.',accountSwitchRequired:true});
    }
    const existingCookie=cookieToken(req);
      if(existingCookie){
        const active=await pool.query(`SELECT ss.student_account_id FROM student_sessions ss WHERE ss.token_hash=$1 AND ss.revoked_at IS NULL AND ss.expires_at>NOW() LIMIT 1`,[hashToken(existingCookie)]);
        if(active.rowCount && String(active.rows[0].student_account_id)!==String(account.student_account_id))
          return res.status(409).json({error:'Another student is signed in on this browser. Sign out of that account to continue.',accountSwitchRequired:true});
      }
      const identity = principal(account.student_account_id, school.school_id, 'STUDENT');
      const factor = await verifyLoginFactor(pool, identity, account, req.body.factor);
      if (factor.version === undefined) {
        if (factor.invalid) {
          await recordFailedLogin('student_accounts', account.student_account_id);
          await recordAuthAudit({schoolId:school.school_id, actorType:'SYSTEM', actorUserId:null,
            action:'AUTH_STUDENT_MFA_FAILED', entityType:'student_account', entityId:account.student_account_id});
        }
        return factorRequired(res, factor);
      }
      await pool.query(
        `UPDATE student_accounts
         SET failed_login_attempts=0, locked_until=NULL, last_login_at=NOW(), updated_at=NOW()
         WHERE student_account_id=$1`, [account.student_account_id]
      );
      if (existingCookie) await endStudentBrowserSession(req,res);
      const token = createOpaqueToken();
      const expiresAt = new Date(Date.now() + studentSessionDays * 86400000);
      await pool.query(
        `INSERT INTO student_sessions(token_hash, school_id, student_account_id, expires_at, mfa_version)
         VALUES($1,$2,$3,$4,$5)`,
        [hashToken(token), school.school_id, account.student_account_id, expiresAt, factor.version]
      );
      await recordAuthAudit({ schoolId: school.school_id, actorType: 'SYSTEM', actorUserId: null, action: 'AUTH_STUDENT_LOGIN_SUCCESS', entityType: 'student_account', entityId: account.student_account_id });
      const studentSetCookie = studentCookie + '=' + token + '; ' + cookieOptions + '; Max-Age=' + Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
      const priorCookies = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
      const existingCookies = Array.isArray(priorCookies) ? priorCookies : priorCookies ? [priorCookies] : [];
      const mergedCookies = [...existingCookies.filter(x => !String(x).startsWith(studentCookie + '=')), studentSetCookie];
      res.setHeader('Set-Cookie', mergedCookies.length === 1 ? mergedCookies[0] : mergedCookies);
      return res.json({
        ...sessionResponse(req, { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString() }),
        user: {
          userId: account.student_account_id,
          studentAccountId: account.student_account_id,
          studentId: account.student_id,
          username: account.username,
          displayName: account.full_name,
          role: 'STUDENT',
          gradeLevel: account.grade_level,
          section: account.section,
          mustChangePassword: Boolean(account.must_change_password),
          schoolId: school.school_id, schoolCode: school.school_code, schoolName: school.school_name
        }
      });
    } catch (err) {
      logSecurityError('Student login failed:', err);
      return res.status(500).json({ error: 'Student login service unavailable.' });
    }
  });

  app.post('/api/auth/platform/login', limitPlatformNetwork, limitAccount, async (req, res) => {
    const { username, password } = req.body || {};
    if (![username, password].every(v => validString(v, 256))) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    try {
      const result = await pool.query(
        `SELECT user_id, username, display_name, password_hash, active, locked_until, privileged_mfa, session_version
         FROM platform_users WHERE lower(username)=lower($1) LIMIT 1`,
        [username.trim()]
      );
      if (!result.rowCount) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      const user = result.rows[0];
      if (!user.active) {
        await timingEqualize();
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
        await recordAuthAudit({ schoolId: null, actorType: 'PLATFORM', actorUserId: user.user_id, action: 'AUTH_PLATFORM_LOGIN_LOCKED', entityId: user.user_id });
        return accountLockResponse(res, user.locked_until);
      }
      const correct = await passwords.verifyPassword(password, user.password_hash);
      if (!correct) {
        await recordFailedLogin('platform_users', user.user_id);
        await recordAuthAudit({ schoolId: null, actorType: 'PLATFORM', actorUserId: user.user_id, action: 'AUTH_PLATFORM_LOGIN_FAILED', entityId: user.user_id });
        return res.status(401).json({ error: 'Invalid login credentials.' });
      }
      if(!await checkStaffBrowserAccount(req,'PLATFORM',user.user_id))
        return res.status(409).json({error:'Another staff account is signed in on this browser. Sign out before switching accounts.',accountSwitchRequired:true});
      if(!await ensureNoOtherStudent(req))
        return res.status(409).json({error:'A student is signed in on this browser. Sign out before switching accounts.',accountSwitchRequired:true});
      const factor = await verifyLoginFactor(pool, principal(user.user_id), user, req.body.factor);
      if (factor.version === undefined) {
        if (factor.invalid) {
          await recordFailedLogin('platform_users', user.user_id);
          await recordAuthAudit({ schoolId: null, actorType: 'PLATFORM', actorUserId: user.user_id, action: 'AUTH_PLATFORM_MFA_FAILED', entityId: user.user_id });
        }
        return factorRequired(res,factor);
      }
      await pool.query(
        `UPDATE platform_users
         SET failed_login_attempts=0, locked_until=NULL, last_login_at=NOW()
         WHERE user_id=$1`,
        [user.user_id]
      );
      await revokePriorStaffBrowserSession(req);
      await endStudentBrowserSession(req,res);
      const session = await issueSession({
        principalType: 'PLATFORM', platformUserId: user.user_id,
        mfaVersion: factor.version, sessionVersion: user.session_version ?? null
      });
      await recordAuthAudit({ schoolId: null, actorType: 'PLATFORM', actorUserId: user.user_id, action: 'AUTH_PLATFORM_LOGIN_SUCCESS', entityId: user.user_id, details: { mfaEnrolled: Boolean(factor.version) } });
      setStaffCookie(res,session.accessToken);
      return res.json({
        ...sessionResponse(req, session),
        user: {
          userId: user.user_id,
          username: user.username,
          displayName: user.display_name,
          role: 'SUPER_ADMIN',
          ...(mfaRequiredForRole('SUPER_ADMIN') && !factor.version ? { mfaEnrollmentRequired: true } : {})
        }
      });
    } catch (err) {
      logSecurityError('Platform login failed:', err);
      return res.status(500).json({ error: 'Login service unavailable.' });
    }
  });


  app.post('/api/auth/school/change-password', limitSchoolNetwork, async (req, res) => {
    const cookie = staffCookieToken(req);
    const bearer = bearerToken(req);
    if (cookie && bearer && cookie !== bearer) {
      return res.status(401).json({ error: 'Your browser session changed. Please sign in again.' });
    }
    const token = cookie || bearer;
    const { currentPassword, newPassword } = req.body || {};
    if (!token || typeof currentPassword !== 'string' || typeof newPassword !== 'string' ||
        newPassword.length < 12 || newPassword.length > 256) {
      return res.status(400).json({ error: 'Provide your temporary password and a new password of at least 12 characters.' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const found = await client.query(
        `SELECT us.session_id, us.school_id, us.mfa_version, su.user_id, su.username, su.display_name,
                su.password_hash, su.must_change_password, su.locked_until, su.role, su.teacher_designations,
                su.department_id, d.department_code, s.school_code, s.school_name
         FROM user_sessions us
         JOIN school_users su ON su.school_id=us.school_id AND su.user_id=us.school_user_id AND su.active=TRUE
         JOIN schools s ON s.school_id=us.school_id AND s.active=TRUE
         LEFT JOIN school_departments d ON d.school_id=su.school_id AND d.department_id=su.department_id
         WHERE us.token_hash=$1 AND us.principal_type='SCHOOL'
           AND us.revoked_at IS NULL AND us.expires_at>NOW()
           AND us.mfa_version::text IS NOT DISTINCT FROM (su.privileged_mfa->>'version')
           AND (us.session_version IS NULL OR us.session_version = su.session_version)
         FOR UPDATE OF su`,
        [hashToken(token)]
      );
      if (!found.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Your temporary sign-in session is invalid or expired. Please contact the administrator.' });
      }
      const account = found.rows[0];
      if (account.locked_until && new Date(account.locked_until).getTime() > Date.now()) {
        await client.query('ROLLBACK');
        return accountLockResponse(res, account.locked_until);
      }
      if (!account.must_change_password) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'A forced password change is not pending for this account.' });
      }
      if (!await passwords.verifyPassword(currentPassword, account.password_hash)) {
        await client.query('ROLLBACK');
        await recordFailedLogin('school_users', account.user_id);
        return res.status(401).json({ error: 'The temporary password is incorrect.' });
      }
      if (await passwords.verifyPassword(newPassword, account.password_hash)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Choose a new password different from the temporary password.' });
      }
      const newHash = await passwords.hashPassword(newPassword);
      const updatedUser = await client.query(
        `UPDATE school_users SET password_hash=$3, must_change_password=FALSE,
           failed_login_attempts=0, locked_until=NULL, session_version=session_version+1,
           updated_at=NOW()
         WHERE school_id=$1 AND user_id=$2
         RETURNING session_version`,
        [account.school_id, account.user_id, newHash]
      );
      const nextSessionVersion = updatedUser.rows?.[0]?.session_version ?? null;
      await client.query(
        `UPDATE user_sessions SET revoked_at=NOW()
         WHERE principal_type='SCHOOL' AND school_id=$1 AND school_user_id=$2 AND revoked_at IS NULL`,
        [account.school_id, account.user_id]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'SCHOOL_USER_COMPLETE_REQUIRED_PASSWORD_CHANGE','school_user',$3,'{}'::jsonb)`,
        [account.school_id, account.user_id, account.user_id]
      );
      await client.query('COMMIT');
      const session = await issueSession({
        principalType: 'SCHOOL', schoolId: account.school_id, schoolUserId: account.user_id,
        mfaVersion: account.mfa_version, sessionVersion: nextSessionVersion
      });
      setStaffCookie(res, session.accessToken);
      return res.json({
        ...sessionResponse(req, session),
        user: {
          userId: account.user_id, username: account.username, displayName: account.display_name,
          role: account.role,
          teacherDesignations: Array.isArray(account.teacher_designations) ? account.teacher_designations : [],
          departmentId: account.department_id || null, departmentCode: account.department_code || null,
          schoolId: account.school_id, schoolCode: account.school_code, schoolName: account.school_name,
          mustChangePassword: false
        }
      });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Required staff password change failed', err);
      return res.status(500).json({ error: 'Could not update your password. Please try again.' });
    } finally {
      client?.release();
    }
  });

  async function currentSession(req, res, onIdentity) {
    const issuingLease = req.method === 'POST';
    const requestingContext = req.path === '/api/auth/offline-context';
    if (issuingLease || requestingContext) res.setHeader('Cache-Control','no-store, private');
    function respond(user, expiresAt, sessionId) {
      if (onIdentity) return onIdentity(user);
      if (!issuingLease && !requestingContext) return res.json({ expiresAt, user });
      res.setHeader('Cache-Control','no-store, private');
      try {
        const input={user,sessionId,expiresAt,privateKey:process.env.ATTENDIGO_OFFLINE_SIGNING_KEY};
        if (requestingContext) return res.json(offlineAuthorizationContext(input));
        const lease=issueOfflineLease({...input,devicePublicKey:req.body?.devicePublicKey});
        return res.json(lease);
      } catch (error) {
        // Record only a bounded phase/status, not account data, tokens, keys or leases.
        const status=error instanceof LeaseError?error.status:503;
        console.warn('[Offline authorization]',requestingContext?'context':'lease','status='+status);
        if (error instanceof LeaseError) return res.status(error.status).json({error:error.message});
        return res.status(503).json({error:'Offline authorization is unavailable.'});
      }
    }
    const suppliedBearer=bearerToken(req);
    const browserStaff=staffCookieToken(req);
    const browserStudent=cookieToken(req);
    // A bearer from another tab cannot override the account currently active in this browser.
    if (suppliedBearer && browserStaff && suppliedBearer!==browserStaff)
      return res.status(401).json({error:'Another account is active in this browser. Sign in again.'});
    if (suppliedBearer && browserStudent && suppliedBearer!==browserStudent)
      return res.status(401).json({error:'Another account is active in this browser. Sign in again.'});
    const token = browserStaff || browserStudent || suppliedBearer;
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    try {
      const tokenHash = hashToken(token);
      const studentCookieOnly = !browserStaff && Boolean(browserStudent);
      const result = studentCookieOnly ? { rowCount: 0, rows: [] } : await pool.query(
        `SELECT us.session_id, us.principal_type, us.school_id, us.expires_at,
                pu.user_id AS platform_user_id, pu.username AS platform_username,
                pu.display_name AS platform_display_name,
                su.user_id AS school_user_id, su.username AS school_username,
                su.display_name AS school_display_name, su.role AS school_role,
                su.teacher_designations AS school_teacher_designations,
                su.department_id AS school_department_id,
                su.must_change_password AS school_must_change_password,
                sd.department_name AS school_department_name,
                sd.department_code AS school_department_code,
                s.school_code, s.school_name
         FROM user_sessions us
         LEFT JOIN platform_users pu ON pu.user_id=us.platform_user_id AND pu.active=TRUE
         LEFT JOIN school_users su ON su.user_id=us.school_user_id AND su.active=TRUE
         LEFT JOIN school_departments sd ON sd.school_id=su.school_id AND sd.department_id=su.department_id
         LEFT JOIN schools s ON s.school_id=us.school_id AND s.active=TRUE
         WHERE us.token_hash=$1 AND us.revoked_at IS NULL AND us.expires_at>NOW()
           AND ((us.principal_type='PLATFORM' AND pu.user_id IS NOT NULL
                 AND us.mfa_version::text IS NOT DISTINCT FROM (pu.privileged_mfa->>'version')
                 AND (us.session_version IS NULL OR us.session_version = pu.session_version))
             OR (us.principal_type='SCHOOL' AND su.user_id IS NOT NULL AND s.school_id IS NOT NULL
                 AND us.mfa_version::text IS NOT DISTINCT FROM (su.privileged_mfa->>'version')
                 AND (us.session_version IS NULL OR us.session_version = su.session_version)))`,
        [tokenHash]
      );
      if (!result.rowCount) {
        const studentSession = await pool.query(
          `SELECT ss.session_id, ss.school_id, ss.expires_at, sa.student_account_id, sa.student_id,
                  sa.username, sa.must_change_password, st.full_name, st.grade_level, st.section,
                  s.school_code, s.school_name
           FROM student_sessions ss
           JOIN student_accounts sa ON sa.school_id=ss.school_id AND sa.student_account_id=ss.student_account_id AND sa.active=TRUE
           JOIN students st ON st.school_id=sa.school_id AND st.student_id=sa.student_id AND st.active=TRUE
           JOIN schools s ON s.school_id=ss.school_id AND s.active=TRUE
           WHERE ss.token_hash=$1 AND ss.revoked_at IS NULL AND ss.expires_at>NOW()
             AND ss.mfa_version::text IS NOT DISTINCT FROM (sa.privileged_mfa->>'version')
           LIMIT 1`, [tokenHash]
        );
        if (!studentSession.rowCount) return res.status(401).json({ error: 'Session is invalid or expired.' });
        const student = studentSession.rows[0];
        await pool.query("UPDATE student_sessions SET last_seen_at=NOW() WHERE session_id=$1 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '5 minutes')", [student.session_id]);
        return respond({
          userId: student.student_account_id, studentAccountId: student.student_account_id,
          studentId: student.student_id, username: student.username, displayName: student.full_name,
          role: 'STUDENT', gradeLevel: student.grade_level, section: student.section,
          mustChangePassword: Boolean(student.must_change_password), schoolId: student.school_id,
          schoolCode: student.school_code, schoolName: student.school_name
        },new Date(student.expires_at).toISOString(),student.session_id);
      }
      const row = result.rows[0];
      await pool.query("UPDATE user_sessions SET last_seen_at=NOW() WHERE session_id=$1 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '5 minutes')", [row.session_id]);
      if (row.principal_type === 'PLATFORM') {
        if (issuingLease || requestingContext) return res.status(403).json({error:'Platform accounts are not eligible for offline authorization.'});
        return respond({
          userId: row.platform_user_id,
          username: row.platform_username,
          displayName: row.platform_display_name,
          role: 'SUPER_ADMIN'
        });
      }
      return respond({
        userId: row.school_user_id,
        username: row.school_username,
        displayName: row.school_display_name,
        role: row.school_role,
        teacherDesignations: Array.isArray(row.school_teacher_designations) ? row.school_teacher_designations : [],
        departmentId: row.school_department_id || null,
        departmentName: row.school_department_name || null,
        departmentCode: row.school_department_code || null,
        schoolId: row.school_id,
        schoolCode: row.school_code,
        schoolName: row.school_name,
        mustChangePassword: Boolean(row.school_must_change_password)
      },new Date(row.expires_at).toISOString(),row.session_id);
    } catch (err) {
      logSecurityError('Session lookup failed:', err);
      return res.status(500).json({ error: 'Session service unavailable.' });
    }
  }
  app.get('/api/auth/me', (req, res) => currentSession(req, res));
  app.post('/api/auth/offline-lease', (req, res) => currentSession(req, res));
  app.get('/api/auth/offline-context', (req, res) => currentSession(req, res));

  // Shared HTML is an offline shell. An online request for a workspace route
  // must first pass the same role view policy used by the staff controller.
  app.get(['/portal.html', '/student-portal.html', '/parent-portal.html'], (req, res, next) => {
    if (!staffCookieToken(req) && !cookieToken(req) && !bearerToken(req)) {
      return res.redirect(302, '/portal-login.html');
    }
    return currentSession(req, res, user => {
      if (user.mustChangePassword) return res.redirect(302, '/force-password-change.html');
      const destination = workspacePolicy.destinationForRole(user.role);
      if (destination !== req.path) return res.redirect(302, destination || '/portal-login.html');
      if (req.path === '/portal.html' && req.query.view !== undefined &&
          !workspacePolicy.allowedViews(user).includes(req.query.view)) {
        return res.redirect(302, destination);
      }
      return next();
    });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const tokens = [...new Set([bearerToken(req),staffCookieToken(req),cookieToken(req)].filter(Boolean))];
    if (!tokens.length) {
      clearStaffCookie(res);
      clearStudentCookie(res);
      return res.status(204).end();
    }
    let client=await pool.connect().catch(error=>{
      logSecurityError('Logout connection failed:', error);
      return null;
    });
    if(!client)return res.status(503).json({error:'Logout service unavailable. Please retry.'});
    try {
      await client.query('BEGIN');
      const audited = [];
      for(const token of tokens) {
        const hashed=hashToken(token);
        const u = await client.query('UPDATE user_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL RETURNING school_id, principal_type, school_user_id, platform_user_id, session_id',[hashed]);
        for (const r of (u?.rows || [])) audited.push({ schoolId: r.school_id || null, actorType: r.principal_type === 'PLATFORM' ? 'PLATFORM' : 'SCHOOL', actorUserId: r.platform_user_id || r.school_user_id || null, entityId: r.session_id });
        const s = await client.query('UPDATE student_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL RETURNING school_id, student_account_id, session_id',[hashed]);
        for (const r of (s?.rows || [])) audited.push({ schoolId: r.school_id || null, actorType: 'SYSTEM', actorUserId: null, entityId: r.session_id });
      }
      for (const entry of audited) {
        await client.query(
          `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
           VALUES($1,$2,$3,'AUTH_LOGOUT','auth_session',$4,'{}'::jsonb)`,
          [entry.schoolId, entry.actorType, entry.actorUserId, String(entry.entityId)]
        ).catch(() => {});
      }
      await client.query('COMMIT');
      clearStaffCookie(res);
      clearStudentCookie(res);
      return res.status(204).end();
    } catch(err) {
      client = await rollbackTransaction(client);
      logSecurityError('Logout failed:', err);
      return res.status(503).json({error:'Could not sign out. Please retry.'});
    } finally {
      client?.release();
    }
  });
}

module.exports = { registerAuthRoutes };
