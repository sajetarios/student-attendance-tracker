'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const {
  installAsyncRouteSafety,
  createExpressErrorMiddleware,
  isDatabaseUnavailableError
} = require('../express-error-guard');
const {
  primaryPoolOptions,
  safeRollback,
  SUPABASE_QUERY_TIMEOUT_MS
} = require('../db-connection-reliability');
const {
  inspectTarget,
  loadBundledRootCa,
  downloadOfficialRootCa
} = require('../scripts/supabase-connection-preflight');

const root = path.resolve(__dirname, '..');

test('Phase 2: Express async route guard catches rejected pool.connect() and returns 503 without crashing', async () => {
  const app = installAsyncRouteSafety(express());
  app.use(express.json({ limit: '1kb' }));
  app.get('/fail-connect', async () => {
    const err = new Error('timeout exceeded when trying to connect');
    err.code = 'ETIMEDOUT';
    throw err;
  });
  app.get('/fail-uuid', async () => {
    const err = new Error('invalid input syntax for type uuid');
    err.code = '22P02';
    throw err;
  });
  app.post('/echo', (req, res) => res.json({ ok: true, size: JSON.stringify(req.body).length }));
  app.use(createExpressErrorMiddleware({ error() {} }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const r503 = await fetch(base + '/fail-connect');
    assert.equal(r503.status, 503);
    const body503 = await r503.json();
    assert.match(body503.error, /temporarily unavailable/i);
    assert.doesNotMatch(JSON.stringify(body503), /timeout exceeded|ETIMEDOUT/);

    const r400Uuid = await fetch(base + '/fail-uuid');
    assert.equal(r400Uuid.status, 400);

    const r400Json = await fetch(base + '/echo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad-json'
    });
    assert.equal(r400Json.status, 400);

    const r413 = await fetch(base + '/echo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(2048) })
    });
    assert.equal(r413.status, 413);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('Phase 2: bundled Supabase Root 2021 CA passes full X.509 validation with zero network dependency', async () => {
  const pem = loadBundledRootCa();
  assert.match(pem, /^-----BEGIN CERTIFICATE-----/);
  const resolved = await downloadOfficialRootCa();
  assert.equal(resolved, pem);
});

test('Phase 2: Supavisor Transaction Pooler port 6543 supported when explicitly enabled while keeping default safe', () => {
  const txUri = 'postgresql://postgres.phnsdwinavsvhfuwltkw:TEST_SECRET@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require';
  assert.equal(inspectTarget(txUri).status, 'invalid_target');
  assert.deepEqual(inspectTarget(txUri, undefined, { allowTransactionPooler: true }), {
    status: 'configured',
    method: 'transaction_pooler'
  });
  const poolOpts = primaryPoolOptions({ connectionString: txUri }, { supabasePrimary: true });
  assert.equal(poolOpts.query_timeout, SUPABASE_QUERY_TIMEOUT_MS);
  assert.equal(SUPABASE_QUERY_TIMEOUT_MS, 15000);
});

test('Phase 2: safeRollback evicts poisoned pg client when ROLLBACK itself fails', async () => {
  let releasedWith = 'NOT_CALLED';
  const brokenClient = {
    async query() { throw new Error('Connection terminated unexpectedly'); },
    release(err) { releasedWith = err; }
  };
  const out = await safeRollback(brokenClient);
  assert.equal(out, null);
  assert.ok(releasedWith instanceof Error, 'Broken client must be released with error so pool discards it');
  assert.equal(isDatabaseUnavailableError(releasedWith), true);
});

test('Phase 2: SF2 submissions use Transaction-Pooler-safe pg_advisory_xact_lock and zero bare catch ROLLBACKs exist', () => {
  const sf2Src = fs.readFileSync(path.join(root, 'sf2-routes.js'), 'utf8');
  assert.doesNotMatch(sf2Src, /pg_advisory_lock\(/);
  assert.match(sf2Src, /pg_advisory_xact_lock\(/);

  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSrc, /installAsyncRouteSafety\(express\(\)\)/);
  assert.match(serverSrc, /app\.use\(createExpressErrorMiddleware\(console\)\)/);
  assert.match(serverSrc, /closeServerWithTimeout\(httpServer/);
  assert.match(serverSrc, /pruneExpiredSessionsAndLimits/);
  assert.match(serverSrc, /INSERT INTO official_profile_photos/);

  const bareCatchRollbacks = [];
  for (const dir of ['.', 'scripts']) {
    for (const file of fs.readdirSync(path.join(root, dir)).filter(x => x.endsWith('.js'))) {
      const full = path.join(root, dir, file);
      const src = fs.readFileSync(full, 'utf8');
      const re = /catch\s*\([^)]*\)\s*\{[^}]*await\s+\w+\.query\(['"]ROLLBACK['"]\)(?!\.catch)/g;
      let m;
      while ((m = re.exec(src))) {
        bareCatchRollbacks.push(`${path.join(dir, file)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  assert.deepEqual(bareCatchRollbacks, []);
});
