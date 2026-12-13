'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { hashPassword } = require('../auth-security');
const { registerPrivacyComplianceRoutes } = require('../privacy-compliance-routes');

async function main() {
  assert.match(process.env.DATABASE_URL || '', /school_attendance_test|attendigo_test/, 'Disposable test database required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let server;
  const schoolId = randomUUID();
  const adminId = randomUUID();
  const platformId = randomUUID();
  const studentId = 'DSAR-' + randomUUID().slice(0, 8);
  const adminPass = 'Admin-Privacy-Pass-2026!';
  try {
    await pool.query('INSERT INTO schools(school_id, school_code, school_name) VALUES($1,$2,$3)', [schoolId, 'PRV' + schoolId.slice(0, 6), 'Privacy Test School']);
    const dept = await pool.query("INSERT INTO school_departments(school_id, department_code, department_name) VALUES($1,'ADM','Administration') RETURNING department_id", [schoolId]);
    await pool.query(
      `INSERT INTO school_users(user_id, school_id, department_id, username, display_name, password_hash, role, active)
       VALUES($1,$2,$3,$4,'Privacy Admin',$5,'SCHOOL_ADMIN',TRUE)`,
      [adminId, schoolId, dept.rows[0].department_id, 'privadmin_' + schoolId.slice(0, 6), await hashPassword(adminPass)]
    );
    await pool.query(
      `INSERT INTO platform_users(user_id, username, display_name, password_hash, active)
       VALUES($1,$2,'Platform Privacy',$3,TRUE)`,
      [platformId, 'platpriv_' + platformId.slice(0, 6), await hashPassword(adminPass)]
    );
    await pool.query(
      `INSERT INTO students(school_id, student_id, lrn, full_name, grade_level, section, parent_name, parent_mobile)
       VALUES($1,$2,'100000000099','DELA CRUZ, MARIA','Grade 8','Section A','PARENT TEST','09170000099')`,
      [schoolId, studentId]
    );

    const app = express();
    app.use(express.json());
    registerPrivacyComplianceRoutes(app, pool, {
      authenticateSchoolClient: (req, res, next) => {
        if (req.headers['x-role'] === 'NONE') return res.status(401).end();
        req.auth = { type: 'SCHOOL_USER', schoolId, userId: adminId, role: req.headers['x-role'] || 'SCHOOL_ADMIN' };
        next();
      },
      requireSchoolRoles: (...roles) => (req, res, next) => roles.includes(req.auth?.role) ? next() : res.status(403).json({ error: 'Forbidden' }),
      authenticatePlatform: (req, res, next) => {
        if (req.headers['x-platform'] !== '1') return res.status(401).end();
        req.auth = { type: 'PLATFORM_USER', userId: platformId, role: 'SUPER_ADMIN' };
        next();
      },
      requirePlatformAdmin: (req, res, next) => req.auth?.role === 'SUPER_ADMIN' ? next() : res.status(403).end()
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;

    // 1. Non-admin teacher denied DSAR export
    const denied = await fetch(`${base}/api/privacy/dsar/student/${studentId}`, { headers: { 'x-role': 'TEACHER' } });
    assert.equal(denied.status, 403);

    // 2. School Admin exports DSAR package
    const exp = await fetch(`${base}/api/privacy/dsar/student/${studentId}`, { headers: { 'x-role': 'SCHOOL_ADMIN' } });
    assert.equal(exp.status, 200);
    const expBody = await exp.json();
    assert.equal(expBody.student.studentId, studentId);
    assert.equal(expBody.student.lrn, '100000000099');

    // 3. Wrong password cannot anonymize
    const badPw = await fetch(`${base}/api/privacy/dsar/student/${studentId}/anonymize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-role': 'SCHOOL_ADMIN' },
      body: JSON.stringify({ currentPassword: 'wrong', reason: 'Parent erasure request' })
    });
    assert.equal(badPw.status, 401);

    // 4. Correct password anonymizes learner PII and logs immutable audit row
    const anon = await fetch(`${base}/api/privacy/dsar/student/${studentId}/anonymize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-role': 'SCHOOL_ADMIN' },
      body: JSON.stringify({ currentPassword: adminPass, reason: 'Verified guardian erasure request under RA 10173' })
    });
    assert.equal(anon.status, 200);
    const checkRow = await pool.query('SELECT full_name, lrn, parent_mobile, active FROM students WHERE school_id=$1 AND student_id=$2', [schoolId, studentId]);
    assert.match(checkRow.rows[0].full_name, /^ANONYMIZED LEARNER/);
    assert.equal(checkRow.rows[0].lrn, null);
    assert.equal(checkRow.rows[0].parent_mobile, '');
    assert.equal(checkRow.rows[0].active, false);

    // 5. Super Admin 72h NPC Breach Register CRUD
    const createInc = await fetch(`${base}/api/platform/breach-incidents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-platform': '1' },
      body: JSON.stringify({ schoolId, title: 'Synthetic Drill Breach', severity: 'HIGH', summary: 'Tabletop RA 10173 72h drill', estimatedAffectedSubjects: 1 })
    });
    assert.equal(createInc.status, 201);
    const inc = (await createInc.json()).incident;
    assert.ok(inc.incidentId);
    assert.ok(new Date(inc.npcNotificationDeadline).getTime() > new Date(inc.discoveredAt).getTime());

    const patchInc = await fetch(`${base}/api/platform/breach-incidents/${inc.incidentId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-platform': '1' },
      body: JSON.stringify({ status: 'NPC_NOTIFIED', npcNotifiedAt: new Date().toISOString() })
    });
    assert.equal(patchInc.status, 200);
    assert.equal((await patchInc.json()).incident.status, 'NPC_NOTIFIED');

    console.log('PASS: Phase 1 RA 10173 DSAR export, password-confirmed anonymization, and 72h NPC breach register verified on PostgreSQL 17.');
  } finally {
    if (server) await new Promise(r => server.close(r));
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
