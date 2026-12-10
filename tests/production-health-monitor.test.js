'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkProduction } = require('../scripts/check-production-health');

const commit = 'a'.repeat(40);
const expectedWorker = Buffer.from('const CACHE = "attendigo-v2";\n');
const previousWorker = 'const CACHE = "attendigo-v1";\n';

function monitorFixture({ workers, deploy = 'update_in_progress', boundary = 401 } = {}) {
  const seen = [];
  const phases = [];
  let sleeps = 0;
  const json = (value, headers) => new Response(JSON.stringify(value), { headers });
  const check = {
    expectedWorker,
    commit,
    token: 'test-only',
    attempts: 2,
    async sleep() { sleeps++; },
    log(message) { phases.push(JSON.parse(message).status); },
    async fetcher(uri) {
      const url = new URL(uri);
      seen.push(url.pathname);
      switch (url.pathname) {
        case '/health':
          return json({ ok: true, database: 'reachable' });
        case '/api/offline/reachability':
          return json({ ok: true, dbAvailable: true, offlineSigningConfigured: true }, {
            'strict-transport-security': 'max-age=31536000',
            'x-frame-options': 'DENY',
            'x-content-type-options': 'nosniff'
          });
        case '/sw.js':
          return new Response(workers.shift());
        default:
          if (url.hostname === 'api.render.com') return json([
            { deploy: { status: 'live', commit: { id: 'b'.repeat(40) } } },
            { deploy: { status: deploy, commit: { id: commit } } }
          ]);
          return new Response(null, { status: boundary });
      }
    }
  };
  return { check, phases, seen, sleeps: () => sleeps };
}

test('monitor retries a verified rollout and rechecks all authorization boundaries before passing', async () => {
  const fixture = monitorFixture({ workers: [previousWorker, expectedWorker] });
  const result = await checkProduction(fixture.check);
  assert.equal(result.status, 'HEALTHY');
  assert.equal(result.authBoundariesVerified, 5);
  assert.deepEqual(fixture.phases, ['DEPLOYMENT_IN_PROGRESS']);
  assert.equal(fixture.seen.filter(path => path === '/api/auth/me').length, 2);
  assert.equal(fixture.sleeps(), 1);
});

test('an identical cache name with different live bytes fails verification', async () => {
  const fixture = monitorFixture({ workers: [expectedWorker + '// different bytes'], deploy: 'live' });
  await assert.rejects(checkProduction(fixture.check), /production worker differs/);
  assert.deepEqual(fixture.phases, ['LIVE_ASSET_MISMATCH']);
  assert.equal(fixture.sleeps(), 0);
});

test('authorization regression fails before evaluating rollout status', async () => {
  const fixture = monitorFixture({ workers: [previousWorker], boundary: 200 });
  await assert.rejects(checkProduction(fixture.check), /must return 401/);
  assert.deepEqual(fixture.phases, []);
  assert.equal(fixture.sleeps(), 0);
});

test('bounded verification fails when unconfirmed skew persists', async () => {
  const fixture = monitorFixture({ workers: [previousWorker, previousWorker] });
  fixture.check.token = undefined;
  await assert.rejects(checkProduction(fixture.check), /production worker differs/);
  assert.deepEqual(fixture.phases, Array(2).fill('RELEASE_CONVERGENCE_UNCONFIRMED'));
  assert.equal(fixture.sleeps(), 1);
});

test('a verified rollout can outlast the monitoring window without earning a healthy result', async () => {
  const fixture = monitorFixture({ workers: [previousWorker, previousWorker] });
  const observed = await checkProduction(fixture.check);
  assert.equal(observed.status, 'DEPLOYMENT_IN_PROGRESS');
  assert.deepEqual(fixture.phases, Array(2).fill('DEPLOYMENT_IN_PROGRESS'));
  assert.equal(fixture.sleeps(), 1);
});
