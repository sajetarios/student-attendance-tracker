'use strict';
// Comprehensive unit, cryptographic, security, location, chronology, and UI contract
// tests for the Attendigo Offline-First Teacher Lunch QR Attendance Enhancement.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  issueOfflineLunchQrGrant,
  verifyOfflineLunchQrToken,
  verifyLunchClaimantProof,
  computeLocationPolicyVersion,
  evaluateLunchChronology,
  manilaDateFromMs,
  OfflineLunchQrGrantError,
  LUNCH_CLAIM_AUD
} = require('../offline-lunch-qr-grant');
const { issueOfflineLease } = require('../offline-authorization-lease');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

function generateServerSigningKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const derBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const jwk = publicKey.export({ format: 'jwk' });
  return { derBase64, publicJwk: { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } };
}

function generateDeviceKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const publicJwk = { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
  const signBytes = async bytes => new Uint8Array(
    crypto.sign('sha256', Buffer.from(bytes), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  );
  return { privateKey, publicKey, publicJwk, signBytes };
}

function loadBrowserQrClient() {
  const sandbox = {
    window: {},
    crypto: crypto.webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    URL,
    URLSearchParams,
    location: { origin: 'https://attendigo.tech' },
    Intl,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Set,
    Error
  };
  vm.runInNewContext(read('public/offline-qr-client.js'), sandbox);
  return sandbox.window.AttendigoOfflineQrClient;
}

const SCHOOL_A = '11111111-1111-4111-8111-111111111111';
const SCHOOL_B = '22222222-2222-4222-8222-222222222222';
const DEPT_A = '33333333-3333-4333-8333-333333333333';
const DEPT_B = '44444444-4444-4444-8444-444444444444';
const PRESENTER = '55555555-5555-4555-8555-555555555555';
const TEACHER_2 = '66666666-6666-4666-8666-666666666666';
const ASSIGN_1 = '77777777-7777-4777-8777-777777777777';
const DEPT_POINT = { latitude: 6.9551, longitude: 126.2166, radiusMeters: 120, campusId: '88888888-8888-4888-8888-888888888888' };

test('server-signed offline Lunch QR grant interoperates with browser signing and verification', async () => {
  const server = generateServerSigningKey();
  const presenterDev = generateDeviceKeyPair();
  const qrClient = loadBrowserQrClient();
  const now = Date.now();
  const today = manilaDateFromMs(now);
  const policyVersion = computeLocationPolicyVersion(DEPT_POINT);

  const grant = issueOfflineLunchQrGrant({
    assignmentId: ASSIGN_1,
    schoolId: SCHOOL_A,
    departmentId: DEPT_A,
    departmentName: 'Mathematics',
    presenterUserId: PRESENTER,
    presenterName: 'Juan Dela Cruz',
    schoolDate: today,
    slot: 'AM_OUT',
    locationPolicyVersion: policyVersion,
    devicePublicKey: presenterDev.publicJwk,
    privateKey: server.derBase64,
    now
  });

  const presenterPos = { latitude: 6.95512, longitude: 126.21662, accuracyMeters: 12, capturedAt: now - 2000 };
  const signed = await qrClient.signOfflineLunchQrToken({
    grantPayload: grant.payload,
    grantSignature: grant.signature,
    signBytes: presenterDev.signBytes,
    slot: 'AM_OUT',
    schoolDate: today,
    presenterLocation: presenterPos,
    rotationIndex: 1,
    ttlMs: 60000,
    now
  });

  assert.ok(signed.raw.startsWith(qrClient.LUNCH_PREFIX));
  assert.ok(signed.raw.length < 1600, `Signed offline Lunch QR should stay within camera-scannable QR capacity (got ${signed.raw.length})`);

  // Local offline verification on scanning teacher's phone
  const seen = new Set();
  const local = await qrClient.verifyOfflineLunchQr({
    raw: signed.raw,
    trustedIssuer: server.publicJwk,
    expectedSchoolId: SCHOOL_A,
    expectedDepartmentId: DEPT_A,
    expectedSchoolDate: today,
    seenNonces: seen,
    now: now + 5000
  });
  assert.equal(local.valid, true);
  assert.equal(local.grant.slot, 'AM_OUT');
  assert.equal(local.grant.departmentName, 'Mathematics');
  assert.equal(local.grant.locationPolicyVersion, policyVersion);

  // Replay on same device blocked by seenNonces
  seen.add(local.replayKey);
  const replayed = await qrClient.verifyOfflineLunchQr({
    raw: signed.raw,
    trustedIssuer: server.publicJwk,
    expectedSchoolId: SCHOOL_A,
    expectedDepartmentId: DEPT_A,
    expectedSchoolDate: today,
    seenNonces: seen,
    now: now + 6000
  });
  assert.equal(replayed.valid, false);
  assert.equal(replayed.code, 'QR_TOKEN_REPLAYED');

  // Authoritative server verification (including delayed next-day sync)
  const serverVerified = verifyOfflineLunchQrToken({
    grantPayload: local.grantPayload,
    grantSignature: local.grantSignature,
    tokenPayload: local.tokenPayload,
    tokenSignature: local.tokenSignature,
    trustedIssuer: server.publicJwk,
    expectedSchoolId: SCHOOL_A,
    expectedDepartmentId: DEPT_A,
    capturedAtDevice: new Date(now + 5000).toISOString(),
    now: now + 26 * 3600 * 1000,
    allowDelayedSync: true
  });
  assert.equal(serverVerified.valid, true);
  assert.equal(serverVerified.clockDriftReview, false);
  assert.equal(serverVerified.grant.schoolDate, today);
  assert.equal(serverVerified.token.issuedAt, now);
  assert.equal(serverVerified.token.presenterLocation.latitude, 6.95512);
});

test('security: tampered payload, wrong school, wrong dept, expired screenshot, clock manipulation, and forged signatures fail closed', async () => {
  const server = generateServerSigningKey();
  const rogue = generateServerSigningKey();
  const presenterDev = generateDeviceKeyPair();
  const rogueDev = generateDeviceKeyPair();
  const qrClient = loadBrowserQrClient();
  const now = Date.now();
  const today = manilaDateFromMs(now);
  const policyVersion = computeLocationPolicyVersion(DEPT_POINT);

  const grant = issueOfflineLunchQrGrant({
    assignmentId: ASSIGN_1,
    schoolId: SCHOOL_A,
    departmentId: DEPT_A,
    presenterUserId: PRESENTER,
    schoolDate: today,
    slot: 'PM_IN',
    locationPolicyVersion: policyVersion,
    devicePublicKey: presenterDev.publicJwk,
    privateKey: server.derBase64,
    now
  });
  const signed = await qrClient.signOfflineLunchQrToken({
    grantPayload: grant.payload,
    grantSignature: grant.signature,
    signBytes: presenterDev.signBytes,
    slot: 'PM_IN',
    schoolDate: today,
    presenterLocation: { latitude: 6.9551, longitude: 126.2166, accuracyMeters: 10, capturedAt: now },
    ttlMs: 60000,
    now
  });

  // Wrong school
  const wrongSchool = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_B, now
  });
  assert.equal(wrongSchool.valid, false);
  assert.equal(wrongSchool.code, 'SCHOOL_MISMATCH');

  // Wrong department
  const wrongDept = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A, expectedDepartmentId: DEPT_B, now
  });
  assert.equal(wrongDept.valid, false);
  assert.equal(wrongDept.code, 'DEPARTMENT_MISMATCH');

  // Untrusted issuer signature (forged grant)
  const forgedIssuer = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: rogue.publicJwk, expectedSchoolId: SCHOOL_A, now
  });
  assert.equal(forgedIssuer.valid, false);
  assert.equal(forgedIssuer.code, 'INVALID_GRANT_SIGNATURE');

  // Stolen grant signed by wrong device private key
  const rogueSigned = await qrClient.signOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    signBytes: rogueDev.signBytes,
    slot: 'PM_IN', schoolDate: today, ttlMs: 60000, now
  });
  const wrongDevice = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: rogueSigned.tokenPayload, tokenSignature: rogueSigned.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A, now
  });
  assert.equal(wrongDevice.valid, false);
  assert.equal(wrongDevice.code, 'INVALID_TOKEN_SIGNATURE');

  // Screenshot of expired QR scanned 5 minutes after expiry
  const expiredScreenshot = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A,
    capturedAtDevice: new Date(now + 360000).toISOString(),
    now: now + 370000, allowDelayedSync: true
  });
  assert.equal(expiredScreenshot.valid, false);
  assert.equal(expiredScreenshot.code, 'EXPIRED_QR_TOKEN');

  // Tampered capture timestamp backdated 3 minutes before token issue
  const backdated = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A,
    capturedAtDevice: new Date(now - 180000).toISOString(),
    now: now + 5000, allowDelayedSync: true
  });
  assert.equal(backdated.valid, false);
  assert.equal(backdated.code, 'CLOCK_MANIPULATION_DETECTED');

  // Minor clock drift (30s after expiry, within 90s tolerance) routes to review instead of silent accept
  const mildDrift = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A,
    capturedAtDevice: new Date(now + 95000).toISOString(),
    now: now + 100000, allowDelayedSync: true
  });
  assert.equal(mildDrift.valid, true);
  assert.equal(mildDrift.clockDriftReview, true);

  // Sync window older than 7 days rejected
  const tooOld = verifyOfflineLunchQrToken({
    grantPayload: grant.payload, grantSignature: grant.signature,
    tokenPayload: signed.tokenPayload, tokenSignature: signed.tokenSignature,
    trustedIssuer: server.publicJwk, expectedSchoolId: SCHOOL_A,
    capturedAtDevice: new Date(now + 5000).toISOString(),
    now: now + 8 * 24 * 3600 * 1000, allowDelayedSync: true
  });
  assert.equal(tooOld.valid, false);
  assert.equal(tooOld.code, 'SYNC_WINDOW_EXPIRED');

  // Rejects non-lunch slots (AM_IN, PM_OUT)
  assert.throws(() => issueOfflineLunchQrGrant({
    assignmentId: ASSIGN_1, schoolId: SCHOOL_A, departmentId: DEPT_A,
    presenterUserId: PRESENTER, schoolDate: today, slot: 'AM_IN',
    locationPolicyVersion: policyVersion, devicePublicKey: presenterDev.publicJwk,
    privateKey: server.derBase64, now
  }), OfflineLunchQrGrantError);
});

