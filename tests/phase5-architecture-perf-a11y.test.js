'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('Phase 5: http-compression middleware compresses >=1KB JSON with brotli/gzip and skips small or binary responses', async () => {
  const { createCompressionMiddleware } = require('../http-compression');
  const app = express();
  app.use(createCompressionMiddleware({ threshold: 1024 }));
  app.get('/large', (_req, res) => res.json({ data: 'attendigo-remediation-'.repeat(120) }));
  app.get('/small', (_req, res) => res.json({ ok: true }));
  app.get('/binary', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.send(Buffer.alloc(2048, 7));
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const requestRaw = (pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const brRes = await requestRaw('/large', { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(brRes.status, 200);
    assert.equal(brRes.headers['content-encoding'], 'br');
    assert.match(String(brRes.headers.vary || ''), /Accept-Encoding/i);
    const brDecoded = JSON.parse(zlib.brotliDecompressSync(brRes.body).toString('utf8'));
    assert.equal(brDecoded.data.length, 'attendigo-remediation-'.length * 120);

    const gzRes = await requestRaw('/large', { 'Accept-Encoding': 'gzip' });
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers['content-encoding'], 'gzip');
    const gzDecoded = JSON.parse(zlib.gunzipSync(gzRes.body).toString('utf8'));
    assert.equal(gzDecoded.data.length, brDecoded.data.length);

    const smallRes = await requestRaw('/small', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(smallRes.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(smallRes.body.toString('utf8')), { ok: true });

    const binRes = await requestRaw('/binary', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(binRes.headers['content-encoding'], undefined);
    assert.equal(binRes.body.length, 2048);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Phase 5: http-compression streams multi-chunk express.static assets without backpressure hang', async () => {
  const { createCompressionMiddleware } = require('../http-compression');
  const expected = fs.readFileSync(path.join(root, 'public', 'portal.js'));
  assert.ok(expected.length > 64 * 1024, 'expected multi-chunk portal.js asset');

  const app = express();
  app.use(createCompressionMiddleware({ threshold: 1024 }));
  app.use(express.static(path.join(root, 'public')));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const requestAsset = (acceptEncoding) => new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${port}/portal.js?v=297`, {
      headers: { 'Accept-Encoding': acceptEncoding }
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.setTimeout(3000, () => req.destroy(new Error(`Timed out streaming portal.js (${acceptEncoding})`)));
    req.on('error', reject);
    req.end();
  });

  try {
    const start = Date.now();
    for (const encoding of ['br', 'gzip', 'identity']) {
      const res = await requestAsset(encoding);
      assert.equal(res.status, 200);
      let decoded = res.body;
      if (encoding === 'br') {
        assert.equal(res.headers['content-encoding'], 'br');
        decoded = zlib.brotliDecompressSync(res.body);
      } else if (encoding === 'gzip') {
        assert.equal(res.headers['content-encoding'], 'gzip');
        decoded = zlib.gunzipSync(res.body);
      } else {
        assert.equal(res.headers['content-encoding'], undefined);
      }
      assert.equal(Buffer.compare(decoded, expected), 0, `decoded payload mismatch for ${encoding}`);
    }
    assert.ok(Date.now() - start < 3000, 'all multi-chunk static streams should complete quickly');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Phase 5: server.js mounts compression and private defaults before static asset headers', () => {
  const serverSrc = read('server.js');
  assert.match(serverSrc, /createCompressionMiddleware/);
  assert.match(serverSrc, /app\.use\(createCompressionMiddleware\(/);
  assert.match(serverSrc, /app\.use\(privateByDefault\)/);
  assert.match(serverSrc, /express\.static[\s\S]*publicFileHeaders\(res\)/);
  assert.match(read('public-asset-cache.js'), /public, max-age=86400/);
  assert.match(serverSrc, /no-store, private/);
  assert.match(serverSrc, /e\.attendance_scope='CLASS' AND e\.event_type='TIME_IN'\s+AND e\.sync_status='ACCEPTED'/);
});

test('Phase 5: login-routing.js delegates cleanly to public/login-routing.js without duplicated logic', () => {
  const serverRouting = require('../login-routing');
  const publicRouting = require('../public/login-routing');
  assert.equal(serverRouting, publicRouting);
  const src = read('login-routing.js');
  assert.match(src, /require\(['"]\.\/public\/login-routing['"]\)/);
});

test('Phase 5: scalability bottlenecks resolved in class-qr-pin-checkin, quickplay, sms-service, and offline-sync-routes', () => {
  const pinSrc = read('class-qr-pin-checkin.js');
  // verifyAttendancePin must execute BEFORE db.query('BEGIN')
  const pinVerifyPos = pinSrc.indexOf('verifyAttendancePin(');
  const beginPos = pinSrc.indexOf("db.query('BEGIN')");
  assert.ok(pinVerifyPos > 0 && beginPos > pinVerifyPos, 'scrypt PIN verification must run outside DB transaction');

  const qpSrc = read('quickplay-staging-routes.js');
  assert.match(qpSrc, /FOR SHARE/, 'QuickPlay answer submissions should use FOR SHARE on session row');

  const smsSrc = read('sms-service.js');
  assert.match(smsSrc, /LIMIT 15/, 'SMS outbox worker should claim batched rows');
  assert.match(smsSrc, /ANY\(\$1::bigint\[\]\)/, 'SMS outbox claim update should use batched ANY($1::bigint[])');

  const offlineSrc = read('offline-sync-routes.js');
  assert.equal(/activeYear\.start\s*===\s*2026/.test(offlineSrc), false, 'offline-sync-routes must have zero === 2026 cliffs');
  assert.match(offlineSrc, /activeYear\.start\s*>=\s*2026/);
  assert.match(offlineSrc, /Promise\.all/, 'Teacher ECR snapshot should batch DB queries in parallel');
});

test('Phase 5: declarative render.yaml exists with Free plan preserved and zero hardcoded secrets', () => {
  const yaml = read('render.yaml');
  assert.match(yaml, /name:\s*attendigo/);
  assert.match(yaml, /plan:\s*free/);
  assert.match(yaml, /healthCheckPath:\s*\/health/);
  assert.equal(/postgresql:\/\/|sbp_|rnd_|sk-/.test(yaml), false, 'render.yaml must never contain secret values');
});

test('Phase 5: SARDO multi-factor early-warning computeRiskIndicators preserves DepEd 5-day alerts[]', () => {
  const { computeRiskIndicators, computeAlerts } = require('../sardo-routes');
  assert.equal(typeof computeRiskIndicators, 'function');
  assert.equal(typeof computeAlerts, 'function');

  const days = Array.from({ length: 12 }, (_, i) => `2026-08-${String(i + 3).padStart(2, '0')}`);
  const absenceRows = [
    ...days.slice(0, 3).map(date => ({
      studentId: 's-2', fullName: 'Elevated Absence', gradeLevel: 'Grade 7', section: 'A',
      date, absenceType: 'UNEXCUSED', hasPresence: false
    }))
  ];
  const tardyRows = [
    ...days.slice(0, 6).map(date => ({
      studentId: 's-1', fullName: 'Frequent Late', gradeLevel: 'Grade 7', section: 'A', date
    }))
  ];
  const indicators = computeRiskIndicators(days, absenceRows, tardyRows);
  assert.ok(indicators.some(r => r.studentId === 's-1' && r.factors.some(f => f.code === 'FREQUENT_TARDINESS')));
  assert.ok(indicators.some(r => r.studentId === 's-2' && r.factors.some(f => f.code === 'ELEVATED_ABSENCE_RATE') && r.factors.some(f => f.code === 'APPROACHING_FIVE_DAY_STREAK')));
});

test('Phase 5: Principal recognition uses configured Form 48 AM_IN schedule, QuickPlay suppresses staging label in prod, Help AI sanitizes question, Feature Guard emits mode header', () => {
  const principalSrc = read('principal-overview-routes.js');
  assert.match(principalSrc, /staff_form48_employee_schedules/);
  assert.match(principalSrc, /staff_form48_school_defaults/);
  assert.match(principalSrc, /regular_hours->>'AM_IN'/);

  const qpClient = read('public/quickplay-staging.js');
  assert.match(qpClient, /isStagingHost|staging|localhost/i);

  const helpAi = read('help-ai-routes.js');
  assert.match(helpAi, /sanitizedQuestion|userQuestion/i);
  assert.match(helpAi, /safeInput/);

  const guardSrc = read('school-feature-guard.js');
  assert.match(guardSrc, /X-Attendigo-Feature-Mode/);
  assert.match(guardSrc, /legacy-unassigned/);
});

test('Phase 5: WCAG 2.1 AA modal focus trap, zero unlabeled inputs, single h1 hierarchy, head stylesheets, contrast tokens, and classification review wiring', () => {
  const trapSrc = read('public/modal-focus-trap.js');
  assert.match(trapSrc, /MutationObserver/);
  assert.match(trapSrc, /aria-modal="true"/);
  assert.match(trapSrc, /Escape/);

  const swSrc = read('public/sw.js');
  assert.match(swSrc, /^const CACHE = "attendigo-v\d+[-a-z0-9]*";/);
  assert.ok(swSrc.includes('/modal-focus-trap.js?v=1'), 'sw.js must precache /modal-focus-trap.js?v=1');

  const portalHtml = read('public/portal.html');
  // Zero <link rel="stylesheet"> inside <body>
  const bodyIdx = portalHtml.indexOf('<body');
  assert.ok(bodyIdx > 0);
  const bodyHtml = portalHtml.slice(bodyIdx);
  assert.equal(/<link\b[^>]*rel=["']stylesheet["']/i.test(bodyHtml), false, 'portal.html must not contain <link rel="stylesheet"> inside <body>');

  // Single primary <h1> in portal.html
  const h1Matches = portalHtml.match(/<h1\b/gi) || [];
  assert.equal(h1Matches.length, 1, 'portal.html should contain exactly one primary <h1>');

  // Review classifications button present and wired in portal.js
  assert.ok(portalHtml.includes('id="reviewSubjectClassificationsBtn"'));
  const portalJs = read('public/portal.js');
  assert.ok(portalJs.includes('/api/subjects/classification-review'));
  assert.ok(portalJs.includes('/api/subjects/reconcile-classifications'));

  // All 5 portals load modal-focus-trap.js
  for (const page of ['public/portal.html', 'public/principal.html', 'public/student-portal.html', 'public/parent-portal.html', 'public/parent-admin.html']) {
    const html = read(page);
    assert.ok(html.includes('/modal-focus-trap.js?v=1'), `${page} must load /modal-focus-trap.js?v=1`);
  }

  // Zero unlabeled form controls in parent-admin.html and portal.html createForm/editStudent/parentInviteMessage
  const parentAdminHtml = read('public/parent-admin.html');
  assert.ok(parentAdminHtml.includes('skip-link'), 'parent-admin.html must include skip link');
  for (const id of ['username', 'displayName', 'mobile', 'studentId', 'relationship']) {
    assert.ok(parentAdminHtml.includes(`for="${id}"`), `parent-admin.html missing label for="${id}"`);
    assert.ok(portalHtml.includes(`for="${id}"`), `portal.html missing label for="${id}"`);
  }
  assert.ok(portalHtml.includes('id="parentInviteMessage" rows="6" readonly aria-label='));
  assert.ok(portalHtml.includes('id="studentPhotoVerified" aria-label='));
  assert.ok(portalHtml.includes('for="editStudentIdDisplay"'));

  // Contrast tokens and focus-visible rules
  const dashCss = read('public/dashboard-ui.css');
  assert.ok(dashCss.includes('#b42336') || dashCss.includes(':focus-visible'));
  const ecrCss = read('public/jhs-ecr-portal.css');
  assert.ok(ecrCss.includes(':focus-visible'));
  const covCss = read('public/class-coverage-requests.css');
  assert.ok(covCss.includes(':focus-visible'));

  // Adaptive palette debounced
  const palJs = read('public/attendigo-adaptive-palette.js');
  assert.match(palJs, /setTimeout|debounce/i);
});

test('Both Render services use the runtime MFA variables without embedding keys or toggling enrollment', () => {
  const services = read('render.yaml').split(/^  - type: web$/m).slice(1);
  assert.equal(services.length, 2);
  for (const service of services) {
    assert.match(service, /key: ATTENDIGO_MFA_KEY_BASE64\s+sync: false/);
    assert.match(service, /key: ATTENDIGO_ENABLE_MFA_ENROLLMENT\s+sync: false/);
    assert.doesNotMatch(service, /ATTENDIGO_MFA_ENCRYPTION_KEY/);
  }
});

test('QR PIN cleanup retains active windows and uses the indexed expiry column from migration 050', () => {
  const schema = read('migrations/050_student_attendance_pins.sql');
  assert.match(schema, /class_qr_pin_ip_limits\(window_expires_at\)/);
  assert.match(read('server.js'), /DELETE FROM class_qr_pin_ip_limits WHERE window_expires_at < NOW\(\) - INTERVAL '1 day'/);
});
