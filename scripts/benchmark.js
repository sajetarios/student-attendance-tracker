'use strict';

// Synthetic, opt-in benchmark. Run inside test-local-postgres.js; never uses
// DATABASE_URL and removes only its own randomly identified school data.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const { execFileSync, fork } = require('node:child_process');
const { Pool } = require('pg');
const { hashToken } = require('../auth-security');

const OUTPUT = path.resolve(__dirname, '..', 'docs', 'evidence', 'performance.json');
const LEARNERS = 10000;
const HISTORY_DAYS = 10;
const BATCH = 500;
const WARM_SAMPLES = 10;
const round = number => Math.round(number * 1000) / 1000;
const elapsed = start => round(performance.now() - start);
const mib = bytes => round(bytes / (1024 * 1024));

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return { samples: values.length, minMs: round(sorted[0]), medianMs: round(percentile(0.5)), p95Ms: round(percentile(0.95)), maxMs: round(sorted.at(-1)), meanMs: round(values.reduce((a, b) => a + b, 0) / values.length) };
}

async function optionalText(file) {
  try { return (await fs.readFile(file, 'utf8')).trim(); } catch { return null; }
}

function assertIsolatedTarget() {
  if (!process.env.TEST_DATABASE_URL) throw new Error('Run this opt-in benchmark with the isolated test-local-postgres.js wrapper. TEST_DATABASE_URL is required.');
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || decodeURIComponent(url.pathname.slice(1)) !== 'attendigo_test' || process.env.NODE_ENV !== 'test') throw new Error('Benchmark is restricted to a loopback attendigo_test database under NODE_ENV=test.');
}

async function serveBenchmarkApplication() {
  assertIsolatedTarget();
  if (typeof process.send !== 'function') throw new Error('The benchmark server is an internal IPC child, not a standalone application entrypoint.');
  const { createApplication } = require('../server');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 12, connectionTimeoutMillis: 2000, statement_timeout: 60000 });
  pool.on('error', () => {});
  const baselineRss = process.memoryUsage().rss;
  let peakRss = baselineRss;
  const monitor = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 20);
  monitor.unref();
  const start = performance.now();
  const server = createApplication({ pool }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send({ type: 'ready', base: `http://127.0.0.1:${server.address().port}`, appListenMs: elapsed(start) });
  process.on('message', async message => {
    if (message?.type === 'memory') {
      peakRss = Math.max(peakRss, process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024);
      process.send({ type: 'memory', baselineApplicationRssMiB: mib(baselineRss), peakApplicationRssMiB: mib(peakRss), finalApplicationRssMiB: mib(process.memoryUsage().rss) });
    } else if (message?.type === 'stop') {
      clearInterval(monitor);
      await new Promise(resolve => { server.close(resolve); server.closeIdleConnections?.(); });
      await pool.end();
      process.disconnect();
    }
  });
}

