'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const { buildPoolOptions } = require('../db');

const scrypt = promisify(crypto.scrypt);
const FORMAT = 'attendigo-encrypted-backup';
const VERSION = 1;

function requirePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 16) {
    throw new Error('Set ATTENDIGO_BACKUP_PASSPHRASE to a secret passphrase of at least 16 characters. Keep it separately from the backup.');
  }
}

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') ||
      path.posix.isAbsolute(value) || value.split('/').some(p => !p || p === '.' || p === '..' || p.includes(':'))) {
    throw new Error('Backup contains an unsafe relative file path.');
  }
  return value;
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function exists(file) {
  try { await fsp.lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function assertRegular(file) {
  const stat = await fsp.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Backup files must be regular files, never symbolic links.');
  return stat;
}

async function syncFile(file) {
  const handle = await fsp.open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function syncDirectory(directory) {
  // Windows does not support opening directories with fs.open. File flushes
  // still run there; POSIX also flushes the directory entries after publication.
  if (process.platform === 'win32') return;
  await syncFile(directory);
}

function digestStream() {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const stream = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); size += chunk.length; callback(null, chunk); } });
  return { stream, result: () => ({ sha256: hash.digest('hex'), bytes: size }) };
}

async function encryptStream(input, file, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const digest = digestStream();
  await fsp.writeFile(file, iv, { flag: 'wx', mode: 0o600 });
  try {
    await pipeline(input, digest.stream, cipher, fs.createWriteStream(file, { flags: 'r+', start: iv.length, mode: 0o600 }));
    await fsp.appendFile(file, cipher.getAuthTag());
    await syncFile(file);
    return digest.result();
  } catch (error) {
    await fsp.unlink(file).catch(() => {});
    throw error;
  }
}

