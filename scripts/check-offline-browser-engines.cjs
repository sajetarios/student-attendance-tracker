'use strict';
// Real Chromium + WebKit offline-first regression suite verifying:
// - Real Web Crypto non-extractable ECDSA P-256 + AES-GCM-256 IndexedDB persistence
// - True cold tab close & reopen (empty sessionStorage) at canonical /portal.html
// - Interrupted IndexedDB transaction recovery (WebKit AbortError simulation)
// - Accurate pending counts (0 -> 1 -> 2 waiting) surviving browser tab closure & cold reopen
// - Genuine permanent storage errors (QuotaExceededError) are accurately reported, NOT suppressed
// - Reconnection synchronizes queued MANUAL_MARKS + REGISTER_SIGNOFF in order with zero duplicates/loss
// - Zero false "Device storage unavailable" pill, zero "Grade Grade" duplication
// - Unified light theme + school adaptive palette under OS dark mode across 320/390/768/1440px
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { issueOfflineLease, offlineAuthorizationContext } = require('../offline-authorization-lease');

let playwright;
try { playwright = require('playwright'); }
catch { playwright = require('/tmp/pw/node_modules/playwright-core'); }

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json'
};

function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

async function startOfflineTestServer() {
  const state = {
    online: false,
    user: null,
    marksSaved: [],
    manualSyncCalls: 0,
    finalizationCalls: 0,
    finalized: false
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    if (pathname === '/api/offline/reachability') {
      if (!state.online) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, dbAvailable: false }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, dbAvailable: true, offlineSigningConfigured: true }));
      return;
    }
    if (pathname === '/api/auth/me') {
      if (!state.online || !state.user) { res.writeHead(401); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ user: state.user }));
      return;
    }
    if (pathname === '/api/manual-attendance/sync' && req.method === 'POST') {
      const body = await readBody(req);
      state.manualSyncCalls += 1;
      state.marksSaved = Array.isArray(body.marks) ? body.marks : [];
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ saved: state.marksSaved.length }));
      return;
    }
    if (pathname === '/api/manual-attendance' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ marks: state.marksSaved }));
      return;
    }
    if (pathname === '/api/manual-attendance/finalization' && req.method === 'POST') {
      const body = await readBody(req);
      state.finalizationCalls += 1;
      state.finalized = body.action === 'FINALIZE';
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ finalized: state.finalized }));
      return;
    }
    const target = pathname === '/portal.html' ? '/offline-dashboard.html' : pathname;
    const safePath = path.normalize(target).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC_DIR, safePath);
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const ext = path.extname(full);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.on('error', reject);
  });
  return { server, state, origin: `http://localhost:${server.address().port}` };
}

