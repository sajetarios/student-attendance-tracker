'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { database } = require('./helpers/database-safety-fixture');
const { runMigrations, readMigrationSet, validateHistory, inspectMigrationHistory, withMigrationLock, stripTransactionWrappers, OPTIONAL_DEMO_MIGRATIONS } = require('../scripts/migrate');
const { adoptExistingTestDatabase, BASELINE_MIGRATIONS } = require('../scripts/adopt-existing-test-db');
const legacy = require('../scripts/legacy-migration-ledger.json');
const stagingLegacy = require('../scripts/staging-migration-ledger.json');
const quiet = { log() {} };
const integration = (name, fn) => test(name, { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for native PostgreSQL verification' }, fn);

test('verified legacy ledger pairs and the established 076 revision are exact exceptions', async () => {
  const files = await readMigrationSet();
  const history = files.map(file => ({ migration_name: file.name, checksum: file.hash }));
  history.find(row => row.migration_name.startsWith('076')).checksum = 'ffca3411adce0027cff7fea91dcb0f66c2eeeb0d4770fa8991af57176193e969';
  history.push(...legacy.entries.map(entry => ({ ...entry })));
  assert.equal(validateHistory(files, history, { strictLedger: true }).size, files.length);
  assert.equal(legacy.provenance.originalSqlAvailable, false);
  assert.throws(() => validateHistory(files, history.map(row => row.migration_name === legacy.entries[0].migration_name ? { ...row, checksum: 'changed' } : row), { strictLedger: true }), /Checksum mismatch for legacy/);
  assert.throws(() => validateHistory(files, [...history, { migration_name: '999_unknown.sql', checksum: 'unknown' }], { strictLedger: true }), /unknown migration/);
  const warnings = [];
  assert.equal(validateHistory(files, [...history, { migration_name: '106_offline_lunch_qr_attendance.sql', checksum: 'historical' }], { logger: { warn: m => warnings.push(m) } }).size, files.length);
  assert.ok(warnings.some(w => w.includes('106_offline_lunch_qr_attendance.sql')));
});

test('migration lock acquisition and failed unlock always release or discard the connection', async () => {
  let discarded;
  const client = { async query(sql) { if (sql.includes('pg_advisory_unlock')) throw new Error('Synthetic interrupted socket'); return { rows: [] }; }, release(value) { discarded = value; } };
  assert.equal(await withMigrationLock({ connect: async () => client }, async () => 'finished'), 'finished');
  assert.equal(discarded, true);
});

test('reviewed staging records require exact checksums and their recorded successors', async () => {
  const files = await readMigrationSet();
  const currentHistory = files.map(file => ({ migration_name: file.name, checksum: file.hash }));
  const stagingHistory = stagingLegacy.entries.map(entry => ({ migration_name: entry.name, checksum: entry.checksum }));
  const history = [...currentHistory, ...stagingHistory];
  assert.equal(validateHistory(files, history, { strictLedger: true, staging: true }).size, files.length);
  assert.throws(() => validateHistory(files, history, { strictLedger: true, staging: false }), /unknown migration/);
  assert.throws(() => validateHistory(files, [...history, { ...stagingHistory[0], checksum: 'altered' }], {
    strictLedger: true, staging: true
  }), /Checksum mismatch for reviewed staging entry/);
  const successor = stagingLegacy.entries[0].currentMigration;
  assert.throws(() => validateHistory(files, history.filter(row => row.migration_name !== successor), {
    strictLedger: true, staging: true
  }), /requires recorded migration/);
});

integration('a one-connection pool completes concurrent migrations exactly once and preserves optional demo gaps', async t => {
  const { pool } = await database(t, 'concurrent', { max: 1, connectionTimeoutMillis: 15000 });
  const results = await Promise.all([runMigrations(pool, quiet), runMigrations(pool, quiet)]);
  const files = await readMigrationSet();
  assert.equal(results.reduce((sum, result) => sum + result.applied.length, 0), files.length - OPTIONAL_DEMO_MIGRATIONS.size);
  const history = await pool.query('SELECT migration_name FROM schema_migrations');
  assert.equal(history.rowCount, files.length - OPTIONAL_DEMO_MIGRATIONS.size);
  assert.ok(history.rows.every(row => !OPTIONAL_DEMO_MIGRATIONS.has(row.migration_name)));
  assert.deepEqual((await runMigrations(pool, quiet)).applied, []);
});

integration('legacy compatibility preserves ledger bytes; unknown, modified, and gapped history fail before DDL', async t => {
  const { pool } = await database(t, 'history');
  await runMigrations(pool, quiet);
  for (const row of legacy.entries) await pool.query('INSERT INTO schema_migrations(migration_name,checksum) VALUES($1,$2)', [row.migration_name, row.checksum]);
  await pool.query("UPDATE schema_migrations SET checksum='ffca3411adce0027cff7fea91dcb0f66c2eeeb0d4770fa8991af57176193e969' WHERE migration_name LIKE '076%'");
  const before = (await pool.query('SELECT migration_name,checksum,applied_at FROM schema_migrations ORDER BY migration_name')).rows;
  assert.deepEqual((await runMigrations(pool, quiet)).applied, []);
  assert.deepEqual((await pool.query('SELECT migration_name,checksum,applied_at FROM schema_migrations ORDER BY migration_name')).rows, before);
  async function rejectsWithoutWrites(pattern, opts = {}) {
    const writes = [];
    const traced = { async connect() {
      const client = await pool.connect();
      return { query(sql, args) { if (/^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|BEGIN)\b/i.test(sql)) writes.push(sql); return client.query(sql, args); }, release: value => client.release(value) };
    } };
    await assert.rejects(runMigrations(traced, quiet, opts), pattern);
    assert.deepEqual(writes, []);
  }
  const files = await readMigrationSet();
  const last = files.at(-1);
  const prev = files.at(-2);
  await pool.query('UPDATE schema_migrations SET checksum=$2 WHERE migration_name=$1', [legacy.entries[0].migration_name, 'tampered']);
  await rejectsWithoutWrites(/Checksum mismatch for legacy/, { strictLedger: true });
  await pool.query('UPDATE schema_migrations SET checksum=$2 WHERE migration_name=$1', [legacy.entries[0].migration_name, legacy.entries[0].checksum]);
  await pool.query("INSERT INTO schema_migrations(migration_name,checksum) VALUES('999_future.sql','unknown')");
  await pool.query('INSERT INTO schema_migrations(migration_name,checksum) VALUES($1,$2)', ['997_renumbered.sql', files[0].hash]);
  const stagedHistory = (await pool.query('SELECT * FROM schema_migrations ORDER BY migration_name')).rows;
  const report = await inspectMigrationHistory(pool);
  assert.equal(report.valid, false);
  assert.deepEqual(report.unregistered, [
    {name:'997_renumbered.sql', checksum:files[0].hash, identicalFiles:[files[0].name]},
    {name:'999_future.sql', checksum:'unknown', identicalFiles:[]}
  ]);
  assert.deepEqual((await pool.query('SELECT * FROM schema_migrations ORDER BY migration_name')).rows, stagedHistory);
  await rejectsWithoutWrites(/unknown migration/, { strictLedger: true });
  await pool.query("DELETE FROM schema_migrations WHERE migration_name IN ('997_renumbered.sql','999_future.sql')");
  assert.deepEqual(await inspectMigrationHistory(pool), {valid:true,pending:[],unregistered:[]});
  await pool.query('UPDATE schema_migrations SET checksum=$1 WHERE migration_name=$2', ['tampered', last.name]);
  await rejectsWithoutWrites(new RegExp('Checksum mismatch for ' + last.name.slice(0, 3)));
  await pool.query('UPDATE schema_migrations SET checksum=$1 WHERE migration_name=$2', [last.hash, last.name]);
  await pool.query('DELETE FROM schema_migrations WHERE migration_name=$1', [prev.name]);
  await rejectsWithoutWrites(/not contiguous/, { strictLedger: true });
});

integration('failed migration DDL and history roll back; retry preserves existing school records', async t => {
  const { pool } = await database(t, 'rollback');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-migration-fixture-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = await readMigrationSet();
  const last = files.at(-1);
  for (const file of files) await fs.writeFile(path.join(dir, file.name), file.raw);
  await fs.appendFile(path.join(dir, last.name), '\nCREATE TABLE must_rollback(id integer); SELECT synthetic_missing_function();\n');
  await assert.rejects(runMigrations(pool, quiet, { directory: dir }), new RegExp('Migration ' + last.name.slice(0, 3) + '.*failed'));
  assert.equal((await pool.query("SELECT to_regclass('must_rollback') AS name")).rows[0].name, null);
  assert.equal((await pool.query('SELECT 1 FROM schema_migrations WHERE migration_name=$1', [last.name])).rowCount, 0);
  const id = randomUUID();
  await pool.query("INSERT INTO schools(school_id,school_code,school_name) VALUES($1,'SYNTHETIC-RETRY','Preserved synthetic school')", [id]);
  assert.deepEqual((await runMigrations(pool, quiet)).applied, [last.name]);
  assert.equal((await pool.query('SELECT school_name FROM schools WHERE school_id=$1', [id])).rows[0].school_name, 'Preserved synthetic school');
});

integration('legacy test adoption applies later schema rather than inventing its history', async t => {
  const { pool, name } = await database(t, 'adoption', { max: 1 });
  const files = await readMigrationSet();
  for (const file of files.filter(file => BASELINE_MIGRATIONS.includes(file.name))) await pool.query(stripTransactionWrappers(file.raw));
  await assert.rejects(runMigrations(pool, quiet), /no migration history/);
  assert.equal((await pool.query("SELECT to_regclass('schema_migrations') AS name")).rows[0].name, null);
  const previous = { allow: process.env.ALLOW_TEST_DB_ADOPTION, confirm: process.env.CONFIRM_DATABASE_ADOPTION };
  process.env.ALLOW_TEST_DB_ADOPTION = 'YES';
  process.env.CONFIRM_DATABASE_ADOPTION = name;
  try {
    const adopted = await adoptExistingTestDatabase(pool, quiet);
    assert.equal(adopted.baselineAdopted, 5);
    assert.ok(adopted.applied.includes('072_durable_sf2_submission_files.sql'));
    assert.ok(adopted.applied.includes('105_system_reliability.sql'));
    assert.equal((await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='sf2_submissions' AND column_name='file_bytes'")).rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM schema_migrations')).rowCount, files.length - OPTIONAL_DEMO_MIGRATIONS.size);
  } finally {
    for (const [key, value] of [['ALLOW_TEST_DB_ADOPTION', previous.allow], ['CONFIRM_DATABASE_ADOPTION', previous.confirm]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('staging factor history requires reviewed bytes and cannot satisfy a current migration',async()=>{
 const files=await readMigrationSet(), entry=stagingLegacy.studentAuthenticator;
 const rows=files.filter(f=>f.name<'129_').map(f=>({migration_name:f.name,checksum:f.hash}));
 const factor={migration_name:entry.name,checksum:entry.checksum};
 const strict={strictLedger:true,staging:true};
 const applied=validateHistory(files,[...rows,factor],strict);
 assert.ok(!applied.has(entry.revalidatedBy));
 assert.ok(!applied.has('129_resource_usage.sql'));
 assert.throws(()=>validateHistory(files,[...rows,factor],{...strict,staging:false}),/Unverified student/);
 assert.throws(()=>validateHistory(files,[...rows,{...factor,checksum:'0'.repeat(64)}],strict),/Unverified student/);
 assert.throws(()=>validateHistory(files,[...rows.filter(r=>r.migration_name!==entry.prerequisite),factor],strict),/requires recorded/);
});
