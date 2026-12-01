'use strict';
// Real-browser Chromium AND WebKit E2E test verifying Offline-First Teacher Lunch QR Attendance
// across Connectivity Scenarios (1–10) and Device, Persistence, Browser/PWA, Multi-Tab,
// Storage Eviction, Account Switching and Cold Presenter Launch Scenarios (11–23).
// Runs against real server.js + live PostgreSQL 16 (school_attendance_test) + real Service Worker
// (attendigo-v513-offline-lunch-private-review) + real Web Crypto ECDSA P-256 + real AES-GCM IndexedDB.
// NOTE: Uses Playwright desktop/mobile viewport & user-agent emulation (not physical phones).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const { Pool } = require('pg');
const { hashPassword } = require('../auth-security');
const { manilaDate } = require('../staff-lunch-routes');

let playwright;
try { playwright = require('playwright'); }
catch { playwright = require('/tmp/pw/node_modules/playwright-core'); }

const EXPECTED_SW_RELEASE = 'attendigo-v513-offline-lunch-private-review';

function fmtHHMM(totalMin) {
  const m = Math.max(0, Math.min(1439, Math.floor(totalMin)));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

function dynamicValidHoursForNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const hh = Number(parts.find(x => x.type === 'hour').value);
  const mm = Number(parts.find(x => x.type === 'minute').value);
  const mid = Math.max(65, Math.min(1375, hh * 60 + mm));
  return {
    AM_IN: fmtHHMM(mid - 60),
    AM_OUT: fmtHHMM(mid - 15),
    PM_IN: fmtHHMM(mid + 30),
    PM_OUT: fmtHHMM(mid + 55)
  };
}

async function waitForServer(origin) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(origin + '/api/offline/reachability');
      if (r.ok) {
        const j = await r.json();
        assert.equal(j.offlineSigningConfigured, true, 'reachability probe must confirm signing key configured');
        return;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw Error('Local test server failed to start');
}

