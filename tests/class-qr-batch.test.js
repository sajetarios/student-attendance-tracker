'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { registerClassQrRoutes } = require('../class-qr-routes');

function scanner(query, connect) {
  let checkin;
  const app = { get() {}, post(path, ...handlers) {
    if (path === '/api/class-qr/check-in') checkin = handlers.at(-1);
  }};
  registerClassQrRoutes(app, { query, connect }, { authenticateSchoolClient() {}, requireSchoolRoles: () => () => {} });
  return async (schoolId, studentId, sessionId, token = 'a'.repeat(64)) => {
    const response = {
      headers: {}, status(code) { this.statusCode = code; return this; },
      get code() { return this.statusCode; },
      setHeader(key, value) { this.headers[key] = value; },
      end(body) { this.data = JSON.parse(body); },
      json(data) { this.data = data; }
    };
    await checkin({ auth: { type: 'STUDENT', schoolId, studentId }, body: { sessionId, token } }, response);
    return response;
  };
}

test('concurrent replays keep school, session and learner paired', async () => {
  const calls = [];
  const scan = scanner(async (_, [school, sessions, students]) => {
    calls.push([school, sessions, students]);
    return { rows: students.map((id, i) => ({
      ordinal: String(i + 1), saved_status: 'PRESENT', saved_at: [school, sessions[i], id]
    })) };
  });
  const a = randomUUID(), b = randomUUID();
  const inputs = [[a, 'one', randomUUID()], [b, 'one', randomUUID()], [a, 'two', randomUUID()]];
  const results = await Promise.all(inputs.map(args => scan(...args)));
  assert.equal(calls.length, 2);
  results.forEach((result, i) => {
    assert.equal(result.code, 409);
    const [school, student, session] = inputs[i];
    assert.deepEqual(result.data.checkedInAt, [school, session, student]);
  });
});

test('missing, misordered and failed reads never acknowledge a check-in', async () => {
  for (const query of [async () => ({rows: []}), async () => ({rows: [{ordinal: 2, saved_status: 'PRESENT'}]}),
    async () => { throw new Error('Unavailable'); }]) {
    const result = await scanner(query)(randomUUID(), 'one', randomUUID());
    assert.equal(result.code, 503);
    assert.equal(result.data.alreadyRecorded, undefined);
  }
});

async function concurrentWrites(mode) {
  const school = randomUUID();
  const { sign } = require('../class-qr-routes');
  const { QR_ROTATION_MS } = require('../class-qr-pin-checkin');
  const now = Date.now(), secret = 'test-secret', commands = [];
  let connections = 0;
  const scan = scanner(async (_, [school_id, sessions]) => ({
    rows: sessions.map((session_id, i) => ({
      ordinal: i + 1, school_id, session_id, eligible: true, secret,
      school_date: '2026-12-14', starts_at: now - 1000, closes_at: now + 60000, period_id: randomUUID()
    }))
  }), async () => {
    const id = ++connections;
    return {
      async query(sql, params) {
        commands.push([id, sql.split(/\s/)[0]]);
        if (sql.startsWith('WITH scans')) {
          const rows = JSON.parse(params[2]).reverse().map(r => ({...r, occurred_at_device: r.student_id}));
          if (mode === 'conflict') rows.pop();
          return { rows };
        }
        if (sql.startsWith('WITH policy')) {
          return {rows: [params[2] === 'one' ? {finalized: true} : {event_id: params[7], checked_in_at: params[2]}]};
        }
        if (mode === 'disconnected' && sql === 'COMMIT') throw new Error('Lost connection');
      },
      release() { commands.push([id, 'release']); }
    };
  });
  const responses = await Promise.all(['one','two'].map(student => {
    const session = randomUUID();
    return scan(school, student, session, sign(secret, session, Math.floor(now / QR_ROTATION_MS)));
  }));
  return { responses, commands, connections };
}

test('online QR acknowledgements follow event identity even when database rows are reversed', async () => {
  const { responses, commands, connections } = await concurrentWrites('success');
  assert.equal(connections, 1);
  assert.deepEqual(commands.map(c => c[1]), ['BEGIN', 'SELECT', 'WITH', 'COMMIT', 'release']);
  assert.deepEqual(responses.map(r => [r.code,r.data.checkedInAt]), [[201,'one'],[201,'two']]);
  for (const response of responses) {
    assert.equal(response.headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(response.headers['Cache-Control'], 'private, no-store');
    assert.equal(response.data.ok, true);
    assert.equal(response.data.status, 'PRESENT');
  }
});

test('a partial batch rolls back before retrying individually and respecting finalization', async () => {
  const { responses, commands } = await concurrentWrites('conflict');
  assert.deepEqual(commands.slice(0,5).map(c => c[1]), ['BEGIN', 'SELECT', 'WITH', 'ROLLBACK', 'release']);
  assert.equal(responses[0].data.code, 'FINALIZED_REGISTER');
  assert.equal(responses[1].code, 201);
});

test('ambiguous commit outcomes never trigger a second write or a positive acknowledgement', async () => {
  const { responses, connections } = await concurrentWrites('disconnected');
  assert.equal(connections, 1);
  assert.deepEqual(responses.map(r => r.code), [503,503]);
});

test('HTTP confirmation returns only the committed scan, with no cache validator', async t => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  const schoolId = randomUUID(), sessionId = randomUUID(), secret = randomUUID();
  const now = Date.now(), checkedInAt = new Date(now);
  const pool = {
    query: async () => ({ rows: [{
      ordinal: 1, school_id: schoolId, session_id: sessionId, period_id: randomUUID(),
      school_date: '2026-12-17', starts_at: now - 1000, closes_at: now + 60000, eligible: true, secret
    }] }),
    connect: async () => ({
      query: async (sql, params) => sql.startsWith('WITH policy')
        ? { rows: [{ event_id: params[7], checked_in_at: checkedInAt }] } : {},
      release() {}
    })
  };
  registerClassQrRoutes(app, pool, {
    authenticateSchoolClient(req, res, next) {
      req.auth = { type: 'STUDENT', schoolId, studentId: 'synthetic' };
      next();
    },
    requireSchoolRoles: () => (req, res) => res.sendStatus(403)
  });
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => server.close());
  const { sign } = require('../class-qr-routes');
  const { QR_ROTATION_MS } = require('../class-qr-pin-checkin');
  const token = sign(secret, sessionId, Math.floor(now / QR_ROTATION_MS));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/class-qr/check-in', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, token })
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('etag'), null);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await response.json(), { ok: true, status: 'PRESENT', checkedInAt: checkedInAt.toISOString() });
});
