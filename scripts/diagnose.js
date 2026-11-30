'use strict';
require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createPool } = require('../db');
const { readMigrationSet } = require('./migrate');
const { STORAGE_ROOT } = require('../storage-paths');

async function diagnose() {
  const report = { version: require('../package.json').version, node: process.version, platform: process.platform, checks: [] };
  const check = (name, ok, detail) => report.checks.push({ name, ok, detail });
  check('configuration', Boolean(process.env.DATABASE_URL), process.env.DATABASE_URL ? 'Database connection configured; credentials omitted.' : 'Set DATABASE_URL in the private .env file.');
  let pool;
  try {
    pool = createPool();
    await pool.query('SELECT 1');
    check('database', true, 'Connection successful.');
    const files = await readMigrationSet();
    const applied = await pool.query('SELECT migration_name,checksum FROM schema_migrations ORDER BY migration_name');
    const matching = applied.rowCount === files.length && files.every((file, i) => applied.rows[i]?.migration_name === file.name && applied.rows[i]?.checksum === file.hash);
    check('migrations', matching, matching ? `${files.length} migration checksums match.` : 'Migration files and database history differ. Use the matching release; do not edit checksums.');
    const queue = await pool.query("SELECT status,COUNT(*)::int AS count FROM sms_outbox GROUP BY status ORDER BY status");
    report.smsQueue = queue.rows;
  } catch (error) { check('database_or_migrations', false, `Check local PostgreSQL service and configuration. Error code: ${error.code || error.name}.`); }
  finally { await pool?.end(); }
  let probe;
  try {
    await fs.mkdir(STORAGE_ROOT, { recursive: true });
    probe = path.join(STORAGE_ROOT, `.diagnostic-${randomUUID()}`);
    await fs.writeFile(probe, 'storage-check', { flag: 'wx', mode: 0o600 });
    check('private_storage', (await fs.readFile(probe, 'utf8')) === 'storage-check', 'Storage is writable and readable.');
    const stats = await fs.statfs(STORAGE_ROOT);
    report.storageFreeBytes = stats.bavail * stats.bsize;
    check('free_space', report.storageFreeBytes >= 256 * 1024 * 1024, 'At least 256 MiB of free space is recommended before daily operation.');
  } catch (error) { check('private_storage', false, `Private storage is unavailable. Error code: ${error.code || error.name}.`); }
  finally { if (probe) await fs.unlink(probe).catch(() => {}); }
  check('official_report_template', await fs.access(path.join(__dirname, '..', 'templates', 'School Form 2 (SF2) Daily Attendance Report of Learners.xlsx')).then(() => true, () => false), 'Official report template must be present.');
  report.ok = report.checks.every(item => item.ok);
  return report;
}
if (require.main === module) diagnose().then(report => { console.log(JSON.stringify(report, null, 2)); process.exitCode = report.ok ? 0 : 1; }).catch(() => { console.error('Diagnostics could not complete.'); process.exitCode = 1; });
module.exports = { diagnose };
