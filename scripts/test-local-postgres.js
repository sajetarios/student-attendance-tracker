'use strict';

// Test-only launcher: creates an isolated cluster, never uses DATABASE_URL, and
// deletes only its own temporary directory after the child test command exits.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { Client, Pool } = require('pg');
const { runMigrations } = require('./migrate');

async function main() {
  const bin = process.env.ATTENDIGO_PG_BIN;
  if (!bin) throw new Error('Set ATTENDIGO_PG_BIN to the PostgreSQL bin directory containing initdb and postgres.');
  const command = process.argv.slice(2);
  if (!command.length) throw new Error('Usage: node scripts/test-local-postgres.js node --test tests/integration/*.test.js');
  const databaseName = process.env.ATTENDIGO_TEST_DATABASE_NAME || 'attendigo_test';
  if (!['attendigo_test', 'school_attendance_test'].includes(databaseName)) throw new Error('Unsupported isolated test database name.');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-test-'));
  await fs.chmod(directory, 0o700);
  let postgres;
  let log = '';
  try {
    execFileSync(path.join(bin, 'initdb'), ['-D', directory, '-U', 'attendigo_test', '--auth=trust', '--no-locale', '-E', 'UTF8', '--data-checksums'], { stdio: 'pipe' });
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { const selected = server.address().port; server.close(() => resolve(selected)); });
    });
    postgres = spawn(path.join(bin, 'postgres'), ['-D', directory, '-h', '127.0.0.1', '-p', String(port), '-c', 'unix_socket_directories='], { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [postgres.stdout, postgres.stderr]) stream.on('data', data => { log = (log + data).slice(-16000); });
    const adminUrl = `postgres://attendigo_test@127.0.0.1:${port}/postgres`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const client = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 200 });
      try { await client.connect(); await client.query(`CREATE DATABASE ${databaseName}`); ready = true; }
      catch { if (postgres.exitCode !== null) throw new Error(`Test PostgreSQL exited: ${log}`); }
      finally { await client.end().catch(() => {}); }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(`Test PostgreSQL did not become ready: ${log}`);
    const testUrl = `postgres://attendigo_test@127.0.0.1:${port}/${databaseName}`;
    const migrationPool = new Pool({ connectionString: testUrl });
    try {
      const result = await runMigrations(migrationPool, { log() {} });
      console.log(`Verified ${result.total} migration files in the isolated test cluster (${result.applied.length} applied).`);
    } finally { await migrationPool.end(); }
    console.log('Running against an isolated PostgreSQL test cluster.');
    const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: {
      ...process.env, TEST_DATABASE_URL: testUrl, DATABASE_URL: testUrl,
      STORAGE_DIR: path.join(directory, 'application-storage'), NODE_ENV: 'test',
      ATTENDIGO_PRIMARY_DATABASE: 'render', SUPABASE_DATABASE_URL: '',
      PGSSLMODE: 'disable', SEMAPHORE_API_KEY: '', ATTENDIGO_BACKUP_SIGNED_PUT_URL: '',
      ATTENDIGO_TEST_PGDATA: directory, ATTENDIGO_TEST_PGPORT: String(port)
    }});
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve(signal ? 1 : code)); });
    process.exitCode = code || 0;
  } finally {
    if (postgres && postgres.exitCode === null) {
      postgres.kill('SIGTERM');
      await new Promise(resolve => postgres.once('exit', resolve));
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