async function decryptFile(source, destination, key, expected) {
  const stat = await assertRegular(source);
  if (stat.size < 28) throw new Error('Encrypted backup file is truncated.');
  const handle = await fsp.open(source, 'r');
  const iv = Buffer.alloc(12);
  const tag = Buffer.alloc(16);
  try {
    await handle.read(iv, 0, 12, 0);
    await handle.read(tag, 0, 16, stat.size - 16);
  } finally { await handle.close(); }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const digest = digestStream();
  const input = stat.size === 28 ? Readable.from([]) : fs.createReadStream(source, { start: 12, end: stat.size - 17 });
  try {
    await pipeline(input, decipher, digest.stream, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    const actual = digest.result();
    if (expected && (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes)) throw new Error('Backup file checksum or size does not match the authenticated manifest.');
    return actual;
  } catch (error) {
    await fsp.unlink(destination).catch(() => {});
    if (error.code === 'ERR_OSSL_BAD_DECRYPT' || /authenticate|authenticat|Unsupported state/i.test(error.message)) {
      throw new Error('Backup authentication failed: the passphrase is incorrect or the backup is damaged.');
    }
    throw error;
  }
}

function pgEnvironment(databaseUrl) {
  let parsed;
  try { parsed = new URL(databaseUrl); } catch { throw new Error('A valid PostgreSQL connection URL is required.'); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('A PostgreSQL connection URL is required.');
  const env = { ...process.env };
  delete env.ATTENDIGO_BACKUP_PASSPHRASE;
  delete env.DATABASE_URL;
  delete env.RESTORE_DATABASE_URL;
  for (const key of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSERVICE', 'PGSERVICEFILE']) delete env[key];
  env.PGHOST = decodeURIComponent(parsed.hostname.replace(/^\[|\]$/g, ''));
  env.PGPORT = parsed.port || '5432';
  env.PGDATABASE = decodeURIComponent(parsed.pathname.slice(1));
  env.PGUSER = decodeURIComponent(parsed.username);
  env.PGPASSWORD = decodeURIComponent(parsed.password);
  env.PGSSLMODE = env.PGSSLMODE || env.DATABASE_SSL || '';
  const parameterMap = { host: 'PGHOST', port: 'PGPORT', dbname: 'PGDATABASE', user: 'PGUSER', password: 'PGPASSWORD', sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', sslcert: 'PGSSLCERT', sslkey: 'PGSSLKEY', application_name: 'PGAPPNAME', connect_timeout: 'PGCONNECT_TIMEOUT' };
  for (const [name, value] of parsed.searchParams) {
    if (!(name in parameterMap)) throw new Error(`Backup does not support the database URL parameter ${name}. Use the documented standard PostgreSQL URL parameters.`);
    env[parameterMap[name]] = value;
  }
  // libpq's "require" does not verify identity, so align it with the application's
  // verified-TLS default. "no-verify" is the only explicitly weaker opt-in.
  if (['require', 'prefer', 'verify-ca', 'true', '1'].includes(env.PGSSLMODE)) env.PGSSLMODE = 'verify-full';
  if (env.PGSSLMODE === 'no-verify') env.PGSSLMODE = 'require';
  if (['false', '0'].includes(env.PGSSLMODE)) env.PGSSLMODE = 'disable';
  if (!env.PGSSLMODE) delete env.PGSSLMODE;
  env.PGCONNECT_TIMEOUT = env.PGCONNECT_TIMEOUT || '10';
  if (!env.PGDATABASE) throw new Error('The PostgreSQL database name must be explicit in the connection URL.');
  return env;
}

function pgProcess(binary, args, databaseUrl) {
  const env = pgEnvironment(databaseUrl);
  const child = spawn(binary, [...args, '--dbname', env.PGDATABASE], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.resume();
  const finished = new Promise((resolve, reject) => {
    child.once('error', error => reject(new Error(error.code === 'ENOENT' ? `${path.basename(binary)} is not installed. Install the PostgreSQL client tools or configure PG_DUMP_BIN/PG_RESTORE_BIN.` : 'Could not start the PostgreSQL backup utility.')));
    child.once('close', code => {
      if (code === 0) return resolve();
      // Never emit provider stderr; it can contain schema values, connection
      // details or secrets. Keep diagnosis local to the PostgreSQL service logs.
      reject(new Error(`${path.basename(binary)} failed (exit ${code ?? 'signal'}). Check PostgreSQL connectivity, available disk space, permissions, and client/server version compatibility.`));
    });
  });
  finished.catch(() => {});
  return { child, finished };
}

function poolFor(databaseUrl) {
  const pool = new Pool(buildPoolOptions({ ...process.env, DATABASE_URL: databaseUrl, PG_POOL_MAX: '1' }));
  pool.on('error', () => {});
  return pool;
}

async function rowCounts(pool) {
  const { rows } = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const counts = {};
  for (const { tablename } of rows) {
    const quoted = '"' + tablename.replaceAll('"', '""') + '"';
    counts[tablename] = (await pool.query(`SELECT COUNT(*)::text AS n FROM public.${quoted}`)).rows[0].n;
  }
  return counts;
}

async function storageFiles(root) {
  const files = [];
  async function visit(dir) {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Private storage contains a symbolic link. Backups require ordinary directories and files.');
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) files.push(full);
      else throw new Error('Private storage contains an unsupported special file.');
    }
  }
  if (await exists(root)) {
    const stat = await fsp.lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('STORAGE_DIR must be an ordinary directory.');
    await visit(root);
  }
  return files.sort();
}

function portableReportPath(stored, manifest) {
  const sourcePath = manifest.pathStyle === 'win32' ? path.win32 : path.posix;
  const normalized = String(stored).replaceAll('\\', '/');
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}\//i.test(normalized)) return safeRelative(normalized);
  const oldRoot = sourcePath.resolve(manifest.storageRoot, 'sf2');
  const oldFile = sourcePath.resolve(manifest.applicationRoot, stored);
  const relative = sourcePath.relative(oldRoot, oldFile).replaceAll('\\', '/');
  return safeRelative(relative);
}

async function validateReferencedFiles(pool, manifest) {
  const available = new Set(manifest.files.filter(f => f.kind === 'storage').map(f => f.path));
  const refs = [];
  if ('students' in manifest.rowCounts) {
    const { rows } = await pool.query('SELECT photo_path FROM students WHERE photo_path IS NOT NULL');
    refs.push(...rows.map(r => `student-photos/${safeRelative(r.photo_path.replaceAll('\\', '/'))}`));
  }
  if ('teacher_gate_events' in manifest.rowCounts) {
    const { rows } = await pool.query('SELECT teacher_photo_path FROM school_users WHERE teacher_photo_path IS NOT NULL');
    refs.push(...rows.map(r => `teacher-photos/${safeRelative(r.teacher_photo_path.replaceAll('\\', '/'))}`));
  }
  if ('sf2_submissions' in manifest.rowCounts) {
    const { rows } = await pool.query('SELECT file_path FROM sf2_submissions');
    refs.push(...rows.map(r => `sf2/${portableReportPath(r.file_path, manifest)}`));
  }
  if (refs.some(ref => !available.has(ref))) throw new Error('A database-referenced photo or SF2 report is missing from private storage. Repair the missing file before making a complete backup.');
}

async function createBackup({ databaseUrl, storageRoot, output, passphrase, maintenance, pgDump = process.env.PG_DUMP_BIN || 'pg_dump' }) {
  requirePassphrase(passphrase);
  if (maintenance !== true) throw new Error('Stop the application and SMS worker, then set ATTENDIGO_MAINTENANCE=YES before making a consistent database-and-files backup.');
  storageRoot = path.resolve(storageRoot);
  output = path.resolve(output);
  if (output === storageRoot || inside(storageRoot, output)) throw new Error('Write backups outside STORAGE_DIR.');
  if (await exists(output)) throw new Error('Backup output already exists. Choose a new backup directory.');
  await fsp.mkdir(path.dirname(output), { recursive: true });
  const staging = `${output}.partial-${crypto.randomUUID()}`;
  await fsp.mkdir(staging, { mode: 0o700 });
  const salt = crypto.randomBytes(32);
  let key;
  let pool;
  try {
    key = await scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    pool = poolFor(databaseUrl);
    const identity = (await pool.query('SELECT current_database() AS name, current_setting(\'server_version\') AS version')).rows[0];
    if (pgEnvironment(databaseUrl).PGDATABASE !== identity.name) throw new Error('PostgreSQL client and application connection settings resolve to different databases. Use an unambiguous DATABASE_URL.');
    const manifest = {
      format: FORMAT, version: VERSION, createdAt: new Date().toISOString(),
      databaseName: identity.name, postgresVersion: identity.version,
      applicationVersion: require('../package.json').version,
      applicationRoot: path.resolve(__dirname, '..'), storageRoot,
      pathStyle: process.platform === 'win32' ? 'win32' : 'posix',
      maintenanceConfirmed: true, rowCounts: await rowCounts(pool), files: []
    };
    if (!('schema_migrations' in manifest.rowCounts)) throw new Error('This database has no AttendiGo migration history. Confirm the correct source database.');
    manifest.migrations = (await pool.query('SELECT migration_name, checksum FROM schema_migrations ORDER BY migration_name')).rows;
    const processInfo = pgProcess(pgDump, ['--format=custom', '--no-owner', '--no-acl', '--lock-wait-timeout=30s'], databaseUrl);
    const dumpFile = '000000.enc';
    let dump;
    try {
      [dump] = await Promise.all([encryptStream(processInfo.child.stdout, path.join(staging, dumpFile), key), processInfo.finished]);
    } catch (error) { processInfo.child.kill(); throw error; }
    manifest.files.push({ kind: 'database', path: 'database.dump', encrypted: dumpFile, ...dump });
    const files = await storageFiles(storageRoot);
    if (files.length + 1 > 100000) throw new Error('This backup contains more than 100,000 files. Split or archive obsolete private assets before using this backup format.');
    for (const full of files) {
      const before = await assertRegular(full);
      const encrypted = `${String(manifest.files.length).padStart(6, '0')}.enc`;
      const digest = await encryptStream(fs.createReadStream(full), path.join(staging, encrypted), key);
      const after = await assertRegular(full);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw new Error('A storage file changed during backup. Stop all writers and retry.');
      manifest.files.push({ kind: 'storage', path: safeRelative(path.relative(storageRoot, full).split(path.sep).join('/')), encrypted, ...digest });
    }
    await validateReferencedFiles(pool, manifest);
    if (JSON.stringify(await rowCounts(pool)) !== JSON.stringify(manifest.rowCounts)) throw new Error('Database rows changed during backup. Stop all writers and retry.');
    const manifestText = JSON.stringify(manifest);
    if (Buffer.byteLength(manifestText) + 28 > 16 * 1024 * 1024) throw new Error('Backup manifest exceeds the supported 16 MiB size. No incomplete backup was published.');
    await encryptStream(Readable.from([manifestText]), path.join(staging, 'manifest.enc'), key);
    await fsp.writeFile(path.join(staging, 'backup.json'), JSON.stringify({ format: FORMAT, version: VERSION, salt: salt.toString('base64') }, null, 2), { mode: 0o600, flag: 'wx' });
    await syncFile(path.join(staging, 'backup.json'));
    await syncDirectory(staging);
    await fsp.rename(staging, output);
    await syncDirectory(path.dirname(output));
    return { output, files: manifest.files.length, createdAt: manifest.createdAt, rowCounts: manifest.rowCounts };
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true });
    throw error;
  } finally { key?.fill(0); if (pool) await pool.end(); }
}

