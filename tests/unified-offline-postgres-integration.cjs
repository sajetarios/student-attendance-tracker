'use strict';
// Disposable PostgreSQL integration, security, and synthetic reconnect load test
// for the Attendigo Unified Offline-First Attendance and Synchronization Enhancement.
// Never points at production or staging school data.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createOpaqueToken, hashToken } = require('../auth-security');
const { createAuthMiddleware } = require('../auth-middleware');
const { registerAuthRoutes } = require('../auth-routes');
const { registerGateOfflineRoutes } = require('../gate-offline-routes');
const { registerOfflineSyncRoutes, manilaDate } = require('../offline-sync-routes');
const { registerClassQrRoutes } = require('../class-qr-routes');
const { registerFlexibleScheduleRoutes } = require('../flexible-schedule-routes');
const { registerSchedulingConfigRoutes } = require('../scheduling-config-routes');
const { registerManualAttendanceRoutes } = require('../manual-attendance-routes');
const { registerClassFinalizationRoutes } = require('../class-finalization-routes');
const registerSf2Routes = require('../sf2-routes');
const { verifyOfflineLease } = require('../offline-authorization-lease');

function base64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function signDeviceToken({ grantPayload, devicePrivateKey, now = Date.now() }) {
  const tokenClaims = {
    v: 1,
    aud: 'attendigo:offline-class-qr-token:v1',
    grantHash: crypto.createHash('sha256').update(grantPayload).digest('base64url'),
    nonce: crypto.randomBytes(18).toString('base64url'),
    issuedAt: now,
    expiresAt: now + 120000
  };
  const tokenPayload = base64url(JSON.stringify(tokenClaims));
  const tokenSignature = crypto.sign('sha256', Buffer.from(tokenPayload), {
    key: devicePrivateKey, dsaEncoding: 'ieee-p1363'
  }).toString('base64url');
  return { tokenPayload, tokenSignature, tokenClaims };
}

