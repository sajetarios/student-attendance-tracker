'use strict';

// Real browser checks of the production Classroom Toolkit, using synthetic,
// deliberately adversarial learner records. No application server, credentials,
// database, or production student data are required.
// Run: CHROMIUM_PATH=/tmp/chromium node scripts/check-classroom-toolkit.cjs
// Or: PLAYWRIGHT_BROWSER=webkit node scripts/check-classroom-toolkit.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const publicDir = path.join(__dirname, '..', 'public');
const read = name => fs.readFileSync(path.join(publicDir, name), 'utf8');
const teacher = Object.freeze({
  role: 'TEACHER', userId: 'toolkit-teacher-a', schoolId: 'toolkit-school-a',
  displayName: 'Fixture Teacher', teacherDesignations: ['SUBJECT_TEACHER']
});
const maliciousName = 'Learner <img src=x onerror="window.__toolkitXss=1">';
const students = Object.freeze([
  { studentId: 'TK_A1', fullName: 'Ada Example', gradeLevel: 'Grade 7', section: 'A' },
  { studentId: 'TK_A2', fullName: 'Same Learner Name', gradeLevel: '7', section: 'a' },
  { studentId: 'TK_A3', fullName: 'Same Learner Name', gradeLevel: ' grade 7 ', section: ' A ' },
  { studentId: 'TK_A4', fullName: maliciousName, gradeLevel: '7', section: 'A' },
  { studentId: 'TK_A5', fullName: 'Zia Example', gradeLevel: 'Grade 7', section: 'A' },
  { studentId: 'TK_B1', fullName: 'Bea Example', gradeLevel: '7', section: 'B' },
  { studentId: 'TK_B2', fullName: 'Ben Example', gradeLevel: 'Grade 7', section: 'B' },
  { studentId: 'TK_B3', fullName: 'Bao Example', gradeLevel: '7', section: 'b' },
  { studentId: 'TK_C1', fullName: 'Older Learner Example', gradeLevel: '8', section: 'A' }
]);
const prefKey = user => 'attendigo.classroom-toolkit.v1:' +
  encodeURIComponent(user.schoolId) + ':' + encodeURIComponent(user.userId);

function fixtureDocument() {
  // Include the same CSS order as the actual portal, including its inline
  // responsive rules, while leaving portal authentication to integration tests.
  const head = read('portal.html').split('</head>')[0];
  const styles = [...head.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>|<style\b[^>]*>[\s\S]*?<\/style>/gi)]
    .map(match => match[0]).join('\n');
  const toolkitStyle = /href=["']\/classroom-toolkit\.css/.test(styles)
    ? '' : '<link rel="stylesheet" href="/classroom-toolkit.css">';
  return '<!doctype html><html lang="en" data-theme="light" data-ui-theme="light">' +
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    styles + toolkitStyle +
    '<style>body{margin:0}#fixtureMain{box-sizing:border-box;width:100%;max-width:1440px;margin:0 auto;padding:16px;min-width:0}#classroomToolkitView{min-width:0}</style>' +
    '</head><body class="portal-page"><main id="fixtureMain"><section id="classroomToolkitView">' +
    '<div id="classroomToolkit"></div></section></main>' +
    '<script src="/classroom-toolkit.js"></script></body></html>';
}

async function startFixture() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/api/')) {
      requests.push({ method: req.method, path: pathname });
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'The toolkit fixture has no attendance or roster mutation API.' }));
      return;
    }
    if (pathname === '/fixture.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fixtureDocument());
      return;
    }
    const filename = path.resolve(publicDir, '.' + pathname);
    if (!filename.startsWith(publicDir + path.sep)) {
      res.writeHead(403); res.end(); return;
    }
    fs.readFile(filename, (error, data) => {
      if (error) { res.writeHead(404); res.end('Not found'); return; }
      const type = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2', '.png': 'image/png' }[path.extname(filename)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + server.address().port, requests,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

const action = (page, name, suffix = '') => page.locator('#classroomToolkit [data-action="' + name + '"]' + suffix).first();
const field = (page, name) => page.locator('#classroomToolkit [data-field="' + name + '"]').first();
const classroomAction = (page, name, suffix = '') => page.locator('.ctk-classroom [data-action="' + name + '"]' + suffix).first();
const classroomPrimary = page => page.locator('.ctk-classroom [data-classroom-primary]');
async function switchClassroomTool(page, tool) {
  await classroomAction(page, 'classroom-tool', '[data-tool="' + tool + '"]').click();
  assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-tool'), tool);
  assert.equal(await classroomAction(page, 'classroom-tool', '[data-tool="' + tool + '"]').getAttribute('aria-pressed'), 'true');
}
async function canvasHasInk(canvas) {
  return canvas.evaluate(node => {
    const pixels = node.getContext('2d').getImageData(0, 0, node.width, node.height).data;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] > 0 && Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) < 220) return true;
    }
    return false;
  });
}
async function drawStroke(page, canvas, offset = 0) {
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, 'The active scratchpad has a usable drawing area');
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * (.2 + offset * .15));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .6, box.y + box.height * (.4 + offset * .15), { steps: 6 });
  await page.mouse.up();
}
async function open(page, tool) {
  await action(page, 'open', '[data-tool="' + tool + '"]').click();
}
async function back(page) { await action(page, 'back').click(); }
async function settle(page) { await page.clock.runFor(1600); }

