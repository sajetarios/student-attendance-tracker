'use strict';
require('dotenv').config();
const {Pool}=require('pg');
const {startSmsWorker}=require('./sms-service');
const { resolvePrimaryPoolOptions } = require('./primary-database');
const { diagnosticCode, handleIdleClientErrors } = require('./db-connection-reliability');

async function main() {
  if (process.env.ATTENDIGO_MIGRATION_MODE === 'read_only') {
    console.log('[SMS] Standalone delivery paused for database maintenance.');
    return;
  }
  const pool = handleIdleClientErrors(new Pool({
    ...await resolvePrimaryPoolOptions(), max: 1, connectionTimeoutMillis: 8000, idleTimeoutMillis: 10000
  }));
  const worker = startSmsWorker(pool);
  // The embedded worker uses the web server's lifetime.
  const keepAlive = setInterval(() => {}, 60000);
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(keepAlive);
    try { await worker.stop(); }
    finally { await pool.end(); }
  }
  function shutdown() { void stop().catch(reportFailure); }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

function reportFailure(error) {
  console.error('[SMS] Standalone worker failed code=' + diagnosticCode(error));
  process.exitCode = 1;
}

main().catch(reportFailure);