test('claimant device proof binds operationId, QR payload, timestamp, and account lease', async () => {
  const server = generateServerSigningKey();
  const claimantDev = generateDeviceKeyPair();
  const otherDev = generateDeviceKeyPair();
  const now = Date.now();
  const auth = { role: 'TEACHER', schoolId: SCHOOL_A, userId: TEACHER_2, departmentId: DEPT_A };
  const lease = issueOfflineLease({
    user: auth, sessionId: 'sess-123', expiresAt: new Date(now + 4 * 3600 * 1000).toISOString(),
    devicePublicKey: claimantDev.publicJwk, privateKey: server.derBase64, now
  });
  const opId = crypto.randomUUID();
  const capturedAtDevice = new Date(now + 1000).toISOString();
  const bytes = Buffer.from(JSON.stringify([LUNCH_CLAIM_AUD, opId, 'gp', 'tp', capturedAtDevice]));
  const sig = Buffer.from(await claimantDev.signBytes(bytes)).toString('base64url');
  const validProof = { lease: { payload: lease.payload, signature: lease.signature }, devicePublicKey: claimantDev.publicJwk, signature: sig };

  assert.equal(verifyLunchClaimantProof({
    claimantProof: validProof, operationId: opId, grantPayload: 'gp', tokenPayload: 'tp',
    capturedAtDevice, auth, trustedIssuer: server.publicJwk
  }).valid, true);

  // Tampered timestamp invalidates claimant proof
  assert.equal(verifyLunchClaimantProof({
    claimantProof: validProof, operationId: opId, grantPayload: 'gp', tokenPayload: 'tp',
    capturedAtDevice: new Date(now + 2000).toISOString(), auth, trustedIssuer: server.publicJwk
  }).valid, false);

  // Copied/stolen lease used by different account fails closed
  assert.equal(verifyLunchClaimantProof({
    claimantProof: validProof, operationId: opId, grantPayload: 'gp', tokenPayload: 'tp',
    capturedAtDevice, auth: { ...auth, userId: PRESENTER }, trustedIssuer: server.publicJwk
  }).valid, false);

  // Copied lease paired with another device key fails closed
  assert.equal(verifyLunchClaimantProof({
    claimantProof: { ...validProof, devicePublicKey: otherDev.publicJwk }, operationId: opId,
    grantPayload: 'gp', tokenPayload: 'tp', capturedAtDevice, auth, trustedIssuer: server.publicJwk
  }).valid, false);
});

