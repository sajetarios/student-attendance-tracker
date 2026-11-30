'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { hashPassword, verifyPassword, rollbackTransaction, logSecurityError } = require('../auth-security');
const { bearerToken } = require('../auth-middleware');
const { registerAuthRoutes } = require('../auth-routes');

test('password verification bounds input and rejects malformed stored hashes', async () => {
  const password = 'Synthetic password for bounds 123!';
  const hash = await hashPassword(password);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword('x'.repeat(257), hash), false);
  assert.equal(await verifyPassword(password, hash + '!'), false);
  assert.equal(await verifyPassword(password, hash.replace('$16384$', '$16385$')), false);
  assert.equal(await verifyPassword(password, 'x'.repeat(513)), false);
  const parts = hash.split('$');
  parts[4] = Buffer.alloc(65).toString('base64url');
  assert.equal(await verifyPassword(password, parts.join('$')), false);
});

test('bearer parsing rejects oversized, multiline and non-string headers', () => {
  const parse = authorization => bearerToken({ headers: { authorization } });
  assert.equal(parse('Bearer test_opaque-token'), 'test_opaque-token');
  assert.equal(parse('bearer\tvalid.token== '), 'valid.token==');
  for (const value of [undefined, ['Bearer token'], 'Bearer a b', 'Bearer bad\nheader', 'Bearer ' + 'x'.repeat(514)]) {
    assert.equal(parse(value), '');
  }
});

test('session duration configuration rejects NaN and out-of-range values before registering routes', () => {
  const previous = { AUTH_SESSION_HOURS: process.env.AUTH_SESSION_HOURS, STUDENT_SESSION_DAYS: process.env.STUDENT_SESSION_DAYS };
  try {
    for (const key of Object.keys(previous)) {
      for (const value of ['not-a-number', '0', 'Infinity', key === 'AUTH_SESSION_HOURS' ? '25' : '31']) {
        process.env.AUTH_SESSION_HOURS = '12'; process.env.STUDENT_SESSION_DAYS = '7';
        process.env[key] = value;
        assert.throws(() => registerAuthRoutes({}, {}), new RegExp(key));
      }
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('rollback failure discards the client and security logs contain no rejected secret', async () => {
  const released = [], logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const error = Object.assign(new Error('postgres://password-in-error/private?secret=secret'), { code: '08006' });
    const client = { query: async () => { throw error; }, release: value => released.push(value) };
    assert.equal(await rollbackTransaction(client), null);
    assert.deepEqual(released, [error]);
    logSecurityError('Synthetic operation', error);
    assert.match(JSON.stringify(logs), /08006/);
    assert.doesNotMatch(JSON.stringify(logs), /password-in-error|private|secret/);
  } finally { console.error = original; }
});

test('all provisioning CLIs refuse an unknown primary before connecting or prompting', () => {
  for (const script of ['create-account.js', 'create-device-credential.js', 'create-school.js', 'scripts/reset-school-user-password.js']) {
    const result = spawnSync(process.execPath, [script], {
      cwd: require('node:path').resolve(__dirname, '..'), encoding: 'utf8', timeout: 5000,
      env: { ...process.env, ATTENDIGO_PRIMARY_DATABASE: 'refuse-unrecognized-primary', DATABASE_URL: 'postgres://unused.invalid/never_connect' }
    });
    assert.equal(result.status, 1, script + ': ' + result.stderr);
    assert.match(result.stderr, /Unknown Attendigo primary database mode/);
    assert.doesNotMatch(result.stdout, /Username:|School username to reset/);
  }
});
