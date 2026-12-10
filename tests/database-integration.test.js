'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { buildPoolOptions } = require('../db');
const { runMigrations, readMigrationSet, stripTransactionWrappers } = require('../scripts/migrate');
const { adoptExistingTestDatabase } = require('../scripts/adopt-existing-test-db');
const { createBackup, restoreBackup } = require('../scripts/backup-tools');
const { createAuthMiddleware } = require('../auth-middleware');
const { hashToken } = require('../auth-security');
const { trackPoolShutdown } = require('./helpers/database-pool');

const adminUrl = process.env.TEST_DATABASE_URL;
const integration = (name, fn) => test(name, { skip: !adminUrl && 'Set TEST_DATABASE_URL to a disposable PostgreSQL cluster to run database integration tests.' }, fn);
const quiet = { log() {} };

async function database(t, label) {
  const name = `attendigo_${label}_test_${crypto.randomBytes(5).toString('hex')}`;
  const url = new URL(adminUrl);
  const admin = new Pool(buildPoolOptions({ ...process.env, DATABASE_URL: adminUrl, PG_POOL_MAX: '1' }));
  const closeAdmin = trackPoolShutdown(admin);
  await admin.query(`CREATE DATABASE "${name}"`);
  url.pathname = '/' + name;
  const pool = new Pool(buildPoolOptions({ ...process.env, DATABASE_URL: url.toString(), PG_POOL_MAX: '4' }));
  const closePool = trackPoolShutdown(pool);
  t.after(async () => {
    try {
      await closePool();
      await admin.query(`DROP DATABASE "${name}"`);
    } finally { await closeAdmin(); }
  });
  return { name, url: url.toString(), pool };
}

