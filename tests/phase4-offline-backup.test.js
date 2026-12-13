'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const offlineQrRender = require('../public/offline-qr-render');
const { issueOfflineLease } = require('../offline-authorization-lease');
const { promoteGateCapture, captureBytes, photoProjection } = require('../verified-offline-gate');

test('Phase 4: Offline QR renderer produces bit-for-bit ISO/IEC 18004 QR matrices matching qrcode@1.5.4', () => {
  const payload = 'ATTENDIGO-OFFLINE-QR:v1:' + 'A1b2C3d4E5f6G7h8I9j0-_'.repeat(42);
  const rendered = offlineQrRender.createMatrix(payload, { errorCorrectionLevel: 'L' });
  const reference = QRCode.create(payload, { errorCorrectionLevel: 'L' });
  assert.equal(rendered.version, reference.version);
  assert.equal(rendered.size, reference.modules.size);
  assert.equal(rendered.data.length, reference.modules.data.length);
  for (let i = 0; i < rendered.data.length; i++) {
    assert.equal(rendered.data[i], reference.modules.data[i], `module mismatch at ${i}`);
  }

  // Verify canvas drawing emits filled dark modules
  const fills = [];
  const canvas = {
    width: 0, height: 0, style: {},
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getContext() {
      return {
        fillStyle: '',
        fillRect(x, y, w, h) { fills.push({ fill: this.fillStyle, x, y, w, h }); }
      };
    }
  };
  const out = offlineQrRender.renderToCanvas(canvas, payload, { size: 264, label: 'Signed offline class QR code' });
  assert.equal(out.rendered, true);
  assert.equal(canvas.attrs.role, 'img');
  assert.ok(fills.length > 500, 'QR canvas must draw background and dark modules');

  // Verify offline-qr-render.js is precached in SW OFFLINE_REQUIRED and wired into manual-folio + offline-dashboard
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  const required = sw.split('const SHELL')[0];
  assert.ok(required.includes('"/offline-qr-render.js?v=1"'));
  assert.match(fs.readFileSync('public/portal.html', 'utf8'), /\/offline-qr-render\.js\?v=1/);
  assert.match(fs.readFileSync('public/offline-dashboard.html', 'utf8'), /\/offline-qr-render\.js\?v=1/);
  assert.match(fs.readFileSync('public/offline-dashboard.html', 'utf8'), /rel="icon"/);
  assert.match(fs.readFileSync('public/manual-folio.js', 'utf8'), /AttendigoOfflineQrRender\?\.renderToContainer/);
  assert.match(fs.readFileSync('public/offline-dashboard-runtime.js', 'utf8'), /AttendigoOfflineQrRender\?\.renderToContainer/);
});

