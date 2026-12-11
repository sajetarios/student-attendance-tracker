'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {assertCacheRevisionAtLeast,assertCachedAsset} = require('./support/asset-contract');
const root = path.join(__dirname, '..', 'public');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('portal.html');
const css = read('class-attendance-mobile.css');
const register = read('manual-folio.js');
const qrShortcut = read('class-qr-dashboard-link.js');
const worker = read('sw.js');

test('the responsive register uses learner cards and session summary', () => {
  const layout=read('attendigo-revamp.css');
  assertCachedAsset(html,worker,'attendigo-revamp.css',{minimumVersion:3});
  assert.match(html,/class="register-learner-grid" id="mfRows"/);
  assert.match(html,/class="register-chart" aria-label="Attendance marks"/);
  assert.match(layout,/register-learner-grid[\s\S]*?repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(layout,/register-learner select \{[^}]*min-height: 44px/);
  assert.match(layout,/register-learner \.manual-note-btn \{ width: 44px/);
});

test('learner cards expose accessible selection, marks and notes', () => {
  for (const hook of ['data-select=', 'data-mark-learner=', 'data-note=']) assert.ok(register.includes(hook),hook);
  assert.match(register,/aria-label="Attendance for /);
  assert.match(register,/Use accepted QR mark/);
  assert.match(css, /\.manual-folio :is\(button,input,select,textarea\):focus-visible/);
});
test('teacher QR shortcut uses an inline attendance header location', () => {
  assertCachedAsset(html,worker,'class-qr-dashboard-link.js',{minimumVersion:13});
  assert.ok(qrShortcut.includes("classAttendance.querySelector('.manual-head')"));
  assert.ok(qrShortcut.includes("link.classList.toggle('manual-qr-inline', Boolean(attendanceHost))"));
  assert.ok(qrShortcut.includes("if (classAttendance) observer.observe(classAttendance"));
  assert.ok(qrShortcut.includes("if (user.role !== 'TEACHER') return"));
  assert.match(qrShortcut,/if \(!inlineHost \|\| \(rosterVisible && !rosterHost\)\) \{\s*link\.hidden = true;\s*link\.remove\(\);\s*return;/);
});
test('offline shell caches versioned class attendance assets', () => {
  assertCacheRevisionAtLeast(worker, 328);
  assertCachedAsset(html,worker,'class-attendance-mobile.css',{minimumVersion:2});
  assertCachedAsset(html,worker,'class-qr-dashboard-link.js',{minimumVersion:13});
});