async function legacySchema(pool, numbers, history = true) {
  const migrations = await readMigrationSet();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (history) await client.query('CREATE TABLE schema_migrations(migration_name TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    for (const migration of migrations.filter(m => numbers.includes(Number(m.name.slice(0, 3))))) {
      await client.query(stripTransactionWrappers(migration.raw));
      if (history) await client.query('INSERT INTO schema_migrations(migration_name,checksum) VALUES($1,$2)', [migration.name, migration.hash]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

async function schoolAndStudent(pool, suffix = '') {
  const schoolId = crypto.randomUUID();
  const studentId = `synthetic-learner-${suffix || crypto.randomUUID()}`;
  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)', [schoolId, `TEST-${schoolId}`, 'Synthetic test school']);
  await pool.query(`INSERT INTO students(school_id,student_id,full_name,section,parent_mobile) VALUES($1,$2,'Synthetic Test Learner','A','+639000000000')`, [schoolId, studentId]);
  return { schoolId, studentId };
}

integration('two concurrent startup migrations serialize, complete once, and remain idempotent', async t => {
  const { pool } = await database(t, 'concurrent');
  const results = await Promise.all([runMigrations(pool, quiet), runMigrations(pool, quiet)]);
  const total = (await readMigrationSet()).length;
  assert.equal(results[0].applied.length + results[1].applied.length, total);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM schema_migrations')).rows[0].n, total);
  assert.deepEqual((await runMigrations(pool, quiet)).applied, []);
  const table = await pool.query("SELECT to_regclass('teacher_gate_events') AS name");
  assert.equal(table.rows[0].name, 'teacher_gate_events');
});

integration('migration failure rolls back its DDL and ledger, then a clean retry preserves existing rows', async t => {
  const { pool } = await database(t, 'rollback');
  await legacySchema(pool, [1,2,3,4,5,6,7,8]);
  const sentinel = await schoolAndStudent(pool);
  await pool.query('UPDATE students SET qr_token=NULL WHERE student_id=$1', [sentinel.studentId]);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-migration-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const migrations = await readMigrationSet();
  for (const migration of migrations) await fs.writeFile(path.join(directory, migration.name), migration.raw);
  const last = migrations.find(m => m.name.startsWith('009')).name;
  await fs.appendFile(path.join(directory, last), '\nCREATE TABLE should_rollback(id integer); SELECT attendigo_missing_function();\n');
  await assert.rejects(runMigrations(pool, quiet, { directory }), /Migration 009.*failed/);
  assert.equal((await pool.query("SELECT to_regclass('should_rollback') AS name")).rows[0].name, null);
  assert.equal((await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='sms_outbox' AND column_name='lease_token'")).rowCount, 0);
  assert.equal((await pool.query('SELECT qr_token FROM students WHERE student_id=$1', [sentinel.studentId])).rows[0].qr_token, null);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM schema_migrations')).rows[0].n, 8);
  assert.deepEqual((await runMigrations(pool, quiet)).applied, migrations.slice(8).map(m => m.name));
  const student = (await pool.query('SELECT * FROM students WHERE student_id=$1', [sentinel.studentId])).rows[0];
  assert.equal(student.full_name, 'Synthetic Test Learner');
  assert.ok(student.qr_token);
});

integration('all history checks happen before pending migration changes and reject unknown versions and gaps', async t => {
  const { pool } = await database(t, 'history');
  await legacySchema(pool, [1,2,3,4,5,6,7,8]);
  await pool.query("UPDATE schema_migrations SET checksum='tampered' WHERE migration_name LIKE '008%'");
  await assert.rejects(runMigrations(pool, quiet), /Checksum mismatch/);
  assert.equal((await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='sms_outbox' AND column_name='lease_token'")).rowCount, 0);
  const eighth = (await readMigrationSet())[7];
  await pool.query('UPDATE schema_migrations SET checksum=$2 WHERE migration_name=$1', [eighth.name, eighth.hash]);
  await pool.query("INSERT INTO schema_migrations(migration_name,checksum) VALUES('999_future.sql','unknown')");
  await assert.rejects(runMigrations(pool, quiet), /unknown migration/);
  await pool.query("DELETE FROM schema_migrations WHERE migration_name='999_future.sql'");
  await pool.query("DELETE FROM schema_migrations WHERE migration_name LIKE '004%'");
  await assert.rejects(runMigrations(pool, quiet), /not contiguous/);
});

integration('legacy adoption applies later schema instead of falsely marking it already installed', async t => {
  const { pool, name } = await database(t, 'adoption');
  await legacySchema(pool, [1,2,3,4,6], false);
  const sentinel = await schoolAndStudent(pool);
  const saved = { allowed: process.env.ALLOW_TEST_DB_ADOPTION, name: process.env.CONFIRM_DATABASE_ADOPTION };
  process.env.ALLOW_TEST_DB_ADOPTION = 'YES';
  process.env.CONFIRM_DATABASE_ADOPTION = name;
  try {
    const result = await adoptExistingTestDatabase(pool, quiet);
    assert.equal(result.baselineAdopted, 5);
    assert.deepEqual(result.applied.map(f => f.slice(0,3)), ['005', ...(await readMigrationSet()).slice(6).map(m => m.name.slice(0,3))]);
    for (const table of ['student_accounts','student_sessions','teacher_gate_events','class_adviser_assignments']) {
      assert.equal((await pool.query('SELECT to_regclass($1) AS name', [table])).rows[0].name, table);
    }
    assert.equal((await pool.query('SELECT 1 FROM students WHERE student_id=$1', [sentinel.studentId])).rowCount, 1);
    assert.deepEqual((await runMigrations(pool, quiet)).applied, []);
  } finally {
    if (saved.allowed === undefined) delete process.env.ALLOW_TEST_DB_ADOPTION; else process.env.ALLOW_TEST_DB_ADOPTION = saved.allowed;
    if (saved.name === undefined) delete process.env.CONFIRM_DATABASE_ADOPTION; else process.env.CONFIRM_DATABASE_ADOPTION = saved.name;
  }
});

integration('integrity migration rejects cross-school duplicate history without rewriting records', async t => {
  const { pool } = await database(t, 'integrity');
  await legacySchema(pool, [1,2,3,4,5,6,7,8]);
  const first = await schoolAndStudent(pool, 'one');
  const second = await schoolAndStudent(pool, 'two');
  const originalId = crypto.randomUUID();
  const duplicateId = crypto.randomUUID();
  const insert = `INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date,sync_status,duplicate_of)
     VALUES($1,$2,'fixture-device',$3,'SCHOOL','TIME_IN','2026-11-30T00:00:00Z','2026-11-30',$4,$5)`;
  await pool.query(insert, [originalId, first.schoolId, first.studentId, 'ACCEPTED', null]);
  await pool.query(insert, [duplicateId, second.schoolId, second.studentId, 'DUPLICATE', originalId]);
  await assert.rejects(runMigrations(pool, quiet), /Attendance integrity check failed/);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events')).rows[0].n, 2);
  await pool.query('DELETE FROM attendance_events WHERE event_id=$1', [duplicateId]);
  await runMigrations(pool, quiet);
  await assert.rejects(pool.query(insert, [crypto.randomUUID(), second.schoolId, second.studentId, 'DUPLICATE', originalId]), error => error.code === '23503');
  await assert.rejects(pool.query('DELETE FROM students WHERE student_id=$1', [first.studentId]), error => error.code === '23503');
  await assert.rejects(pool.query('DELETE FROM schools WHERE school_id=$1', [first.schoolId]), error => error.code === '23503');
  assert.equal((await pool.query('SELECT 1 FROM attendance_events WHERE event_id=$1', [originalId])).rowCount, 1);
});

integration('encrypted whole-system backup restores rows, photos, report bytes and portable report paths', async t => {
  const source = await database(t, 'backup_source');
  const target = await database(t, 'backup_target');
  const wrongKeyTarget = await database(t, 'backup_wrong_key');
  const damagedTarget = await database(t, 'backup_damaged');
  await runMigrations(source.pool, quiet);
  const person = await schoolAndStudent(source.pool);
  const adminId = crypto.randomUUID();
  await source.pool.query(`INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role) VALUES($1,$2,'fixture-admin','Synthetic Admin','fixture-only-hash','SCHOOL_ADMIN')`, [adminId, person.schoolId]);
  const sessionTokens = [crypto.randomBytes(32).toString('hex'),crypto.randomBytes(32).toString('hex'),crypto.randomBytes(32).toString('hex')];
  const accountId = crypto.randomUUID();
  const deviceId = `fixture-device-${crypto.randomUUID()}`;
  await source.pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
    VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 day')`, [hashToken(sessionTokens[0]), person.schoolId, adminId]);
  await source.pool.query(`INSERT INTO student_accounts(student_account_id,school_id,student_id,username,password_hash)
    VALUES($1,$2,$3,'fixture-student','fixture-only-hash')`, [accountId, person.schoolId, person.studentId]);
  await source.pool.query(`INSERT INTO student_sessions(token_hash,school_id,student_account_id,expires_at)
    VALUES($1,$2,$3,NOW()+INTERVAL '1 day')`, [hashToken(sessionTokens[1]), person.schoolId, accountId]);
  await source.pool.query(`INSERT INTO attendance_devices(device_id,school_id,device_name,entrance_name) VALUES($1,$2,'Fixture device','Fixture gate')`, [deviceId, person.schoolId]);
  await source.pool.query(`INSERT INTO device_api_credentials(school_id,device_id,device_name,token_hash) VALUES($1,$2,'Fixture device',$3)`, [person.schoolId, deviceId, hashToken(sessionTokens[2])]);
  async function authenticate(pool, token) {
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = { code: 200, status(code) { this.code=code; return this; }, json() { return this; } };
    let allowed = false;
    await createAuthMiddleware(pool).authenticateSchoolClient(req, res, () => { allowed=true; });
    return { allowed, code: res.code };
  }
  for (const token of sessionTokens) assert.equal((await authenticate(source.pool, token)).allowed, true);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-backup-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storageRoot = path.join(root, 'source-storage');
  const photoRelative = `${person.schoolId}/fixture.png`;
  const reportRelative = `${person.schoolId}/2026-11/fixture.xlsx`;
  const photoPath = path.join(storageRoot, 'student-photos', photoRelative);
  const reportPath = path.join(storageRoot, 'sf2', reportRelative);
  await fs.mkdir(path.dirname(photoPath), { recursive: true });
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  const photo = Buffer.from('synthetic photo byte fixture');
  const report = Buffer.from('synthetic archived SF2 byte fixture');
  await fs.writeFile(photoPath, photo);
  await fs.writeFile(reportPath, report);
  await source.pool.query('UPDATE students SET photo_path=$2 WHERE student_id=$1', [person.studentId, photoRelative]);
  const legacyPath = path.relative(path.join(__dirname, '..'), reportPath);
  await source.pool.query(`INSERT INTO sf2_submissions(school_id,reporting_month,grade_level,section,revision,file_name,file_path,submitted_by_user_id)
    VALUES($1,'2026-11-01','Grade 7','A',1,'fixture.xlsx',$2,$3)`, [person.schoolId, legacyPath, adminId]);
  const output = path.join(root, 'encrypted-backup');
  const passphrase = 'synthetic-test-passphrase-never-production';
  const saved = await createBackup({ databaseUrl: source.url, storageRoot, output, passphrase, maintenance: true });
  assert.equal(saved.files, 3);
  for (const file of await fs.readdir(output)) {
    const bytes = await fs.readFile(path.join(output, file));
    assert.equal(bytes.includes(Buffer.from('Synthetic Test Learner')), false);
    assert.equal(bytes.includes(photo), false);
  }
  const restoredStorage = path.join(root, 'restored-storage');
  const restored = await restoreBackup({ databaseUrl: target.url, storageRoot: restoredStorage, input: output, passphrase, confirmDatabase: target.name, maintenance: true });
  assert.deepEqual(restored.verifiedSnapshotRowCounts, saved.rowCounts);
  assert.deepEqual(restored.security, { revokedSessions: 1, revokedStudentSessions: 1, revokedDeviceCredentials: 1 });
  assert.equal(restored.rowCounts.user_sessions, saved.rowCounts.user_sessions);
  assert.equal(restored.rowCounts.student_sessions, saved.rowCounts.student_sessions);
  assert.equal(restored.rowCounts.device_api_credentials, saved.rowCounts.device_api_credentials);
  assert.equal(Number(restored.rowCounts.audit_logs), Number(saved.rowCounts.audit_logs) + 1);
  assert.equal((await target.pool.query("SELECT 1 FROM audit_logs WHERE action='SYSTEM_RESTORE_SESSIONS_REVOKED'")).rowCount, 1);
  for (const token of sessionTokens) assert.deepEqual(await authenticate(target.pool, token), { allowed: false, code: 401 });
  assert.deepEqual(await fs.readFile(path.join(restoredStorage, 'student-photos', photoRelative)), photo);
  assert.deepEqual(await fs.readFile(path.join(restoredStorage, 'sf2', reportRelative)), report);
  assert.equal((await target.pool.query('SELECT file_path FROM sf2_submissions')).rows[0].file_path, reportRelative);
  assert.deepEqual((await runMigrations(target.pool, quiet)).applied, []);
  await assert.rejects(restoreBackup({ databaseUrl: wrongKeyTarget.url, storageRoot: path.join(root,'wrong-key-storage'), input: output, passphrase: 'incorrect-passphrase-for-fixture', confirmDatabase: wrongKeyTarget.name, maintenance: true }), /authentication failed/);
  assert.equal((await wrongKeyTarget.pool.query("SELECT to_regclass('students') AS name")).rows[0].name, null);
  await assert.rejects(restoreBackup({ databaseUrl: source.url, storageRoot: path.join(root,'populated-storage'), input: output, passphrase, confirmDatabase: source.name, maintenance: true }), /not empty/);
  assert.equal((await source.pool.query('SELECT full_name FROM students')).rows[0].full_name, 'Synthetic Test Learner');
  const damaged = path.join(root, 'damaged-backup');
  await fs.cp(output, damaged, { recursive: true });
  const corrupted = await fs.readFile(path.join(damaged, '000000.enc'));
  corrupted[40] ^= 1;
  await fs.writeFile(path.join(damaged, '000000.enc'), corrupted);
  await assert.rejects(restoreBackup({ databaseUrl: damagedTarget.url, storageRoot: path.join(root,'damaged-storage'), input: damaged, passphrase, confirmDatabase: damagedTarget.name, maintenance: true }), /authentication failed/);
  assert.equal((await damagedTarget.pool.query("SELECT to_regclass('students') AS name")).rows[0].name, null);
});