test('local location evidence and DTR chronology evaluator enforce strict boundaries', () => {
  const qrClient = loadBrowserQrClient();
  const now = Date.now();
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, { latitude: 6.9551, longitude: 126.2166, accuracyMeters: 15, capturedAt: now }, now).verified, true);
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, null, now).reason, 'LOCATION_NOT_AVAILABLE');
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, { latitude: 6.9551, longitude: 126.2166, accuracyMeters: 150, capturedAt: now }, now).reason, 'LOCATION_ACCURACY_LOW');
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, { latitude: 6.9600, longitude: 126.2200, accuracyMeters: 10, capturedAt: now }, now).reason, 'OUTSIDE_DEPARTMENT_AREA');
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, { latitude: 6.9551, longitude: 126.2166, accuracyMeters: 10, capturedAt: now - 120000 }, now).reason, 'LOCATION_SAMPLE_STALE');
  // Conflicting spoofed GPS jumps
  assert.equal(qrClient.assessLunchLocationLocally(DEPT_POINT, {
    samples: [
      { latitude: 6.9551, longitude: 126.2166, accuracyMeters: 12, capturedAt: now - 2000 },
      { latitude: 6.9570, longitude: 126.2166, accuracyMeters: 15, capturedAt: now - 1000 }
    ]
  }, now).reason, 'LOCATION_SAMPLES_CONFLICT');

  // Chronology
  assert.equal(evaluateLunchChronology({ AM_IN: '07:55' }, 'AM_OUT', '12:02').ok, true);
  assert.equal(evaluateLunchChronology({ AM_IN: '07:55', AM_OUT: '12:02' }, 'PM_IN', '12:55').ok, true);
  assert.equal(evaluateLunchChronology({ AM_IN: '07:55', AM_OUT: '12:30' }, 'PM_IN', '12:15').reason, 'PM_IN_BEFORE_AM_OUT');
  assert.equal(evaluateLunchChronology({ AM_IN: '08:00' }, 'AM_OUT', '07:45').reason, 'AM_OUT_BEFORE_AM_IN');
  assert.equal(evaluateLunchChronology({ PM_OUT: '16:00' }, 'PM_IN', '16:30').reason, 'PM_IN_AFTER_PM_OUT');
  assert.equal(evaluateLunchChronology({}, 'AM_IN', '08:00').ok, false);
});