function childMessage(child, type, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError); };
    const onMessage = message => { if (message?.type === type) { cleanup(); resolve(message); } else if (message?.type === 'error') { cleanup(); reject(new Error(message.error)); } };
    const onExit = () => { cleanup(); reject(new Error('Benchmark HTTP server exited unexpectedly.')); };
    const onError = error => { cleanup(); reject(error); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Benchmark server ${type} response timed out.`)); }, timeoutMs);
    child.on('message', onMessage); child.once('exit', onExit); child.once('error', onError);
  });
}

async function main() {
  assertIsolatedTarget();
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 12, connectionTimeoutMillis: 2000, statement_timeout: 60000 });
  pool.on('error', () => {});
  const schoolId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const marker = crypto.randomUUID().replaceAll('-', '');
  const studentPrefix = `BENCH-${marker}-`;
  const token = crypto.randomBytes(32).toString('hex');
  const report = {
    generatedAt: new Date().toISOString(), kind: 'synthetic API benchmark', status: 'running',
    applicationVersion: require('../package.json').version,
    dataset: { learners: LEARNERS, historicalSchoolTimeInEvents: LEARNERS * HISTORY_DAYS, historicalDays: HISTORY_DAYS, syncBatchEvents: BATCH, warmSamplesPerRead: WARM_SAMPLES, concurrentDuplicateRequests: 20 },
    methodology: {
      transport: 'Real HTTP requests over loopback to createApplication({pool}) in a separate Node server process, with real PostgreSQL and bearer authentication.',
      firstRequest: 'First request to that endpoint in a newly constructed app; database and OS disk caches are not cleared. This is not a physical cold-disk benchmark.',
      latencyIncludes: 'HTTP, authentication queries, application queries, response transfer, and JSON decoding; excludes fixture seeding.',
      scope: 'Single synthetic school, no browser rendering, no SMS provider calls, no internet round trips.',
      repeatability: 'Provisional thresholds are engineering regression targets for this measured environment, not performance promises for school hardware.'
    },
    provisionalTargets: { batch500Ms: 5000, firstRosterMs: 2000, warmRosterP95Ms: 1000, firstDashboardMs: 2000, warmDashboardP95Ms: 1000, replaySingleP95Ms: 250, concurrentDuplicateP95Ms: 1000, peakApplicationRssMiB: 256 },
    environment: { node: process.version, platform: process.platform, architecture: process.arch, kernel: os.release(), cpuModel: os.cpus()[0]?.model, logicalCpuCount: os.cpus().length, hostMemoryMiB: mib(os.totalmem()), cpuQuota: await optionalText('/sys/fs/cgroup/cpu.max'), memoryLimit: await optionalText('/sys/fs/cgroup/memory.max') },
    measurements: {}, correctness: {}, cleanup: 'not yet run'
  };
  try {
    const previous = JSON.parse(await fs.readFile(OUTPUT, 'utf8'));
    if (previous.priorCombinedMemoryObservation) report.priorCombinedMemoryObservation = previous.priorCombinedMemoryObservation;
    else if (previous.measurements?.memory?.includes?.startsWith('Benchmark driver and HTTP application share')) {
      report.priorCombinedMemoryObservation = { generatedAt: previous.generatedAt, peakCombinedRssMiB: previous.measurements.memory.peakApplicationRssMiB,
        thresholdMiB: previous.provisionalTargets.peakApplicationRssMiB, exceededThreshold: !previous.acceptance.peakApplicationRss,
        explanation: 'The initial harness combined HTTP-server work and client response decoding in one Node process. Its combined RSS exceeded 256 MiB. The final measurement separates those processes without raising the server RSS target.' };
    }
  } catch {}
  try { report.baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' }).trim(); } catch { report.baseCommit = null; }
  report.sourceHashes = {};
  for (const file of ['server.js', 'attendance-domain.js', 'auth-middleware.js', 'package-lock.json', 'migrations/009_integrity_and_delivery_recovery.sql', 'scripts/benchmark.js']) {
    report.sourceHashes[file] = crypto.createHash('sha256').update(await fs.readFile(path.join(__dirname, '..', file))).digest('hex');
  }
  let server;
  let rssPeak = process.memoryUsage().rss;
  const rssBaseline = rssPeak;
  const monitor = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage().rss); }, 20);
  monitor.unref();
  try {
    const environment = (await pool.query("SELECT current_database() AS database, current_user AS role, version() AS version, current_setting('shared_buffers') AS shared_buffers, current_setting('fsync') AS fsync, current_setting('synchronous_commit') AS synchronous_commit")).rows[0];
    assert.equal(environment.database, 'attendigo_test');
    report.environment.postgresql = environment;
    console.log('Benchmark: seeding the synthetic 10,000-learner school and 100,000 historical events.');
    const seedStart = performance.now();
    await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)', [schoolId, `BENCH-${marker}`, 'Synthetic benchmark school']);
    await pool.query("INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role) VALUES($1,$2,'benchmark-admin','Synthetic Benchmark Admin','fixture-only-no-login','SCHOOL_ADMIN')", [userId, schoolId]);
    await pool.query("INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')", [hashToken(token), schoolId, userId]);
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile)
      SELECT $1::uuid,$2||g::text,'Synthetic Learner '||lpad(g::text,5,'0'),'Grade '||(7+g%6)::text,'Section '||(g%40)::text,'09000000000'
      FROM generate_series(1,$3::int) g`, [schoolId, studentPrefix, LEARNERS]);
    await pool.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date)
      SELECT gen_random_uuid(),s.school_id,'synthetic-history',s.student_id,'SCHOOL','TIME_IN',
        (((NOW() AT TIME ZONE 'Asia/Manila')::date-d.n)+TIME '07:15') AT TIME ZONE 'Asia/Manila',
        (NOW() AT TIME ZONE 'Asia/Manila')::date-d.n
      FROM students s CROSS JOIN generate_series(1,$2::int) d(n) WHERE s.school_id=$1`, [schoolId, HISTORY_DAYS]);
    report.measurements.fixtureSeedMs = elapsed(seedStart);
    console.log(`Benchmark: fixture seeded in ${report.measurements.fixtureSeedMs} ms; starting real HTTP measurements.`);
    report.correctness.seededLearners = (await pool.query('SELECT COUNT(*)::int AS n FROM students WHERE school_id=$1', [schoolId])).rows[0].n;
    report.correctness.seededHistoricalEvents = (await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE school_id=$1', [schoolId])).rows[0].n;
    assert.equal(report.correctness.seededLearners, LEARNERS);
    assert.equal(report.correctness.seededHistoricalEvents, LEARNERS * HISTORY_DAYS);
    const startApp = performance.now();
    server = fork(__filename, ['--serve'], { stdio: ['ignore','ignore','inherit','ipc'], env: process.env });
    const ready = await childMessage(server, 'ready');
    report.measurements.serverProcessStartupMs = elapsed(startApp);
    report.measurements.appListenMs = ready.appListenMs;
    const base = ready.base;
    async function request(endpoint, body) {
      const start = performance.now();
      const response = await fetch(base + endpoint, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
      const buffer = Buffer.from(await response.arrayBuffer());
      const json = JSON.parse(buffer.toString());
      assert.equal(response.status, 200, `${endpoint} returned ${response.status}`);
      return { ms: elapsed(start), bytes: buffer.length, json };
    }
    const occurredAt = new Date(Date.now() - 1000).toISOString();
    const schoolDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(occurredAt));
    const event = index => ({ eventId: crypto.randomUUID(), studentId: `${studentPrefix}${index}`, attendanceScope: 'SCHOOL', eventType: 'TIME_IN', occurredAt, schoolDate, deviceId: 'synthetic-benchmark-terminal' });
    const events = Array.from({ length: BATCH }, (_, i) => event(i + 1));
    const batch = await request('/api/sync/events', { events });
    assert.equal(batch.json.results.length, BATCH);
    assert.ok(batch.json.results.every(r => r.status === 'ACCEPTED'));
    report.measurements.syncBatch500 = { ms: batch.ms, eventsPerSecond: round(BATCH / (batch.ms / 1000)), responseBytes: batch.bytes };
    console.log(`Benchmark: 500 events accepted in ${batch.ms} ms.`);
    const replayBatch = await request('/api/sync/events', { events });
    assert.ok(replayBatch.json.results.every(r => r.status === 'ALREADY_SYNCED'));
    report.measurements.replayedBatch500Ms = replayBatch.ms;
    const replays = [];
    for (let i=0; i<20; i++) {
      const result = await request('/api/sync/events', { events: [events[0]] });
      assert.equal(result.json.results[0].status, 'ALREADY_SYNCED');
      replays.push(result.ms);
    }
    report.measurements.repeatedSameEvent = distribution(replays);
    const duplicateStart = performance.now();
    const duplicates = await Promise.all(Array.from({ length: 20 }, () => request('/api/sync/events', { events: [event(BATCH + 1)] })));
    const statuses = duplicates.map(r => r.json.results[0].status);
    assert.equal(statuses.filter(s => s === 'ACCEPTED').length, 1);
    assert.equal(statuses.filter(s => s === 'DUPLICATE').length, 19);
    report.measurements.concurrentDuplicates = { ...distribution(duplicates.map(r => r.ms)), wallMs: elapsed(duplicateStart), accepted: 1, duplicate: 19 };
    console.log('Benchmark: idempotent replay and concurrent duplicate checks passed.');
    report.correctness.currentDayAccepted = (await pool.query("SELECT COUNT(*)::int AS n FROM attendance_events WHERE school_id=$1 AND school_date=$2 AND sync_status='ACCEPTED'", [schoolId, schoolDate])).rows[0].n;
    report.correctness.currentDayDuplicates = (await pool.query("SELECT COUNT(*)::int AS n FROM attendance_events WHERE school_id=$1 AND school_date=$2 AND sync_status='DUPLICATE'", [schoolId, schoolDate])).rows[0].n;
    report.correctness.smsQueuedOncePerAcceptedEvent = (await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id IN (SELECT event_id FROM attendance_events WHERE school_id=$1)', [schoolId])).rows[0].n;
    assert.equal(report.correctness.currentDayAccepted, 501);
    assert.equal(report.correctness.currentDayDuplicates, 19);
    assert.equal(report.correctness.smsQueuedOncePerAcceptedEvent, 501);
    for (const [name, endpoint] of [['roster','/api/students'],['dashboard','/api/admin/dashboard']]) {
      const first = await request(endpoint);
      if (name === 'roster') assert.equal(first.json.students.length, LEARNERS);
      else { assert.equal(first.json.students.active, LEARNERS); assert.equal(first.json.today.school_arrivals, 501); }
      const warm = [];
      for (let i=0; i<WARM_SAMPLES; i++) warm.push((await request(endpoint)).ms);
      report.measurements[name] = { firstRequestMs: first.ms, responseBytes: first.bytes, warm: distribution(warm) };
      console.log(`Benchmark: ${name} first request ${first.ms} ms, warm p95 ${report.measurements[name].warm.p95Ms} ms.`);
    }
    rssPeak = Math.max(rssPeak, process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024);
    const memoryReply = childMessage(server, 'memory');
    server.send({ type: 'memory' });
    const { type: _type, ...serverMemory } = await memoryReply;
    report.measurements.memory = { ...serverMemory, includes: 'HTTP application server process only. PostgreSQL and the separate HTTP benchmark client are excluded.' };
    report.measurements.driverMemory = { baselineDriverRssMiB: mib(rssBaseline), peakDriverRssMiB: mib(rssPeak), finalDriverRssMiB: mib(process.memoryUsage().rss) };
    const m = report.measurements, target = report.provisionalTargets;
    report.acceptance = {
      batch500: m.syncBatch500.ms <= target.batch500Ms,
      firstRoster: m.roster.firstRequestMs <= target.firstRosterMs,
      warmRosterP95: m.roster.warm.p95Ms <= target.warmRosterP95Ms,
      firstDashboard: m.dashboard.firstRequestMs <= target.firstDashboardMs,
      warmDashboardP95: m.dashboard.warm.p95Ms <= target.warmDashboardP95Ms,
      replaySingleP95: m.repeatedSameEvent.p95Ms <= target.replaySingleP95Ms,
      concurrentDuplicateP95: m.concurrentDuplicates.p95Ms <= target.concurrentDuplicateP95Ms,
      peakApplicationRss: m.memory.peakApplicationRssMiB <= target.peakApplicationRssMiB
    };
    report.status = Object.values(report.acceptance).every(Boolean) ? 'passed_provisional_targets' : 'failed_provisional_targets';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
  } finally {
    clearInterval(monitor);
    if (server && server.exitCode === null) {
      const stopped = once(server, 'exit');
      server.send({ type: 'stop' });
      let timer;
      await Promise.race([stopped, new Promise(resolve => { timer = setTimeout(resolve,10000); })]);
      clearTimeout(timer);
      if (server.exitCode === null) { server.kill('SIGTERM'); await stopped; }
    }
    const cleanupStart = performance.now();
    console.log('Benchmark: cleaning only the synthetic school and its rows.');
    try {
      await pool.query('DELETE FROM attendance_events WHERE school_id=$1', [schoolId]);
      await pool.query('DELETE FROM audit_logs WHERE school_id=$1', [schoolId]);
      await pool.query('DELETE FROM schools WHERE school_id=$1', [schoolId]);
      report.cleanup = 'Removed only the randomly identified synthetic school and its dependent test rows.';
    } catch (error) { report.cleanup = 'failed'; report.cleanupError = error.message; report.status = 'failed'; }
    await pool.end();
    report.measurements.cleanupMs = elapsed(cleanupStart);
    await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
    await fs.writeFile(OUTPUT, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({ status: report.status, output: OUTPUT, measurements: report.measurements, acceptance: report.acceptance, error: report.error }, null, 2));
  if (report.status !== 'passed_provisional_targets') process.exitCode = 1;
}

if (process.argv[2] === '--serve') {
  serveBenchmarkApplication().catch(error => { if (process.connected) process.send({ type: 'error', error: error.message }); process.exitCode=1; process.disconnect?.(); });
} else main().catch(error => { console.error(error.message); process.exitCode = 1; });
