'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const REQUIRED_MIGRATIONS = [
  '001_core_multischool.sql',
  '002_authentication_foundation.sql',
  '003_teacher_management_and_devices.sql',
  '004_parent_management.sql',
  '005_roles_and_class_advisers.sql',
  '006_sf2_submission_workflow.sql',
  '007_student_portal_accounts.sql',
  '008_teacher_gate_attendance.sql',
  '009_integrity_and_delivery_recovery.sql',
  '010_school_calendar.sql'
];
// One session owns this lock from history inspection through the final commit.
// Startup, command-line migration and legacy adoption use the same lock.
const MIGRATION_LOCK = [1096041806, 1145653071];

function checksum(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function stripTransactionWrappers(sql) {
  return sql
    .replace(/^\s*BEGIN\s*;\s*$/im, '')
    .replace(/^\s*COMMIT\s*;\s*$/im, '')
    .trim();
}

async function readMigrationSet(directory = MIGRATIONS_DIR) {
  const files = (await fs.readdir(directory))
    .filter(name => /^\d{3}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();

  const missing = REQUIRED_MIGRATIONS.filter(name => !files.includes(name));
  if (missing.length) {
    throw new Error(`Migration set is incomplete. Missing: ${missing.join(', ')}`);
  }
  const unexpectedOrder = REQUIRED_MIGRATIONS.filter((name, index) => files[index] !== name);
  if (unexpectedOrder.length || files.length !== REQUIRED_MIGRATIONS.length) {
    throw new Error(`Unexpected migration files/order. Expected: ${REQUIRED_MIGRATIONS.join(', ')}`);
  }

  return Promise.all(REQUIRED_MIGRATIONS.map(async name => {
    const raw = await fs.readFile(path.join(directory, name), 'utf8');
    return { name, raw, hash: checksum(raw) };
  }));
}

async function withMigrationLock(pool, callback) {
  const client = await pool.connect();
  let locked = false;
  let discard = false;
  try {
    await client.query("SET lock_timeout = '30s'");
    await client.query('SELECT pg_advisory_lock($1, $2)', MIGRATION_LOCK);
    locked = true;
    return await callback(client);
  } finally {
    // A failed unlock must not return a session with a live lock to the pool.
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1, $2)', MIGRATION_LOCK);
      await client.query('RESET lock_timeout');
    } catch {
      discard = true;
    }
    client.release(discard);
  }
}

async function runMigrations(pool, logger = console, { directory = MIGRATIONS_DIR } = {}) {
  // Check the complete on-disk set before creating or changing anything in the DB.
  const migrations = await readMigrationSet(directory);
  return withMigrationLock(pool, async client => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        migration_name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const history = await client.query('SELECT migration_name, checksum FROM schema_migrations ORDER BY migration_name');
    const byName = new Map(migrations.map(m => [m.name, m]));
    const existing = new Set();
    for (const row of history.rows) {
      const migration = byName.get(row.migration_name);
      if (!migration) throw new Error(`Database contains unknown migration ${row.migration_name}. Use the matching or a newer application release; downgrades are blocked.`);
      if (row.checksum !== migration.hash) {
        throw new Error(`Checksum mismatch for ${row.migration_name}. Do not edit an applied migration; create a new migration instead.`);
      }
      existing.add(row.migration_name);
    }
    // A normal history is a prefix. Gaps indicate interrupted manual adoption or
    // an incorrect ledger, and replaying earlier DDL could alter existing data.
    let gap = false;
    for (const migration of migrations) {
      if (!existing.has(migration.name)) gap = true;
      else if (gap) throw new Error('Migration history is not contiguous. Restore/reconcile the migration history before upgrading; no migration was applied.');
    }
    const applied = [];
    for (const { name, raw, hash } of migrations) {
      if (existing.has(name)) {
        logger.log?.(`Already applied: ${name}`);
        continue;
      }
      try {
        await client.query('BEGIN');
        await client.query(stripTransactionWrappers(raw));
        await client.query('INSERT INTO schema_migrations(migration_name, checksum) VALUES($1,$2)', [name, hash]);
        await client.query('COMMIT');
        applied.push(name);
        logger.log?.(`Applied: ${name}`);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        error.message = `Migration ${name} failed: ${error.message}`;
        throw error;
      }
    }
    return { applied, total: migrations.length };
  });
}

module.exports = { runMigrations, REQUIRED_MIGRATIONS, stripTransactionWrappers, readMigrationSet, withMigrationLock };
