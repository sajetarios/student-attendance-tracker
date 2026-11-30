'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { hashPassword, verifyPassword, createOpaqueToken, hashToken, logSecurityError, rollbackTransaction } = require('../auth-security');
const { bearerToken, createAuthMiddleware } = require('../auth-middleware');
const { registerAuthRoutes } = require('../auth-routes');
const { registerParentRoutes } = require('../parent-routes');
const { registerStudentRoutes } = require('../student-routes');
const { configureProxy, createRateLimiter, httpsRedirect } = require('../http-security');
const { hasPermission } = require('../role-permissions');

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    redirect(code, url) { this.statusCode = code; this.url = url; return this; }
  };
}

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('password hashes use independent salts and verify without exposing the password', async () => {
  const password = '  Correct school password  ';
  const [first, second] = await Promise.all([hashPassword(password), hashPassword(password)]);
  assert.notEqual(first, second);
  assert.ok(!first.includes(password));
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword(password.trim(), first), false);
  assert.equal(await verifyPassword('Incorrect password', first), false);
  await assert.rejects(hashPassword('short'), /12 and 256/);
  await assert.rejects(hashPassword('x'.repeat(257)), /12 and 256/);
  assert.equal(await verifyPassword('x'.repeat(257), first), false);
  assert.equal(await verifyPassword(password, first.replace('16384', '16385')), false);
  assert.equal(await verifyPassword(password, first + '\n'), false);
  assert.equal(await verifyPassword(password, 'x'.repeat(513)), false);
});

test('opaque tokens are independent, bounded, and only their digests are stored', () => {
  const tokens = Array.from({ length: 100 }, createOpaqueToken);
  assert.equal(new Set(tokens).size, 100);
  for (const token of tokens) {
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.match(hashToken(token), /^[a-f0-9]{64}$/);
    assert.notEqual(hashToken(token), token);
  }
});

test('bearer parser rejects malformed or oversized credentials before querying the database', async () => {
  const token = createOpaqueToken();
  assert.equal(bearerToken({ headers: { authorization: `Bearer ${token}` } }), token);
  assert.equal(bearerToken({ headers: { authorization: `bearer\t${token} ` } }), token);
  const middleware = createAuthMiddleware({ query() { assert.fail('invalid headers must not reach the database'); } });
  for (const authorization of [undefined, ['Bearer x'], 'Basic abc', 'Bearer x y', 'Bearer x\ny', `Bearer ${'a'.repeat(600)}`]) {
    const res = response();
    await middleware.authenticateSchoolClient({ headers: { authorization } }, res, () => assert.fail('invalid authentication accepted'));
    assert.equal(res.statusCode, 401);
  }
});

test('unknown and prototype object keys never grant a permission or crash permission checks', () => {
  for (const role of ['UNKNOWN', 'constructor', '__proto__', 'toString', null, {}]) {
    assert.equal(hasPermission(role, 'students.manage'), false);
  }
});

