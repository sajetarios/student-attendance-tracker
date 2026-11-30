'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function runConnectivityHarness({ initialOnline = true, hidden = false, probeImpl } = {}) {
  const events = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let isOnline = initialOnline;
  let isHidden = hidden;

  const doc = {
    get hidden() { return isHidden; },
    readyState: 'complete',
    documentElement: { dataset: { theme: 'light', uiTheme: 'light' }, style: {} },
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => {
      if (!docListeners.has(name)) docListeners.set(name, []);
      docListeners.get(name).push(fn);
    }
  };
  const win = {
    location: { pathname: '/portal.html', origin: 'https://attendigo.test' },
    addEventListener: (name, fn) => {
      if (!winListeners.has(name)) winListeners.set(name, []);
      winListeners.get(name).push(fn);
    },
    dispatchEvent: ev => { events.push({ type: ev.type, detail: ev.detail }); }
  };
  const nav = {
    get onLine() { return isOnline; },
    serviceWorker: null
  };
  const storage = new Map();
  const sessionStorage = {
    getItem: k => storage.get(k) || null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const CustomEvent = class {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
  };

  const fetch = async (url, opts) => {
    if (probeImpl) return probeImpl(url, opts);
    if (!isOnline) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, json: async () => ({ ok: true, dbAvailable: true }) };
  };

  const src = read('public/offline-lifecycle.js');
  const ctx = {
    window: win,
    document: doc,
    navigator: nav,
    sessionStorage,
    localStorage,
    CustomEvent,
    fetch,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    console
  };
  win.window = win;
  vm.runInNewContext(src, ctx);

  return {
    win,
    events,
    setOnline(v) { isOnline = v; },
    setHidden(v) { isHidden = v; },
    emitWin(name, arg = {}) { for (const fn of (winListeners.get(name) || [])) fn(arg); },
    emitDoc(name, arg = {}) { for (const fn of (docListeners.get(name) || [])) fn(arg); }
  };
}

