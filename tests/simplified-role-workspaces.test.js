'use strict';
const { assertCachedAsset } = require('./support/asset-contract');
const { allowedViews } = require('../public/workspace-policy');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

const html = read('public/portal.html');
const script = read('public/simplified-workspace.js');
const css = read('public/simplified-workspace.css');
const sw = read('public/sw.js');
const portal = read('public/portal.js');

test('All four staff role layouts load without replacing existing navigation controllers', () => {
  assertCachedAsset(html, sw, 'simplified-workspace.css', { minimumVersion: 6 });
  assert.match(html, /src="\/simplified-workspace\.js\?v=9" defer/);
  assert.match(sw, /"\/simplified-workspace\.js\?v=9"/);
  for (const role of ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER', 'SUPER_ADMIN']) {
    assert.match(script, new RegExp(role));
    assert.match(css, new RegExp(role));
  }
  assert.match(script, /addEventListener\('attendigo:portal-ready'/);
  assert.match(script, /window\.attendigoStaffIdentity\.then\(user/);
  assert.match(portal, /function applyRoleNavigation\(/);
  assert.match(portal, /function allowedViewsForUser\(/);
});

test('School Administrator retains all authorized links, including advanced management and reports', () => {
  for (const id of [
    'dashboardNav','studentsNav','staffNavWrapper','requestsApprovalsNav',
    'parentsNav','academicAdminNav','schedulesNav','myGateAttendanceNav',
    'officialBusinessNav','lunchQrAdminNav','form48ReportsNav',
    'cloudSyncNav','smsNav','schoolBrandingNav','offlineScanReviewsNav','classQrAdminMonitorNav'
  ]) assert.match(html, new RegExp('id="' + id + '"'), 'Missing legacy navigation entry: '+id);
  for (const section of ['directory','accounts','permissions','departments']) {
    assert.match(html, new RegExp('data-staff-section="' + section + '"'));
  }
  assert.match(portal, /relocate\('studentsNav', 'users'\)/);
  assert.match(portal, /relocate\('requestsApprovalsNav', 'requests'\)/);
  assert.match(portal, /relocate\('cloudSyncNav', 'settings'\)/);
  assert.match(html, /id="attendanceManagementNavChildren"[\s\S]*?id="offlineScanReviewsNav"/);
  assert.match(script, /link\.parentElement === target/);
  assert.doesNotMatch(script, /\.cloneNode\s*\(/);
  assert.doesNotMatch(script, /window\.location\s*=|window\.location\.assign|fetch\s*\(|\.removeChild\s*\(/);
});

test('Department Head and Teacher retain class schedules, QR, OB, personal DTR, SF2 and planning', () => {
  for (const view of [
    'schedules','students','teachers','classAttendance','myGateAttendance',
    'officialBusiness','sf2','planner','teacherLunchQr'
  ]) assert.match(html, new RegExp('data-view="' + view + '"'));
  assert.match(script, /move\('myGateAttendanceNav', 'personalAttendance'\)/);
  assert.match(script, /label\('personalAttendance', 'My Attendance'\)/);
  assert.ok(['dashboard', 'planner', 'students', 'teachers', 'schedules', 'sf2', 'officialBusiness', 'myGateAttendance'].every(view => allowedViews({ role: 'DEPARTMENT_HEAD' }).includes(view)));
  assert.ok(allowedViews({ role: 'TEACHER', teacherDesignations: ['SUBJECT_TEACHER'] }).includes('sf2'));
});

test('Search filters existing visible links without changing authorizations or hiding server-allowed modules permanently', () => {
  assert.match(script, /\!link\.hidden/);
  assert.match(script, /if \(child\.hidden\) continue/);
  assert.match(script, /nav\.querySelectorAll\('\.simple-nav-filtered'\)/);
  assert.match(script, /before\.clear\(\)/);
  assert.match(script, /if \(!authorizedChildren\(wrapper\)\.length && !wrapper\.hidden\) wrapper\.hidden = true/);
  assert.doesNotMatch(script, /\b(?:link|item|button|wrapper)\.hidden\s*=\s*false/, 'No role-hidden feature may be programmatically made visible');
  assert.match(css, /\.simple-nav-filtered[\s\S]*?display: none !important/);
  assert.doesNotMatch(script, /collapseOtherGroups/);
  assert.match(script, /requestAnimationFrame\(focusActiveGroup\)/);
});

test('Dashboard links to filtered records without repeating management shortcuts', () => {
  for (const query of ['view=academic&amp;status=ENROLLED','attendance=FINALIZED','attendance=PENDING','panel=requests']) {
    assert.ok(html.includes(query));
  }
  assert.doesNotMatch(html, /admin-command-shortcuts|data-admin-inbox=/);
  assert.match(portal, /renderAdminSchedule/);
});

test('Super Administrator keeps all five platform destinations and full storage analytics', () => {
  for (const view of ['platform','platformSchools','platformOnboard','platformPlans','platformSecurity']) {
    assert.match(portal, new RegExp("'" + view + "'"));
  }
  assert.match(html, /id="platformStorageCard"/);
  for (const field of ['platformStorageUsed','platformStorageRemaining','platformStorageProvider','platformStoragePercent']) {
    assert.match(html, new RegExp('id="' + field + '"'));
  }
  assert.match(script, /detailsBlock\('simplePlatformStorage'/);
});

test('Layout changes do not alter printed DTR or security checks on deleted schools', () => {
  const middleware = read('auth-middleware.js');
  assert.match(middleware, /JOIN schools s ON s\.school_id\s*=\s*us\.school_id AND s\.active\s*=\s*TRUE/);
  assert.match(portal, /api\('\/api\/auth\/me'\)/);
  assert.match(css, /@media print/);
  assert.doesNotMatch(script, /api\/|POST|PUT|PATCH|DELETE|\.innerHTML\s*=/);
});

test('Compact menus survive feature-entitlement refresh without repeating DOM moves', () => {
  assert.match(portal, /if \(next !== appliedNavigationFingerprint\) \{[\s\S]*?applyRoleNavigation\(\)/);
  assert.match(script, /monitorRoleNavigation\(role\)/);
  assert.match(script, /record\.target\.matches\?\.\('\.side-nav,\.nav-submenu'\)/);
  assert.match(script, /record\.attributeName === 'hidden'/);
  assert.match(script, /next\.some\(\(node, index\) => node !== existing\[index\]\)\) next\.forEach\(node => container\.append\(node\)\)/);
  assert.match(portal, /relocate\('smsNav', 'settings'\)/);
  assert.match(css, /details\.simple-workspace-details:not\(\[open\]\) > \.simple-workspace-details-body/);
});