test('direct production servers do not trust forged forwarding headers', () => {
  const saved = { TRUST_PROXY: process.env.TRUST_PROXY, RENDER: process.env.RENDER, NODE_ENV: process.env.NODE_ENV };
  const app = express();
  try {
    delete process.env.TRUST_PROXY;
    delete process.env.RENDER;
    process.env.NODE_ENV = 'production';
    configureProxy(app);
    assert.equal(app.get('trust proxy'), false);
    process.env.RENDER = 'true';
    configureProxy(app);
    assert.equal(app.get('trust proxy'), 1);
    process.env.TRUST_PROXY = '0';
    configureProxy(app);
    assert.equal(app.get('trust proxy'), false);
    process.env.TRUST_PROXY = '2';
    configureProxy(app);
    assert.equal(app.get('trust proxy'), 2);
    process.env.TRUST_PROXY = 'true';
    assert.throws(() => configureProxy(app), /TRUST_PROXY/);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('rate limiter rejects broken configuration and retains limits when key storage fills', () => {
  for (const config of [{ windowMs: 60000, max: NaN }, { windowMs: 0, max: 5 }, { windowMs: Infinity, max: 5 }, { windowMs: 60000, max: -1 }]) {
    assert.throws(() => createRateLimiter(config), /Rate limits/);
  }
  const limiter = createRateLimiter({ windowMs: 60000, max: 1, maxKeys: 2 });
  let allowed = 0;
  for (const ip of ['one', 'two']) limiter({ ip }, response(), () => { allowed += 1; });
  assert.equal(allowed, 2);
  for (const ip of ['three', 'one']) {
    const res = response();
    limiter({ ip }, res, () => assert.fail('full limits must not be bypassed'));
    assert.equal(res.statusCode, 429);
    assert.ok(Number(res.headers['Retry-After']) > 0);
  }
});

test('invalid HTTPS redirect hosts cannot introduce URL credentials or another authority', () => {
  const saved = process.env.FORCE_HTTPS;
  process.env.FORCE_HTTPS = 'true';
  try {
    for (const host of ['school.test@evil.test', 'school.test/evil', 'school.test\\evil', 'school.test?x', 'bad host', undefined]) {
      const res = response();
      httpsRedirect({ secure: false, method: 'GET', path: '/', headers: { host }, originalUrl: '/' }, res, () => assert.fail('insecure request passed'));
      assert.equal(res.statusCode, 400);
    }
  } finally {
    if (saved === undefined) delete process.env.FORCE_HTTPS; else process.env.FORCE_HTTPS = saved;
  }
});

test('security diagnostics omit SQL, rejected values, passwords, and connection URLs', t => {
  const captured = [];
  t.mock.method(console, 'error', (...args) => captured.push(args));
  logSecurityError('Password update failed', { code: '23514', message: 'password=secret postgres://user:secret@host', detail: 'Student Name' });
  assert.deepEqual(captured, [['Password update failed', { code: '23514' }]]);
});

test('failed rollback discards the database connection rather than returning unknown state to the pool', async t => {
  t.mock.method(console, 'error', () => {});
  const failure = Object.assign(new Error('connection failed'), { code: 'ECONNRESET' });
  let released;
  const result = await rollbackTransaction({ query: async () => { throw failure; }, release: error => { released = error; } });
  assert.equal(result, null);
  assert.equal(released, failure);
});

test('login and registration return controlled errors when the database cannot provide a connection', async t => {
  t.mock.method(console, 'error', () => {});
  const unavailable = { connect: async () => { throw Object.assign(new Error('private database password=secret'), { code: 'ECONNREFUSED' }); } };
  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, unavailable);
  const authorize = (req, res, next) => {
    req.auth = { type: 'SCHOOL_USER', schoolId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002', role: 'SCHOOL_ADMIN' };
    next();
  };
  registerParentRoutes(app, unavailable, { authenticateSchoolClient: authorize, requireSchoolRoles: () => (req, res, next) => next() });
  registerStudentRoutes(app, unavailable, { authenticateSchoolClient: authorize, requireSchoolAdmin: (req, res, next) => next() });
  const base = await listen(t, app);
  const body = { schoolCode: 'SCHOOL', username: 'parent', password: 'SchoolPassword123!', displayName: 'Parent Test', mobile: '09123456789', studentId: 'STUDENT-1', relationship: 'Guardian' };
  for (const path of ['/api/auth/school/login', '/api/auth/student/login', '/api/auth/platform/login', '/api/parents/register', '/api/parents', '/api/students/STUDENT-1/account']) {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 500, path);
    const text = await res.text();
    assert.doesNotMatch(text, /secret|ECONNREFUSED|postgres:|stack/i, path);
    assert.equal(typeof JSON.parse(text).error, 'string');
  }
});

test('invalid session duration fails registration before an invalid timestamp reaches the database', () => {
  const saved = process.env.AUTH_SESSION_HOURS;
  try {
    for (const value of ['NaN', '0', '25', 'Infinity']) {
      process.env.AUTH_SESSION_HOURS = value;
      assert.throws(() => registerAuthRoutes(express(), {}), /AUTH_SESSION_HOURS/);
    }
  } finally {
    if (saved === undefined) delete process.env.AUTH_SESSION_HOURS; else process.env.AUTH_SESSION_HOURS = saved;
  }
});
