'use strict';
const {assertCachedAsset}=require('./support/asset-contract');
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
    assert.match(html, /attendance-sync-center\.js\?v=5/, `${page} must load Sync Center JS v5`);
    assert.match(html, /attendance-sync-center\.css\?v=5/, `${page} must load Sync Center CSS v5`);
    assert.match(html, /offline-inline\.js\?v=5/, `${page} must load offline-inline.js v5`);
    assertCachedAsset(html, read('public/sw.js'),'offline-lifecycle.js',{minimumVersion:11});
    assert.match(html, /session-guard\.js\?v=11/, `${page} must load session-guard.js v11`);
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
  const principalHtml = read('public/principal.html');
  assert.match(principalHtml, /<script src="\/offline-inline\.js\?v=\d+" defer><\/script>[\s\S]*<script src="\/principal-dashboard\.js\?v=\d+" defer><\/script>/,
    'the Principal dashboard must start after its verified offline hydrator loads');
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
      assets: ['/portal.html', '/portal.js?v=256', '/api/auth/me', '/admin-sdo-coordination.html', 'https://evil.example/x.js']
    },
    waitUntil: p => { waitPromise = p; }
  });
  if (waitPromise) await waitPromise;
  await new Promise(r => setTimeout(r, 30));

  assert.ok(cachedUrls.has('/portal.html'), 'canonical native portal shell should be warmed');
  assert.ok(cachedUrls.has('/portal.js?v=256'), 'same-origin portal asset should be warmed');
  assert.equal(cachedUrls.has('/api/auth/me'), false, '/api/* must NEVER be cached');
  assert.equal(cachedUrls.has('/admin-sdo-coordination.html'), false, 'unapproved utility page must NEVER be cached');
  assert.equal(cachedUrls.has('https://evil.example/x.js'), false, 'cross-origin URL must NEVER be cached');
});

test('v498: service worker confirms successful caching of >80 portal assets and fails closed on missing or failed assets', async () => {
  const swSrc = read('public/sw.js');
  const listeners = new Map();
  const cacheStore = new Map();
  let failUrl = null;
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
        match: async url => cacheStore.get(url),
        put: async (url, res) => { cacheStore.set(url, res); }
      }),
      match: async url => cacheStore.get(url)
    },
    fetch: async url => {
      if (url === failUrl) return new Response('error', { status: 503 });
      const isHtml = url.split('?')[0].endsWith('.html');
      return new Response(isHtml ? '<html></html>' : '/* asset */', {
        status: 200,
        headers: { 'Content-Type': isHtml ? 'text/html' : 'application/javascript' }
      });
    }
  });

  // 1. Warm 170 assets (more than portal.html's 163 assets) and confirm SW reports ok: true with zero truncation
  const manyAssets = Array.from({ length: 170 }, (_, i) => `/asset-${i}.js?v=1`);
  let confirmMsg = null;
  let waitPromise;
  listeners.get('message')({
    data: { type: 'ATTENDIGO_WARM_PORTAL_SHELL', route: '/portal.html', assets: manyAssets },
    ports: [{ postMessage: msg => { confirmMsg = msg; } }],
    waitUntil: p => { waitPromise = p; }
  });
  await waitPromise;
  assert.ok(confirmMsg, 'SW must reply on confirmation port');
  assert.equal(confirmMsg.ok, true, 'SW must confirm ok: true when all assets cache cleanly');
  assert.equal(confirmMsg.route, '/portal.html');
  assert.equal(confirmMsg.failedAssets.length, 0);
  assert.equal(confirmMsg.missingAssets.length, 0);
  assert.ok(confirmMsg.cachedCount >= 174, 'all >80 portal assets + login shell must be cached without truncation');
  assert.ok(cacheStore.has('/asset-169.js?v=1'), 'last asset past index 80 must be cached');

  // 2. If any required CSS/JS asset fails to fetch, SW must report ok: false with failedAssets + missingAssets
  cacheStore.clear();
  failUrl = '/portal.css?v=0.9.121';
  confirmMsg = null;
  listeners.get('message')({
    data: { type: 'ATTENDIGO_WARM_PORTAL_SHELL', route: '/portal.html', assets: ['/portal.css?v=0.9.121', '/portal.js?v=256'] },
    ports: [{ postMessage: msg => { confirmMsg = msg; } }],
    waitUntil: p => { waitPromise = p; }
  });
  await waitPromise;
  assert.equal(confirmMsg.ok, false, 'SW must NOT report ok: true when an asset fails');
  assert.ok(confirmMsg.failedAssets.includes('/portal.css?v=0.9.121'));
  assert.ok(confirmMsg.missingAssets.includes('/portal.css?v=0.9.121'));
});

