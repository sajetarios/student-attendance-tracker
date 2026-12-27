'use strict';

const {
  createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual
} = require('node:crypto');
const {hashToken, logSecurityError, verifyPassword} = require('./auth-security');
const {createIpRateLimiter} = require('./request-limiter');

// Load the enrollment dependency only when generating a QR.
const schoolRoles = new Set(['SCHOOL_ADMIN','PRINCIPAL','DEPARTMENT_HEAD','TEACHER','PARENT','GATE_KEEPER','STUDENT']);
const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const setupLifetimeMs = 10 * 60_000;

function encryptionKey() {
  const raw = process.env.ATTENDIGO_MFA_KEY_BASE64;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw || '')) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 && key.toString('base64') === raw ? key : null;
}

function seal(key, binding, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
}

function unseal(key, binding, envelope) {
  if (typeof envelope !== 'string' || envelope.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(envelope)) throw Error('Invalid authenticator data');
  const bytes = Buffer.from(envelope, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(bytes.subarray(12,28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
}

function base32(bytes) {
  let bits = 0, value = 0, result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += base32Alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) result += base32Alphabet[(value << (5 - bits)) & 31];
  return result;
}

function authenticatorCode(secret, counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', Buffer.from(secret, 'base64url')).update(message).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function matchingCounter(secret, code, after = -1, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 30_000);
  for (const counter of [current, current - 1, current + 1]) {
    if (counter > after && timingSafeEqual(Buffer.from(authenticatorCode(secret, counter)), Buffer.from(code))) return counter;
  }
  return null;
}

function principal(userId, schoolId = null, role) {
  if (role === 'STUDENT') {
    return {name:'STUDENT', table:'student_accounts', userId, schoolId,
      scope:'school_id=$2', sessionScope:'school_id=$2 AND student_account_id=$1'};
  }
  return schoolId
    ? {name: 'SCHOOL', table: 'school_users', userId, schoolId, scope: 'school_id=$2', sessionScope: 'school_id=$2 AND school_user_id=$1'}
    : {name: 'PLATFORM', table: 'platform_users', userId, schoolId: null, scope: '$2::uuid IS NULL', sessionScope: '$2::uuid IS NULL AND platform_user_id=$1'};
}

function binding(account, purpose) {
  return JSON.stringify(['attendigo-mfa-v1',purpose,account.name,account.schoolId,account.userId]);
}

function recoveryHash(code) {
  return hashToken('attendigo-recovery-v1:' + code);
}

async function audit(client, account, action) {
  await client.query(`INSERT INTO audit_logs (school_id,actor_type,actor_user_id,action,entity_type,entity_id)
    VALUES($1,$2,$3,$4,'user_mfa',$3::uuid::text)`,[account.schoolId,account.name === 'STUDENT' ? 'SYSTEM' : account.name,account.userId,action]);
}

// Password verification precedes this call. A consumed counter or backup code
// is usable by exactly one request, including across web processes.
async function verifyLoginFactor(pool, account, user, factor) {
  const state = user.privileged_mfa;
  if (!state) return {version:null};
  const key = encryptionKey();
  if (!key) return {unavailable:true};
  if (typeof factor !== 'string' || !factor.trim()) return {required:true};
  const value = factor.trim();
  const next = {...state};
  let usedRecovery = false;
  if (/^[a-f0-9]{32}$/i.test(value)) {
    const digest = recoveryHash(value.toLowerCase());
    if (!state.recovery?.includes(digest)) return {invalid:true};
    next.recovery = state.recovery.filter(hash => hash !== digest);
    usedRecovery = true;
  } else {
    const secret = unseal(key,binding(account,'authenticator'),state.secret);
    const counter = matchingCounter(secret,value,state.counter);
    if (counter == null) return {invalid:true};
    next.counter = counter;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(`UPDATE ${account.table} SET privileged_mfa=$3
      WHERE ${account.name === 'STUDENT' ? 'student_account_id' : 'user_id'}=$1 AND ${account.scope} AND active AND privileged_mfa=$4::jsonb AND password_hash=$5`,
    [account.userId,account.schoolId,JSON.stringify(next),JSON.stringify(state),user.password_hash]);
    if (updated.rowCount && usedRecovery) await audit(client,account,'MFA_RECOVERY_CODE_USED');
    await client.query('COMMIT');
    return updated.rowCount ? {version:state.version} : {invalid:true};
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally { client.release(); }
}

function registerPrivilegedMfaRoutes(app,pool,guards) {
  const limit = createIpRateLimiter({
    windowMs:15*60_000, maxRequests:12, countOnlyFailures:true,
    keyForRequest:req=>req.auth?.studentAccountId || req.auth?.userId,
    message:'Too many authenticator setup attempts. Wait before trying again.'
  });

  async function load(client, account, sessionId, lock = false) {
    if (account.name === 'STUDENT') {
      const result = await client.query(`SELECT a.password_hash, a.privileged_mfa,
          ss.created_at > NOW() - INTERVAL '10 minutes' AS recent_session
        FROM student_accounts a JOIN student_sessions ss
          ON ss.school_id=a.school_id AND ss.student_account_id=a.student_account_id
        WHERE a.student_account_id=$1 AND a.school_id=$2 AND ss.session_id=$3
          AND a.active AND NOT a.must_change_password
          AND ss.revoked_at IS NULL AND ss.expires_at>NOW()
          AND ss.mfa_version::text IS NOT DISTINCT FROM (a.privileged_mfa->>'version')
        ${lock ? 'FOR UPDATE OF a,ss' : ''}`, [account.userId,account.schoolId,sessionId]);
      return result.rows[0];
    }
    const result = await client.query(`SELECT a.password_hash,a.privileged_mfa,
        us.created_at>NOW()-INTERVAL '10 minutes' AS recent_session
      FROM ${account.table} a
      JOIN user_sessions us ON us.session_id=$3 AND us.principal_type=$4
        AND us.revoked_at IS NULL AND us.expires_at>NOW()
        AND us.mfa_version::text IS NOT DISTINCT FROM (a.privileged_mfa->>'version')
      WHERE a.user_id=$1 AND a.active AND ${account.schoolId
        ? "a.school_id=$2 AND us.school_id=a.school_id AND us.school_user_id=a.user_id AND NOT a.must_change_password"
        : '$2::uuid IS NULL AND us.platform_user_id=a.user_id'}
      ${lock ? 'FOR UPDATE OF a,us' : ''}`,[account.userId,account.schoolId,sessionId,account.name]);
    return result.rows[0];
  }

  function endpoint(action) {
    return async (req,res)=>{
      res.set('Cache-Control','no-store, private');
      if (req.auth.role !== 'SUPER_ADMIN' && !schoolRoles.has(req.auth.role))
        return res.status(403).json({error:'A personal account is required.'});
      const account = principal(req.auth.studentAccountId || req.auth.userId,req.auth.schoolId,req.auth.role);
      const sessionId = req.auth.sessionId;
      let client;
      try {
        const accountState = await load(pool,account,sessionId);
        if (!accountState) return res.status(401).json({error:'Sign in again before managing your authenticator.'});
        const key = encryptionKey();
        const enrollmentEnabled = process.env.ATTENDIGO_ENABLE_MFA_ENROLLMENT === 'true';
        if (action === 'status') {
          return res.json({available:Boolean(key)&&(enrollmentEnabled||Boolean(accountState.privileged_mfa)),enrolled:Boolean(accountState.privileged_mfa),
            recoveryCodesRemaining:accountState.privileged_mfa?.recovery?.length || 0});
        }
        if (!key || (!enrollmentEnabled && !accountState.privileged_mfa))
          return res.status(503).json({error:'Authenticator setup is unavailable.'});
        if (accountState.privileged_mfa && !accountState.recent_session)
          return res.status(403).json({error:'Sign in with your current second factor before replacing it.'});
        if (!await verifyPassword(req.body?.currentPassword,accountState.password_hash))
          return res.status(401).json({error:'The current password is incorrect.'});

        if (action === 'begin') {
          const secret = randomBytes(20);
          const codes = Array.from({length:8},()=>randomBytes(16).toString('hex'));
          const pending = seal(key,binding(account,'setup'),{
            secret:secret.toString('base64url'), codes:codes.map(recoveryHash),
            sessionId, version:accountState.privileged_mfa?.version || null, expires:Date.now()+setupLifetimeMs
          });
          const manualKey = base32(secret);
          const label = encodeURIComponent([req.auth.schoolCode, req.auth.username].filter(Boolean).join(' / '));
          const uri = `otpauth://totp/Attendigo:${label}?secret=${manualKey}&issuer=Attendigo&digits=6&period=30`;
          const qr = await require('qrcode').toDataURL(uri, {width:256, margin:4});
          return res.json({pending,manualKey,qr,recoveryCodes:codes});
        }

        let pending;
        try { pending = unseal(key,binding(account,'setup'),req.body?.pending); }
        catch { return res.status(400).json({error:'Start authenticator setup again.'}); }
        if (pending.sessionId !== sessionId || !Number.isFinite(pending.expires) || pending.expires <= Date.now()
          || pending.version !== (accountState.privileged_mfa?.version || null))
          return res.status(409).json({error:'Authenticator setup expired or changed. Start again.'});
        const factor = req.body?.factor;
        const counter = typeof factor === 'string' ? matchingCounter(pending.secret,factor.trim()) : null;
        if (counter == null || req.body?.codesSaved !== true)
          return res.status(400).json({error:'Save your recovery codes and enter the current six-digit authenticator code.'});

        client = await pool.connect();
        await client.query('BEGIN');
        const current = await load(client,account,sessionId,true);
        if (!current || current.password_hash!==accountState.password_hash
          || pending.version!==(current.privileged_mfa?.version || null)
          || (current.privileged_mfa&&!current.recent_session)) {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'Account verification changed. Sign in and start again.'});
        }
        const state = {
          version:randomUUID(), secret:seal(key,binding(account,'authenticator'),pending.secret),
          counter, recovery:pending.codes
        };
        const student = account.name === 'STUDENT';
        const idColumn = student ? 'student_account_id' : 'user_id';
        const sessions = student ? 'student_sessions' : 'user_sessions';
        await client.query(`UPDATE ${account.table} SET privileged_mfa=$3 WHERE ${idColumn}=$1 AND ${account.scope}`,
          [account.userId,account.schoolId,JSON.stringify(state)]);
        await client.query(`UPDATE ${sessions} SET revoked_at=NOW()
          WHERE ${account.sessionScope} AND revoked_at IS NULL`,[account.userId,account.schoolId]);
        await audit(client,account,current.privileged_mfa?'MFA_REPLACED':'MFA_ENROLLED');
        await client.query('COMMIT');
        return res.json({enrolled:true,signInRequired:true});
      } catch (error) {
        if (client) await client.query('ROLLBACK').catch(()=>{});
        logSecurityError('Authenticator operation failed',error);
        return res.status(503).json({error:'Could not manage your authenticator.'});
      } finally { client?.release(); }
    };
  }
  for (const [prefix,middleware] of [
    ['/api/auth/school/mfa',[guards.authenticateSchoolClient]],
    ['/api/auth/platform/mfa',[guards.authenticatePlatform,guards.requirePlatformAdmin]]
  ]) {
    app.get(prefix,...middleware,endpoint('status'));
    app.post(prefix+'/begin',...middleware,limit,endpoint('begin'));
    app.post(prefix+'/confirm',...middleware,limit,endpoint('confirm'));
  }
}

module.exports = {authenticatorCode, principal, registerPrivilegedMfaRoutes, verifyLoginFactor};