async function newFixturePage(browser, fixture, options = {}) {
  const context = options.context || await browser.newContext({
    viewport: { width: options.width || 1280, height: 900 },
    reducedMotion: options.reducedMotion || 'reduce',
    hasTouch: Boolean(options.width && options.width <= 768)
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = route.request().url();
    return url.startsWith(fixture.origin) || url.startsWith('data:')
      ? route.continue() : route.abort();
  });
  await page.goto(fixture.origin + '/fixture.html', { waitUntil: 'load' });
  await page.clock.install({ time: new Date('2026-11-30T01:00:00.000Z') });
  await page.evaluate(({ user, records, theme, loading, error }) => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.uiTheme = theme;
    window.AttendigoClassroomToolkit.mount({
      element: document.getElementById('classroomToolkit'), user,
      students: records, loading, error, offline: false
    });
    window.AttendigoClassroomToolkit.setVisible(true);
  }, { user: options.user || teacher, records: options.students || students,
    theme: options.theme || 'light', loading: Boolean(options.loading), error: options.error || '' });
  await page.evaluate(() => document.fonts.ready);
  return {
    page, context, errors,
    async close() {
      await page.close();
      if (!options.context) await context.close();
      assert.deepEqual(errors, [], 'Toolkit raised an uncaught browser error');
    }
  };
}

async function chooseClass(page, grade, section) {
  const options = await field(page, 'class').locator('option').evaluateAll(nodes =>
    nodes.map(option => ({ value: option.value, label: option.textContent })));
  const gradePattern = new RegExp('\\b' + grade + '\\b');
  const sectionPattern = new RegExp('(?:^|[^a-z])' + section + '(?:$|[^a-z])', 'i');
  const matches = options.filter(option => option.value && gradePattern.test(option.label) && sectionPattern.test(option.label));
  assert.equal(matches.length, 1, 'Normalized class must have one option: ' + JSON.stringify(options));
  await field(page, 'class').selectOption(matches[0].value);
}

async function timerSeconds(page) {
  const value = (await page.locator('#classroomToolkit [data-timer-value]').first().textContent()).trim();
  assert.match(value, /^\d+(?::\d{2}){1,2}(?:\.\d+)?$/, 'Readable timer value: ' + value);
  return value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

async function groupIds(page) {
  return page.locator('#classroomToolkit .ctk-name-chip[data-student]').evaluateAll(nodes =>
    nodes.map(node => node.dataset.student));
}

async function checkTimer(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await open(page, 'timer');
    await field(page, 'timer-minutes').fill('0');
    await field(page, 'timer-seconds').fill('12');
    await action(page, 'timer-apply').click();
    assert.equal(await timerSeconds(page), 12);
    await action(page, 'timer-start').click();
    await page.clock.runFor(2400);
    const running = await timerSeconds(page);
    assert.ok(running >= 9 && running <= 10, 'Countdown follows elapsed time');
    await action(page, 'timer-start').click();
    const paused = await timerSeconds(page);
    await page.clock.runFor(5000);
    assert.equal(await timerSeconds(page), paused, 'Pause does not consume duration');
    await back(page); await open(page, 'mode');
    await page.clock.runFor(2000);
    await back(page); await open(page, 'timer');
    assert.equal(await timerSeconds(page), paused, 'Paused timer survives switching tools');
    await action(page, 'timer-start').click();
    await back(page); await open(page, 'agenda');
    await page.clock.runFor(2600);
    await back(page); await open(page, 'timer');
    assert.ok(await timerSeconds(page) < paused, 'Running timer continues while another tool is open');
    await action(page, 'timer-reset').click();
    assert.equal(await timerSeconds(page), 12, 'Reset restores the configured duration');
    await action(page, 'timer-start').click();
    await page.clock.runFor(13000);
    assert.equal(await timerSeconds(page), 0, 'Expired timer stops at zero');
  } finally { await test.close(); }
}

async function checkCatalogue(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  const cards = page.locator('#classroomToolkit .ctk-card');
  try {
    assert.equal(await cards.count(), 8, 'All eight launch tools are available');
    assert.equal(await page.locator('#classroomToolkit .ctk-planned-card').count(), 11, 'The remaining catalogue is clearly planned');
    assert.equal(await page.locator('#classroomToolkit .ctk-planned-card [data-action="open"]').count(), 0, 'Planned cards cannot imply a working tool');
    const plannedNames = await page.locator('#classroomToolkit .ctk-planned-card h4').allTextContents();
    assert.ok(plannedNames.every(name => !/qr/i.test(name)), 'QR generator is excluded from the requested catalogue');
    await action(page, 'filter', '[data-filter="group"]').click();
    assert.equal(await cards.count(), 2);
    await field(page, 'search').fill('Name');
    assert.equal(await cards.count(), 1);
    assert.match(await cards.textContent(), /Name Picker/);
    await field(page, 'search').fill('No matching tool');
    assert.equal(await cards.count(), 0);
    await action(page, 'show-all').click();
    assert.equal(await cards.count(), 8);
    await action(page, 'pin', '[data-tool="picker"]').click();
    await action(page, 'favorites').click();
    assert.equal(await cards.count(), 1);
    assert.match(await cards.textContent(), /Name Picker/);
  } finally { await test.close(); }
}

