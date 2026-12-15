'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {assertCachedAsset}=require('./support/asset-contract');
const publicDir = path.join(__dirname, '..', 'public');
const worker = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');

async function simulateInstall(failPath) {
  const handlers = {};
  const requests = [];
  let active = 0, peak = 0, activated = false;
  vm.runInNewContext(worker, {
    self: { addEventListener(name, fn) { handlers[name] = fn; },
      async skipWaiting() { activated = true; } },
    caches: { async open() { return { async add(url) {
      requests.push(url); active++; peak = Math.max(peak, active);
      try {
        await new Promise(resolve => setImmediate(resolve));
        if (url === failPath) throw new Error('offline asset unavailable');
      } finally { active--; }
    } }; } }
  });
  let pending;
  handlers.install({ waitUntil(promise) { pending = promise; } });
  let error;
  try { await pending; } catch (e) { error = e; }
  return { requests, peak, activated, error };
}

test('shared PWA install keeps required offline tools ready with bounded network concurrency', async () => {
  const { requests, peak, activated, error } = await simulateInstall();
  assert.ifError(error);
  assert.equal(activated, true);
  assert.ok(peak <= 4, 'no more than four precache downloads at a time');
  assert.equal(new Set(requests).size, requests.length);
  const nativeShell = [
    '/offline-dashboard.html',
    '/offline-dashboard-shell.css?v=2',
    assertCachedAsset(fs.readFileSync(path.join(publicDir, 'offline-dashboard.html'), 'utf8'), worker, 'attendigo-portal-layout.css', {minimumVersion:1}),
    assertCachedAsset(fs.readFileSync(path.join(publicDir, 'offline-dashboard.html'), 'utf8'), worker, 'attendigo-revamp.css', {minimumVersion:1}),
    '/offline-dashboard-policy.js?v=1',
    '/offline-lease-crypto.js?v=1',
    assertCachedAsset(fs.readFileSync(path.join(publicDir, 'offline-dashboard.html'), 'utf8'), worker, 'offline-authorization-store.js', {minimumVersion:2}),
    '/offline-snapshot-store.js?v=2',
    '/offline-qr-client.js?v=1',
    '/offline-qr-render.js?v=1',
    assertCachedAsset(fs.readFileSync(path.join(publicDir, 'offline-dashboard.html'), 'utf8'), worker, 'offline-dashboard-runtime.js', {minimumVersion:7}),
    '/offline-inline.js?v=5',
    '/session-guard.js?v=11',
    '/offline-provisioning.js?v=2',
    assertCachedAsset(fs.readFileSync(path.join(publicDir, 'portal.html'), 'utf8'), worker, 'offline-lifecycle.js', {minimumVersion:11})
  ];
  const login = fs.readFileSync(path.join(publicDir, 'portal-login.html'), 'utf8');
  const loginStyles = ['attendigo-login-refinement.css', 'attendigo-login-motion.css']
    .map(name => assertCachedAsset(login, worker, name));
  const scanShell = ['/class-qr-checkin.html', '/staff-lunch-checkin.html',
    '/staff-lunch-checkin.js?v=7', '/staff-lunch-checkin.js?v=8', '/staff-precise-location.js?v=1', '/portal.css', '/assets/attendigo-symbol-transparent.svg?v=2'];
  const staffPortal = fs.readFileSync(path.join(publicDir, 'portal.html'), 'utf8');
  nativeShell.push(assertCachedAsset(staffPortal, worker, 'attendigo-sidebar-adaptive.css', {minimumVersion:21}));
  // Keep previous URLs ready for cached portal shells during update.
  const compatibilityAssets = ['/staff-lunch-checkin.js?v=6', '/attendigo-portal-layout.css?v=3', '/attendigo-sidebar-adaptive.css?v=20'];
  const publicShell = [...nativeShell, ...loginStyles, ...scanShell, ...compatibilityAssets];
  for (const asset of publicShell) assert.ok(requests.includes(asset), 'missing public shell asset ' + asset);
  assert.ok(requests.filter(url => !publicShell.includes(url)).length <= 32, 'no unrelated portal-wide precache');
  assert.ok(requests.length <= 32 + publicShell.length, 'only allowlisted public shell assets allowed');
  for (const page of ['offline-welcome.html', 'offline-sheet.html', 'gate-offline.html', 'student-qr-offline.html', 'class-qr-checkin.html', 'staff-lunch-checkin.html']) {
    assert.ok(requests.includes('/' + page));
    const html = fs.readFileSync(path.join(publicDir, page), 'utf8');
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["'](\/[^"']+)["']/gi)) {
      assert.ok(requests.includes(match[1]), page + ' missing ' + match[1]);
    }
  }
  const shell = fs.readFileSync(path.join(publicDir, 'offline-dashboard.html'), 'utf8');
  const shellAllowed = new Set([...nativeShell, '/assets/attendigo-favicon.png?v=3', assertCachedAsset(shell, worker, 'offline-attendance.js', {minimumVersion:8})]);
  for (const match of shell.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["'](\/[^"']+)["']/gi)) assert.ok(shellAllowed.has(match[1]), 'unexpected shell dependency ' + match[1]);
  assert.ok(requests.includes('/vendor/html5-qrcode.min.js'));
  assert.ok(!requests.some(url => /principal-dashboard|parent-admin|portal\.js/.test(url)));
});

