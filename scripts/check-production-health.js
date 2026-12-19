'use strict';

const assert = require('node:assert/strict');
const { appendFile, readFile } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');

const productionOrigin = 'https://attendigo.tech';
const renderDeploys = 'https://api.render.com/v1/services/srv-dbq25k6k1f9s73dd36i0/deploys?limit=10';
const workerVersion = /const CACHE = "([a-zA-Z0-9-]+)"/;
const rolloutStates = new Set(['created', 'queued', 'build_in_progress', 'pre_deploy_in_progress', 'update_in_progress']);
const protectedRoutes = [
  ['GET', '/api/auth/me'],
  ['GET', '/api/school/entitlements'],
  ['GET', '/api/students'],
  ['GET', '/api/offline/snapshot'],
  ['POST', '/api/auth/offline-lease']
];

async function readDeployment(fetcher, commit, token) {
  if (!token || !commit) return null;
  try {
    const response = await fetcher(renderDeploys, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const deployments = await response.json();
    const deploy = deployments.find(entry => entry.deploy?.commit?.id === commit)?.deploy;
    return deploy?.status || null;
  } catch {
    return null;
  }
}

async function checkProduction({
  expectedWorker,
  commit,
  token,
  fetcher = fetch,
  sleep = delay,
  log = console.log,
  releaseTime = 0,
  attempts = 7,
  retryDelayMs = 30000
}) {
  const expectedCache = expectedWorker.toString().match(workerVersion)?.[1];
  assert.ok(expectedCache, 'Expected production worker has a cache version.');
  const probes = [];

  async function request(path, options = {}) {
    const started = Date.now();
    const probe = { kind: 'production_probe', at: new Date(started).toISOString(),
      path: path.split('?')[0], method: options.method || 'GET' };
    try {
      const response = await fetcher(productionOrigin + path, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000), ...options
      });
      probes.push({ ...probe, httpStatus: response.status, responseHeadersMs: Date.now() - started });
      log(JSON.stringify(probes.at(-1)));
      return response;
    } catch (cause) {
      const failure = { ...probe, outcome: 'REQUEST_FAILED', elapsedMs: Date.now() - started };
      probes.push(failure);log(JSON.stringify(failure));
      const error = new Error('Production probe failed: ' + probe.method + ' ' + probe.path);
      error.transient = cause?.name === 'TimeoutError' ||
        ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(cause?.cause?.code);
      throw error;
    }
  }

  // Share a retry budget across the run. Never replay authorization requests.
  let retries = 0;
  async function getHealth() {
    for (;;) {
      let waitMs = 10000 * (2 ** retries);
      try {
        const response = await request('/health');
        if (![429, 502, 503, 504].includes(response.status) || retries >= 3) return response;
        const hint = response.headers.get('retry-after')?.trim();
        if (hint) {
          const ms = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now();
          if (ms > 120000) return response;
          if (Number.isFinite(ms)) waitMs = Math.max(waitMs, ms);
        } else if (response.status === 429) {
          waitMs = Math.max(60000, waitMs);
        }
        await response.body?.cancel();
      } catch (error) {
        if (!error.transient || retries >= 3) throw error;
      }
      log(JSON.stringify({ kind: 'health_retry', retry: ++retries, waitMs }));
      await sleep(waitMs);
    }
  }

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    const healthResponse = await getHealth();
    assert.equal(healthResponse.status, 200, '/health HTTP status');
    const health = await healthResponse.json();
    const healthMs = Date.now() - started;
    assert.equal(health.ok, true, '/health ok');
    assert.equal(health.database, 'reachable', '/health database reachable');

    const reachability = await request('/api/offline/reachability');
    assert.equal(reachability.status, 200, '/api/offline/reachability HTTP status');
    const reach = await reachability.json();
    assert.equal(reach.ok, true);
    assert.equal(reach.dbAvailable, true);
    assert.equal(reach.offlineSigningConfigured, true);
    assert.ok(reachability.headers.get('strict-transport-security'), 'HSTS header required');
    assert.equal(reachability.headers.get('x-frame-options'), 'DENY');
    assert.equal(reachability.headers.get('x-content-type-options'), 'nosniff');

    for (const [method, path] of protectedRoutes) {
      const response = await request(path, {
        method,
        ...(method === 'POST' && { headers: { 'Content-Type': 'application/json' }, body: '{}' })
      });
      assert.equal(response.status, 401, 'Unauthenticated ' + method + ' ' + path + ' must return 401');
      await response.body?.cancel();
    }

    const workerResponse = await request('/sw.js?monitor=' + Date.now());
    assert.equal(workerResponse.status, 200, '/sw.js HTTP status');
    const observedWorker = Buffer.from(await workerResponse.arrayBuffer());
    const observedCache = observedWorker.toString().match(workerVersion)?.[1] || null;
    if (observedWorker.equals(expectedWorker)) {
      return {
        status: 'HEALTHY', commit, healthMs, observedCache, dbAvailable: true,
        offlineSigningConfigured: true, authBoundariesVerified: protectedRoutes.length, probes
      };
    }

    const deployStatus = await readDeployment(fetcher, commit, token);
    const rollout = rolloutStates.has(deployStatus);
    const status = rollout ? 'DEPLOYMENT_IN_PROGRESS'
      : deployStatus === 'live' ? 'LIVE_ASSET_MISMATCH' : 'RELEASE_CONVERGENCE_UNCONFIRMED';
    log(JSON.stringify({ status, attempt, attempts, commit, expectedCache, observedCache }));
    if (attempt < attempts && deployStatus !== 'live') {
      // Render waits for release CI. Space observations only during a fresh release.
      const age = Date.now() - releaseTime;
      const remaining = 20 * 60000 - age;
      const interval = age >= 0 && !deployStatus
        ? Math.min(180000, Math.ceil(remaining / (attempts - attempt))) : 0;
      await sleep(Math.max(retryDelayMs, interval));
      continue;
    }
    if (rollout) return { status, commit, expectedCache, observedCache, probes };
    throw new Error('The production worker differs from the expected revision after release verification.');
  }
}

async function main() {
  const [workerPath, commit] = process.argv.slice(2);
  assert.ok(workerPath && /^[a-f0-9]{40}$/.test(commit || ''), 'Supply the expected worker path and production commit.');
  const result = await checkProduction({
    expectedWorker: await readFile(workerPath),
    commit,
    releaseTime: Number(process.env.RELEASE_COMMIT_SECONDS || 0) * 1000,
    token: process.env.ATTENDIGO_RENDER_READ_TOKEN
  });
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, 'release_status=' + result.status + '\n');
  }
  console.log(JSON.stringify(result));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkProduction };
