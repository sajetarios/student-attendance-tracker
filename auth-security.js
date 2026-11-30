const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAXMEM = 64 * 1024 * 1024;

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('Password must be between 12 and 256 characters.');
  }
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM
  });
  return [
    'scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P,
    salt.toString('base64url'), Buffer.from(derived).toString('base64url')
  ].join('$');
}

async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 256 ||
      typeof stored !== 'string' || stored.length > 512) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) ||
      n < 4096 || n > 65536 || (n & (n - 1)) !== 0 ||
      r < 1 || r > 16 || p < 1 || p > 4 ||
      !/^[A-Za-z0-9_-]+$/.test(parts[4]) || !/^[A-Za-z0-9_-]+$/.test(parts[5])) return false;
  try {
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (salt.length < 16 || salt.length > 64 || expected.length !== KEY_LENGTH) return false;
    const actual = Buffer.from(await scrypt(password, salt, expected.length, {
      N: n, r, p, maxmem: MAXMEM
    }));
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function createOpaqueToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

// Database error messages can contain rejected values, connection URLs, or SQL.
// Keep a stable operation and a machine-readable error code without recording secrets.
function logSecurityError(operation, error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
    ? error.code : 'UNEXPECTED_ERROR';
  console.error(operation, { code });
}

async function rollbackTransaction(client) {
  if (!client) return;
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    logSecurityError('Authentication transaction rollback failed', error);
    // Discard a connection whose transaction state is unknown.
    client.release(error);
    return null;
  }
  return client;
}

module.exports = { hashPassword, verifyPassword, createOpaqueToken, hashToken, logSecurityError, rollbackTransaction };