async function restoreBackup({ databaseUrl, storageRoot, input, passphrase, confirmDatabase, maintenance, pgRestore = process.env.PG_RESTORE_BIN || 'pg_restore' }) {
  requirePassphrase(passphrase);
  if (maintenance !== true) throw new Error('Stop the application and SMS worker, then set ATTENDIGO_MAINTENANCE=YES before restoring.');
  input = path.resolve(input);
  storageRoot = path.resolve(storageRoot);
  if (await exists(storageRoot)) throw new Error('Restore requires a new STORAGE_DIR that does not exist. Existing files will not be overwritten.');
  const headerPath = path.join(input, 'backup.json');
  const headerStat = await assertRegular(headerPath);
  if (headerStat.size > 4096) throw new Error('Invalid backup header.');
  const header = JSON.parse(await fsp.readFile(headerPath, 'utf8'));
  const salt = Buffer.from(header.salt || '', 'base64');
  if (header.format !== FORMAT || header.version !== VERSION || salt.length !== 32) throw new Error('Unsupported or invalid backup format.');
  await fsp.mkdir(path.dirname(storageRoot), { recursive: true });
  const staging = await fsp.mkdtemp(path.join(path.dirname(storageRoot), '.attendigo-restore-'));
  await fsp.chmod(staging, 0o700);
  const stagedStorage = path.join(staging, 'storage');
  await fsp.mkdir(stagedStorage, { mode: 0o700 });
  let installedStorage = false;
  let databaseRestored = false;
  let key;
  let pool;
  try {
    key = await scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    pool = poolFor(databaseUrl);
    const manifestEncrypted = path.join(input, 'manifest.enc');
    if ((await assertRegular(manifestEncrypted)).size > 16 * 1024 * 1024) throw new Error('Backup manifest exceeds the supported size.');
    const manifestPath = path.join(staging, 'manifest.json');
    await decryptFile(manifestEncrypted, manifestPath, key);
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    if (manifest.format !== FORMAT || manifest.version !== VERSION || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 100000 || !manifest.rowCounts || !Array.isArray(manifest.migrations)) throw new Error('Invalid authenticated backup manifest.');
    const paths = new Set();
    let databaseCount = 0;
    for (const file of manifest.files) {
      safeRelative(file.path);
      if (!/^\d{6}\.enc$/.test(file.encrypted) || !['database', 'storage'].includes(file.kind) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Invalid backup file entry.');
      const unique = `${file.kind}/${file.path}`;
      if (paths.has(unique)) throw new Error('Backup has duplicate file paths.');
      paths.add(unique);
      if (file.kind === 'database' && (file.path !== 'database.dump' || ++databaseCount > 1)) throw new Error('Backup must contain exactly one database archive.');
      const destination = file.kind === 'database' ? path.join(staging, 'database.dump') : path.join(stagedStorage, file.path);
      await fsp.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await decryptFile(path.join(input, file.encrypted), destination, key, file);
    }
    if (databaseCount !== 1) throw new Error('Backup does not contain a database archive.');
    const actualDatabase = (await pool.query('SELECT current_database() AS name')).rows[0].name;
    if (confirmDatabase !== actualDatabase) throw new Error('CONFIRM_RESTORE_DATABASE must exactly match the connected destination database name.');
    if (pgEnvironment(databaseUrl).PGDATABASE !== actualDatabase) throw new Error('PostgreSQL client and application connection settings resolve to different restore databases.');
    const existing = await pool.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
        AND c.relkind IN ('r','p','v','m','S','f') LIMIT 1`);
    if (existing.rowCount) throw new Error('Destination database is not empty. Restore into a newly created database; existing data will not be overwritten.');
    await fsp.rename(stagedStorage, storageRoot);
    installedStorage = true;
    const restore = pgProcess(pgRestore, ['--single-transaction', '--exit-on-error', '--no-owner', '--no-acl', path.join(staging, 'database.dump')], databaseUrl);
    restore.child.stdout.resume();
    await restore.finished;
    databaseRestored = true;
    const restoredCounts = await rowCounts(pool);
    if (JSON.stringify(restoredCounts) !== JSON.stringify(manifest.rowCounts)) throw new Error('Restored row counts differ from the backup manifest. Keep the application stopped and investigate the new restore destination.');
    const history = (await pool.query('SELECT migration_name, checksum FROM schema_migrations ORDER BY migration_name')).rows;
    if (JSON.stringify(history) !== JSON.stringify(manifest.migrations)) throw new Error('Restored migration history differs from the backup manifest.');
    await validateReferencedFiles(pool, manifest);
    const security = { revokedSessions: 0, revokedStudentSessions: 0, revokedDeviceCredentials: 0 };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if ('user_sessions' in manifest.rowCounts) {
        security.revokedSessions = (await client.query('UPDATE user_sessions SET revoked_at=NOW() WHERE revoked_at IS NULL')).rowCount;
      }
      if ('student_sessions' in manifest.rowCounts) {
        security.revokedStudentSessions = (await client.query('UPDATE student_sessions SET revoked_at=NOW() WHERE revoked_at IS NULL')).rowCount;
      }
      if ('device_api_credentials' in manifest.rowCounts) {
        security.revokedDeviceCredentials = (await client.query('UPDATE device_api_credentials SET active=FALSE,revoked_at=COALESCE(revoked_at,NOW()) WHERE active=TRUE OR revoked_at IS NULL')).rowCount;
      }
      if ('sf2_submissions' in manifest.rowCounts) {
        const reports = await client.query('SELECT submission_id,file_path FROM sf2_submissions');
        for (const report of reports.rows) {
          const relative = portableReportPath(report.file_path, manifest);
          if (report.file_path !== relative) await client.query('UPDATE sf2_submissions SET file_path=$2 WHERE submission_id=$1', [report.submission_id, relative]);
        }
      }
      if ('audit_logs' in manifest.rowCounts) {
        await client.query(`INSERT INTO audit_logs(actor_type,action,entity_type,entity_id,details)
          VALUES('SYSTEM','SYSTEM_RESTORE_SESSIONS_REVOKED','backup',$1,$2::jsonb)`, [manifest.createdAt, JSON.stringify(security)]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    return { storageRoot, databaseName: actualDatabase, restoredFiles: manifest.files.length,
      verifiedSnapshotRowCounts: restoredCounts, rowCounts: await rowCounts(pool), security, sourceCreatedAt: manifest.createdAt };
  } catch (error) {
    // Before a successful transactional restore, both destinations are still
    // disposable. Once committed, preserve them for diagnosis rather than erase.
    if (installedStorage && !databaseRestored) await fsp.rm(storageRoot, { recursive: true, force: true });
    throw error;
  } finally {
    key?.fill(0);
    if (pool) await pool.end();
    await fsp.rm(staging, { recursive: true, force: true });
  }
}

module.exports = { createBackup, restoreBackup, safeRelative, pgEnvironment, portableReportPath, encryptStream, decryptFile };
