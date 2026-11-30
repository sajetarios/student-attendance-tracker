'use strict';
// Exercise the actual production HTTP routes with synthetic, disposable data.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');
const { runMigrations } = require('../scripts/migrate');
const { createSchool } = require('../create-school');
const { createOpaqueToken, hashToken } = require('../auth-security');
const { trackPoolShutdown } = require('./helpers/database-pool');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('registration, school-time settings and legacy staff gate changes are atomic and scoped', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required', timeout: 60000
}, async t => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'A disposable local PostgreSQL server is required');
  const database = 'attendigo_admin_writes_test_' + crypto.randomUUID().replaceAll('-', '');
  const adminPool = new Pool({ connectionString: url.toString() });
  const closeAdmin = trackPoolShutdown(adminPool);
  await adminPool.query(`CREATE DATABASE "${database}"`);
  url.pathname = '/' + database;
  const pool = new Pool({ connectionString: url.toString(), max: 12, connectionTimeoutMillis: 5000 });
  const closePool = trackPoolShutdown(pool);
  let application, listener, failAudit = false, failCheckout = false, beforeQuery, releasePaused;
  t.after(async () => {
    releasePaused?.();
    if (listener) await new Promise(resolve => listener.close(resolve));
    if (application) await application.close();
    try { await closePool(); await adminPool.query(`DROP DATABASE "${database}"`); }
    finally { await closeAdmin(); }
  });
  await runMigrations(pool, { log() {} });
  async function query(target, sql, values) {
    if (failAudit && /^\s*INSERT INTO audit_logs\b/i.test(sql)) {
      throw Object.assign(new Error('Synthetic private audit failure'), { code: 'XX000' });
    }
    if (beforeQuery) await beforeQuery(sql, values, target);
    return target.query(sql, values);
  }
  const wrapped = {
    query: (...args) => query(pool, ...args),
    async connect() {
      if (failCheckout) throw Object.assign(new Error('Synthetic private checkout failure'), { code: '53300' });
      const client = await pool.connect();
      return { query: (...args) => query(client, ...args), release: error => client.release(error) };
    }
  };
  application = require('../server').createApplication({ pool: wrapped });
  listener = application.app.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const origin = 'http://127.0.0.1:' + listener.address().port;
  async function request(path, token, body, method = 'POST') {
    const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  }
  const a = await createSchool({ pool, schoolCode: 'WRITE-A', schoolName: 'Synthetic write school A' });
  const b = await createSchool({ pool, schoolCode: 'WRITE-B', schoolName: 'Synthetic write school B' });
  const schoolYear = (await pool.query(`INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status)
    VALUES($1,'2026-2027','2026-06-01','2027-05-31','ACTIVE') RETURNING school_year_id`, [a.school_id])).rows[0].school_year_id;
  async function staff(school, role, username) {
    const department = (await pool.query('SELECT department_id FROM school_departments WHERE school_id=$1', [school.school_id])).rows[0].department_id;
    const id = (await pool.query(`INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,
        teacher_designations,must_change_password,teacher_photo_path,teacher_qr_token)
      VALUES($1,$2,$3,'Synthetic staff','no-password-login-in-this-test',$4,
        CASE WHEN $4='TEACHER' THEN ARRAY['CLASS_ADVISER']::text[] ELSE ARRAY[]::text[] END,FALSE,'synthetic-photo.jpg',gen_random_uuid())
      RETURNING user_id`, [school.school_id, department, username, role])).rows[0].user_id;
    const token = createOpaqueToken();
    await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
      VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')`, [hashToken(token), school.school_id, id]);
    return { id, token };
  }
  const administrator = await staff(a, 'SCHOOL_ADMIN', 'administrator');
  const foreignAdmin = await staff(b, 'SCHOOL_ADMIN', 'foreign-administrator');
  const adviser = await staff(a, 'TEACHER', 'adviser');
  const gate = await staff(a, 'GATE_KEEPER', 'gate');
  const gateSubject = await staff(a, 'TEACHER', 'gate-subject');
  const concurrentSubject = await staff(a, 'TEACHER', 'concurrent-subject');
  await pool.query(`INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by)
    VALUES($1,$2,'8','A',$3)`, [a.school_id, adviser.id, administrator.id]);
  const registration = (id, extra = {}) => ({ studentId: id, fullName: 'Synthetic, Learner Sample',
    lastName: 'Synthetic', firstName: 'Learner', middleName: 'Sample', sex: 'FEMALE', gradeLevel: '8', section: 'A',
    parentName: 'Synthetic Guardian', parentMobile: '09123456789', ...extra });
  const gateBody = (id, eventType = 'TIME_IN') => ({ teacherUserId: id, eventType, photoVerified: true,
    occurredAt: '2001-01-01T00:00:00Z', schoolDate: '2001-01-01' });
  const auditCount = async action => (await pool.query('SELECT COUNT(*)::int AS count FROM audit_logs WHERE action=$1', [action])).rows[0].count;

  await t.test('admin creation preserves active-year placement, structured names, guardians and one audit', async () => {
    const response = await request('/api/students', administrator.token, registration('SYNTHETIC-CREATED'));
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.student.gradeLevel, '8'); assert.equal(response.body.student.section, 'A');
    assert.match(response.body.student.qrToken, /^[0-9a-f-]{36}$/);
    const row = (await pool.query('SELECT * FROM students WHERE student_id=$1', ['SYNTHETIC-CREATED'])).rows[0];
    assert.equal(row.grade_level, 'Unassigned'); assert.equal(row.section, 'Unassigned');
    assert.equal(row.sex, 'FEMALE');
    assert.equal(row.first_name, 'Learner'); assert.equal(row.middle_name, 'Sample');
    assert.equal(row.parent_name, 'Synthetic Guardian'); assert.equal(row.parent_mobile, '09123456789');
    const enrollment = (await pool.query('SELECT * FROM student_enrollments WHERE student_id=$1', ['SYNTHETIC-CREATED'])).rows[0];
    assert.equal(enrollment.school_year_id, schoolYear); assert.equal(enrollment.section, 'A');
    const audit = (await pool.query('SELECT * FROM audit_logs WHERE action=$1', ['SCHOOL_ADMIN_CREATE_STUDENT'])).rows;
    assert.equal(audit.length, 1); assert.equal(audit[0].actor_user_id, administrator.id);
    assert.equal(audit[0].entity_id, 'SYNTHETIC-CREATED'); assert.equal(audit[0].school_id, a.school_id);
  });

  await t.test('a repeated explicit ID cannot overwrite, reactivate or move an existing learner', async () => {
    await pool.query("UPDATE students SET active=FALSE WHERE student_id='SYNTHETIC-CREATED'");
    const snapshot = async () => ({
      student: (await pool.query("SELECT * FROM students WHERE student_id='SYNTHETIC-CREATED'")).rows,
      enrollment: (await pool.query("SELECT * FROM student_enrollments WHERE student_id='SYNTHETIC-CREATED'")).rows
    });
    const before = await snapshot();
    const response = await request('/api/students', administrator.token, registration('SYNTHETIC-CREATED', {
      fullName: 'Changed, Identity Sample', lastName: 'Changed', firstName: 'Identity', section: 'B', parentName: 'Changed Guardian'
    }));
    assert.equal(response.status, 409); assert.match(response.body.error, /Edit Learner/);
    assert.deepEqual(await snapshot(), before); assert.equal(await auditCount('SCHOOL_ADMIN_CREATE_STUDENT'), 1);
    assert.equal((await request('/api/students', adviser.token, registration('SYNTHETIC-CREATED'))).status, 409);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('foreign IDs stay protected while no-active-year creation and parallel generated IDs remain supported', async () => {
    const foreign = await request('/api/students', foreignAdmin.token, registration('SYNTHETIC-FOREIGN'));
    assert.equal(foreign.status, 201, JSON.stringify(foreign.body));
    const before = (await pool.query("SELECT * FROM students WHERE student_id='SYNTHETIC-FOREIGN'")).rows;
    assert.equal(before[0].grade_level, '8'); assert.equal(before[0].section, 'A');
    const refused = await request('/api/students', administrator.token, registration('SYNTHETIC-FOREIGN'));
    assert.equal(refused.status, 409); assert.doesNotMatch(refused.body.error, /WRITE-B|Synthetic write school B/);
    assert.deepEqual((await pool.query("SELECT * FROM students WHERE student_id='SYNTHETIC-FOREIGN'")).rows, before);
    const generated = await Promise.all(Array.from({ length: 5 }, () => request('/api/students', administrator.token, registration(''))));
    assert.ok(generated.every(result => result.status === 201), JSON.stringify(generated));
    const ids = generated.map(result => result.body.student.studentId);
    assert.equal(new Set(ids).size, 5); assert.ok(ids.every(id => /^26-\d{5}$/.test(id)));
  });

  await t.test('failed registration audit rolls back identity and enrollment; adviser audit remains intact', async () => {
    failAudit = true;
    let response;
    try { response = await request('/api/students', administrator.token, registration('SYNTHETIC-AUDIT-FAIL')); }
    finally { failAudit = false; }
    assert.equal(response.status, 500); assert.doesNotMatch(JSON.stringify(response.body), /private|XX000/);
    assert.equal((await pool.query("SELECT 1 FROM students WHERE student_id='SYNTHETIC-AUDIT-FAIL'")).rowCount, 0);
    assert.equal((await pool.query("SELECT 1 FROM student_enrollments WHERE student_id='SYNTHETIC-AUDIT-FAIL'")).rowCount, 0);
    response = await request('/api/students', adviser.token, registration('SYNTHETIC-ADVISER'));
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(await auditCount('TEACHER_CREATE_STUDENT'), 1);
    assert.equal((await request('/api/students', adviser.token, registration('SYNTHETIC-OUTSIDE', { section: 'B' }))).status, 403);
  });

  await t.test('parallel same-ID registrations produce one identity, one enrollment and one admin audit', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => request('/api/students', administrator.token, registration('SYNTHETIC-RACE'))));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409, 409, 409, 409, 409]);
    assert.equal((await pool.query("SELECT 1 FROM student_enrollments WHERE student_id='SYNTHETIC-RACE'")).rowCount, 1);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action='SCHOOL_ADMIN_CREATE_STUDENT' AND entity_id='SYNTHETIC-RACE'")).rowCount, 1);
  });

  await t.test('school-time settings validate input and role, use session scope, and record actor plus values', async () => {
    assert.equal((await request('/api/settings', adviser.token, { schoolStartTime: '07:30' }, 'PUT')).status, 403);
    assert.equal((await request('/api/settings', administrator.token, { schoolStartTime: '24:00' }, 'PUT')).status, 400);
    assert.equal((await request('/api/settings', administrator.token, { schoolStartTime: '07:30', schoolGraceMinutes: 241 }, 'PUT')).status, 400);
    assert.equal((await request('/api/settings', administrator.token, { schoolStartTime: '07:30', schoolGraceMinutes: 5, schoolId: b.school_id }, 'PUT')).status, 200);
    const current = await request('/api/settings', administrator.token, undefined, 'GET');
    assert.deepEqual(current.body, { schoolStartTime: '07:30', schoolGraceMinutes: 5 });
    const foreign = await request('/api/settings', foreignAdmin.token, undefined, 'GET');
    assert.deepEqual(foreign.body, { schoolStartTime: null, schoolGraceMinutes: 0 });
    const audit = (await pool.query("SELECT * FROM audit_logs WHERE action='SCHOOL_ATTENDANCE_SETTINGS_UPDATED'")).rows;
    assert.equal(audit.length, 1); assert.equal(audit[0].school_id, a.school_id); assert.equal(audit[0].actor_user_id, administrator.id);
    assert.deepEqual(audit[0].details, { time: '07:30', graceMinutes: 5 });
  });

  await t.test('settings audit failure cannot persist changed or newly inserted settings', async () => {
    const before = (await pool.query("SELECT * FROM school_settings WHERE setting_key='school_start_time'")).rows;
    failAudit = true;
    try {
      for (const user of [administrator, foreignAdmin]) {
        const response = await request('/api/settings', user.token, { schoolStartTime: '08:45', schoolGraceMinutes: 30 }, 'PUT');
        assert.equal(response.status, 500); assert.doesNotMatch(JSON.stringify(response.body), /private|XX000/);
      }
    } finally { failAudit = false; }
    assert.deepEqual((await pool.query("SELECT * FROM school_settings WHERE setting_key='school_start_time'")).rows, before);
    assert.equal(await auditCount('SCHOOL_ATTENDANCE_SETTINGS_UPDATED'), 1);
  });

  await t.test('legacy gate audit failure rolls back the movement, and trusted server time survives retry', async () => {
    assert.equal((await request('/api/gate/teacher-events', gate.token, gateBody(gateSubject.id, 'TIME_OUT'))).status, 409);
    assert.equal((await request('/api/gate/teacher-events', gate.token, gateBody(foreignAdmin.id))).status, 404);
    assert.equal((await request('/api/gate/teacher-events', adviser.token, gateBody(gateSubject.id))).status, 403);
    failAudit = true;
    let failed;
    try { failed = await request('/api/gate/teacher-events', gate.token, gateBody(gateSubject.id)); }
    finally { failAudit = false; }
    assert.equal(failed.status, 500); assert.doesNotMatch(JSON.stringify(failed.body), /private|XX000/);
    assert.equal((await pool.query('SELECT 1 FROM teacher_gate_events WHERE teacher_user_id=$1', [gateSubject.id])).rowCount, 0);
    const start = Date.now();
    const saved = await request('/api/gate/teacher-events', gate.token, gateBody(gateSubject.id));
    assert.equal(saved.status, 201, JSON.stringify(saved.body)); assert.equal(saved.body.timestampSource, 'SERVER');
    assert.ok(Date.parse(saved.body.event.occurredAt) >= start - 1000);
    assert.equal((await request('/api/gate/teacher-events', gate.token, gateBody(gateSubject.id))).status, 409);
    const audit = (await pool.query("SELECT * FROM audit_logs WHERE action='GATE_KEEPER_RECORD_TEACHER_ATTENDANCE' AND entity_id=$1", [saved.body.event.eventId])).rows;
    assert.equal(audit.length, 1); assert.equal(audit[0].actor_user_id, gate.id); assert.equal(audit[0].details.timestampSource, 'SERVER');
  });

  await t.test('legacy out waits for a committing in under the canonical shared staff gate lock', async () => {
    const paused = deferred(), release = deferred(), outLock = deferred();
    releasePaused = release.resolve;
    let locks = 0;
    beforeQuery = async (sql, values, client) => {
      if (/pg_advisory_xact_lock/.test(sql) && values[1] === concurrentSubject.id && ++locks === 2) outLock.resolve(client.processID);
      if (/INSERT INTO audit_logs/.test(sql) && sql.includes('GATE_KEEPER_RECORD_TEACHER_ATTENDANCE') && JSON.parse(values[3]).eventType === 'TIME_IN') {
        paused.resolve(); await release.promise;
      }
    };
    const incoming = request('/api/gate/teacher-events', gate.token, gateBody(concurrentSubject.id));
    await paused.promise;
    const outgoing = request('/api/gate/teacher-events', gate.token, gateBody(concurrentSubject.id.toUpperCase(), 'TIME_OUT'));
    try {
      const pid = await outLock.promise;
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        waiting = (await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event='advisory'", [pid])).rowCount > 0;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(waiting, true, 'Time-out must wait for the same staff gate transaction');
      assert.equal((await pool.query('SELECT 1 FROM teacher_gate_events WHERE teacher_user_id=$1', [concurrentSubject.id])).rowCount, 0);
    } finally { release.resolve(); beforeQuery = undefined; releasePaused = undefined; }
    const [first, second] = await Promise.all([incoming, outgoing]);
    assert.equal(first.status, 201, JSON.stringify(first.body)); assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.ok(Date.parse(second.body.event.occurredAt) > Date.parse(first.body.event.occurredAt));
    const rows = (await pool.query(`SELECT e.event_id,a.audit_id FROM teacher_gate_events e
      JOIN audit_logs a ON a.school_id=e.school_id AND a.entity_id=e.event_id::text
      WHERE e.teacher_user_id=$1 AND a.action='GATE_KEEPER_RECORD_TEACHER_ATTENDANCE'`, [concurrentSubject.id])).rows;
    assert.equal(rows.length, 2);
  });

  await t.test('checkout failures are safe HTTP failures and leave the application usable', async () => {
    failCheckout = true;
    try {
      const results = await Promise.all([
        request('/api/settings', administrator.token, { schoolStartTime: '07:45' }, 'PUT'),
        request('/api/students', administrator.token, registration('SYNTHETIC-CHECKOUT')),
        request('/api/gate/teacher-events', gate.token, gateBody(adviser.id))
      ]);
      assert.ok(results.every(result => result.status === 500));
      assert.doesNotMatch(JSON.stringify(results), /private|53300/);
    } finally { failCheckout = false; }
    assert.equal((await request('/api/settings', administrator.token, undefined, 'GET')).status, 200);
    assert.equal((await pool.query("SELECT 1 FROM students WHERE student_id='SYNTHETIC-CHECKOUT'")).rowCount, 0);
  });
});