async function checkGroupsAndClassScope(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  const requestStart = fixture.requests.length;
  try {
    await open(page, 'groups');
    await chooseClass(page, '7', 'A');
    const checkbox = page.locator('#classroomToolkit [data-field="roster-include"][data-student="TK_A2"]');
    if (!await checkbox.isVisible()) {
      await page.locator('#classroomToolkit details:has([data-field="roster-include"]) > summary').first().click();
    }
    await checkbox.uncheck();
    await field(page, 'group-count').fill('3');
    await action(page, 'groups-make').click(); await settle(page);
    const actual = await groupIds(page);
    assert.deepEqual([...actual].sort(), ['TK_A1', 'TK_A3', 'TK_A4', 'TK_A5']);
    assert.equal(new Set(actual).size, actual.length, 'Grouping never duplicates a learner');
    assert.deepEqual(await page.locator('#classroomToolkit .ctk-group-card').evaluateAll(nodes =>
      nodes.map(node => node.querySelectorAll('.ctk-name-chip').length).sort()), [1, 1, 2], 'Team sizes remain balanced');
    await chooseClass(page, '7', 'B');
    await field(page, 'group-mode').selectOption('pairs');
    await action(page, 'groups-make').click(); await settle(page);
    assert.deepEqual((await groupIds(page)).sort(), ['TK_B1', 'TK_B2', 'TK_B3'], 'Class switch cannot retain another class in groups');
    assert.deepEqual(fixture.requests.slice(requestStart), [], 'Activity exclusions and groups never call attendance APIs');
  } finally { await test.close(); }
}

async function checkPicker(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await open(page, 'picker'); await chooseClass(page, '7', 'B');
    const names = [];
    for (let index = 0; index < 3; index++) {
      await action(page, 'picker-pick').click(); await settle(page);
      names.push((await page.locator('#classroomToolkit [data-picker-name]').textContent()).trim());
    }
    assert.deepEqual(names.slice().sort(), ['Bao Example', 'Bea Example', 'Ben Example']);
    assert.equal(await action(page, 'picker-pick').isDisabled(), true, 'Picker stops when everyone has had a turn');
    await action(page, 'picker-reset').click();
    assert.equal(await action(page, 'picker-pick').isDisabled(), false, 'Explicit reset starts a new round');
    await action(page, 'picker-pick').click(); await settle(page);
    assert.ok(names.includes((await page.locator('#classroomToolkit [data-picker-name]').textContent()).trim()));
    await chooseClass(page, '8', 'A');
    await action(page, 'picker-pick').click(); await settle(page);
    assert.equal((await page.locator('#classroomToolkit [data-picker-name]').textContent()).trim(), 'Older Learner Example');
  } finally { await test.close(); }
}

async function checkEmptyRosterAndEscaping(browser, fixture) {
  const empty = await newFixturePage(browser, fixture, { students: [] });
  try {
    await open(empty.page, 'groups');
    assert.equal(await action(empty.page, 'groups-make').isDisabled(), true, 'Empty roster cannot generate fabricated groups');
    assert.equal((await groupIds(empty.page)).length, 0);
    await back(empty.page); await open(empty.page, 'picker');
    assert.equal(await action(empty.page, 'picker-pick').isDisabled(), true, 'Empty roster cannot select fabricated learners');
    await back(empty.page); await open(empty.page, 'timer');
    assert.equal(await action(empty.page, 'timer-start').isEnabled(), true, 'Independent tools remain usable without a roster');
  } finally { await empty.close(); }
  const test = await newFixturePage(browser, fixture);
  try {
    await open(test.page, 'groups'); await chooseClass(test.page, '7', 'A');
    await action(test.page, 'groups-make').click(); await settle(test.page);
    assert.equal(await test.page.locator('#classroomToolkit .ctk-name-chip[data-student="TK_A4"]').textContent(), maliciousName);
    assert.equal(await test.page.locator('#classroomToolkit img[src="x"]').count(), 0, 'Learner text is not parsed as HTML');
    assert.equal(await test.page.evaluate(() => window.__toolkitXss), undefined);
  } finally { await test.close(); }
}

async function checkPreferencesAndLifecycle(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  const other = { ...teacher, userId: 'toolkit-teacher-b' };
  try {
    const defaultLayout = await field(page, 'layout').inputValue();
    await action(page, 'pin', '[data-tool="draw"]').click();
    await field(page, 'layout').selectOption('list');
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), prefKey(teacher));
    assert.ok(saved && typeof saved === 'object', 'Preferences use the verified account namespace');
    const serialized = JSON.stringify(saved);
    for (const student of students) {
      assert.ok(!serialized.includes(student.studentId) && !serialized.includes(student.fullName), 'Preferences must not store roster records');
    }
    await open(page, 'groups'); await chooseClass(page, '7', 'A');
    await action(page, 'groups-make').click(); await settle(page);
    assert.ok((await groupIds(page)).length > 0);
    await page.evaluate(() => window.AttendigoClassroomToolkit.destroy());
    assert.equal((await page.locator('#classroomToolkit').textContent()).trim(), '', 'Destroy wipes learner names and tool content');
    await page.evaluate(({ user }) => {
      window.AttendigoClassroomToolkit.mount({ element: document.getElementById('classroomToolkit'), user,
        students: [{ studentId: 'TK_OTHER', fullName: 'Second Teacher Learner', gradeLevel: '9', section: 'C' }], loading: false });
      window.AttendigoClassroomToolkit.setVisible(true);
    }, { user: other });
    assert.equal(await field(page, 'layout').inputValue(), defaultLayout, 'A second teacher does not inherit the first teacher’s layout');
    await open(page, 'groups');
    await action(page, 'groups-make').click(); await settle(page);
    assert.deepEqual(await groupIds(page), ['TK_OTHER'], 'Remount does not retain the previous account’s learners');
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), prefKey(teacher)), saved);
    await page.evaluate(() => window.AttendigoClassroomToolkit.destroy());
    await page.evaluate(({ user, records }) => window.AttendigoClassroomToolkit.updateContext({ user, students: records }), { user: teacher, records: students });
    assert.equal((await page.locator('#classroomToolkit').textContent()).trim(), '', 'Late context updates cannot revive a destroyed toolkit');
  } finally { await test.close(); }
  const denied = await newFixturePage(browser, fixture, { user: { ...teacher, role: 'SCHOOL_ADMIN' } });
  try {
    assert.equal(await denied.page.locator('#classroomToolkit [data-action="open"]').count(), 0, 'Nonteacher cannot mount teacher tools');
    assert.equal(await denied.page.locator('#classroomToolkit [data-field="class"]').count(), 0);
    assert.ok(!(await denied.page.locator('#classroomToolkit').textContent()).includes(students[0].fullName));
  } finally { await denied.close(); }
}

