'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');

const app = process.cwd();
const toolRoot = '/usr/lib/postgresql/18/bin';
const fromApp = createRequire(app + '/package.json');
const { Client } = fromApp('pg');
const { checkedReadbackUrls } = fromApp('./scripts/verified-database-backup');
const restoreUrl = 'postgres://postgres:attendigo_isolated_restore@127.0.0.1:5432/attendigo_legacy_restore_test';
const caPath = process.env.PGSSLROOTCERT || '/etc/ssl/certs/ca-certificates.crt';
const required = ['DATABASE_URL', 'ATTENDIGO_BACKUP_KEY_BASE64',
  'ATTENDIGO_BACKUP_SIGNED_PUT_URL', 'ATTENDIGO_BACKUP_SIGNED_GET_URL'];

const identifier = value => '"' + value.replaceAll('"', '""') + '"';
const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

async function measure(url, legacy) {
  const ca = legacy && await fs.readFile(caPath, 'utf8');
  const client = new Client({
    connectionString: url,
    ssl: legacy ? { ca, rejectUnauthorized: true } : false,
    connectionTimeoutMillis: 12000, query_timeout: 45000
  });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL row_security = off');
    const [{ version }] = (await client.query('SELECT current_setting(\'server_version_num\')::int AS version')).rows;
    assert.equal(Math.floor(version / 10000), 18);
    const tables = (await client.query(`
      SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname <> 'information_schema'
        AND n.nspname !~ '^pg_'
      ORDER BY n.nspname,c.relname`)).rows;
    const plainTables = tables.filter(table => ['r', 'p'].includes(table.kind));
    const quotedTargets = plainTables.map(table => identifier(table.schema) + '.' + identifier(table.name));
    const rows = (await client.query(quotedTargets.map((table,index) =>
      'SELECT ' + index + ' AS ordinal, count(*)::text AS count FROM ' + table).join(' UNION ALL ') + ' ORDER BY ordinal')).rows;
    const constraints = (await client.query(`
      SELECT n.nspname,c.relname,k.conname,pg_catalog.pg_get_constraintdef(k.oid) AS definition
      FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
      ORDER BY n.nspname,c.relname,k.conname`)).rows;
    const migrations = (await client.query('SELECT migration_name,checksum FROM public.schema_migrations ORDER BY migration_name')).rows;
    let sf2 = { stored: 0, invalid: 0 };
    const sf2FileColumns = (await client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='sf2_submissions' AND column_name IN ('file_bytes','file_size','file_sha256')`)).rows;
    if (sf2FileColumns.some(column => column.column_name === 'file_bytes')) {
      assert.equal(sf2FileColumns.length, 3);
      sf2 = (await client.query(`SELECT count(*) FILTER (WHERE file_bytes IS NOT NULL)::int AS stored,
        count(*) FILTER (WHERE file_bytes IS NOT NULL
          AND (file_sha256 IS DISTINCT FROM encode(sha256(file_bytes),'hex')
               OR file_size IS DISTINCT FROM octet_length(file_bytes)))::int AS invalid
        FROM public.sf2_submissions`)).rows[0];
    }
    await client.query('COMMIT');
    return { tables: plainTables.length, constraints: constraints.length,
      migrations: migrations.length, sf2, signature: digest([tables, rows, constraints, migrations, sf2]) };
  } finally {
    await client.end();
  }
}

async function backup(command, files, carryReadOnly) {
  const env = { ...process.env, ATTENDIGO_PRIMARY_DATABASE: 'render',
    PG_DUMP_BIN: path.join(toolRoot, 'pg_dump'), PG_RESTORE_BIN: path.join(toolRoot, 'pg_restore'),
    PGSSLROOTCERT: caPath, ATTENDIGO_RESTORE_TEST_DATABASE_URL: restoreUrl,
    NODE_USE_ENV_PROXY: '1', PGCONNECT_TIMEOUT: '12' };
  if (carryReadOnly) env.PGOPTIONS = '-c default_transaction_read_only=on';
  else delete env.PGOPTIONS;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [app + '/scripts/verified-database-backup.js', command, ...files],
      { cwd: app, env, stdio: ['ignore', 'inherit', 'ignore'] });
    child.on('error', reject);
    child.on('exit', status => status === 0 ? resolve() : reject(new Error('The archive command did not succeed')));
  });
}

async function main() {
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) {
    console.log('Vault bindings required: ' + missing.join(', '));
    process.exitCode = 2;
    return;
  }
  let stage = 'validate the configured legacy source and private object';
  try {
    const source = new URL(process.env.DATABASE_URL);
    assert.ok(['postgres:', 'postgresql:'].includes(source.protocol));
    assert.equal(source.pathname, '/student_tracker_bpv7');
    assert.equal(source.hostname, 'dpg-dbq1vg3l550s739ank8g-a.singapore-postgres.render.com');
    source.search = '';
    source.hash = '';
    assert.ok(source.username && source.password);
    const object = checkedReadbackUrls(process.env.ATTENDIGO_BACKUP_SIGNED_PUT_URL, process.env.ATTENDIGO_BACKUP_SIGNED_GET_URL);
    assert.equal(Buffer.from(process.env.ATTENDIGO_BACKUP_KEY_BASE64, 'base64').length, 32);
    const folder = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP || '/tmp', 'attendigo-legacy-private-'));
    const encrypted = path.join(folder, 'uploaded.attbk');
    const retrieved = path.join(folder, 'readback.attbk');
    stage = 'read a consistent catalog and aggregate snapshot from the legacy source';
    const before = await measure(source.href, true);
    stage = 'export, encrypt and upload the full legacy database';
    await backup('backup', [encrypted], true);
    console.log(JSON.stringify({ status:'PRIVATE_OBJECT_UPLOADED', object:object.origin + object.pathname }));
    stage = 'verify the independently downloaded encrypted object';
    await backup('readback', [encrypted, retrieved], false);
    stage = 'restore the downloaded object into the empty PostgreSQL 18 database';
    await backup('restore-test', [retrieved], false);
    stage = 'compare restored catalogs, migrations, table counts and SF2 checksums';
    const restored = await measure(restoreUrl, false);
    const latest = await measure(source.href, true);
    assert.equal(before.signature, latest.signature, 'Source aggregates changed during the backup window');
    assert.deepEqual(restored, before);
    assert.equal(restored.sf2.invalid, 0);
    console.log(JSON.stringify({ status:'LEGACY_ARCHIVE_VERIFIED', ...restored, finishedAt:new Date().toISOString(),
      object:object.origin + object.pathname }));
  } catch {
    console.error('Legacy archive verification could not ' + stage + '. No secret values were printed.');
    process.exitCode = 1;
  }
}

main();