test('sign-in never blocks navigation with Preparing offline access or 5s provisioning wait', () => {
  const loginJs = read('public/portal-login.js');
  const loginHtml = read('public/portal-login.html');
  assert.doesNotMatch(loginJs, /Preparing offline access/);
  assert.doesNotMatch(loginJs, /setTimeout\(resolve,\s*5000\)/);
  assert.match(loginJs, /location\.replace\(destination\)/);
  assert.doesNotMatch(loginHtml, /location\.replace\(['"]\/offline-dashboard\.html['"]\)/);
  assert.match(loginJs, /tryRestoreVerifiedOfflinePortal/);
  assert.match(loginJs, /matches\.length !== 1/);
});

test('all four native portal shells mount Attendance Sync Center and hide redundant readiness banners', () => {
  for (const page of ['public/portal.html', 'public/principal.html', 'public/student-portal.html', 'public/parent-portal.html']) {
    const html = read(page);
    assert.match(html, /id="connectionStatus"/, `${page} must mount #connectionStatus`);
    assert.match(html, /attendance-sync-center\.js\?v=4/, `${page} must load Sync Center JS v4`);
    assert.match(html, /attendance-sync-center\.css\?v=5/, `${page} must load Sync Center CSS v5`);
    assert.match(html, /offline-inline\.js\?v=3/, `${page} must load offline-inline.js v3`);
    assert.match(html, /offline-lifecycle\.js\?v=4/, `${page} must load offline-lifecycle.js v4`);
    assert.match(html, /session-guard\.js\?v=9/, `${page} must load session-guard.js v9`);
  }
  const lifecycle = read('public/offline-lifecycle.js');
  assert.match(lifecycle, /indicator\.hidden = true;/, 'legacy readiness banner must stay hidden so Sync Center is primary indicator');
});

test('connectivity manager distinguishes online, airplane mode offline, 503 server outage, and recovery without reload', async () => {
  let mode = 'online';
  const h = runConnectivityHarness({
    initialOnline: true,
    probeImpl: async () => {
      if (mode === 'offline') throw new TypeError('Failed to fetch');
      if (mode === '503') return { ok: false, status: 503, json: async () => ({ ok: false }) };
      if (mode === 'db_down') return { ok: true, status: 200, json: async () => ({ ok: true, dbAvailable: false }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, dbAvailable: true }) };
    }
  });

  const conn = h.win.AttendigoConnectivity;
  assert.ok(conn, 'AttendigoConnectivity must be exposed');
  assert.equal(conn.getState().state, 'ONLINE');
  assert.equal(conn.isOnline(), true);

  // First single 503 while browser reports online is debounced (avoids rapid flicker);
  // second consecutive 503 confirms SERVER_UNAVAILABLE (distinct from airplane mode).
  mode = '503';
  await conn.probe({ trigger: 'test-503-first' });
  assert.equal(conn.getState().state, 'ONLINE');
  await conn.probe({ trigger: 'test-503-confirm' });
  assert.equal(conn.getState().state, 'SERVER_UNAVAILABLE');
  assert.equal(conn.isOnline(), false);

  // Database unavailable while HTTP 200 -> SERVER_UNAVAILABLE
  mode = 'db_down';
  await conn.probe({ trigger: 'test-db-down' });
  assert.equal(conn.getState().state, 'SERVER_UNAVAILABLE');

  // Airplane mode / navigator.onLine = false -> OFFLINE immediately
  mode = 'offline';
  h.setOnline(false);
  await conn.probe({ trigger: 'test-airplane' });
  assert.equal(conn.getState().state, 'OFFLINE');

  // Reconnect -> ONLINE and emits attendigo:connectivity-restored
  mode = 'online';
  h.setOnline(true);
  await conn.probe({ trigger: 'test-recover' });
  assert.equal(conn.getState().state, 'ONLINE');
  assert.equal(conn.isOnline(), true);
  assert.ok(h.events.some(e => e.type === 'attendigo:connectivity-restored'), 'must emit connectivity-restored event');
});

test('standby/wake grace window prevents a single transient probe failure from flipping an online dashboard offline', async () => {
  let failProbe = true;
  const h = runConnectivityHarness({
    initialOnline: true,
    probeImpl: async () => {
      if (failProbe) throw new TypeError('Wake radio still connecting');
      return { ok: true, status: 200, json: async () => ({ ok: true, dbAvailable: true }) };
    }
  });
  const conn = h.win.AttendigoConnectivity;

  // Simulate standby -> resume (hidden then visible via pageshow)
  h.setHidden(true);
  h.emitDoc('visibilitychange');
  h.setHidden(false);
  h.emitWin('pageshow', { persisted: false });

  // First single failure during standby grace window while navigator.onLine !== false should NOT flip to OFFLINE immediately
  await conn.probe({ trigger: 'wake-transient' });
  assert.notEqual(conn.getState().state, 'OFFLINE');

  // Second consecutive failure confirms real outage
  await conn.probe({ trigger: 'wake-confirmed' });
  assert.equal(conn.isOnline(), false);

  // Recovery restores ONLINE
  failProbe = false;
  await conn.probe({ trigger: 'wake-recovered' });
  assert.equal(conn.getState().state, 'ONLINE');
});

test('normalized roster lookup and completeness gate distinguish genuinely empty classes from incomplete provisioning', () => {
  const h = runConnectivityHarness();
  const lc = h.win.AttendigoOfflineLifecycle;
  assert.equal(typeof lc.findRosterEntry, 'function');
  assert.equal(typeof lc.validateSnapshotCompleteness, 'function');

  // 1. Normalized grade/section matching ("7" vs "Grade 7", extra whitespace, grade-wide period)
  const teacherWithNormalized = {
    periods: [
      { periodId: 'p1', gradeLevel: '7', section: '  Rizal ', subjectName: 'Math' },
      { periodId: 'p2', gradeLevel: 'Grade 8', section: '', subjectName: 'Homeroom' },
      { periodId: 'p3', gradeLevel: 'Grade 9', section: 'Luna', subjectName: 'Science' }
    ],
    rosters: {
      'Grade 7||Rizal': [{ studentId: 's1', fullName: 'Juan Dela Cruz' }],
      'Grade 8||': [{ studentId: 's2', fullName: 'Maria Santos' }],
      'Grade 9||Luna': []
    },
    rosterMeta: {
      'Grade 7||Rizal': { provisioned: true, enrolledCount: 1, genuinelyEmpty: false },
      'Grade 8||': { provisioned: true, enrolledCount: 1, genuinelyEmpty: false, gradeWide: true },
      'Grade 9||Luna': { provisioned: true, enrolledCount: 0, genuinelyEmpty: true }
    }
  };

  const match1 = lc.findRosterEntry(teacherWithNormalized, '7', '  Rizal ');
  assert.equal(match1.found, true);
  assert.equal(match1.learners.length, 1);
  assert.equal(match1.learners[0].studentId, 's1');

  const match2 = lc.findRosterEntry(teacherWithNormalized, '8', '');
  assert.equal(match2.found, true);
  assert.equal(match2.learners[0].studentId, 's2');

  const matchEmpty = lc.findRosterEntry(teacherWithNormalized, 'Grade 9', 'Luna');
  assert.equal(matchEmpty.found, true);
  assert.equal(matchEmpty.learners.length, 0);
  assert.equal(matchEmpty.meta.genuinelyEmpty, true);

  // Snapshot with school identity + genuinely empty class IS complete
  const okCheck = lc.validateSnapshotCompleteness('TEACHER', {
    data: { school: { schoolName: 'Demo National High School' }, teacher: teacherWithNormalized }
  });
  assert.equal(okCheck.complete, true);

  // Snapshot where a period's roster key is completely missing is NOT complete (blocks false READY!)
  const incompleteTeacher = {
    periods: [
      { periodId: 'p1', gradeLevel: 'Grade 7', section: 'Rizal', subjectName: 'Math' },
      { periodId: 'p2', gradeLevel: 'Grade 7', section: 'Bonifacio', subjectName: 'English' }
    ],
    rosters: {
      'Grade 7||Rizal': [{ studentId: 's1', fullName: 'Juan Dela Cruz' }]
    },
    rosterMeta: {
      'Grade 7||Rizal': { provisioned: true, enrolledCount: 1, genuinelyEmpty: false }
    }
  };
  const badCheck = lc.validateSnapshotCompleteness('TEACHER', {
    data: { school: { schoolName: 'Demo National High School' }, teacher: incompleteTeacher }
  });
  assert.equal(badCheck.complete, false);
  assert.equal(badCheck.missingRosters, 1);

  // Snapshot with empty array and NO rosterMeta entry marking provisioned/genuinelyEmpty is flagged incomplete
  const missingMetaTeacher = {
    periods: [{ periodId: 'p1', gradeLevel: 'Grade 10', section: 'Mabini', subjectName: 'Filipino' }],
    rosters: { 'Grade 10||Mabini': [] },
    rosterMeta: {}
  };
  const metaCheck = lc.validateSnapshotCompleteness('TEACHER', {
    data: { school: { schoolName: 'Demo National High School' }, teacher: missingMetaTeacher }
  });
  assert.equal(metaCheck.complete, false);
});

test('server offline-sync-routes provisions v2 teacher rosters with normalized grade/section matching, adviser sections, and rosterMeta', () => {
  const routes = read('offline-sync-routes.js');
  assert.match(routes, /snapshotVersion:\s*2/);
  assert.match(routes, /snap-v2-/);
  assert.match(routes, /class_adviser_assignments/);
  assert.match(routes, /rosterMeta\[/);
  assert.match(routes, /genuinelyEmpty:/);
  assert.match(routes, /provisioningSummary/);
  assert.match(routes, /teacherDesignations/);
  assert.match(routes, /adviserAssignments/);
  assert.match(routes, /regexp_replace\(LOWER\(BTRIM\(/i);
  assert.match(routes, /LIMIT 1000/);
});

test('session-guard preserves already-verified native dashboard across standby/offline while keeping 401/403/428 authoritative', async () => {
  const guardSrc = read('public/session-guard.js');
  const listeners = new Map();
  const redirects = [];
  let revokes = 0;
  let fetchMode = 'ok';
  const session = new Map([['schoolAttendance.accessToken', 'tok-1']]);
  const doc = {
    hidden: false,
    readyState: 'complete',
    documentElement: { dataset: { protectedRole: 'STAFF' }, style: { visibility: '' } },
    body: { children: [] },
    getElementById: () => null,
    addEventListener: (k, fn) => listeners.set('doc:' + k, fn)
  };
  const win = {
    location: { replace: url => redirects.push(url) },
    addEventListener: (k, fn) => listeners.set('win:' + k, fn),
    AttendigoOfflineLifecycle: { revokeAll: async () => { revokes += 1; } },
    AttendigoInlineOffline: { clearOfflineMode: () => {}, active: () => false, enter: async () => null }
  };
  const nav = { onLine: true };
  vm.runInNewContext(guardSrc, {
    document: doc,
    window: win,
    navigator: nav,
    sessionStorage: { getItem: k => session.get(k) || null, removeItem: k => session.delete(k) },
    fetch: async () => {
      if (fetchMode === 'network_fail') throw new TypeError('offline');
      if (fetchMode === '401') return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ user: { role: 'TEACHER', userId: 'u1' } }) };
    },
    setTimeout: fn => { fn(); return 1; },
    clearTimeout: () => {}
  });

  // 1. Initial online verification + portal-ready reveals native dashboard
  listeners.get('win:pageshow')({ persisted: false });
  await new Promise(r => setImmediate(r));
  listeners.get('doc:attendigo:portal-ready')();
  assert.equal(doc.documentElement.style.visibility, '');

  // 2. Device goes offline & wakes from standby (visibilitychange) -> MUST NOT hide or redirect!
  fetchMode = 'network_fail';
  nav.onLine = false;
  listeners.get('doc:visibilitychange')();
  await new Promise(r => setImmediate(r));
  assert.equal(doc.documentElement.style.visibility, '', 'already-verified dashboard must stay visible on offline standby/wake');
  assert.deepEqual(redirects, []);

  // 3. Reconnect returns authoritative 401 -> MUST revoke offline auth and redirect to login
  fetchMode = '401';
  nav.onLine = true;
  listeners.get('win:attendigo:connectivity-restored')();
  await new Promise(r => setImmediate(r));
  assert.equal(revokes, 1);
  assert.deepEqual(redirects, ['/portal-login.html']);
});

test('native portal scripts support offline hydration and soft reconnect without standalone dashboard replacement', () => {
  const portalJs = read('public/portal.js');
  const manualFolio = read('public/manual-folio.js');
  const principalJs = read('public/principal-dashboard.js');
  const studentJs = read('public/student-portal.js');
  const studentScanner = read('public/student-qr-scanner.js');
  const parentJs = read('public/parent-portal.js');

  assert.match(portalJs, /hydrateStaffPortalOffline/);
  assert.match(portalJs, /recordNativeOfflineGateObservation/);
  assert.match(portalJs, /ensureNativeGateOfflineControls/);
  assert.match(portalJs, /attendigo:connectivity-restored/);
  assert.match(manualFolio, /mfOfflineQrBox/);
  assert.match(manualFolio, /genuinelyEmpty/);
  assert.doesNotMatch(manualFolio, /href="\/offline-sheet\.html"/);
  assert.match(principalJs, /hydrateFromOfflineContext/);
  assert.match(studentJs, /hydrateFromOfflineContext/);
  assert.match(studentScanner, /ATTENDIGO-OFFLINE-QR:v1:/);
  assert.match(studentScanner, /STUDENT_OFFLINE_QR/);
  assert.match(parentJs, /hydrateFromOfflineContext/);
});

test('service worker warms allowlisted native portal shells only and never caches /api/* or utility pages', async () => {
  const swSrc = read('public/sw.js');
  const listeners = new Map();
  const cachedUrls = new Set();
  const origin = 'https://attendigo.tech';
  vm.runInNewContext(swSrc, {
    URL,
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    self: {
      location: { origin },
      addEventListener: (k, fn) => listeners.set(k, fn),
      skipWaiting: async () => {}
    },
    caches: {
      open: async () => ({
        match: async () => undefined,
        put: async (url) => { cachedUrls.add(url); }
      }),
      match: async () => undefined
    },
    fetch: async (url) => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  });

  // Trigger ATTENDIGO_WARM_PORTAL_SHELL with valid shell + forbidden API/utility URLs
  let waitPromise;
  listeners.get('message')({
    data: {
      type: 'ATTENDIGO_WARM_PORTAL_SHELL',
      route: '/portal.html',
      assets: ['/portal.html', '/portal.js?v=255', '/api/auth/me', '/admin-sdo-coordination.html', 'https://evil.example/x.js']
    },
    waitUntil: p => { waitPromise = p; }
  });
  if (waitPromise) await waitPromise;
  await new Promise(r => setTimeout(r, 30));

  assert.ok(cachedUrls.has('/portal.html'), 'canonical native portal shell should be warmed');
  assert.ok(cachedUrls.has('/portal.js?v=255'), 'same-origin portal asset should be warmed');
  assert.equal(cachedUrls.has('/api/auth/me'), false, '/api/* must NEVER be cached');
  assert.equal(cachedUrls.has('/admin-sdo-coordination.html'), false, 'unapproved utility page must NEVER be cached');
  assert.equal(cachedUrls.has('https://evil.example/x.js'), false, 'cross-origin URL must NEVER be cached');
});
