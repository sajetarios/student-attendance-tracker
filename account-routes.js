'use strict';

const { hashPassword, verifyPassword, hashToken, logSecurityError, rollbackTransaction } = require('./auth-security');
const { bearerToken } = require('./auth-middleware');

function registerAccountRoutes(app, pool, { authenticateSchoolClient }) {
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
      logSecurityError('Account profile load failed:', err);
      return res.status(500).json({ error: 'Could not load your account profile.' });
    }
  });

  app.patch('/api/account/profile', authenticateSchoolClient, requireSchoolAccount, async (req, res) => {
    const { displayName, mobile = '' } = req.body || {};
    if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 160 ||
        typeof mobile !== 'string' || mobile.trim().length > 40) {
      return res.status(400).json({ error: 'Enter a display name (up to 160 characters) and mobile number (up to 40 characters).' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE school_users SET display_name=$3, mobile=NULLIF($4,''), updated_at=NOW()
         WHERE school_id=$1 AND user_id=$2 AND active=TRUE
         RETURNING username, display_name AS "displayName", mobile, role`,
        [req.auth.schoolId, req.auth.userId, displayName.trim(), mobile.trim()]
      );
      if (!result.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Account not found.' }); }
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'ACCOUNT_UPDATE_OWN_PROFILE','school_user',$2::uuid::text,$3::jsonb)`,
        [req.auth.schoolId, req.auth.userId, JSON.stringify({ displayName: displayName.trim(), mobileUpdated: Boolean(mobile.trim()) })]
      );
      await client.query('COMMIT');
      return res.json({ profile: result.rows[0] });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Account profile update failed:', err);
      return res.status(500).json({ error: 'Could not update your account profile.' });
    } finally { client?.release(); }
  });

  app.post('/api/account/change-password', authenticateSchoolClient, requireSchoolAccount, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 256) {
      return res.status(400).json({ error: 'Enter your current password and a new password of at least 12 characters.' });
    }
    const cookieItem = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('__Host-attendigo-staff='));
    const activeToken = (cookieItem ? cookieItem.slice('__Host-attendigo-staff='.length) : '') || bearerToken(req);
    const sessionTokenHash = hashToken(activeToken);
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT password_hash FROM school_users WHERE school_id=$1 AND user_id=$2 AND active=TRUE FOR UPDATE',
        [req.auth.schoolId, req.auth.userId]
      );
      if (!current.rowCount || !(await verifyPassword(currentPassword, current.rows[0].password_hash))) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Your current password is incorrect.' });
      }
      const passwordHash = await hashPassword(newPassword);
      await client.query(
        `UPDATE school_users SET password_hash=$3, must_change_password=FALSE,
           failed_login_attempts=0, locked_until=NULL, session_version=session_version+1, updated_at=NOW()
         WHERE school_id=$1 AND user_id=$2`, [req.auth.schoolId, req.auth.userId, passwordHash]
      );
      const revoked = await client.query(
        `UPDATE user_sessions SET revoked_at=NOW()
         WHERE principal_type='SCHOOL' AND school_id=$1 AND school_user_id=$2
           AND revoked_at IS NULL AND token_hash<>$3`,
        [req.auth.schoolId, req.auth.userId, sessionTokenHash]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'ACCOUNT_CHANGE_OWN_PASSWORD','school_user',$2::uuid::text,$3::jsonb)`,
        [req.auth.schoolId, req.auth.userId, JSON.stringify({ revokedOtherSessions: revoked.rowCount })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, message: 'Password changed. Other active sessions were signed out.' });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Account password change failed:', err);
      return res.status(500).json({ error: 'Could not change your password.' });
    } finally { client?.release(); }
  });
}

module.exports = { registerAccountRoutes };