test('parseLunchQrRaw recognizes online URLs, dual-mode URLs, and pure offline signed Lunch QRs', () => {
  const qrClient = loadBrowserQrClient();
  const onlineOnly = 'https://attendigo.tech/staff-lunch-checkin.html#id=11111111-1111-4111-8111-111111111111&token=' + 'A'.repeat(43);
  const parsedOnline = qrClient.parseLunchQrRaw(onlineOnly);
  assert.equal(parsedOnline.kind, 'ONLINE_URL');
  assert.equal(parsedOnline.offlineSignedRaw, null);

  const dual = onlineOnly + '&olq=aaa.bbb.ccc.ddd';
  const parsedDual = qrClient.parseLunchQrRaw(dual);
  assert.equal(parsedDual.kind, 'ONLINE_URL');
  assert.equal(parsedDual.offlineSignedRaw, qrClient.LUNCH_PREFIX + 'aaa.bbb.ccc.ddd');

  const offlineOnly = qrClient.LUNCH_PREFIX + 'aaa.bbb.ccc.ddd';
  const parsedOffline = qrClient.parseLunchQrRaw(offlineOnly);
  assert.equal(parsedOffline.kind, 'OFFLINE_SIGNED');
  assert.equal(parsedOffline.challengeId, null);

  assert.equal(qrClient.parseLunchQrRaw('https://evil.example/staff-lunch-checkin.html#id=1'), null);
});