async function checkClassroomAndDrawing(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await open(page, 'timer');
    await action(page, 'classroom').click();
    const exit = page.locator('[data-action="classroom-exit"]').first();
    await exit.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await exit.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'classroom', 'Escape returns focus to the classroom launcher');
    await action(page, 'classroom').click();
    await page.locator('[data-action="classroom-exit"]').first().click();
    await back(page); await open(page, 'draw');
    const canvas = page.locator('#classroomToolkit canvas').first();
    const box = await canvas.boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100, 'Scratchpad has a usable drawing surface');
    const before = await canvas.evaluate(node => node.toDataURL());
    await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down();
    await page.mouse.move(box.x + 95, box.y + 90, { steps: 8 }); await page.mouse.up();
    const after = await canvas.evaluate(node => node.toDataURL());
    assert.notEqual(after, before, 'Pointer drawing changes actual canvas pixels');
    await action(page, 'draw-undo').click();
    assert.equal(await canvas.evaluate(node => node.toDataURL()), before, 'Undo removes the completed stroke');
  } finally { await test.close(); }
}

async function checkLessonTools(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await open(page, 'agenda');
    await action(page, 'agenda-add').click();
    await field(page, 'agenda-title').fill('Warm-up question');
    await field(page, 'agenda-minutes').fill('3');
    await action(page, 'agenda-add').click();
    const titles = page.locator('#classroomToolkit [data-field="agenda-title"]');
    await titles.nth(1).fill('Explore together');
    await page.locator('#classroomToolkit [data-action="agenda-current"]').nth(1).click();
    assert.equal(await page.locator('#classroomToolkit .ctk-agenda-step[data-current="true"] [data-field="agenda-title"]').inputValue(), 'Explore together');
    await back(page); await open(page, 'tasks');
    const title = 'Task <img src=x onerror="window.__toolkitXss=2">';
    const body = 'Read <svg onload="window.__toolkitXss=3">\nDiscuss one idea\nWrite your explanation';
    await field(page, 'task-title').fill(title);
    await field(page, 'task-body').fill(body);
    await field(page, 'task-early').fill('Sketch an alternative solution.');
    for (const template of ['checklist', 'exit', 'do-now', 'checklist']) {
      await action(page, 'task-template', '[data-template="' + template + '"]').click();
      assert.equal(await field(page, 'task-body').inputValue(), body, 'Changing template preserves teacher instructions');
      assert.equal(await page.locator('#classroomToolkit .ctk-task-preview .ctk-task-heading').textContent(), title);
    }
    await action(page, 'task-check', '[data-index="0"]').click();
    assert.equal(await page.locator('#classroomToolkit .ctk-task-item').first().getAttribute('data-complete'), 'true');
    assert.equal(await page.locator('#classroomToolkit img[src="x"], #classroomToolkit svg[onload]').count(), 0, 'Teacher-authored instructions remain text');
    assert.equal(await page.evaluate(() => window.__toolkitXss), undefined);
    await back(page); await open(page, 'mode');
    await action(page, 'mode-set', '[data-mode="group"]').click();
    assert.equal(await action(page, 'mode-set', '[data-mode="group"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#classroomToolkit .ctk-workmode-stage').textContent(), /Group talk/);
    await back(page); await open(page, 'score');
    const teamId = await action(page, 'score-add', '[data-delta="1"]').getAttribute('data-team');
    for (let count = 0; count < 3; count++) await action(page, 'score-add', '[data-team="' + teamId + '"][data-delta="1"]').click();
    const points = page.locator('#classroomToolkit [data-score="' + teamId + '"]');
    assert.equal(await points.textContent(), '3');
    await action(page, 'score-undo').click();
    assert.equal(await points.textContent(), '2', 'Undo reverses the last score change');
    await back(page); await open(page, 'tasks');
    assert.equal(await field(page, 'task-body').inputValue(), body, 'Lesson text stays available while other tools are used');
    await back(page); await open(page, 'agenda');
    assert.equal(await page.locator('#classroomToolkit [data-field="agenda-title"]').count(), 2);
  } finally { await test.close(); }
}

