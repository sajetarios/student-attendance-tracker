'use strict';

const assert = require('node:assert/strict');
const { resolvePrimaryPoolOptions } = require('../primary-database');
const { PRODUCTION_RENDER_SERVICE } = require('./supabase-connection-preflight');
const { withReadOnlySnapshot } = require('./verify-legacy-render-archive.cjs');

async function inspectDatabase(client) {
  const { rows: [evidence] } = await client.query(`
    WITH relations AS (
      SELECT c.oid, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p')
    )
    SELECT current_setting('server_version_num')::int AS version,
      current_setting('max_connections')::int AS max_connections,
      (SELECT sum(numbackends)::int FROM pg_stat_database) AS observed_backends,
      (SELECT count(*)::int FROM public.schema_migrations) AS migration_entries,
      (SELECT count(*)::int FROM relations) AS public_tables,
      (SELECT count(*)::int FROM relations WHERE NOT relrowsecurity) AS tables_without_rls,
      (SELECT count(*)::int FROM relations WHERE
        has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
        has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
        has_any_column_privilege('anon',oid,'SELECT,INSERT,UPDATE,REFERENCES') OR
        has_any_column_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,REFERENCES')) AS tables_with_client_grants,
      (SELECT count(*)::int FROM pg_index i JOIN relations t ON t.oid=i.indrelid
        WHERE NOT i.indisvalid OR NOT i.indisready) AS invalid_public_indexes,
      (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
        WHERE n.nspname='public' AND p.prosecdef AND (has_function_privilege('anon',p.oid,'EXECUTE') OR
          has_function_privilege('authenticated',p.oid,'EXECUTE'))) AS client_callable_security_definers`);
  return evidence;
}

async function inspectHosting(token) {
  if (!token) return { status: 'read_token_unavailable' };
  async function read(path) {
    const response = await fetch('https://api.render.com/v1' + path, {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    return response.ok ? response.json() : null;
  }
  const path = '/services/' + PRODUCTION_RENDER_SERVICE;
  const [service, setting, deployments] = await Promise.all([
    read(path), read(path + '/env-vars/ATTENDIGO_PRIMARY_DATABASE'), read(path + '/deploys?limit=20')
  ]);
  const liveCommit = Array.isArray(deployments) && deployments.find(entry => entry.deploy?.status === 'live')?.deploy?.commit?.id;
  const owner = service?.ownerId;
  const services = owner ? await read('/services?limit=100&ownerId=' + encodeURIComponent(owner)) : null;
  return {
    status: service ? 'service_visible' : 'service_unavailable',
    primaryConfiguration: setting?.value === 'supabase' ? 'supabase' : setting ? 'unexpected' : 'unavailable',
    liveCommit: /^[0-9a-f]{40}$/.test(liveCommit || '') ? liveCommit : null,
    inventoryComplete: Array.isArray(services) && services.length < 100,
    backgroundWorkers: Array.isArray(services) ? services.filter(entry => entry.service?.type === 'background_worker').length : null,
    cronJobs: Array.isArray(services) ? services.filter(entry => entry.service?.type === 'cron_job').length : null
  };
}

async function main() {
  const options = await resolvePrimaryPoolOptions({ ...process.env, ATTENDIGO_PRIMARY_DATABASE: 'supabase' });
  const database = await withReadOnlySnapshot(options.connectionString, options.ssl, inspectDatabase);
  assert.ok(database.public_tables > 0);
  console.log(JSON.stringify({ status: 'SUPABASE_PRODUCTION_AUDITED_READ_ONLY', ...database }));
  const hosting = await inspectHosting(process.env.ATTENDIGO_RENDER_READ_TOKEN).catch(() => ({ status: 'read_failed' }));
  console.log(JSON.stringify({ status: 'RENDER_PRODUCTION_METADATA', hosting }));
}

if (require.main === module) main().catch(error => {
  const code = /^[A-Z0-9_]{2,32}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED';
  console.error('Read-only Supabase production audit failed (' + code + ').');
  process.exitCode = 1;
});

module.exports = { inspectDatabase };
