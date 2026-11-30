'use strict';

// Exercise the real staff portal controller, route history, shell styles and
// role navigation against isolated synthetic HTTP responses. No live database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');

const publicDir = path.join(__dirname, '..', 'public');
const teacher = { role: 'TEACHER', userId: 'fixture-teacher', schoolId: 'fixture-school',
  username: 'fixture.teacher', displayName: 'Fixture Teacher', schoolName: 'Toolkit Test School',
  schoolCode: 'TEST', teacherDesignations: ['SUBJECT_TEACHER'] };
const roster = [
  { studentId: 'fixture-1', fullName: 'Fixture Learner One', gradeLevel: 'Grade 7', section: 'A',
    parentMobile: 'PRIVATE_TEST_CONTACT', lrn: 'PRIVATE_TEST_LRN', qrToken: 'PRIVATE_TEST_QR' },
  { studentId: 'fixture-2', fullName: 'Fixture Learner Two', gradeLevel: '7', section: 'A' }
];
const state = { user: teacher, roster, rosterError: false, holdIdentity: true, releaseIdentity: null, requests: [] };

function fixtureHtml() {
  // Optional unrelated modules are excluded; the actual portal and all its
  // required DOM and styles remain intact. No authentication code is replaced.
  const html = fs.readFileSync(path.join(publicDir, 'portal.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const dependencies = ['app-dialog.js', 'dashboard-icons.js', 'dashboard-appearance.js',
    'schedule-relationships.js', 'timetable-grid.js', 'student-name-format.js',
    'teacher-scanner-schedule.js', 'classroom-toolkit.js'];
  const scripts = dependencies.map(name => '<script src="/' + name + '"></script>').join('\n');
  const capture = `<script>
    window.__toolkitContexts = [];
    window.__toolkitDestroyCount = 0;
    const toolkit = window.AttendigoClassroomToolkit;
    window.AttendigoClassroomToolkit = {...toolkit};
    for (const method of ['mount', 'updateContext']) {
      const original = toolkit[method];
      window.AttendigoClassroomToolkit[method] = function(context) {
        window.__toolkitContexts.push({
          user: context.user, loading: context.loading, error: context.error, offline: context.offline,
          students: (context.students || []).map(student => ({...student}))
        });
        return original.call(this, context);
      };
    }
    const destroy = toolkit.destroy;
    window.AttendigoClassroomToolkit.destroy = function() {
      window.__toolkitDestroyCount += 1;
      return destroy.call(this);
    };
  </script>`;
  return html.replace('</body>', scripts + capture +
    '<script src="/portal.js"></script><script src="/attendigo-adaptive-palette.js"></script>' +
    '<script src="/attendigo-role-workspaces.js"></script><script src="/simplified-workspace.js"></script>' +
    '<script src="/teacher-dashboard.js"></script></body>');
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function startServer() {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/api/')) {
      state.requests.push({ path: pathname, method: req.method, authorization: req.headers.authorization });
      if (pathname === '/api/auth/me') {
        if (state.holdIdentity) await new Promise(resolve => { state.releaseIdentity = resolve; });
        return sendJson(res, { user: state.user });
      }
      if (pathname === '/api/students') return state.rosterError
        ? sendJson(res, { error: 'Fixture roster unavailable' }, 503) : sendJson(res, { students: state.roster });
      if (pathname === '/api/school/entitlements') return sendJson(res, { features: { planner: true } });
      if (pathname === '/api/school/branding') return sendJson(res, { branding: {
        schoolName: 'Toolkit Test School', schoolCode: 'TEST', brandColor: '#4f2dcc', logoUrl: null
      } });
      if (pathname === '/api/admin/dashboard') return sendJson(res, {
        students: { active: state.roster.length }, today: {}, recent: [], learnerAttendance: {}
      });
      return sendJson(res, { ok: true, periods: [], sections: [], assignments: [], departments: [],
        days: [], templates: [], exceptions: [], adjustments: [], teachers: [], users: [], items: [] });
    }
    if (pathname === '/portal.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fixtureHtml()); return;
    }
    if (pathname === '/portal-login.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><title>Signed out fixture</title><h1>Signed out</h1>'); return;
    }
    const filename = path.resolve(publicDir, '.' + pathname);
    if (!filename.startsWith(publicDir + path.sep)) { res.writeHead(403); res.end(); return; }
    fs.readFile(filename, (error, bytes) => {
      if (error) { res.writeHead(404); res.end(); return; }
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
        '.png': 'image/png', '.woff2': 'font/woff2' }[path.extname(filename)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' }); res.end(bytes);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

(async () => {
  const { server, origin } = await startServer();
  const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
  assert.ok(['chromium', 'webkit'].includes(engineName), 'Choose Chromium or WebKit');
  let browser;
  try {
    browser = await playwright[engineName].launch({ headless: true,
      ...(engineName === 'chromium' && process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // A cached identity must not grant access before /api/auth/me has returned.
    await page.addInitScript(() => sessionStorage.setItem('schoolAttendance.user', JSON.stringify({
      role: 'TEACHER', userId: 'stale-user', schoolId: 'wrong-school'
    })));
    await page.goto(origin + '/portal.html?view=classroomToolkit', { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#classroomToolkit').textContent(), '');
    assert.equal(await page.locator('#classroomToolkitNav').isHidden(), true);
    state.holdIdentity = false;
    state.releaseIdentity();
    await page.waitForSelector('#classroomToolkit .ctk-card');
    await page.waitForFunction(() => window.__toolkitContexts.some(c => !c.loading && c.students.length === 2));
    assert.equal(await page.locator('#classroomToolkitView').isVisible(), true);
    assert.equal(await page.locator('#peopleNavChildren #classroomToolkitNav').isVisible(), true);
    const contexts = await page.evaluate(() => window.__toolkitContexts);
    assert.ok(contexts.every(c => c.user.userId === 'fixture-teacher'));
    for (const context of contexts) for (const student of context.students) {
      assert.deepEqual(Object.keys(student).sort(), ['fullName', 'gradeLevel', 'section', 'studentId']);
    }
    assert.equal(state.requests.filter(r => r.path === '/api/students').length, 1, 'Reuse portal roster request');
    assert.ok(state.requests.every(r => !r.authorization), 'Use existing cookie session');

    // Exercise the real navigation handler and browser history, keeping a task draft.
    await page.locator('#classroomToolkit [data-action="open"][data-tool="tasks"]').first().click();
    const titleField = page.locator('#classroomToolkit [data-field="task-title"]');
    await titleField.fill('Portal routing keeps this task');
    await page.locator('#dashboardNav').click();
    assert.equal(await page.locator('#classroomToolkitView').isHidden(), true);
    await page.goBack();
    await page.waitForSelector('#classroomToolkitView:not([hidden])');
    assert.equal(await titleField.inputValue(), 'Portal routing keeps this task');

    // Check the actual fixed-sidebar shell, not only a standalone toolkit canvas.
    await page.locator('#classroomToolkit [data-action="back"]').first().click();
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const geometry = await page.evaluate(() => {
        const root = document.getElementById('classroomToolkit');
        const box = root.getBoundingClientRect();
        return { viewport: innerWidth, left: box.left, right: box.right,
          scroll: root.scrollWidth, client: root.clientWidth };
      });
      assert.ok(geometry.left >= -1 && geometry.right <= geometry.viewport + 1, JSON.stringify({ width, geometry }));
      assert.ok(geometry.scroll <= geometry.client + 1, JSON.stringify({ width, geometry }));
    }
    if (process.env.TOOLKIT_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.TOOLKIT_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.TOOLKIT_SCREENSHOT_DIR, 'toolkit-portal-desktop.png') });
      await page.locator('#classroomToolkit .ctk-catalogue').evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await page.screenshot({ path: path.join(process.env.TOOLKIT_SCREENSHOT_DIR, 'toolkit-portal-tools.png') });
      await page.evaluate(() => { document.querySelector('.main-area').scrollTop = 0; });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => {
        const sidebar = document.getElementById('sidebar').getBoundingClientRect();
        return sidebar.right <= 1;
      });
      await page.screenshot({ path: path.join(process.env.TOOLKIT_SCREENSHOT_DIR, 'toolkit-portal-mobile.png'), fullPage: true });
      await page.evaluate(() => window.DashboardAppearance.select('dark'));
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.locator('#classroomToolkit .ctk-catalogue').evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await page.screenshot({ path: path.join(process.env.TOOLKIT_SCREENSHOT_DIR, 'toolkit-portal-dark.png') });
    }
    assert.deepEqual(errors, [], 'Portal integration has no uncaught script errors');

    // A roster service failure clears student tools while leaving utility tools usable.
    state.rosterError = true;
    await page.evaluate(() => document.getElementById('refreshButton').click());
    await page.waitForFunction(() => window.__toolkitContexts.some(c => c.error && c.students.length === 0));
    assert.equal(await page.locator('#classroomToolkit .ctk-card').count(), 8);
    assert.equal(await page.locator('#classroomToolkit').textContent().then(s => s.includes('PRIVATE_TEST_')), false);
    // The toolkit receives the roster result before the refresh finishes its
    // secondary requests. Complete that cycle before navigating the fixture.
    await page.waitForFunction(() => document.getElementById('refreshButton').disabled === false);

    // Expiring a validated offline session must release native fullscreen and
    // all local classroom state, even if the presentation is currently open.
    state.rosterError = false;
    await page.goto(origin + '/portal.html?view=classroomToolkit', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#classroomToolkit .ctk-card');
    // Cards mount early; finish this isolated page's initial API requests before
    // exercising expiry and a second, explicit Refresh cycle.
    await page.waitForLoadState('networkidle');
    await page.locator('#classroomToolkit [data-action="classroom"]').first().click();
    await page.waitForSelector('.ctk-classroom');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('attendigo:offline-authorization-expired')));
    await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.ctk-classroom'));
    assert.equal(await page.locator('#classroomToolkit').textContent(), '');
    await page.evaluate(() => document.getElementById('refreshButton').click());
    await page.waitForFunction(() => document.getElementById('refreshButton').disabled === false);
    assert.equal(await page.locator('#classroomToolkit').textContent(), '', 'Expired context cannot remount');

    await page.evaluate(() => document.getElementById('logoutButton').click());
    await page.waitForURL('**/portal-login.html');
    await page.close();

    // Reverification must revoke teacher state before later account requests,
    // including a platform role that does not call loadSchoolData at all.
    const switching = await browser.newPage();
    await switching.goto(origin + '/portal.html?view=classroomToolkit', { waitUntil: 'domcontentloaded' });
    await switching.waitForSelector('#classroomToolkit .ctk-card');
    state.user = { role: 'SUPER_ADMIN', userId: 'fixture-platform' };
    await switching.evaluate(() => window.dispatchEvent(new CustomEvent('attendigo:connectivity-restored')));
    await switching.waitForFunction(() => window.__toolkitDestroyCount > 0);
    assert.equal(await switching.locator('#classroomToolkit').textContent(), '');
    await switching.close();

    // Other staff roles cannot open the toolkit through a copied teacher URL.
    state.rosterError = false;
    for (const role of ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'GATE_KEEPER']) {
      state.user = { ...teacher, role, userId: 'fixture-' + role };
      const other = await browser.newPage();
      await other.goto(origin + '/portal.html?view=classroomToolkit', { waitUntil: 'domcontentloaded' });
      await other.evaluate(() => window.attendigoStaffIdentity);
      await other.waitForFunction(() => document.querySelector('.portal-layout')?.dataset.attendigoRole);
      assert.equal(await other.locator('#classroomToolkitNav').isHidden(), true, role);
      assert.equal(await other.locator('#classroomToolkitView').isHidden(), true, role);
      assert.equal(await other.locator('#classroomToolkit').textContent(), '', role);
      await other.close();
    }
    assert.deepEqual(errors, [], 'Expiry and logout have no uncaught script errors');
    console.log(engineName + ' classroom toolkit portal identity, roster, routing, responsive shell and role checks passed');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
