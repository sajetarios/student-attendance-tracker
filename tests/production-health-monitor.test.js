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
    log(message) { const entry=JSON.parse(message);if(entry.status)phases.push(entry.status); },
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
  assert.equal(result.probes.length, 16);
  assert.equal(result.probes.filter(probe=>probe.httpStatus===401).length, 10);
  assert.ok(result.probes.every(probe=>Number.isFinite(probe.responseHeadersMs)&&probe.responseHeadersMs>=0));
  assert.deepEqual(fixture.phases, ['DEPLOYMENT_IN_PROGRESS']);
  assert.equal(fixture.seen.filter(path => path === '/api/auth/me').length, 2);
  assert.equal(fixture.sleeps(), 1);
});

test('failed requests retain time and route evidence without logging provider errors or credentials',async()=>{
 const fixture=monitorFixture({workers:[expectedWorker]});
 const logs=[];
 fixture.check.fetcher=async()=>{throw Error('secret provider URL and connection detail');};
 fixture.check.log=message=>logs.push(JSON.parse(message));
 await assert.rejects(checkProduction(fixture.check),/Production probe failed: GET \/health/);
 assert.equal(logs.length,1);
 assert.equal(logs[0].outcome,'REQUEST_FAILED');assert.equal(logs[0].path,'/health');
 assert.ok(Number.isFinite(logs[0].elapsedMs));assert.ok(Number.isFinite(Date.parse(logs[0].at)));
 assert.doesNotMatch(JSON.stringify(logs),/secret provider/);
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

test('cold start and throttling preserve probe evidence and honor Retry-After', async () => {
  const { check } = monitorFixture({ workers: [expectedWorker] });
  const original = check.fetcher;
  const delays = [];
  check.sleep = async ms => delays.push(ms);
  let calls = 0;
  check.fetcher = async uri => {
    if (++calls === 1) throw new DOMException('late', 'TimeoutError');
    if (calls === 2) return new Response(null, { status: 429, headers: { 'retry-after': '75' } });
    if (calls === 3) return new Response(null, { status: 503 });
    return original(uri);
  };
  const result = await checkProduction(check);
  assert.equal(result.status, 'HEALTHY');
  assert.deepEqual(delays, [10000, 75000, 40000]);
  assert.equal(result.probes[0].outcome, 'REQUEST_FAILED');
  assert.equal(result.probes[1].httpStatus, 429);
  assert.equal(result.authBoundariesVerified, 5);
});

test('persistent throttling fails and long Retry-After is never shortened', async () => {
  for (const hint of [null, '300']) {
    const fixture = monitorFixture();
    fixture.check.fetcher = async () => new Response(null, {
      status: 429, headers: hint ? { 'retry-after': hint } : {}
    });
    await assert.rejects(checkProduction(fixture.check), /health HTTP status/);
    assert.equal(fixture.sleeps(), hint ? 0 : 3);
  }
});

test('fresh release without Render metadata waits for CI and still checks exact bytes', async () => {
  const { check } = monitorFixture({ workers: [expectedWorker + '// old', expectedWorker] });
  check.token = undefined;
  check.releaseTime = Date.now() - 600000;
  check.sleep = async ms => assert.equal(ms, 180000);
  const result = await checkProduction(check);
  assert.equal(result.probes.length, 16);
  assert.equal(result.status, 'HEALTHY');
});

test('unreachable database fails immediately', async () => {
  const fixture = monitorFixture();
  fixture.check.fetcher = async () => Response.json({ ok: true, database: 'unreachable' });
  await assert.rejects(checkProduction(fixture.check), /database reachable/);
  assert.equal(fixture.sleeps(), 0);
});
