'use strict';
// Explicit opt-in only. The existing Render DATABASE_URL remains the default.
require('dotenv').config();
const { STAGING_RENDER_SERVICE } = require('./supabase-connection-preflight');

async function verifyStagingMigrationHistory() {
  const { Pool } = require('pg');
  const { handleIdleClientErrors } = require('../db-connection-reliability');
  const { configuredPrimaryPool } = require('../primary-database');
  const { inspectMigrationHistory } = require('./migrate');
  const pool = handleIdleClientErrors(new Pool({ ...configuredPrimaryPool(), max: 1, connectionTimeoutMillis: 6500 }));
  try {
    const report = await inspectMigrationHistory(pool);
    if (report.valid) return true;
    for (const {name, checksum, identicalFiles} of report.unregistered) {
      if (/^\d{3}_[a-z0-9_]+\.sql$/i.test(name) && /^[a-f0-9]{64}$/.test(checksum)) {
        console.warn('[Staging migration history] ' + JSON.stringify({name, checksum, identicalFiles}));
      }
    }
    if (report.reason.startsWith('Reviewed staging schema checks failed:')) console.error(report.reason);
    console.error(`Staging migration history could not be verified (${report.unregistered.length} unregistered entries).`);
    return false;
  } finally {
    await pool.end();
  }
}

async function main() {
  if (process.env.ATTENDIGO_PRIMARY_DATABASE === 'supabase') {
    if (!process.env.SUPABASE_DATABASE_URL) {
      throw new Error('Supabase cutover refused: database connection not configured');
    }
    const { approvedSupabasePrimaryProject, inspectTarget, downloadOfficialRootCa } = require('./supabase-connection-preflight');
    const allowTransactionPooler = process.env.ATTENDIGO_ALLOW_TRANSACTION_POOLER === 'true';
    if (inspectTarget(process.env.SUPABASE_DATABASE_URL, approvedSupabasePrimaryProject(), { allowTransactionPooler }).status !== 'configured') {
      throw new Error('Supabase cutover refused: unexpected database connection target');
    }
    // Verify the official CA using bundled/HTTPS X.509 checks before loading the app.
    // Never use rejectUnauthorized=false or NODE_TLS_REJECT_UNAUTHORIZED=0.
    process.env.ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA = await downloadOfficialRootCa();
    console.log('[Database] Verified Supabase TLS certificate for primary connection.');
  }
  if (process.env.RENDER_SERVICE_ID === STAGING_RENDER_SERVICE && process.env.ATTENDIGO_STRICT_MIGRATION_LEDGER === 'true') {
    if (!await verifyStagingMigrationHistory()) {
      process.exitCode = 1;
      return;
    }
  }
  require('../server');
}
main().catch(() => {
  // Do not log native connection errors: some include private connection strings.
  console.error('[Database] Startup failed; cannot establish secure primary configuration.');
  process.exitCode = 1;
});
