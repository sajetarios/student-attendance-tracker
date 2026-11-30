'use strict';
require('dotenv').config();
const { Pool } = require('pg');
const { startSmsWorker } = require('./sms-service');
const { resolveMigrationPoolOptions } = require('./scripts/db-migrate');
const { primaryPoolOptions, handleIdleClientErrors, diagnosticCode } = require('./db-connection-reliability');

async function startStandaloneWorker(options = {}) {
  const env = options.env || process.env;
  let pool = options.pool;
  const closePool = options.closePool ?? !pool;
  let worker, keepAlive, stopping, signalsInstalled = false;
  function signalStop() {
    void stop().catch(error => { console.error('SMS worker shutdown failed:', diagnosticCode(error)); process.exitCode = 1; });
  }
  function stop() {
    if (stopping) return stopping;
    clearInterval(keepAlive);
    if (signalsInstalled) {
      process.removeListener('SIGTERM', signalStop); process.removeListener('SIGINT', signalStop);
      signalsInstalled = false;
    }
    stopping = (async () => {
      const results = await Promise.allSettled([Promise.resolve().then(() => worker?.stop())]);
      if (pool && closePool) results.push(...await Promise.allSettled([Promise.resolve().then(() => pool.end())]));
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (errors.length) throw new AggregateError(errors, 'SMS worker cleanup failed.');
    })();
    return stopping;
  }
  try {
    if (!pool) {
      // Uses the same explicit primary selection, approved Supabase target and
      // verified CA as provisioning/migrations. Never fall back to Render.
      const config = await (options.resolvePoolOptions || resolveMigrationPoolOptions)(env);
      const PoolClass = options.PoolClass || Pool;
      pool = handleIdleClientErrors(new PoolClass(primaryPoolOptions(config, { supabasePrimary: env.ATTENDIGO_PRIMARY_DATABASE === 'supabase' })));
    }
    await pool.query('SELECT 1');
    worker = (options.startWorker || startSmsWorker)(pool, { env });
    // Embedded workers use the web server's lifetime. This process needs its
    // own handle, which is removed before draining the current delivery.
    if (options.keepAlive !== false) keepAlive = setInterval(() => {}, 60000);
    if (options.handleSignals) {
      process.once('SIGTERM', signalStop); process.once('SIGINT', signalStop); signalsInstalled = true;
    }
    return { pool, stop };
  } catch (error) {
    try { await stop(); } catch (cleanupError) { console.error('SMS worker startup cleanup failed:', diagnosticCode(cleanupError)); }
    throw error;
  }
}

if (require.main === module) startStandaloneWorker({ handleSignals: true }).catch(error => {
  console.error('SMS worker startup failed:', diagnosticCode(error));
  process.exitCode = 1;
});
module.exports = { startStandaloneWorker };
