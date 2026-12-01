'use strict';
// Comprehensive PostgreSQL 16 + Express + Form 48 DTR + Super Admin Reliability
// integration harness verifying Offline-First Teacher Lunch QR Attendance across
// Scenarios 23–70 (Security, Location, DTR/Chronology, OB/Leave, Multi-Presenter,
// Multi-Department concurrency, Delayed Sync, Shortened Schedules, Principal Memoranda,
// Authorized Review Workflow, and Super Admin Reliability invariants).
// Refuses to run outside disposable localhost school_attendance_test with CI=true.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { Pool } = require('pg');
const { registerStaffLunchRoutes, manilaDate } = require('../staff-lunch-routes');
const { registerOfflineSyncRoutes } = require('../offline-sync-routes');
const { createSystemReliability } = require('../system-reliability');
const {
  issueOfflineLunchQrGrant,
  computeLocationPolicyVersion,
  manilaDateFromMs,
  LUNCH_TOKEN_AUD,
  LUNCH_CLAIM_AUD
} = require('../offline-lunch-qr-grant');
const { issueOfflineLease } = require('../offline-authorization-lease');
const { summarizeForm48 } = require('../form48-calculations');

function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeDeviceKey() {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = kp.publicKey.export({ format: 'jwk' });
  return {
    publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    sign(str) {
      return base64url(crypto.sign('sha256', Buffer.from(str, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' }));
    }
  };
}

function buildSignedOfflineToken({ grantPayload, grantSignature, deviceKey, slot, schoolDate, presenterLocation, issuedAt, ttlMs = 60000, nonce = crypto.randomBytes(12).toString('base64url'), rotationIndex = 1 }) {
  const loc = presenterLocation && Number.isFinite(presenterLocation.latitude) ? [
    Math.round(presenterLocation.latitude * 1e6) / 1e6,
    Math.round(presenterLocation.longitude * 1e6) / 1e6,
    Math.round((presenterLocation.accuracyMeters || 0) * 10) / 10,
    Math.floor(presenterLocation.capturedAt || issuedAt)
  ] : null;
  const tokenObj = {
    v: 1,
    aud: LUNCH_TOKEN_AUD,
    gh: crypto.createHash('sha256').update(grantPayload).digest('base64url'),
    tx: nonce,
    sl: slot,
    dt: schoolDate,
    iat: issuedAt,
    exp: issuedAt + ttlMs,
    ri: rotationIndex,
    loc
  };
  const tokenPayload = base64url(JSON.stringify(tokenObj));
  const tokenSignature = deviceKey.sign(tokenPayload);
  return { tokenObj, tokenPayload, tokenSignature };
}

function buildClaimantProof({ lease, deviceKey, operationId, grantPayload, tokenPayload, capturedAtDevice }) {
  const payloadStr = JSON.stringify([
    LUNCH_CLAIM_AUD,
    String(operationId),
    String(grantPayload),
    String(tokenPayload),
    String(capturedAtDevice)
  ]);
  return {
    lease: { payload: lease.payload, signature: lease.signature },
    devicePublicKey: deviceKey.publicJwk,
    signature: deviceKey.sign(payloadStr)
  };
}

// Construct a UTC ms timestamp for a given Manila YYYY-MM-DD and HH:MM:SS.
function manilaMs(dateIso, hhmm, ss = '00') {
  return Date.parse(`${dateIso}T${hhmm}:${ss}+08:00`);
}

function addDaysIso(dateIso, deltaDays) {
  const d = new Date(`${dateIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

// Find a recent weekday (Mon-Fri) <= today so workdays [1..5] deterministically applies.
function recentWeekdayIso(todayIso, offsetBack = 0) {
  let d = addDaysIso(todayIso, -offsetBack);
  for (let i = 0; i < 7; i++) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd >= 1 && wd <= 5) return d;
    d = addDaysIso(d, -1);
  }
  return d;
}

async function reqJson(baseUrl, method, path, { authHeader, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (authHeader) headers['x-test-auth'] = JSON.stringify(authHeader);
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function main() {
  assert.equal(process.env.CI, 'true', 'Set CI=true to run PostgreSQL scenario suite');
  const dbUrl = process.env.DATABASE_URL;
  assert.ok(dbUrl && new URL(dbUrl).pathname === '/school_attendance_test' && ['localhost', '127.0.0.1'].includes(new URL(dbUrl).hostname),
    'Refusing to run outside disposable localhost school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signingKeyB64 = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = signingKeyB64;

  const pool = new Pool({ connectionString: dbUrl, max: 16 });
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const authenticateSchoolClient = (req, res, next) => {
    const raw = req.headers['x-test-auth'];
    if (!raw) return res.status(401).json({ error: 'Authentication required' });
    try {
      req.auth = JSON.parse(String(raw));
      next();
    } catch {
      return res.status(401).json({ error: 'Invalid auth' });
    }
  };
  const requireSchoolRoles = (...roles) => (req, res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) {
      return res.status(403).json({ error: 'Forbidden for role' });
    }
    next();
  };

  registerStaffLunchRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles });
  registerOfflineSyncRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles });
  const reliability = createSystemReliability(pool);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const tag = crypto.randomBytes(4).toString('hex');
  const results = [];
  const record = (id, title, details) => {
    results.push({ id, title, status: 'PASS', ...details });
  };

  let schoolA, schoolB;
  try {
    // 1. Seed two isolated schools with trusted campuses, 4 departments in School A, and Form 48 defaults.
    schoolA = (await pool.query(
      "INSERT INTO schools(school_code, school_name) VALUES($1,$2) RETURNING school_id",
      ['LQR_A_' + tag.toUpperCase(), 'Attendigo Offline Lunch Test HS A']
    )).rows[0].school_id;
    schoolB = (await pool.query(
      "INSERT INTO schools(school_code, school_name) VALUES($1,$2) RETURNING school_id",
      ['LQR_B_' + tag.toUpperCase(), 'Attendigo Offline Lunch Test HS B']
    )).rows[0].school_id;

    const mkDept = async (schoolId, code, name) => (await pool.query(
      'INSERT INTO school_departments(school_id, department_code, department_name, active) VALUES($1,$2,$3,TRUE) RETURNING department_id',
      [schoolId, code, name]
    )).rows[0].department_id;

    const deptSci = await mkDept(schoolA, 'SCI', 'Science Department');
    const deptMath = await mkDept(schoolA, 'MTH', 'Mathematics Department');
    const deptEng = await mkDept(schoolA, 'ENG', 'English Department');
    const deptFil = await mkDept(schoolA, 'FIL', 'Filipino Department');
    const deptOtherSchool = await mkDept(schoolB, 'SCI', 'School B Science');

    const mkUser = async (schoolId, deptId, role, uname, name, active = true) => {
      const id = (await pool.query(
        `INSERT INTO school_users(school_id, department_id, username, display_name, password_hash, role, active, must_change_password, teacher_designations)
         VALUES($1,$2,$3,$4,'hash',$5,$6,FALSE,CASE WHEN $5='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END) RETURNING user_id`,
        [schoolId, deptId, uname + '_' + tag, name, role, active]
      )).rows[0].user_id;
      return {
        userId: id, schoolId, departmentId: deptId, role, displayName: name,
        auth: { type: 'SCHOOL_USER', schoolId, userId: id, departmentId: deptId, role, mustChangePassword: false, expiresAt: Date.now() + 8 * 3600_000 }
      };
    };

    const principalA = await mkUser(schoolA, deptSci, 'PRINCIPAL', 'prin_a', 'Principal Alpha');
    const adminA = await mkUser(schoolA, deptSci, 'SCHOOL_ADMIN', 'adm_a', 'Admin Alpha');
    const dhSci = await mkUser(schoolA, deptSci, 'DEPARTMENT_HEAD', 'dh_sci', 'Dept Head Science');
    const dhMath = await mkUser(schoolA, deptMath, 'DEPARTMENT_HEAD', 'dh_math', 'Dept Head Math');
    const dhEng = await mkUser(schoolA, deptEng, 'DEPARTMENT_HEAD', 'dh_eng', 'Dept Head English');
    const dhFil = await mkUser(schoolA, deptFil, 'DEPARTMENT_HEAD', 'dh_fil', 'Dept Head Filipino');
    const gatekeeperA = await mkUser(schoolA, deptSci, 'GATE_KEEPER', 'gk_a', 'Gatekeeper Alpha');
    const parentA = await mkUser(schoolA, null, 'PARENT', 'par_a', 'Parent Alpha');

    // Multiple presenters + claimant teachers in Science
    const presenter1 = await mkUser(schoolA, deptSci, 'TEACHER', 'pres1', 'Presenter One');
    const presenter2 = await mkUser(schoolA, deptSci, 'TEACHER', 'pres2', 'Presenter Two');
    const unassignedTeacher = await mkUser(schoolA, deptSci, 'TEACHER', 'unass', 'Unassigned Teacher');
    const teacherMath = await mkUser(schoolA, deptMath, 'TEACHER', 'tmth', 'Math Teacher');
    const teacherSuspended = await mkUser(schoolA, deptSci, 'TEACHER', 'tsusp', 'Suspended Teacher', false);
    const teacherSchoolB = await mkUser(schoolB, deptOtherSchool, 'TEACHER', 'tsb', 'School B Teacher');

    // Create dedicated teachers for each isolated DTR/OB/leave/location scenario so dates/slots never collide!
    const mkSciTeacher = (slug, name) => mkUser(schoolA, deptSci, 'TEACHER', slug, name);

    // School A Form 48 default schedule (Mon–Fri, 07:30–12:00 / 13:00–16:30, plus Saturday enabled so weekend test runs still work!)
    const stdHours = { AM_IN: '07:30', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '16:30' };
    await pool.query(
      `INSERT INTO staff_form48_school_defaults(school_id, workdays, regular_hours, saturday_hours, updated_by_user_id)
       VALUES($1, ARRAY[0,1,2,3,4,5,6], $2::jsonb, $2::jsonb, $3)`,
      [schoolA, JSON.stringify(stdHours), adminA.userId]
    );

    // Trusted campus + approved department location for all 4 departments in School A
    const campusLat = 6.9551, campusLng = 126.2166;
    const campusA = (await pool.query(
      `INSERT INTO staff_lunch_campuses(school_id, name, latitude, longitude, radius_meters, evidence_reference, authorized_by, active)
       VALUES($1,'Main Campus',$2,$3,500,'Principal Memo 001',$4,TRUE) RETURNING campus_id`,
      [schoolA, campusLat, campusLng, principalA.userId]
    )).rows[0].campus_id;

    const deptPointFor = (lat = campusLat, lng = campusLng, radiusMeters = 100) => ({
      latitude: lat, longitude: lng, radiusMeters, campusId: campusA, approvedAt: new Date().toISOString()
    });
    const sciPoint = deptPointFor(campusLat, campusLng, 100);
    const sciPolicyVersion = computeLocationPolicyVersion(sciPoint);

    for (const [did, pt] of [
      [deptSci, sciPoint],
      [deptMath, deptPointFor(campusLat + 0.0002, campusLng + 0.0002, 100)],
      [deptEng, deptPointFor(campusLat - 0.0002, campusLng + 0.0002, 100)],
      [deptFil, deptPointFor(campusLat + 0.0002, campusLng - 0.0002, 100)]
    ]) {
      await pool.query(
        `INSERT INTO school_settings(school_id, setting_key, setting_value) VALUES($1,$2,$3::jsonb)`,
        [schoolA, 'staff_lunch_geo_' + did, JSON.stringify(pt)]
      );
      await pool.query(
        `INSERT INTO school_settings(school_id, setting_key, setting_value) VALUES($1,$2,$3::jsonb)`,
        [schoolA, 'staff_lunch_config_' + did, JSON.stringify({ enabled: true, windows: null })]
      );
    }

    const today = manilaDate();
    const yesterday = addDaysIso(today, -1);

    // Helper: assign presenter + issue real server-signed offline grant (for today or backdated for delayed sync)
    async function assignAndIssueGrant({ presenter, dh, slot, schoolDate = today, deptPoint = sciPoint, nowMs = Date.now(), customExpiresAt = null }) {
      const dev = makeDeviceKey();
      let assignmentId;
      if (schoolDate === today) {
        const assignRes = await reqJson(baseUrl, 'PUT', '/api/staff-attendance/lunch/presenter', {
          authHeader: dh.auth,
          body: { slot, presenterUserId: presenter.userId }
        });
        assert.ok([200, 201].includes(assignRes.status), `assign presenter failed: ${JSON.stringify(assignRes)}`);
        const row = await pool.query(
          `SELECT assignment_id FROM staff_lunch_presenter_assignments
           WHERE school_id=$1 AND presenter_user_id=$2 AND school_date=$3::date AND dtr_slot=$4 AND revoked_at IS NULL`,
          [presenter.schoolId, presenter.userId, schoolDate, slot]
        );
        assignmentId = row.rows[0].assignment_id;

        if (!customExpiresAt && Math.abs(nowMs - Date.now()) < 5000) {
          const grantRes = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-grant', {
            authHeader: presenter.auth,
            body: { slot, devicePublicKey: dev.publicJwk }
          });
          assert.equal(grantRes.status, 201, `offline-grant failed: ${JSON.stringify(grantRes)}`);
          return { dev, assignmentId, grantId: grantRes.json.grantId, payload: grantRes.json.payload, signature: grantRes.json.signature, policyVersion: grantRes.json.locationPolicyVersion };
        }
      } else {
        const ins = await pool.query(
          `INSERT INTO staff_lunch_presenter_assignments(school_id, presenter_user_id, school_date, dtr_slot, assigned_by_user_id, department_id)
           VALUES($1,$2,$3::date,$4,$5,$6)
           ON CONFLICT DO NOTHING RETURNING assignment_id`,
          [presenter.schoolId, presenter.userId, schoolDate, slot, dh.userId, presenter.departmentId]
        );
        if (ins.rowCount) {
          assignmentId = ins.rows[0].assignment_id;
        } else {
          assignmentId = (await pool.query(
            `SELECT assignment_id FROM staff_lunch_presenter_assignments
             WHERE school_id=$1 AND presenter_user_id=$2 AND school_date=$3::date AND dtr_slot=$4 AND revoked_at IS NULL`,
            [presenter.schoolId, presenter.userId, schoolDate, slot]
          )).rows[0].assignment_id;
        }
      }

      // Issue deterministic timestamped grant directly using server signer & persist to staff_lunch_offline_grants
      const grantId = crypto.randomUUID();
      const pv = computeLocationPolicyVersion(deptPoint);
      const grant = issueOfflineLunchQrGrant({
        grantId,
        assignmentId,
        schoolId: presenter.schoolId,
        departmentId: presenter.departmentId,
        departmentName: 'Science Department',
        presenterUserId: presenter.userId,
        presenterName: presenter.displayName,
        schoolDate,
        slot,
        locationPolicyVersion: pv,
        devicePublicKey: dev.publicJwk,
        privateKey: signingKeyB64,
        now: nowMs,
        sessionExpiresAt: customExpiresAt || (nowMs + 10 * 3600_000)
      });
      await pool.query(
        `INSERT INTO staff_lunch_offline_grants
          (grant_id, school_id, assignment_id, presenter_user_id, department_id, school_date, dtr_slot, device_thumbprint, location_policy_version, issued_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11)`,
        [grantId, presenter.schoolId, assignmentId, presenter.userId, presenter.departmentId, schoolDate, slot,
          grant.deviceThumbprint, pv, new Date(grant.claims.issuedAt), new Date(grant.claims.expiresAt)]
      );
      return { dev, assignmentId, grantId, payload: grant.payload, signature: grant.signature, policyVersion: pv };
    }

    const validGps = (capturedAt) => ({
      latitude: campusLat + 0.00005,
      longitude: campusLng + 0.00005,
      accuracyMeters: 12,
      capturedAt
    });

    // Helper: issue offline lease for a claimant teacher to produce cryptographic claimantProof
    function issueClaimantLease(user, dev, nowTs = Date.now()) {
      return issueOfflineLease({
        user: user.auth,
        sessionId: 'sess-' + user.userId,
        expiresAt: new Date(nowTs + 12 * 3600_000).toISOString(),
        devicePublicKey: dev.publicJwk,
        privateKey: signingKeyB64,
        now: nowTs
      });
    }

    // Choose a deterministic midday timestamp on `today` (or `yesterday` if today's 12:00 Manila is still in the future!)
    const nowMs = Date.now();
    const activeDate = nowMs >= manilaMs(today, '13:05') ? today : yesterday;
    const prevDate = addDaysIso(activeDate, -1);
    const amOutMs = manilaMs(activeDate, '12:00');
    const pmInMs = manilaMs(activeDate, '13:00');

    // Issue baseline valid presenter grants on activeDate (AM_OUT and PM_IN)
    const grantAmOut = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: activeDate, nowMs: manilaMs(activeDate, '08:00') });
    const grantPmIn = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'PM_IN', schoolDate: activeDate, nowMs: manilaMs(activeDate, '08:00') });
    // Also verify real live HTTP POST /offline-grant on `today` for presenter1
    const liveGrantToday = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: today });
    assert.ok(liveGrantToday.grantId && liveGrantToday.signature);

    // Also verify GET /api/offline/snapshot includes lunchQr bundle for TEACHER, DEPARTMENT_HEAD, SCHOOL_ADMIN
    const snapTeacher = await reqJson(baseUrl, 'GET', '/api/offline/snapshot', { authHeader: presenter1.auth });
    assert.equal(snapTeacher.status, 200);
    assert.ok(snapTeacher.json.data?.lunchQr?.offlineQrIssuerPublicKey?.x, 'Teacher offline snapshot must carry lunchQr issuer public key');
    assert.equal(snapTeacher.json.data.lunchQr.locationPolicy.policyVersion, sciPolicyVersion);
    assert.equal(snapTeacher.json.data.lunchQr.presenterAssignments.AM_OUT, true, 'Presenter assignment cached in snapshot');

    // =========================================================================
    // SECURITY & AUTHORIZATION SCENARIOS (23–39)
    // =========================================================================

    // Scenario 23: Unassigned teacher attempts offline Lunch QR generation
    {
      const dev = makeDeviceKey();
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-grant', {
        authHeader: unassignedTeacher.auth,
        body: { slot: 'AM_OUT', devicePublicKey: dev.publicJwk }
      });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'NOT_ASSIGNED_PRESENTER');
      record(23, 'Unassigned teacher attempts offline Lunch QR generation', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 24: Revoked presenter generates offline Lunch QR (before generation -> 410; after capture before sync -> review)
    {
      const pRev = await mkSciTeacher('prev24', 'Revoked Presenter 24');
      const gRev = await assignAndIssueGrant({ presenter: pRev, dh: dhSci, slot: 'AM_OUT', schoolDate: activeDate, nowMs: manilaMs(activeDate, '08:00') });
      const claimant24a = await mkSciTeacher('clm24a', 'Claimant 24a');
      const claimant24b = await mkSciTeacher('clm24b', 'Claimant 24b');

      // Token generated at 12:00 BEFORE revocation at 12:05
      const tokBefore = buildSignedOfflineToken({
        grantPayload: gRev.payload, grantSignature: gRev.signature, deviceKey: gRev.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      // Token generated at 12:10 AFTER revocation at 12:05
      const tokAfter = buildSignedOfflineToken({
        grantPayload: gRev.payload, grantSignature: gRev.signature, deviceKey: gRev.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs + 600_000 - 2000), issuedAt: amOutMs + 600_000
      });
      await pool.query('UPDATE staff_lunch_offline_grants SET revoked_at=$2 WHERE grant_id=$1', [gRev.grantId, new Date(amOutMs + 300_000)]);

      // After-revocation token MUST be rejected with 410 PRESENTER_GRANT_REVOKED
      const rAfter = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: claimant24a.auth,
        body: {
          operationId: 'op-24-after-' + tag,
          grantPayload: gRev.payload, grantSignature: gRev.signature,
          tokenPayload: tokAfter.tokenPayload, tokenSignature: tokAfter.tokenSignature,
          capturedAtDevice: amOutMs + 605_000, location: validGps(amOutMs + 604_000)
        }
      });
      assert.equal(rAfter.status, 410);
      assert.equal(rAfter.json.code, 'PRESENTER_GRANT_REVOKED');

      // Before-revocation token synced after revocation MUST route to review (never silently accepted or dropped)
      const rBefore = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: claimant24b.auth,
        body: {
          operationId: 'op-24-before-' + tag,
          grantPayload: gRev.payload, grantSignature: gRev.signature,
          tokenPayload: tokBefore.tokenPayload, tokenSignature: tokBefore.tokenSignature,
          capturedAtDevice: amOutMs + 4000, location: validGps(amOutMs + 3000)
        }
      });
      assert.equal(rBefore.status, 201);
      assert.equal(rBefore.json.status, 'PENDING_VERIFICATION');
      assert.ok(rBefore.json.flags.includes('PRESENTER_REVOKED_BEFORE_SYNC'));
      record(24, 'Revoked presenter offline QR (post-revocation rejected 410; pre-revocation routed to review)', {
        httpStatus: `${rAfter.status}/${rBefore.status}`, securityOutcome: `${rAfter.json.code} + PRESENTER_REVOKED_BEFORE_SYNC`
      });
    }

    // Scenario 25: Expired presenter authorization
    {
      const pExp = await mkSciTeacher('pexp25', 'Expired Grant Presenter');
      const gExp = await assignAndIssueGrant({
        presenter: pExp, dh: dhSci, slot: 'AM_OUT', schoolDate: activeDate,
        nowMs: manilaMs(activeDate, '08:00'), customExpiresAt: manilaMs(activeDate, '10:00')
      });
      const tok = buildSignedOfflineToken({
        grantPayload: gExp.payload, grantSignature: gExp.signature, deviceKey: gExp.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const clm = await mkSciTeacher('clm25', 'Claimant 25');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-25-' + tag, grantPayload: gExp.payload, grantSignature: gExp.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 5000, location: validGps(amOutMs + 4000)
        }
      });
      assert.equal(r.status, 410);
      assert.equal(r.json.code, 'EXPIRED_PRESENTER_GRANT');
      record(25, 'Expired presenter authorization rejected', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 26: Expired QR token (captured after 60s TTL)
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 1000), issuedAt: amOutMs, ttlMs: 60_000
      });
      const clm = await mkSciTeacher('clm26', 'Claimant 26');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-26-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 160_000, location: validGps(amOutMs + 159_000)
        }
      });
      assert.equal(r.status, 410);
      assert.equal(r.json.code, 'EXPIRED_QR_TOKEN');
      record(26, 'Expired QR token rejected', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 27: Screenshot reuse / replay attack (same nonce submitted with new operationId)
    {
      const clm = await mkSciTeacher('clm27', 'Claimant 27');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const first = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-27-first-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(first.status, 201);
      assert.equal(first.json.status, 'VERIFIED');
      const replay = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-27-replay-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 8000, location: validGps(amOutMs + 7000)
        }
      });
      assert.equal(replay.status, 409);
      assert.equal(replay.json.code, 'QR_TOKEN_REPLAYED');
      record(27, 'Screenshot reuse / replay attack blocked by nonce guard', { httpStatus: replay.status, securityOutcome: replay.json.code });
    }

    // Scenario 28: Tampered QR payload
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const tamperedObj = { ...tok.tokenObj, issuedAt: amOutMs - 600_000 };
      const tamperedPayload = base64url(JSON.stringify(tamperedObj));
      const clm = await mkSciTeacher('clm28', 'Claimant 28');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-28-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tamperedPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'INVALID_TOKEN_SIGNATURE');
      record(28, 'Tampered QR payload fails cryptographic signature verification', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 29: Forged QR signature (attacker's own ECDSA keypair)
    {
      const attackerDev = makeDeviceKey();
      const forged = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: attackerDev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const clm = await mkSciTeacher('clm29', 'Claimant 29');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-29-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: forged.tokenPayload, tokenSignature: forged.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'INVALID_TOKEN_SIGNATURE');
      record(29, 'Forged QR signature from attacker key rejected', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 30: Wrong school QR scan (School B teacher scans School A QR)
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: teacherSchoolB.auth,
        body: {
          operationId: 'op-30-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'SCHOOL_MISMATCH');
      record(30, 'Wrong school QR scan rejected with strict tenant isolation', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 31: Wrong department QR scan (Math teacher scans Science QR)
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: teacherMath.auth,
        body: {
          operationId: 'op-31-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'DEPARTMENT_MISMATCH');
      record(31, 'Wrong department QR scan rejected', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 32: Wrong date QR scan (token declares different Manila date than grant)
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: prevDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const clm = await mkSciTeacher('clm32', 'Claimant 32');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-32-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'INVALID_TOKEN_CLAIMS');
      record(32, 'Wrong date QR scan rejected', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 33: Wrong slot QR scan (attempting AM_IN or PM_OUT via grant & token)
    {
      const dev = makeDeviceKey();
      const gBadSlot = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-grant', {
        authHeader: presenter1.auth, body: { slot: 'AM_IN', devicePublicKey: dev.publicJwk }
      });
      assert.equal(gBadSlot.status, 400);
      const tokBadSlot = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'PM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const clm = await mkSciTeacher('clm33', 'Claimant 33');
      const rBad = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-33-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokBadSlot.tokenPayload, tokenSignature: tokBadSlot.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rBad.status, 400);
      assert.equal(rBad.json.code, 'INVALID_TOKEN_CLAIMS');
      record(33, 'Wrong slot (AM_IN / PM_OUT) blocked on both grant issuance and redemption', { httpStatus: `${gBadSlot.status}/${rBad.status}`, securityOutcome: rBad.json.code });
    }

    // Scenario 34: Teacher attempting to scan for another teacher (expectedStaffUserId mismatch + cross-account claimantProof)
    {
      const clmA = await mkSciTeacher('clm34a', 'Claimant 34a');
      const clmB = await mkSciTeacher('clm34b', 'Claimant 34b');
      const devA = makeDeviceKey();
      const leaseA = issueClaimantLease(clmA, devA, amOutMs - 3600_000);
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const proofForA = buildClaimantProof({
        lease: leaseA, deviceKey: devA, operationId: 'op-34-proof-' + tag,
        grantPayload: grantAmOut.payload, tokenPayload: tok.tokenPayload, capturedAtDevice: amOutMs + 3000
      });
      // B tries to submit with expectedStaffUserId = A -> 409 ACCOUNT_MISMATCH
      const rMismatch = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmB.auth,
        body: {
          operationId: 'op-34-mis-' + tag, expectedStaffUserId: clmA.userId,
          grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rMismatch.status, 409);
      assert.equal(rMismatch.json.code, 'ACCOUNT_MISMATCH');

      // B strips expectedStaffUserId and tries to replay A's claimantProof -> 403 INVALID_CLAIMANT_PROOF
      const rProof = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmB.auth,
        body: {
          operationId: 'op-34-proof-' + tag, claimantProof: proofForA,
          grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rProof.status, 403);
      assert.equal(rProof.json.code, 'INVALID_CLAIMANT_PROOF');
      record(34, 'Teacher cannot scan or sync for another teacher (account binding + claimantProof enforced)', {
        httpStatus: `${rMismatch.status}/${rProof.status}`, securityOutcome: `${rMismatch.json.code} + ${rProof.json.code}`
      });
    }

    // Scenario 35: Presenter attempting self-scan offline -> routed to review, never auto-verified
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: presenter1.auth,
        body: {
          operationId: 'op-35-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('SELF_SCAN_BY_PRESENTER'));
      record(35, 'Presenter self-scan offline routed to review (never auto-verified)', {
        httpStatus: r.status, dbOutcome: r.json.status, securityOutcome: 'SELF_SCAN_BY_PRESENTER'
      });
    }

    // Scenario 36: Non-staff roles (Student, Parent, Gatekeeper, Principal) attempting Lunch QR grant or redeem
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const nonStaffAuths = [
        { type: 'STUDENT', schoolId: schoolA, studentId: 'STU-1', role: 'STUDENT' },
        parentA.auth,
        gatekeeperA.auth,
        principalA.auth
      ];
      for (const a of nonStaffAuths) {
        const gRes = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-grant', {
          authHeader: a, body: { slot: 'AM_OUT', devicePublicKey: makeDeviceKey().publicJwk }
        });
        assert.equal(gRes.status, 403, `Role ${a.role} must be blocked from offline-grant`);
        const rRes = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
          authHeader: a,
          body: {
            operationId: 'op-36-' + a.role + '-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
            tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
            capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
          }
        });
        assert.equal(rRes.status, 403, `Role ${a.role} must be blocked from offline-redeem`);
      }
      record(36, 'Non-staff roles (STUDENT, PARENT, GATE_KEEPER, PRINCIPAL) blocked from Lunch QR grant and redeem', {
        httpStatus: 403, securityOutcome: 'ALL_4_ROLES_FORBIDDEN'
      });
    }

    // Scenario 37: Suspended / inactive account attempting offline Lunch QR sync
    {
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: teacherSuspended.auth,
        body: {
          operationId: 'op-37-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'ACCOUNT_INACTIVE');
      record(37, 'Suspended/inactive account rejected at sync time', { httpStatus: r.status, securityOutcome: r.json.code });
    }

    // Scenario 38: Device clock moved backward/forward (moderate drift -> review; severe clock manipulation -> 400 rejected)
    {
      const tok1 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const clm38a = await mkSciTeacher('clm38a', 'Claimant 38a');
      // Device clock moved 25 minutes backward -> rejected with CLOCK_MANIPULATION_DETECTED
      const rExtreme = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm38a.auth,
        body: {
          operationId: 'op-38-ext-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok1.tokenPayload, tokenSignature: tok1.tokenSignature,
          capturedAtDevice: amOutMs - 25 * 60_000, location: validGps(amOutMs - 25 * 60_000)
        }
      });
      assert.equal(rExtreme.status, 400);
      assert.equal(rExtreme.json.code, 'CLOCK_MANIPULATION_DETECTED');

      // Device clock ahead by 90s (outside 60s token TTL, triggers EXPIRED_QR_TOKEN) vs slightly backward by 3m -> CLOCK_DRIFT_REVIEW
      const clm38b = await mkSciTeacher('clm38b', 'Claimant 38b');
      const tok2 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const rDrift = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm38b.auth,
        body: {
          operationId: 'op-38-drift-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok2.tokenPayload, tokenSignature: tok2.tokenSignature,
          capturedAtDevice: amOutMs - 30_000, location: validGps(amOutMs - 30_000)
        }
      });
      assert.equal(rDrift.status, 201);
      assert.equal(rDrift.json.status, 'PENDING_VERIFICATION');
      assert.ok(rDrift.json.flags.includes('CLOCK_DRIFT_REVIEW'));
      record(38, 'Device clock manipulation blocked (400) and moderate drift routed to review', {
        httpStatus: `${rExtreme.status}/${rDrift.status}`, securityOutcome: `${rExtreme.json.code} + CLOCK_DRIFT_REVIEW`
      });
    }

    // Scenario 39: Presenter deactivated after offline capture -> PRESENTER_STATUS_CHANGED review
    {
      const pDeact = await mkSciTeacher('pdeact39', 'Deactivated Presenter');
      const gDeact = await assignAndIssueGrant({ presenter: pDeact, dh: dhSci, slot: 'AM_OUT', schoolDate: activeDate, nowMs: manilaMs(activeDate, '08:00') });
      const tok = buildSignedOfflineToken({
        grantPayload: gDeact.payload, grantSignature: gDeact.signature, deviceKey: gDeact.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      await pool.query('UPDATE school_users SET active=FALSE WHERE user_id=$1', [pDeact.userId]);
      const clm = await mkSciTeacher('clm39', 'Claimant 39');
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-39-' + tag, grantPayload: gDeact.payload, grantSignature: gDeact.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 4000, location: validGps(amOutMs + 3000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('PRESENTER_STATUS_CHANGED'));
      record(39, 'Presenter deactivated after offline capture routed to review', {
        httpStatus: r.status, dbOutcome: r.json.status, securityOutcome: 'PRESENTER_STATUS_CHANGED'
      });
    }

    // =========================================================================
    // LOCATION VERIFICATION SCENARIOS (40–47)
    // =========================================================================

    // Scenario 40: Valid GPS inside approved department location
    {
      const clm = await mkSciTeacher('clm40', 'Claimant 40');
      const devC = makeDeviceKey();
      const leaseC = issueClaimantLease(clm, devC, amOutMs - 3600_000);
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const opId = 'op-40-' + tag;
      const proof = buildClaimantProof({
        lease: leaseC, deviceKey: devC, operationId: opId,
        grantPayload: grantAmOut.payload, tokenPayload: tok.tokenPayload, capturedAtDevice: amOutMs + 3000
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: opId, claimantProof: proof,
          grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'VERIFIED');
      record(40, 'Valid GPS inside approved department location auto-verified', { httpStatus: r.status, dbOutcome: r.json.status });
    }

    // Scenario 41: Weak GPS accuracy overlapping boundary -> PENDING_VERIFICATION
    {
      const clm = await mkSciTeacher('clm41', 'Claimant 41');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-41-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000,
          location: { latitude: campusLat, longitude: campusLng, accuracyMeters: 160, capturedAt: amOutMs + 2000 }
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.length > 0);
      record(41, 'Weak GPS accuracy routed to review (never auto-certified)', { httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags });
    }

    // Scenario 42 & 43: GPS permission denied / Airplane mode unavailable location -> PENDING_VERIFICATION
    for (const [scId, label, locVal] of [
      [42, 'GPS permission denied routed to review', null],
      [43, 'Airplane mode / unavailable GPS routed to review', { unavailable: true }]
    ]) {
      const clm = await mkSciTeacher('clm' + scId, 'Claimant ' + scId);
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: `op-${scId}-${tag}`, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: locVal
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('LOCATION_NOT_AVAILABLE') || r.json.flags.includes('LOCATION_EVIDENCE_INVALID'));
      record(scId, label, { httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags });
    }

    // Scenario 44: Stale GPS reading (>30s old on presenter / >120s on claimant)
    {
      const clm = await mkSciTeacher('clm44', 'Claimant 44');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate,
        presenterLocation: validGps(amOutMs - 45_000), // 45s stale (>30s limit)
        issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-44-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs - 300_000) // 5m stale
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.some(f => f.includes('STALE')));
      record(44, 'Stale GPS reading routed to review', { httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags });
    }

    // Scenario 45: Claimant outside approved department location (~300m away)
    {
      const clm = await mkSciTeacher('clm45', 'Claimant 45');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-45-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000,
          location: { latitude: campusLat + 0.003, longitude: campusLng + 0.003, accuracyMeters: 10, capturedAt: amOutMs + 2000 }
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('OUTSIDE_DEPARTMENT_AREA'));
      record(45, 'Claimant outside approved department location routed to review', { httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags });
    }

    // Scenario 46: Department location policy changed / campus relocated while offline
    {
      const clm = await mkSciTeacher('clm46', 'Claimant 46');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      // Update department radius from 100m to 120m (changes policyVersion)
      const movedPoint = { ...sciPoint, radiusMeters: 120 };
      await pool.query("UPDATE school_settings SET setting_value=$3::jsonb WHERE school_id=$1 AND setting_key=$2",
        [schoolA, 'staff_lunch_geo_' + deptSci, JSON.stringify(movedPoint)]);
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-46-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      // Restore original point immediately
      await pool.query("UPDATE school_settings SET setting_value=$3::jsonb WHERE school_id=$1 AND setting_key=$2",
        [schoolA, 'staff_lunch_geo_' + deptSci, JSON.stringify(sciPoint)]);
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('LOCATION_POLICY_CHANGED_OFFLINE'));
      record(46, 'Department location/campus policy changed offline detected via policyVersion and routed to review', {
        httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags
      });
    }

    // Scenario 47: Presenter outside department location when generating offline QR
    {
      const clm = await mkSciTeacher('clm47', 'Claimant 47');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate,
        presenterLocation: { latitude: campusLat + 0.005, longitude: campusLng, accuracyMeters: 10, capturedAt: amOutMs - 1000 },
        issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-47-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('PRESENTER_OUTSIDE_DEPARTMENT_AREA'));
      record(47, 'Presenter outside approved department location routed to review', {
        httpStatus: r.status, dbOutcome: r.json.status, flags: r.json.flags
      });
    }

    // =========================================================================
    // ATTENDANCE, DTR, OB, LEAVE, MULTI-PRESENTER, MULTI-DEPT, DELAYED SYNC, MEMO (48–70)
    // =========================================================================

    async function insertGateSlot(staffUser, slot, schoolDate, hhmm, source = 'GATEKEEPER', method = 'GUARD_PHOTO') {
      await pool.query(
        `INSERT INTO staff_attendance_events
          (event_id, school_id, staff_user_id, event_kind, dtr_slot, school_date, occurred_at, source, verification_status, verification_method, actor_user_id, client_event_key)
         VALUES($1,$2,$3,'DTR_SLOT',$4,$5::date,$6,$7,'VERIFIED',$8,$3,$9)`,
        [crypto.randomUUID(), staffUser.schoolId, staffUser.userId, slot, schoolDate, new Date(manilaMs(schoolDate, hhmm)), source, method, crypto.randomUUID()]
      );
    }

    async function readVerifiedSlots(staffUser, schoolDate) {
      const r = await pool.query(
        `SELECT dtr_slot, to_char(occurred_at AT TIME ZONE 'Asia/Manila', 'HH24:MI') AS hhmm, source, verification_status
         FROM staff_attendance_events
         WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND event_kind='DTR_SLOT' AND verification_status='VERIFIED'`,
        [staffUser.schoolId, staffUser.userId, schoolDate]
      );
      return Object.fromEntries(r.rows.map(x => [x.dtr_slot, x.hhmm]));
    }

    // Scenario 48: Normal AM_OUT offline scan + Gatekeeper AM_IN -> Form 48 AM session = 0.5 day with original capture time
    {
      const clm = await mkSciTeacher('clm48', 'Claimant 48');
      await insertGateSlot(clm, 'AM_IN', activeDate, '07:25');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-48-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 4000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'VERIFIED');
      const slots = await readVerifiedSlots(clm, activeDate);
      assert.equal(slots.AM_OUT, '12:00', 'AM_OUT occurred_at must preserve original capture time 12:00, not sync time');
      assert.equal(slots.PM_IN, undefined, 'AM_OUT must never accidentally generate PM_IN');
      assert.equal(slots.PM_OUT, undefined, 'AM_OUT must never accidentally generate PM_OUT');
      const f48 = summarizeForm48({
        month: activeDate.slice(0, 7), today: activeDate,
        settings: { workdays: [0, 1, 2, 3, 4, 5, 6], regularHours: stdHours, saturdayHours: stdHours, dayReviews: {} },
        records: [{ date: activeDate, slots }]
      });
      const dayRow = f48.assessments.find(a => a.date === activeDate);
      assert.equal(f48.summary.daysPresent, 0.5);
      assert.equal(dayRow.lateMinutes, 0);
      assert.equal(dayRow.undertimeMinutes, 0);
      record(48, 'Normal AM_OUT offline scan + Form 48 AM session computation', {
        httpStatus: r.status, dbOutcome: 'VERIFIED @ 12:00', dtrOutcome: 'daysPresent=0.5, late=0, undertime=0'
      });
    }

    // Scenario 49: Normal PM_IN offline scan (13:07 -> 7 min tardy) completing all 4 slots -> Form 48 = 1.0 full day
    {
      const clm = await mkSciTeacher('clm49', 'Claimant 49');
      await insertGateSlot(clm, 'AM_IN', activeDate, '07:30');
      await insertGateSlot(clm, 'AM_OUT', activeDate, '12:00');
      await insertGateSlot(clm, 'PM_OUT', activeDate, '16:35');
      const pmInLateMs = manilaMs(activeDate, '13:07');
      const tok = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(pmInLateMs - 2000), issuedAt: pmInLateMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-49-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: pmInLateMs + 3000, location: validGps(pmInLateMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'VERIFIED');
      const slots = await readVerifiedSlots(clm, activeDate);
      assert.equal(slots.PM_IN, '13:07');
      const f48 = summarizeForm48({
        month: activeDate.slice(0, 7), today: activeDate,
        settings: { workdays: [0, 1, 2, 3, 4, 5, 6], regularHours: stdHours, saturdayHours: stdHours, dayReviews: {} },
        records: [{ date: activeDate, slots }]
      });
      const dayRow = f48.assessments.find(a => a.date === activeDate);
      assert.equal(dayRow.status, 'VERIFIED');
      assert.equal(f48.summary.daysPresent, 1);
      assert.equal(dayRow.lateMinutes, 7, 'Form 48 must compute exact 7 min tardiness from original capture time 13:07');
      assert.equal(dayRow.undertimeMinutes, 0);
      record(49, 'Normal PM_IN offline scan completes 4-slot Form 48 DTR with exact capture-time tardiness', {
        httpStatus: r.status, dbOutcome: 'VERIFIED @ 13:07', dtrOutcome: 'status=VERIFIED, daysPresent=1.0, late=7m'
      });
    }

    // Scenario 50 & 51: Duplicate AM_OUT scan + Duplicate PM_IN across two devices + Idempotent retry
    {
      const clm = await mkSciTeacher('clm50', 'Claimant 50-51');
      // First AM_OUT
      const tokA1 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r1 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-50-a1-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokA1.tokenPayload, tokenSignature: tokA1.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r1.status, 201);
      // Second AM_OUT (new token nonce, new opId) -> DUPLICATE
      const tokA2 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs + 28_000), issuedAt: amOutMs + 30_000
      });
      const r2 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-50-a2-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokA2.tokenPayload, tokenSignature: tokA2.tokenSignature,
          capturedAtDevice: amOutMs + 33_000, location: validGps(amOutMs + 32_000)
        }
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.outcome, 'DUPLICATE');
      assert.equal(r2.json.alreadyRecorded, true);

      // PM_IN from device 1, idempotent retry, then PM_IN from device 2 -> DUPLICATE
      const tokP1 = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(pmInMs - 2000), issuedAt: pmInMs
      });
      const p1 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-51-p1-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tokP1.tokenPayload, tokenSignature: tokP1.tokenSignature,
          capturedAtDevice: pmInMs + 3000, location: validGps(pmInMs + 2000)
        }
      });
      assert.equal(p1.status, 201);
      // Idempotent retry with SAME operationId
      const p1Retry = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-51-p1-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tokP1.tokenPayload, tokenSignature: tokP1.tokenSignature,
          capturedAtDevice: pmInMs + 3000, location: validGps(pmInMs + 2000)
        }
      });
      assert.equal(p1Retry.status, 200);
      assert.equal(p1Retry.json.alreadyRecorded, true);
      assert.equal(p1Retry.json.eventId, p1.json.eventId);

      // Second device scans another PM_IN token -> DUPLICATE
      const tokP2 = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(pmInMs + 28_000), issuedAt: pmInMs + 30_000
      });
      const p2 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-51-p2-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tokP2.tokenPayload, tokenSignature: tokP2.tokenSignature,
          capturedAtDevice: pmInMs + 33_000, location: validGps(pmInMs + 32_000)
        }
      });
      assert.equal(p2.status, 200);
      assert.equal(p2.json.outcome, 'DUPLICATE');

      const cnt = await pool.query(
        "SELECT dtr_slot, COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND verification_status='VERIFIED' GROUP BY dtr_slot",
        [schoolA, clm.userId, activeDate]
      );
      assert.ok(cnt.rows.every(x => x.c === 1));
      record(50, 'Duplicate AM_OUT offline scan prevented cleanly', { httpStatus: r2.status, dbOutcome: '1 verified AM_OUT row' });
      record(51, 'Duplicate PM_IN across two devices + idempotent retry handled cleanly', { httpStatus: p2.status, dbOutcome: '1 verified PM_IN row' });
    }

    // Scenarios 52, 53, 54: Existing Gatekeeper / Online Lunch QR / Approved Missing-Scan before offline sync -> DUPLICATE
    for (const [scId, label, slot, src, meth, gObj, tMs] of [
      [52, 'Offline Lunch QR when Gatekeeper already recorded AM_OUT -> DUPLICATE', 'AM_OUT', 'GATEKEEPER', 'GUARD_PHOTO', grantAmOut, amOutMs],
      [53, 'Offline Lunch QR when online Lunch QR already recorded PM_IN -> DUPLICATE', 'PM_IN', 'SELF_SERVICE', 'ROTATING_QR', grantPmIn, pmInMs],
      [54, 'Offline Lunch QR when missing-scan correction approved before sync -> DUPLICATE', 'AM_OUT', 'AUTHORIZED_CORRECTION', 'MANUAL_REVIEW', grantAmOut, amOutMs]
    ]) {
      const clm = await mkSciTeacher('clm' + scId, 'Claimant ' + scId);
      await insertGateSlot(clm, slot, activeDate, slot === 'AM_OUT' ? '12:00' : '13:00', src, meth);
      const tok = buildSignedOfflineToken({
        grantPayload: gObj.payload, grantSignature: gObj.signature, deviceKey: gObj.dev,
        slot, schoolDate: activeDate, presenterLocation: validGps(tMs - 2000), issuedAt: tMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: `op-${scId}-${tag}`, grantPayload: gObj.payload, grantSignature: gObj.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: tMs + 3000, location: validGps(tMs + 2000)
        }
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.outcome, 'DUPLICATE');
      record(scId, label, { httpStatus: r.status, dbOutcome: 'DUPLICATE (existing row preserved)' });
    }

    // Scenario 55: Offline PM_IN before AM_OUT chronology conflict -> PENDING_VERIFICATION
    {
      const clm = await mkSciTeacher('clm55', 'Claimant 55');
      await insertGateSlot(clm, 'AM_OUT', activeDate, '12:45');
      const earlyPmInMs = manilaMs(activeDate, '12:30');
      const tok = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(earlyPmInMs - 2000), issuedAt: earlyPmInMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-55-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: earlyPmInMs + 3000, location: validGps(earlyPmInMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('PM_IN_BEFORE_AM_OUT'));
      record(55, 'Offline PM_IN before AM_OUT chronology conflict routed to review', { httpStatus: r.status, flags: r.json.flags });
    }

    // Scenario 56: Offline AM_OUT before AM_IN chronology conflict -> PENDING_VERIFICATION
    {
      const clm = await mkSciTeacher('clm56', 'Claimant 56');
      await insertGateSlot(clm, 'AM_IN', activeDate, '11:30');
      const earlyAmOutMs = manilaMs(activeDate, '11:15');
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(earlyAmOutMs - 2000), issuedAt: earlyAmOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-56-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: earlyAmOutMs + 3000, location: validGps(earlyAmOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('AM_OUT_BEFORE_AM_IN'));
      record(56, 'Offline AM_OUT before AM_IN chronology conflict routed to review', { httpStatus: r.status, flags: r.json.flags });
    }

    // Scenario 57: Approved full-day leave -> PENDING_VERIFICATION (APPROVED_LEAVE_CONFLICT)
    {
      const clm = await mkSciTeacher('clm57', 'Claimant 57');
      await pool.query(
        `INSERT INTO staff_form48_approved_leaves(leave_id, school_id, staff_user_id, leave_type, start_date, end_date, approval_reference, recorded_by_user_id, leave_session)
         VALUES($1,$2,$3,'VACATION',$4::date,$4::date,'REF-57',$5,'FULL')`,
        [crypto.randomUUID(), schoolA, clm.userId, activeDate, adminA.userId]
      );
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-57-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('APPROVED_LEAVE_CONFLICT'));
      record(57, 'Approved full-day leave routes offline Lunch QR to review without corrupting Form 48', { httpStatus: r.status, flags: r.json.flags });
    }

    // Scenario 58: Approved half-day AM leave -> PM_IN allowed (VERIFIED), AM_OUT blocked (APPROVED_LEAVE_CONFLICT)
    {
      const clm = await mkSciTeacher('clm58', 'Claimant 58');
      await pool.query(
        `INSERT INTO staff_form48_approved_leaves(leave_id, school_id, staff_user_id, leave_type, start_date, end_date, approval_reference, recorded_by_user_id, leave_session, session_start, session_end)
         VALUES($1,$2,$3,'SICK',$4::date,$4::date,'REF-58',$5,'AM','07:30','12:00')`,
        [crypto.randomUUID(), schoolA, clm.userId, activeDate, adminA.userId]
      );
      const tokPm = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(pmInMs - 2000), issuedAt: pmInMs
      });
      const rPm = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-58-pm-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tokPm.tokenPayload, tokenSignature: tokPm.tokenSignature,
          capturedAtDevice: pmInMs + 3000, location: validGps(pmInMs + 2000)
        }
      });
      assert.equal(rPm.status, 201);
      assert.equal(rPm.json.status, 'VERIFIED', `PM_IN must be allowed on AM half-day leave; got ${JSON.stringify(rPm.json)}`);

      const tokAm = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const rAm = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-58-am-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokAm.tokenPayload, tokenSignature: tokAm.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rAm.status, 201);
      assert.equal(rAm.json.status, 'PENDING_VERIFICATION');
      assert.ok(rAm.json.flags.includes('APPROVED_LEAVE_CONFLICT'));
      record(58, 'Half-day AM leave allows PM_IN (VERIFIED) and routes AM_OUT to review', {
        dbOutcome: `PM_IN=${rPm.json.status}, AM_OUT=${rAm.json.status}`
      });
    }

    // Scenario 59: Approved half-day PM leave -> AM_OUT allowed (VERIFIED), PM_IN blocked (APPROVED_LEAVE_CONFLICT)
    {
      const clm = await mkSciTeacher('clm59', 'Claimant 59');
      await pool.query(
        `INSERT INTO staff_form48_approved_leaves(leave_id, school_id, staff_user_id, leave_type, start_date, end_date, approval_reference, recorded_by_user_id, leave_session, session_start, session_end)
         VALUES($1,$2,$3,'SICK',$4::date,$4::date,'REF-59',$5,'PM','13:00','16:30')`,
        [crypto.randomUUID(), schoolA, clm.userId, activeDate, adminA.userId]
      );
      const tokAm = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const rAm = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-59-am-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokAm.tokenPayload, tokenSignature: tokAm.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rAm.status, 201);
      assert.equal(rAm.json.status, 'VERIFIED', `AM_OUT must be allowed on PM half-day leave; got ${JSON.stringify(rAm.json)}`);

      const tokPm = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(pmInMs - 2000), issuedAt: pmInMs
      });
      const rPm = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-59-pm-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tokPm.tokenPayload, tokenSignature: tokPm.tokenSignature,
          capturedAtDevice: pmInMs + 3000, location: validGps(pmInMs + 2000)
        }
      });
      assert.equal(rPm.status, 201);
      assert.equal(rPm.json.status, 'PENDING_VERIFICATION');
      assert.ok(rPm.json.flags.includes('APPROVED_LEAVE_CONFLICT'));
      record(59, 'Half-day PM leave allows AM_OUT (VERIFIED) and routes PM_IN to review', {
        dbOutcome: `AM_OUT=${rAm.json.status}, PM_IN=${rPm.json.status}`
      });
    }

    // Scenario 60: Approved full-day Official Business -> PENDING_VERIFICATION (APPROVED_OB_CONFLICT)
    {
      const clm = await mkSciTeacher('clm60', 'Claimant 60');
      await pool.query(
        `INSERT INTO staff_official_business_requests(school_id, staff_user_id, department_id, purpose, destination, starts_at, ends_at, status)
         VALUES($1,$2,$3,'Regional Seminar','DepEd RO',$4,$5,'APPROVED')`,
        [schoolA, clm.userId, deptSci, new Date(manilaMs(activeDate, '07:30')), new Date(manilaMs(activeDate, '16:30'))]
      );
      const tok = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-60-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'PENDING_VERIFICATION');
      assert.ok(r.json.flags.includes('APPROVED_OB_CONFLICT'));
      record(60, 'Approved full-day Official Business routes overlapping offline Lunch QR to review', { httpStatus: r.status, flags: r.json.flags });
    }

    // Scenario 61: Partial-day OB (morning OB ending 11:30 allows 12:00 AM_OUT; verified extended OB to 12:30 blocks 12:00 AM_OUT)
    {
      const clmA = await mkSciTeacher('clm61a', 'Claimant 61a');
      await pool.query(
        `INSERT INTO staff_official_business_requests(school_id, staff_user_id, department_id, purpose, destination, starts_at, ends_at, status)
         VALUES($1,$2,$3,'Morning Division Meeting','Division Office',$4,$5,'APPROVED')`,
        [schoolA, clmA.userId, deptSci, new Date(manilaMs(activeDate, '08:00')), new Date(manilaMs(activeDate, '11:30'))]
      );
      const tokA = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const rA = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmA.auth,
        body: {
          operationId: 'op-61a-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokA.tokenPayload, tokenSignature: tokA.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rA.status, 201);
      assert.equal(rA.json.status, 'VERIFIED');

      // Extended OB (ends_at 11:30 but completion_status='VERIFIED' at 12:30)
      const clmB = await mkSciTeacher('clm61b', 'Claimant 61b');
      await pool.query(
        `INSERT INTO staff_official_business_requests(school_id, staff_user_id, department_id, purpose, destination, starts_at, ends_at, status, completion_status, completion_at, completion_reference)
         VALUES($1,$2,$3,'Extended Division Meeting','Division Office',$4,$5,'APPROVED','VERIFIED',$6,'OB-CERT-61B')`,
        [schoolA, clmB.userId, deptSci, new Date(manilaMs(activeDate, '08:00')), new Date(manilaMs(activeDate, '11:30')), new Date(manilaMs(activeDate, '12:30'))]
      );
      const tokB = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const rB = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmB.auth,
        body: {
          operationId: 'op-61b-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tokB.tokenPayload, tokenSignature: tokB.tokenSignature,
          capturedAtDevice: amOutMs + 3000, location: validGps(amOutMs + 2000)
        }
      });
      assert.equal(rB.status, 201);
      assert.equal(rB.json.status, 'PENDING_VERIFICATION');
      assert.ok(rB.json.flags.includes('APPROVED_OB_CONFLICT'));
      record(61, 'Partial-day OB non-overlapping verified; verified extended OB overlap routed to review', {
        dbOutcome: `nonOverlap=${rA.json.status}, extendedOverlap=${rB.json.status}`
      });
    }

    // Scenario 62: Individual custom employee schedule (early shift: AM_IN 06:00, AM_OUT 10:30, PM_IN 11:30, PM_OUT 15:00)
    {
      const clm = await mkSciTeacher('clm62', 'Claimant 62 Custom Schedule');
      const customHours = { AM_IN: '06:00', AM_OUT: '10:30', PM_IN: '11:30', PM_OUT: '15:00' };
      await pool.query(
        `INSERT INTO staff_form48_employee_schedules(school_id, staff_user_id, workdays, regular_hours, saturday_hours, updated_by_user_id)
         VALUES($1,$2,ARRAY[0,1,2,3,4,5,6],$3::jsonb,$3::jsonb,$4)`,
        [schoolA, clm.userId, JSON.stringify(customHours), adminA.userId]
      );
      // Scan PM_IN at 11:30 (which would be OUTSIDE_OFFICIAL_DTR_SLOT under school default 12:00/13:00, but valid under custom schedule!)
      const customPmInMs = manilaMs(activeDate, '11:30');
      const tok = buildSignedOfflineToken({
        grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature, deviceKey: grantPmIn.dev,
        slot: 'PM_IN', schoolDate: activeDate, presenterLocation: validGps(customPmInMs - 2000), issuedAt: customPmInMs
      });
      const r = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm.auth,
        body: {
          operationId: 'op-62-' + tag, grantPayload: grantPmIn.payload, grantSignature: grantPmIn.signature,
          tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
          capturedAtDevice: customPmInMs + 3000, location: validGps(customPmInMs + 2000)
        }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.status, 'VERIFIED', `Custom employee schedule 11:30 PM_IN must be VERIFIED; got ${JSON.stringify(r.json)}`);
      record(62, 'Individual custom employee schedule honored over school defaults', { httpStatus: r.status, dbOutcome: r.json.status });
    }

    // Scenario 63: Multiple authorized presenters simultaneously in same department + independent revocation
    {
      const g2 = await assignAndIssueGrant({ presenter: presenter2, dh: dhSci, slot: 'AM_OUT', schoolDate: activeDate, nowMs: manilaMs(activeDate, '08:00') });
      const clmA = await mkSciTeacher('clm63a', 'Claimant 63a');
      const clmB = await mkSciTeacher('clm63b', 'Claimant 63b');
      const tok1 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs - 2000), issuedAt: amOutMs
      });
      const tok2 = buildSignedOfflineToken({
        grantPayload: g2.payload, grantSignature: g2.signature, deviceKey: g2.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs + 5000), issuedAt: amOutMs + 7000
      });
      // Teacher A scans Presenter 1 then Presenter 2 -> 1st VERIFIED, 2nd DUPLICATE (zero duplicate DTR!)
      const rA1 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmA.auth,
        body: {
          operationId: 'op-63-a1-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok1.tokenPayload, tokenSignature: tok1.tokenSignature,
          capturedAtDevice: amOutMs + 2000, location: validGps(amOutMs + 1000)
        }
      });
      const rA2 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmA.auth,
        body: {
          operationId: 'op-63-a2-' + tag, grantPayload: g2.payload, grantSignature: g2.signature,
          tokenPayload: tok2.tokenPayload, tokenSignature: tok2.tokenSignature,
          capturedAtDevice: amOutMs + 10_000, location: validGps(amOutMs + 9000)
        }
      });
      assert.equal(rA1.json.status, 'VERIFIED');
      assert.equal(rA2.json.outcome, 'DUPLICATE');

      // Revoke Presenter 2; Teacher B scans Presenter 1 -> STILL VERIFIED (unrelated presenter unaffected!)
      await pool.query('UPDATE staff_lunch_offline_grants SET revoked_at=NOW() WHERE grant_id=$1', [g2.grantId]);
      const tok1b = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(amOutMs + 15_000), issuedAt: amOutMs + 17_000
      });
      const rB = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clmB.auth,
        body: {
          operationId: 'op-63-b-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok1b.tokenPayload, tokenSignature: tok1b.tokenSignature,
          capturedAtDevice: amOutMs + 20_000, location: validGps(amOutMs + 19_000)
        }
      });
      assert.equal(rB.json.status, 'VERIFIED');
      record(63, 'Multiple presenters in same department work independently with zero duplicate DTR and isolated revocation', {
        dbOutcome: 'Presenter1=VERIFIED, Presenter2_dup=DUPLICATE, PostRevoke_P1=VERIFIED'
      });
    }

    // Scenario 64: Multiple departments concurrently (4 departments x 10 teachers = 40 parallel offline syncs)
    {
      const depts = [
        { id: deptSci, dh: dhSci, pt: sciPoint },
        { id: deptMath, dh: dhMath, pt: deptPointFor(campusLat + 0.0002, campusLng + 0.0002, 100) },
        { id: deptEng, dh: dhEng, pt: deptPointFor(campusLat - 0.0002, campusLng + 0.0002, 100) },
        { id: deptFil, dh: dhFil, pt: deptPointFor(campusLat + 0.0002, campusLng - 0.0002, 100) }
      ];
      const jobs = [];
      for (let dIdx = 0; dIdx < depts.length; dIdx++) {
        const d = depts[dIdx];
        const pres = await mkUser(schoolA, d.id, 'TEACHER', `cpres_${dIdx}`, `Conc Presenter ${dIdx}`);
        const g = await assignAndIssueGrant({ presenter: pres, dh: d.dh, slot: 'PM_IN', schoolDate: activeDate, deptPoint: d.pt, nowMs: manilaMs(activeDate, '08:00') });
        const gps = { latitude: d.pt.latitude, longitude: d.pt.longitude, accuracyMeters: 10, capturedAt: pmInMs - 1000 };
        for (let i = 0; i < 10; i++) {
          const clm = await mkUser(schoolA, d.id, 'TEACHER', `cclm_${dIdx}_${i}`, `Conc Teacher ${dIdx}-${i}`);
          const tok = buildSignedOfflineToken({
            grantPayload: g.payload, grantSignature: g.signature, deviceKey: g.dev,
            slot: 'PM_IN', schoolDate: activeDate, presenterLocation: gps, issuedAt: pmInMs + i * 100
          });
          jobs.push(reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
            authHeader: clm.auth,
            body: {
              operationId: `op-64-${dIdx}-${i}-${tag}`, grantPayload: g.payload, grantSignature: g.signature,
              tokenPayload: tok.tokenPayload, tokenSignature: tok.tokenSignature,
              capturedAtDevice: pmInMs + i * 100 + 2000,
              location: { latitude: d.pt.latitude, longitude: d.pt.longitude, accuracyMeters: 10, capturedAt: pmInMs + i * 100 + 1500 }
            }
          }));
        }
      }
      const responses = await Promise.all(jobs);
      assert.equal(responses.length, 40);
      assert.ok(responses.every(r => r.status === 201 && r.json.status === 'VERIFIED'),
        `All 40 concurrent cross-department syncs must succeed: ${JSON.stringify(responses.find(r => r.status !== 201 || r.json.status !== 'VERIFIED'))}`);
      record(64, '4 departments x 10 teachers (40 concurrent offline syncs) committed cleanly with zero deadlocks', {
        dbOutcome: '40/40 VERIFIED across 4 departments'
      });
    }

    // Scenario 65 & 66: Delayed sync later same day (3h+ latency) & Delayed sync next day (yesterday's capture date!)
    {
      // Scenario 65: Delayed same-day sync (occurred_at = original capture time, NOT sync time)
      const clm65 = await mkSciTeacher('clm65', 'Claimant 65 Delayed Same Day');
      const cap65Ms = manilaMs(activeDate, '11:55');
      const tok65 = buildSignedOfflineToken({
        grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature, deviceKey: grantAmOut.dev,
        slot: 'AM_OUT', schoolDate: activeDate, presenterLocation: validGps(cap65Ms - 2000), issuedAt: cap65Ms
      });
      const r65 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm65.auth,
        body: {
          operationId: 'op-65-' + tag, grantPayload: grantAmOut.payload, grantSignature: grantAmOut.signature,
          tokenPayload: tok65.tokenPayload, tokenSignature: tok65.tokenSignature,
          capturedAtDevice: cap65Ms + 3000, location: validGps(cap65Ms + 2000)
        }
      });
      assert.equal(r65.status, 201);
      assert.equal(r65.json.status, 'VERIFIED');
      const slots65 = await readVerifiedSlots(clm65, activeDate);
      assert.equal(slots65.AM_OUT, '11:55', 'Delayed same-day sync must preserve original capture time 11:55');
      record(65, 'Delayed same-day sync preserves original capture timestamp (never sync time)', {
        httpStatus: r65.status, dbOutcome: 'VERIFIED @ 11:55'
      });

      // Scenario 66: Delayed next-day sync (captured on prevDate, synced now >24h later -> credits prevDate!)
      const gPrev = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: prevDate, nowMs: manilaMs(prevDate, '08:00') });
      const cap66Ms = manilaMs(prevDate, '12:02');
      const tok66 = buildSignedOfflineToken({
        grantPayload: gPrev.payload, grantSignature: gPrev.signature, deviceKey: gPrev.dev,
        slot: 'AM_OUT', schoolDate: prevDate, presenterLocation: validGps(cap66Ms - 2000), issuedAt: cap66Ms
      });
      const clm66 = await mkSciTeacher('clm66', 'Claimant 66 Delayed Next Day');
      const r66 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm66.auth,
        body: {
          operationId: 'op-66-' + tag, grantPayload: gPrev.payload, grantSignature: gPrev.signature,
          tokenPayload: tok66.tokenPayload, tokenSignature: tok66.tokenSignature,
          capturedAtDevice: cap66Ms + 4000, location: validGps(cap66Ms + 3000)
        }
      });
      assert.equal(r66.status, 201);
      assert.equal(r66.json.status, 'VERIFIED');
      assert.equal(r66.json.schoolDate, prevDate);
      const slots66Prev = await readVerifiedSlots(clm66, prevDate);
      const slots66Today = await readVerifiedSlots(clm66, today);
      assert.equal(slots66Prev.AM_OUT, '12:02');
      assert.equal(slots66Today.AM_OUT, undefined, 'Next-day delayed sync must NEVER credit today instead of capture date');
      record(66, 'Delayed next-day sync credits original capture date (yesterday), never sync date', {
        httpStatus: r66.status, dbOutcome: `VERIFIED on ${prevDate} @ 12:02`
      });
    }

    // Scenarios 67, 68, 69, 70: Shortened day without memo, Shortened day WITH valid Principal memo, Conflicting memos, Holiday/CLOSED
    const date67 = addDaysIso(activeDate, -2);
    const date68 = addDaysIso(activeDate, -3);
    const date69 = addDaysIso(activeDate, -4);
    const date70 = addDaysIso(activeDate, -5);

    // Scenario 67: Shortened schedule day WITHOUT Principal scheduling memo -> CALENDAR_EXCEPTION_REVIEW
    {
      await pool.query(
        `INSERT INTO school_calendar_exceptions(school_id, calendar_date, title, exception_type, created_by_user_id)
         VALUES($1,$2::date,'Half-Day Typhoon Prep','SHORTENED_DAY',$3)`,
        [schoolA, date67, principalA.userId]
      );
      const g67 = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: date67, nowMs: manilaMs(date67, '07:30') });
      const cap67 = manilaMs(date67, '10:30');
      const tok67 = buildSignedOfflineToken({
        grantPayload: g67.payload, grantSignature: g67.signature, deviceKey: g67.dev,
        slot: 'AM_OUT', schoolDate: date67, presenterLocation: validGps(cap67 - 2000), issuedAt: cap67
      });
      const clm67 = await mkSciTeacher('clm67', 'Claimant 67');
      const r67 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm67.auth,
        body: {
          operationId: 'op-67-' + tag, grantPayload: g67.payload, grantSignature: g67.signature,
          tokenPayload: tok67.tokenPayload, tokenSignature: tok67.tokenSignature,
          capturedAtDevice: cap67 + 3000, location: validGps(cap67 + 2000)
        }
      });
      assert.equal(r67.status, 201);
      assert.equal(r67.json.status, 'PENDING_VERIFICATION');
      assert.ok(r67.json.flags.includes('CALENDAR_EXCEPTION_REVIEW'));
      record(67, 'Shortened schedule day without Principal memo routed to review', { httpStatus: r67.status, flags: r67.json.flags });
    }

    // Scenario 68: Shortened schedule day WITH valid Principal scheduling memorandum -> VERIFIED under memo hours!
    {
      await pool.query(
        `INSERT INTO school_calendar_exceptions(school_id, calendar_date, title, exception_type, created_by_user_id)
         VALUES($1,$2::date,'Shortened Exam Day','SHORTENED_DAY',$3)`,
        [schoolA, date68, principalA.userId]
      );
      const memoHours = { AM_IN: '07:00', AM_OUT: '10:00', PM_IN: '10:30', PM_OUT: '13:30' };
      await pool.query(
        `INSERT INTO school_memoranda(school_id, published_by, title, summary, category, audience, effective_date, end_date, filename, content_type, content, sha256, dtr_hours)
         VALUES($1,$2,'Memo 68 Shortened Hours','Adjusted DTR','SCHEDULE_NOTICE','ALL_USERS',$3::date,$3::date,'m68.pdf','application/pdf',$4,$5,$6::jsonb)`,
        [schoolA, principalA.userId, date68, Buffer.from('%PDF-1.4'), crypto.createHash('sha256').update('m68').digest('hex'), JSON.stringify(memoHours)]
      );
      const g68 = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'PM_IN', schoolDate: date68, nowMs: manilaMs(date68, '07:00') });
      const cap68 = manilaMs(date68, '10:30');
      const tok68 = buildSignedOfflineToken({
        grantPayload: g68.payload, grantSignature: g68.signature, deviceKey: g68.dev,
        slot: 'PM_IN', schoolDate: date68, presenterLocation: validGps(cap68 - 2000), issuedAt: cap68
      });
      const clm68 = await mkSciTeacher('clm68', 'Claimant 68');
      const r68 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm68.auth,
        body: {
          operationId: 'op-68-' + tag, grantPayload: g68.payload, grantSignature: g68.signature,
          tokenPayload: tok68.tokenPayload, tokenSignature: tok68.tokenSignature,
          capturedAtDevice: cap68 + 3000, location: validGps(cap68 + 2000)
        }
      });
      assert.equal(r68.status, 201);
      assert.equal(r68.json.status, 'VERIFIED', `Valid Principal scheduling memo must verify 10:30 PM_IN; got ${JSON.stringify(r68.json)}`);
      record(68, 'Principal scheduling memorandum with valid dtr_hours verifies offline Lunch QR under memo hours', {
        httpStatus: r68.status, dbOutcome: 'VERIFIED @ 10:30 (Memo Hours)'
      });
    }

    // Scenario 69: Conflicting Principal scheduling memoranda -> CALENDAR_EXCEPTION_REVIEW (never auto-certified)
    {
      const memoH1 = { AM_IN: '07:00', AM_OUT: '10:00', PM_IN: '11:00', PM_OUT: '14:00' };
      const memoH2 = { AM_IN: '07:30', AM_OUT: '11:00', PM_IN: '12:00', PM_OUT: '15:00' };
      for (const [idx, h] of [[1, memoH1], [2, memoH2]]) {
        await pool.query(
          `INSERT INTO school_memoranda(school_id, published_by, title, summary, category, audience, effective_date, end_date, filename, content_type, content, sha256, dtr_hours)
           VALUES($1,$2,$3,'Conflict','SCHEDULE_NOTICE','ALL_USERS',$4::date,$4::date,$5,'application/pdf',$6,$7,$8::jsonb)`,
          [schoolA, principalA.userId, 'Conflict Memo ' + idx, date69, `m69_${idx}.pdf`, Buffer.from('%PDF-1.4'), crypto.createHash('sha256').update('m69_' + idx).digest('hex'), JSON.stringify(h)]
        );
      }
      const g69 = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: date69, nowMs: manilaMs(date69, '07:00') });
      const cap69 = manilaMs(date69, '10:30');
      const tok69 = buildSignedOfflineToken({
        grantPayload: g69.payload, grantSignature: g69.signature, deviceKey: g69.dev,
        slot: 'AM_OUT', schoolDate: date69, presenterLocation: validGps(cap69 - 2000), issuedAt: cap69
      });
      const clm69 = await mkSciTeacher('clm69', 'Claimant 69');
      const r69 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm69.auth,
        body: {
          operationId: 'op-69-' + tag, grantPayload: g69.payload, grantSignature: g69.signature,
          tokenPayload: tok69.tokenPayload, tokenSignature: tok69.tokenSignature,
          capturedAtDevice: cap69 + 3000, location: validGps(cap69 + 2000)
        }
      });
      assert.equal(r69.status, 201);
      assert.equal(r69.json.status, 'PENDING_VERIFICATION');
      assert.ok(r69.json.flags.includes('CALENDAR_EXCEPTION_REVIEW'));
      record(69, 'Conflicting Principal scheduling memoranda fail closed to review', { httpStatus: r69.status, flags: r69.json.flags });
    }

    // Scenario 70: Holiday / closed school day -> PENDING_VERIFICATION + DH review blocks VERIFY with 409
    {
      await pool.query(
        `INSERT INTO school_calendar_exceptions(school_id, calendar_date, title, exception_type, created_by_user_id)
         VALUES($1,$2::date,'National Holiday','CLOSED',$3)`,
        [schoolA, date70, principalA.userId]
      );
      const g70 = await assignAndIssueGrant({ presenter: presenter1, dh: dhSci, slot: 'AM_OUT', schoolDate: date70, nowMs: manilaMs(date70, '08:00') });
      const cap70 = manilaMs(date70, '12:00');
      const tok70 = buildSignedOfflineToken({
        grantPayload: g70.payload, grantSignature: g70.signature, deviceKey: g70.dev,
        slot: 'AM_OUT', schoolDate: date70, presenterLocation: validGps(cap70 - 2000), issuedAt: cap70
      });
      const clm70 = await mkSciTeacher('clm70', 'Claimant 70');
      const r70 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/offline-redeem', {
        authHeader: clm70.auth,
        body: {
          operationId: 'op-70-' + tag, grantPayload: g70.payload, grantSignature: g70.signature,
          tokenPayload: tok70.tokenPayload, tokenSignature: tok70.tokenSignature,
          capturedAtDevice: cap70 + 3000, location: validGps(cap70 + 2000)
        }
      });
      assert.equal(r70.status, 201);
      assert.equal(r70.json.status, 'PENDING_VERIFICATION');
      assert.ok(r70.json.flags.includes('CLOSED_SCHOOL_DAY') || r70.json.flags.includes('NOT_SCHEDULED_WORKDAY'));

      // Verify authorized review queue sees OFFLINE_SYNC pending scans and rejects verifying on CLOSED day (409)
      const pendingList = await reqJson(baseUrl, 'GET', '/api/staff-attendance/lunch/pending', { authHeader: dhSci.auth });
      assert.equal(pendingList.status, 200);
      assert.ok(pendingList.json.items.some(it => it.eventId === r70.json.eventId), 'Department Head pending queue must include OFFLINE_SYNC scans');

      const reviewBlocked = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/review', {
        authHeader: dhSci.auth,
        body: { eventId: r70.json.eventId, decision: 'VERIFY', note: 'Attempting to verify closed holiday scan' }
      });
      assert.equal(reviewBlocked.status, 409, 'Review endpoint must refuse VERIFY on a CLOSED holiday');

      // Now verify Department Head CAN approve a legitimate location-uncertain offline scan (e.g. from Scenario 41)
      const sc41Pending = pendingList.json.items.find(it => (it.notes || '').includes('DEPARTMENT_BOUNDARY_UNCERTAIN') || (it.notes || '').includes('LOCATION_ACCURACY_LOW'));
      assert.ok(sc41Pending, 'Scenario 41 weak-GPS offline scan must appear in Department Head pending review queue');
      const approve41 = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/review', {
        authHeader: dhSci.auth,
        body: { eventId: sc41Pending.eventId, decision: 'VERIFY', note: 'Confirmed teacher physically signed out in Science room' }
      });
      assert.equal(approve41.status, 200);
      assert.equal(approve41.json.status, 'VERIFIED');

      record(70, 'Holiday/closed school day routed to review & blocked from manual VERIFY; DH review workflow approves valid weak-GPS offline scan', {
        httpStatus: `${r70.status}/review=${reviewBlocked.status}/approve=${approve41.status}`,
        dbOutcome: 'Holiday blocked (409), Weak-GPS approved to VERIFIED'
      });
    }

    // =========================================================================
    // SUPER ADMIN SYSTEM HEALTH & RELIABILITY VERIFICATION
    // =========================================================================
    const telRes = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/telemetry', {
      authHeader: presenter1.auth,
      body: { metric: 'QR_GEN_FAILED' }
    });
    assert.equal(telRes.status, 204);
    const badTel = await reqJson(baseUrl, 'POST', '/api/staff-attendance/lunch/telemetry', {
      authHeader: presenter1.auth,
      body: { metric: 'ARBITRARY_PII_KEY' }
    });
    assert.equal(badTel.status, 400);

    const relSnap = await reliability.run();
    assert.ok(relSnap, 'Super Admin reliability run() must return report');
    assert.equal(relSnap.integrity.duplicateVerifiedStaffDtrSlots, 0,
      `Zero duplicate verified DTR slots expected; got ${relSnap.integrity.duplicateVerifiedStaffDtrSlots}`);
    const lq = relSnap.sync.lunchQr;
    assert.equal(lq.status, 'OBSERVED');
    assert.ok(lq.redemptions24h.verified >= 40, `Expected >=40 verified offline Lunch QR redemptions, got ${lq.redemptions24h.verified}`);
    assert.ok(lq.redemptions24h.reviewRequired >= 10, `Expected >=10 review-required redemptions, got ${lq.redemptions24h.reviewRequired}`);
    assert.ok(lq.redemptions24h.duplicatePrevented >= 4, `Expected >=4 duplicate redemptions, got ${lq.redemptions24h.duplicatePrevented}`);
    assert.ok(lq.pendingLunchReviews7d >= 5);
    assert.ok(lq.telemetry24h.QR_GEN_FAILED >= 1);

    console.log(JSON.stringify({
      ok: true,
      scenariosPassed: results.length,
      scenarioIds: results.map(r => r.id),
      reliabilityLunchQr: lq,
      duplicateVerifiedStaffDtrSlots: relSnap.integrity.duplicateVerifiedStaffDtrSlots,
      results
    }, null, 2));
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (schoolA) await pool.query('DELETE FROM schools WHERE school_id=$1', [schoolA]).catch(() => {});
    if (schoolB) await pool.query('DELETE FROM schools WHERE school_id=$1', [schoolB]).catch(() => {});
    await pool.end();
  }
}

main().catch(err => {
  console.error('OFFLINE LUNCH QR POSTGRES SCENARIOS FAILED:', err);
  process.exit(1);
});
