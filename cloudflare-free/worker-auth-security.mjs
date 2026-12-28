// Worker-safe replacement for ../auth-security.js used by Express route modules.
// Delegates CPU-intensive scrypt operations to the PasswordEngine SQLite Durable
// Object so main Worker isolates stay well inside Workers Free's 10 ms CPU limit.
// PasswordEngine itself imports the original ../auth-security.js directly.
import crypto from 'node:crypto';
import { getEnv } from './request-context.mjs';

const KEY_LENGTH = 64;

function engineStub() {
  const env = getEnv();
  if (!env?.PASSWORD_ENGINE) throw new Error('Password service unavailable.');
  return env.PASSWORD_ENGINE.getByName('cpu-' + crypto.randomInt(32));
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('Password must be between 12 and 256 characters.');
  }
  return await engineStub().hash(password);
}

export async function verifyPassword(password, stored) {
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
    return await engineStub().verify(password, stored) === true;
  } catch {
    return false;
  }
}

export function createOpaqueToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function logSecurityError(operation, error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
    ? error.code : 'UNEXPECTED_ERROR';
  console.error(operation, { code });
}

export async function rollbackTransaction(client) {
  if (!client) return null;
  try {
    await client.query('ROLLBACK');
    return client;
  } catch (error) {
    logSecurityError('Transaction rollback failed', error);
    client.release(error);
    return null;
  }
}

export default {
  hashPassword,
  verifyPassword,
  createOpaqueToken,
  hashToken,
  logSecurityError,
  rollbackTransaction
};