async function main() {
  assert.equal(process.env.CI, 'true', 'Set CI=true to run browser E2E');
  const url = process.env.DATABASE_URL;
  assert.ok(url && new URL(url).pathname === '/school_attendance_test' && ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
    'Refusing browser E2E outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signingKeyB64 = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const engineName = process.env.PLAYWRIGHT_BROWSER === 'webkit' ? 'webkit' : 'chromium';
  const useTls = engineName === 'webkit';
  const port = 39800 + Math.floor(Math.random() * 400);
  const origin = `${useTls ? 'https' : 'http'}://localhost:${port}`;
  const appPort = port + 500;
  const pool = new Pool({ connectionString: url, max: 10 });

  const tag = crypto.randomBytes(4).toString('hex');
  const schoolCode = 'PWLQR_' + tag.toUpperCase();
  const password = 'OfflineLunch!Password123';
  const passwordHash = await hashPassword(password);
  const today = manilaDate();
  const hours = dynamicValidHoursForNow();

  // Seed isolated synthetic school with campus, department, presenter, and claimant teachers
  const schoolId = (await pool.query(
    "INSERT INTO schools(school_code, school_name, brand_color) VALUES($1,$2,'#0f5f7a') RETURNING school_id",
    [schoolCode, 'Playwright Lunch QR High School']
  )).rows[0].school_id;
  const deptId = (await pool.query(
    'INSERT INTO school_departments(school_id, department_code, department_name, active) VALUES($1,$2,$3,TRUE) RETURNING department_id',
    [schoolId, 'SCI', 'Science Department']
  )).rows[0].department_id;

  const mkStaff = async (role, uname, displayName) => {
    const userId = (await pool.query(
      `INSERT INTO school_users(school_id, department_id, username, display_name, password_hash, role, active, must_change_password, teacher_designations)
       VALUES($1,$2,$3,$4,$5,$6,TRUE,FALSE,CASE WHEN $6='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END)
       RETURNING user_id`,
      [schoolId, deptId, uname + '_' + tag, displayName, passwordHash, role]
    )).rows[0].user_id;
    return { userId, username: uname + '_' + tag, displayName, role };
  };

  const principal = await mkStaff('PRINCIPAL', 'pwl_prin', 'Principal Demo');
  const admin = await mkStaff('SCHOOL_ADMIN', 'pwl_adm', 'Admin Demo');
  const deptHead = await mkStaff('DEPARTMENT_HEAD', 'pwl_dh', 'Dept Head Science');
  const presenter = await mkStaff('TEACHER', 'pwl_pres', 'Presenter Teacher');
  // Dedicated teachers for each independent connectivity & persistence scenario
  const tOnline = await mkStaff('TEACHER', 'pwl_t1', 'Teacher Online');
  const tOffScan = await mkStaff('TEACHER', 'pwl_t2', 'Teacher OfflineScan');
  const tPresOff = await mkStaff('TEACHER', 'pwl_t3', 'Teacher PresOffline');
  const tBothOff = await mkStaff('TEACHER', 'pwl_t4', 'Teacher BothOffline');
  const tDropScan = await mkStaff('TEACHER', 'pwl_t6', 'Teacher DropAfterScan');
  const tDropConf = await mkStaff('TEACHER', 'pwl_t7', 'Teacher DropConfirm');
  const tDropSync = await mkStaff('TEACHER', 'pwl_t8', 'Teacher DropSync');
  const tOutage = await mkStaff('TEACHER', 'pwl_t10', 'Teacher Outage503');
  const tMultiTab = await mkStaff('TEACHER', 'pwl_t15', 'Teacher MultiTab');
  const tSwitchA = await mkStaff('TEACHER', 'pwl_t22a', 'Teacher Switch A');
  const tSwitchB = await mkStaff('TEACHER', 'pwl_t22b', 'Teacher Switch B');

  // Form 48 defaults valid right now
  await pool.query(
    `INSERT INTO staff_form48_school_defaults(school_id, workdays, regular_hours, saturday_hours, updated_by_user_id)
     VALUES($1, ARRAY[0,1,2,3,4,5,6], $2::jsonb, $2::jsonb, $3)`,
    [schoolId, JSON.stringify(hours), admin.userId]
  );

  // Trusted campus + approved Science department point
  const campusLat = 6.9551, campusLng = 126.2166;
  const campusId = (await pool.query(
    `INSERT INTO staff_lunch_campuses(school_id, name, latitude, longitude, radius_meters, evidence_reference, authorized_by, active)
     VALUES($1,'Playwright Campus',$2,$3,500,'Principal Approval PW',$4,TRUE) RETURNING campus_id`,
    [schoolId, campusLat, campusLng, principal.userId]
  )).rows[0].campus_id;
  const deptPoint = { latitude: campusLat, longitude: campusLng, radiusMeters: 120, campusId, approvedAt: new Date().toISOString() };
  await pool.query("INSERT INTO school_settings(school_id, setting_key, setting_value) VALUES($1,$2,$3::jsonb)",
    [schoolId, 'staff_lunch_geo_' + deptId, JSON.stringify(deptPoint)]);
  await pool.query("INSERT INTO school_settings(school_id, setting_key, setting_value) VALUES($1,$2,$3::jsonb)",
    [schoolId, 'staff_lunch_config_' + deptId, JSON.stringify({ enabled: true, windows: null })]);

  // Assign presenter for BOTH AM_OUT and PM_IN today
  for (const slot of ['AM_OUT', 'PM_IN']) {
    await pool.query(
      `INSERT INTO staff_lunch_presenter_assignments(school_id, presenter_user_id, school_date, dtr_slot, assigned_by_user_id, department_id)
       VALUES($1,$2,$3::date,$4,$5,$6)`,
      [schoolId, presenter.userId, today, slot, deptHead.userId, deptId]
    );
  }

  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(appPort),
      DATABASE_URL: url,
      ATTENDIGO_OFFLINE_SIGNING_KEY: signingKeyB64,
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverStderr = '';
  serverProc.stderr.on('data', c => { serverStderr += c.toString(); });
  serverProc.stdout.resume();

  let tlsDir = null;
  let proxyOptions = null;
  if (useTls) {
    tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendigo-pwlqr-tls-'));
    const keyPath = path.join(tlsDir, 'key.pem');
    const certPath = path.join(tlsDir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
      '-days', '1', '-nodes', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'
    ], { stdio: 'ignore' });
    proxyOptions = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }

  // Per-client / global proxy fault toggles
  let fault = {
    offline: false,
    abortChallenge: false,
    abortConfirm: false,
    abortConfirmCount: 0,
    abortSyncOnce: false,
    server503: false
  };

  const handleProxy = (req, res) => {
    const pathname = new URL(req.url, origin).pathname;
    if (fault.offline) {
      if (useTls) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close' });
        res.end('{"ok":false,"dbAvailable":false,"offline":true}');
      } else {
        req.socket.destroy();
      }
      return;
    }
    if (fault.abortChallenge && pathname === '/api/staff-attendance/lunch/challenges') {
      if (useTls) { res.writeHead(503, { 'Connection': 'close' }); res.end(); }
      else req.socket.destroy();
      return;
    }
    if (fault.abortConfirm && (pathname === '/api/staff-attendance/lunch/redeem' || pathname === '/api/staff-attendance/lunch/offline-redeem')) {
      fault.abortConfirmCount += 1;
      if (useTls) { res.writeHead(503, { 'Connection': 'close' }); res.end(); }
      else req.socket.destroy();
      return;
    }
    if (fault.abortSyncOnce && pathname === '/api/staff-attendance/lunch/offline-redeem') {
      fault.abortSyncOnce = false;
      if (useTls) { res.writeHead(503, { 'Connection': 'close' }); res.end(); }
      else req.socket.destroy();
      return;
    }
    if (fault.server503 && ['/api/offline/reachability', '/api/staff-attendance/lunch/offline-redeem', '/api/staff-attendance/lunch/redeem'].includes(pathname)) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end('{"ok":false,"dbAvailable":false,"error":"Server temporarily unavailable"}');
      return;
    }
    const headers = useTls ? { ...req.headers, 'x-forwarded-proto': 'https' } : req.headers;
    const upstream = http.request({ hostname: '127.0.0.1', port: appPort, path: req.url, method: req.method, headers }, r => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  };

  const proxy = useTls ? https.createServer(proxyOptions, handleProxy) : http.createServer(handleProxy);
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(port, resolve); });

  const results = [];
  const record = (id, title, details = {}) => results.push({ id, title, engine: engineName, status: 'PASS', ...details });

  let browser;
  try {
    await waitForServer(`http://127.0.0.1:${appPort}`);
    browser = await playwright[engineName].launch({ headless: true });

    // Helper: create browser context with synthetic campus GPS & optional mobile/PWA profile
    async function makeContext({ viewport = { width: 1280, height: 900 }, userAgent, isMobile, hasTouch, pwaStandalone = false } = {}) {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport,
        ...(userAgent ? { userAgent } : {}),
        ...(typeof hasTouch === 'boolean' ? { hasTouch } : {}),
        ...(engineName === 'chromium' && typeof isMobile === 'boolean' ? { isMobile } : {}),
        geolocation: { latitude: campusLat, longitude: campusLng, accuracy: 10 },
        permissions: engineName === 'chromium' ? ['geolocation'] : []
      });
      await ctx.addInitScript(({ lat, lng, standalone }) => {
        // Deterministic geolocation stub for both Chromium and WebKit (WebKit headless lacks native geolocation grants)
        const geo = {
          getCurrentPosition(success) {
            setTimeout(() => success({
              coords: { latitude: lat, longitude: lng, accuracy: 10, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
              timestamp: Date.now()
            }), 25);
          },
          watchPosition(success) {
            const ids = [];
            ids.push(setTimeout(() => success({
              coords: { latitude: lat, longitude: lng, accuracy: 10 },
              timestamp: Date.now()
            }), 25));
            ids.push(setTimeout(() => success({
              coords: { latitude: lat, longitude: lng, accuracy: 9 },
              timestamp: Date.now()
            }), 580));
            return ids;
          },
          clearWatch(ids) { if (Array.isArray(ids)) ids.forEach(clearTimeout); else clearTimeout(ids); }
        };
        try { Object.defineProperty(navigator, 'geolocation', { configurable: true, get: () => geo }); } catch {}
        if (standalone) {
          const origMatchMedia = window.matchMedia?.bind(window);
          window.matchMedia = (q) => {
            if (String(q).includes('display-mode: standalone')) {
              return { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
            }
            return origMatchMedia ? origMatchMedia(q) : { matches: false, media: q };
          };
          try { Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true }); } catch {}
        }
      }, { lat: campusLat, lng: campusLng, standalone: pwaStandalone });
      return ctx;
    }

    async function signInTeacher(page, user) {
      await page.goto(origin + '/portal-login.html', { waitUntil: 'commit', timeout: 30000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 30000 });
      await page.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 15000 });
      await page.fill('#schoolCode', schoolCode);
      await page.fill('#username', user.username);
      await page.fill('#password', password);
      await Promise.all([
        page.waitForURL(u => u.pathname === '/portal.html', { timeout: 20000 }),
        page.click('#signInButton')
      ]);
      await page.waitForSelector('#connectionStatus', { timeout: 20000 });
      // Ensure versioned SW controls the page so offline reloads work cleanly
      await page.evaluate(async () => {
        if ('serviceWorker' in navigator) {
          await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
          await navigator.serviceWorker.ready;
        }
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#connectionStatus', { timeout: 20000 });
      // Wait for automatic offline lease + snapshot (+ Lunch QR presenter grants if presenter) + versioned SW full shell cache + portal init.
      // Note: poll via page.evaluate(async) rather than page.waitForFunction(async) since waitForFunction treats Promise objects as truthy.
      let ready = false;
      for (let attempt = 0; attempt < 120; attempt++) {
        ready = await page.evaluate(async (expectedSw) => {
          const readiness = window.AttendigoOfflineLifecycle?.getReadiness?.();
          if (readiness?.status !== 'READY' || readiness?.complete !== true || readiness?.shellCached !== true) return false;
          const swOk = Boolean(navigator.serviceWorker?.controller) ||
            (await caches.keys()).includes(expectedSw);
          const cachedPortal = await caches.match('/portal.html');
          const navReady = Boolean(document.getElementById('myGateAttendanceNav') && !document.getElementById('myGateAttendanceNav').hidden);
          const dashReady = Boolean(document.getElementById('dashboardView') && !document.getElementById('dashboardView').hidden);
          if (!swOk || !cachedPortal || !navReady || !dashReady) return false;
          const claims = await window.AttendigoOfflineAuthorizationStore?.authorize?.('TEACHER');
          if (!claims) return false;
          const snap = await window.AttendigoOfflineSnapshots?.read?.(claims);
          if (!snap?.data?.lunchQr?.offlineQrIssuerPublicKey?.x) return false;
          if (snap.data.lunchQr.presenterAssignments?.AM_OUT === true && !snap.data.lunchQr.offlineGrants?.AM_OUT?.payload) return false;
          return true;
        }, EXPECTED_SW_RELEASE).catch(() => false);
        if (ready) break;
        await page.waitForTimeout(250);
      }
      assert.equal(ready, true, `Timed out waiting for offline readiness for ${user.username}`);
    }

    async function setPageOffline(ctx, page, isOffline) {
      if (engineName === 'chromium') {
        await ctx.setOffline(isOffline);
      } else {
        fault.offline = isOffline;
      }
      await page.evaluate(async (off) => {
        try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !off }); } catch {}
        window.dispatchEvent(new Event(off ? 'offline' : 'online'));
        try { await window.AttendigoConnectivity?.probe?.({ trigger: off ? 'e2e-offline' : 'e2e-online' }); } catch {}
      }, isOffline);
      await page.waitForTimeout(350);
    }

    async function openMyGateAttendance(page) {
      await page.waitForSelector('#myGateAttendanceNav:not([hidden])', { state: 'attached', timeout: 15000 });
      await page.evaluate(() => document.getElementById('myGateAttendanceNav')?.click());
      await page.waitForSelector('#myGateAttendanceView:not([hidden])', { timeout: 15000 });
      await page.waitForSelector('#staffLunchScannerCard:not([hidden])', { timeout: 15000 });
      await page.waitForSelector('#staffLunchPasteInput', { state: 'visible', timeout: 15000 });
    }

    async function openLunchPresenterView(page) {
      await page.waitForSelector('#teacherLunchQrNav:not([hidden])', { state: 'attached', timeout: 15000 });
      await page.evaluate(() => document.getElementById('teacherLunchQrNav')?.click());
      await page.waitForSelector('#staffLunchPresenterCard:not([hidden])', { timeout: 15000 });
    }

    async function waitForDbSlot(userId, slot, expectedStatus = 'VERIFIED', timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const r = await pool.query(
          `SELECT event_id, verification_status, source, occurred_at
           FROM staff_attendance_events
           WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND dtr_slot=$4 AND event_kind='DTR_SLOT'`,
          [schoolId, userId, today, slot]
        );
        if (r.rowCount > 0 && r.rows.some(x => x.verification_status === expectedStatus)) {
          return r.rows;
        }
        await new Promise(res => setTimeout(res, 250));
      }
      throw Error(`Timed out waiting for ${slot}=${expectedStatus} in Postgres for user ${userId}`);
    }

    async function scanAndConfirm(page, rawQr, { expectOfflineSave = false } = {}) {
      await page.fill('#staffLunchPasteInput', rawQr);
      await page.click('#staffLunchPasteForm button[type="submit"]');
      try {
        await page.waitForSelector('#staffLunchConfirmCard:not([hidden])', { timeout: 15000 });
      } catch (err) {
        const fb = await page.evaluate(async () => {
          const claims = await window.AttendigoOfflineAuthorizationStore?.authorize?.('TEACHER');
          const snap = claims ? await window.AttendigoOfflineSnapshots?.read?.(claims) : null;
          const rawRows = await new Promise(resolve => {
            const req = indexedDB.open('attendigo-offline-snapshots-v1', 1);
            req.onsuccess = () => {
              const db = req.result;
              try {
                const tx = db.transaction(['snapshots', 'keys'], 'readonly');
                let s = null, k = null;
                tx.objectStore('snapshots').get('TEACHER').onsuccess = e => { s = e.target.result || null; };
                tx.objectStore('keys').get('TEACHER').onsuccess = e => { k = Boolean(e.target.result?.key); };
                tx.oncomplete = () => { db.close(); resolve({ snapMeta: s ? { role: s.role, schoolId: s.schoolId, accountId: s.accountId, departmentId: s.departmentId, epoch: s.epoch, serverDate: s.serverDate } : null, hasKey: k }); };
              } catch (e) { db.close(); resolve({ err: e.message }); }
            };
            req.onerror = () => resolve({ err: 'open failed' });
          });
          return {
            feedback: document.getElementById('staffLunchScannerFeedback')?.textContent?.trim(),
            mode: document.getElementById('staffLunchScannerModePill')?.textContent?.trim(),
            onLine: navigator.onLine,
            readiness: window.AttendigoOfflineLifecycle?.getReadiness?.(),
            lifecycleDiag: window.AttendigoOfflineLifecycle?.getDiagnostics?.(),
            snapDiag: window.AttendigoOfflineSnapshots?.getDiagnostics?.(),
            claims: claims ? { role: claims.role, schoolId: claims.schoolId, accountId: claims.accountId, departmentId: claims.departmentId, epoch: claims.epoch } : null,
            hasSnap: Boolean(snap),
            rawRows
          };
        });
        throw Error(`Confirm card not shown (${JSON.stringify(fb)}): ${err.message}`);
      }
      await page.waitForFunction(() => {
        const btn = document.getElementById('staffLunchConfirmBtn');
        return btn && !btn.disabled;
      }, { timeout: 15000 });
      const cardInfo = await page.evaluate(() => ({
        teacher: document.getElementById('staffLunchConfTeacher')?.textContent?.trim(),
        department: document.getElementById('staffLunchConfDepartment')?.textContent?.trim(),
        slot: document.getElementById('staffLunchConfSlot')?.textContent?.trim(),
        time: document.getElementById('staffLunchConfTime')?.textContent?.trim(),
        qr: document.getElementById('staffLunchConfQrStatus')?.textContent?.trim(),
        loc: document.getElementById('staffLunchConfLocationStatus')?.textContent?.trim(),
        sync: document.getElementById('staffLunchConfSyncStatus')?.textContent?.trim()
      }));
      // Verify all 7 required confirmation fields are populated
      for (const [k, v] of Object.entries(cardInfo)) {
        assert.ok(v && v !== '—', `Confirmation field ${k} must be populated; got ${JSON.stringify(cardInfo)}`);
      }
      await page.click('#staffLunchConfirmBtn');
      if (expectOfflineSave) {
        await page.waitForFunction(() => {
          const fb = document.getElementById('staffLunchScannerFeedback')?.textContent || '';
          const ql = document.getElementById('staffLunchQueueList')?.textContent || '';
          return /saved offline/i.test(fb) && /(AM Out|PM In)/i.test(ql) && !/No pending/i.test(ql);
        }, null, { timeout: 15000 });
      } else {
        await page.waitForFunction(() => {
          const fb = document.getElementById('staffLunchScannerFeedback')?.textContent || '';
          return /verified and recorded|already recorded|requires authorized|routed for authorized|saved offline/i.test(fb);
        }, null, { timeout: 15000 });
      }
      return cardInfo;
    }

    // =========================================================================
    // PRESENTER CONTEXT: Sign in Presenter once and verify online + offline QR generation
    // =========================================================================
    const presCtx = await makeContext();
    const presPage = await presCtx.newPage();
    await signInTeacher(presPage, presenter);
    await openLunchPresenterView(presPage);

    // Wait for presenter button enabled and generate ONLINE dual-mode QR (AM_OUT)
    await presPage.waitForFunction(() => !document.getElementById('staffLunchIssueQr').disabled, { timeout: 15000 });
    await presPage.click('#staffLunchIssueQr');
    await presPage.waitForFunction(() => {
      const img = document.getElementById('staffLunchQrImage');
      const code = document.getElementById('staffLunchOfflineCodeText')?.value || '';
      return img && !img.hidden && img.src.startsWith('data:image/') && code.includes('olq=');
    }, { timeout: 15000 });
    const onlineDualQrAmOut = await presPage.inputValue('#staffLunchOfflineCodeText');
    assert.ok(onlineDualQrAmOut.includes('/staff-lunch-checkin.html#') && onlineDualQrAmOut.includes('&olq='),
      'Online presenter must emit dual-mode QR URL with fragment-only online token AND signed offline bundle');

    // Scenario 1: Presenter online, scanning teacher online
    {
      const ctx1 = await makeContext();
      const p1 = await ctx1.newPage();
      await signInTeacher(p1, tOnline);
      await openMyGateAttendance(p1);
      await scanAndConfirm(p1, onlineDualQrAmOut);
      const rows = await waitForDbSlot(tOnline.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx1.close();
      record(1, 'Presenter online, scanning teacher online -> immediate VERIFIED DTR');
    }

    // Scenario 2: Presenter online, scanning teacher offline (scans dual-mode QR's &olq= bundle!)
    {
      const ctx2 = await makeContext();
      const p2 = await ctx2.newPage();
      await signInTeacher(p2, tOffScan);
      await openMyGateAttendance(p2);
      await setPageOffline(ctx2, p2, true);
      await scanAndConfirm(p2, onlineDualQrAmOut, { expectOfflineSave: true });
      await setPageOffline(ctx2, p2, false);
      await p2.evaluate(() => window.AttendigoOffline?.sync?.());
      const rows = await waitForDbSlot(tOffScan.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].source, 'OFFLINE_SYNC');
      await ctx2.close();
      record(2, 'Presenter online, scanning teacher offline -> local olq verify + durable save + auto-sync VERIFIED');
    }

    // Scenario 5: Presenter disconnects mid-QR generation -> seamless fallback to local signed offline QR!
    {
      await presPage.selectOption('#staffLunchPresenterSlot', 'PM_IN');
      await presPage.waitForTimeout(200);
      fault.abortChallenge = true;
      await presPage.click('#staffLunchIssueQr');
      await presPage.waitForFunction(() => {
        const img = document.getElementById('staffLunchQrImage');
        const code = document.getElementById('staffLunchOfflineCodeText')?.value || '';
        return img && !img.hidden && img.src.startsWith('data:image/') && code.startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:');
      }, { timeout: 15000 });
      fault.abortChallenge = false;
      const fallbackQrPmIn = await presPage.inputValue('#staffLunchOfflineCodeText');
      assert.ok(fallbackQrPmIn.startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:'));
      record(5, 'Presenter disconnects mid-QR generation -> seamless fallback to signed offline QR image');

      // Scenario 3: Presenter offline (using offline QR), scanning teacher online -> immediate VERIFIED
      const ctx3 = await makeContext();
      const p3 = await ctx3.newPage();
      await signInTeacher(p3, tPresOff);
      await openMyGateAttendance(p3);
      await scanAndConfirm(p3, fallbackQrPmIn);
      const rows = await waitForDbSlot(tPresOff.userId, 'PM_IN', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx3.close();
      record(3, 'Presenter offline, scanning teacher online -> immediate VERIFIED DTR');
    }

    // Switch presenter fully offline and generate pure offline AM_OUT QR
    await setPageOffline(presCtx, presPage, true);
    await presPage.selectOption('#staffLunchPresenterSlot', 'AM_OUT');
    await presPage.waitForTimeout(200);
    await presPage.click('#staffLunchIssueQr');
    await presPage.waitForFunction(() => {
      const img = document.getElementById('staffLunchQrImage');
      const code = document.getElementById('staffLunchOfflineCodeText')?.value || '';
      return img && !img.hidden && img.src.startsWith('data:image/') && code.startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:');
    }, { timeout: 15000 });
    const pureOfflineQrAmOut = await presPage.inputValue('#staffLunchOfflineCodeText');

    // Scenario 23: cold-open the isolated public offline workspace as a prepared
    // presenter. The verified Teacher shell must offer a LOCAL QR launch control,
    // not just the scanner or an online-only presenter portal.
    {
      const coldPresenter = await presCtx.newPage();
      try {
        await coldPresenter.goto(origin + '/offline-dashboard.html', { waitUntil: 'domcontentloaded', timeout: 15000 });
        await coldPresenter.waitForSelector('#offlineLunchPresenterCard', { timeout: 15000 });
        await coldPresenter.waitForSelector('#offlineLunchPresenterLaunch:not([disabled])', { timeout: 15000 });
        await coldPresenter.click('#offlineLunchPresenterLaunch');
        await coldPresenter.waitForFunction(() => {
          const img = document.getElementById('offlineLunchPresenterImage');
          const code = document.getElementById('offlineLunchPresenterCode')?.value || '';
          return img && !img.hidden && img.src.startsWith('data:image/png;base64,') &&
            code.startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:');
        }, null, { timeout: 15000 });
        const code = await coldPresenter.inputValue('#offlineLunchPresenterCode');
        assert.ok(code.startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:'));
        record(23, 'Prepared presenter cold-opens protected offline shell and launches rotating QR without internet');
      } finally {
        await coldPresenter.close();
      }
    }
    if (engineName === 'webkit') fault.offline = false;

    // Scenario 4 + 11 + 12 + 13 + 14: Both offline + Close browser after offline auth + Close browser after saving offline Lunch QR + Reopen PWA offline + Simulated restart -> Reconnect syncs!
    {
      const ctx4 = await makeContext({ pwaStandalone: true });
      const p4 = await ctx4.newPage();
      await signInTeacher(p4, tBothOff);
      await setPageOffline(ctx4, p4, true);

      // Scenario 11 & 13: Close tab completely after automatic offline auth and reopen installed PWA offline
      await p4.close();
      const p4Reopen = await ctx4.newPage();
      await p4Reopen.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await p4Reopen.waitForSelector('#connectionStatus', { timeout: 15000 });
      await openMyGateAttendance(p4Reopen);
      record(11, 'Close browser tab after offline auth & reopen offline -> authorization persists');
      record(13, 'Reopen installed PWA offline -> SW serves native dashboard & scanner');

      // Scenario 4: Both offline -> scan, inspect 7 confirmation fields, confirm -> durable IndexedDB commit
      await scanAndConfirm(p4Reopen, pureOfflineQrAmOut, { expectOfflineSave: true });
      record(4, 'Both presenter and scanning teacher offline -> local verify, 7-field confirm, durable save');

      // Scenario 12 & 14: Close tab immediately after saving offline Lunch QR + simulated device restart (empty sessionStorage)
      await p4Reopen.close();
      const p4Restart = await ctx4.newPage();
      await p4Restart.addInitScript(() => { try { sessionStorage.clear(); } catch {} });
      await p4Restart.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await p4Restart.waitForSelector('#connectionStatus', { timeout: 15000 });
      await openMyGateAttendance(p4Restart);
      try {
        await p4Restart.waitForFunction(() => {
          const text = document.getElementById('staffLunchQueueList')?.textContent || '';
          return /AM Out/i.test(text) && /pending|saved offline|retry/i.test(text);
        }, null, { timeout: 15000 });
      } catch (err) {
        const qDiag = await p4Restart.evaluate(async () => ({
          queueText: document.getElementById('staffLunchQueueList')?.textContent?.trim(),
          feedback: document.getElementById('staffLunchScannerFeedback')?.textContent?.trim(),
          verifiedUser: window.__attendigoVerifiedSession?.user || null,
          claims: await window.AttendigoOfflineAuthorizationStore?.authorize?.('TEACHER')
        }));
        throw Error(`Restart queue check failed (${JSON.stringify(qDiag)}): ${err.message}`);
      }
      record(12, 'Close browser immediately after saving offline Lunch QR -> pending record survives reopen');
      record(14, 'Simulated device restart while offline -> encrypted IndexedDB queue intact');

      // Reconnect -> automatic sync -> VERIFIED in Postgres
      await setPageOffline(ctx4, p4Restart, false);
      await p4Restart.evaluate(() => window.AttendigoOffline?.sync?.());
      const rows = await waitForDbSlot(tBothOff.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx4.close();
    }

    // Bring presenter back online before next individual network-fault scenarios
    await setPageOffline(presCtx, presPage, false);
    // Generate a fresh offline QR token for Scenarios 6, 7, 8, 9, 10, 15, 21, 22
    const getFreshOfflineQr = async (slot = 'AM_OUT') => {
      await setPageOffline(presCtx, presPage, true);
      await presPage.selectOption('#staffLunchPresenterSlot', slot);
      await presPage.click('#staffLunchIssueQr');
      await presPage.waitForFunction(() => (document.getElementById('staffLunchOfflineCodeText')?.value || '').startsWith('ATTENDIGO-OFFLINE-LUNCH-QR:v1:'), { timeout: 15000 });
      const val = await presPage.inputValue('#staffLunchOfflineCodeText');
      await setPageOffline(presCtx, presPage, false);
      return val;
    };

    // Scenario 6: Teacher disconnects immediately AFTER scanning QR (before tapping Confirm)
    {
      const qr6 = await getFreshOfflineQr('AM_OUT');
      const ctx6 = await makeContext();
      const p6 = await ctx6.newPage();
      await signInTeacher(p6, tDropScan);
      await openMyGateAttendance(p6);
      await p6.fill('#staffLunchPasteInput', qr6);
      await p6.click('#staffLunchPasteForm button[type="submit"]');
      await p6.waitForSelector('#staffLunchConfirmCard:not([hidden])', { timeout: 15000 });
      await p6.waitForFunction(() => !document.getElementById('staffLunchConfirmBtn').disabled, { timeout: 15000 });
      // Disconnect BEFORE clicking Confirm!
      await setPageOffline(ctx6, p6, true);
      await p6.click('#staffLunchConfirmBtn');
      await p6.waitForFunction(() => /saved offline|queued|pending/i.test(document.getElementById('staffLunchScannerFeedback')?.textContent || ''), { timeout: 15000 });
      await setPageOffline(ctx6, p6, false);
      await p6.evaluate(() => window.AttendigoOffline?.sync?.());
      const rows = await waitForDbSlot(tDropScan.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx6.close();
      record(6, 'Disconnect immediately after scanning QR (before confirm) -> durable save + auto-sync VERIFIED');
    }

    // Scenario 7: Disconnect DURING confirmation request -> safely retained in IndexedDB & synced on reconnect
    {
      const qr7 = await getFreshOfflineQr('AM_OUT');
      const ctx7 = await makeContext();
      const p7 = await ctx7.newPage();
      await signInTeacher(p7, tDropConf);
      await openMyGateAttendance(p7);
      fault.abortConfirmCount = 0;
      fault.abortConfirm = true;
      await scanAndConfirm(p7, qr7, { expectOfflineSave: true });
      assert.ok(fault.abortConfirmCount >= 1, 'Confirmation transport fault must have fired');
      fault.abortConfirm = false;
      await p7.evaluate(() => window.AttendigoOffline?.sync?.({ manual: true }));
      const rows = await waitForDbSlot(tDropConf.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx7.close();
      record(7, 'Disconnect mid-confirmation -> durable outbox survives & syncs with zero duplicates');
    }

    // Scenario 8 & 9: Network drop during synchronization + intermittent rapid reconnects
    {
      const qr8 = await getFreshOfflineQr('AM_OUT');
      const ctx8 = await makeContext();
      const p8 = await ctx8.newPage();
      await signInTeacher(p8, tDropSync);
      await openMyGateAttendance(p8);
      await setPageOffline(ctx8, p8, true);
      await scanAndConfirm(p8, qr8, { expectOfflineSave: true });
      // Drop first sync attempt mid-flight, then flap connectivity rapidly
      fault.abortSyncOnce = true;
      await setPageOffline(ctx8, p8, false);
      await p8.evaluate(() => window.AttendigoOffline?.sync?.());
      await p8.waitForTimeout(300);
      await setPageOffline(ctx8, p8, true);
      await p8.waitForTimeout(200);
      await setPageOffline(ctx8, p8, false);
      await p8.evaluate(() => window.AttendigoOffline?.sync?.());
      const rows = await waitForDbSlot(tDropSync.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1, 'Intermittent sync flaps must settle to exactly 1 verified DTR row');
      await ctx8.close();
      record(8, 'Network drop during sync -> retries cleanly without loss or duplicates');
      record(9, 'Intermittent signal / rapid reconnect flaps -> idempotent single DTR row');
    }

    // Scenario 10: Internet connected but Attendigo server temporarily returning HTTP 503 outage
    {
      const qr10 = await getFreshOfflineQr('AM_OUT');
      const ctx10 = await makeContext();
      const p10 = await ctx10.newPage();
      await signInTeacher(p10, tOutage);
      await openMyGateAttendance(p10);
      fault.server503 = true;
      await scanAndConfirm(p10, qr10, { expectOfflineSave: true });
      // Confirm still zero rows during 503 outage, and pending item preserved
      const midRows = await pool.query("SELECT 1 FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2", [schoolId, tOutage.userId]);
      assert.equal(midRows.rowCount, 0);
      // Restore server from 503 outage -> auto-sync recovers!
      fault.server503 = false;
      await p10.evaluate(async () => {
        try { await window.AttendigoConnectivity?.probe?.({ trigger: 'e2e-503-recovered' }); } catch {}
        await window.AttendigoOffline?.sync?.({ manual: true });
      });
      const rows = await waitForDbSlot(tOutage.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1);
      await ctx10.close();
      record(10, 'Online with HTTP 503 server outage -> safely queued offline, syncs upon recovery');
    }

    // Scenario 15: Multiple tabs open during synchronization (Web Locks serialize -> zero duplicate DTR)
    {
      const qr15 = await getFreshOfflineQr('AM_OUT');
      const ctx15 = await makeContext();
      const tab1 = await ctx15.newPage();
      await signInTeacher(tab1, tMultiTab);
      await openMyGateAttendance(tab1);
      await setPageOffline(ctx15, tab1, true);
      await scanAndConfirm(tab1, qr15, { expectOfflineSave: true });
      const tab2 = await ctx15.newPage();
      await tab2.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
      await tab2.waitForSelector('#connectionStatus', { timeout: 15000 });
      await setPageOffline(ctx15, tab1, false);
      await Promise.all([
        tab1.evaluate(() => window.AttendigoOffline?.sync?.()),
        tab2.evaluate(() => window.AttendigoOffline?.sync?.())
      ]);
      const rows = await waitForDbSlot(tMultiTab.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rows.length, 1, 'Multi-tab concurrent sync must produce exactly 1 DTR row');
      await ctx15.close();
      record(15, 'Multiple tabs open during sync -> Web Locks prevent duplicate DTR rows');
    }

    // Scenarios 16–20: Responsive Device / Mobile Browser / Installed PWA Emulations
    const deviceProfiles = [
      { id: 16, name: 'Android mobile browser emulation (390x844)', viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36', isMobile: true, hasTouch: true, pwaStandalone: false },
      { id: 17, name: 'iPhone Safari viewport emulation (375x812)', viewport: { width: 375, height: 812 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', isMobile: true, hasTouch: true, pwaStandalone: false },
      { id: 18, name: 'iPad Safari viewport emulation (768x1024)', viewport: { width: 768, height: 1024 }, userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', isMobile: false, hasTouch: true, pwaStandalone: false },
      { id: 19, name: 'Installed Android PWA emulation (standalone 390x844)', viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36', isMobile: true, hasTouch: true, pwaStandalone: true },
      { id: 20, name: 'Installed iOS PWA emulation (standalone 375x812)', viewport: { width: 375, height: 812 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', isMobile: true, hasTouch: true, pwaStandalone: true }
    ];
    for (const prof of deviceProfiles) {
      const dCtx = await makeContext(prof);
      const dPage = await dCtx.newPage();
      await signInTeacher(dPage, presenter);
      await openMyGateAttendance(dPage);
      const layout = await dPage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        scannerVisible: !document.getElementById('staffLunchScannerCard').hidden,
        standalone: window.matchMedia('(display-mode: standalone)').matches
      }));
      assert.equal(layout.scannerVisible, true);
      assert.ok(layout.scrollWidth <= layout.clientWidth + 4, `Zero horizontal overflow expected on ${prof.name}; got ${layout.scrollWidth} > ${layout.clientWidth}`);
      await dCtx.close();
      record(prof.id, prof.name, { viewport: prof.viewport, overflowPx: Math.max(0, layout.scrollWidth - layout.clientWidth), standalone: layout.standalone });
    }

    // Scenario 21: Low storage / IndexedDB unavailability -> NEVER claims "Saved offline"!
    {
      const qr21 = await getFreshOfflineQr('AM_OUT');
      const ctx21 = await makeContext();
      const p21 = await ctx21.newPage();
      await signInTeacher(p21, tOnline);
      await openMyGateAttendance(p21);
      await setPageOffline(ctx21, p21, true);
      // Simulate QuotaExceededError / IndexedDB unavailable on durable commit
      await p21.evaluate(() => {
        const orig = window.AttendigoOffline;
        window.AttendigoOffline = {
          ...orig,
          enqueueForVerifiedClaims: async () => { throw new DOMException('QuotaExceededError: device storage full', 'QuotaExceededError'); }
        };
      });
      await p21.fill('#staffLunchPasteInput', qr21);
      await p21.click('#staffLunchPasteForm button[type="submit"]');
      await p21.waitForSelector('#staffLunchConfirmCard:not([hidden])', { timeout: 15000 });
      await p21.waitForFunction(() => !document.getElementById('staffLunchConfirmBtn').disabled, null, { timeout: 15000 });
      await p21.click('#staffLunchConfirmBtn');
      await p21.waitForFunction(() => {
        const fb = document.getElementById('staffLunchScannerFeedback')?.textContent || '';
        return /could not|storage|quota|unable/i.test(fb);
      }, null, { timeout: 15000 });
      const fbText = await p21.textContent('#staffLunchScannerFeedback');
      assert.ok(!/saved offline\b/i.test(fbText), `Must NEVER claim 'Saved offline' when IndexedDB fails; got: ${fbText}`);
      await ctx21.close();
      // WebKit's shared proxy is not tied to the disposed browser context.
      // Restore transport before the next independent synthetic account test.
      fault.offline = false;
      record(21, 'Low storage / IndexedDB failure -> never claims Saved offline, displays clear error', { feedback: fbText.trim() });
    }

    // Scenario 22: Account switching on shared device with pending offline transaction
    {
      const qr22 = await getFreshOfflineQr('AM_OUT');
      const ctx22 = await makeContext();
      let p22 = await ctx22.newPage();
      // Teacher A signs in, goes offline, saves pending AM_OUT scan
      await signInTeacher(p22, tSwitchA);
      await openMyGateAttendance(p22);
      await setPageOffline(ctx22, p22, true);
      await scanAndConfirm(p22, qr22, { expectOfflineSave: true });
      // Teacher A signs out (revokes offline lease/snapshot while preserving encrypted account-isolated outbox!)
      await p22.evaluate(async () => { await window.AttendigoOfflineLifecycle.signOut(); });
      // Close the signed-out document before restoring transport; its offline
      // lifecycle must not race navigation or sync under the old account.
      await p22.close();
      fault.offline = false;
      if (engineName === 'chromium') await ctx22.setOffline(false);
      await ctx22.clearCookies();
      // A new page in the SAME context retains the encrypted IndexedDB outbox,
      // service worker and device storage; it does not retain sessionStorage.
      p22 = await ctx22.newPage();
      await signInTeacher(p22, tSwitchB);
      await openMyGateAttendance(p22);
      await p22.evaluate(() => window.AttendigoOffline?.sync?.({ manual: true }));
      await p22.waitForTimeout(800);
      // Verify Teacher B does NOT see or sync Teacher A's scan, and neither Teacher A nor B has a Postgres row yet!
      const bQueueText = await p22.textContent('#staffLunchQueueList');
      assert.ok(!/Teacher Switch A/i.test(bQueueText) && /No pending/i.test(bQueueText),
        `Teacher B must NEVER see Teacher A's pending offline queue; got: ${bQueueText}`);
      const rowsDuringB = await pool.query(
        "SELECT staff_user_id FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id IN ($2,$3)",
        [schoolId, tSwitchA.userId, tSwitchB.userId]
      );
      assert.equal(rowsDuringB.rowCount, 0, 'Teacher B must never sync Teacher A pending transaction');

      // Switch back to Teacher A -> Teacher A's preserved encrypted transaction syncs cleanly to Teacher A's DTR!
      await p22.evaluate(async () => { await window.AttendigoOfflineLifecycle.signOut(); });
      await p22.close();
      await ctx22.clearCookies();
      p22 = await ctx22.newPage();
      await signInTeacher(p22, tSwitchA);
      await p22.evaluate(() => window.AttendigoOffline?.sync?.({ manual: true }));
      const rowsA = await waitForDbSlot(tSwitchA.userId, 'AM_OUT', 'VERIFIED');
      assert.equal(rowsA.length, 1);
      const rowsB = await pool.query("SELECT 1 FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2", [schoolId, tSwitchB.userId]);
      assert.equal(rowsB.rowCount, 0);
      await ctx22.close();
      record(22, 'Account switching on shared device -> strict isolation for Teacher B + preserved auto-sync when Teacher A returns');
    }

    await presCtx.close();
    console.log(JSON.stringify({
      ok: true,
      engine: engineName,
      emulationNotice: 'Verified via Playwright browser/viewport/UA emulation (not physical iPhone/iPad/Android hardware).',
      scenariosPassed: results.length,
      scenarioIds: results.map(r => r.id).sort((a, b) => a - b),
      results
    }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    proxy.close();
    serverProc.kill('SIGTERM');
    if (tlsDir) fs.rmSync(tlsDir, { recursive: true, force: true });
    await pool.query('DELETE FROM schools WHERE school_id=$1', [schoolId]).catch(() => {});
    await pool.end();
    if (serverStderr.trim()) {
      // Only print server stderr if non-empty and not normal startup noise
      const lines = serverStderr.split('\n').filter(l => l.trim() && !/ExperimentalWarning|DEP0/.test(l));
      if (lines.length) console.error('[server stderr]', lines.join('\n'));
    }
  }
}

main().catch(err => {
  console.error('OFFLINE LUNCH QR PLAYWRIGHT FAILED:', err);
  process.exit(1);
});