async function runEngine(engineName, origin, state) {
  let browser;
  if (engineName === 'chromium') {
    const opts = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
    if (process.env.CI !== 'true' && fs.existsSync('/usr/bin/google-chrome')) opts.executablePath = '/usr/bin/google-chrome';
    browser = await playwright.chromium.launch(opts);
  } else {
    browser = await playwright.webkit.launch({ headless: true });
  }
  try {
    const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const now = Date.now();
    const user = { role: 'TEACHER', schoolId: 'sch-wb-' + engineName, userId: 'teacher-wb-' + engineName, departmentId: null, displayName: 'WebKit Teacher' };
    state.online = false;
    state.user = user;
    state.marksSaved = [];
    state.manualSyncCalls = 0;
    state.finalizationCalls = 0;
    state.finalized = false;

    const leaseInput = { user, sessionId: 'sess-wb-' + engineName, expiresAt: new Date(now + 3600000).toISOString(), privateKey, now };
    const authCtx = offlineAuthorizationContext(leaseInput);

    // Emulate OS dark mode (e.g., iOS Dark Mode) to verify unified light Attendigo theme + school palette
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    try {
      // Phase 1: Provision real Web Crypto lease & encrypted snapshot inside IndexedDB
      const setupPage = await context.newPage();
      await setupPage.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      const { generation, devicePublicKey } = await setupPage.evaluate(async ctx => {
        return await window.AttendigoOfflineAuthorizationStore.begin('TEACHER', ctx);
      }, authCtx);
      const lease = issueOfflineLease({ ...leaseInput, devicePublicKey });
      await setupPage.evaluate(async ({ gen, l, ctx, nowIso }) => {
        const ok = await window.AttendigoOfflineAuthorizationStore.complete('TEACHER', gen, l, ctx);
        if (!ok) throw new Error('Failed to complete authorization');
        const claims = await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
        if (!claims) throw new Error('Failed to authorize TEACHER');
        await window.AttendigoOfflineSnapshots.save(claims, {
          etag: '"etag-wb-1"',
          generatedAt: nowIso,
          serverDate: nowIso.slice(0, 10),
          data: {
            school: { schoolName: 'WebKit Verification High', brandColor: '#0f5f7a' },
            serverDate: nowIso.slice(0, 10),
            uiPreferences: { themePreference: 'light', resolvedTheme: 'light', brandColor: '#0f5f7a' },
            teacher: {
              periods: [{
                periodId: '11111111-1111-4111-8111-111111111111',
                gradeLevel: 'Grade 7',
                section: 'B',
                subjectName: 'Mathematics',
                startTime: '00:01',
                endTime: '23:59',
                scheduledToday: true,
                isAssignedTeacher: true
              }],
              rosters: { 'Grade 7||B': [{ studentId: 'stu-1', fullName: 'Sample Learner' }] },
              todayMarks: [],
              finalizations: [],
              offlineQrGrants: {},
              offlineQrGrantStatus: {
                '11111111-1111-4111-8111-111111111111': {
                  status: 'WINDOW_ENDED',
                  message: 'The scheduled class QR window has already ended.'
                }
              }
            }
          }
        });
      }, { gen: generation, l: lease, ctx: authCtx, nowIso: new Date(now).toISOString() });
      await setupPage.close();

      // Phase 2: Cold reopen with transient WebKit IDB AbortError recovery + durable multi-transaction writes (0 -> 1 -> 2 waiting)
      const coldPage = await context.newPage();
      await coldPage.addInitScript(() => {
        const origOpen = indexedDB.open.bind(indexedDB);
        let flakyOutboxOpens = 0;
        indexedDB.open = function (name, version) {
          if (name === 'attendigo-device-attendance-v1' && flakyOutboxOpens < 2) {
            flakyOutboxOpens += 1;
            const fake = {};
            setTimeout(() => {
              fake.error = Object.assign(new Error('Connection to Indexed Database server lost'), { name: 'AbortError' });
              if (typeof fake.onerror === 'function') fake.onerror();
            }, 5);
            return fake;
          }
          return version === undefined ? origOpen(name) : origOpen(name, version);
        };
      });
      await coldPage.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await coldPage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });

      const initialState = await coldPage.evaluate(() => ({
        sessionLen: sessionStorage.length,
        legacyPill: Boolean(document.getElementById('attendigoOfflineStatus')),
        bodyText: document.body.textContent || '',
        syncStrip: document.querySelector('.ow-sync-strip')?.textContent || '',
        uiTheme: document.documentElement.dataset.uiTheme || '',
        apNav: getComputedStyle(document.documentElement).getPropertyValue('--ap-nav').trim().toLowerCase(),
        diag: window.AttendigoOffline?.getDiagnostics?.() || null
      }));
      assert.equal(initialState.sessionLen, 0, engineName + ' cold reopen must start with empty sessionStorage');
      assert.equal(initialState.legacyPill, false, engineName + ' must not mount legacy #attendigoOfflineStatus pill');
      assert.equal(initialState.bodyText.includes('Device storage unavailable'), false, engineName + ' must not show Device storage unavailable');
      assert.equal(initialState.bodyText.includes('Grade Grade'), false, engineName + ' must not duplicate Grade prefix');
      assert.match(initialState.bodyText, /Grade 7 B/, engineName + ' must render clean Grade 7 B label');
      assert.match(initialState.syncStrip, /0 waiting/, engineName + ' initial pending count must be 0 waiting');
      assert.equal(initialState.uiTheme, 'light', engineName + ' must preserve Attendigo light theme under OS dark mode');
      assert.equal(initialState.apNav, '#0f5f7a', engineName + ' must apply school brand_color adaptive palette');
      assert.ok((initialState.diag?.retryRecoveries || 0) >= 1, engineName + ' must recover from interrupted WebKit IDB open');

      // Queue 2 distinct durable offline attendance transactions and verify live counts (0 -> 1 -> 2)
      await coldPage.selectOption('select[aria-label="Attendance status for Sample Learner"]', 'LATE');
      await coldPage.fill('input[aria-label="Note for Sample Learner"]', 'Cold offline note');
      await coldPage.click('#offline-authorized-workspace button:has-text("Save marks to device queue")');
      await coldPage.waitForFunction(() => /1 waiting/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });
      await coldPage.click('#offline-authorized-workspace button:has-text("Queue register finalization intent")');
      await coldPage.waitForFunction(() => /2 waiting/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });
      await coldPage.close();

      // Phase 3: Permanent storage failure MUST be accurately reported (never suppressed or turned into 0 waiting)
      const brokenPage = await context.newPage();
      await brokenPage.addInitScript(() => {
        const origOpen = indexedDB.open.bind(indexedDB);
        indexedDB.open = function (name, version) {
          if (name === 'attendigo-device-attendance-v1') {
            const fake = {};
            setTimeout(() => {
              fake.error = Object.assign(new Error('Persistent quota exceeded'), { name: 'QuotaExceededError' });
              if (typeof fake.onerror === 'function') fake.onerror();
            }, 5);
            return fake;
          }
          return version === undefined ? origOpen(name) : origOpen(name, version);
        };
      });
      await brokenPage.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await brokenPage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });
      const brokenStrip = await brokenPage.locator('.ow-sync-strip').textContent();
      assert.match(brokenStrip, /Device storage could not be verified/, engineName + ' must accurately report permanent storage errors');
      assert.match(brokenStrip, /QuotaExceededError/, engineName + ' must include non-sensitive storage error name');
      await brokenPage.click('.ow-nav-btn[data-view="diagnostics"]');
      const brokenDiag = await brokenPage.locator('[aria-label="Offline provisioning and storage diagnostics"]').textContent();
      assert.match(brokenDiag, /QuotaExceededError/, engineName + ' diagnostics must report permanent storage error');
      await brokenPage.close();

      // Phase 4: Cold reopen with healthy storage confirms both records survived + responsive 320-1440px + reconnect sync without duplication/loss
      const reopenPage = await context.newPage();
      await reopenPage.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await reopenPage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });
      const stripAfterReopen = await reopenPage.locator('.ow-sync-strip').textContent();
      assert.match(stripAfterReopen, /2 waiting/, engineName + ' both durable queued transactions must survive cold tab reopen');

      for (const width of [320, 390, 768, 1440]) {
        await reopenPage.setViewportSize({ width, height: 844 });
        const overflow = await reopenPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.equal(overflow, false, `${engineName} offline dashboard overflow at ${width}px`);
      }

      // Simulate reconnection & run sync twice to confirm zero duplication and zero data loss
      state.online = true;
      const syncResult = await reopenPage.evaluate(async u => {
        sessionStorage.setItem('schoolAttendance.user', JSON.stringify(u));
        const r1 = await window.AttendigoOffline.sync();
        const r2 = await window.AttendigoOffline.sync();
        const snap = await window.AttendigoOffline.snapshot();
        return { r1Count: Object.keys(r1.confirmations || {}).length, r2Count: Object.keys(r2.confirmations || {}).length, snap };
      }, user);
      assert.equal(syncResult.r1Count, 2, engineName + ' first reconnect sync must confirm both queued operations');
      assert.equal(syncResult.r2Count, 0, engineName + ' second sync must send zero duplicate operations');
      assert.equal(syncResult.snap.waiting, 0);
      assert.equal(syncResult.snap.confirmedCount, 2);
      assert.equal(state.manualSyncCalls, 1, engineName + ' must upload MANUAL_MARKS exactly once');
      assert.equal(state.finalizationCalls, 1, engineName + ' must upload REGISTER_SIGNOFF exactly once');
      assert.equal(state.marksSaved.length, 1);
      assert.equal(state.marksSaved[0].status, 'LATE');
      assert.equal(state.marksSaved[0].note, 'Cold offline note');
      assert.equal(state.finalized, true);
      await reopenPage.close();
    } finally {
      await context.close();
    }
    console.log(JSON.stringify({
      engine: engineName,
      status: 'PASS',
      coldReopen: true,
      interruptedIdbRecovered: true,
      permanentStorageErrorReported: true,
      durablePersistence: true,
      reconnectSyncZeroDuplicates: true,
      noFalseStorageError: true,
      noGradeDuplication: true,
      unifiedPaletteLightDefault: true
    }));
  } finally {
    await browser.close();
  }
}

async function main() {
  const { server, state, origin } = await startOfflineTestServer();
  const engines = process.env.OFFLINE_ENGINES
    ? process.env.OFFLINE_ENGINES.split(',').map(s => s.trim()).filter(Boolean)
    : ['chromium', 'webkit'];
  try {
    for (const engine of engines) {
      await runEngine(engine, origin, state);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