async function checkSelectedToolPresentation(browser, fixture) {
  // The original regression opened the same Do Now board from every tool.
  // Assert actual prepared state in the primary display, not only its label.
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await chooseClass(page, '7', 'A');
    for (const tool of ['timer', 'groups', 'picker', 'agenda', 'tasks', 'mode', 'draw', 'score']) {
      await open(page, tool);
      let expected;
      if (tool === 'timer') {
        await field(page, 'timer-minutes').fill('1');
        await field(page, 'timer-seconds').fill('30');
        await action(page, 'timer-apply').click();
      } else if (tool === 'groups') {
        await field(page, 'group-count').fill('2');
        await action(page, 'groups-make').click();
        expected = await page.locator('.ctk-content .ctk-group-card').evaluateAll(nodes =>
          nodes.map(node => [...node.querySelectorAll('[data-student]')].map(student => student.dataset.student).sort()));
      } else if (tool === 'picker') {
        await action(page, 'picker-pick').click();
        expected = await page.locator('.ctk-content [data-picker-name]').getAttribute('data-student');
      } else if (tool === 'agenda') {
        await action(page, 'agenda-add').click();
        await field(page, 'agenda-title').fill('Explain the warm-up');
        await action(page, 'agenda-add').click();
        await page.locator('.ctk-content [data-field="agenda-title"]').nth(1).fill('Investigate in pairs');
        await page.locator('.ctk-content [data-action="agenda-current"]').nth(1).click();
      } else if (tool === 'tasks') {
        await field(page, 'task-title').fill('A prepared classroom challenge');
        await field(page, 'task-body').fill('Compare two explanations\nChoose evidence\nShare your conclusion');
        await action(page, 'task-template', '[data-template="checklist"]').click();
        await action(page, 'task-check', '[data-index="0"]').click();
      } else if (tool === 'mode') {
        await action(page, 'mode-set', '[data-mode="whisper"]').click();
      } else if (tool === 'draw') {
        await drawStroke(page, page.locator('.ctk-content canvas'));
      } else if (tool === 'score') {
        await field(page, 'score-name').fill('Prepared Team');
        await action(page, 'score-add', '[data-delta="1"]').click();
        await action(page, 'score-add', '[data-delta="1"]').click();
        expected = await action(page, 'score-add', '[data-delta="1"]').getAttribute('data-team');
      }
      await action(page, 'classroom').click();
      const primary = classroomPrimary(page);
      assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-tool'), tool, 'Opening presentation selects ' + tool);
      assert.equal(await primary.count(), 1, 'There is one primary classroom display');
      if (tool === 'timer') {
        assert.equal((await primary.locator('[data-timer-value]').textContent()).trim(), '01:30');
        assert.equal(await page.locator('.ctk-classroom [data-timer-value]').count(), 1, 'Primary timer is not duplicated in the sidebar');
      } else if (tool === 'groups') {
        assert.deepEqual(await primary.locator('.ctk-group-card').evaluateAll(nodes =>
          nodes.map(node => [...node.querySelectorAll('[data-student]')].map(student => student.dataset.student).sort())), expected);
      } else if (tool === 'picker') {
        assert.equal(await primary.locator('[data-picker-name]').getAttribute('data-student'), expected);
        assert.match(await primary.locator('[data-picker-count]').textContent(), /4 of 5/);
      } else if (tool === 'agenda') {
        assert.match(await primary.textContent(), /Explain the warm-up/);
        assert.match(await primary.locator('.ctk-agenda-display-step[data-current="true"]').textContent(), /Investigate in pairs/);
      } else if (tool === 'tasks') {
        assert.equal(await primary.locator('.ctk-task-heading').textContent(), 'A prepared classroom challenge');
        assert.equal(await primary.locator('.ctk-task-item[data-complete="true"]').count(), 1);
      } else if (tool === 'mode') {
        assert.equal(await primary.locator('.ctk-workmode-stage').getAttribute('data-mode'), 'whisper');
        assert.match(await primary.textContent(), /Whisper voices/);
      } else if (tool === 'draw') {
        assert.equal(await primary.locator('canvas').count(), 1);
        assert.equal(await canvasHasInk(primary.locator('canvas')), true, 'Existing sketch appears in the classroom scratchpad');
      } else if (tool === 'score') {
        assert.equal(await primary.locator('[data-score="' + expected + '"]').textContent(), '2');
        assert.match(await primary.textContent(), /Prepared Team/);
      }
      assert.equal(await primary.locator('img[src="x"], svg[onload]').count(), 0, 'Projection renders classroom text safely');
      if (tool === 'groups') await primary.locator('[data-field="group-count"]').fill('3');
      await classroomAction(page, 'classroom-exit').click();
      assert.equal(await page.locator('#classroomToolkit').getAttribute('data-tool'), tool, 'Exit returns to the original tool editor');
      if (tool === 'groups') assert.equal(await field(page, 'group-count').inputValue(), '3', 'Changing team count in presentation updates its editor without requiring a shuffle');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'classroom');
      await back(page);
    }
  } finally { await test.close(); }
}

