'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { assertCachedAsset } = require('./support/asset-contract');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const html = read('public/student-portal.html');
const css = read('public/student-portal-refinement.css');
const js = read('public/student-portal.js');
const claJs = read('public/classroom-live-activities.js');
const sw = read('public/sw.js');

test('student portal formats uppercase SURNAME, GIVEN database names into natural greetings', () => {
  const slice = js.slice(js.indexOf('  function toTitleWord('), js.indexOf('  function showToast('));
  const { formatNaturalName, formatGreetingName } = vm.runInNewContext(
    slice + '\n({ formatNaturalName, formatGreetingName })',
    {}
  );
  assert.equal(formatGreetingName('ALBANO, RYM LEE'), 'Rym Lee');
  assert.equal(formatNaturalName('ALBANO, RYM LEE'), 'Rym Lee Albano');
  assert.equal(formatGreetingName('DELA CRUZ, JUAN M.'), 'Juan');
  assert.equal(formatNaturalName('DELA CRUZ, JUAN M.'), 'Juan M. Dela Cruz');
  assert.equal(formatGreetingName("O'CONNOR, ANNA-MARIA"), 'Anna-Maria');
  assert.equal(formatGreetingName(''), 'Student');
});

test('student portal eliminates legacy grid-area misalignment and duplicate Scan Class QR CTAs', () => {
  assert.doesNotMatch(css, /grid-area:\s*profile\b/);
  assert.match(css, /grid-area:\s*auto\s*!important/);
  assert.doesNotMatch(html, /class="ax-page-links"/);
  const scanMatches = html.match(/Scan Class QR/gi) || [];
  assert.equal(scanMatches.length, 1, 'Expected exactly one Scan Class QR button in Student Portal');
  assert.match(html, /<h2 id="studentQrEntryTitle">Class Check-in<\/h2>/);
  assert.match(html, /Scan your teacher’s QR code to record your attendance\./);
});

test('welcome header organizes secondary controls inside #accountDropdown and preserves sync & bell', () => {
  assert.match(html, /id="userAvatar"/);
  assert.match(html, /id="studentHeaderGradeSection"/);
  assert.match(html, /id="connectionStatus"[^>]*aria-controls="attendanceSyncDialog"/);
  assert.match(html, /id="studentAccountTrigger"[^>]*aria-controls="accountDropdown"/);
  const menuBlock = html.match(/<div[^>]*id="accountDropdown"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/header>/)?.[0] || '';
  assert.ok(menuBlock.includes('id="studentRefresh"'), 'Refresh belongs inside profile menu');
  assert.ok(menuBlock.includes('id="studentLogout"'), 'Sign out belongs inside profile menu');
  assert.ok(menuBlock.includes('class="account-menu-item signout"'), 'Sign out retains .signout marker for dashboard-appearance.js');
});

test('attendance overview uses accurate backend-backed counters without invented percentages', () => {
  for (const id of ['studentSubjectCount', 'studentLateCount', 'studentGateCount', 'studentRecordCount', 'studentPendingSummaryCard', 'studentPendingSummaryCount']) {
    assert.ok(html.includes(`id="${id}"`), `Missing metric element: ${id}`);
  }
  assert.match(css, /\.student-summary-grid > \.student-summary-item\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.doesNotMatch(html, /Attendance rate|%/i);
});

test('live activities render Live Now indicator, Join Activity CTA, SVG icons, and never expose closed dialogs', () => {
  assert.match(html, /id="studentLiveNowBadge"/);
  assert.match(claJs, /Live Now/);
  assert.match(claJs, /Join Activity/);
  assert.match(claJs, /No live activities right now/);
  assert.match(claJs, /attendigo:live-activities-updated/);
  assert.match(css, /section\.cla-student-card:not\(\[hidden\]\)/);
  assert.match(css, /dialog\.cla-dialog:not\(\[open\]\)\s*\{\s*display:\s*none\s*!important/);
});

test('responsive navigation supports desktop links, iOS safe-area mobile bottom bar, and reduced motion', () => {
  assert.match(html, /class="student-top-nav"/);
  assert.match(html, /class="student-bottom-nav" id="studentBottomNav"/);
  assert.match(html, /id="studentBottomScanBtn"/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /:has\(#studentQrScannerCard:not\(\[hidden\]\)\)\s*\.student-bottom-nav/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /html\[data-ui-theme="dark"\] body\.student-portal-body/);
});

test('all redesigned student portal assets are version-aligned with service worker precache', () => {
  assertCachedAsset(html, sw, 'student-portal-refinement.css', { minimumVersion: 4 });
  assertCachedAsset(html, sw, 'student-portal.js', { minimumVersion: 31 });
  assertCachedAsset(html, sw, 'student-qr-scanner.js', { minimumVersion: 8 });
  assertCachedAsset(html, sw, 'classroom-live-activities.js', { minimumVersion: 7 });
  assertCachedAsset(html, sw, 'classroom-live-activities.css', { minimumVersion: 3 });
});
