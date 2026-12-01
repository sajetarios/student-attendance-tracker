'use strict';

// Exercise the real staff portal controller, route history, shell styles and
// role navigation against isolated synthetic HTTP responses. No live database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');
const helpCatalog = require('../public/attendigo-help-topics');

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
    '<script src="/teacher-dashboard.js"></script><script src="/attendigo-help-topics.js"></script><script src="/attendigo-help-guide.js"></script></body>');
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
      if(pathname==='/api/help/config')return sendJson(res,{revision:helpCatalog.revision,policyVersion:1,activeIds:helpCatalog.forRole(state.user.role).map(t=>t.id),aiEnabled:false});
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

async function checkPresentationFallback(page) {
  const toolAction = (name, suffix = '') => page.locator('#classroomToolkit .ctk-content [data-action="' + name + '"]' + suffix).first();
  const toolField = name => page.locator('#classroomToolkit .ctk-content [data-field="' + name + '"]').first();
  const enter = async tool => toolAction('open', '[data-tool="' + tool + '"]').click();
  const back = async () => toolAction('back').click();
  const longTitle = 'Explain the evidence clearly, compare different approaches, and build a shared conclusion together.';
  await enter('tasks');
  await toolField('task-title').fill(longTitle);
  await toolField('task-body').fill([
    'Read the question carefully and identify what you already know. '.repeat(5),
    'Discuss the evidence with your partner before deciding on an explanation. '.repeat(5),
    'ExplainYourReasoningWithoutLeavingAnyLearnerBehind'.repeat(5),
    'Write a clear conclusion and be ready to explain the evidence that supports it. '.repeat(5)
  ].join('\n'));
  await toolAction('task-template', '[data-template="checklist"]').click();
  await back(); await enter('groups');
  await toolField('group-count').fill('2');
  await toolAction('groups-make').click();
  await back(); await enter('agenda');
  for (const title of ['Discuss a detailed explanation with your partner before sharing it with the whole class.', 'Compare both explanations and choose the strongest supporting evidence.']) {
    await toolAction('agenda-add').click();
    await page.locator('.ctk-content [data-field="agenda-title"]').last().fill(title);
  }
  await back(); await enter('score');
  await toolField('score-name').fill('The Thoughtful Collaborators With A Long Classroom Team Name');
  await toolAction('score-add', '[data-delta="1"]').click();
  await back(); await enter('timer');
  await toolField('timer-minutes').fill('125');
  await toolField('timer-seconds').fill('0');
  await toolAction('timer-apply').click();
  await back(); await enter('groups');
  await page.evaluate(() => {
    window.__toolkitOriginalFullscreen = Element.prototype.requestFullscreen;
    window.__toolkitFullscreenRejected = 0;
    Element.prototype.requestFullscreen = function() {
      window.__toolkitFullscreenRejected += 1;
      return Promise.reject(new DOMException('Fullscreen rejected by the fixture browser', 'NotAllowedError'));
    };
  });
  try {
    await page.setViewportSize({ width: 1366, height: 1024 });
    await toolAction('classroom').click();
    await page.waitForFunction(() => window.__toolkitFullscreenRejected === 1);
    assert.equal(await page.evaluate(() => document.fullscreenElement), null, 'Exercise the presentation fallback, not native fullscreen');
    assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-tool'), 'groups');
    assert.equal(await page.locator('.ctk-classroom [data-classroom-primary] .ctk-name-chip').count(), 2, 'The real portal projects its actual class groups');
    const contentSelectors = {
      timer: '[data-timer-value]', groups: '.ctk-group-card', picker: '[data-picker-name]',
      agenda: '.ctk-agenda-display-step', tasks: '.ctk-task-heading', mode: '.ctk-workmode-stage',
      draw: 'canvas', score: '[data-score]'
    };
    for (const [width, height] of [[1366, 1024], [1024, 1366], [320, 844]]) {
      await page.setViewportSize({ width, height });
      for (const tool of ['groups', 'picker', 'agenda', 'tasks', 'score', 'mode', 'timer', 'draw']) {
        await page.locator('.ctk-classroom [data-action="classroom-exit"]').click();
        await back();
        await enter(tool);
        await toolAction('classroom').click();
        assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-tool'), tool);
        assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-mode'), 'focus');
        assert.equal(await page.locator('.ctk-classroom-tools, .ctk-classroom-side, [data-action="classroom-tool"]').count(), 0,
          'Focus Mode shows the selected tool without the old navigation or sidebar');
        const primary = page.locator('.ctk-classroom [data-classroom-primary]');
        assert.ok(await primary.locator(contentSelectors[tool]).count() > 0, 'Fallback primary display contains ' + tool);
        if (tool === 'tasks') {
          assert.equal(await primary.locator('.ctk-task-heading').textContent(), longTitle);
          await primary.locator('.ctk-task-item').last().scrollIntoViewIfNeeded();
        }
        const geometry = await page.evaluate(() => {
          const overlay = document.querySelector('.ctk-classroom');
          const primary = overlay.querySelector('[data-classroom-primary]');
          const grid = overlay.querySelector('.ctk-classroom-grid');
          const exit = overlay.querySelector('[data-action="classroom-exit"]');
          const rect = node => {
            const box = node.getBoundingClientRect();
            return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
          };
          return { viewport: { width: innerWidth, height: innerHeight }, overlay: rect(overlay), grid: rect(grid), primary: rect(primary), exit: rect(exit),
            overlayScroll: overlay.scrollWidth, overlayClient: overlay.clientWidth,
            primaryScroll: primary.scrollWidth, primaryClient: primary.clientWidth };
        });
        const label = width + 'x' + height + ' fallback ' + tool + ': ' + JSON.stringify(geometry);
        assert.ok(Math.abs(geometry.overlay.left) <= 1 && Math.abs(geometry.overlay.top) <= 1 &&
          Math.abs(geometry.overlay.right - width) <= 1 && Math.abs(geometry.overlay.bottom - height) <= 1, 'Fallback fills the portal viewport ' + label);
        assert.ok(Math.abs(geometry.grid.left - geometry.primary.left) <= 1 && Math.abs(geometry.grid.right - geometry.primary.right) <= 1,
          'The selected tool fills the classroom width ' + label);
        assert.ok(geometry.overlayScroll <= geometry.overlayClient + 1 && geometry.primaryScroll <= geometry.primaryClient + 1,
          'Projected content does not overflow horizontally ' + label);
        assert.ok(geometry.exit.left >= 0 && geometry.exit.right <= width + 1 && geometry.exit.top >= 0 && geometry.exit.bottom <= height + 1,
          'Exit remains reachable while long content is scrolled ' + label);
        if (tool === 'timer') {
          const digits = primary.locator('[data-timer-value]');
          assert.equal((await digits.textContent()).trim(), '02:05:00');
          assert.equal(await digits.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'Long timer fits in fallback view');
        }
        if (process.env.TOOLKIT_SCREENSHOT_DIR &&
          ((width === 1366 && tool === 'groups') || (width === 1024 && tool === 'draw') || (width === 320 && tool === 'tasks'))) {
          await page.screenshot({ path: path.join(process.env.TOOLKIT_SCREENSHOT_DIR, 'classroom-fallback-' + width + '-' + tool + '.png') });
        }
      }
    }
    assert.equal(await page.evaluate(() => window.__toolkitFullscreenRejected), 25,
      'Each explicit presentation entry attempts fullscreen exactly once');
    await page.locator('.ctk-classroom [data-action="classroom-exit"]').click();
    assert.equal(await page.locator('#classroomToolkit').getAttribute('data-tool'), 'draw', 'Exiting fallback restores the selected tool editor');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'classroom', 'Fallback restores launcher focus');
    await back();
  } finally {
    await page.evaluate(() => {
      if (window.__toolkitOriginalFullscreen) Element.prototype.requestFullscreen = window.__toolkitOriginalFullscreen;
      else delete Element.prototype.requestFullscreen;
      delete window.__toolkitOriginalFullscreen;
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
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

    // Direct screen guide is discoverable without an AI query on the real portal.
    await page.locator('#attendigoHelpLauncher').click();
    assert.equal(await page.locator('#attendigoHelpTourEntry').isVisible(),true);
    await page.locator('#attendigoHelpTourEntry').click();
    await page.locator('[data-tour-topic="classroom-timer"]').waitFor({state:'visible'});
    assert.equal(await page.locator('[data-tour-topic="form48-admin"]').count(),0,'Teacher must not see admin-only tours');
    await page.locator('#attendigoHelpTourSearch').fill('timer');
    await page.locator('[data-tour-topic="classroom-timer"]').click();
    await page.locator('.ah-tour-coach').waitFor({state:'visible'});
    await page.locator('.ah-tour-ring').waitFor({state:'visible'});
    assert.match(await page.locator('.ah-tour-title').textContent(),/Timer/);
    assert.equal(await page.locator('#attendigoHelpPanel').isHidden(),true);
    await page.locator('.ah-tour-coach .ah-tour-close').click();
    await page.locator('#attendigoHelpClose').click();
    assert.equal(await page.locator('#attendigoHelpScreenLauncher').isVisible(),true);
    assert.ok(state.requests.some(r=>r.path==='/api/help/config'));
    assert.ok(!state.requests.some(r=>r.path==='/api/help/ask'),'Screen walkthrough requires no AI call');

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
    await checkPresentationFallback(page);
    assert.deepEqual(errors, [], 'Portal integration and fullscreen fallback have no uncaught script errors');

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