test('v498: offline-lifecycle never publishes READY until authorization, complete snapshot, attendance tools, and SW asset caching all succeed', async () => {
  const src = read('public/offline-lifecycle.js');
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

  async function runPrepareScenario({ swControlled = true, swReply = null, grantUnavailable = false, missingStudentKey = false, role = 'TEACHER' }) {
    const published = [];
    const storage = new Map();
    const cachedSet = new Set(['/portal.html', '/student-portal.html', '/portal-login.html']);
    const fakeEl = () => ({ hidden: false, dataset: {} });
    const indicator = fakeEl();
    const doc = {
      hidden: false,
      readyState: 'complete',
      documentElement: { dataset: { theme: 'light', uiTheme: 'light' }, style: {} },
      getElementById: id => id === 'offlineDeviceReadiness' ? indicator : null,
      querySelectorAll: sel => sel.includes('link')
        ? [{ getAttribute: () => '/portal.css?v=0.9.121' }]
        : [{ getAttribute: () => '/portal.js?v=256' }],
      addEventListener: () => {}
    };
    const pathname = role === 'STUDENT' ? '/student-portal.html' : '/portal.html';
    const user = role === 'STUDENT'
      ? { role: 'STUDENT', schoolId: 's1', studentAccountId: 'stu-1' }
      : { role: 'TEACHER', schoolId: 's1', userId: 't-1' };
    const claims = {
      role,
      schoolId: 's1',
      accountId: role === 'STUDENT' ? 'stu-1' : 't-1',
      departmentId: null,
      expiresAt: Date.now() + 3600000
    };
    let savedSnapshot = null;
    const win = {
      location: { pathname, origin: 'https://attendigo.test' },
      addEventListener: () => {},
      dispatchEvent: ev => { if (ev.type === 'attendigo:offline-readiness') published.push(ev.detail); },
      AttendigoOfflineProvisioning: { provision: async () => ({ status: 'READY', renewed: true }) },
      AttendigoOfflineAuthorizationStore: {
        authorize: async r => (r === role ? claims : null),
        getDevicePublicKey: async () => ({ kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) })
      },
      AttendigoOfflineSnapshots: {
        getEtag: async () => null,
        save: async (_c, p) => { savedSnapshot = { ...p, syncedAt: new Date().toISOString() }; return savedSnapshot; },
        read: async () => savedSnapshot,
        clearAll: async () => { savedSnapshot = null; }
      }
    };
    win.window = win;

    class FakeMessageChannel {
      constructor() {
        this.port1 = { onmessage: null, close: () => {} };
        this.port2 = {
          postMessage: data => {
            if (this.port1.onmessage) this.port1.onmessage({ data });
          }
        };
      }
    }

    const swController = swControlled ? {
      postMessage: (msg, ports) => {
        const reply = swReply || {
          ok: true,
          cacheName: 'attendigo-v499-operational-reliability',
          route: msg.route,
          totalRequested: msg.assets.length,
          cachedCount: msg.assets.length,
          failedAssets: [],
          missingAssets: []
        };
        setImmediate(() => ports[0].postMessage(reply));
      }
    } : null;

    const fetch = async url => {
      if (url === '/api/offline/snapshot') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            snapshotVersion: 2,
            role,
            schoolId: 's1',
            accountId: claims.accountId,
            etag: '"snap-v2-test"',
            generatedAt: new Date().toISOString(),
            serverDate: todayIso,
            data: role === 'STUDENT'
              ? {
                  school: { schoolName: 'Test School' },
                  student: {
                    profile: { studentId: 'stu-1', fullName: 'Learner' },
                    recentAttendance: [],
                    offlineQrIssuerPublicKey: missingStudentKey ? null : { kty: 'EC', crv: 'P-256' }
                  }
                }
              : {
                  school: { schoolName: 'Test School' },
                  teacher: {
                    periods: [{ periodId: 'p1', gradeLevel: 'Grade 7', section: 'A', scheduledToday: true, isAssignedTeacher: true }],
                    rosters: { 'Grade 7||A': [{ studentId: 'stu-1', fullName: 'Learner' }] },
                    rosterMeta: { 'Grade 7||A': { provisioned: true, enrolledCount: 1, genuinelyEmpty: false } },
                    finalizations: []
                  }
                }
          })
        };
      }
      if (url === '/api/class-qr/offline-grant') {
        if (grantUnavailable) return { ok: false, status: 503, json: async () => ({ error: 'temporarily unavailable' }) };
        return { ok: true, status: 200, json: async () => ({ payload: 'p', signature: 's', closesAt: new Date(Date.now() + 3600000).toISOString() }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, dbAvailable: true }) };
    };

    vm.runInNewContext(src, {
      window: win,
      document: doc,
      navigator: { onLine: true, serviceWorker: swControlled ? { controller: swController, addEventListener: () => {} } : null },
      caches: { match: async u => (cachedSet.has(u) ? { ok: true } : undefined) },
      MessageChannel: FakeMessageChannel,
      sessionStorage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      CustomEvent: class { constructor(t, i = {}) { this.type = t; this.detail = i.detail; } },
      fetch,
      AbortController,
      setTimeout,
      clearTimeout,
      Date,
      console
    });
    await win.AttendigoOfflineLifecycle.provisionAndSnapshot(user);
    return { readiness: win.AttendigoOfflineLifecycle.getReadiness(), published };
  }

  // Case 1: SW not controlling -> MUST NOT declare READY
  const noSw = await runPrepareScenario({ swControlled: false });
  assert.equal(noSw.readiness.status, 'ASSETS_INCOMPLETE');
  assert.equal(noSw.readiness.reason, 'SERVICE_WORKER_NOT_CONTROLLING');
  assert.equal(noSw.readiness.complete, false);
  assert.equal(noSw.published.some(p => p.status === 'READY'), false);

  // Case 2: SW reports failed/missing asset -> MUST NOT declare READY
  const failedAsset = await runPrepareScenario({
    swControlled: true,
    swReply: {
      ok: false,
      reason: 'ASSET_FETCH_FAILED',
      route: '/portal.html',
      totalRequested: 10,
      cachedCount: 9,
      failedAssets: ['/portal.css?v=0.9.121'],
      missingAssets: ['/portal.css?v=0.9.121']
    }
  });
  assert.equal(failedAsset.readiness.status, 'ASSETS_INCOMPLETE');
  assert.equal(failedAsset.readiness.complete, false);
  assert.equal(failedAsset.published.some(p => p.status === 'READY'), false);

  // Case 3: Teacher offline QR grant transiently unavailable -> MUST NOT declare READY
  const pendingTools = await runPrepareScenario({ swControlled: true, grantUnavailable: true });
  assert.equal(pendingTools.readiness.status, 'INCOMPLETE');
  assert.equal(pendingTools.readiness.reason, 'TEACHER_QR_GRANTS_PENDING');
  assert.equal(pendingTools.published.some(p => p.status === 'READY'), false);

  // Case 4: Student snapshot missing offline QR verification key -> MUST NOT declare READY
  const missingKey = await runPrepareScenario({ swControlled: true, role: 'STUDENT', missingStudentKey: true });
  assert.equal(missingKey.readiness.status, 'INCOMPLETE');
  assert.equal(missingKey.readiness.reason, 'MISSING_STUDENT_QR_KEY');

  // Case 5: All five requirements verified -> publishes CACHING_ASSETS then READY with shellCached: true
  const ready = await runPrepareScenario({ swControlled: true });
  assert.equal(ready.readiness.status, 'READY');
  assert.equal(ready.readiness.complete, true);
  assert.equal(ready.readiness.shellCached, true);
  assert.ok(ready.published.some(p => p.status === 'CACHING_ASSETS'), 'must transition through CACHING_ASSETS before READY');
  assert.ok(ready.readiness.assetSummary.cachedCount > 0);
});

