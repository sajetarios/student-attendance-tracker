'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const { start } = require('../server');
const { run: runWorker } = require('../sms-worker');

async function bind(port = 0) {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}
function stop(server) { return new Promise(resolve => server.close(resolve)); }
async function availablePort() {
  const server = await bind();
  const port = server.address().port;
  await stop(server);
  return port;
}
function temporaryEnv(t, values) {
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}
function unusedPool() {
  return { ended: 0, async end() { this.ended++; }, async connect() { throw new Error('Database access must not occur.'); } };
}

test('server rejects invalid configuration and closes its pool before listening', async t => {
  const badPortPool = unusedPool();
  await assert.rejects(start({ pool: badPortPool, port: -1 }), /PORT/);
  assert.equal(badPortPool.ended, 1);
  temporaryEnv(t, { HTTPS_CERT_PATH: path.join(os.tmpdir(), 'attendigo-missing-certificate'), HTTPS_KEY_PATH: path.join(os.tmpdir(), 'attendigo-missing-key') });
  const missingCertificatePool = unusedPool();
  await assert.rejects(start({ pool: missingCertificatePool, port: 0 }), /HTTPS requires both/);
  assert.equal(missingCertificatePool.ended, 1);
});

test('SMS worker releases its pool on configuration and migration startup failures', async () => {
  const badConfig = unusedPool();
  await assert.rejects(runWorker({ pool: badConfig, env: { SMS_MAX_ATTEMPTS: 'invalid' } }), /SMS_MAX_ATTEMPTS/);
  assert.equal(badConfig.ended, 1);
  const failedMigration = unusedPool();
  const signalsBefore = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
  await assert.rejects(runWorker({ pool: failedMigration, env: {} }), /Database access must not occur/);
  assert.equal(failedMigration.ended, 1);
  assert.deepEqual(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal)), signalsBefore);
});

test('server startup rollback and graceful shutdown release real listeners and database pools', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for lifecycle verification'
}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-lifecycle-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const certificate = path.join(directory, 'synthetic-cert.pem');
  const key = path.join(directory, 'synthetic-key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', certificate, '-days', '1', '-subj', '/CN=localhost'], { stdio: 'pipe' });
  temporaryEnv(t, { HTTPS_CERT_PATH: certificate, HTTPS_KEY_PATH: key, HTTPS_PORT: '3443', FORCE_HTTPS: 'false' });

  await t.test('invalid HTTPS ports and malformed TLS credentials fail before opening HTTP', async () => {
    process.env.HTTPS_PORT = 'not-a-port';
    const invalidPortPool = unusedPool();
    await assert.rejects(start({ pool: invalidPortPool, port: 0 }), /HTTPS_PORT/);
    assert.equal(invalidPortPool.ended, 1);
    process.env.HTTPS_PORT = '3443';
    const badCertificate = path.join(directory, 'invalid.pem');
    await fs.writeFile(badCertificate, 'Invalid certificate fixture');
    process.env.HTTPS_CERT_PATH = badCertificate;
    const malformedPool = unusedPool();
    await assert.rejects(start({ pool: malformedPool, port: 0 }));
    assert.equal(malformedPool.ended, 1);
    process.env.HTTPS_CERT_PATH = certificate;
  });

  await t.test('HTTPS bind failure closes the already opened HTTP listener', async () => {
    const occupied = await bind();
    const httpPort = await availablePort();
    process.env.HTTPS_PORT = String(occupied.address().port);
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
      await assert.rejects(start({ pool, port: httpPort, host: '127.0.0.1' }), error => error.code === 'EADDRINUSE');
      assert.equal(pool.ended, true);
      const rebound = await bind(httpPort);
      await stop(rebound);
    } finally { await stop(occupied); if (!pool.ended) await pool.end(); }
  });

  await t.test('normal shutdown is idempotent and drains both listener types', async () => {
    process.env.HTTPS_PORT = String(await availablePort());
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const runtime = await start({ pool, port: 0, host: '127.0.0.1' });
    const httpPort = runtime.server.address().port;
    const httpsPort = runtime.secureServer.address().port;
    try {
      const response = await fetch(`http://127.0.0.1:${httpPort}/health`);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).database, 'up');
      const secureStatus = await new Promise((resolve, reject) => {
        https.get({ host: '127.0.0.1', port: httpsPort, path: '/health', rejectUnauthorized: false }, response => {
          response.resume(); response.once('end', () => resolve(response.statusCode));
        }).once('error', reject);
      });
      assert.equal(secureStatus, 200);
      const firstClose = runtime.close();
      assert.equal(runtime.close(), firstClose);
      await firstClose;
      assert.equal(runtime.app.locals.stopping, true);
      assert.equal(pool.ended, true);
      const [httpAgain, httpsAgain] = await Promise.all([bind(httpPort), bind(httpsPort)]);
      await Promise.all([stop(httpAgain), stop(httpsAgain)]);
    } finally { await runtime.close(); }
  });
});
