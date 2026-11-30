'use strict';

// Focused real Chromium DOM/IndexedDB checks with a synthetic HTTP API fixture.
// Full signed-lease/role/PostgreSQL coverage lives in unified-offline-playwright.cjs.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { launchBrowser } = require('./support/browser-runtime.cjs');

const root = path.resolve(__dirname, '..');
const publicRoot = path.join(root, 'public');
const evidenceDir = process.env.ATTENDIGO_BROWSER_EVIDENCE_DIR;
const json = (res, body, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const schoolId = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const admin = { schoolId, userId: accountId, role: 'SCHOOL_ADMIN', username: 'synthetic_admin', displayName: 'Synthetic School Admin', schoolName: 'Synthetic Pagination School', schoolCode: 'UI_TEST', mustChangePassword: false };
const roster = Array.from({ length: 10000 }, (_, index) => ({
  studentId: 'UI-' + String(index + 1).padStart(5, '0'),
  enrollmentId: '33333333-3333-4333-8333-' + String(index + 1).padStart(12, '0'),
  fullName: 'Learner ' + String(index + 1).padStart(5, '0'),
  gradeLevel: index < 5000 ? 'Grade 7' : 'Grade 8', section: 'A',
  sex: index < 5000 ? 'MALE' : 'FEMALE', active: true,
  parentName: '', parentMobile: '', photoUrl: null
}));

async function main() {
  let authUser = admin;
  let queueReply = 'MISMATCH';
  const uploads = [], requests = [], browserErrors = [], externalRequests = [];
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      requests.push({ method: req.method, path: url.pathname });
      if (url.pathname === '/api/auth/me') return json(res, { user: authUser, expiresAt: new Date(Date.now() + 3600000).toISOString() });
      if (url.pathname === '/api/students') return json(res, { students: roster });
      if (url.pathname === '/api/sync/events') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        uploads.push(body);
        if (queueReply === 'UNAVAILABLE') return json(res, { error: 'Synthetic interruption' }, 503);
        return json(res, { results: [{ eventId: queueReply === 'MISMATCH' ? randomUUID() : body.events[0].eventId, status: queueReply === 'MATCH' ? 'ALREADY_SYNCED' : 'ACCEPTED' }] });
      }
      if (url.pathname === '/api/offline/reachability') return json(res, { ok: true, dbAvailable: true, offlineSigningConfigured: false });
      if (url.pathname.startsWith('/api/offline/')) return json(res, { error: 'Offline signing is outside the synthetic roster fixture' }, 503);
      if (url.pathname === '/api/school/branding') return json(res, { schoolName: admin.schoolName, schoolCode: admin.schoolCode, brandColor: '#2463a5' });
      if (url.pathname === '/api/school/entitlements') return json(res, { configured: true, features: {} });
      if (url.pathname === '/api/class-adviser-assignments') return json(res, { assignments: authUser.teacherDesignations?.includes('CLASS_ADVISER') ? [{ teacherUserId: accountId, gradeLevel: 'Grade 7', section: 'A' }] : [] });
      if (url.pathname === '/api/settings') return json(res, { schoolStartTime: '07:30', schoolGraceMinutes: 15 });
      if (url.pathname.startsWith('/api/')) return json(res, {
        ok: true, periods: [], departments: [], teachers: [], users: [], assignments: [], sections: [],
        days: [], exceptions: [], adjustments: [], templates: [], notifications: [], unreadCount: 0,
        requests: [], items: [], options: [], years: [], programs: [], rows: [], schoolYears: [],
        count: 0, configured: false, students: { active: roster.length }, today: {}, recent: []
      });
      if (url.pathname === '/queue-fixture.html') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html><head><meta charset="utf-8"><title>Queue fixture</title></head><body><h1>Synthetic queue</h1><script src="/offline-attendance.js?v=6"></script></body></html>');
        return;
      }
      const requested = decodeURIComponent(url.pathname === '/' ? '/portal.html' : url.pathname);
      const file = path.resolve(publicRoot, '.' + requested);
      if (!file.startsWith(publicRoot + path.sep)) return res.writeHead(404).end();
      try {
        const body = await fs.readFile(file);
        res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(body);
      } catch { res.writeHead(404).end(); }
    } catch (error) { json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchBrowser();
  const startedAt = new Date().toISOString();
  const result = { suite: 'frontend-integration-browser', startedAt, node: process.version, browser: browser.version(), fixture: 'Synthetic HTTP API; production HTML, scripts, styles, real DOM and IndexedDB; no database', checks: [] };
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'http:' && url.origin === origin) return route.continue();
      if (['data:', 'blob:'].includes(url.protocol)) return route.continue();
      externalRequests.push(url.origin + url.pathname);
      return route.abort();
    });
    await context.addInitScript(() => {
      window.__rosterMetrics = {};
      const fetchOriginal = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        const url = String(args[0]);
        if (/^\/api\/students(?:\?|$)/.test(url)) window.__rosterMetrics.responseAt = performance.now();
        return response;
      };
      new MutationObserver(() => {
        if (!window.__rosterMetrics.firstRenderAt && document.querySelector('#studentRows tr[data-student-enrollment]')) {
          window.__rosterMetrics.firstRenderAt = performance.now();
          window.__rosterMetrics.rows = document.querySelectorAll('#studentRows tr[data-student-enrollment]').length;
        }
      }).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage();
    page.on('pageerror', error => browserErrors.push(error.message));
    await page.goto(origin + '/portal.html?view=students', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#studentRows tr[data-student-enrollment]').length === 100, null, { timeout: 20000 });
    await page.locator('#studentRosterPanel').waitFor({ state: 'visible' });
    assert.match(await page.locator('#studentRosterPageStatus').textContent(), /Showing 1–100 of 10000 matching learners · 10000 total · Page 1 of 100/);
    result.performance = await page.evaluate(() => ({ ...window.__rosterMetrics, responseToFirstRenderMs: window.__rosterMetrics.firstRenderAt - window.__rosterMetrics.responseAt, datasetSize: 10000 }));
    result.checks.push('10,000 synthetic learners render a bounded 100-row first page with exact counts');

    await page.locator('[data-select-student="UI-00001"]').check();
    await page.locator('#studentRosterNext').click();
    await page.waitForFunction(() => document.querySelector('[data-select-student="UI-00101"]'));
    await page.locator('#selectAllStudents').check();
    assert.equal(await page.locator('#selectedStudentCount').textContent(), '101 selected');
    assert.equal(await page.locator('#studentRows [data-select-student]:checked').count(), 100);
    await page.locator('#studentRosterPrevious').click();
    await page.waitForFunction(() => document.querySelector('[data-select-student="UI-00001"]'));
    assert.equal(await page.locator('[data-select-student="UI-00001"]').isChecked(), true);
    assert.equal(await page.locator('#studentRows [data-select-student]:checked').count(), 1);
    result.checks.push('Select this page selects only visible rows; explicit selection survives page changes');

    await page.locator('#studentRosterNext').click();
    await page.locator('#studentRosterSearch').fill('UI-09999');
    await page.waitForFunction(() => document.querySelector('#studentRosterPageStatus')?.textContent.includes('1–1 of 1 matching'));
    assert.equal(await page.locator('#studentRows tr[data-student-enrollment]').count(), 1);
    assert.match(await page.locator('#studentRosterPageStatus').textContent(), /10000 total · Page 1 of 1/);
    assert.equal(await page.locator('#selectedStudentCount').textContent(), '0 selected');
    await page.locator('#studentRosterSearch').fill('does-not-exist');
    await page.waitForFunction(() => document.querySelector('#studentRosterPageStatus')?.textContent.includes('0–0 of 0 matching'));
    assert.equal(await page.locator('#studentRosterNext').isDisabled(), true);
    assert.equal(await page.locator('#selectAllStudents').isDisabled(), true);
    result.checks.push('Search resets to page one, preserves total counts, clears filtered-out selections, and handles zero results');

    await page.locator('#studentRosterSearch').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#studentRows tr[data-student-enrollment]').length === 100);
    await page.locator('#studentRosterView').selectOption('grouped');
    await page.locator('#studentRosterNext').click();
    await page.waitForFunction(() => document.querySelector('#studentRows .student-roster-number')?.textContent === '101. ');
    assert.match(await page.locator('#studentRows .student-sex-group').textContent(), /Male learners · 5000/);
    await page.locator('#bulkQrGrade').selectOption('Grade 8');
    await page.waitForFunction(() => document.querySelector('#studentRosterPageStatus')?.textContent.includes('1–100 of 5000 matching'));
    assert.equal(await page.locator('#studentRows .student-roster-number').first().textContent(), '1. ');
    assert.match(await page.locator('#studentRows .student-sex-group').textContent(), /Female learners · 5000/);
    assert.equal(requests.filter(item => /^\/api\/students\/[^/]+\/qr$/.test(item.path)).length, 0);
    result.checks.push('Grouped learner numbering is continuous across pages and resets per sex; filter changes reset pagination; no eager QR requests');

    if (evidenceDir) {
      await fs.mkdir(evidenceDir, { recursive: true });
      await page.locator('#studentRosterPageStatus').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'roster-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#sidebarBackdrop').dispatchEvent('click');
      await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
      await page.locator('#studentRosterPageStatus').scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await page.screenshot({ path: path.join(evidenceDir, 'roster-mobile.png') });
      result.screenshots = ['roster-desktop.png', 'roster-mobile.png'];
    }
    await context.close();

    authUser = { ...admin, role: 'TEACHER', teacherDesignations: ['SUBJECT_TEACHER'] };
    const teacherContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const teacherPage = await teacherContext.newPage();
    teacherPage.on('pageerror', error => browserErrors.push(error.message));
    await teacherPage.goto(origin + '/portal.html?view=students');
    await teacherPage.waitForFunction(() => document.querySelectorAll('#studentRows tr[data-student-enrollment]').length === 100);
    assert.equal(await teacherPage.locator('#studentRows [data-select-student]').count(), 0);
    assert.equal(await teacherPage.locator('#selectAllStudents').isVisible(), false);
    authUser = { ...authUser, teacherDesignations: ['SUBJECT_TEACHER', 'CLASS_ADVISER'] };
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelectorAll('#studentRows [data-select-student]').length === 100);
    await teacherPage.locator('#selectAllStudents').check();
    assert.equal(await teacherPage.locator('#selectedStudentCount').textContent(), '100 selected');
    await teacherPage.locator('#bulkQrGrade').selectOption('Grade 8');
    await teacherPage.waitForFunction(() => document.querySelector('#studentRosterPageStatus')?.textContent.includes('1–100 of 5000 matching'));
    assert.equal(await teacherPage.locator('#studentRows [data-select-student]').count(), 0);
    assert.equal(await teacherPage.locator('#selectAllStudents').isDisabled(), true);
    assert.equal(await teacherPage.locator('#selectedStudentCount').textContent(), '0 selected');
    result.checks.push('Pagination keeps Subject Teacher batches unavailable and limits Class Adviser selection to the assigned Grade 7 section');
    await teacherContext.close();

    authUser = { ...admin, role: 'TEACHER' };
    queueReply = 'UNAVAILABLE';
    const queueContext = await browser.newContext();
    await queueContext.addInitScript(user => sessionStorage.setItem('schoolAttendance.user', JSON.stringify(user)), authUser);
    const queuePage = await queueContext.newPage();
    queuePage.on('pageerror', error => browserErrors.push(error.message));
    await queuePage.goto(origin + '/queue-fixture.html');
    const eventId = randomUUID();
    const event = { eventId, studentId: 'UI-00001', eventType: 'TIME_IN', attendanceScope: 'CLASS', periodId: '44444444-4444-4444-8444-444444444444', schoolDate: '2026-11-30', occurredAt: '2026-11-30T00:05:00.000Z' };
    await queuePage.evaluate(async payload => {
      await window.AttendigoOffline.enqueueOperation({ type: 'QR_SCAN', operationId: payload.eventId, payload });
      await window.AttendigoOffline.sync({ manual: true });
    }, event);
    await queuePage.reload();
    await queuePage.waitForFunction(async () => (await window.AttendigoOffline.snapshot()).pending === 1 && !(await window.AttendigoOffline.snapshot()).syncing);
    const retained = await queuePage.evaluate(async () => (await window.AttendigoOffline.pending())[0]);
    assert.ok(retained.encrypted?.ciphertext?.length);
    assert.equal(retained.event, undefined);
    assert.equal(JSON.stringify(retained).includes('UI-00001'), false);
    queueReply = 'MISMATCH';
    const mismatched = await queuePage.evaluate(async () => {
      const sync = await window.AttendigoOffline.sync({ manual: true });
      return { sync, snapshot: await window.AttendigoOffline.snapshot() };
    });
    assert.equal(Object.keys(mismatched.sync.confirmations).length, 0);
    assert.equal(mismatched.snapshot.pending, 1);
    assert.equal(mismatched.snapshot.needsReview, 0);
    queueReply = 'MATCH';
    const confirmed = await queuePage.evaluate(async () => {
      const sync = await window.AttendigoOffline.sync({ manual: true });
      return { sync, snapshot: await window.AttendigoOffline.snapshot() };
    });
    assert.equal(confirmed.sync.confirmations[eventId].status, 'ALREADY_SYNCED');
    assert.equal(confirmed.snapshot.pending, 0);
    assert.equal(confirmed.snapshot.confirmedCount, 1);
    assert.ok(uploads.length >= 3);
    for (const body of uploads) assert.deepEqual(body.events, [event]);
    result.checks.push('Real IndexedDB retains encrypted scan through reload/503 and wrong-event ACK; correct replay ACK removes only the same immutable event and saves its receipt');
    await queueContext.close();
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(browserErrors, []);
    result.checks.push('No external requests or uncaught browser exceptions');
    result.sourceHashes = {};
    for (const file of ['public/portal.js', 'public/portal.html', 'public/offline-attendance.js', 'public/sw.js', 'tests/frontend-integration-browser.cjs']) {
      result.sourceHashes[file] = createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex');
    }
    result.status = 'PASS';
    result.completedAt = new Date().toISOString();
    console.log(JSON.stringify(result, null, 2));
    if (evidenceDir) await fs.writeFile(path.join(evidenceDir, 'frontend-browser.json'), JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    console.error(JSON.stringify({ ...result, status: 'FAIL', error: error.stack, browserErrors, externalRequests, lastRequests: requests.slice(-20) }, null, 2));
    throw error;
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
