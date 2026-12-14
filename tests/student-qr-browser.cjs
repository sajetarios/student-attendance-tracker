'use strict';
// Local synthetic browser acceptance. Uses the shipped pages, service worker,
// HttpOnly cookies, Web Crypto, and IndexedDB; no school accounts or database.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const playwright = require('playwright');
const engine = process.env.PLAYWRIGHT_BROWSER || 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine), 'Select chromium or webkit');
const { issueOfflineLease, offlineAuthorizationContext } = require('../offline-authorization-lease');
const { issueOfflineClassQrGrant } = require('../offline-qr-grant');
const publicRoot = path.resolve(__dirname, '../public');
const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const issuer = signer.publicKey.export({ format: 'jwk' });
const user = { role: 'STUDENT', schoolId: 'fixture-school', studentAccountId: 'fixture-student-account', studentId: 'fixture-student', departmentId: null, displayName: 'Fixture Learner', mustChangePassword: false };
const profile = { studentId: user.studentId, fullName: user.displayName, gradeLevel: '7', section: 'A' };
const expiresAt = new Date(Date.now() + 3600000).toISOString();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const state = { transportUnavailable: false, authStatus: 200, statusCode: 200, submitCode: 201, posts: 0, accepted: new Set(), statusBySession: new Map(), authCookies: [] };
const body = req => new Promise(resolve => { let text = ''; req.on('data', chunk => { text += chunk; }); req.on('end', () => { try { resolve(JSON.parse(text || '{}')); } catch { resolve({}); } }); });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const leaseInput = () => ({ user, sessionId: 'fixture-session', expiresAt, privateKey, now: Date.now() });
const snapshotData = () => ({ school: { schoolName: 'Fixture School', brandColor: '#18539e' }, serverDate: today, student: { profile, periods: [], recentAttendance: [], offlineQrIssuerPublicKey: issuer } });
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
const server = http.createServer(async (req, res) => {
  try {
    if (state.transportUnavailable) return json(res, 503, { error: 'Synthetic school-server outage' });
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    if (route === '/fixture/sign-in') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'fixture_session=active; HttpOnly; SameSite=Lax; Path=/' });
      res.end('<!doctype html><title>Local fixture session</title><p>Fixture session established.</p>'); return;
    }
    if (route.startsWith('/api/')) {
      const signedIn = /(?:^|;\s*)fixture_session=active(?:;|$)/.test(req.headers.cookie || '');
      if (route === '/api/auth/me') { state.authCookies.push(signedIn); return json(res, !signedIn ? 401 : state.authStatus, signedIn && state.authStatus === 200 ? { user, expiresAt } : {}); }
      if (route === '/api/offline/reachability') return json(res, 200, { ok: true, dbAvailable: true, offlineSigningConfigured: true });
      if (!signedIn) return json(res, 401, {});
      if (route === '/api/auth/offline-context') return json(res, 200, offlineAuthorizationContext(leaseInput()));
      if (route === '/api/auth/offline-lease') return json(res, 200, issueOfflineLease({ ...leaseInput(), devicePublicKey: (await body(req)).devicePublicKey }));
      if (route === '/api/offline/snapshot') return json(res, 200, { role: 'STUDENT', schoolId: user.schoolId, accountId: user.studentAccountId, generatedAt: new Date().toISOString(), serverDate: today, etag: '"fixture"', data: snapshotData() });
      if (route === '/api/student/profile') return json(res, 200, { student: profile, school: { schoolName: 'Fixture School' } });
      if (route === '/api/student/attendance') return json(res, 200, { attendance: [], schoolDate: today });
      if (route === '/api/special-programs/mine') return json(res, 200, { students: [] });
      if (route === '/api/class-qr/check-in/status') return json(res, state.statusBySession.get(url.searchParams.get('sessionId')) || state.statusCode, (state.statusBySession.get(url.searchParams.get('sessionId')) || state.statusCode) === 200 ? { recorded: state.accepted.has(url.searchParams.get('sessionId')), status: state.accepted.has(url.searchParams.get('sessionId')) ? 'PRESENT' : null, class: { subject_name: 'English', section: 'A' } } : { error: 'Fixture service temporarily unavailable' });
      if (route === '/api/class-qr/check-in' && req.method === 'POST') {
        const data = await body(req); state.posts++;
        if ((data.expectedSchoolId && data.expectedSchoolId !== user.schoolId) || (data.expectedStudentAccountId && data.expectedStudentAccountId !== user.studentAccountId)) return json(res, 409, { code: 'ACCOUNT_CHANGED' });
        if (state.submitCode === 201) { state.accepted.add(data.sessionId); return json(res, 201, { ok: true, status: 'PRESENT' }); }
        return json(res, state.submitCode, { error: state.submitCode === 403 ? 'Student is not enrolled in this class.' : state.submitCode === 410 ? 'QR expired. Scan the current code.' : 'Fixture service temporarily unavailable' });
      }
      if (route.startsWith('/api/offline/receipts/')) return json(res, 404, {});
      if (route === '/api/class-qr/offline-check-in') return json(res, 503, { error: 'Synthetic offline replay held for local inspection' });
      return json(res, 200, { ok: true, enabled: false, notifications: [], unreadCount: 0, activities: [], sessions: [], items: [], preferences: {} });
    }
    const full = path.resolve(publicRoot, '.' + route);
    if (!full.startsWith(publicRoot + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(full).pipe(res);
  } catch (error) { json(res, 500, { error: 'Fixture request failed' }); }
});
const uuid = n => `12345678-1234-4234-8234-${String(n).padStart(12, '0')}`;
let origin;
const qrLink = n => `${origin}/class-qr-checkin.html?sessionId=${uuid(n)}&token=${'a'.repeat(64)}`;
async function legacyRows(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('attendigo-student-class-outbox-v1', 1);
    req.onsuccess = () => { const db = req.result, tx = db.transaction('scans'), read = tx.objectStore('scans').getAll(); read.onsuccess = () => { resolve(read.result.map(row => ({ id: row.id, state: row.state, reason: row.reason, encrypted: Boolean(row.cipher?.length) }))); db.close(); }; read.onerror = () => reject(read.error); };
    req.onerror = () => reject(req.error);
  }));
}
async function clickConfirm(page) { await page.locator('#studentQrConfirm').click(); await page.waitForFunction(() => !document.getElementById('studentQrFeedback').textContent.startsWith('Recording')); }
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await playwright[engine].launch({ headless: true, ...(engine === 'chromium' ? { ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(String(error))));
  try {
    const login = await context.newPage(); await login.goto(origin + '/fixture/sign-in');
    const portal = await context.newPage();
    await portal.goto(origin + '/student-portal.html');
    await portal.waitForFunction(() => !document.getElementById('studentScanQr').disabled);
    const account = portal.locator('#studentAccountTrigger');
    const dropdown = portal.locator('#accountDropdown');
    for (const width of [320, 768, 1280]) {
      await portal.setViewportSize({ width, height: 844 });
      await portal.evaluate(() => window.scrollTo(0, 0));
      assert.equal(await portal.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const instruction = await portal.locator('#studentQrReady').boundingBox();
      const scan = await portal.locator('#studentScanQr').boundingBox();
      assert.ok(scan.y >= instruction.y + instruction.height && scan.y - instruction.y - instruction.height <= 36,
        'The scan action should sit directly below its instructions at width ' + width);
      await account.press('Enter');
      const menu = await dropdown.boundingBox();
      assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= width, 'The account panel fits at width ' + width);
      assert.equal(await portal.locator('#studentLogout svg').count(), 1);
      await account.press('Tab');
      assert.equal(await portal.evaluate(() => document.activeElement.id), 'studentRefresh');
      await portal.keyboard.press('Escape');
      assert.equal(await dropdown.isVisible(), false);
      assert.equal(await portal.evaluate(() => document.activeElement.id), 'studentAccountTrigger');
    }
    await portal.setViewportSize({ width: 390, height: 844 });
    await account.click();
    await dropdown.getByRole('button', { name: 'Dark' }).click();
    assert.equal(await portal.locator('html').getAttribute('data-ui-theme'), 'dark');
    await dropdown.getByRole('button', { name: 'Light' }).click();
    assert.equal(await portal.locator('html').getAttribute('data-ui-theme'), 'light');
    await portal.keyboard.press('Escape');
    await portal.locator('[data-student-history-metric="LATE"]').click();
    const lateFilter = portal.locator('#studentLateFilter');
    assert.equal(await lateFilter.isChecked(), true);
    assert.equal(await lateFilter.isVisible(), true);
    assert.ok((await lateFilter.boundingBox()).width <= 24, 'Late filter retains a native checkbox size');
    assert.equal(await portal.locator('#studentHistoryFilterToggle').getAttribute('aria-expanded'), 'true');

    await portal.evaluate(() => {
      window.Html5Qrcode = class {
        async start() { throw new Error('Camera permission denied by fixture'); }
        clear() {}
      };
    });
    await portal.locator('#studentBottomScanBtn').click();
    await portal.waitForFunction(() => document.getElementById('studentQrFeedback').textContent.includes('Camera unavailable'));
    assert.equal(await portal.evaluate(() => document.activeElement.id), 'studentScannerHeading');
    await portal.locator('#studentQrStop').click();
    assert.equal(await portal.locator('#studentQrScannerCard').isVisible(), false);
    assert.equal(await portal.evaluate(() => document.activeElement.id), 'studentBottomScanBtn');
    await portal.close();
    console.log('PASS Student Portal controls fit phone, tablet and desktop; keyboard, late filter and scanner fallback work');

    const external = await context.newPage();
    await external.goto(qrLink(1));
    await external.waitForFunction(() => !document.getElementById('checkin').disabled);
    assert.equal(await external.locator('#studentSignIn').isVisible(), false);
    assert.match(await external.locator('#intro').innerText(), /Signed in as Fixture Learner/);
    await external.locator('#checkin').click();
    await external.waitForFunction(() => document.getElementById('message').dataset.state === 'success');
    assert.equal(state.posts, 1);
    const sameSessionTab = await context.newPage(); await sameSessionTab.goto(qrLink(1));
    await sameSessionTab.waitForFunction(() => document.getElementById('checkin').textContent === 'Already checked in');
    assert.equal(await sameSessionTab.locator('#studentSignIn').isVisible(), false);
    console.log('PASS same-origin HttpOnly cookie is reused by a new QR tab; duplicate avoids another submission');

    state.statusCode = 503;
    await external.goto(qrLink(2));
    await external.locator('#openStudentScanner').waitFor({ state: 'visible' });
    await external.locator('#openStudentScanner').click();
    await external.waitForFunction(() => document.getElementById('studentQrConfirm')?.textContent === 'Save pending scan', { timeout: 20000 });
    assert.equal(await external.evaluate(() => sessionStorage.getItem('schoolAttendance.pendingClassQr')), null);
    await clickConfirm(external);
    await external.waitForFunction(() => document.getElementById('studentQrPendingCount').textContent === '1');
    assert.equal((await legacyRows(external))[0].encrypted, true);
    console.log('PASS external QR continuation resumes inside Student Portal; HTTP 503 saves encrypted pending scan');

    state.statusBySession.set(uuid(2), 503); state.statusCode = 200; state.submitCode = 403;
    await external.evaluate(raw => window.StudentClassQrScanner.resume(raw), qrLink(3));
    await clickConfirm(external);
    assert.match(await external.locator('#studentQrFeedback').innerText(), /not enrolled/);
    assert.equal(await external.locator('#studentQrConfirm').isDisabled(), true);
    assert.equal((await legacyRows(external)).length, 1);
    state.submitCode = 503;
    await external.evaluate(raw => window.StudentClassQrScanner.resume(raw), qrLink(4));
    await clickConfirm(external);
    await external.waitForFunction(() => document.getElementById('studentQrPendingCount').textContent === '2');
    assert.equal((await legacyRows(external)).length, 2);
    state.statusBySession.clear(); state.submitCode = 410;
    await external.locator('#studentQrSync').click();
    await external.waitForFunction(() => document.getElementById('studentQrReviewCount').textContent === '2');
    const postsAfterReview = state.posts;
    await external.locator('#studentQrSync').click();
    await external.waitForFunction(() => document.getElementById('studentQrSyncFeedback').textContent.startsWith('Sync check finished'));
    assert.equal(state.posts, postsAfterReview);
    assert.ok((await legacyRows(external)).every(row => row.state === 'REVIEW' && /QR expired/.test(row.reason)));
    console.log('PASS 403 stops submission; 503 remains pending; expired offline online-token scans become teacher review without repeated POST');

    const setup = await context.newPage(); await setup.goto(origin + '/student-qr-offline.html');
    await setup.waitForFunction(() => window.AttendigoOfflineAuthorizationStore && !document.getElementById('studentScanQr').disabled);
    const input = leaseInput(), authCtx = offlineAuthorizationContext(input);
    const begun = await setup.evaluate(ctx => window.AttendigoOfflineAuthorizationStore.begin('STUDENT', ctx), authCtx);
    const lease = issueOfflineLease({ ...input, devicePublicKey: begun.devicePublicKey });
    await setup.evaluate(async ({ generation, lease, authCtx, data, today }) => {
      if (!await window.AttendigoOfflineAuthorizationStore.complete('STUDENT', generation, lease, authCtx)) throw Error('Fixture authorization failed');
      const claims = await window.AttendigoOfflineAuthorizationStore.authorize('STUDENT');
      await window.AttendigoOfflineSnapshots.save(claims, { etag: '"fixture"', generatedAt: new Date().toISOString(), serverDate: today, data });
    }, { generation: begun.generation, lease, authCtx, data: snapshotData(), today });
    const teacherPublic = await setup.evaluate(async () => {
      window.fixtureTeacherKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
      return crypto.subtle.exportKey('jwk', window.fixtureTeacherKey.publicKey);
    });
    const now = Date.now();
    const grant = issueOfflineClassQrGrant({ schoolId: user.schoolId, teacherUserId: 'fixture-teacher', periodId: uuid(9), schoolDate: today, gradeLevel: '7', section: 'A', subjectName: 'English', startsAt: now - 60000, closesAt: now + 3600000, devicePublicKey: teacherPublic, privateKey, now });
    const signed = await setup.evaluate(g => window.AttendigoOfflineQrClient.signOfflineClassQrToken({ grantPayload: g.payload, grantSignature: g.signature, ttlMs: 300000, signBytes: bytes => crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, window.fixtureTeacherKey.privateKey, bytes) }), grant);
    await setup.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
    await setup.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 20000 });
    // Every test page is closed before reopening with no tab storage. WebKit's
    // automation offline switch prevents cold service-worker startup, so use
    // the same server-wide 503 fixture as the existing multi-engine gate.
    for (const page of context.pages()) await page.close();
    state.transportUnavailable = true;
    if (engine !== 'webkit') await context.setOffline(true);
    await context.addInitScript(expectedOrigin => {
      // Chromium also invokes this hook on the new tab's opaque about:blank
      // document. Inspect storage only on the actual synthetic school origin.
      if (location.origin === expectedOrigin) window.fixtureInitialSessionLength = sessionStorage.length;
    }, origin);
    let cold = await context.newPage(); await cold.goto(origin + '/student-qr-offline.html');
    await cold.waitForFunction(() => /Offline ready/.test(document.getElementById('studentOfflinePageStatus')?.textContent), { timeout: 20000 });
    assert.equal(await cold.evaluate(() => window.fixtureInitialSessionLength), 0);
    assert.equal(await cold.evaluate(() => navigator.onLine), engine === 'webkit');
    await cold.evaluate(raw => window.StudentClassQrScanner.resume(raw), signed.raw);
    await clickConfirm(cold);
    await cold.waitForFunction(() => document.getElementById('studentQrPendingCount').textContent === '1');
    const signedCount = page => page.evaluate(async () => { const claims = await window.AttendigoOfflineAuthorizationStore.authorize('STUDENT'); const queue = await window.AttendigoOffline.listForVerifiedClaims(claims); return queue.items.filter(item => item.type === 'STUDENT_OFFLINE_QR').length; });
    assert.equal(await signedCount(cold), 1);
    await cold.close(); cold = await context.newPage(); await cold.goto(origin + '/student-qr-offline.html');
    await cold.waitForFunction(() => /Offline ready/.test(document.getElementById('studentOfflinePageStatus')?.textContent));
    await cold.evaluate(raw => window.StudentClassQrScanner.resume(raw), signed.raw);
    await clickConfirm(cold);
    assert.match(await cold.locator('#studentQrFeedback').innerText(), /already saved.*pending verification/);
    assert.equal(await signedCount(cold), 1);
    assert.equal(await cold.locator('#studentQrReviewCount').innerText(), '2');
    console.log('PASS actual service worker cold reopen, signed authorization, real Web Crypto/IndexedDB save and cross-reload deduplication');

    // Seed a rejected state only in this disposable browser to exercise the
    // cross-reload response from the shared durable queue.
    await cold.evaluate(async () => {
      const claims = await window.AttendigoOfflineAuthorizationStore.authorize('STUDENT');
      const queued = await window.AttendigoOffline.listForVerifiedClaims(claims);
      const item = queued.items.find(value => value.type === 'STUDENT_OFFLINE_QR');
      await new Promise((resolve, reject) => { const request = indexedDB.open('attendigo-device-attendance-v1', 2); request.onsuccess = () => { const db = request.result, tx = db.transaction('events', 'readwrite'), store = tx.objectStore('events'), get = store.get(item.id); get.onsuccess = () => store.put({ ...get.result, status: 'REVIEW', reason: 'Synthetic teacher review required' }); tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => reject(tx.error); }; });
    });
    await cold.close(); cold = await context.newPage(); await cold.goto(origin + '/student-qr-offline.html');
    await cold.waitForFunction(() => /Offline ready/.test(document.getElementById('studentOfflinePageStatus')?.textContent));
    await cold.evaluate(raw => window.StudentClassQrScanner.resume(raw), signed.raw);
    await clickConfirm(cold);
    assert.match(await cold.locator('#studentQrFeedback').innerText(), /already saved and needs teacher review/);
    assert.equal(await signedCount(cold), 1);
    assert.equal(await cold.locator('#studentQrPendingCount').innerText(), '0');
    assert.equal(await cold.locator('#studentQrReviewCount').innerText(), '3');
    console.log('PASS a previously rejected signed capture remains teacher review after cold reopen; no duplicate or misleading pending confirmation');

    const deepLink = await context.newPage(); await deepLink.goto(qrLink(5));
    await deepLink.locator('#openStudentScanner').waitFor({ state: 'visible', timeout: 20000 });
    assert.equal(await deepLink.evaluate(() => sessionStorage.getItem('schoolAttendance.pendingClassQr')?.startsWith('/class-qr-checkin.html?')), true);
    console.log('PASS first offline external QR navigation preserves its continuation using the clean static shell');

    state.transportUnavailable = false;
    if (engine !== 'webkit') await context.setOffline(false);
    state.authStatus = 401;
    await cold.goto(origin + '/student-qr-offline.html');
    await cold.waitForFunction(() => /Sign in to your Student Portal/.test(document.getElementById('studentOfflinePageStatus')?.textContent));
    assert.equal(await cold.locator('#studentScanQr').isDisabled(), true);
    assert.equal(await cold.evaluate(() => window.AttendigoOfflineAuthorizationStore.authorize('STUDENT')), null);
    assert.equal((await legacyRows(cold)).length, 2);
    assert.ok(state.authCookies.every(Boolean), 'Every authenticated fixture request used the existing cookie');
    assert.deepEqual(errors, [], 'Browser pages must have no uncaught runtime errors');
    console.log(JSON.stringify({ suite: 'student-qr-browser', browser: engine, viewport: '390x844', cookieReuse: true, coldCachedReopen: true, unavailableMode: engine === 'webkit' ? 'server-wide HTTP 503 (Playwright WebKit setOffline cannot cold-start service workers)' : 'browser network offline', signedQrDeduplicated: true, reviewPreserved: true, apiDeniedRevokes: true, uncaughtErrors: errors.length }));
  } finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; server.close(); });