test('a failed essential offline download does not replace the active worker', async () => {
  const { error, activated } = await simulateInstall('/offline-sheet.html');
  assert.ok(error);
  assert.equal(activated, false);
});

test('a failed public native shell dependency also prevents activation', async () => {
  const { error, activated } = await simulateInstall('/offline-dashboard-shell.css?v=2');
  assert.ok(error);
  assert.equal(activated, false);
});


test('all seven role entrypoints and offline recovery shells use canonical current shared assets', () => {
  const canonical = {
  "offline-account-guard.js": "2",
  "comfort-ui.css": "0.8.8",
  "dashboard-polish.css": "2",
  "assets/attendigo-favicon.png": "3",
  "assets/attendigo-apple-touch-icon.png": "3",
  "attendigo-brand-refresh.css": "5",
  "attendigo-signature.css": "15",
  "photo-editor.js": "12",
  "student-qr-scanner.js": "9",
  "student-qr-offline.js": "6",
  "student-qr-offline-page.js": "6",
  "offline-authorization-store.js": "2",
  "offline-attendance.js": "8",
  "offline-lifecycle.js": "12",
  "offline-dashboard-runtime.js": "8",
  "attendance-sync-center.js": "6",
  "session-guard.js": "11",
  "portal.css": "0.9.123"
};
  const pages = fs.readdirSync(publicDir).filter(name => name.endsWith('.html'));
  for (const page of pages) {
    const html = fs.readFileSync(path.join(publicDir, page), 'utf8');
    for (const match of html.matchAll(/\/([a-zA-Z0-9_./-]+)\?v=([a-zA-Z0-9.-]+)/g)) {
      if (canonical[match[1]]) assert.equal(match[2], canonical[match[1]], page + ': stale ' + match[1]);
    }
  }
  for (const match of worker.matchAll(/\/([a-zA-Z0-9_./-]+)\?v=([a-zA-Z0-9.-]+)/g)) {
    if (canonical[match[1]]) assert.equal(match[2], canonical[match[1]], 'worker: stale ' + match[1]);
  }
});


test('retired standalone attendance and memorandum assets cannot be cached or loaded', () => {
  for (const name of ['app.js', 'styles.css', 'school-memos.js']) {
    assert.equal(fs.existsSync(path.join(publicDir, name)), false, name + ' retired file still exists');
    assert.equal(worker.includes('"/' + name + '"') || worker.includes('"/' + name + '?') || worker.includes("'/" + name + "'"), false, name + ' retired cache reference');
  }
  const redirect = fs.readFileSync(path.join(publicDir, 'school-memos.html'), 'utf8');
  assert.match(redirect, /school-memos-redirect\.js\?v=1/);
  assert.doesNotMatch(redirect, /id="memoList"/);
});