async function checkInteractivePresentation(browser, fixture) {
  const test = await newFixturePage(browser, fixture);
  const { page } = test;
  try {
    await chooseClass(page, '7', 'B');
    await open(page, 'tasks');
    await field(page, 'task-body').fill('Observe carefully\nDiscuss one explanation');
    await action(page, 'task-template', '[data-template="checklist"]').click();
    await back(page); await open(page, 'agenda');
    for (const title of ['Observe', 'Discuss']) {
      await action(page, 'agenda-add').click();
      await page.locator('.ctk-content [data-field="agenda-title"]').last().fill(title);
    }
    await back(page); await open(page, 'timer');
    await action(page, 'timer-preset', '[data-seconds="300"]').click();
    await back(page); await open(page, 'picker');
    await action(page, 'picker-pick').click();
    const picked = [await page.locator('.ctk-content [data-picker-name]').getAttribute('data-student')];
    await action(page, 'classroom').click();
    await page.locator('.ctk-classroom').evaluate(node => { window.__classroomOverlayForTest = node; });
    await classroomAction(page, 'picker-pick').click();
    picked.push(await classroomPrimary(page).locator('[data-picker-name]').getAttribute('data-student'));
    await switchClassroomTool(page, 'groups');
    await classroomPrimary(page).locator('[data-field="group-count"]').fill('2');
    await classroomAction(page, 'groups-make').click();
    assert.deepEqual(await classroomPrimary(page).locator('.ctk-name-chip').evaluateAll(nodes => nodes.map(node => node.dataset.student).sort()), ['TK_B1', 'TK_B2', 'TK_B3']);
    assert.equal(await classroomPrimary(page).locator('.ctk-group-card').count(), 2, 'Group count and Make groups work inside presentation');
    await switchClassroomTool(page, 'picker');
    assert.equal(await classroomPrimary(page).locator('[data-picker-name]').getAttribute('data-student'), picked[1]);
    await classroomAction(page, 'picker-pick').click();
    picked.push(await classroomPrimary(page).locator('[data-picker-name]').getAttribute('data-student'));
    assert.equal(new Set(picked).size, 3, 'Switching classroom tools preserves the no-repeat round');
    assert.equal(await classroomAction(page, 'picker-pick').isDisabled(), true);
    await switchClassroomTool(page, 'timer');
    await classroomAction(page, 'timer-start').click();
    await switchClassroomTool(page, 'agenda');
    await classroomAction(page, 'agenda-next').click();
    assert.match(await classroomPrimary(page).locator('.ctk-agenda-display-step[data-current="true"]').textContent(), /Discuss/);
    await switchClassroomTool(page, 'tasks');
    await classroomAction(page, 'task-check', '[data-index="0"]').click();
    assert.equal(await classroomPrimary(page).locator('.ctk-task-item[data-complete="true"]').count(), 1);
    const readProjectedSeconds = async () => (await page.locator('.ctk-classroom [data-timer-value]').first().textContent())
      .trim().split(':').reduce((total, part) => total * 60 + Number(part), 0);
    const beforeAdvance = await readProjectedSeconds();
    assert.ok(beforeAdvance > 0 && beforeAdvance <= 300, 'Switching retains the running five-minute countdown');
    await page.clock.runFor(2200);
    const afterAdvance = await readProjectedSeconds();
    assert.ok(afterAdvance <= beforeAdvance - 2 && afterAdvance >= beforeAdvance - 3,
      'The same timer follows elapsed time while another tool is projected');
    await switchClassroomTool(page, 'score');
    const team = await classroomAction(page, 'score-add', '[data-delta="1"]').getAttribute('data-team');
    await classroomAction(page, 'score-add', '[data-delta="1"]').click();
    await classroomAction(page, 'score-add', '[data-delta="1"]').click();
    await classroomAction(page, 'score-undo').click();
    assert.equal(await classroomPrimary(page).locator('[data-score="' + team + '"]').textContent(), '1');
    await classroomAction(page, 'score-celebrate').click();
    assert.equal(await classroomPrimary(page).locator('[data-celebration]').isVisible(), true);
    await page.clock.runFor(3000);
    assert.equal(await classroomPrimary(page).locator('[data-celebration]').isHidden(), true, 'Presentation celebration clears after its animation');
    await switchClassroomTool(page, 'draw');
    let canvas = classroomPrimary(page).locator('canvas');
    assert.equal(await canvasHasInk(canvas), false);
    await drawStroke(page, canvas);
    await switchClassroomTool(page, 'score');
    assert.equal(await classroomPrimary(page).locator('[data-score="' + team + '"]').textContent(), '1', 'Scores survive presentation switches');
    await switchClassroomTool(page, 'draw');
    canvas = classroomPrimary(page).locator('canvas');
    assert.equal(await canvasHasInk(canvas), true, 'Sketch survives switching away and back');
    await drawStroke(page, canvas, 1);
    await classroomAction(page, 'draw-undo').click();
    assert.equal(await canvasHasInk(canvas), true, 'One undo removes only the second stroke');
    await classroomAction(page, 'draw-undo').click();
    assert.equal(await canvasHasInk(canvas), false, 'Two undos remove exactly two strokes');
    assert.equal(await classroomAction(page, 'draw-undo').isDisabled(), true, 'Switching did not duplicate canvas listeners');
    await drawStroke(page, canvas);
    assert.equal(await page.evaluate(() => document.querySelector('.ctk-classroom') === window.__classroomOverlayForTest), true, 'Tool switches retain the same fullscreen root');
    assert.equal(await page.locator('#classroomToolkit canvas').evaluateAll(nodes => nodes.filter(node => !node.closest('[inert]')).length), 1, 'Only the presentation canvas is active');

    // Keyboard activation and both ends of the modal focus loop stay usable.
    await classroomAction(page, 'classroom-tool', '[data-tool="score"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.ctk-classroom').getAttribute('data-presentation-tool'), 'score');
    for (const direction of ['last', 'first']) {
      await page.locator('.ctk-classroom').evaluate((root, end) => {
        const nodes = [...root.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')]
          .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
        (end === 'last' ? nodes[nodes.length - 1] : nodes[0]).focus();
      }, direction);
      await page.keyboard.press(direction === 'last' ? 'Tab' : 'Shift+Tab');
      assert.equal(await page.evaluate(() => document.querySelector('.ctk-classroom').contains(document.activeElement)), true, 'Keyboard focus stays inside Classroom View');
    }
    await classroomAction(page, 'classroom-exit').click();
    assert.equal(await page.locator('#classroomToolkit').getAttribute('data-tool'), 'picker', 'Presentation switching does not replace the original workspace');
    assert.equal(await page.locator('.ctk-content [data-picker-name]').getAttribute('data-student'), picked[2]);
    await action(page, 'classroom').click();
    await switchClassroomTool(page, 'draw');
    canvas = classroomPrimary(page).locator('canvas');
    assert.equal(await canvasHasInk(canvas), true, 'Sketch persists through exit and reopening');
    await classroomAction(page, 'draw-undo').click();
    assert.equal(await canvasHasInk(canvas), false);
    assert.equal(await classroomAction(page, 'draw-undo').isDisabled(), true);
    await switchClassroomTool(page, 'agenda');
    assert.match(await classroomPrimary(page).locator('.ctk-agenda-display-step[data-current="true"]').textContent(), /Discuss/);
    await switchClassroomTool(page, 'tasks');
    assert.equal(await classroomPrimary(page).locator('.ctk-task-item[data-complete="true"]').count(), 1);
    await classroomAction(page, 'classroom-exit').click();
  } finally { await test.close(); }
}