test('offline QR encoder bundle, migration 109, portal UI, SW cache, and reliability integration are wired', () => {
  const ctx = { window: {}, globalThis: {}, TextEncoder, Uint8Array, Uint8ClampedArray, Int32Array, Math, Object, Array, Number, String, Error, TypeError, RangeError, Promise };
  vm.runInNewContext(read('public/vendor/qrcode-browser.js'), ctx);
  const qr = ctx.window.AttendigoQRCode.create('ATTENDIGO-OFFLINE-LUNCH-QR:v1:sample', { errorCorrectionLevel: 'L' });
  assert.ok(qr.modules.size >= 21);

  const mig = read('migrations/109_offline_lunch_qr_attendance.sql');
  assert.match(mig, /LUNCH_OFFLINE_QR/);
  assert.match(mig, /CREATE TABLE IF NOT EXISTS staff_lunch_offline_grants/);
  assert.match(mig, /CREATE TABLE IF NOT EXISTS staff_lunch_offline_redemptions/);
  assert.match(mig, /CREATE TABLE IF NOT EXISTS system_reliability_lunch_events/);
  assert.match(mig, /ENABLE ROW LEVEL SECURITY/);

  const portal = read('public/portal.html');
  assert.match(portal, /id="staffLunchScannerCard"/);
  assert.match(portal, /id="staffLunchScanOpen"/);
  assert.match(portal, /id="staffLunchConfirmBtn"/);
  assert.match(portal, /id="staffLunchQueueList"/);
  assert.match(portal, /\/vendor\/qrcode-browser\.js/);
  assert.match(portal, /\/staff-lunch-scanner\.js\?v=1/);

  const sw = read('public/sw.js');
  assert.match(sw, /const CACHE = "attendigo-v513-offline-lunch-private-review";/);
  assert.ok(sw.includes('"/vendor/qrcode-browser.js"'));
  assert.ok(sw.includes('"/staff-lunch-scanner.js?v=1"'));

  const fallback = read('public/offline-dashboard-runtime.js');
  assert.match(fallback, /nativeCamera\(lunchPasteInput, lunchFeedback, claims\)/);
  assert.match(fallback, /type: 'LUNCH_OFFLINE_QR'/);

  const offlineShell = read('public/offline-dashboard.html');
  assert.ok(offlineShell.includes('/offline-lunch-presenter.js?v=1'));
  assert.ok(offlineShell.includes('/vendor/qrcode-browser.js'));
  assert.ok(offlineShell.includes('/staff-precise-location.js?v=1'));
  assert.ok(offlineShell.includes('/offline-dashboard-runtime.js?v=7'));
  assert.ok(sw.includes('"/offline-lunch-presenter.js?v=1"'));
  assert.ok(sw.includes('"/staff-precise-location.js?v=1"'));
  const presenter = read('public/offline-lunch-presenter.js');
  assert.match(presenter, /offlineLunchPresenterLaunch/);
  assert.match(presenter, /signOfflineLunchQrToken/);
  assert.match(presenter, /assessLunchLocationLocally/);
  assert.match(presenter, /signWithDeviceKey/);
  assert.match(presenter, /toDataURL/);
  assert.match(fallback, /AttendigoOfflineLunchPresenter/);

  const scanner = read('public/staff-lunch-scanner.js');
  assert.doesNotMatch(scanner, /attendancePin|enterPin|pinInput|pinCode|type=["']password["']/i);
  assert.match(scanner, /playsinline/);
  assert.match(scanner, /enqueueForVerifiedClaims/);
  assert.match(scanner, /signLunchClaim/);
});


test('integrated Lunch QR preserves production presenter self-service and existing migration history', () => {
  const portal = read('public/portal.html');
  const ui = read('public/staff-lunch-ui.js');
  const migrate = read('scripts/migrate.js');
  for (const id of ['staffLunchSelfOut', 'staffLunchSelfIn', 'staffLunchScannerCard', 'staffLunchIssueQr']) {
    assert.equal(portal.split('id="' + id + '"').length - 1, 1, id + ' must appear exactly once');
  }
  assert.ok(ui.includes('/api/staff-attendance/lunch/self/status'));
  assert.ok(ui.includes('/api/staff-attendance/lunch/self'));
  assert.ok(ui.includes('disableSelfOffline'));
  assert.ok(ui.includes('signOfflineTokenForSlot'));
  const migrations = ['106_classroom_live_activities.sql', '107_presenter_self_gps_verification.sql', '109_offline_lunch_qr_attendance.sql'];
  assert.ok(migrations.every(name => migrate.includes(name)));
  assert.ok(migrations.every((name, index) => index === 0 || migrate.indexOf(migrations[index-1]) < migrate.indexOf(name)));
});