test('Phase 4: Offline QR client normalizes Grade prefix and Section punctuation identically to server', async () => {
  const { publicKey: issuerPub, privateKey: issuerPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { publicKey: devPub, privateKey: devPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const issuerJwk = issuerPub.export({ format: 'jwk' });
  const devJwk = devPub.export({ format: 'jwk' });
  const canonicalJwk = j => JSON.stringify({ crv: j.crv, kty: j.kty, x: j.x, y: j.y });
  const thumb = j => crypto.createHash('sha256').update(canonicalJwk(j)).digest('base64url');
  const now = Date.now();
  const grantClaims = {
    v: 1, aud: 'attendigo:offline-class-qr-grant:v1', kid: thumb(issuerJwk),
    schoolId: 'school-1', periodId: '11111111-1111-4111-8111-111111111111',
    schoolDate: '2026-06-16', teacherUserId: 'teacher-1',
    gradeLevel: 'Grade 8', section: 'St. Paul', subjectName: 'Mathematics',
    startsAt: now - 60000, closesAt: now + 1800000, issuedAt: now - 60000, expiresAt: now + 3600000,
    device: thumb(devJwk), devicePublicKey: { kty: 'EC', crv: 'P-256', x: devJwk.x, y: devJwk.y }
  };
  const grantPayload = Buffer.from(JSON.stringify(grantClaims)).toString('base64url');
  const grantSignature = crypto.sign('sha256', Buffer.from(grantPayload), { key: issuerPriv, dsaEncoding: 'ieee-p1363' }).toString('base64url');

  const sandbox = { window: {}, crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array };
  vm.runInNewContext(fs.readFileSync('public/offline-qr-client.js', 'utf8'), sandbox);
  const client = sandbox.window.AttendigoOfflineQrClient;

  const signed = await client.signOfflineClassQrToken({
    grantPayload, grantSignature, now,
    signBytes: async bytes => new Uint8Array(crypto.sign('sha256', Buffer.from(bytes), { key: devPriv, dsaEncoding: 'ieee-p1363' }))
  });

  // Grade "8" vs "Grade 8" and Section "St Paul" vs "St. Paul" must match!
  const matched = await client.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer: issuerJwk, expectedSchoolId: 'school-1',
    expectedGradeLevel: '8', expectedSection: 'St Paul', now
  });
  assert.equal(matched.valid, true, matched.reason);

  // Wrong section still fails closed
  const wrongSec = await client.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer: issuerJwk, expectedSchoolId: 'school-1',
    expectedGradeLevel: '8', expectedSection: 'St. Peter', now
  });
  assert.equal(wrongSec.valid, false);
});

test('Phase 4: Verified offline Gatekeeper promotion verifies session epoch and calculates late flag from school_start_time', async () => {
  const { privateKey: issuerPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { publicKey: devPub, privateKey: devPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const issuerDerB64 = issuerPriv.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const prevKey = process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
  process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = issuerDerB64;
  try {
    const devJwk = devPub.export({ format: 'jwk' });
    const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const captureMs = Date.now() - 60_000;
    const capturedIso = new Date(captureMs).toISOString();
    const auth = { role: 'GATE_KEEPER', schoolId: 'school-1', userId: 'guard-1', departmentId: null };
    const lease = issueOfflineLease({
      user: auth, sessionId, expiresAt: new Date(captureMs + 3600_000).toISOString(),
      devicePublicKey: devJwk, privateKey: issuerDerB64, now: captureMs - 10_000
    });
    const fakePng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(32, 7)]);
    const { photoDigest } = photoProjection(fakePng);
    const original = {
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      qr: 'STU-100',
      capturedAtDevice: capturedIso,
      direction: 'TIME_IN',
      photoVerified: true,
      photoDigest
    };
    original.proof = {
      lease,
      devicePublicKey: { kty: 'EC', crv: 'P-256', x: devJwk.x, y: devJwk.y },
      signature: crypto.sign('sha256', Buffer.from(captureBytes(original)), { key: devPriv, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    };

    // 1. Revoked session (user_sessions returns 0 rows) must NOT auto-promote
    const revokedClient = {
      query: async sql => {
        if (sql.includes('FROM user_sessions us')) return { rows: [], rowCount: 0 };
        throw new Error('Should stop after revoked session check: ' + sql);
      }
    };
    const revokedResult = await promoteGateCapture(revokedClient, {
      item: { eventId: original.eventId, kind: 'STUDENT', timestamp: capturedIso, original },
      auth: { schoolId: 'school-1', userId: 'guard-1', departmentId: null },
      subject: { id: 'stu-1', full_name: 'LEARNER ONE', grade_level: 'Grade 8', section: 'Narra' },
      schoolDate: '2026-06-16'
    });
    assert.equal(revokedResult.status, 'REVIEW_REQUIRED');
    assert.match(revokedResult.reason, /revoked/i);

    // 2. Active session + school_start_time 00:00 (so any Manila time > 00:00 is late) sets late=TRUE!
    const insertedEvents = [];
    const activeClient = {
      query: async (sql, params) => {
        if (sql.includes('FROM user_sessions us')) return { rows: [{ session_id: sessionId, role: 'GATE_KEEPER', must_change_password: false }], rowCount: 1 };
        if (sql.includes('FROM official_profile_photos')) return { rows: [{ thumb_data: fakePng }], rowCount: 1 };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM school_calendar_exceptions')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM attendance_events')) return { rows: [], rowCount: 0 };
        if (sql.includes("setting_key='school_start_time'")) return { rows: [{ setting_value: { time: '00:00', graceMinutes: 0 } }], rowCount: 1 };
        if (sql.includes('INSERT INTO attendance_events')) { insertedEvents.push(params); return { rows: [], rowCount: 1 }; }
        if (sql.includes('INSERT INTO school_cloud_sync_outbox')) return { rows: [], rowCount: 0 };
        throw new Error('Unexpected SQL: ' + sql);
      }
    };
    const activeResult = await promoteGateCapture(activeClient, {
      item: { eventId: original.eventId, kind: 'STUDENT', timestamp: capturedIso, original },
      auth: { schoolId: 'school-1', userId: 'guard-1', departmentId: null },
      subject: { id: 'stu-1', full_name: 'LEARNER ONE', grade_level: 'Grade 8', section: 'Narra' },
      schoolDate: '2026-06-16'
    });
    assert.equal(activeResult.status, 'GATE_RECORDED');
    assert.equal(insertedEvents.length, 1);
    assert.equal(insertedEvents[0][7], true, 'late flag must be computed from school_start_time');
  } finally {
    if (prevKey === undefined) delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY = prevKey;
  }
});

