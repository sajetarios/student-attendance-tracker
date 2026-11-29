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
  assert.ok(url && new URL(url).pathname === '/school_attendance_test',
    'Refusing offline integration test outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const prevSigningKey = process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
  process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

  const pool = new Pool({ connectionString: url, max: 12, connectionTimeoutMillis: 5000 });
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
      assert.ok(snap1.json.etag);
      const snap2 = await call('/api/offline/snapshot', {
        token: acct.token, headers: { 'If-None-Match': snap1.json.etag }
      });
      assert.equal(snap2.status, 304, role + ' unchanged snapshot must return 304');
    }

    // 4. Teacher bounded offline Class QR grant + Student offline check-in + idempotency + finalized barrier
    const grantRes = await call('/api/class-qr/offline-grant', {
      method: 'POST',
      token: roles.TEACHER.token,
      body: { periodId, schoolDate: today, devicePublicKey: deviceKeys.TEACHER.publicKey }
    });
    assert.equal(grantRes.status, 200, 'teacher offline QR grant');
    const signed1 = signDeviceToken({ grantPayload: grantRes.json.payload, devicePrivateKey: deviceKeys.TEACHER.privateKey });

    const op1 = crypto.randomUUID();
    const checkin1 = await call('/api/class-qr/offline-check-in', {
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
    });
    assert.equal(checkin1.status, 201, 'first offline student check-in accepted');
    assert.equal(checkin1.json.ok, true);
    assert.ok(checkin1.json.receiptId);

    // Idempotent replay with same operationId -> 200 alreadyRecorded, zero duplicates
    const replay1 = await call('/api/class-qr/offline-check-in', {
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
    assert.equal(replay1.status, 200);
    assert.equal(replay1.json.alreadyRecorded, true);

    // Durable receipt lookup confirms server acceptance
    const receiptCheck = await call('/api/offline/receipts/' + op1, { token: roles.STUDENT.token });
    assert.equal(receiptCheck.status, 200);
    assert.equal(receiptCheck.json.confirmed, true);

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

    // 6. Synthetic simultaneous school-wide reconnect load test (300 concurrent requests across all roles & operation types)
    const etagsByRole = {};
    for (const rName of ['TEACHER', 'PRINCIPAL', 'SCHOOL_ADMIN', 'PARENT', 'STUDENT']) {
      etagsByRole[rName] = (await call('/api/offline/snapshot', { token: roles[rName].token })).json.etag;
    }
    const roleList = Object.keys(etagsByRole);
    const latencies = [];
    const loadTasks = [];
    const cpuBefore = process.cpuUsage();

    // 100 concurrent ETag 304 snapshot revalidations across 5 roles
    for (let i = 0; i < 100; i++) {
      const rName = roleList[i % roleList.length];
      loadTasks.push((async () => {
        const t0 = performance.now();
        const r = await call('/api/offline/snapshot', { token: roles[rName].token, headers: { 'If-None-Match': etagsByRole[rName] } });
        latencies.push(performance.now() - t0);
        assert.equal(r.status, 304);
      })());
    }
    // 100 concurrent reachability probes
    for (let i = 0; i < 100; i++) {
      loadTasks.push((async () => {
        const t0 = performance.now();
        const r = await call('/api/offline/reachability');
        latencies.push(performance.now() - t0);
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
        latencies.push(performance.now() - t0);
        assert.equal(r.status, 200);
        assert.equal(r.json.alreadyRecorded, true);
      })());
    }
    // 50 concurrent Gatekeeper offline observation reconciliations
    for (let i = 0; i < 50; i++) {
      loadTasks.push((async () => {
        const t0 = performance.now();
        const evId = crypto.randomUUID();
        const r = await call('/api/gate/offline/reconcile', {
          method: 'POST',
          token: roles.GATE_KEEPER.token,
          body: { events: [{ eventId: evId, qr: 'JHS:' + roles.STUDENT.qrToken, capturedAtDevice: new Date().toISOString() }] }
        });
        latencies.push(performance.now() - t0);
        assert.equal(r.status, 200);
        assert.equal(r.json.officialAttendance, false);
      })());
    }

    const loadStart = performance.now();
    await Promise.all(loadTasks);
    const loadElapsedMs = Math.round(performance.now() - loadStart);
    const cpuDelta = process.cpuUsage(cpuBefore);
    latencies.sort((a, b) => a - b);
    const pct = p => Math.round(latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] * 10) / 10;

    const gateObsCount = (await pool.query('SELECT COUNT(*)::int AS c FROM offline_gate_observations WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const qrCheckinCount = (await pool.query('SELECT COUNT(*)::int AS c FROM class_qr_checkins WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const receiptCount = (await pool.query('SELECT COUNT(*)::int AS c FROM offline_sync_receipts WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;
    const finalDtrCount = (await pool.query('SELECT COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1', [schoolA.schoolId])).rows[0].c;

    assert.equal(gateObsCount, 51, 'Zero loss and zero duplicates across 50 concurrent gate uploads + 1 initial');
    assert.equal(qrCheckinCount, 1, '50 concurrent duplicate QR retries must commit exactly 1 class_qr_checkins row');
    assert.equal(receiptCount, 1, '50 concurrent duplicate QR retries must commit exactly 1 offline_sync_receipts row');
    assert.equal(finalDtrCount, 0, 'Gatekeeper offline sync must never fabricate staff_attendance_events');
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;

    console.log(JSON.stringify({
      suite: 'unified-offline-postgres-integration',
      rolesVerified: Object.keys(roles).length,
      signingProbeVerified: true,
      loadRequests: loadTasks.length,
      loadElapsedMs,
      p50LatencyMs: pct(0.5),
      p95LatencyMs: pct(0.95),
      p99LatencyMs: pct(0.99),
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
  } finally {
    if (prevSigningKey === undefined) delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = prevSigningKey;
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
