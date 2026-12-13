'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const starter = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'attendigo-start.js'), 'utf8');
const pack = require('../package.json');
const { configuredPrimaryPool, requirePostgresMaintenanceMode, resolvePrimaryPoolOptions } = require('../primary-database');
const PROJECT_REF = 'phnsdwinavsvhfuwltkw';

test('the selector preserves explicit local PostgreSQL and validates Supabase configuration', () => {
  const DATABASE_URL = 'postgres://local/test';
  assert.deepEqual(configuredPrimaryPool({ DATABASE_URL }), { connectionString: DATABASE_URL });
  assert.throws(() => configuredPrimaryPool({ ATTENDIGO_PRIMARY_DATABASE: 'supabse', DATABASE_URL }), /Unknown/);
  assert.throws(() => configuredPrimaryPool({ ATTENDIGO_PRIMARY_DATABASE: 'supabase', DATABASE_URL }), /SUPABASE_DATABASE_URL/);
  assert.match(server, /primaryPoolOptions\(configuredPrimaryPool\(\), \{ supabasePrimary \}\)/);
  assert.equal(pack.scripts.start, 'node scripts/attendigo-start.js');
});

test('the designated hosted services reject a missing or Render primary selection', () => {
  for (const RENDER_SERVICE_ID of ['srv-dbq25k6k1f9s73dd36i0','srv-dbvkgbu1egvs73aiivi0']) {
    const env = { RENDER_SERVICE_ID, DATABASE_URL:'postgres://legacy.example/fixture' };
    assert.throws(()=>configuredPrimaryPool(env),/requires ATTENDIGO_PRIMARY_DATABASE=supabase/);
    assert.throws(()=>configuredPrimaryPool({...env,ATTENDIGO_PRIMARY_DATABASE:'render'}),/requires ATTENDIGO_PRIMARY_DATABASE=supabase/);
    assert.throws(()=>configuredPrimaryPool({...env,ATTENDIGO_PRIMARY_DATABASE:'supabase'}),/SUPABASE_DATABASE_URL/);
  }
});

test('Cutover pins the approved target and rejects URL overrides of TLS or host', async () => {
  assert.match(starter, /await downloadOfficialRootCa\(\)/);
  const ca = '-----BEGIN CERTIFICATE-----\ntest certificate';
  const approved = `postgres://postgres:test@db.${PROJECT_REF}.supabase.co/postgres`;
  const env = { ATTENDIGO_PRIMARY_DATABASE: 'supabase', SUPABASE_DATABASE_URL: approved + '?sslmode=disable&host=other.example&sslcert=other' };
  assert.throws(() => configuredPrimaryPool(env), /trusted database certificate/);
  const options = await resolvePrimaryPoolOptions(env, async () => ca);
  assert.deepEqual(options, { connectionString: approved, ssl: { ca, rejectUnauthorized: true } });
  assert.deepEqual(configuredPrimaryPool({ ...env, ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA: ca }), options);
  await assert.rejects(resolvePrimaryPoolOptions({ ...env, SUPABASE_DATABASE_URL: 'postgres://postgres:test@foreign.example/postgres' }, async () => ca), /approved Attendigo project/);
});

test('Maintenance freeze blocks API writes and suppresses background mutation workers', () => {
  assert.match(server, /ATTENDIGO_MIGRATION_MODE === 'read_only'/);
  assert.match(server, /res\.status\(503\)\.json\(/);
  assert.match(server, /code: 'DATABASE_MAINTENANCE'/);
  assert.match(server, /if \(migrationReadOnly\) \{\s*app\.listen\([\s\S]+?return;\s*\}/);
  const gate = server.indexOf('if (migrationReadOnly) {', server.indexOf('async function start()'));
  const worker = server.indexOf('startSmsWorker(pool)');
  assert(gate > 0 && gate < worker);
});

test('the approved staging service must select its own Supabase project', async () => {
  const ca = '-----BEGIN CERTIFICATE-----\ntest certificate';
  const ref = 'isolatedstaging12345';
  const staging = {
    ATTENDIGO_PRIMARY_DATABASE: 'supabase',
    RENDER_SERVICE_ID: 'srv-dbvkgbu1egvs73aiivi0',
    ATTENDIGO_STAGING_SUPABASE_PROJECT_REF: ref,
    SUPABASE_DATABASE_URL: `postgres://postgres:fixture@db.${ref}.supabase.co/postgres`,
    ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA: ca
  };
  assert.deepEqual(configuredPrimaryPool(staging), await resolvePrimaryPoolOptions(staging, async () => ca));
  assert.throws(() => configuredPrimaryPool({ ...staging, ATTENDIGO_STAGING_SUPABASE_PROJECT_REF: undefined }), /separate Supabase project/);
  assert.throws(() => configuredPrimaryPool({ ...staging, ATTENDIGO_STAGING_SUPABASE_PROJECT_REF: PROJECT_REF }), /separate Supabase project/);
  assert.throws(() => configuredPrimaryPool({ ...staging, SUPABASE_DATABASE_URL: `postgres://postgres:fixture@db.${PROJECT_REF}.supabase.co/postgres` }), /approved Attendigo project/);
  assert.throws(() => configuredPrimaryPool({ ...staging, RENDER_SERVICE_ID: 'srv-dbq25k6k1f9s73dd36i0' }), /only allowed on the approved staging service/);
});

test('standalone PostgreSQL maintenance refuses hosted and Supabase fallback paths', () => {
  const DATABASE_URL = 'postgres://legacy.example/disposable_test';
  assert.doesNotThrow(() => requirePostgresMaintenanceMode({ DATABASE_URL }));
  assert.throws(() => requirePostgresMaintenanceMode({
    ATTENDIGO_PRIMARY_DATABASE: 'supabase', DATABASE_URL
  }), /cannot use DATABASE_URL in Supabase mode/);
  assert.throws(() => requirePostgresMaintenanceMode({
    RENDER_SERVICE_ID: 'srv-dbq25k6k1f9s73dd36i0', DATABASE_URL
  }), /requires ATTENDIGO_PRIMARY_DATABASE=supabase/);
});
