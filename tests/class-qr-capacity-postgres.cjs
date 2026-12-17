'use strict';

// Authenticated class-entry benchmark against a dedicated, migrated local database.
// Run with DATABASE_URL pointing to an empty disposable attendigo_capacity_test.
const assert = require('node:assert/strict');
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const express = require('express');
const { Pool } = require('pg');
const { createOpaqueToken, hashToken } = require('../auth-security');
const { createAuthMiddleware } = require('../auth-middleware');
const { registerClassQrRoutes, localDate } = require('../class-qr-routes');
const { QR_ROTATION_MS } = require('../class-qr-pin-checkin');
const { SUPABASE_APP_POOL_MAX } = require('../db-connection-reliability');

const { createUsageMeter, readUsage } = require('../resource-usage');
const capacities = [2000, 6000, 20000, 100000];
const studentsPerSchool = 2000;
const studentsPerClass = 40;
const maxP95Ms = Number(process.env.ATTENDIGO_ARRIVAL_MAX_P95_MS || 0);
assert.ok(Number.isFinite(maxP95Ms) && maxP95Ms >= 0, 'Provide a nonnegative arrival latency budget');

function percentiles(values) {
  values.sort((a, b) => a - b);
  const at = p => Number(values[Math.ceil(values.length * p) - 1].toFixed(1));
  return { p50: at(0.50), p95: at(0.95), p99: at(0.99) };
}

async function seedSchool(pool, schoolDate) {
  const schoolId = randomUUID();
  const schoolCode = 'CAP_' + schoolId.slice(0, 12);
  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)',
    [schoolId, schoolCode, 'Synthetic class-entry capacity school']);
  const yearId = (await pool.query(
    "INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status) VALUES($1,'Synthetic Capacity',$2::date-100,$2::date+100,'ACTIVE') RETURNING school_year_id",
    [schoolId, schoolDate])).rows[0].school_year_id;
  const departmentId = (await pool.query(
    "INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'CAP','Synthetic capacity department') RETURNING department_id",
    [schoolId])).rows[0].department_id;
  const teacherId = (await pool.query(
    "INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations) VALUES($1,$2,'synthetic','Capacity Teacher','test-only','TEACHER',ARRAY['SUBJECT_TEACHER']) RETURNING user_id",
    [schoolId, departmentId])).rows[0].user_id;
  const classes = Array.from({ length: studentsPerSchool / studentsPerClass }, (_, i) => ({
    periodId: randomUUID(), sessionId: randomUUID(), secret: randomBytes(32).toString('hex'), section: String(i + 1)
  }));
  const periods = JSON.stringify(classes);
  await pool.query(`INSERT INTO class_periods(school_id,department_id,period_id,period_name,subject_name,grade_level,section,start_time,end_time)
    SELECT $1,$2,"periodId",'English','English','8',section,'10:00','11:00'
    FROM jsonb_to_recordset($3::jsonb) AS x("periodId" uuid,section text)`, [schoolId, departmentId, periods]);
  await pool.query(`INSERT INTO class_qr_sessions(session_id,school_id,period_id,school_date,teacher_user_id,grade_level,section,subject_name,starts_at,ends_at,closes_at,secret)
    SELECT "sessionId",$1,"periodId",$2::date,$3,'8',section,'English',
      now()-interval '1 minute',now()+interval '125 minutes',now()+interval '120 minutes',secret
    FROM jsonb_to_recordset($4::jsonb) AS x("sessionId" uuid,"periodId" uuid,section text,secret text)`,
  [schoolId, schoolDate, teacherId, periods]);

  const students = Array.from({ length: studentsPerSchool }, (_, i) => {
    const token = createOpaqueToken();
    const classroom = classes[i % classes.length];
    return { id: schoolCode + '_' + i, account: randomUUID(), hash: hashToken(token),
      section: classroom.section, token, classroom };
  });
  const records = JSON.stringify(students.map(({ id, account, hash, section }) => ({ id, account, hash, section })));
  await pool.query(`WITH fixtures AS (
      SELECT * FROM jsonb_to_recordset($3::jsonb) AS x(id text, account uuid, hash text, section text)
    ), learners AS (
      INSERT INTO students(student_id,school_id,full_name,grade_level,section,parent_mobile,qr_token)
      SELECT id,$1,'Synthetic Learner','8',section,'09000000000',gen_random_uuid() FROM fixtures RETURNING student_id
    ), enrollment AS (
      INSERT INTO student_enrollments(school_id,school_year_id,student_id,grade_level,section,enrollment_date,enrollment_status)
      SELECT $1,$2,id,'8',section,$4::date,'ENROLLED' FROM fixtures JOIN learners ON student_id=id
    ), accounts AS (
      INSERT INTO student_accounts(student_account_id,school_id,student_id,username,password_hash,must_change_password)
      SELECT account,$1,id,id,'test-only',FALSE FROM fixtures JOIN learners ON student_id=id RETURNING student_account_id
    )
    INSERT INTO student_sessions(token_hash,school_id,student_account_id,expires_at)
    SELECT hash,$1,account,now()+interval '2 hours' FROM fixtures JOIN accounts ON student_account_id=account`,
  [schoolId, yearId, records, schoolDate]);
  return { schoolId, students };
}

