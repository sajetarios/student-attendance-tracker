'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { schoolApiFixture } = require('./helpers/school-api-fixture');
const { createOpaqueToken, hashToken, verifyPassword } = require('../auth-security');
const { processDueTeacherReturns } = require('../server');

test('teacher schedules, leave, and temporary coverage remain consistent under concurrent administration', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for database verification'
}, async t => {
  const f = await schoolApiFixture(t);
  const { pool, request, users, tokens, faults } = f;
  const dates = (await pool.query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Manila')::date,'YYYY-MM-DD') AS today, to_char((NOW() AT TIME ZONE 'Asia/Manila')::date+3,'YYYY-MM-DD') AS end, to_char((NOW() AT TIME ZONE 'Asia/Manila')::date+4,'YYYY-MM-DD') AS return")).rows[0];
  const leave = { leaveType: 'SICK', startDate: dates.today, expectedReturnDate: dates.return, autoReactivate: true };
  const coverage = { substituteTeacherUserId: users.unassignedTeacher, periodId: f.periods.assigned, startDate: dates.today, endDate: dates.end };
  const teacherPath = `/api/teachers/${users.teacher}`;
  const readTeacher = async id => (await pool.query('SELECT * FROM school_users WHERE user_id=$1', [id])).rows[0];
  let createdTeacher;

  await t.test('teacher creation is authorized, hashed, duplicate-safe, and atomic with its audit', async () => {
    const body = { username: 'new-synthetic-teacher', displayName: 'Synthetic new teacher', password: 'Synthetic Teacher Password 123!', teacherDesignations: ['SUBJECT_TEACHER'] };
    assert.equal((await request('/api/teachers', { method: 'POST', body, token: tokens.department })).status, 403);
    faults.audit = true;
    try { assert.equal((await request('/api/teachers', { method: 'POST', body })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT 1 FROM school_users WHERE school_id=$1 AND username=$2', [f.schoolA, body.username])).rowCount, 0);
    const result = await request('/api/teachers', { method: 'POST', body });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    createdTeacher = result.body.teacher.userId;
    assert.equal(await verifyPassword(body.password, (await readTeacher(createdTeacher)).password_hash), true);
    assert.equal((await request('/api/teachers', { method: 'POST', body: { ...body, username: body.username.toUpperCase() } })).status, 409);
  });

  await t.test('each supplied teacher field is validated and deactivation revokes an existing session', async () => {
    const route = `/api/teachers/${createdTeacher}`;
    const before = await readTeacher(createdTeacher);
    for (const body of [{ active: true, displayName: '' }, { active: false, displayName: 'x'.repeat(161) }, { active: 'false', displayName: 'Valid name' }]) {
      assert.equal((await request(route, { method: 'PATCH', body })).status, 400);
    }
    assert.equal((await readTeacher(createdTeacher)).display_name, before.display_name);
    const token = createOpaqueToken();
    await pool.query("INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')", [hashToken(token), f.schoolA, createdTeacher]);
    assert.equal((await request('/api/periods', { token })).status, 200);
    faults.audit = true;
    try { assert.equal((await request(route, { method: 'PATCH', body: { active: false } })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await request('/api/periods', { token })).status, 200);
    assert.equal((await request(route, { method: 'PATCH', body: { active: false, displayName: 'Updated synthetic teacher' } })).status, 200);
    assert.equal((await request('/api/periods', { token })).status, 401);
    assert.equal((await readTeacher(createdTeacher)).teacher_status, 'INACTIVE');
    assert.equal((await request(`${route}/return`, { method: 'POST' })).status, 200);
    assert.equal((await request('/api/periods', { token })).status, 401, 'reactivation must not revive revoked credentials');
    assert.equal((await request(`/api/teachers/${users.foreignTeacher}`, { method: 'PATCH', body: { active: false } })).status, 404);
  });

  await t.test('period validation and audit failure preserve existing schedules', async () => {
    const body = { periodName: 'Synthetic new period', gradeLevel: 'Grade 8', section: 'C', subjectName: 'Math', startTime: '10:00', endTime: '11:00', graceMinutes: 5 };
    assert.equal((await request('/api/periods', { method: 'POST', body, token: tokens.adviserOnly })).status, 403);
    for (const bad of [{ endTime: '09:59' }, { startTime: '25:00' }, { graceMinutes: -1 }, { graceMinutes: 1.5 }]) {
      assert.equal((await request('/api/periods', { method: 'POST', body: { ...body, ...bad } })).status, 400);
    }
    const before = (await pool.query('SELECT COUNT(*)::int AS n FROM class_periods WHERE school_id=$1', [f.schoolA])).rows[0].n;
    faults.audit = true;
    try { assert.equal((await request('/api/periods', { method: 'POST', body })).status, 400); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM class_periods WHERE school_id=$1', [f.schoolA])).rows[0].n, before);
    const result = await request('/api/periods', { method: 'POST', body: { ...body, section: 'Admin section', startTime: '16:00', endTime: '17:00' } });
    assert.equal(result.status, 201);
    assert.equal(result.body.assignedToCreator, false);
  });

  await t.test('concurrent personal schedules cannot double-book a teacher or class', async () => {
    const body = { periodName: 'Concurrent synthetic period', gradeLevel: 'Grade 8', section: 'C', startTime: '10:00', endTime: '11:00' };
    const responses = await Promise.all(['C', 'D'].map(section => request('/api/periods', { method: 'POST', token: tokens.unassignedTeacher, body: { ...body, section } })));
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    const created = responses.find(r => r.status === 201).body.period;
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_assignments WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3', [f.schoolA, users.unassignedTeacher, created.periodId])).rowCount, 1);
  });

  await t.test('permanent assignment conflicts serialize while exact repeats remain safe', async () => {
    const periods = [await f.addPeriod({ section: 'C', start: '12:00', end: '13:00' }), await f.addPeriod({ section: 'D', start: '12:15', end: '13:15' })];
    const responses = await Promise.all(periods.map(id => request(`/api/periods/${id}/assignments`, { method: 'POST', body: { teacherUserId: users.unassignedTeacher } })));
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    const id = periods[responses.findIndex(r => r.status === 201)];
    const repeated = await request(`/api/periods/${id}/assignments`, { method: 'POST', body: { teacherUserId: users.unassignedTeacher } });
    assert.equal(repeated.status, 201);
    assert.equal(repeated.body.alreadyAssigned, true);
    assert.equal((await request(`/api/periods/${id}/assignments`, { method: 'POST', body: { teacherUserId: users.teacher } })).status, 409);
    assert.equal((await request(`/api/periods/${f.periods.foreign}/assignments`, { method: 'POST', body: { teacherUserId: users.teacher } })).status, 404);
    faults.audit = true;
    try { assert.equal((await request(`/api/periods/${id}/assignments/${users.unassignedTeacher}`, { method: 'DELETE' })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_assignments WHERE school_id=$1 AND period_id=$2', [f.schoolA, id])).rowCount, 1);
  });

  await t.test('leave is atomic, invalid dates are rejected, and permanent history is retained', async () => {
    assert.equal((await request(`${teacherPath}/leave`, { method: 'POST', body: { ...leave, startDate: '2026-02-30' } })).status, 400);
    assert.equal((await request(`${teacherPath}/leave`, { method: 'POST', body: leave, token: tokens.department })).status, 403);
    faults.audit = true;
    try { assert.equal((await request(`${teacherPath}/leave`, { method: 'POST', body: leave })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await readTeacher(users.teacher)).active, true);
    assert.equal((await request('/api/periods', { token: tokens.teacher })).status, 200);
    assert.equal((await request(`${teacherPath}/leave`, { method: 'POST', body: leave })).status, 200);
    assert.equal((await request('/api/periods', { token: tokens.teacher })).status, 401);
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_assignments WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3', [f.schoolA, users.teacher, f.periods.assigned])).rowCount, 1);
  });

  await t.test('substitute conflicts include permanent teaching even when no previous covers exist', async () => {
    const permanent = await f.addPeriod({ section: 'Other', start: '07:40', end: '08:20', teacher: users.unassignedTeacher });
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_substitutions WHERE school_id=$1', [f.schoolA])).rowCount, 0);
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: coverage })).status, 409);
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: { ...coverage, substituteTeacherUserId: users.adviserOnly } })).status, 400);
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: { ...coverage, substituteTeacherUserId: users.teacher.toUpperCase() } })).status, 400);
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: { ...coverage, endDate: dates.return } })).status, 400);
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: { ...coverage, substituteTeacherUserId: users.foreignTeacher } })).status, 400);
    await pool.query('DELETE FROM teacher_period_assignments WHERE school_id=$1 AND period_id=$2', [f.schoolA, permanent]);
    await pool.query('UPDATE class_periods SET active=FALSE WHERE school_id=$1 AND period_id=$2', [f.schoolA, permanent]);
  });

  await t.test('concurrent temporary coverage creates one cover; cancellation and return preserve its history', async () => {
    faults.audit = true;
    try { assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: coverage })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_substitutions WHERE school_id=$1', [f.schoolA])).rowCount, 0);
    const responses = await Promise.all([tokens.admin, tokens.department].map(token => request(`${teacherPath}/substitutions`, { method: 'POST', token, body: coverage })));
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    const id = responses.find(r => r.status === 201).body.substitution.substitutionId;
    assert.equal((await request(`/api/periods/${f.periods.assigned}/assignments/${users.teacher}`, { method: 'DELETE' })).status, 409);
    faults.audit = true;
    try { assert.equal((await request(`/api/teacher-substitutions/${id}`, { method: 'DELETE' })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT status FROM teacher_period_substitutions WHERE substitution_id=$1', [id])).rows[0].status, 'ACTIVE');
    assert.equal((await request(`/api/teacher-substitutions/${id}`, { method: 'DELETE', token: tokens.department })).status, 200);
    const replacement = await request(`${teacherPath}/substitutions`, { method: 'POST', body: coverage });
    assert.equal(replacement.status, 201);
    faults.audit = true;
    try { assert.equal((await request(`${teacherPath}/return`, { method: 'POST' })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await readTeacher(users.teacher)).teacher_status, 'ON_LEAVE');
    const returned = await request(`${teacherPath}/return`, { method: 'POST' });
    assert.equal(returned.status, 200);
    assert.equal(returned.body.endedTemporaryCovers, 1);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM teacher_period_substitutions WHERE school_id=$1 AND status='CANCELLED'", [f.schoolA])).rows[0].n, 2);
    assert.equal((await readTeacher(users.teacher)).teacher_status, 'ACTIVE');
  });

  await t.test('automatic returns cancel active covers and audit once without deleting assignments', async () => {
    await request(`${teacherPath}/leave`, { method: 'POST', body: leave });
    assert.equal((await request(`${teacherPath}/substitutions`, { method: 'POST', body: coverage })).status, 201);
    await pool.query('UPDATE school_users SET expected_return_date=$2::date WHERE user_id=$1', [users.teacher, dates.today]);
    await processDueTeacherReturns(pool);
    await processDueTeacherReturns(pool);
    assert.equal((await readTeacher(users.teacher)).active, true);
    assert.equal((await pool.query("SELECT 1 FROM teacher_period_substitutions WHERE school_id=$1 AND status='ACTIVE'", [f.schoolA])).rowCount, 0);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND action='SYSTEM_AUTO_RETURN_TEACHER'", [f.schoolA])).rows[0].n, 1);
    assert.equal((await pool.query('SELECT 1 FROM teacher_period_assignments WHERE school_id=$1 AND teacher_user_id=$2 AND period_id=$3', [f.schoolA, users.teacher, f.periods.assigned])).rowCount, 1);
  });
});