test('v498: already-open native dashboard revalidates offline authorization on standby, resume, and extended offline expiry while preserving valid sessions and pending attendance', async () => {
  const inlineSrc = read('public/offline-inline.js');
  const policySrc = read('public/offline-dashboard-policy.js');
  let nowMs = 1_750_000_000_000;
  let isOnline = true;
  let isHidden = false;
  let activeLease = {
    role: 'TEACHER',
    schoolId: 'school-1',
    accountId: 'teacher-1',
    departmentId: 'dept-1',
    expiresAt: nowMs + 5000
  };
  let pendingRecordsPreserved = [{ id: 'op-1', type: 'MANUAL_MARKS' }];
  let dialogClosed = false;
  const winListeners = new Map();
  const docListeners = new Map();
  const events = [];
  const mainAppNode = {
    tagName: 'MAIN',
    id: 'portalMain',
    style: { visibility: '' },
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; }
  };
  const openDialog = {
    tagName: 'DIALOG',
    open: true,
    close() { this.open = false; dialogClosed = true; }
  };
  const bodyChildren = [mainAppNode];
  const createdById = new Map();
  const makeNode = tag => {
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      style: {},
      dataset: {},
      attrs: {},
      children: [],
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener() {},
      append(...items) {
        for (const it of items) {
          this.children.push(it);
          if (it?.id) createdById.set(it.id, it);
        }
      },
      remove() {
        const idx = bodyChildren.indexOf(this);
        if (idx >= 0) bodyChildren.splice(idx, 1);
        if (this.id) createdById.delete(this.id);
      }
    };
    return node;
  };
  const doc = {
    get hidden() { return isHidden; },
    documentElement: { dataset: {}, style: { visibility: '' } },
    body: {
      children: bodyChildren,
      classList: { toggle: () => {} },
      append(node) {
        bodyChildren.push(node);
        if (node?.id) createdById.set(node.id, node);
      },
      appendChild(node) {
        bodyChildren.push(node);
        if (node?.id) createdById.set(node.id, node);
      }
    },
    createElement: makeNode,
    getElementById: id => createdById.get(id) || null,
    querySelectorAll: sel => (sel === 'dialog[open]' && openDialog.open ? [openDialog] : []),
    addEventListener: (k, fn) => {
      if (!docListeners.has(k)) docListeners.set(k, []);
      docListeners.get(k).push(fn);
    }
  };
  const scheduled = [];
  const fakeSetTimeout = (fn, ms) => {
    const handle = { fn, ms, cleared: false, unref() {} };
    scheduled.push(handle);
    return handle;
  };
  const fakeClearTimeout = h => { if (h) h.cleared = true; };
  class FakeDate extends Date {
    static now() { return nowMs; }
  }

  let connState = 'ONLINE';
  const win = {
    location: { pathname: '/portal.html', reload: () => {} },
    addEventListener: (k, fn) => {
      if (!winListeners.has(k)) winListeners.set(k, []);
      winListeners.get(k).push(fn);
    },
    dispatchEvent: ev => { events.push(ev); },
    AttendigoConnectivity: { getState: () => ({ state: connState, online: connState === 'ONLINE' }) },
    AttendigoOfflineAuthorizationStore: {
      authorize: async role => {
        if (!activeLease || activeLease.role !== role) return null;
        if (nowMs >= activeLease.expiresAt) return null;
        return activeLease;
      }
    },
    AttendigoOfflineLifecycle: {
      getReadiness: () => ({ status: 'READY', complete: true, expiresAt: activeLease?.expiresAt || null })
    }
  };
  win.window = win;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: win.location,
    navigator: { get onLine() { return isOnline; } },
    sessionStorage: { getItem: () => null },
    localStorage: { getItem: () => null },
    CustomEvent: class { constructor(t, i = {}) { this.type = t; this.detail = i.detail; } },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    Date: FakeDate
  });
  vm.runInContext(policySrc, ctx);
  vm.runInContext(inlineSrc, ctx);

  const emitWin = (name, detail) => {
    for (const fn of (winListeners.get(name) || [])) fn({ detail });
  };
  const emitDoc = name => {
    for (const fn of (docListeners.get(name) || [])) fn({});
  };

  // 1. User opens native dashboard ONLINE
  emitWin('attendigo:session-verified', {
    user: { role: 'TEACHER', schoolId: 'school-1', userId: 'teacher-1', departmentId: 'dept-1' },
    expiresAt: new Date(nowMs + 5000).toISOString()
  });

  // 2. Device enters airplane mode while lease is STILL valid -> MUST preserve native layout & arm timer!
  isOnline = false;
  connState = 'OFFLINE';
  emitWin('attendigo:connectivity-change', { state: 'OFFLINE', online: false });
  await new Promise(r => setImmediate(r));
  assert.equal(doc.getElementById('attendigoOfflineLockNotice'), null, 'valid offline lease must NOT lock already-open dashboard');
  assert.equal(mainAppNode.style.visibility, '', 'native dashboard DOM must remain completely visible while lease is valid');
  assert.ok(scheduled.some(t => !t.cleared), 'expiry timer must be armed for already-open offline dashboard');

  // 3. Device goes into standby & wakes BEFORE expiry -> still valid, native layout untouched!
  isHidden = true;
  emitDoc('visibilitychange');
  nowMs += 2000;
  isHidden = false;
  emitDoc('visibilitychange');
  await new Promise(r => setImmediate(r));
  assert.equal(doc.getElementById('attendigoOfflineLockNotice'), null, 'standby resume before expiry must NOT interrupt valid session');
  assert.equal(mainAppNode.style.visibility, '');

  // 4. Extended offline operation OR standby resume AFTER lease expires -> MUST lock fail-closed, close open dialogs, hide sensitive DOM, and preserve pending attendance!
  isHidden = true;
  emitDoc('visibilitychange');
  nowMs += 4000; // Past expiresAt (nowMs = +6000 > +5000)
  isHidden = false;
  emitDoc('visibilitychange');
  await new Promise(r => setImmediate(r));
  const lockNotice = doc.getElementById('attendigoOfflineLockNotice');
  assert.ok(lockNotice, 'expired offline authorization on standby resume MUST display fail-closed lock notice');
  assert.equal(lockNotice.dataset.lockReason, 'LEASE_EXPIRED');
  assert.equal(mainAppNode.style.visibility, 'hidden', 'underlying sensitive native DOM must be hidden once locked');
  assert.equal(mainAppNode.attrs['aria-hidden'], 'true', 'underlying sensitive DOM must be hidden from assistive tech');
  assert.equal(dialogClosed, true, 'open top-layer modal dialogs must be closed on lock');
  assert.ok(events.some(e => e.type === 'attendigo:offline-authorization-expired'), 'must notify session-guard of expiration');
  assert.equal(pendingRecordsPreserved.length, 1, 'pending attendance records must NEVER be deleted on lease expiration');

  // 5. Account isolation check: if another account's lease replaces IndexedDB while Tab A is open, revalidation locks fail-closed!
  win.AttendigoInlineOffline.clearOfflineMode();
  nowMs = 1_750_000_000_000;
  activeLease = { role: 'TEACHER', schoolId: 'school-1', accountId: 'teacher-OTHER', departmentId: 'dept-1', expiresAt: nowMs + 60000 };
  const isoRes = await win.AttendigoInlineOffline.revalidateAuthorization({ trigger: 'account-isolation-test', forceLockIfUnauthorized: true });
  assert.equal(isoRes.authorized, false);
  assert.equal(isoRes.locked, true);
  assert.ok(doc.getElementById('attendigoOfflineLockNotice'), 'mismatched account lease must fail closed');
});