async function checkTransitionCancellation(browser, fixture) {
  // Exercise cancellation while animation is active. The regular functional
  // checks use reduced motion so their results do not depend on timing effects.
  const test = await newFixturePage(browser, fixture, { reducedMotion: 'no-preference' });
  const { page } = test;
  try {
    await open(page, 'timer');
    await field(page, 'timer-minutes').fill('12');
    await field(page, 'timer-seconds').fill('34');
    await action(page, 'classroom').click();
    await classroomAction(page, 'mode-set', '[data-mode="whisper"]').click();
    await classroomAction(page, 'classroom-exit').click();
    assert.equal(await field(page, 'timer-minutes').inputValue(), '12', 'Presentation work-mode changes retain an unapplied timer draft');
    assert.equal(await field(page, 'timer-seconds').inputValue(), '34');
    assert.equal(await timerSeconds(page), 300, 'An unsubmitted draft does not change the running timer configuration');
    await action(page, 'classroom').click();
    await switchClassroomTool(page, 'score');
    await classroomAction(page, 'score-add', '[data-delta="1"]').click();
    await classroomAction(page, 'classroom-edit').click();
    assert.equal(await page.locator('#classroomToolkit').getAttribute('data-tool'), 'score', 'Edit tool opens the selected presentation editor');
    await back(page); await open(page, 'timer');
    assert.equal(await field(page, 'timer-minutes').inputValue(), '12', 'Editing another presented tool preserves the unapplied timer draft');
    assert.equal(await field(page, 'timer-seconds').inputValue(), '34');
    assert.equal(await timerSeconds(page), 300);
    await back(page);
    await open(page, 'picker'); await chooseClass(page, '7', 'B');
    await action(page, 'picker-pick').click();
    assert.equal(await action(page, 'picker-pick').isDisabled(), true, 'Shuffle is in progress before changing views');
    await action(page, 'classroom').click();
    await page.locator('.ctk-classroom [data-action="classroom-exit"]').click();
    assert.equal(await action(page, 'picker-pick').isEnabled(), true, 'Closing Classroom View does not leave a cancelled picker disabled');
    await settle(page);
    assert.equal(await page.locator('#classroomToolkit [data-picker-name]').getAttribute('data-student'), '', 'A cancelled shuffle cannot publish a late selection');
    await action(page, 'picker-pick').click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelector('#classroomToolkit').dataset.motion === 'off' &&
      !document.querySelector('#classroomToolkit [data-action="picker-pick"]').disabled);
    await settle(page);
    assert.equal(await page.locator('#classroomToolkit [data-picker-name]').getAttribute('data-student'), '', 'Changing motion preference cancels the pending shuffle safely');
    await action(page, 'picker-pick').click();
    const priorPick = await page.locator('#classroomToolkit [data-picker-name]').getAttribute('data-student');
    assert.ok(priorPick, 'Picker remains usable after the motion change');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => document.querySelector('#classroomToolkit').dataset.motion === 'on');
    await action(page, 'classroom').click();
    // Hold JavaScript time so a slower CI browser still switches before the
    // 560ms shuffle completion, then explicitly advance past that callback.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    await classroomAction(page, 'picker-pick').click();
    assert.equal(await classroomAction(page, 'picker-pick').isDisabled(), true, 'Presentation shuffle is active before switching');
    await switchClassroomTool(page, 'score');
    await classroomAction(page, 'classroom-exit').click();
    assert.equal(await action(page, 'picker-pick').isEnabled(), true, 'Exiting after an in-view cancellation restores usable picker buttons');
    await settle(page);
    assert.equal(await page.locator('.ctk-content [data-picker-name]').getAttribute('data-student'), priorPick, 'Cancelled presentation shuffle cannot replace the earlier selection');
    assert.match(await page.locator('.ctk-content [data-picker-count]').textContent(), /2 of 3/);
    await page.clock.resume();
    await action(page, 'picker-pick').click(); await settle(page);
    assert.notEqual(await page.locator('.ctk-content [data-picker-name]').getAttribute('data-student'), priorPick, 'The no-repeat round remains intact after cancellation');
    await back(page); await open(page, 'draw');
    await action(page, 'classroom').click();
    await page.locator('.ctk-classroom [data-action="mode-set"][data-mode="group"]').click();
    await page.locator('.ctk-classroom [data-action="classroom-exit"]').click();
    const canvas = page.locator('#classroomToolkit canvas').first();
    const box = await canvas.boundingBox();
    const before = await canvas.evaluate(node => node.toDataURL());
    await page.mouse.move(box.x + 35, box.y + 35); await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 95, { steps: 8 }); await page.mouse.up();
    assert.notEqual(await canvas.evaluate(node => node.toDataURL()), before);
    await action(page, 'draw-undo').click();
    assert.equal(await canvas.evaluate(node => node.toDataURL()), before, 'One undo removes one stroke after a presentation mode change');
    assert.equal(await action(page, 'draw-undo').isDisabled(), true, 'Canvas listeners did not record the same stroke twice');
  } finally { await test.close(); }
}

async function assertNoOverflow(page, label) {
  const geometry = await page.evaluate(() => {
    const root = document.getElementById('classroomToolkit');
    return { viewport: innerWidth, document: document.documentElement.scrollWidth,
      rootClient: root.clientWidth, rootScroll: root.scrollWidth };
  });
  assert.ok(geometry.document <= geometry.viewport + 1 && geometry.rootScroll <= geometry.rootClient + 1,
    label + ': horizontal overflow ' + JSON.stringify(geometry));
}

