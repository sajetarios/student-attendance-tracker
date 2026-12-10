'use strict';

// Run against a migrated disposable PostgreSQL database with TEST_DATABASE_URL.
// This suite never falls back to DATABASE_URL, resets a database, or truncates tables.
// Every row it creates belongs to freshly generated synthetic school identifiers.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { Pool } = require('pg');
const { hashPassword, hashToken, verifyPassword } = require('../auth-security');
const { registerAuthRoutes } = require('../auth-routes');
const { createAuthMiddleware } = require('../auth-middleware');
const { registerStudentRoutes } = require('../student-routes');
const { registerParentRoutes } = require('../parent-routes');

test('authentication, tenant isolation, password rotation, and audit atomicity on PostgreSQL', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for database verification'
}, async t => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 10 });
  const marker = crypto.randomUUID().replaceAll('-', '');
  const ids = Object.fromEntries(['schoolA', 'schoolB', 'adminA', 'adminB', 'parentA', 'parentB', 'teacher', 'platform', 'accountA', 'accountB'].map(key => [key, crypto.randomUUID()]));
  const schools = { a: `SECURITY-${marker}-A`, b: `SECURITY-${marker}-B` };
  const students = { a: `SEC-${marker}-A`, b: `SEC-${marker}-B`, extra: `SEC-${marker}-EXTRA` };
  const deviceA = `security-${marker}-a`, deviceB = `security-${marker}-b`;
  const password = 'Synthetic School Password 123!';
  const passwordHash = await hashPassword(password);
  let failAudit = false;
  let heldStudentSession;
  let observePasswordReset;
  // Fault injection affects only this app's transaction wrapper, never database
  // schema, permissions, or other suites sharing the disposable database.
  async function runQuery(target, ...args) {
    if (failAudit && /^\s*INSERT INTO audit_logs/i.test(args[0])) {
      throw Object.assign(new Error('injected audit write failure'), { code: 'XX000' });
    }
    if (heldStudentSession && /^\s*INSERT INTO student_sessions/i.test(args[0])) {
      const held = heldStudentSession;
      held.arrived();
      await held.resume;
    }
    if (observePasswordReset && /^\s*UPDATE student_accounts SET password_hash/i.test(args[0])) observePasswordReset(target.processID);
    return target.query(...args);
  }
  const appPool = {
    query: (...args) => runQuery(pool, ...args),
    connect: async () => {
      const client = await pool.connect();
      return {
        query: (...args) => runQuery(client, ...args),
        release: error => client.release(error)
      };
    }
  };

  t.after(async () => {
    try {
      const schoolIds = [ids.schoolA, ids.schoolB];
      // Delete only this test's fixture records, in foreign-key order.
      await pool.query('DELETE FROM audit_logs WHERE school_id=ANY($1::uuid[])', [schoolIds]);
      await pool.query('DELETE FROM parent_student_links WHERE school_id=ANY($1::uuid[])', [schoolIds]);
      await pool.query('DELETE FROM attendance_events WHERE school_id=ANY($1::uuid[])', [schoolIds]);
      await pool.query('DELETE FROM schools WHERE school_id=ANY($1::uuid[])', [schoolIds]);
      await pool.query('DELETE FROM platform_users WHERE user_id=$1', [ids.platform]);
    } finally { await pool.end(); }
  });

  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3),($4,$5,$6)',
    [ids.schoolA, schools.a, 'Synthetic school A', ids.schoolB, schools.b, 'Synthetic school B']);
  for (const [id, school, username, role] of [
    [ids.adminA, ids.schoolA, 'admin', 'SCHOOL_ADMIN'], [ids.adminB, ids.schoolB, 'admin', 'SCHOOL_ADMIN'],
    [ids.parentA, ids.schoolA, 'parent', 'PARENT'], [ids.parentB, ids.schoolB, 'parent', 'PARENT'],
    [ids.teacher, ids.schoolA, 'teacher', 'TEACHER']
  ]) {
    await pool.query('INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role,teacher_designations) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, school, username, `Synthetic ${role}`, passwordHash, role, role === 'TEACHER' ? ['SUBJECT_TEACHER'] : []]);
  }
  await pool.query('INSERT INTO platform_users(user_id,username,display_name,password_hash) VALUES($1,$2,$3,$4)',
    [ids.platform, `security-${marker}`, 'Synthetic platform administrator', passwordHash]);
  for (const [student, school] of [[students.a, ids.schoolA], [students.b, ids.schoolB], [students.extra, ids.schoolA]]) {
    await pool.query('INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile) VALUES($1,$2,$3,$4,$5,$6)',
      [school, student, 'Synthetic Learner', 'Grade 7', 'Synthetic section', '09123456789']);
  }
  for (const [id, school, student] of [[ids.accountA, ids.schoolA, students.a], [ids.accountB, ids.schoolB, students.b]]) {
    await pool.query('INSERT INTO student_accounts(student_account_id,school_id,student_id,username,password_hash,must_change_password) VALUES($1,$2,$3,$4,$5,TRUE)',
      [id, school, student, 'learner', passwordHash]);
  }
  for (const [school, parent, student] of [[ids.schoolA, ids.parentA, students.a], [ids.schoolB, ids.parentB, students.b]]) {
    await pool.query("INSERT INTO parent_student_links(school_id,parent_user_id,student_id,relationship,status) VALUES($1,$2,$3,'Guardian','APPROVED')", [school, parent, student]);
  }
  for (const [school, device, student] of [[ids.schoolA, deviceA, students.a], [ids.schoolB, deviceB, students.b]]) {
    await pool.query("INSERT INTO attendance_devices(school_id,device_id,device_name,entrance_name) VALUES($1,$2,'Synthetic device','Synthetic entrance')", [school, device]);
    await pool.query("INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date) VALUES($1,$2,$3,$4,'SCHOOL','TIME_IN','2026-01-15T00:00:00Z','2026-01-15')",
      [crypto.randomUUID(), school, device, student]);
  }

  const app = express();
  app.use(express.json());
  const auth = createAuthMiddleware(appPool);
  registerAuthRoutes(app, appPool);
  registerStudentRoutes(app, appPool, { ...auth, requireSchoolAdmin: auth.requireSchoolRoles('SCHOOL_ADMIN') });
  registerParentRoutes(app, appPool, auth);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { method = 'GET', token, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async function login(kind = 'school', schoolCode = schools.a, username = 'admin', secret = password) {
    return request(`/api/auth/${kind}/login`, { method: 'POST', body: { schoolCode, username, password: secret } });
  }

  await t.test('bad student passwords increment the correct account and lock after five attempts', async () => {
    for (let i = 1; i <= 5; i++) {
      const result = await login('student', schools.a, 'learner', 'incorrect password');
      assert.equal(result.status, 401, JSON.stringify(result.body));
      const stored = await pool.query('SELECT failed_login_attempts FROM student_accounts WHERE student_account_id=$1', [ids.accountA]);
      assert.equal(stored.rows[0].failed_login_attempts, i);
    }
    assert.equal((await login('student', schools.a, 'learner')).status, 423);
    const sessions = await pool.query('SELECT COUNT(*)::int AS n FROM student_sessions WHERE student_account_id=$1', [ids.accountA]);
    assert.equal(sessions.rows[0].n, 0);
    const other = await pool.query('SELECT failed_login_attempts FROM student_accounts WHERE student_account_id=$1', [ids.accountB]);
    assert.equal(other.rows[0].failed_login_attempts, 0);
  });

  await t.test('expired lockouts allow a fresh attempt budget and successful login resets it', async () => {
    await pool.query("UPDATE student_accounts SET locked_until=NOW()-INTERVAL '1 second' WHERE student_account_id=$1", [ids.accountA]);
    assert.equal((await login('student', schools.a, 'learner', 'incorrect password')).status, 401);
    const result = await pool.query('SELECT failed_login_attempts,locked_until FROM student_accounts WHERE student_account_id=$1', [ids.accountA]);
    assert.equal(result.rows[0].failed_login_attempts, 1);
    assert.equal(result.rows[0].locked_until, null);
    assert.equal((await login('student', schools.a, 'learner')).status, 200);
    assert.equal((await pool.query('SELECT failed_login_attempts FROM student_accounts WHERE student_account_id=$1', [ids.accountA])).rows[0].failed_login_attempts, 0);
  });

  await t.test('concurrent bad passwords cannot race past account lockout', async () => {
    const attempts = await Promise.all(Array.from({ length: 7 }, () => login('student', schools.a, 'learner', 'incorrect password')));
    assert.equal(attempts.filter(r => r.status === 401).length, 5);
    assert.equal(attempts.filter(r => r.status === 423).length, 2);
    await pool.query('UPDATE student_accounts SET failed_login_attempts=0,locked_until=NULL WHERE student_account_id=$1', [ids.accountA]);
  });

  const admin = (await login()).body.accessToken;
  const parent = (await login('school', schools.a, 'parent')).body.accessToken;
  const teacher = (await login('school', schools.a, 'teacher')).body.accessToken;
  const studentOne = (await login('student', schools.a, 'learner')).body.accessToken;
  const studentTwo = (await login('student', schools.a, 'learner')).body.accessToken;
  const platform = (await login('platform', undefined, `security-${marker}`)).body.accessToken;
  assert.ok(admin && parent && teacher && studentOne && studentTwo && platform, 'fixture logins must succeed');

  await t.test('school and platform login failures use their own account counters', async () => {
    assert.equal((await login('school', schools.a, 'teacher', 'incorrect password')).status, 401);
    assert.equal((await pool.query('SELECT failed_login_attempts FROM school_users WHERE user_id=$1', [ids.teacher])).rows[0].failed_login_attempts, 1);
    assert.equal((await login('platform', undefined, `security-${marker}`, 'incorrect password')).status, 401);
    assert.equal((await pool.query('SELECT failed_login_attempts FROM platform_users WHERE user_id=$1', [ids.platform])).rows[0].failed_login_attempts, 1);
  });

  await t.test('authentication keeps platform, school, student, and parent permissions separated', async () => {
    assert.equal((await request('/api/auth/me', { token: platform })).body.user.role, 'SUPER_ADMIN');
    for (const token of [studentOne, teacher, parent, platform]) {
      const denied = await request(`/api/students/${students.extra}/account`, { method: 'POST', token, body: { password } });
      assert.ok([401, 403].includes(denied.status), JSON.stringify(denied));
    }
    const profile = await request('/api/student/profile', { token: studentOne });
    assert.equal(profile.status, 200);
    assert.equal(profile.body.student.studentId, students.a);
    assert.equal((await request('/api/student/attendance', { token: studentOne })).status, 428);
    assert.equal((await request('/api/student/profile', { token: admin })).status, 403);
    assert.equal((await login('school', schools.a, "' OR 1=1 --")).status, 401);
  });

  await t.test('parent histories require an approved relationship in the authenticated school', async () => {
    const linked = await request(`/api/parent/children/${students.a}/attendance`, { token: parent });
    assert.equal(linked.status, 200);
    assert.equal(linked.body.attendance.length, 1);
    for (const student of [students.b, students.extra]) {
      assert.equal((await request(`/api/parent/children/${student}/attendance`, { token: parent })).status, 404);
    }
    const crossSchoolLink = await request(`/api/parents/${ids.parentB}/links`, { method: 'POST', token: admin, body: { studentId: students.a, relationship: 'Guardian' } });
    assert.equal(crossSchoolLink.status, 404);
    const crossSchoolReset = await request(`/api/students/${students.b}/account/password`, { method: 'PUT', token: admin, body: { password: 'A Different Password 123!' } });
    assert.equal(crossSchoolReset.status, 404);
  });

  await t.test('initial passwords cannot be reused to unlock attendance and rotating revokes other sessions', async () => {
    const same = await request('/api/student/change-password', { method: 'POST', token: studentOne, body: { currentPassword: password, newPassword: password } });
    assert.equal(same.status, 400);
    const changed = await request('/api/student/change-password', { method: 'POST', token: studentOne, body: { currentPassword: password, newPassword: 'New Private School Password 456!' } });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await request('/api/student/attendance', { token: studentOne })).status, 200);
    assert.equal((await request('/api/auth/me', { token: studentTwo })).status, 401);
    const me = await request('/api/auth/me', { token: studentOne });
    assert.equal(me.body.user.mustChangePassword, false);
    const audit = await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND entity_id=$2 AND action='STUDENT_CHANGE_PASSWORD'", [ids.schoolA, ids.accountA]);
    assert.equal(audit.rows[0].n, 1);
  });

  await t.test('audit failure rolls back student password reset and leaves existing sessions usable', async () => {
    const before = (await pool.query('SELECT password_hash,must_change_password FROM student_accounts WHERE student_account_id=$1', [ids.accountA])).rows[0];
    failAudit = true;
    try {
      const reset = await request(`/api/students/${students.a}/account/password`, { method: 'PUT', token: admin, body: { password: 'Replacement School Password 789!' } });
      assert.equal(reset.status, 500);
    } finally { failAudit = false; }
    const after = (await pool.query('SELECT password_hash,must_change_password FROM student_accounts WHERE student_account_id=$1', [ids.accountA])).rows[0];
    assert.deepEqual(after, before);
    assert.equal((await request('/api/auth/me', { token: studentOne })).status, 200);
  });

  await t.test('successful administrator reset revokes all sessions and reinstates first-password change', async () => {
    const reset = await request(`/api/students/${students.a}/account/password`, { method: 'PUT', token: admin, body: { password: 'Replacement School Password 789!' } });
    assert.equal(reset.status, 200);
    assert.equal((await request('/api/auth/me', { token: studentOne })).status, 401);
    const relogin = await login('student', schools.a, 'learner', 'Replacement School Password 789!');
    assert.equal(relogin.status, 200);
    assert.equal(relogin.body.user.mustChangePassword, true);
    const stored = await pool.query('SELECT password_hash FROM student_accounts WHERE student_account_id=$1', [ids.accountA]);
    assert.equal(await verifyPassword('Replacement School Password 789!', stored.rows[0].password_hash), true);
    const tokenRows = await pool.query('SELECT token_hash FROM student_sessions WHERE student_account_id=$1 AND revoked_at IS NULL', [ids.accountA]);
    assert.ok(tokenRows.rows.some(r => r.token_hash === hashToken(relogin.body.accessToken)));
    assert.ok(tokenRows.rows.every(r => r.token_hash !== relogin.body.accessToken));
  });

  await t.test('account creation and parent link changes roll back when their audit write fails', async () => {
    failAudit = true;
    try {
      const created = await request(`/api/students/${students.extra}/account`, { method: 'POST', token: admin, body: { username: 'extra', password } });
      assert.equal(created.status, 500);
      assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM student_accounts WHERE school_id=$1 AND student_id=$2', [ids.schoolA, students.extra])).rows[0].n, 0);
      const linked = await request(`/api/parents/${ids.parentA}/links`, { method: 'POST', token: admin, body: { studentId: students.extra, relationship: 'Guardian' } });
      assert.equal(linked.status, 500);
      assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM parent_student_links WHERE school_id=$1 AND student_id=$2', [ids.schoolA, students.extra])).rows[0].n, 0);
      const revoked = await request(`/api/parents/${ids.parentA}/links/${students.a}`, { method: 'DELETE', token: admin });
      assert.equal(revoked.status, 500);
      assert.equal((await request(`/api/parent/children/${students.a}/attendance`, { token: parent })).status, 200);
    } finally { failAudit = false; }
  });

  await t.test('a reset racing with successful login revokes the session issued with the previous password', { timeout: 10000 }, async () => {
    let resume;
    let arrived;
    const reachedInsertion = new Promise(resolve => { arrived = resolve; });
    heldStudentSession = { arrived, resume: new Promise(resolve => { resume = resolve; }) };
    const signingIn = login('student', schools.a, 'learner', 'Replacement School Password 789!');
    try {
      await Promise.race([
        reachedInsertion,
        signingIn.then(result => { throw new Error(`Login completed before the session-write barrier: ${result.status}`); })
      ]);
      let resetBackend;
      const resetStarted = new Promise(resolve => { observePasswordReset = pid => { resetBackend = pid; resolve(); }; });
      const resetting = request(`/api/students/${students.a}/account/password`, {
        method: 'PUT', token: admin, body: { password: 'Race Reset School Password 901!' }
      });
      await resetStarted;
      await Promise.race([
        (async () => {
          for (let attempt = 0; attempt < 100; attempt++) {
            const locks = await pool.query('SELECT pg_blocking_pids($1) AS blockers', [resetBackend]);
            if (locks.rows[0].blockers.length) return;
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          assert.fail('Password reset did not wait for the in-progress login');
        })(),
        resetting.then(result => { throw new Error(`Reset bypassed the in-progress login: ${result.status}`); })
      ]);
      resume();
      const [signedIn, reset] = await Promise.all([signingIn, resetting]);
      assert.equal(signedIn.status, 200);
      assert.equal(reset.status, 200);
      assert.equal((await request('/api/auth/me', { token: signedIn.body.accessToken })).status, 401);
      assert.equal((await login('student', schools.a, 'learner', 'Replacement School Password 789!')).status, 401);
      assert.equal((await login('student', schools.a, 'learner', 'Race Reset School Password 901!')).status, 200);
    } finally {
      heldStudentSession = null;
      observePasswordReset = null;
      resume();
    }
  });

  await t.test('student account creation succeeds once and stores a password hash with its audit', async () => {
    const created = await request(`/api/students/${students.extra}/account`, { method: 'POST', token: admin, body: { username: 'extra', password } });
    assert.equal(created.status, 201);
    assert.equal(created.body.account.mustChangePassword, true);
    const stored = await pool.query('SELECT password_hash FROM student_accounts WHERE school_id=$1 AND student_id=$2', [ids.schoolA, students.extra]);
    assert.equal(await verifyPassword(password, stored.rows[0].password_hash), true);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND entity_id=$2 AND action='SCHOOL_ADMIN_CREATE_STUDENT_LOGIN'", [ids.schoolA, created.body.account.studentAccountId])).rows[0].n, 1);
    const duplicate = await request(`/api/students/${students.extra}/account`, { method: 'POST', token: admin, body: { username: 'extra', password } });
    assert.equal(duplicate.status, 409);
  });

  await t.test('public parent registration remains inactive until authorized school approval', async () => {
    const body = {
      schoolCode: schools.a, username: 'new-parent', displayName: 'Synthetic new guardian',
      mobile: '09123456789', password, studentId: students.extra, relationship: 'Guardian'
    };
    const registered = await request('/api/parents/register', { method: 'POST', body });
    assert.equal(registered.status, 201);
    assert.equal((await login('school', schools.a, 'new-parent')).status, 401);
    const account = (await pool.query("SELECT user_id,active FROM school_users WHERE school_id=$1 AND username='new-parent'", [ids.schoolA])).rows[0];
    assert.equal(account.active, false);
    assert.equal((await request(`/api/parents/${account.user_id}/approve`, { method: 'POST', token: teacher })).status, 403);
    assert.equal((await request(`/api/parents/${account.user_id}/approve`, { method: 'POST', token: admin })).status, 200);
    const signedIn = await login('school', schools.a, 'new-parent');
    assert.equal(signedIn.status, 200);
    const children = await request('/api/parent/children', { token: signedIn.body.accessToken });
    assert.deepEqual(children.body.children.map(child => child.studentId), [students.extra]);
  });

  await t.test('revoked links and disabled schools immediately deny existing sessions', async () => {
    const revoke = await request(`/api/parents/${ids.parentA}/links/${students.a}`, { method: 'DELETE', token: admin });
    assert.equal(revoke.status, 200);
    assert.equal((await request(`/api/parent/children/${students.a}/attendance`, { token: parent })).status, 404);
    await pool.query('UPDATE schools SET active=FALSE WHERE school_id=$1', [ids.schoolA]);
    assert.equal((await request('/api/auth/me', { token: admin })).status, 401);
    assert.equal((await request('/api/parent/children', { token: parent })).status, 401);
    await pool.query('UPDATE schools SET active=TRUE WHERE school_id=$1', [ids.schoolA]);
    assert.equal((await request('/api/auth/logout', { method: 'POST', token: admin })).status, 204);
    assert.equal((await request('/api/auth/me', { token: admin })).status, 401);
  });
});
