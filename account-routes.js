'use strict';

const { hashPassword, verifyPassword, hashToken, rollbackTransaction, logSecurityError } = require('./auth-security');
const { bearerToken } = require('./auth-middleware');
const { createIpRateLimiter } = require('./request-limiter');

function registerAccountRoutes(app, pool, { authenticateSchoolClient }) {
  const limitPasswordChange = createIpRateLimiter({
    windowMs: 15 * 60 * 1000, maxRequests: 20, countOnlyFailures: true,
    message: 'Too many password update attempts. Please wait before trying again.'
  });
  const requireSchoolAccount = (req, res, next) => {
    if (req.auth?.type !== 'SCHOOL_USER') return res.status(403).json({ error: 'A school account is required.' });
    return next();
  };

  app.get('/api/account/profile', authenticateSchoolClient, requireSchoolAccount, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT username, display_name AS "displayName", mobile, role
         FROM school_users WHERE school_id=$1 AND user_id=$2 AND active=TRUE`,
        [req.auth.schoolId, req.auth.userId]
      );
      if (!result.rowCount) return res.status(404).json({ error: 'Account not found.' });
      return res.json({ profile: result.rows[0] });
    } catch (err) {
      logSecurityError('Account profile load failed', err);
      return res.status(500).json({ error: 'Could not load your account profile.' });
    }
  });

  app.patch('/api/account/profile', authenticateSchoolClient, requireSchoolAccount, async (req, res) => {
    const { displayName, mobile = '' } = req.body || {};
    if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 160 ||
        typeof mobile !== 'string' || mobile.trim().length > 40) {
      return res.status(400).json({ error: 'Enter a display name (up to 160 characters) and mobile number (up to 40 characters).' });
    }
    try {
      const result = await pool.query(
        `UPDATE school_users SET display_name=$3, mobile=NULLIF($4,''), updated_at=NOW()
         WHERE school_id=$1 AND user_id=$2 AND active=TRUE
         RETURNING username, display_name AS "displayName", mobile, role`,
        [req.auth.schoolId, req.auth.userId, displayName.trim(), mobile.trim()]
      );
      if (!result.rowCount) return res.status(404).json({ error: 'Account not found.' });
      await pool.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'ACCOUNT_UPDATE_OWN_PROFILE','school_user',$2::uuid::text,$3::jsonb)`,
        [req.auth.schoolId, req.auth.userId, JSON.stringify({ displayName: displayName.trim(), mobileUpdated: Boolean(mobile.trim()) })]
      );
      return res.json({ profile: result.rows[0] });
    } catch (err) {
      logSecurityError('Account profile update failed', err);
      return res.status(500).json({ error: 'Could not update your account profile.' });
    }
  });

  app.post('/api/account/change-password', limitPasswordChange, authenticateSchoolClient, requireSchoolAccount, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 256) {
      return res.status(400).json({ error: 'Enter your current password and a new password of at least 12 characters.' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'Choose a new password different from your current password.' });
    }
    let current;
    try {
      current = await pool.query(
        'SELECT password_hash, locked_until FROM school_users WHERE school_id=$1 AND user_id=$2 AND active=TRUE',
        [req.auth.schoolId, req.auth.userId]
      );
    } catch (err) {
      logSecurityError('Account password lookup failed', err);
      return res.status(500).json({ error: 'Could not verify your current password.' });
    }
    if (!current.rowCount) return res.status(404).json({ error: 'Account not found.' });
    if (current.rows[0].locked_until && new Date(current.rows[0].locked_until).getTime() > Date.now()) {
      return res.status(423).json({ error: 'Account temporarily locked. Try again later.' });
    }
    if (!(await verifyPassword(currentPassword, current.rows[0].password_hash))) {
      await pool.query(
        `UPDATE school_users
         SET failed_login_attempts = failed_login_attempts + 1,
             locked_until = CASE WHEN failed_login_attempts + 1 >= 5 THEN NOW() + INTERVAL '15 minutes' ELSE locked_until END
         WHERE school_id=$1 AND user_id=$2`,
        [req.auth.schoolId, req.auth.userId]
      ).catch(() => {});
      return res.status(400).json({ error: 'Your current password is incorrect.' });
    }
    let passwordHash;
    try { passwordHash = await hashPassword(newPassword); }
    catch (err) { return res.status(400).json({ error: err.message || 'New password is not valid.' }); }
    const cookieItem = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('__Host-attendigo-staff='));
    const activeToken = (cookieItem ? cookieItem.slice('__Host-attendigo-staff='.length) : '') || bearerToken(req);
    const sessionTokenHash = hashToken(activeToken);
    const sessionHours = Math.min(24, Math.max(1, Number(process.env.AUTH_SESSION_HOURS || 12)));
    const { createOpaqueToken } = require('./auth-security');
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const mfaRow = await client.query(
        `SELECT privileged_mfa->>'version' AS mfa_version FROM school_users WHERE school_id=$1 AND user_id=$2 FOR UPDATE`,
        [req.auth.schoolId, req.auth.userId]
      );
      await client.query(
        `UPDATE school_users SET password_hash=$3, must_change_password=FALSE,
           failed_login_attempts=0, locked_until=NULL, session_version=session_version+1, updated_at=NOW()
         WHERE school_id=$1 AND user_id=$2`, [req.auth.schoolId, req.auth.userId, passwordHash]
      );
      const revoked = await client.query(
        `UPDATE user_sessions SET revoked_at=NOW()
         WHERE principal_type='SCHOOL' AND school_id=$1 AND school_user_id=$2
           AND revoked_at IS NULL`,
        [req.auth.schoolId, req.auth.userId]
      );
      const nextToken = createOpaqueToken();
      const nextExpiresAt = new Date(Date.now() + sessionHours * 60 * 60 * 1000);
      await client.query(
        `INSERT INTO user_sessions(token_hash, principal_type, school_id, school_user_id, expires_at, mfa_version)
         VALUES($1,'SCHOOL',$2,$3,$4,$5)`,
        [hashToken(nextToken), req.auth.schoolId, req.auth.userId, nextExpiresAt, mfaRow.rows[0]?.mfa_version || null]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'ACCOUNT_CHANGE_OWN_PASSWORD','school_user',$2::uuid::text,$3::jsonb)`,
        [req.auth.schoolId, req.auth.userId, JSON.stringify({ revokedOtherSessions: Math.max(0, revoked.rowCount - 1), sessionRotated: true })]
      );
      await client.query('COMMIT');
      const maxAgeSeconds = Math.floor(sessionHours * 60 * 60);
      const prev = res.getHeader?.('Set-Cookie');
      const cookies = Array.isArray(prev) ? prev : prev ? [prev] : [];
      res.setHeader?.('Set-Cookie', [...cookies.filter(x => !String(x).startsWith('__Host-attendigo-staff=')), '__Host-attendigo-staff=' + nextToken + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAgeSeconds]);
      return res.json({ ok: true, sessionRotated: true, expiresAt: nextExpiresAt.toISOString(), message: 'Password changed. Other active sessions were signed out.' });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Account password change failed', err);
      return res.status(500).json({ error: 'Could not change your password.' });
    } finally { client?.release(); }
  });
}

module.exports = { registerAccountRoutes };
