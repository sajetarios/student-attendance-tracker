'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { registerClassQrRoutes } = require('../class-qr-routes');

function scanner(query) {
  let checkin;
  const app = { get() {}, post(path, ...handlers) {
    if (path === '/api/class-qr/check-in') checkin = handlers.at(-1);
  }};
  registerClassQrRoutes(app, { query }, { authenticateSchoolClient() {}, requireSchoolRoles: () => () => {} });
  return async (schoolId, studentId, sessionId) => {
    const response = { status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
    await checkin({ auth: { type: 'STUDENT', schoolId, studentId }, body: { sessionId, token: 'a'.repeat(64) } }, response);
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
