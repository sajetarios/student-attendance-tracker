'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { buildPoolOptions } = require('../db');
const { safeRelative, pgEnvironment, portableReportPath, encryptStream, decryptFile } = require('../scripts/backup-tools');
const { BASELINE_MIGRATIONS } = require('../scripts/adopt-existing-test-db');

test('database TLS verifies certificates unless no-verify is explicitly selected', () => {
  const base = { DATABASE_URL: 'postgres://test:secret@localhost/attendigo_test' };
  assert.deepEqual(buildPoolOptions({ ...base, PGSSLMODE: 'require' }).ssl, { rejectUnauthorized: true });
  assert.deepEqual(buildPoolOptions({ ...base, PGSSLMODE: 'verify-full' }).ssl, { rejectUnauthorized: true });
  assert.deepEqual(buildPoolOptions({ ...base, PGSSLMODE: 'no-verify' }).ssl, { rejectUnauthorized: false });
  const options = buildPoolOptions({ ...base, DATABASE_URL: `${base.DATABASE_URL}?sslmode=require` });
  assert.equal(new URL(options.connectionString).searchParams.get('sslmode'), 'verify-full');
  assert.equal(buildPoolOptions({ ...base, PGSSLMODE: 'disable' }).ssl, false);
  assert.throws(() => buildPoolOptions({ ...base, PGSSLMODE: 'typo' }), /Unsupported database TLS/);
});

test('database pool bounds fail explicitly before a connection is attempted', () => {
  for (const max of ['0', '-1', '1.5', 'abc', '101', 'Infinity']) {
    assert.throws(() => buildPoolOptions({ PG_POOL_MAX: max }), /PG_POOL_MAX/);
  }
  assert.equal(buildPoolOptions({ PG_POOL_MAX: '4' }).max, 4);
  assert.throws(() => buildPoolOptions({ DATABASE_URL: 'secret-invalid-url' }), error => !error.message.includes('secret-invalid-url'));
});

test('legacy baseline never adopts later student, gate, or recovery migrations', () => {
  assert.deepEqual(BASELINE_MIGRATIONS.map(name => name.slice(0, 3)), ['001','002','003','004','006']);
});

test('backup relative paths reject traversal and Windows path escapes', () => {
  for (const input of ['', '../secret', '/etc/passwd', 'a/../../b', 'a\\b', 'C:/x', 'a//b', 'a/./b', 'a\0b']) {
    assert.throws(() => safeRelative(input), /unsafe/);
  }
  assert.equal(safeRelative('student-photos/school/photo.png'), 'student-photos/school/photo.png');
});

test('PostgreSQL subprocess arguments keep credentials in environment and require an explicit database', () => {
  const env = pgEnvironment('postgresql://user:p%40ss@localhost:5433/attendigo_test?sslmode=require');
  assert.equal(env.PGPASSWORD, 'p@ss');
  assert.equal(env.PGPORT, '5433');
  assert.equal(env.PGDATABASE, 'attendigo_test');
  assert.equal(env.PGSSLMODE, 'verify-full');
  assert.equal(env.ATTENDIGO_BACKUP_PASSPHRASE, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.throws(() => pgEnvironment('postgres://user:secret@localhost/'), /explicit/);
  assert.throws(() => pgEnvironment('postgres://user:secret@localhost/test?service=production'), /does not support/);
});

test('legacy SF2 paths normalize only inside their recorded private storage root', () => {
  const manifest = { pathStyle: 'posix', applicationRoot: '/app', storageRoot: '/private/data' };
  assert.equal(portableReportPath('../private/data/sf2/school/report.xlsx', manifest), 'school/report.xlsx');
  assert.throws(() => portableReportPath('../etc/passwd', manifest), /unsafe/);
  const windows = { pathStyle: 'win32', applicationRoot: 'C:\\app', storageRoot: 'D:\\school-data' };
  assert.equal(portableReportPath('D:\\school-data\\sf2\\school\\report.xlsx', windows), 'school/report.xlsx');
  assert.throws(() => portableReportPath('C:\\private\\secret', windows), /unsafe/);
});

test('encrypted file roundtrip preserves bytes and detects wrong keys, truncation, and tampering', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-crypto-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const bytes = Buffer.from('Synthetic confidential attendance fixture\n'.repeat(1000));
  const encrypted = path.join(root, 'file.enc');
  const hash = await encryptStream(Readable.from([bytes]), encrypted, key);
  const raw = await fs.readFile(encrypted);
  assert.equal(raw.includes(Buffer.from('Synthetic confidential')), false);
  const restored = path.join(root, 'restored.bin');
  await decryptFile(encrypted, restored, key, hash);
  assert.deepEqual(await fs.readFile(restored), bytes);
  await assert.rejects(decryptFile(encrypted, path.join(root, 'wrong-key'), crypto.randomBytes(32), hash), /authentication failed/);
  await assert.rejects(fs.access(path.join(root, 'wrong-key')));
  raw[20] ^= 1;
  await fs.writeFile(encrypted, raw);
  await assert.rejects(decryptFile(encrypted, path.join(root, 'tampered'), key, hash), /authentication failed/);
  await fs.writeFile(path.join(root, 'truncated.enc'), Buffer.alloc(14));
  await assert.rejects(decryptFile(path.join(root, 'truncated.enc'), path.join(root, 'truncated'), key), /truncated/);
});

test('encrypted empty files also roundtrip without exposing data', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-empty-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const source = path.join(root, 'empty.enc');
  const hash = await encryptStream(Readable.from([]), source, key);
  const destination = path.join(root, 'empty');
  await decryptFile(source, destination, key, hash);
  assert.equal((await fs.stat(destination)).size, 0);
});