test('Phase 4: Offline parity hardening checks (closed_at, Teacher KPIs, Lunch self-scan, offline memos, locked badge, quota & ops workflows)', () => {
  const syncSrc = fs.readFileSync('offline-sync-routes.js', 'utf8');
  assert.match(syncSrc, /closed_at FROM class_qr_sessions/);
  assert.match(syncSrc, /CLASS_QR_SESSION_CLOSED/);

  const portalJs = fs.readFileSync('public/portal.js', 'utf8');
  assert.match(portalJs, /Array\.isArray\(teacherSnap\.todayMarks\)/);
  assert.match(portalJs, /Array\.isArray\(teacherSnap\.todayQrMarks\)/);

  const lunchOff = fs.readFileSync('staff-lunch-offline.js', 'utf8');
  assert.match(lunchOff, /SELF_SCAN_BY_PRESENTER/);

  const memoJs = fs.readFileSync('public/school-memo-banner.js', 'utf8');
  assert.match(memoJs, /readOfflineSnapshotMemos/);
  assert.match(memoJs, /activeMemoranda/);

  const runtimeJs = fs.readFileSync('public/offline-dashboard-runtime.js', 'utf8');
  assert.match(runtimeJs, /connBadge\.setAttribute\('data-state', 'locked'\)/);

  const installJs = fs.readFileSync('public/attendigo-install.js', 'utf8');
  assert.match(installJs, /\},10000\);/);

  const lifecycleJs = fs.readFileSync('public/offline-lifecycle.js', 'utf8');
  assert.match(lifecycleJs, /img\[src\]/);
  assert.match(lifecycleJs, /checkStorageQuota/);
  assert.match(lifecycleJs, /navigator\.storage\?\.estimate/);

  const backupWf = fs.readFileSync('.github/workflows/production-encrypted-backup.yml', 'utf8');
  assert.match(backupWf, /issues: write/);
  assert.match(backupWf, /ATTENDIGO_BACKUP_WEEKLY_PUT_URL/);
  assert.match(backupWf, /\[OPS ALERT\] Production Encrypted Backup \/ Restore Drill Failed/);
  assert.match(backupWf, /OPS_ALERT_WEBHOOK_URL/);

  const healthWf = fs.readFileSync('.github/workflows/production-health-monitor.yml', 'utf8');
  assert.match(healthWf, /OPS_ALERT_WEBHOOK_URL/);
});