// A run may straddle the UTC hour. Count every unflushed sample so the
// before/after comparison, school attribution and persisted totals agree.
function usageTotals(meter) {
  const total={sent:0,db:0,schools:{}};
  for(const sample of meter.snapshot()){
    total.sent+=sample.sent;
    total.db+=sample.db;
    for(const [id,n] of Object.entries(sample.schools))total.schools[id]=(total.schools[id]||0)+n;
  }
  return total;
}

async function benchmark(pool, base, learnerCount, concurrency, meter) {
  const schoolDate = localDate();
  const schools = [];
  for (let i = 0; i < learnerCount / studentsPerSchool; i++) schools.push(await seedSchool(pool, schoolDate));
  const learners = schools.flatMap(({ schoolId, students }) => students.map(student => ({ ...student, schoolId })));
  const latencies = [];
  const statuses = new Map();
  const acknowledged = new Map();
  const probeMs = [];
  let cursor = 0, accepted = 0, peakPoolWaiting = 0, peakPoolBusy = 0, peakRss = 0;
  const prior = usageTotals(meter);
  const start = performance.now();
  const cpu = process.cpuUsage();
  const sampler = setInterval(() => {
    peakPoolWaiting = Math.max(peakPoolWaiting, pool.waitingCount);
    peakPoolBusy = Math.max(peakPoolBusy, pool.totalCount - pool.idleCount);
    peakRss = Math.max(peakRss, process.memoryUsage.rss());
  }, 25);
  let probeInFlight;
  const probe = setInterval(() => {
    if (probeInFlight) return;
    const started = performance.now();
    probeInFlight = pool.query('SELECT 1')
      .then(() => probeMs.push(performance.now() - started), () => {})
      .finally(() => { probeInFlight = null; });
  }, 250);
  async function scan(student) {
    const { classroom: { sessionId, secret }, schoolId, account, token } = student;
    const bucket = Math.floor(Date.now() / QR_ROTATION_MS);
    const qr = createHmac('sha256', secret).update(sessionId + ':' + bucket).digest('hex');
    const started = performance.now();
    try {
      const res = await fetch(base + '/api/class-qr/check-in', {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, token: qr, expectedSchoolId: schoolId, expectedStudentAccountId: account })
      });
      return { status: res.status, body: await res.json() };
    } catch {
      return { status: 'TRANSPORT_ERROR' };
    } finally {
      latencies.push(performance.now() - started);
    }
  }
  const waveP95=[];
  try {
    if(concurrency===1000 && process.env.ATTENDIGO_CLASS_HTTP_WORKER==='python'){
      const {isolatedBurst}=require('./isolated-attendance-burst.cjs');
      assert.equal(learnerCount,2000);
      for(let offset=0;offset<learnerCount;offset+=concurrency){
        const wave=learners.slice(offset,offset+concurrency);
        const shards=Array.from({length:4},()=>[]);
        wave.forEach(({classroom:{sessionId,secret},token,schoolId,account},i)=>{
          const bucket=Math.floor(Date.now()/QR_ROTATION_MS);
          shards[i%4].push({token,classCheckin:{sessionId,expectedSchoolId:schoolId,expectedStudentAccountId:account,
            token:createHmac('sha256',secret).update(sessionId+':'+bucket).digest('hex')}});
        });
        const results=await isolatedBurst(base,shards,concurrency);
        const starts=results.map(r=>r.startedAt);
        const spread=Math.max(...starts)-Math.min(...starts);
        waveP95.push(percentiles(results.map(r=>r.ms)).p95);
        console.log(JSON.stringify({wave:offset/concurrency+1,simultaneous:wave.length,spreadMs:spread,latency:percentiles(results.map(r=>r.ms))}));
        assert.ok(spread<100,'Load launch was too dispersed');
        results.forEach(({status,body,ms},i)=>{
          latencies.push(ms);
          statuses.set(status,(statuses.get(status)||0)+1);
          if(status===201&&body.ok===true){accepted++;acknowledged.set(wave[i].id,body);}
        });
      }
    }else{
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (cursor < learners.length) {
          const learner = learners[cursor++];
          const result = await scan(learner);
          statuses.set(result.status, (statuses.get(result.status) || 0) + 1);
          if (result.status === 201 && result.body.ok === true) {
            accepted++;
            acknowledged.set(learner.id, result.body);
          }
        }
      }));
    }
  } finally {
    clearInterval(sampler);
    clearInterval(probe);
    await probeInFlight;
  }
  const elapsed = performance.now() - start;
  const usage = process.cpuUsage(cpu);
  const current = usageTotals(meter);
  const sentBytes = current.sent - prior.sent, databaseBytes = current.db - prior.db;
  assert.ok(sentBytes > 0 && databaseBytes > 0);
  assert.equal(schools.reduce((n,s) => n + (current.schools[s.schoolId] || 0), 0), sentBytes,
    'Meter counts each authenticated school response exactly once');
  const beforeReplay = percentiles(latencies);
  for (const student of learners.filter((_, i) => i % studentsPerSchool === 0)) {
    const replay = await scan(student);
    assert.equal(replay.status, 409);
    assert.equal(replay.body.alreadyRecorded, true);
  }
  const counts = (await pool.query(`WITH target AS (SELECT unnest($1::uuid[]) AS school_id)
    SELECT (SELECT count(*)::int FROM class_qr_checkins JOIN target USING(school_id)) AS checkins,
      (SELECT count(*)::int FROM attendance_events JOIN target USING(school_id) WHERE sync_status='ACCEPTED') AS events,
      (SELECT count(*)::int FROM attendance_events JOIN target USING(school_id)
        WHERE sync_status='ACCEPTED') - (SELECT count(DISTINCT (school_id,student_id,period_id,school_date))::int
        FROM attendance_events JOIN target USING(school_id) WHERE sync_status='ACCEPTED') AS duplicates`,
  [schools.map(school => school.schoolId)])).rows[0];
  const committed = (await pool.query(`SELECT c.school_id, c.student_id, c.session_id,
      e.period_id, to_char(e.school_date,'YYYY-MM-DD') AS school_date,
      c.attendance_status, c.checked_in_at, e.occurred_at_device, e.late
    FROM class_qr_checkins c JOIN attendance_events e
      ON e.school_id=c.school_id AND e.student_id=c.student_id
      AND e.metadata->>'sessionId'=c.session_id::text
    WHERE c.school_id=ANY($1::uuid[]) AND e.sync_status='ACCEPTED'`,
  [schools.map(school => school.schoolId)])).rows;
  const expectedRecords = new Map(learners.map(learner => [learner.id, learner]));
  assert.equal(committed.length, learnerCount, 'Every expected learner has a linked check-in and event');
  for (const row of committed) {
    const learner = expectedRecords.get(row.student_id);
    assert.ok(learner, 'No unexpected learner can receive a capacity-test event');
    const ack = acknowledged.get(row.student_id);
    assert.ok(ack, 'A committed learner must have its own successful acknowledgement');
    assert.deepEqual([row.school_id, row.session_id, row.period_id, row.school_date, row.attendance_status],
      [learner.schoolId, learner.classroom.sessionId, learner.classroom.periodId, schoolDate, ack.status]);
    assert.equal(row.checked_in_at.toISOString(), ack.checkedInAt);
    assert.equal(row.occurred_at_device.toISOString(), ack.checkedInAt);
    assert.equal(row.late, ack.status === 'LATE');
    expectedRecords.delete(row.student_id);
  }
  assert.equal(expectedRecords.size, 0, 'No expected learner attribution is missing');
  console.log(JSON.stringify({
    learners: learnerCount, schools: schools.length, concurrency, poolMax: pool.options.max,
    sentBytes, databaseBytes, accepted, identityMatched: committed.length, statuses: Object.fromEntries(statuses),
    latencyMs: beforeReplay, dbRoundTripMs: probeMs.length ? percentiles(probeMs) : null,
    elapsedSeconds: Number((elapsed / 1000).toFixed(2)), requestsPerSecond: Math.round(learnerCount * 1000 / elapsed),
    peakPoolBusy, peakPoolWaiting, peakRssMiB: Math.round(peakRss / 1048576),
    appCpuSeconds: Number(((usage.user + usage.system) / 1000000).toFixed(2)), ...counts
  }));
  assert.equal(counts.checkins, accepted, 'Every acknowledged check-in has one committed row');
  assert.equal(counts.events, accepted, 'Every acknowledged check-in has one accepted attendance event');
  assert.equal(counts.duplicates, 0, 'No duplicate accepted attendance exists');
  assert.equal(accepted, learnerCount, 'Every valid synthetic learner scan must be acknowledged');
  for (const p95 of waveP95) assert.ok(p95 < maxP95Ms, `Individual wave p95 was ${p95} ms, budget is ${maxP95Ms} ms`);
  if (maxP95Ms) assert.ok(beforeReplay.p95 < maxP95Ms,
    `Arrival p95 was ${beforeReplay.p95} ms for ${learnerCount} learners; budget is ${maxP95Ms} ms`);
}

