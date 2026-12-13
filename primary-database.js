'use strict';

const {
  PRODUCTION_RENDER_SERVICE, STAGING_RENDER_SERVICE,
  approvedSupabasePrimaryProject, inspectTarget, downloadOfficialRootCa
} = require('./scripts/supabase-connection-preflight');

function primaryDatabaseMode(env = process.env) {
  const mode = env.ATTENDIGO_PRIMARY_DATABASE || 'render';
  if (mode !== 'render' && mode !== 'supabase') throw Error('Unknown Attendigo primary database mode.');
  const officialService = [PRODUCTION_RENDER_SERVICE,STAGING_RENDER_SERVICE].includes(env.RENDER_SERVICE_ID);
  if (officialService && mode !== 'supabase') {
    throw Error('This AttendiGo service requires ATTENDIGO_PRIMARY_DATABASE=supabase.');
  }
  return mode;
}

function requirePostgresMaintenanceMode(env = process.env) {
  if (primaryDatabaseMode(env) !== 'render') {
    throw Error('This maintenance command requires a separate PostgreSQL target. It cannot use DATABASE_URL in Supabase mode.');
  }
}

function configuredPrimaryPool(env = process.env) {
  if (primaryDatabaseMode(env) === 'render') {
    if (!env.DATABASE_URL) throw Error('DATABASE_URL is required for the Render primary.');
    return { connectionString: env.DATABASE_URL };
  }
  requireSupabaseTarget(env);
  return supabasePoolOptions(env.SUPABASE_DATABASE_URL, env.ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA);
}

function requireSupabaseTarget(env) {
  const value = env.SUPABASE_DATABASE_URL;
  if (!value) throw Error('SUPABASE_DATABASE_URL is required for the Supabase primary.');
  const allowTransactionPooler = env.ATTENDIGO_ALLOW_TRANSACTION_POOLER === 'true';
  if (inspectTarget(value, approvedSupabasePrimaryProject(env), { allowTransactionPooler }).status !== 'configured') throw Error('Supabase primary refused: target is not the approved Attendigo project.');
}

function supabasePoolOptions(connectionString, ca) {
  if (!ca || !ca.startsWith('-----BEGIN CERTIFICATE-----')) {
    throw Error('Supabase primary refused: trusted database certificate unavailable.');
  }
  const url = new URL(connectionString);
  // node-postgres URL options can replace the reviewed host and TLS settings.
  url.search = '';
  return { connectionString: url.toString(), ssl: { ca, rejectUnauthorized: true } };
}

async function resolvePrimaryPoolOptions(env = process.env, downloadCa = downloadOfficialRootCa) {
  if (primaryDatabaseMode(env) === 'render') return configuredPrimaryPool(env);
  requireSupabaseTarget(env);
  return supabasePoolOptions(env.SUPABASE_DATABASE_URL, await downloadCa());
}

function resolveWritablePrimaryPoolOptions(env = process.env) {
  if (env.ATTENDIGO_MIGRATION_MODE === 'read_only') throw Error('Database maintenance is active. Account and school changes are paused.');
  return resolvePrimaryPoolOptions(env);
}

module.exports = { primaryDatabaseMode, requirePostgresMaintenanceMode, configuredPrimaryPool, resolvePrimaryPoolOptions, resolveWritablePrimaryPoolOptions };
