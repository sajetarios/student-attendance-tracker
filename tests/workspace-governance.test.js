'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { allowedViews, destinationForRole, rolesForOperation } = require('../public/workspace-policy');
const { assertCachedAsset } = require('./support/asset-contract');

const accounts = [
  { role: 'SUPER_ADMIN', route: '/portal.html' },
  { role: 'SCHOOL_ADMIN', route: '/portal.html' },
  { role: 'PRINCIPAL', route: '/principal.html' },
  { role: 'DEPARTMENT_HEAD', route: '/portal.html' },
  { role: 'TEACHER', route: '/portal.html', teacherDesignations: ['SUBJECT_TEACHER', 'CLASS_ADVISER'] },
  { role: 'GATE_KEEPER', route: '/portal.html' },
  { role: 'STUDENT', route: '/student-portal.html' },
  { role: 'PARENT', route: '/parent-portal.html' }
];

test('verified identities route to their own workspace and restricted functions never inherit by seniority', () => {
  const restricted = {
    classroomToolkit: ['TEACHER'],
    classAttendance: ['TEACHER'],
    teacherLunchQr: ['TEACHER'],
    sf9: ['TEACHER'],
    classQrMonitor: ['SCHOOL_ADMIN'],
    academic: ['SCHOOL_ADMIN'],
    platformSecurity: ['SUPER_ADMIN'],
    lunchQrAdmin: ['DEPARTMENT_HEAD']
  };
  for (const account of accounts) {
    assert.equal(destinationForRole(account.role), account.route);
    for (const [view, roles] of Object.entries(restricted)) {
      assert.equal(allowedViews(account).includes(view), roles.includes(account.role), account.role + ' / ' + view);
    }
  }
  assert.deepEqual(allowedViews({role:'__proto__'}), []);
  assert.equal(destinationForRole('UNKNOWN'), null);
});

test('role operations are explicit and undeclared actions fail closed', () => {
  assert.deepEqual(rolesForOperation('classQr.present'), ['TEACHER']);
  assert.deepEqual(rolesForOperation('classQr.monitor'), ['SCHOOL_ADMIN']);
  assert.deepEqual(rolesForOperation('classQr.emergencyClose'), ['SCHOOL_ADMIN']);
  assert.deepEqual(rolesForOperation('classAttendance.record'), ['TEACHER']);
  assert.deepEqual(rolesForOperation('classroom.manage'), ['TEACHER']);
  assert.deepEqual(rolesForOperation('planner.manageOwn'), ['TEACHER', 'DEPARTMENT_HEAD']);
  assert.deepEqual(rolesForOperation('enrollment.manage'), ['SCHOOL_ADMIN']);
  assert.deepEqual(rolesForOperation('officialBusiness.coverageRead'), ['TEACHER', 'DEPARTMENT_HEAD', 'PRINCIPAL']);
  assert.deepEqual(rolesForOperation('sardo.monitor'), ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD']);
  assert.deepEqual(rolesForOperation('sardo.followup'), ['DEPARTMENT_HEAD']);
  assert.throws(() => rolesForOperation('unknown'));
});

test('feature and offline requirements only narrow the verified view set', () => {
  const admin = {role:'SCHOOL_ADMIN'};
  const teacher = {role:'TEACHER', teacherDesignations:['SUBJECT_TEACHER']};
  assert.ok(allowedViews(teacher).includes('classAttendance'));
  assert.ok(!allowedViews(teacher).includes('sf9'));
  assert.ok(!allowedViews({role:'TEACHER'}).includes('classAttendance'));
  assert.ok(!allowedViews(teacher, {features:{planner:false}}).includes('planner'));
  assert.ok(!allowedViews(admin, {features:{custom_branding:false}}).includes('schoolBranding'));
  const adminOffline = allowedViews(admin, {offline:true});
  for (const view of ['academic', 'classQrMonitor', 'sf2', 'offlineScanReviews', 'form48Reports']) {
    assert.ok(!adminOffline.includes(view), view);
  }
  assert.ok(adminOffline.includes('myGateAttendance'));
  assert.deepEqual(allowedViews({role:'SUPER_ADMIN'}, {offline:true}), []);
});

test('portal declares one authorized entry, filter and versioned policy asset for each reused workspace', () => {
  const html = fs.readFileSync('public/portal.html', 'utf8');
  const worker = fs.readFileSync('public/sw.js', 'utf8');
  for (const id of [
    'classQrAdminMonitorNav', 'requestsApprovalsNav', 'principalSdoRequestsNav', 'myGateAttendanceNav',
    'classQrAttendanceFilter', 'academicEnrollmentStatus', 'sf2SubmissionStatus'
  ]) assert.equal(html.split('id="' + id + '"').length - 1, 1, id);
  assert.ok(html.indexOf('/workspace-policy.js?') < html.indexOf('/portal.js?'));
  assertCachedAsset(html, worker, 'workspace-policy.js', {minimumVersion:1});
  assertCachedAsset(html, worker, 'portal.js', {minimumVersion:269});
});

test('role-scoped guides point to shipped monitoring and collection controls', () => {
  const guide = require('../public/attendigo-help-topics');
  const html = fs.readFileSync('public/portal.html', 'utf8');
  for (const [question, topic, selector, role] of [
    ['class register completion', 'monitor-class-registers', '#classQrAttendanceFilter', 'SCHOOL_ADMIN'],
    ['collect sf2', 'collect-sf2', '#sf2SubmissionStatus', 'DEPARTMENT_HEAD']
  ]) {
    assert.equal(guide.match(question, role)?.id, topic);
    assert.equal(guide.tourPlan(topic, role)[1]?.selector, selector);
    assert.ok(html.includes('id="' + selector.slice(1) + '"'));
    for (const account of accounts.filter(account => account.role !== role)) {
      assert.deepEqual(guide.tourPlan(topic, account.role), []);
    }
  }
});
