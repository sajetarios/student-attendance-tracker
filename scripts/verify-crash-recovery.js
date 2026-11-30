'use strict';

// Deliberately disruptive, opt-in verification. This script must be the sole
// command inside test-local-postgres.js; it will refuse other PostgreSQL targets.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { Client, Pool } = require('pg');
const { runMigrations } = require('./migrate');

const OUTPUT = path.resolve(__dirname, '..', 'docs', 'evidence', 'crash-recovery.json');
const APP_NAME = 'attendigo-isolated-crash-verification';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const report = {
    generatedAt: new Date().toISOString(), status: 'running',
    scope: 'PostgreSQL immediate-shutdown and WAL-recovery simulation in a wrapper-created disposable local cluster.',
    limitations: ['This does not simulate physical power loss, disk corruption, controller caches, filesystem damage, or Windows service behavior.', 'No external or production database is used.'],
    safetyChecks: {}, checks: {}, cleanup: {}, environment: { node: process.version, platform: process.platform, architecture: process.arch }
  };
  let pool;
  let uncommitted;
  let replacementPostgres;
  let restartLog = '';
  let schoolId;
  try {
    if (process.platform !== 'linux' || process.env.NODE_ENV !== 'test') throw new Error('Crash verification requires the Linux isolated test wrapper under NODE_ENV=test.');
    if (!process.env.TEST_DATABASE_URL || !process.env.ATTENDIGO_TEST_PGDATA || !process.env.ATTENDIGO_PG_BIN || !process.env.ATTENDIGO_TEST_PGPORT) throw new Error('Required isolated test-wrapper settings are missing.');
    const url = new URL(process.env.TEST_DATABASE_URL);
    if (url.hostname !== '127.0.0.1' || decodeURIComponent(url.username) !== 'attendigo_test' || decodeURIComponent(url.pathname.slice(1)) !== 'attendigo_test' || url.port !== process.env.ATTENDIGO_TEST_PGPORT) throw new Error('Refusing to stop anything except the isolated attendigo_test cluster on its wrapper-selected loopback port.');
    report.safetyChecks.loopbackTestIdentityAndPort = true;
    const data = await fs.realpath(process.env.ATTENDIGO_TEST_PGDATA);
    const temporaryRoot = await fs.realpath(os.tmpdir());
    if (path.dirname(data) !== temporaryRoot || !/^attendigo-test-[a-z0-9]{6}$/i.test(path.basename(data))) throw new Error('PGDATA is not a wrapper-created attendigo-test temporary directory.');
    const stat = await fs.lstat(data);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('The test PostgreSQL directory is not owned by this process user.');
    report.safetyChecks.wrapperDirectoryAndOwnership = true;
    const parentArgs = (await fs.readFile(`/proc/${process.ppid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
    const expectedWrapper = path.resolve(__dirname, 'test-local-postgres.js');
    if (!parentArgs.some(arg => path.resolve(arg) === expectedWrapper)) throw new Error('Crash verification must be a direct child of scripts/test-local-postgres.js.');
    report.safetyChecks.directChildOfIsolatedWrapper = true;
    const bin = await fs.realpath(process.env.ATTENDIGO_PG_BIN);
    await fs.access(path.join(bin, 'pg_ctl'));
    await fs.access(path.join(bin, 'postgres'));
    const pidLines = (await fs.readFile(path.join(data, 'postmaster.pid'), 'utf8')).split('\n');
    if (await fs.realpath(pidLines[1]) !== data || pidLines[3] !== url.port || !/^\d+$/.test(pidLines[0])) throw new Error('The postmaster identity does not match the isolated test directory and port.');
    report.safetyChecks.postmasterIdentityMatches = true;
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 3, application_name: APP_NAME, connectionTimeoutMillis: 2000 });
    pool.on('error', () => {});
    const live = (await pool.query(`SELECT current_database() AS database,current_user AS role,current_setting('data_directory') AS data_directory,
      current_setting('port') AS port,current_setting('fsync') AS fsync,current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('full_page_writes') AS full_page_writes,current_setting('data_checksums') AS data_checksums,version() AS version`)).rows[0];
    if (live.database !== 'attendigo_test' || live.role !== 'attendigo_test' || await fs.realpath(live.data_directory) !== data || live.port !== url.port) throw new Error('Live database settings do not match the disposable cluster.');
    if (live.fsync !== 'on' || live.synchronous_commit !== 'on' || live.full_page_writes !== 'on') throw new Error('Durability settings are disabled; refusing an invalid crash-recovery experiment.');
    report.safetyChecks.liveDatabaseAndDataDirectoryMatch = true;
    report.safetyChecks.durabilitySettingsEnabled = true;
    report.environment.postgresql = { version: live.version, fsync: live.fsync, synchronous_commit: live.synchronous_commit, full_page_writes: live.full_page_writes, data_checksums: live.data_checksums };
    const ledgerBefore = (await pool.query('SELECT migration_name,checksum FROM schema_migrations ORDER BY migration_name')).rows;
    const marker = crypto.randomUUID().replaceAll('-', '');
    schoolId = crypto.randomUUID();
    const committedStudent = `CRASH-${marker}-committed`;
    const pendingStudent = `CRASH-${marker}-pending`;
    const committedEvent = crypto.randomUUID();
    const pendingEvent = crypto.randomUUID();
    const schoolDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    const occurredAt = new Date().toISOString();
    const committed = await pool.connect();
    try {
      await committed.query('BEGIN');
      await committed.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)', [schoolId, `CRASH-${marker}`, 'Synthetic crash recovery school']);
      await committed.query("INSERT INTO students(school_id,student_id,full_name,section,parent_mobile) VALUES($1,$2,'Committed synthetic learner','A','09000000000')", [schoolId, committedStudent]);
      await committed.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date)
        VALUES($1,$2,'synthetic-crash-device',$3,'SCHOOL','TIME_IN',$4,$5)`, [committedEvent, schoolId, committedStudent, occurredAt, schoolDate]);
      await committed.query('COMMIT');
    } catch (error) { await committed.query('ROLLBACK').catch(() => {}); throw error; } finally { committed.release(); }
    report.checks.committedSentinelBeforeShutdown = (await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE event_id=$1', [committedEvent])).rows[0].n === 1;
    assert.equal(report.checks.committedSentinelBeforeShutdown, true);
    report.committedWalLsn = (await pool.query('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0].lsn;
    uncommitted = await pool.connect();
    uncommitted.on('error', () => {});
    await uncommitted.query('BEGIN');
    await uncommitted.query("UPDATE students SET full_name='Uncommitted change must disappear' WHERE school_id=$1 AND student_id=$2", [schoolId, committedStudent]);
    await uncommitted.query("INSERT INTO students(school_id,student_id,full_name,section,parent_mobile) VALUES($1,$2,'Uncommitted synthetic learner','A','09000000000')", [schoolId, pendingStudent]);
    await uncommitted.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date)
      VALUES($1,$2,'synthetic-crash-device',$3,'SCHOOL','TIME_IN',$4,$5)`, [pendingEvent, schoolId, pendingStudent, occurredAt, schoolDate]);
    assert.equal((await uncommitted.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE event_id=$1', [pendingEvent])).rows[0].n, 1);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE event_id=$1', [pendingEvent])).rows[0].n, 0);
    report.checks.uncommittedTransactionOpenAndIsolated = true;
    const unrelated = await pool.query("SELECT 1 FROM pg_stat_activity WHERE backend_type='client backend' AND application_name<>$1", [APP_NAME]);
    if (unrelated.rowCount) throw new Error('Other clients are connected to this cluster; crash verification must run alone.');
    report.safetyChecks.noUnrelatedClientConnections = true;

    const stopStart = performance.now();
    execFileSync(path.join(bin, 'pg_ctl'), ['-D', data, 'stop', '-m', 'immediate', '-w', '-t', '15'], { stdio: 'pipe' });
    report.immediateShutdownMs = Math.round((performance.now() - stopStart) * 1000) / 1000;
    uncommitted.release(true);
    uncommitted = null;
    await pool.end();
    pool = null;
    const restartStart = performance.now();
    replacementPostgres = spawn(path.join(bin, 'postgres'), ['-D', data, '-h', '127.0.0.1', '-p', url.port, '-c', 'unix_socket_directories='], { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [replacementPostgres.stdout, replacementPostgres.stderr]) stream.on('data', chunk => { restartLog = (restartLog + chunk.toString()).slice(-32000); });
    let ready = false;
    for (let attempt=0; attempt<100; attempt++) {
      const client = new Client({ connectionString: process.env.TEST_DATABASE_URL, application_name: APP_NAME, connectionTimeoutMillis: 200 });
      try { await client.connect(); await client.query('SELECT 1'); ready=true; }
      catch { if (replacementPostgres.exitCode !== null) throw new Error('Disposable PostgreSQL exited during restart.'); }
      finally { await client.end().catch(() => {}); }
      if (ready) break;
      await wait(100);
    }
    if (!ready) throw new Error('Disposable PostgreSQL did not become ready after immediate shutdown.');
    report.restartToReadyMs = Math.round((performance.now() - restartStart) * 1000) / 1000;
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2, application_name: APP_NAME, connectionTimeoutMillis: 2000 });
    pool.on('error', () => {});
    const persisted = await pool.query('SELECT full_name FROM students WHERE school_id=$1 AND student_id=$2', [schoolId, committedStudent]);
    assert.equal(persisted.rows[0]?.full_name, 'Committed synthetic learner');
    report.checks.committedLearnerAndOriginalValuesPreserved = true;
    const persistedEvent = await pool.query('SELECT student_id,sync_status,school_date::text FROM attendance_events WHERE event_id=$1 AND school_id=$2', [committedEvent, schoolId]);
    assert.deepEqual(persistedEvent.rows, [{ student_id: committedStudent, sync_status: 'ACCEPTED', school_date: schoolDate }]);
    report.checks.committedAttendanceEventPreserved = true;
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM students WHERE school_id=$1 AND student_id=$2', [schoolId, pendingStudent])).rows[0].n, 0);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE event_id=$1', [pendingEvent])).rows[0].n, 0);
    report.checks.uncommittedLearnerAndAttendanceRolledBack = true;
    const ledgerAfter = (await pool.query('SELECT migration_name,checksum FROM schema_migrations ORDER BY migration_name')).rows;
    assert.deepEqual(ledgerAfter, ledgerBefore);
    assert.deepEqual((await runMigrations(pool, { log() {} })).applied, []);
    report.checks.migrationHistoryIntactAndStartupIdempotent = true;
    report.migrationsVerified = ledgerAfter.map(row => row.migration_name);
    report.migrationLedgerSha256 = crypto.createHash('sha256').update(JSON.stringify(ledgerAfter)).digest('hex');
    report.recoveryLogEvidence = restartLog.split('\n').filter(line => /database system was interrupted|automatic recovery|redo starts|redo done|database system is ready/.test(line));
    assert.ok(report.recoveryLogEvidence.some(line => /automatic recovery|redo starts/.test(line)), 'PostgreSQL must report automatic WAL recovery after immediate shutdown.');
    report.checks.automaticWalRecoveryObserved = true;
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
  } finally {
    if (uncommitted) { uncommitted.release(true); uncommitted=null; }
    if (pool) {
      try {
        if (schoolId) {
          await pool.query('DELETE FROM attendance_events WHERE school_id=$1', [schoolId]);
          await pool.query('DELETE FROM schools WHERE school_id=$1', [schoolId]);
          report.cleanup.syntheticRows = 'Removed only the randomly identified crash-test school and its dependent rows.';
        }
      } catch (error) { report.cleanup.syntheticRows = 'Could not remove fixture rows; wrapper will dispose only its own temporary cluster.'; }
      await pool.end().catch(() => {});
    }
    if (replacementPostgres && replacementPostgres.exitCode === null) {
      const exited = new Promise(resolve => replacementPostgres.once('exit', resolve));
      replacementPostgres.kill('SIGTERM');
      let timer;
      await Promise.race([exited, new Promise(resolve => { timer=setTimeout(resolve,10000); })]);
      clearTimeout(timer);
      if (replacementPostgres.exitCode === null) { replacementPostgres.kill('SIGKILL'); await exited; }
      report.cleanup.restartedPostgres = 'Stopped only the replacement PostgreSQL process spawned by this script.';
    }
    report.cleanup.clusterDirectory = 'The test-local-postgres wrapper owns and removes its temporary cluster after this command exits.';
    await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
    await fs.writeFile(OUTPUT, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({ status: report.status, output: OUTPUT, checks: report.checks, shutdownMs: report.immediateShutdownMs, restartToReadyMs: report.restartToReadyMs, error: report.error }, null, 2));
  if (report.status !== 'passed') process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode=1; });
