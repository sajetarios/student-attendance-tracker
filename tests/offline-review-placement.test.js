'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {assertCachedAsset,assertCacheRevisionAtLeast}=require('./support/asset-contract');

const read = file => fs.readFileSync(file, 'utf8');
const portal = read('public/portal.html');
const navigation = read('public/portal.js');
const iconMap = read('public/attendigo-unified-navigation.js');
const review = read('public/gate-offline-review.js') + portal;
const sw = read('public/sw.js');

test('offline scan reviews live under School Admin Attendance Management, not on the dashboard', () => {
  assert.match(portal, /id="attendanceManagementNavGroup" hidden/);
  assert.match(portal, /data-nav-group="attendanceManagement"/);
  assert.match(portal, /id="attendanceManagementNavChildren" data-submenu="attendanceManagement"/);
  assert.match(portal, /id="offlineScanReviewsNav" href="\/portal\.html\?view=offlineScanReviews"[^>]*hidden/);
  assert.ok(portal.indexOf('attendanceManagementNavGroup') < portal.indexOf('operationsNavGroup'));
  assert.doesNotMatch(portal, /Review offline Gatekeeper observations \(not official attendance\)/);
});

test('review navigation is only visible for School Admin and uses the existing authenticated route', () => {
  assert.ok(navigation.includes("if ($('offlineScanReviewsNav')) $('offlineScanReviewsNav').hidden = !admin;"));
  assert.ok(navigation.includes("['attendanceManagement', 'requests', 'operations', 'reports', 'settings'].forEach(group => {"));
  assert.ok(iconMap.includes("attendanceManagementNavGroup:'clock',offlineScanReviewsNav:'clipboard'"));
  assert.match(review, /\/api\/gate\/offline\/review/);
  assert.match(review, /School Admin access required/);
});

test('compact review screen preserves the unverified-only safeguard and audited close workflow', () => {
  assert.match(review, /No offline scans to review/);
  assert.match(review, /id="offlineReviewSummaryCount"/);
  assert.match(review, /id="offlineReviewSummaryMeta"/);
  assert.match(review, /Closing a review does not record attendance/);
  assert.match(review, /existing approval workflow/);
  assert.match(review, /\['REVIEW_REQUIRED','INVALID_BADGE'\]/);
  assert.match(review, /note\.value\.trim\(\)\.length<8/);
  assert.match(review, /CLOSED_REVIEWED/);
  assert.match(review, /DISMISSED/);
  assert.doesNotMatch(review, /INSERT INTO attendance_events/);
});

test('new portal navigation is versioned for the service worker', () => {
  assertCachedAsset(portal,sw,'gate-offline-review.js',{minimumVersion:1});
  assertCachedAsset(portal,sw,'gate-offline-review.css',{minimumVersion:1});
  assert.match(read('public/gate-offline-review.html'), /url=\/portal\.html\?view=offlineScanReviews/);
  assertCacheRevisionAtLeast(sw,263);
});
