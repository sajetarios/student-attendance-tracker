'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const ExcelJS = require('exceljs');
const { database } = require('./helpers/database-safety-fixture');
const { runMigrations } = require('../scripts/migrate');
const { reconcileRestoredRecords } = require('../scripts/verified-database-backup');
const execute = promisify(execFile);
const script = path.resolve(__dirname, '../scripts/verified-database-backup.js');
const integration = (name, fn) => test(name, { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL and native PostgreSQL clients are required' }, fn);

integration('native encrypted backup restores database-backed photos, SF2 and ledger; unsafe targets remain unchanged', async t => {
  const source = await database(t, 'backup');
  const target = await database(t, 'restore', { restore: true });
  const portableTarget = await database(t, 'portable', { restore: true });
  await runMigrations(source.pool, { log() {} });
  await source.pool.query('CREATE SCHEMA provider_fixture; CREATE TABLE provider_fixture.managed_setting(id int PRIMARY KEY)');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-backup-drill-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const archive = path.join(directory, 'synthetic.attbk');
  const reconciliationFile = path.join(directory, 'source-counts.json');
  const key = crypto.randomBytes(32).toString('base64');
  const env = { ...process.env, DATABASE_URL: source.url, ATTENDIGO_PRIMARY_DATABASE: 'render', ATTENDIGO_BACKUP_SIGNED_PUT_URL: '', ATTENDIGO_BACKUP_KEY_BASE64: key, ATTENDIGO_RESTORE_TEST_DATABASE_URL: target.url, ATTENDIGO_BACKUP_RECONCILIATION_FILE: reconciliationFile };
  const schoolId = crypto.randomUUID(), userId = crypto.randomUUID();
  await source.pool.query("INSERT INTO schools(school_id,school_code,school_name) VALUES($1,'BACKUP-SYNTHETIC','Synthetic backup school')", [schoolId]);
  const department = (await source.pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'BACKUP','Synthetic department') RETURNING department_id", [schoolId])).rows[0].department_id;
  await source.pool.query("INSERT INTO school_users(user_id,school_id,department_id,username,display_name,password_hash,role) VALUES($1,$2,$3,'backup-synthetic','Synthetic admin','fixture-no-login','SCHOOL_ADMIN')", [userId, schoolId, department]);
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=', 'base64');
  await source.pool.query("INSERT INTO official_profile_photos(school_id,subject_kind,subject_id,original_data,image_data,thumb_data,original_mime,image_mime) VALUES($1,'STAFF',$2,$3,$3,$3,'image/png','image/png')", [schoolId, userId, photo]);
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Synthetic SF2').getCell('A1').value = 'Synthetic recovery workbook';
  const workbook = Buffer.from(await book.xlsx.writeBuffer());
  const sha = crypto.createHash('sha256').update(workbook).digest('hex');
  await source.pool.query(`INSERT INTO sf2_submissions(school_id,reporting_month,grade_level,section,revision,file_name,file_path,submitted_by_user_id,file_bytes,file_sha256,file_size)
    VALUES($1,'2026-11-01','Grade 7','Synthetic',1,'synthetic.xlsx','db:sf2',$2,$3,$4,$5)`, [schoolId, userId, workbook, sha, workbook.length]);
  const ledger = (await source.pool.query('SELECT * FROM schema_migrations ORDER BY migration_name')).rows;
  await assert.rejects(execute(process.execPath, [script, 'backup'], { env }), error => /explicit local backup destination/.test(error.stderr));
  const backedUp = await execute(process.execPath, [script, 'backup', archive], { env });
  assert.match(backedUp.stdout, /LOCAL_ENCRYPTED_TEST_ONLY/);
  assert.ok((await fs.stat(archive)).size > 0);
  await assert.rejects(execute(process.execPath, [script, 'restore-test', archive], { env: { ...env, ATTENDIGO_BACKUP_KEY_BASE64: crypto.randomBytes(32).toString('base64') } }));
  assert.equal((await target.pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public'")).rowCount, 0);

  const failingRestore = path.join(directory, 'failing-pg-restore');
  const syntheticCopyValue = 'synthetic-sensitive-value-from-copy-error';
  await fs.writeFile(failingRestore, `#!/bin/sh\necho '${syntheticCopyValue}' >&2\nexit 1\n`, { mode: 0o700 });
  await assert.rejects(execute(process.execPath, [script, 'restore-test', archive], {
    env: { ...env, CI: 'true', PG_RESTORE_BIN: failingRestore }
  }), error => {
    assert.match(error.stderr, /failed with exit code 1/);
    assert.doesNotMatch(error.stderr, new RegExp(syntheticCopyValue));
    return true;
  });

  const restored = await execute(process.execPath, [script, 'restore-test', archive], { env });
  assert.match(restored.stdout, /RESTORE_TEST_PASSED/);
  assert.deepEqual((await target.pool.query('SELECT * FROM schema_migrations ORDER BY migration_name')).rows, ledger);
  const manifest = JSON.parse(await fs.readFile(reconciliationFile, 'utf8'));
  const reconciliation = await reconcileRestoredRecords(target.pool, manifest);
  assert.equal(reconciliation.status, 'SOURCE_SNAPSHOT_RECONCILED');
  assert.equal(manifest.tables.schools, '1');
  const file = (await target.pool.query('SELECT file_bytes,file_sha256,file_size FROM sf2_submissions WHERE school_id=$1', [schoolId])).rows[0];
  assert.deepEqual(file.file_bytes, workbook);
  assert.equal(file.file_sha256, sha);
  assert.equal(file.file_size, workbook.length);
  assert.deepEqual((await target.pool.query('SELECT image_data FROM official_profile_photos WHERE school_id=$1', [schoolId])).rows[0].image_data, photo);
  assert.deepEqual((await runMigrations(target.pool, { log() {} })).applied, []);
  await assert.rejects(execute(process.execPath, [script, 'restore-test', archive], { env }), error => /not empty/.test(error.stderr));
  assert.deepEqual((await target.pool.query('SELECT file_bytes FROM sf2_submissions WHERE school_id=$1', [schoolId])).rows[0].file_bytes, workbook);
  assert.equal((await target.pool.query("SELECT to_regclass('provider_fixture.managed_setting') IS NOT NULL AS restored")).rows[0].restored, true);

  const portable = await execute(process.execPath, [script, 'restore-test', archive, '--public-schema'], {
    env: { ...env, ATTENDIGO_RESTORE_TEST_DATABASE_URL: portableTarget.url }
  });
  assert.equal(JSON.parse(portable.stdout).restoredSchema, 'public');
  assert.deepEqual((await portableTarget.pool.query('SELECT * FROM schema_migrations ORDER BY migration_name')).rows, ledger);
  assert.deepEqual((await portableTarget.pool.query('SELECT file_bytes FROM sf2_submissions WHERE school_id=$1', [schoolId])).rows[0].file_bytes, workbook);
  assert.equal((await portableTarget.pool.query("SELECT to_regnamespace('provider_fixture') IS NULL AS excluded")).rows[0].excluded, true);
  assert.equal((await reconcileRestoredRecords(portableTarget.pool, manifest)).status, 'SOURCE_SNAPSHOT_RECONCILED');
  await portableTarget.pool.query('CREATE TABLE unexpected_recovery_record(id int)');
  await assert.rejects(reconcileRestoredRecords(portableTarget.pool, manifest), /differ from the source snapshot/);
});
