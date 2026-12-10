'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { schoolApiFixture } = require('../helpers/school-api-fixture');
const { launchBrowser } = require('../helpers/browser-runtime');

test('real browser login, learner registration, calendar, and official settings persist through HTTP into PostgreSQL', { timeout: 90000 }, async t => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Run the full-stack browser test with a disposable TEST_DATABASE_URL.');
  const f = await schoolApiFixture(t);
  const schoolCode = (await f.pool.query('SELECT school_code FROM schools WHERE school_id=$1', [f.schoolA])).rows[0].school_code;
  // This workflow tests forms, not photos; remove the fixture's deliberately
  // nonexistent photo paths so image 404s cannot obscure API contract failures.
  await f.pool.query('UPDATE students SET photo_path=NULL WHERE school_id=$1', [f.schoolA]);
  await f.pool.query('UPDATE school_users SET teacher_photo_path=NULL WHERE school_id=$1', [f.schoolA]);
  const databaseVersion = (await f.pool.query("SELECT current_setting('server_version') AS version")).rows[0].version;
  const browser = await launchBrowser(); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  const errors = [], responses = [], externalRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/')) responses.push({ method: response.request().method(), path: url.pathname + url.search, status: response.status() });
  });
  context.on('request', request => { if (!request.url().startsWith(f.base) && !request.url().startsWith('data:')) externalRequests.push(request.url()); });

  await page.goto(f.base + '/portal-login.html');
  await page.fill('#schoolCode', schoolCode); await page.fill('#username', 'admin');
  await page.fill('#password', 'Incorrect synthetic password 123!'); await page.click('#signInButton');
  await page.waitForFunction(() => document.querySelector('#loginFeedback').textContent.includes('Invalid login credentials'));
  assert.match(page.url(), /portal-login\.html$/);
  await page.fill('#password', 'Synthetic Fixture Password 123!'); await page.click('#signInButton');
  await page.waitForURL(f.base + '/portal.html');
  await page.waitForFunction(() => document.querySelector('#calendarFeedback').textContent.startsWith('Calendar loaded'));
  assert.match(await page.locator('#userDisplay').textContent(), /Synthetic admin/);
  assert.equal(await page.evaluate(() => localStorage.getItem('schoolAttendance.accessToken')), null);

  const studentId = 'BROWSER-' + crypto.randomBytes(6).toString('hex');
  const learnerName = 'Synthetic Browser Learner';
  await page.click('#studentsNav'); await page.click('#showStudentForm');
  await page.fill('#newStudentId', studentId); await page.fill('#newFullName', learnerName);
  await page.selectOption('#newGrade', 'Grade 7');
  await page.waitForFunction(() => !document.querySelector('#newSection').disabled && Array.from(document.querySelector('#newSection').options).some(option => option.value === 'A'));
  await page.selectOption('#newSection', 'A');
  await page.fill('#newParentName', 'Synthetic Browser Guardian'); await page.fill('#newParentMobile', '09000000000');
  await page.locator('#studentForm button[type="submit"]').click();
  await page.waitForSelector('#parentInviteModal:not([hidden])');
  assert.match(await page.locator('#parentInviteStudent').textContent(), /Synthetic Browser Learner/);
  assert.match(await page.locator('#parentInviteMobile').textContent(), /09000000000/);
  await page.click('#parentInviteClose');
  await page.fill('#studentRosterSearch', studentId);
  await page.waitForFunction(() => document.querySelectorAll('#studentRows tr').length === 1);
  assert.match(await page.locator('#studentRows').textContent(), /Synthetic Browser Learner/);
  const learner = await f.pool.query('SELECT full_name,grade_level,section,parent_name,parent_mobile FROM students WHERE school_id=$1 AND student_id=$2', [f.schoolA, studentId]);
  assert.deepEqual(learner.rows, [{ full_name: learnerName, grade_level: 'Grade 7', section: 'A', parent_name: 'Synthetic Browser Guardian', parent_mobile: '09000000000' }]);

  await page.click('#schedulesNav');
  await page.fill('#calendarDate', '2026-11-30'); await page.fill('#calendarTitle', 'Synthetic browser class suspension');
  await page.uncheck('#calendarInstructional'); await page.click('#saveCalendarDay');
  await page.waitForFunction(() => document.querySelector('#calendarRows').textContent.includes('Synthetic browser class suspension'));
  const calendar = await f.pool.query('SELECT school_date::text AS date,title,is_instructional,recorded_by_user_id FROM school_calendar_dates WHERE school_id=$1 AND school_date=$2', [f.schoolA, '2026-11-30']);
  assert.deepEqual(calendar.rows, [{ date: '2026-11-30', title: 'Synthetic browser class suspension', is_instructional: false, recorded_by_user_id: f.users.admin }]);

  await page.fill('#reportSchoolId', '654321'); await page.fill('#reportSchoolYear', '2026-2028');
  await page.fill('#reportStartTime', '07:45'); await page.fill('#reportGraceMinutes', '10'); await page.click('#saveSchoolReportSettings');
  await page.waitForFunction(() => document.querySelector('#schoolReportSettingsFeedback').textContent.includes('consecutive school year'));
  assert.equal((await f.pool.query("SELECT 1 FROM school_settings WHERE school_id=$1 AND setting_key='school_year'", [f.schoolA])).rowCount, 0);
  await page.fill('#reportSchoolYear', '2026-2027'); await page.click('#saveSchoolReportSettings');
  await page.waitForFunction(() => document.querySelector('#schoolReportSettingsFeedback').textContent === 'School and official report settings saved.');
  const settings = Object.fromEntries((await f.pool.query('SELECT setting_key,setting_value FROM school_settings WHERE school_id=$1', [f.schoolA])).rows.map(row => [row.setting_key, row.setting_value]));
  assert.equal(settings.school_id, '654321'); assert.equal(settings.school_year, '2026-2027');
  assert.deepEqual(settings.school_start_time, { time: '07:45', graceMinutes: 10 });

  await page.reload();
  await page.waitForFunction(() => document.querySelector('#reportSchoolId').value === '654321');
  await page.click('#schedulesNav');
  assert.equal(await page.inputValue('#reportSchoolYear'), '2026-2027');
  assert.equal(await page.inputValue('#reportStartTime'), '07:45'); assert.equal(await page.inputValue('#reportGraceMinutes'), '10');
  await page.fill('#calendarMonth', '2026-11'); await page.locator('#calendarMonth').dispatchEvent('change');
  await page.waitForFunction(() => document.querySelector('#calendarRows').textContent.includes('Synthetic browser class suspension'));
  assert.deepEqual(errors, []); assert.deepEqual(externalRequests, []);
  assert.deepEqual(responses.filter(response => response.status >= 400).map(({ method, path, status }) => ({ method, path, status })), [
    { method: 'POST', path: '/api/auth/school/login', status: 401 },
    { method: 'PUT', path: '/api/settings', status: 400 }
  ]);
  const audits = (await f.pool.query("SELECT action FROM audit_logs WHERE school_id=$1 AND action IN ('REGISTER_STUDENT','SCHOOL_CALENDAR_SAVE','SCHOOL_SETTINGS_UPDATE')", [f.schoolA])).rows.map(row => row.action);
  assert.ok(audits.includes('REGISTER_STUDENT')); assert.ok(audits.includes('SCHOOL_CALENDAR_SAVE')); assert.ok(audits.includes('SCHOOL_SETTINGS_UPDATE'));
  console.log('FULL_STACK_EVIDENCE ' + JSON.stringify({ transport: 'Chromium -> real HTTP createApplication -> PostgreSQL', mockApi: false, syntheticFixture: true, postgresqlVersion: databaseVersion, authenticatedThroughSignInForm: true, learnerRegisteredThroughFormAndConfirmedInDatabase: true, parentInvitationRetainedSubmittedMobile: true, calendarSavedThroughFormAndConfirmedInDatabase: true, officialSettingsSavedThroughFormAndConfirmedAfterReload: true, expectedValidationErrors: [401, 400], unexpectedApiErrors: 0, browserErrors: 0, externalRequests: 0, apiRequests: responses.length, exercisedApiPaths: [...new Set(responses.map(response => response.method + ' ' + response.path))] }));
});