async function main() {
  const target = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) &&
    target.pathname === '/attendigo_capacity_test', 'Capacity tests require the dedicated local database');
  const selected = process.argv[2] ? [Number(process.argv[2])] : capacities;
  assert.ok(selected.every(count => capacities.includes(count)), 'Choose 2000, 6000, 20000 or 100000 learners');
  const concurrency = Number(process.env.CAPACITY_CONCURRENCY || '64');
  assert.ok(Number.isInteger(concurrency) && concurrency >= 1 && (concurrency <= 256 || (concurrency === 1000 && maxP95Ms === 500)));
  const max = Number(process.env.CAPACITY_POOL_MAX || SUPABASE_APP_POOL_MAX);
  assert.ok(Number.isInteger(max) && max >= 1 && max <= 24);
  const pool = new Pool({ connectionString: target.href, max, connectionTimeoutMillis: 10000 });
  const meter = createUsageMeter(pool);
  let server;
  try {
    const existing = await pool.query('SELECT count(*)::int AS count FROM schools');
    assert.equal(existing.rows[0].count, 0, 'Capacity database must start on a clean migrated schema');
    const app = express();
    app.use(meter.middleware);
    app.use(express.json());
    registerClassQrRoutes(app, pool, createAuthMiddleware(pool));
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', 2048, () => resolve(listener));
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const count of selected) await benchmark(pool, base, count, concurrency, meter);
    const sent = usageTotals(meter).sent;
    await meter.flush();
    assert.equal(meter.snapshot().length, 1);
    const { bySchool } = await readUsage(pool, true);
    assert.equal(Object.values(bySchool).reduce((n,v) => n + v, 0), sent);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