async function main() {
  const url = process.env.DATABASE_URL;
  assert.ok(url && new URL(url).pathname === '/school_attendance_test' && ['localhost','127.0.0.1'].includes(new URL(url).hostname),
    'Refusing offline integration test outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const prevSigningKey = process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
  process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

  const poolMax = Number(process.env.ATTENDIGO_RECONNECT_TEST_POOL_MAX || 12);
  assert.ok(Number.isInteger(poolMax) && poolMax > 0, 'Provide a positive pool size');
  const maxP95Ms = Number(process.env.ATTENDIGO_RECONNECT_MAX_P95_MS || 0);
  assert.ok(Number.isFinite(maxP95Ms) && maxP95Ms >= 0, 'Provide a nonnegative reconnect latency budget');
  const pool = new Pool({ connectionString: url, max: poolMax, connectionTimeoutMillis: 5000 });
  let server;
  try {
    const tag = crypto.randomBytes(5).toString('hex');
    const today = manilaDate();
    const weekday = new Date(today + 'T00:00:00Z').getUTCDay();

    async function createSchool(prefix) {
      const schoolId = (await pool.query(
        'INSERT INTO schools(school_code, school_name) VALUES($1,$2) RETURNING school_id',
        ['UOF_' + prefix + '_' + tag, 'Unified Offline Synthetic School ' + prefix]
      )).rows[0].school_id;
      const departmentId = (await pool.query(
        'INSERT INTO school_departments(school_id, department_code, department_name) VALUES($1,$2,$3) RETURNING department_id',
        [schoolId, 'MATH', 'Mathematics Department']
      )).rows[0].department_id;
      const schoolYearId = (await pool.query(
        "INSERT INTO school_years(school_id, school_year_label, start_date, end_date, status) VALUES($1,$2,$3::date,$4::date,'ACTIVE') RETURNING school_year_id",
        [schoolId, '2026-2027-' + tag, '2026-06-01', '2027-05-31']
      )).rows[0].school_year_id;
      return { schoolId, departmentId, schoolYearId };
    }

    async function createStaff(tenant, role, username) {
      const qrToken = crypto.randomUUID();
      const userId = (await pool.query(
        `INSERT INTO school_users(school_id, department_id, username, display_name, password_hash, role, teacher_designations, teacher_qr_token)
         VALUES($1,$2,$3,$4,'synthetic-test-no-login',$5,
           CASE WHEN $5='TEACHER' THEN ARRAY['SUBJECT_TEACHER','CLASS_ADVISER']::text[] ELSE ARRAY[]::text[] END, $6)
         RETURNING user_id`,
        [tenant.schoolId, tenant.departmentId, username + tag, username + ' Display', role, qrToken]
      )).rows[0].user_id;
      const token = createOpaqueToken();
      await pool.query(
        "INSERT INTO user_sessions(token_hash, principal_type, school_id, school_user_id, expires_at) VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '2 hours')",
        [hashToken(token), tenant.schoolId, userId]
      );
      return { userId, token, qrToken, role };
    }

    async function createStudent(tenant, code, gradeLevel = 8, section = 'Narwhal') {
      const studentId = 'STU-' + code + '-' + tag;
      const qrToken = crypto.randomUUID();
      await pool.query(
        "INSERT INTO students(student_id, school_id, full_name, grade_level, section, parent_mobile, qr_token, active) VALUES($1,$2,$3,$4,$5,'09000000000',$6,TRUE)",
        [studentId, tenant.schoolId, 'Learner ' + code, gradeLevel, section, qrToken]
      );
      await pool.query(
        "INSERT INTO student_enrollments(school_id, school_year_id, student_id, grade_level, section, enrollment_date, enrollment_status) VALUES($1,$2,$3,$4,$5,CURRENT_DATE,'ENROLLED')",
        [tenant.schoolId, tenant.schoolYearId, studentId, gradeLevel, section]
      );
      const studentAccountId = (await pool.query(
        "INSERT INTO student_accounts(school_id, student_id, username, password_hash, must_change_password, active) VALUES($1,$2,$3,'synthetic-test-no-login',FALSE,TRUE) RETURNING student_account_id",
        [tenant.schoolId, studentId, 'stu_' + code + '_' + tag]
      )).rows[0].student_account_id;
      const token = createOpaqueToken();
      await pool.query(
        "INSERT INTO student_sessions(token_hash, school_id, student_account_id, expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '2 hours')",
        [hashToken(token), tenant.schoolId, studentAccountId]
      );
      return { studentId, studentAccountId, token, qrToken, role: 'STUDENT' };
    }

    const schoolA = await createSchool('A');
    const schoolB = await createSchool('B');

    const roles = {
      SCHOOL_ADMIN: await createStaff(schoolA, 'SCHOOL_ADMIN', 'uof_admin_'),
      DEPARTMENT_HEAD: await createStaff(schoolA, 'DEPARTMENT_HEAD', 'uof_dh_'),
      PRINCIPAL: await createStaff(schoolA, 'PRINCIPAL', 'uof_principal_'),
      TEACHER: await createStaff(schoolA, 'TEACHER', 'uof_teacher_'),
      GATE_KEEPER: await createStaff(schoolA, 'GATE_KEEPER', 'uof_gate_'),
      PARENT: await createStaff(schoolA, 'PARENT', 'uof_parent_'),
      STUDENT: await createStudent(schoolA, 'A1', 8, 'Narwhal')
    };
    const student2 = await createStudent(schoolA, 'A2', 8, 'Narwhal');
    const otherSchoolStudent = await createStudent(schoolB, 'B1', 8, 'Narwhal');

    await pool.query(
      "INSERT INTO parent_student_links(school_id, parent_user_id, student_id, relationship, status) VALUES($1,$2,$3,'Guardian','APPROVED')",
      [schoolA.schoolId, roles.PARENT.userId, roles.STUDENT.studentId]
    );

    // Create a Super Admin session to verify exclusion from offline leases/snapshots
    const platformUserId = (await pool.query(
      "INSERT INTO platform_users(username, display_name, password_hash, active) VALUES($1,'Platform Test','synthetic-test-no-login',TRUE) RETURNING user_id",
      ['uof_super_' + tag]
    )).rows[0].user_id;
    const superToken = createOpaqueToken();
    await pool.query(
      "INSERT INTO user_sessions(token_hash, principal_type, platform_user_id, expires_at) VALUES($1,'PLATFORM',$2,NOW()+INTERVAL '1 hour')",
      [hashToken(superToken), platformUserId]
    );

    // Create an active class period spanning the full Manila day so offline QR grant test is deterministic at any hour
    const periodId = (await pool.query(
      `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
       VALUES($1,$2,'Period 1','Mathematics',8,'Narwhal','00:01','23:59',TRUE) RETURNING period_id`,
      [schoolA.schoolId, schoolA.departmentId]
    )).rows[0].period_id;
    await pool.query(
      'INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)',
      [schoolA.schoolId, periodId, weekday]
    );
    await pool.query(
      'INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)',
      [schoolA.schoolId, periodId, roles.TEACHER.userId]
    );

    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware(pool);
    registerAuthRoutes(app, pool);
    registerGateOfflineRoutes(app, pool, auth);
    registerOfflineSyncRoutes(app, pool, auth);
    registerClassQrRoutes(app, pool, auth);
    registerFlexibleScheduleRoutes(app, pool, auth);
    registerSchedulingConfigRoutes(app, pool, auth);
    registerManualAttendanceRoutes(app, pool, auth);
    registerClassFinalizationRoutes(app, pool, auth);
    registerSf2Routes(app, pool, {
      ...auth, requireSchoolUser: auth.requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER')
    });

    server = await new Promise((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (path, { method = 'GET', token, body, headers = {} } = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {}
      return { status: res.status, headers: res.headers, json };
    };

    const admin = roles.SCHOOL_ADMIN.token;
    const otherAdmin = (await createStaff(schoolB,'SCHOOL_ADMIN','uof_admin_b_')).token;
    const templates = '/api/scheduling-config/templates';
    const block = {label:'First block',startTime:'09:00',endTime:'10:00',blockType:'CLASS'};
    assert.equal((await call(templates)).status,401);
    for (const role of ['TEACHER','DEPARTMENT_HEAD','GATE_KEEPER','PARENT','PRINCIPAL']) {
      assert.equal((await call(templates,{method:'POST',token:roles[role].token,body:{name:'Blocked',periods:[block]}})).status,403,role);
    }
    assert.equal((await call(templates,{method:'POST',token:admin,body:{name:'Overlap',periods:[block,block]}})).status,400);
    const template = await call(templates,{method:'POST',token:admin,body:{name:'Admin bell times',periods:[block]}});
    assert.equal(template.status,201);
    const templateId = template.json.template.templateId;
    assert.ok((await call(templates,{token:admin})).json.templates.some(item=>item.templateId===templateId));
    assert.ok(!(await call(templates,{token:otherAdmin})).json.templates.some(item=>item.templateId===templateId));
    assert.equal((await call(`${templates}/${templateId}/archive`,{method:'PATCH',token:otherAdmin})).status,404);
    const future = new Date(Date.parse(today) + 21 * 86400000).toISOString().slice(0,10);
    const exceptionUrl = '/api/scheduling-config/calendar-exceptions';
    const exception = {date:future,title:'Selected class day',type:'SPECIAL_CLASS',periodIds:[periodId]};
    assert.equal((await call(exceptionUrl,{method:'POST',token:otherAdmin,body:exception})).status,400);
    assert.equal((await call(exceptionUrl,{method:'POST',token:admin,body:exception})).status,201);
    const weekly = '/api/schedule-adjustments?from='+future+'&to='+future;
    assert.deepEqual((await call(weekly,{token:admin})).json.calendarExceptions[0].periodIds,[periodId]);
    assert.deepEqual((await call(weekly,{token:otherAdmin})).json.calendarExceptions,[]);
    assert.deepEqual((await call(weekly,{token:roles.TEACHER.token})).json.calendarExceptions,[]);
    console.log('School timetable role and tenant isolation passed');

    // 1. Reachability probe reports signing key configuration status without exposing key material
    const reach = await call('/api/offline/reachability');
    assert.equal(reach.status, 200);
    assert.equal(reach.json.ok, true);
    assert.equal(reach.json.dbAvailable, true);
    assert.equal(reach.json.offlineSigningConfigured, true);
    assert.equal(JSON.stringify(reach.json).includes(process.env.ATTENDIGO_OFFLINE_SIGNING_KEY.slice(0, 12)), false);

    // Temporarily verify unset/invalid key reports offlineSigningConfigured=false safely
    const validKey = process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    const reachUnset = await call('/api/offline/reachability');
    assert.equal(reachUnset.status, 200);
    assert.equal(reachUnset.json.offlineSigningConfigured, false);
    process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = 'not-a-valid-pkcs8-key';
    const reachInvalid = await call('/api/offline/reachability');
    assert.equal(reachInvalid.status, 200);
    assert.equal(reachInvalid.json.offlineSigningConfigured, false);
    process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = validKey;

    // 2. Super Admin excluded from offline authorization & snapshots
    assert.equal((await call('/api/auth/offline-context', { token: superToken })).status, 403);
    assert.ok([401, 403].includes((await call('/api/offline/snapshot', { token: superToken })).status));

    const publishedAt = '2026-01-01T00:00:00.123Z';
    await pool.query(
      `INSERT INTO school_memoranda(school_id,published_by,title,category,audience,published_at)
       VALUES($1,$2,'Shared school notice','GENERAL','ALL_USERS',$3::timestamptz),
             ($1,$2,'Staff-only school notice','GENERAL','SCHOOL_STAFF',$3::timestamptz)`,
      [schoolA.schoolId, roles.SCHOOL_ADMIN.userId, publishedAt]
    );

    // 3. All 7 school roles issue verified leases and receive role-scoped snapshots + ETag 304
    const deviceKeys = {};
    for (const [role, acct] of Object.entries(roles)) {
      const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const pubJwk = pair.publicKey.export({ format: 'jwk' });
      deviceKeys[role] = { privateKey: pair.privateKey, publicKey: { crv: pubJwk.crv, kty: pubJwk.kty, x: pubJwk.x, y: pubJwk.y } };

      const ctxRes = await call('/api/auth/offline-context', { token: acct.token });
      assert.equal(ctxRes.status, 200, role + ' offline-context');
      assert.equal(ctxRes.json.expected.role, role);

      const leaseRes = await call('/api/auth/offline-lease', {
        method: 'POST', token: acct.token, body: { devicePublicKey: deviceKeys[role].publicKey }
      });
      assert.equal(leaseRes.status, 200, role + ' offline-lease');
      const verified = verifyOfflineLease({
        lease: leaseRes.json,
        trustedIssuer: ctxRes.json.trustedIssuer,
        expected: ctxRes.json.expected,
        devicePublicKey: deviceKeys[role].publicKey,
        now: Date.now(),
        lastObservedAt: ctxRes.json.serverTime
      });
      assert.ok(verified && verified.role === role, role + ' lease signature valid');

      const snap1 = await call('/api/offline/snapshot', { token: acct.token });
      assert.equal(snap1.status, 200, role + ' snapshot');
      assert.equal(snap1.json.role, role);
      assert.equal(snap1.json.data.calendarException, null);
      assert.deepEqual(snap1.json.data.operatingDays, []);
      const memoranda = snap1.json.data.activeMemoranda;
      assert.deepEqual(memoranda.map(memo => memo.audience).sort(),
        ['STUDENT', 'PARENT'].includes(role) ? ['ALL_USERS'] : ['ALL_USERS', 'SCHOOL_STAFF']);
      assert.ok(memoranda.every(memo => memo.publishedAt === publishedAt && !('content' in memo)));
      assert.ok(snap1.json.etag);
      const snap2 = await call('/api/offline/snapshot', {
        token: acct.token, headers: { 'If-None-Match': snap1.json.etag }
      });
      assert.equal(snap2.status, 304, role + ' unchanged snapshot must return 304');
    }

    // A different school has its own calendar projection and ordered operating days.
    await pool.query(
      "INSERT INTO school_calendar_exceptions(school_id,calendar_date,exception_type,title,dismissal_time) VALUES($1,$2,'SHORTENED_DAY','School B assembly','12:00')",
      [schoolB.schoolId, today]
    );
    await pool.query(
      'INSERT INTO school_operating_days(school_id,weekday,is_operating_day) VALUES($1,5,TRUE),($1,0,FALSE)',
      [schoolB.schoolId]
    );
    const otherSnapshot = await call('/api/offline/snapshot', { token: otherSchoolStudent.token });
    assert.equal(otherSnapshot.status, 200);
    assert.deepEqual(otherSnapshot.json.data.calendarException, {
      type: 'SHORTENED_DAY', title: 'School B assembly', dismissalTime: '12:00',
      resumptionTime: null, suspensionTime: null, periodIds: []
    });
    assert.deepEqual(otherSnapshot.json.data.operatingDays, [
      { weekday: 0, isOperatingDay: false }, { weekday: 5, isOperatingDay: true }
    ]);
    assert.deepEqual(otherSnapshot.json.data.activeMemoranda, [], 'school notices stay scoped to the current tenant');

    // 4. Teacher bounded offline Class QR grant + Student offline check-in + idempotency + finalized barrier
    const grantRes = await call('/api/class-qr/offline-grant', {
      method: 'POST',
      token: roles.TEACHER.token,
      body: { periodId, schoolDate: today, devicePublicKey: deviceKeys.TEACHER.publicKey }
    });
    assert.equal(grantRes.status, 200, 'teacher offline QR grant');
    const signed1 = signDeviceToken({ grantPayload: grantRes.json.payload, devicePrivateKey: deviceKeys.TEACHER.privateKey });

    const op1 = crypto.randomUUID();
    const initialRequest = {
      method: 'POST',
      token: roles.STUDENT.token,
      body: {
        operationId: op1,
        grantPayload: grantRes.json.payload,
        grantSignature: grantRes.json.signature,
        tokenPayload: signed1.tokenPayload,
        tokenSignature: signed1.tokenSignature,
        capturedAtDevice: new Date().toISOString(),
        expectedStudentAccountId: roles.STUDENT.studentAccountId,
        expectedSchoolId: schoolA.schoolId
      }
    };
    const firstSubmissions = await Promise.all([
      call('/api/class-qr/offline-check-in', initialRequest),
      call('/api/class-qr/offline-check-in', initialRequest)
    ]);
    assert.deepEqual(firstSubmissions.map(result => result.status).sort(), [200, 201]);
    const checkin1 = firstSubmissions.find(result => result.status === 201);
    const concurrentReplay = firstSubmissions.find(result => result.status === 200);
    assert.equal(checkin1.json.ok, true);
    assert.ok(checkin1.json.receiptId);
    assert.equal(concurrentReplay.json.alreadyRecorded, true);
    assert.deepEqual(concurrentReplay.json.receipt, checkin1.json.receipt);

    const parentSnapshot = await call('/api/offline/snapshot', { token: roles.PARENT.token });
    const studentSnapshot = await call('/api/offline/snapshot', { token: roles.STUDENT.token });
    assert.deepEqual(parentSnapshot.json.data.parent.children.map(c => c.studentId), [roles.STUDENT.studentId]);
    const parentEvents = parentSnapshot.json.data.parent.recentEvents;
    assert.ok(parentEvents.length > 0, 'approved parent receives the recorded attendance');
    assert.deepEqual(parentEvents.map(({ studentId, ...event }) => event),
      studentSnapshot.json.data.student.recentAttendance.map(({ eventId, ...event }) => event));
    const linkScope = [schoolA.schoolId, roles.PARENT.userId, roles.STUDENT.studentId];
    await pool.query("UPDATE parent_student_links SET status='REVOKED' WHERE school_id=$1 AND parent_user_id=$2 AND student_id=$3", linkScope);
    try {
      const revoked = await call('/api/offline/snapshot', {
        token: roles.PARENT.token, headers: { 'If-None-Match': parentSnapshot.json.etag }
      });
      assert.equal(revoked.status, 200, 'a revoked link invalidates the earlier conditional snapshot');
      assert.deepEqual(revoked.json.data.parent.children, []);
      assert.deepEqual(revoked.json.data.parent.recentEvents, []);
    } finally {
      await pool.query("UPDATE parent_student_links SET status='APPROVED' WHERE school_id=$1 AND parent_user_id=$2 AND student_id=$3", linkScope);
    }

    // A committed receipt still requires a valid signature from the current issuer.
    const rotatedSigner = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    try {
      process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = rotatedSigner.privateKey
        .export({ format: 'der', type: 'pkcs8' }).toString('base64');
      assert.equal((await call('/api/class-qr/offline-check-in', initialRequest)).status, 400);
    } finally {
      process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = validKey;
    }
    const replay1 = await call('/api/class-qr/offline-check-in', initialRequest);
    assert.equal(replay1.status, 200);
    assert.equal(replay1.json.alreadyRecorded, true);
    assert.equal(replay1.json.receivedAt, checkin1.json.receivedAt);
    assert.deepEqual(replay1.json.receipt, checkin1.json.receipt);
    const wrongOwner = await call('/api/class-qr/offline-check-in', {
      ...initialRequest, token: student2.token,
      body: { ...initialRequest.body, expectedStudentAccountId: student2.studentAccountId }
    });
    assert.equal(wrongOwner.status, 409);

    // Durable receipt lookup confirms server acceptance
    const receiptCheck = await call('/api/offline/receipts/' + op1, { token: roles.STUDENT.token });
    assert.equal(receiptCheck.status, 200);
    assert.equal(receiptCheck.json.confirmed, true);
    for (const [field, value] of Object.entries(checkin1.json.receipt)) assert.equal(receiptCheck.json.receipt[field], value);
    assert.deepEqual((await call('/api/offline/receipts/' + op1, {token: student2.token})).json, {confirmed: false});
    assert.deepEqual((await call('/api/offline/receipts/' + op1, {token: otherSchoolStudent.token})).json, {confirmed: false});

    // Reusing op1 with different token payload returns 409 Conflict
    const signedDifferent = signDeviceToken({ grantPayload: grantRes.json.payload, devicePrivateKey: deviceKeys.TEACHER.privateKey });
    const conflict = await call('/api/class-qr/offline-check-in', {
      method: 'POST',
      token: roles.STUDENT.token,
      body: {
        operationId: op1,
        grantPayload: grantRes.json.payload,
        grantSignature: grantRes.json.signature,
        tokenPayload: signedDifferent.tokenPayload,
        tokenSignature: signedDifferent.tokenSignature,
        expectedStudentAccountId: roles.STUDENT.studentAccountId,
        expectedSchoolId: schoolA.schoolId
      }
    });
    assert.equal(conflict.status, 409);

    // Cross-school student cannot use School A's grant
    const crossSchool = await call('/api/class-qr/offline-check-in', {
      method: 'POST',
      token: otherSchoolStudent.token,
      body: {
        operationId: crypto.randomUUID(),
        grantPayload: grantRes.json.payload,
        grantSignature: grantRes.json.signature,
        tokenPayload: signed1.tokenPayload,
        tokenSignature: signed1.tokenSignature,
        expectedStudentAccountId: otherSchoolStudent.studentAccountId,
        expectedSchoolId: schoolB.schoolId
      }
    });
    assert.equal(crossSchool.status, 400);

    // An independently recorded class punch must not produce a false new receipt.
    const previousEventId = crypto.randomUUID();
    await pool.query(`INSERT INTO attendance_events
      (event_id,school_id,device_id,student_id,attendance_scope,period_id,event_type,occurred_at_device,school_date)
      VALUES($1,$2,'SYNTHETIC_OTHER_CAPTURE',$3,'CLASS',$4,'TIME_IN',now(),$5::date)`,
    [previousEventId, schoolA.schoolId, student2.studentId, periodId, today]);
    const competingOp = crypto.randomUUID();
    const competing = await call('/api/class-qr/offline-check-in', {
      method: 'POST', token: student2.token,
      body: {
        operationId: competingOp, grantPayload: grantRes.json.payload, grantSignature: grantRes.json.signature,
        tokenPayload: signedDifferent.tokenPayload, tokenSignature: signedDifferent.tokenSignature
      }
    });
    assert.equal(competing.status, 409);
    assert.equal(competing.json.code, 'POLICY_CONFLICT');
    assert.deepEqual((await call('/api/offline/receipts/' + competingOp, {token: student2.token})).json, {confirmed: false});
    assert.equal((await pool.query('SELECT 1 FROM class_qr_checkins WHERE school_id=$1 AND student_id=$2',
      [schoolA.schoolId, student2.studentId])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM attendance_events WHERE event_id=$1',[previousEventId])).rowCount, 1);
    await pool.query('DELETE FROM attendance_events WHERE event_id=$1',[previousEventId]);

    // Finalized register blocks subsequent offline check-ins without overwriting
    await pool.query(
      'INSERT INTO class_attendance_finalizations(school_id, period_id, school_date, finalized, roster_count, finalized_by_user_id) VALUES($1,$2,$3::date,TRUE,2,$4)',
      [schoolA.schoolId, periodId, today, roles.TEACHER.userId]
    );
    const afterFinalized = await call('/api/class-qr/offline-check-in', {
      method: 'POST',
      token: student2.token,
      body: {
        operationId: crypto.randomUUID(),
        grantPayload: grantRes.json.payload,
        grantSignature: grantRes.json.signature,
        tokenPayload: signedDifferent.tokenPayload,
        tokenSignature: signedDifferent.tokenSignature,
        expectedStudentAccountId: student2.studentAccountId,
        expectedSchoolId: schoolA.schoolId
      }
    });
    assert.equal(afterFinalized.status, 409);
    assert.equal(afterFinalized.json.code, 'FINALIZED_REGISTER');

    // 5. Gatekeeper offline observation stays review-only (no fabricated official DTR punch)
    const gateOp = crypto.randomUUID();
    const gateSync = await call('/api/gate/offline/reconcile', {
      method: 'POST',
      token: roles.GATE_KEEPER.token,
      body: { events: [{ eventId: gateOp, qr: 'TCH:' + roles.TEACHER.qrToken, capturedAtDevice: new Date().toISOString() }] }
    });
    assert.equal(gateSync.status, 200);
    assert.equal(gateSync.json.officialAttendance, false);
    const dtrCount = (await pool.query('SELECT COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    assert.equal(dtrCount, 0, 'Offline gate observation must never fabricate verified DTR punches');

    // 5b. Real PostgreSQL v486 Preventive Schedule, Calendar Exception & Completeness Enforcement
    // Use past/present dates (<= today) in an isolated period (Grade 8 / Narwhal has 2 enrolled learners: A1 & A2)
    const policyPeriodId = (await pool.query(
      `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
       VALUES($1,$2,'Period 2','Biology',8,'Narwhal','08:00','09:00',TRUE) RETURNING period_id`,
      [schoolA.schoolId, schoolA.departmentId]
    )).rows[0].period_id;
    const afternoonPeriodId = (await pool.query(
      `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
       VALUES($1,$2,'Period 3','Chemistry',8,'Narwhal','13:00','14:00',TRUE) RETURNING period_id`,
      [schoolA.schoolId, schoolA.departmentId]
    )).rows[0].period_id;
    // Schedule policyPeriod on Mon/Wed/Fri (1,3,5) and afternoonPeriod on Mon-Fri (1..5)
    for (const wd of [1, 3, 5]) {
      await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolA.schoolId, policyPeriodId, wd]);
    }
    for (const wd of [1, 2, 3, 4, 5]) {
      await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolA.schoolId, afternoonPeriodId, wd]);
      await pool.query('INSERT INTO school_operating_days(school_id, weekday, is_operating_day) VALUES($1,$2,TRUE) ON CONFLICT (school_id, weekday) DO UPDATE SET is_operating_day=TRUE', [schoolA.schoolId, wd]);
    }
    for (const wd of [0, 6]) {
      await pool.query('INSERT INTO school_operating_days(school_id, weekday, is_operating_day) VALUES($1,$2,FALSE) ON CONFLICT (school_id, weekday) DO UPDATE SET is_operating_day=FALSE', [schoolA.schoolId, wd]);
    }
    await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolA.schoolId, policyPeriodId, roles.TEACHER.userId]);
    await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolA.schoolId, afternoonPeriodId, roles.TEACHER.userId]);

    // Fixed past dates in 2026-10 (always <= today):
    // 2026-10-05 Mon, 2026-10-06 Tue, 2026-10-07 Wed, 2026-10-08 Thu, 2026-10-09 Fri, 2026-10-10 Sat
    const regularMon = '2026-10-05';
    const unscheduledTue = '2026-10-06';
    const holidayWed = '2026-10-07';
    const suspendedThu = '2026-10-08';
    const shortenedFri = '2026-10-09';
    const weekendSat = '2026-10-10';

    // (a) Unscheduled weekday (Tue for Mon/Wed/Fri class) -> 409 NOT_SCHEDULED_TODAY
    const resUnsched = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: unscheduledTue, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resUnsched.status, 409);
    assert.equal(resUnsched.json.code, 'NOT_SCHEDULED_TODAY');

    // (b) Weekend non-operating day (Sat) -> 409 NON_OPERATING_DAY
    const resWeekend = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: weekendSat, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resWeekend.status, 409);
    assert.equal(resWeekend.json.code, 'NON_OPERATING_DAY');

    // (c) Authorize SPECIAL_CLASS on that Saturday for policyPeriodId -> 200 accepted!
    const spExcId = (await pool.query(
      "INSERT INTO school_calendar_exceptions(school_id, calendar_date, exception_type, title) VALUES($1,$2::date,'SPECIAL_CLASS','Saturday Science Lab') RETURNING exception_id",
      [schoolA.schoolId, weekendSat]
    )).rows[0].exception_id;
    await pool.query(
      'INSERT INTO school_calendar_exception_periods(school_id, exception_id, period_id) VALUES($1,$2,$3)',
      [schoolA.schoolId, spExcId, policyPeriodId]
    );
    const resSpecialOk = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: weekendSat, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: 'Special lab', expectedRevision: 0 }] }
    });
    assert.equal(resSpecialOk.status, 200, 'authorized special class on weekend must be allowed');
    // Unselected period on same SPECIAL_CLASS day -> 409 NOT_SELECTED_SPECIAL_CLASS
    const resSpecialBlocked = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: afternoonPeriodId, date: weekendSat, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resSpecialBlocked.status, 409);
    assert.equal(resSpecialBlocked.json.code, 'NOT_SELECTED_SPECIAL_CLASS');

    // (d) Holiday (CLOSED) -> 409 SCHOOL_CLOSED
    await pool.query(
      "INSERT INTO school_calendar_exceptions(school_id, calendar_date, exception_type, title) VALUES($1,$2::date,'CLOSED','Synthetic Holiday')",
      [schoolA.schoolId, holidayWed]
    );
    const resHoliday = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: holidayWed, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resHoliday.status, 409);
    assert.equal(resHoliday.json.code, 'SCHOOL_CLOSED');

    // (e) Class Suspension (CLASS_SUSPENSION at 12:00 linked to authorized memo) -> afternoon 13:00-14:00 blocked with 409 CLASS_SUSPENDED
    const suspMemoId = (await pool.query(
      "INSERT INTO school_memoranda(school_id, published_by, title, summary, category, audience, effective_date) VALUES($1,$2,'Storm Warning Suspension','Afternoon classes suspended','CLASS_SUSPENSION','ALL_USERS',$3::date) RETURNING memo_id",
      [schoolA.schoolId, roles.PRINCIPAL.userId, suspendedThu]
    )).rows[0].memo_id;
    await pool.query(
      "INSERT INTO school_calendar_exceptions(school_id, calendar_date, exception_type, title, suspension_time, memo_id) VALUES($1,$2::date,'CLASS_SUSPENSION','Storm Warning','12:00',$3)",
      [schoolA.schoolId, suspendedThu, suspMemoId]
    );
    const resSusp = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: afternoonPeriodId, date: suspendedThu, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resSusp.status, 409);
    assert.equal(resSusp.json.code, 'CLASS_SUSPENDED');

    // (f) Shortened Day (SHORTENED_DAY dismissal 12:00) -> 08:00-09:00 allowed, 13:00-14:00 blocked (AFTER_SHORTENED_DISMISSAL)
    await pool.query(
      "INSERT INTO school_calendar_exceptions(school_id, calendar_date, exception_type, title, dismissal_time) VALUES($1,$2::date,'SHORTENED_DAY','Half-Day Assembly','12:00')",
      [schoolA.schoolId, shortenedFri]
    );
    const resShortBefore = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: shortenedFri, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resShortBefore.status, 200, 'morning period before shortened dismissal must be allowed');
    const resShortAfter = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: afternoonPeriodId, date: shortenedFri, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resShortAfter.status, 409);
    assert.equal(resShortAfter.json.code, 'AFTER_SHORTENED_DISMISSAL');

    // (g) Regular scheduled class: incomplete attendance (1 of 2 learners) blocks finalization with 409 INCOMPLETE_ATTENDANCE,
    //     then marking learner 2 enables successful finalization (200 finalized: true)!
    const resMark1 = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: regularMon, marks: [{ studentId: roles.STUDENT.studentId, status: 'PRESENT', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resMark1.status, 200);
    const resFinIncomplete = await call('/api/manual-attendance/finalization', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: regularMon, action: 'FINALIZE' }
    });
    assert.equal(resFinIncomplete.status, 409);
    assert.equal(resFinIncomplete.json.code, 'INCOMPLETE_ATTENDANCE');
    const resMark2 = await call('/api/manual-attendance/sync', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: regularMon, marks: [{ studentId: student2.studentId, status: 'LATE', note: '', expectedRevision: 0 }] }
    });
    assert.equal(resMark2.status, 200);
    const resFinComplete = await call('/api/manual-attendance/finalization', {
      method: 'POST', token: roles.TEACHER.token,
      body: { periodId: policyPeriodId, date: regularMon, action: 'FINALIZE' }
    });
    assert.equal(resFinComplete.status, 200);
    assert.equal(resFinComplete.json.finalized, true);

    // Catalog parity: keep distinct subjects and future-effective assignments visible.
    const catalogPeriod = async (name, section, future, assign) => {
      const id = (await pool.query(
        `INSERT INTO class_periods(school_id, department_id, period_name, subject_name,
          grade_level, section, start_time, end_time, active, effective_from)
         VALUES($1,$2,$3,$3,8,$4,'10:00','10:30',TRUE,
           CASE WHEN $5::boolean THEN $6::date + 1 ELSE NULL END) RETURNING period_id`,
        [schoolA.schoolId, schoolA.departmentId, name, section, future, today]
      )).rows[0].period_id;
      await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)',
        [schoolA.schoolId, id, (weekday + 1) % 7]);
      if (assign) await pool.query(
        'INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)',
        [schoolA.schoolId, id, roles.TEACHER.userId]);
      return id;
    };
    const otherSubjectId = await catalogPeriod('English catalog test', 'Narwhal', false, true);
    const futureSubjectId = await catalogPeriod('Future catalog test', 'Future only', true, true);
    const unassignedId = await catalogPeriod('Unassigned catalog test', 'Unassigned only', false, false);
    const catalogResponse = await call('/api/offline/snapshot', { token: roles.TEACHER.token });
    assert.equal(catalogResponse.status, 200);
    const catalog = catalogResponse.json.data.teacher;
    assert.ok(catalog.periods.some(p => p.periodId === periodId), 'original Mathematics assignment remains visible');
    const finalization = catalog.finalizations.find(item => item.periodId === periodId);
    assert.ok(finalization?.finalized);
    assert.equal(finalization.rosterCount, 2);
    assert.equal(new Date(finalization.finalizedAt).toISOString(), finalization.finalizedAt);
    assert.ok(catalog.todayQrMarks.some(mark => mark.periodId === periodId && mark.studentId === roles.STUDENT.studentId));
    const otherSubject = catalog.periods.find(p => p.periodId === otherSubjectId);
    assert.ok(otherSubject, 'another subject in the same section remains visible on a different weekday');
    assert.equal(otherSubject.scheduledToday, false);
    const futureSubject = catalog.periods.find(p => p.periodId === futureSubjectId);
    assert.ok(futureSubject, 'active future-effective assignment remains visible');
    assert.equal(futureSubject.schedulePolicy.eligible, false);
    assert.equal(futureSubject.schedulePolicy.code, 'OUTSIDE_EFFECTIVE_DATES');
    assert.equal(Object.keys(catalog.rosters).some(k => k.endsWith('||Future only')), false,
      'catalog-only period must not provision its learner roster');
    assert.equal(catalog.periods.some(p => p.periodId === unassignedId), false, 'unassigned class must not leak');

    // 6. Synthetic simultaneous school-wide reconnect load test (300 concurrent requests across all roles & operation types)
    for (const [table, role] of [['user_sessions', 'TEACHER'], ['student_sessions', 'STUDENT']]) {
      const token = roles[role].token;
      await pool.query(`UPDATE ${table} SET last_seen_at=NOW()-INTERVAL '6 minutes' WHERE token_hash=$1`, [hashToken(token)]);
      assert.equal((await call('/api/offline/snapshot', { token })).status, 200);
      const touched = await pool.query(`SELECT last_seen_at > NOW()-INTERVAL '1 minute' AS recent FROM ${table} WHERE token_hash=$1`, [hashToken(token)]);
      assert.equal(touched.rows[0].recent, true, role + ' stale session activity is still recorded');
    }
    const etagsByRole = {};
    for (const rName of ['TEACHER', 'PRINCIPAL', 'SCHOOL_ADMIN', 'PARENT', 'STUDENT']) {
      etagsByRole[rName] = (await call('/api/offline/snapshot', { token: roles[rName].token })).json.etag;
    }
    const roleList = Object.keys(etagsByRole);
    const snapshotLatencies = Object.fromEntries(roleList.map(role => [role, []]));
    const latencies = { snapshot: [], reachability: [], qrReplay: [], gateReconcile: [] };
    const loadTasks = [];
    const expectedGateCaptures = new Map();
    const cpuBefore = process.cpuUsage();
    let probeQueries = 0;
    let sessionTouchQueries = 0;
    let schoolContextQueries = 0;
    let teacherProjectionQueries = 0;
    let qrReceiptQueries = 0;
    let peakConnections = 0;
    const query = pool.query.bind(pool);
    pool.query = (...args) => {
      const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text || '';
      if (sql === 'SELECT 1') probeQueries++;
      if (sql.includes('AS "calendarException"') && sql.includes('FROM schools s WHERE')) schoolContextQueries++;
      if (sql.includes('AS "authorizedToday"') && sql.includes('FROM class_periods p')) teacherProjectionQueries++;
      if (sql.startsWith('SELECT receipt_id, actor_type, actor_id') && sql.includes('FROM offline_sync_receipts')) qrReceiptQueries++;
      if (/UPDATE (?:user_sessions|student_sessions)(?: s)? SET last_seen_at/.test(sql)) sessionTouchQueries++;
      peakConnections = Math.max(peakConnections, pool.totalCount);
      return query(...args);
    };
    const loadStart = performance.now();

    // 100 concurrent ETag 304 snapshot revalidations across 5 roles
    for (let i = 0; i < 100; i++) {
      const rName = roleList[i % roleList.length];
      loadTasks.push((async () => {
        const t0 = performance.now();
        const r = await call('/api/offline/snapshot', { token: roles[rName].token, headers: { 'If-None-Match': etagsByRole[rName] } });
        const duration = performance.now() - t0;
        latencies.snapshot.push(duration);
        snapshotLatencies[rName].push(duration);
        if (rName === 'SCHOOL_ADMIN') assert.ok(r.status === 304 || r.status === 200);
        else assert.equal(r.status, 304);
      })());
    }
    // 100 concurrent reachability probes
    for (let i = 0; i < 100; i++) {
      loadTasks.push((async () => {
        const t0 = performance.now();
        const r = await call('/api/offline/reachability');
        latencies.reachability.push(performance.now() - t0);
        assert.equal(r.status, 200);
        assert.equal(r.json.offlineSigningConfigured, true);
      })());
    }
    // 50 concurrent idempotent duplicate-retry Student offline QR check-ins (must produce 0 duplicate rows)
    for (let i = 0; i < 50; i++) {
      loadTasks.push((async () => {
        const t0 = performance.now();
        const r = await call('/api/class-qr/offline-check-in', {
          method: 'POST',
          token: roles.STUDENT.token,
          body: {
            operationId: op1,
            grantPayload: grantRes.json.payload,
            grantSignature: grantRes.json.signature,
            tokenPayload: signed1.tokenPayload,
            tokenSignature: signed1.tokenSignature,
            expectedStudentAccountId: roles.STUDENT.studentAccountId,
            expectedSchoolId: schoolA.schoolId
          }
        });
        latencies.qrReplay.push(performance.now() - t0);
        assert.equal(r.status, 200);
        assert.equal(r.json.alreadyRecorded, true);
      })());
    }
    // 50 concurrent Gatekeeper offline observation reconciliations
    for (let i = 0; i < 50; i++) {
      loadTasks.push((async () => {
        const t0 = performance.now();
        const evId = crypto.randomUUID();
        const capturedAtDevice = new Date().toISOString();
        expectedGateCaptures.set(evId, capturedAtDevice);
        const r = await call('/api/gate/offline/reconcile', {
          method: 'POST',
          token: roles.GATE_KEEPER.token,
          body: { events: [{ eventId: evId, qr: 'JHS:' + roles.STUDENT.qrToken, capturedAtDevice }] }
        });
        latencies.gateReconcile.push(performance.now() - t0);
        assert.equal(r.status, 200);
        assert.equal(r.json.officialAttendance, false);
        assert.deepEqual(r.json.results, [{ eventId: evId, status: 'REVIEW_REQUIRED', officialAttendance: false }]);
      })());
    }

    await Promise.all(loadTasks);
    assert.equal(sessionTouchQueries, 0, 'recent sessions avoid redundant activity updates during reconnect');
    assert.ok(schoolContextQueries > 0 && schoolContextQueries < latencies.snapshot.length,
      'concurrent snapshots should share school context reads without serving a cached result');
    assert.ok(teacherProjectionQueries > 0 && teacherProjectionQueries < snapshotLatencies.TEACHER.length,
      'simultaneous snapshots of the same teacher should share an in-progress projection');
    assert.ok(qrReceiptQueries > 0 && qrReceiptQueries < latencies.qrReplay.length,
      'simultaneous retries should share receipt reads and validate each response');
    const loadElapsedMs = Math.round(performance.now() - loadStart);
    const cpuDelta = process.cpuUsage(cpuBefore);
    function percentiles(samples) {
      samples.sort((a, b) => a - b);
      const pct = p => Math.round(samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] * 10) / 10;
      return { p50LatencyMs: pct(0.5), p95LatencyMs: pct(0.95), p99LatencyMs: pct(0.99) };
    }

    const gateObsCount = (await pool.query('SELECT COUNT(*)::int AS c FROM offline_gate_observations WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const qrCheckinCount = (await pool.query('SELECT COUNT(*)::int AS c FROM class_qr_checkins WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const receiptCount = (await pool.query('SELECT COUNT(*)::int AS c FROM offline_sync_receipts WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const finalDtrCount = (await pool.query('SELECT COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const { rows: [auditCoverage] } = await pool.query(
      `SELECT count(*)::int AS total, count(DISTINCT o.event_id)::int AS observations
       FROM audit_logs a
       JOIN offline_gate_observations o ON o.school_id=a.school_id AND o.event_id::text=a.entity_id
         AND o.gatekeeper_user_id=a.actor_user_id
       WHERE a.school_id=$1 AND a.action='GATE_OFFLINE_OBSERVATION_RECEIVED'
         AND a.entity_type='offline_gate_observation' AND a.details->>'timestampSource'='DEVICE_CAPTURE'`,
      [schoolA.schoolId]
    );

    assert.equal(gateObsCount, 51, 'Zero loss and zero duplicates across 50 concurrent gate uploads + 1 initial');
    assert.deepEqual(auditCoverage, { total: gateObsCount, observations: gateObsCount });
    assert.equal(qrCheckinCount, 1, '50 concurrent duplicate QR retries must commit exactly 1 class_qr_checkins row');
    assert.equal(receiptCount, 1, '50 concurrent duplicate QR retries must commit exactly 1 offline_sync_receipts row');
    assert.equal(finalDtrCount, 0, 'Gatekeeper offline sync must never fabricate staff_attendance_events');
    const persistedCaptures = (await pool.query(`SELECT event_id, gatekeeper_user_id, subject_reference,
        captured_at_device, status FROM offline_gate_observations
      WHERE school_id=$1 AND event_id=ANY($2::uuid[])`,
    [schoolA.schoolId, [...expectedGateCaptures.keys()]])).rows;
    assert.equal(persistedCaptures.length, 50);
    for (const row of persistedCaptures) {
      assert.equal(row.gatekeeper_user_id, roles.GATE_KEEPER.userId);
      assert.equal(row.subject_reference, roles.STUDENT.studentId);
      assert.equal(row.captured_at_device.toISOString(), expectedGateCaptures.get(row.event_id));
      assert.equal(row.status, 'REVIEW_REQUIRED');
    }
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;

    console.log(JSON.stringify({
      suite: 'unified-offline-postgres-integration',
      rolesVerified: Object.keys(roles).length,
      signingProbeVerified: true,
      loadRequests: loadTasks.length,
      loadElapsedMs,
      poolMax,
      probeQueries,
      schoolContextQueries,
      teacherProjectionQueries,
      qrReceiptQueries,
      peakConnections,
      ...percentiles(Object.values(latencies).flat()),
      latencyByOperationMs: Object.fromEntries(Object.entries(latencies).map(([operation, samples]) =>
        [operation, percentiles(samples)])),
      snapshotLatencyByRoleMs: Object.fromEntries(Object.entries(snapshotLatencies).map(([role, samples]) =>
        [role, percentiles(samples)])),
      cpuUserMs: Math.round(cpuDelta.user / 1000),
      cpuSystemMs: Math.round(cpuDelta.system / 1000),
      gateObservationsCommitted: gateObsCount,
      qrCheckinsCommitted: qrCheckinCount,
      receiptsCommitted: receiptCount,
      fabricatedDtrPunches: finalDtrCount,
      duplicates: 0,
      losses: 0,
      rssMb
    }));
    if (maxP95Ms) {
      for (const [operation, samples] of Object.entries(latencies)) {
        const measured = percentiles(samples).p95LatencyMs;
        assert.ok(measured <= maxP95Ms,
          `${operation} reconnect p95 was ${measured} ms; budget is ${maxP95Ms} ms`);
      }
    }

    // A dropped response can be retried concurrently or after the teacher closes QR.
    const { rows: [session] } = await pool.query(
      `INSERT INTO class_qr_sessions(school_id, period_id, school_date, teacher_user_id, grade_level,
         section, subject_name, starts_at, ends_at, closes_at, secret)
       SELECT school_id, period_id, school_date+1, teacher_user_id, grade_level, section,
         subject_name, now()-interval '1 minute', now()+interval '15 minutes', now()+interval '10 minutes', secret
       FROM class_qr_sessions WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date
       RETURNING session_id, secret`, [schoolA.schoolId, periodId, today]);
    const token = crypto.createHmac('sha256', session.secret)
      .update(session.session_id + ':' + Math.floor(Date.now()/60000)).digest('hex');
    const retryCheckin = () => call('/api/class-qr/check-in', {
      method:'POST', token:student2.token, body:{sessionId:session.session_id, token}
    });
    const attempts = await Promise.all([retryCheckin(),retryCheckin()]);
    const accepted = attempts.find(x => x.status === 201);
    assert.ok(accepted, JSON.stringify(attempts));
    await pool.query('UPDATE class_qr_sessions SET closed_at=now() WHERE session_id=$1',[session.session_id]);
    for (const replay of [attempts.find(x => x.status === 409), await retryCheckin()]) {
      assert.ok(replay?.json.alreadyRecorded);
      assert.equal(replay.json.status, accepted.json.status);
      assert.equal(replay.json.checkedInAt, accepted.json.checkedInAt);
    }
    console.log('Concurrent and post-closure QR retries returned the original recorded status and time.');

    // The SF2 preview and option list use the same active adviser scope as SARDO.
    const otherDepartment = (await pool.query(
      "INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'ARTS','Synthetic Arts') RETURNING department_id",
      [schoolA.schoolId]
    )).rows[0].department_id;
    const otherAdviser = await createStaff({ ...schoolA, departmentId: otherDepartment }, 'TEACHER', 'uof_arts_');
    await createStudent(schoolA, 'A3', 8, 'Dolphin');
    await pool.query(`INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by)
      VALUES($1,$2,'8','Narwhal',$4),($1,$3,'8','Dolphin',$4)`,
      [schoolA.schoolId, roles.TEACHER.userId, otherAdviser.userId, roles.SCHOOL_ADMIN.userId]);
    const sf2Token = roles.DEPARTMENT_HEAD.token;
    const getOptions = token => call('/api/sf2/options', { token });
    assert.deepEqual((await getOptions(sf2Token)).json.sections.map(row => row.section), ['Narwhal']);
    assert.deepEqual((await getOptions(admin)).json.sections.map(row => row.section), ['Dolphin', 'Narwhal']);
    const preview = (section, token = sf2Token) => call('/api/sf2/preview?' + new URLSearchParams({
      month: today.slice(0, 7), gradeLevel: '8', section
    }), { token });
    const ownPreview = await preview('Narwhal');
    assert.equal(ownPreview.status, 200);
    assert.equal(ownPreview.json.readOnly, true);
    assert.equal(ownPreview.json.canConfirmAbsence, false);
    assert.deepEqual(new Set(ownPreview.json.students.map(row => row.id)), new Set([roles.STUDENT.studentId, student2.studentId]));
    assert.equal((await preview('Dolphin')).status, 403);
    const otherHead = await createStaff(schoolB, 'DEPARTMENT_HEAD', 'uof_dh_b_');
    assert.deepEqual((await getOptions(otherHead.token)).json.sections, []);
    assert.equal((await preview('Narwhal', otherHead.token)).status, 403);
    console.log('SF2 Department Head read-only preview and options enforce adviser department and school scope.');

    const gateA = roles.GATE_KEEPER;
    const gateB = await createStaff(schoolB, 'GATE_KEEPER', 'uof_gate_b_');
    const [snapshotA, snapshotB] = await Promise.all([
      call('/api/offline/snapshot', { token: gateA.token }),
      call('/api/offline/snapshot', { token: gateB.token })
    ]);
    assert.equal(snapshotA.status, 200);
    assert.equal(snapshotB.status, 200);
    assert.equal(snapshotA.json.schoolId, schoolA.schoolId);
    assert.equal(snapshotB.json.schoolId, schoolB.schoolId);
    const gateEvent = qrToken => ({
      eventId: crypto.randomUUID(), qr: 'JHS:' + qrToken, capturedAtDevice: new Date().toISOString()
    });
    const sendGateEvent = (token, event) => call('/api/gate/offline/reconcile', {
      method: 'POST', token, body: { events: [event] }
    });
    const previous = gateEvent(otherSchoolStudent.qrToken);
    assert.equal((await sendGateEvent(gateB.token, previous)).status, 200);
    const fresh = gateEvent(roles.STUDENT.qrToken);
    const [denied, acceptedGate] = await Promise.all([
      sendGateEvent(gateA.token, previous), sendGateEvent(gateA.token, fresh)
    ]);
    assert.equal(denied.status, 409);
    assert.equal(acceptedGate.status, 200);
    assert.equal(acceptedGate.json.results[0].eventId, fresh.eventId);
    assert.equal(acceptedGate.json.officialAttendance, false);
    const { rows: [acceptedGateAudit] } = await pool.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE school_id=$1 AND action='GATE_OFFLINE_OBSERVATION_RECEIVED' AND entity_id=$2",
      [schoolA.schoolId, fresh.eventId]
    );
    assert.equal(acceptedGateAudit.n, 1);
    await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE token_hash=$1', [hashToken(gateB.token)]);
    const [valid, revoked] = await Promise.all([
      call('/api/offline/snapshot', { token: gateA.token }),
      call('/api/offline/snapshot', { token: gateB.token })
    ]);
    assert.equal(valid.status, 200);
    assert.equal(revoked.status, 401);
    console.log('Batched authentication and Gatekeeper reconciliation preserve tenant, event and revocation boundaries.');
  } finally {
    if (prevSigningKey === undefined) delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = prevSigningKey;
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
