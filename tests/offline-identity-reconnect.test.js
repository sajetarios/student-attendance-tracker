const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../public/offline-attendance.js'), 'utf8');
const check = source.slice(source.indexOf('  async function verifiedOwner(id)'), source.indexOf('  async function snapshot()'));
const user = { role: 'STUDENT', schoolId: 'school', studentAccountId: 'student' };
const response = (status, account = user) => ({
  status, ok: status === 200, headers: { get: () => null }, json: async () => ({ user: account })
});
function setup(results, changeOwner = false) {
  let calls = 0, delays = 0, deferred = 0, active = 'school:student';
  const context = {
    owner: () => active,
    fetch: async () => {
      const result = results[calls++];
      if (result instanceof Error) throw result;
      return result;
    },
    pause: async () => { delays++; if (changeOwner) active = 'other:account'; },
    transientStatus: s => s === 408 || s === 425 || s === 429 || s >= 500,
    deferUpload: () => { deferred++; context.syncMessage = 'Temporary server failure; records retained.'; },
    syncMessage: ''
  };
  const verify = vm.runInNewContext(check + '\nverifiedOwner', context);
  return { verify, counts: () => ({ calls, delays, deferred }) };
}
test('WebKit reconnect: temporary 503 and network failure recover through authoritative identity verification', async () => {
  const h = setup([response(503), new Error('Load failed'), response(200)]);
  assert.equal((await h.verify('school:student')).studentAccountId, 'student');
  assert.deepEqual(h.counts(), { calls: 3, delays: 2, deferred: 0 });
});
test('expired or denied session remains blocked without retries', async () => {
  for (const status of [401,403,428]) {
    const h = setup([response(status)]);
    await assert.rejects(h.verify('school:student'), /Sign in to the same school account/);
    assert.deepEqual(h.counts(), { calls: 1, delays: 0, deferred: 0 });
  }
});
test('persistent temporary failures use queue backoff, not a misleading sign-in error', async () => {
  const h = setup([response(503),response(503),response(503)]);
  await assert.rejects(h.verify('school:student'), /Temporary server failure/);
  assert.deepEqual(h.counts(), { calls: 3, delays: 2, deferred: 1 });
});
test('account change during recovery or wrong server account never permits sync', async () => {
  const h = setup([response(503),response(200)], true);
  await assert.rejects(h.verify('school:student'), /does not own/);
  assert.equal(h.counts().calls, 1);
  const other = setup([response(200, {...user, studentAccountId: 'other'})]);
  await assert.rejects(other.verify('school:student'), /does not own/);
});
test('rate limited identity checks respect backoff immediately', async () => {
  const h = setup([response(429)]);
  await assert.rejects(h.verify('school:student'), /Temporary server failure/);
  assert.deepEqual(h.counts(), { calls: 1, delays: 0, deferred: 1 });
});
