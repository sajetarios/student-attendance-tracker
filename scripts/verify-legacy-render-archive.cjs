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

function normalizeConstraint({ kind, definition, ...identity }) {
  // PostgreSQL reparses CHECK expressions on restore. For these literal-only
  // varchar arrays it distributes the cast to text across the array elements.
  if (kind === 'c') {
    definition = definition.replace(
      /ARRAY\[('[A-Z0-9_]+'::character varying(?:, '[A-Z0-9_]+'::character varying)*)\]::text\[\]/g,
      (_, items) => 'ARRAY[' + items.split(', ').map(item => item + '::text').join(', ') + ']'
    );
  }
  return { ...identity, kind, definition };
}

async function withReadOnlySnapshot(url, ssl, read) {
  const client = new Client({
    connectionString: url,
    ssl,
    connectionTimeoutMillis: 12000, query_timeout: 45000
  });
  try {
    await client.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL row_security = off');
    await client.query('SET LOCAL search_path = pg_catalog, public');
    const result = await read(client);
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end();
  }
}

async function measure(client) {
    const [{ version }] = (await client.query('SELECT current_setting(\'server_version_num\')::int AS version')).rows;
    assert.equal(Math.floor(version / 10000), 18);
    const tables = (await client.query(`
      SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname <> 'information_schema'
        AND n.nspname !~ '^pg_'
      ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"`)).rows;
    const plainTables = tables.filter(table => ['r', 'p'].includes(table.kind));
    const quotedTargets = plainTables.map(table => identifier(table.schema) + '.' + identifier(table.name));
    const rows = quotedTargets.length ? (await client.query(quotedTargets.map((table,index) =>
      'SELECT ' + index + ' AS ordinal, count(*)::text AS count FROM ' + table).join(' UNION ALL ') + ' ORDER BY ordinal')).rows : [];
    const constraints = (await client.query(`
      SELECT n.nspname,c.relname,k.conname,k.contype AS kind,k.convalidated,k.conenforced,
        pg_catalog.pg_get_constraintdef(k.oid, true) AS definition
      FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
      ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C",k.conname COLLATE "C",k.contype`)).rows.map(normalizeConstraint);
    const migrations = (await client.query('SELECT migration_name,checksum FROM public.schema_migrations ORDER BY migration_name COLLATE "C"')).rows;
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
    return {
      version, tables: plainTables.length, constraints: constraints.length, migrations: migrations.length, sf2,
      signatures: { catalog: digest(tables), counts: digest(rows), constraints: digest(constraints), migrations: digest(migrations), sf2: digest(sf2) }
    };
}

async function backup(command, files, snapshot) {
  const env = { ...process.env, ATTENDIGO_PRIMARY_DATABASE: 'render',
    PG_DUMP_BIN: path.join(toolRoot, 'pg_dump'), PG_RESTORE_BIN: path.join(toolRoot, 'pg_restore'),
    PGSSLROOTCERT: caPath, ATTENDIGO_RESTORE_TEST_DATABASE_URL: restoreUrl,
    NODE_USE_ENV_PROXY: '1', PGCONNECT_TIMEOUT: '12' };
  delete env.PGOPTIONS;
  delete env.ATTENDIGO_BACKUP_SNAPSHOT;
  if (snapshot) {
    env.PGOPTIONS = '-c default_transaction_read_only=on';
    env.ATTENDIGO_BACKUP_SNAPSHOT = snapshot;
  }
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
  let folder;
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
    folder = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP || '/tmp', 'attendigo-legacy-private-'));
    const encrypted = path.join(folder, 'uploaded.attbk');
    const retrieved = path.join(folder, 'readback.attbk');
    stage = 'open a verified TLS read-only snapshot of the legacy source';
    const ca = await fs.readFile(caPath, 'utf8');
    const before = await withReadOnlySnapshot(source.href, { ca, rejectUnauthorized: true }, async client => {
      const [{ snapshot }] = (await client.query('SELECT pg_export_snapshot() AS snapshot')).rows;
      stage = 'export, encrypt and upload the full legacy database';
      await backup('backup', [encrypted], snapshot);
      console.log(JSON.stringify({ status:'PRIVATE_OBJECT_UPLOADED', object:object.origin + object.pathname }));
      stage = 'measure the exact snapshot used for the export';
      return measure(client);
    });
    stage = 'verify the independently downloaded encrypted object';
    await backup('readback', [encrypted, retrieved]);
    stage = 'restore the downloaded object into the empty PostgreSQL 18 database';
    await backup('restore-test', [retrieved]);
    stage = 'measure the restored catalogs, migrations, table counts and SF2 checksums';
    const restored = await withReadOnlySnapshot(restoreUrl, false, measure);
    stage = 'compare the source snapshot with the restored database';
    const mismatches = Object.keys(before.signatures).filter(key => before.signatures[key] !== restored.signatures[key]);
    const summary = ({ version, tables, constraints, migrations, sf2 }) => ({ version, tables, constraints, migrations, sf2 });
    console.log(JSON.stringify({ status: 'LEGACY_ARCHIVE_COMPARISON', mismatches, source: summary(before), restored: summary(restored) }));
    assert.equal(mismatches.length, 0);
    assert.equal(restored.sf2.invalid, 0);
    console.log(JSON.stringify({ status:'LEGACY_ARCHIVE_VERIFIED', ...summary(restored), finishedAt:new Date().toISOString(),
      object:object.origin + object.pathname }));
  } catch (error) {
    const code = /^[A-Z0-9_]{2,32}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED';
    console.error('Legacy archive verification could not ' + stage + ' (' + code + '). No secret values were printed.');
    process.exitCode = 1;
  } finally {
    if (folder) await fs.rm(folder, { recursive: true, force: true });
  }
}

if (require.main === module) main();
module.exports = { measure, withReadOnlySnapshot };