async function assertTimerDigitsFit(page, selector, label) {
  const digits = page.locator(selector).first();
  assert.equal((await digits.textContent()).trim(), '02:05:00', label + ': long duration is readable');
  const geometry = await digits.evaluate(node => {
    const ring = node.closest('[data-timer-ring]').getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    return { ringLeft: ring.left, ringRight: ring.right, ringWidth: ring.width,
      textLeft: text.left, textRight: text.right, textWidth: text.width,
      client: node.clientWidth, scroll: node.scrollWidth };
  });
  assert.ok(geometry.textLeft >= geometry.ringLeft - 1 && geometry.textRight <= geometry.ringRight + 1 &&
    geometry.scroll <= geometry.client + 1, label + ': digits overflow the timer ring ' + JSON.stringify(geometry));
}

async function checkResponsiveAndMotion(browser, fixture) {
  for (const [width, theme] of [[320, 'light'], [320, 'dark'], [390, 'light'], [768, 'dark'], [1440, 'light']]) {
    const test = await newFixturePage(browser, fixture, { width, theme, reducedMotion: 'reduce' });
    try {
      await assertNoOverflow(test.page, 'Catalogue ' + width + 'px ' + theme);
      const columns = await test.page.locator('#classroomToolkit .ctk-card').evaluateAll(nodes =>
        [...new Set(nodes.map(node => Math.round(node.getBoundingClientRect().left)))]);
      if (width <= 390) assert.equal(columns.length, 1, 'Phones default to a single-column tool list');
      if (width === 1440) assert.ok(columns.length > 1, 'Desktop defaults to a tool grid');
      for (const tool of ['timer', 'groups', 'picker', 'agenda', 'tasks', 'mode', 'draw', 'score']) {
        await open(test.page, tool);
        await assertNoOverflow(test.page, tool + ' ' + width + 'px ' + theme);
        if (tool === 'timer' && width === 320) {
          await field(test.page, 'timer-minutes').fill('125');
          await field(test.page, 'timer-seconds').fill('0');
          await action(test.page, 'timer-apply').click();
          await assertTimerDigitsFit(test.page, '#classroomToolkit .ctk-content [data-timer-value]', '320px ' + theme + ' timer');
          await action(test.page, 'classroom').click();
          await assertTimerDigitsFit(test.page, '.ctk-classroom [data-timer-value]', '320px ' + theme + ' Classroom View');
          await test.page.locator('.ctk-classroom [data-action="classroom-exit"]').click();
          await action(test.page, 'timer-preset', '[data-seconds="300"]').click();
          assert.equal(await timerSeconds(test.page), 300, 'Restore a five-minute timer for subsequent tools');
        }
        await back(test.page);
      }
      const animations = await test.page.locator('#classroomToolkit').evaluate(root =>
        [...root.querySelectorAll('*')].filter(node => {
          const style = getComputedStyle(node);
          return style.animationName !== 'none' && style.animationDuration.split(',').some(time => parseFloat(time) > 0.05);
        }).map(node => node.className));
      assert.deepEqual(animations, [], 'Reduced motion suppresses decorative animation');
    } finally { await test.close(); }
  }
}

async function main() {
  for (const filename of ['classroom-toolkit.js', 'classroom-toolkit.css']) {
    assert.ok(fs.existsSync(path.join(publicDir, filename)), 'Missing production asset: ' + filename);
  }
  const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
  assert.ok(['chromium', 'webkit'].includes(engineName), 'PLAYWRIGHT_BROWSER must be chromium or webkit');
  const executablePath = engineName === 'chromium'
    ? process.env.CHROMIUM_PATH || (fs.existsSync('/tmp/chromium') ? '/tmp/chromium' : undefined)
    : undefined;
  const engine = engineName === 'webkit' ? webkit : chromium;
  const fixture = await startFixture();
  let browser;
  try {
    browser = await engine.launch({ headless: true, executablePath,
      ...(engineName === 'chromium' ? { args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const checks = [
      ['catalogue, filtering and favorites', checkCatalogue],
      ['timer state and elapsed time', checkTimer],
      ['normalized class scope, grouping and exclusions', checkGroupsAndClassScope],
      ['no-repeat picker and explicit reset', checkPicker],
      ['empty roster and safe learner rendering', checkEmptyRosterAndEscaping],
      ['account preferences, teardown and role gating', checkPreferencesAndLifecycle],
      ['classroom mode, keyboard exit and drawing', checkClassroomAndDrawing],
      ['agenda, task templates, work mode and scoring', checkLessonTools],
      ['selected tool and prepared state in Classroom View', checkSelectedToolPresentation],
      ['interactive classroom switching, shared state and focus', checkInteractivePresentation],
      ['animation cancellation and canvas listener lifecycle', checkTransitionCancellation],
      ['desktop/mobile layout, dark mode and reduced motion', checkResponsiveAndMotion]
    ];
    const pattern = process.env.TOOLKIT_CHECK_PATTERN && new RegExp(process.env.TOOLKIT_CHECK_PATTERN, 'i');
    const selectedChecks = pattern ? checks.filter(([label]) => pattern.test(label)) : checks;
    assert.ok(selectedChecks.length, 'TOOLKIT_CHECK_PATTERN must select at least one check');
    const failures = [];
    for (const [label, check] of selectedChecks) {
      try {
        await check(browser, fixture);
        console.log('PASS Classroom Toolkit (' + engineName + '): ' + label);
      } catch (error) {
        console.error('FAIL Classroom Toolkit (' + engineName + '): ' + label);
        console.error(error);
        failures.push(label);
      }
    }
    assert.deepEqual(fixture.requests, [], 'Toolkit operations never mutated attendance records');
    assert.deepEqual(failures, [], 'Classroom Toolkit checks failed');
  } finally {
    try { if (browser) await browser.close(); }
    finally { await fixture.close(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
