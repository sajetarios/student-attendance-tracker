'use strict';
// Real-browser Chromium E2E test verifying ALL SEVEN PORTAL ROLES:
// - Real Service Worker install & control (attendigo-v484-unified-offline-first)
// - Real browser Web Crypto non-extractable ECDSA P-256 device keys + IndexedDB storage
// - Automatic online lease & encrypted snapshot provisioning across all 7 roles:
//   SCHOOL_ADMIN, DEPARTMENT_HEAD, PRINCIPAL, TEACHER, GATE_KEEPER, PARENT, STUDENT
// - True cold browser/PWA reopen (tab closed, empty sessionStorage, brand-new tab opened offline)
//   at all canonical routes (/portal.html, /principal.html, /parent-portal.html, /student-portal.html)
// - Teacher offline signed Class QR generation -> Student offline cryptographic verification,
//   local replay rejection, reconnect auto-sync -> PostgreSQL class_qr_checkins + offline_sync_receipts
// - Teacher offline MANUAL_MARKS + REGISTER_SIGNOFF -> cookie-restored cold reconnect auto-sync ->
//   PostgreSQL manual_attendance_marks + class_attendance_finalizations
// - Gatekeeper offline JHS: + TCH: observation capture -> reconnect auto-sync -> PostgreSQL
//   offline_gate_observations + admin review queue visibility + ZERO fabricated staff DTR punches
// - Online-but-503 server outage fallback serving verified Principal offline snapshot with accurate status badge
// - Atomic browser-wide sign-out revocation locking offline access without deleting queued records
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
const { manilaDate } = require('../offline-sync-routes');

let playwright;
try { playwright = require('playwright'); }
catch { playwright = require('/tmp/pw/node_modules/playwright-core'); }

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
  const url = process.env.DATABASE_URL;
  assert.ok(url && new URL(url).pathname === '/school_attendance_test' && ['localhost','127.0.0.1'].includes(new URL(url).hostname),
    'Refusing browser E2E outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signingKeyB64 = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const engineName = process.env.PLAYWRIGHT_BROWSER === 'webkit' ? 'webkit' : 'chromium';
  const useTls = engineName === 'webkit';
  const port = 39100 + Math.floor(Math.random() * 500);
  const origin = `${useTls ? 'https' : 'http'}://localhost:${port}`;
  const appPort = port + 600;
  const pool = new Pool({ connectionString: url, max: 8 });

  const tag = crypto.randomBytes(4).toString('hex');
  const schoolCode = 'PWUOF_' + tag.toUpperCase();
  const password = 'OfflineTest!Password123';
  const passwordHash = await hashPassword(password);
  const today = manilaDate();
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();

  // Seed isolated synthetic school with custom brand_color + all 7 role accounts
  const schoolId = (await pool.query(
    "INSERT INTO schools(school_code, school_name, brand_color) VALUES($1,$2,'#0f5f7a') RETURNING school_id",
    [schoolCode, 'Playwright Offline High School']
  )).rows[0].school_id;
  const deptId = (await pool.query(
    'INSERT INTO school_departments(school_id, department_code, department_name) VALUES($1,$2,$3) RETURNING department_id',
    [schoolId, 'SCI', 'Science Department']
  )).rows[0].department_id;
  const syId = (await pool.query(
    "INSERT INTO school_years(school_id, school_year_label, start_date, end_date, status) VALUES($1,$2,'2026-06-01','2027-05-31','ACTIVE') RETURNING school_year_id",
    [schoolId, '2026-2027-' + tag]
  )).rows[0].school_year_id;

  const mkStaff = async (role, uname) => {
    const qrToken = crypto.randomUUID();
    const userId = (await pool.query(
      `INSERT INTO school_users(school_id, department_id, username, display_name, password_hash, role, must_change_password, teacher_designations, teacher_qr_token)
       VALUES($1,$2,$3,$4,$5,$6,FALSE,CASE WHEN $6='TEACHER' THEN ARRAY['SUBJECT_TEACHER','CLASS_ADVISER']::text[] ELSE ARRAY[]::text[] END,$7)
       RETURNING user_id`,
      [schoolId, deptId, uname, role + ' User', passwordHash, role, qrToken]
    )).rows[0].user_id;
    return { userId, username: uname, qrToken };
  };

  const schoolAdmin = await mkStaff('SCHOOL_ADMIN', 'pw_admin_' + tag);
  const deptHead = await mkStaff('DEPARTMENT_HEAD', 'pw_dh_' + tag);
  const principal = await mkStaff('PRINCIPAL', 'pw_principal_' + tag);
  const teacher = await mkStaff('TEACHER', 'pw_teacher_' + tag);
  const gatekeeper = await mkStaff('GATE_KEEPER', 'pw_gate_' + tag);
  const parent = await mkStaff('PARENT', 'pw_parent_' + tag);

  // Use "Grade 7" as grade_level to prove no duplicated "Grade Grade 7 B" label ever renders
  const studentId = 'PWSTU-' + tag;
  const studentQr = crypto.randomUUID();
  await pool.query(
    "INSERT INTO students(student_id, school_id, full_name, grade_level, section, parent_mobile, qr_token, active) VALUES($1,$2,'Playwright Learner','Grade 7','B','09000000001',$3,TRUE)",
    [studentId, schoolId, studentQr]
  );
  await pool.query(
    "INSERT INTO student_enrollments(school_id, school_year_id, student_id, grade_level, section, enrollment_date, enrollment_status) VALUES($1,$2,$3,'Grade 7','B',CURRENT_DATE,'ENROLLED')",
    [schoolId, syId, studentId]
  );
  await pool.query(
    "INSERT INTO student_accounts(school_id, student_id, username, password_hash, must_change_password, active) VALUES($1,$2,$3,$4,FALSE,TRUE)",
    [schoolId, studentId, 'pw_student_' + tag, passwordHash]
  );
  await pool.query(
    "INSERT INTO parent_student_links(school_id, parent_user_id, student_id, relationship, status) VALUES($1,$2,$3,'Parent','APPROVED')",
    [schoolId, parent.userId, studentId]
  );

  // Explicit operating day makes the synthetic scenario deterministic on weekends.
  await pool.query('INSERT INTO school_operating_days(school_id,weekday,is_operating_day) VALUES($1,$2,TRUE) ON CONFLICT(school_id,weekday) DO UPDATE SET is_operating_day=TRUE',[schoolId,weekday]);

  // Active full-day class period for Teacher so offline QR grant + register finalization work deterministically
  const periodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 1','General Science','Grade 7','B','00:01','23:59',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query(
    'INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)',
    [schoolId, periodId, weekday]
  );
  await pool.query(
    'INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)',
    [schoolId, periodId, teacher.userId]
  );

  // Unscheduled class period (assigned to a different weekday) to verify preventive blocking in the offline UI
  const otherWeekday = (weekday + 2) % 7;
  const unscheduledPeriodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 2','World History','Grade 7','B','10:00','11:00',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query(
    'INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)',
    [schoolId, unscheduledPeriodId, otherWeekday]
  );
  await pool.query(
    'INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)',
    [schoolId, unscheduledPeriodId, teacher.userId]
  );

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
  serverProc.stderr.on('data', chunk => { serverStderr += chunk.toString(); });
  serverProc.stdout.resume();

  // An actual HTTP/HTTPS proxy simulates transport loss and server 503 responses.
  // Playwright page routing alone cannot reliably intercept SW-owned requests, and
  // WebKit requires HTTPS for production __Host- Secure session cookies on localhost.
  let tlsDir = null;
  let proxyOptions = null;
  if (useTls) {
    tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendigo-pw-tls-'));
    const keyPath = path.join(tlsDir, 'key.pem');
    const certPath = path.join(tlsDir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
      '-days', '1', '-nodes', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'
    ], { stdio: 'ignore' });
    proxyOptions = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }
  let transportOffline = false, serverOutage = false;
  const handleProxy = (req,res) => {
    if (transportOffline) {
      if (useTls) {
        // Destroying an active TLS socket mid-stream crashes WebKit 26's NetworkProcess
        // (which also hosts IDBServer). Respond with a closed 503 outage instead.
        res.writeHead(503, {'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});
        res.end('{"ok":false,"dbAvailable":false,"offline":true}');
      } else {
        req.socket.destroy();
      }
      return;
    }
    const pathname = new URL(req.url,origin).pathname;
    if (serverOutage && ['/principal.html','/api/offline/reachability'].includes(pathname)) {
      res.writeHead(503, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end('{"ok":false,"dbAvailable":false}'); return;
    }
    const headers = useTls ? { ...req.headers, 'x-forwarded-proto': 'https' } : req.headers;
    const upstream=http.request({hostname:'127.0.0.1',port:appPort,path:req.url,method:req.method,headers},r=>{
      res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    req.pipe(upstream);
  };
  const proxy = useTls ? https.createServer(proxyOptions, handleProxy) : http.createServer(handleProxy);
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(port,resolve);});
  let browser;
  const rolesVerified = [];
  try {
    await waitForServer(`http://127.0.0.1:${appPort}`);
    if (engineName === 'webkit') {
      browser = await playwright.webkit.launch({ headless: true });
    } else {
      browser = await playwright.chromium.launch({
        headless: true,
        ...(process.env.CI !== 'true' && fs.existsSync('/usr/bin/google-chrome') ? {executablePath:'/usr/bin/google-chrome'} : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage']
      });
    }

    async function testRoleColdOfflineFlow({ roleName, mode = 'school', username, expectedPath, waitExtraOnline, afterUnlock }) {
      // Emulate OS dark mode (like an iPhone in Dark Mode) to prove the offline workspace honors
      // the user's Attendigo appearance preference (light default) rather than forcing dark UI.
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', ignoreHTTPSErrors: useTls });
      try {
        const onlinePage = await context.newPage();
        await onlinePage.goto(origin + '/portal-login.html', { waitUntil: 'domcontentloaded' });
        await onlinePage.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 15000 });
        if (mode === 'student') await onlinePage.click('#studentMode');
        await onlinePage.fill('#schoolCode', schoolCode);
        await onlinePage.fill('#username', username);
        await onlinePage.fill('#password', password);
        await Promise.all([
          onlinePage.waitForURL(u => u.pathname === expectedPath, { timeout: 20000 }),
          onlinePage.click('#signInButton')
        ]);

        // Ensure Service Worker v485 controls this origin and automatic provisioning completes
        await onlinePage.evaluate(async () => {
          await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
          await navigator.serviceWorker.ready;
        });
        await onlinePage.reload({ waitUntil: 'domcontentloaded' });

        let swRelease = null;
        for (let attempt = 0; attempt < 80; attempt++) {
          swRelease = await onlinePage.evaluate(async () => {
            const worker = navigator.serviceWorker.controller;
            if (!worker) return null;
            const dbs = await indexedDB.databases();
            if (!dbs.some(d => d.name === 'attendigo-offline-authorization-v1')) return null;
            if (!dbs.some(d => d.name === 'attendigo-offline-snapshots-v1')) return null;
            return new Promise(resolve => {
              const ch = new MessageChannel();
              const timer = setTimeout(() => resolve(null), 1000);
              ch.port1.onmessage = ev => { clearTimeout(timer); resolve(ev.data?.offlineRelease || null); };
              worker.postMessage({ type: 'ATTENDIGO_OFFLINE_RELEASE' }, [ch.port2]);
            });
          });
          if (swRelease === 'attendigo-v494-architecture-consolidation') break;
          await onlinePage.waitForTimeout(250);
        }
        assert.equal(swRelease, 'attendigo-v494-architecture-consolidation', 'SW must be v494 for ' + roleName);
        // A database existing is not proof of readiness: require a valid signed lease
        // and a decryptable snapshot before simulating loss of internet.
        await onlinePage.waitForFunction(async () => {
          for (const role of ['SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER','GATE_KEEPER','PRINCIPAL','STUDENT','PARENT']) {
            const claims = await window.AttendigoOfflineAuthorizationStore?.authorize(role);
            if (claims && await window.AttendigoOfflineSnapshots?.read(claims)) return true;
          }
          return false;
        }, null, {timeout:20000});
        if (waitExtraOnline) await waitExtraOnline(onlinePage);
        await onlinePage.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
        const before = onlinePage.url();
        await onlinePage.evaluate(() => { window.__offlineInPageProbe = 'original-document'; });
        transportOffline = true;
        if (engineName !== 'webkit') await context.setOffline(true);
        await onlinePage.locator('#attendigo-inline-offline #offline-authorized-workspace').waitFor({state:'visible',timeout:20000});
        assert.equal(onlinePage.url(),before,roleName+' must stay at its existing dashboard URL');
        assert.equal(await onlinePage.evaluate(()=>window.__offlineInPageProbe),'original-document',roleName+' must retain the original document');
        assert.equal(await onlinePage.locator('#attendigo-inline-offline a[href="/offline-welcome.html"]').count(),0);
        // TRUE COLD REOPEN: close the original offline tab, then open the main domain.
        await onlinePage.close();
        const coldPage = await context.newPage();
        // Test the real browser launch URL, then verify the signed role restores its canonical route.
        try {
          await coldPage.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        } catch (err) {
          if (engineName !== 'webkit') throw err;
          await coldPage.waitForTimeout(300);
          await coldPage.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        }
        await coldPage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });

        const checks = await coldPage.evaluate(() => ({
          sessionLen: sessionStorage.length,
          legacyPillPresent: Boolean(document.getElementById('attendigoOfflineStatus')),
          heroBannerPresent: Boolean(document.querySelector('.ow-hero')),
          headerCount: document.querySelectorAll('.workspace-header').length,
          bodyText: document.body.textContent || '',
          uiTheme: document.documentElement.dataset.uiTheme || '',
          apNav: getComputedStyle(document.documentElement).getPropertyValue('--ap-nav').trim().toLowerCase()
        }));
        assert.equal(checks.sessionLen, 0, roleName + ' cold reopen must start with empty sessionStorage');
        assert.equal(checks.legacyPillPresent, false, roleName + ' must never mount legacy #attendigoOfflineStatus pill');
        assert.equal(checks.heroBannerPresent, false, roleName + ' must not render duplicated oversized hero banner');
        assert.equal(checks.headerCount, 1, roleName + ' must render exactly one header');
        assert.equal(checks.bodyText.includes('Device storage unavailable'), false, roleName + ' must not show Device storage unavailable');
        assert.equal(checks.bodyText.includes('Grade Grade'), false, roleName + ' must not duplicate Grade prefix');
        assert.equal(checks.uiTheme, 'light', roleName + ' must preserve Attendigo light default even under OS dark mode');
        assert.equal(checks.apNav, '#0f5f7a', roleName + ' must inherit school brand_color adaptive palette');
        const heading = await coldPage.locator('#offline-authorized-workspace h1').textContent();
        assert.match(heading, /Verified offline workspace/, expectedPath + ' unlocked offline for ' + roleName);
        assert.equal(new URL(coldPage.url()).pathname, expectedPath, 'stayed at canonical route offline for ' + roleName);

        // All roles keep Sync Center. Only School Admin mounts diagnostics.
        assert.equal((await coldPage.locator('.ow-nav-btn[data-view="pending"]').innerText()).trim(), 'Sync Center');
        if (roleName === 'SCHOOL_ADMIN') {
          assert.equal((await coldPage.locator('.ow-nav-btn[data-view="diagnostics"]').innerText()).trim(), 'Settings');
          await coldPage.click('.ow-nav-btn[data-view="diagnostics"]');
          assert.equal(await coldPage.locator('[aria-label="Offline provisioning and storage diagnostics"]').isVisible(), false);
          await coldPage.locator('details[aria-label="Advanced Settings"] > summary').click();
          const diagText = await coldPage.locator('[aria-label="Offline provisioning and storage diagnostics"]').textContent();
          assert.match(diagText, /attendigo-v494-architecture-consolidation/);
          assert.match(diagText, /Healthy/);
        } else {
          assert.equal(await coldPage.locator('[data-view="diagnostics"]').count(), 0);
          assert.equal(await coldPage.locator('details[aria-label="Advanced Settings"]').count(), 0);
          assert.equal(await coldPage.locator('[aria-label="Offline provisioning and storage diagnostics"]').count(), 0);
          await coldPage.click('.ow-nav-btn[data-view="pending"]');
          assert.equal(await coldPage.locator('[aria-label="Pending Attendance summary"]').last().isVisible(), true);
        }
        await coldPage.click('.ow-nav-btn[data-view="workspace"]');

        let resultData = null;
        if (afterUnlock) resultData = await afterUnlock(coldPage, context);

        // Reconnect online: runtime detects reachability and reloads the live dashboard automatically
        transportOffline = false;
        await Promise.all([
          coldPage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}),
          engineName !== 'webkit' ? context.setOffline(false) : Promise.resolve()
        ]);
        await coldPage.waitForFunction(() => !document.getElementById('offline-authorized-workspace'), { timeout: 20000 });
        rolesVerified.push(roleName === 'TEACHER_QR' ? 'TEACHER' : roleName);
        return { page: coldPage, context, resultData };
      } catch (err) {
        transportOffline = false;
        console.error('Offline role failure:',roleName);
        await context.close();
        throw err;
      }
    }

    // 1. SCHOOL_ADMIN (read-only snapshot at /portal.html)
    const adminRun = await testRoleColdOfflineFlow({
      roleName: 'SCHOOL_ADMIN',
      username: schoolAdmin.username,
      expectedPath: '/portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /School Administrator Overview \(Read-Only\)/);
        assert.match(text, /Active students: 1/);
      }
    });
    await adminRun.context.close();

    // 2. DEPARTMENT_HEAD (read-only snapshot at /portal.html)
    const dhRun = await testRoleColdOfflineFlow({
      roleName: 'DEPARTMENT_HEAD',
      username: deptHead.username,
      expectedPath: '/portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Department Head Overview \(Read-Only\)/);
        assert.match(text, /Science Department/);
      }
    });
    await dhRun.context.close();

    // 3. PRINCIPAL (read-only snapshot at /principal.html + 503 server outage test + sign-out revocation)
    const principalRun = await testRoleColdOfflineFlow({
      roleName: 'PRINCIPAL',
      username: principal.username,
      expectedPath: '/principal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        const headerText = await page.locator('.workspace-header').textContent();
        assert.match(text, /Principal Overview \(Read-Only\)/);
        assert.match(headerText, /Playwright Offline High School/);
      }
    });
    // Online-but-503 server outage simulation while navigator.onLine === true
    serverOutage = true;
    const outagePage = await principalRun.context.newPage();
    await outagePage.goto(origin + '/principal.html', { waitUntil: 'domcontentloaded' });
    await outagePage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });
    const badge503 = await outagePage.locator('.connection').textContent();
    assert.match(badge503, /Offline · server unavailable/, '503 outage must display accurate server-unavailable badge');
    await outagePage.close();
    serverOutage = false;

    // Sign out online, then go offline and verify /principal.html fails closed!
    await Promise.all([
      principalRun.page.waitForURL(u => u.pathname === '/portal-login.html', { timeout: 15000 }),
      principalRun.page.click('#signOut')
    ]);
    transportOffline = true;
    if (engineName !== 'webkit') await principalRun.context.setOffline(true);
    const afterLogoutPage = await principalRun.context.newPage();
    await afterLogoutPage.goto(origin + '/principal.html', { waitUntil: 'domcontentloaded' });
    await afterLogoutPage.waitForTimeout(700);
    assert.equal(await afterLogoutPage.locator('#offline-authorized-workspace').isVisible(), false, 'Principal must stay locked offline after sign-out');
    transportOffline = false;
    await principalRun.context.close();

    // 4. PARENT (read-only linked child snapshot at /parent-portal.html)
    const parentRun = await testRoleColdOfflineFlow({
      roleName: 'PARENT',
      username: parent.username,
      expectedPath: '/parent-portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Parent \/ Guardian Overview \(Read-Only\)/);
        assert.match(text, /Playwright Learner/);
      }
    });
    await parentRun.context.close();

    // 5. TEACHER phase 1: cold offline reopen -> verify preventive unscheduled block + incomplete block + generate signed offline Class QR
    let signedOfflineQr = '';
    const teacherQrRun = await testRoleColdOfflineFlow({
      roleName: 'TEACHER_QR',
      username: teacher.username,
      expectedPath: '/portal.html',
      waitExtraOnline: page => page.waitForFunction(async pid => {
        const claims = await window.AttendigoOfflineAuthorizationStore?.authorize('TEACHER');
        const snap = claims ? await window.AttendigoOfflineSnapshots?.read(claims) : null;
        return Boolean(snap?.data?.teacher?.offlineQrGrants?.[pid]?.signature);
      }, periodId, { timeout: 20000 }),
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Class Attendance/);
        assert.match(text, /Playwright Learner/);
        // Unmarked learner must keep Finalize Attendance disabled (never counted as absent!)
        const finDisabledInitially = await page.locator('#offline-authorized-workspace button:has-text("Finalize Attendance")').isDisabled();
        assert.equal(finDisabledInitially, true, 'Finalize Attendance must be disabled while learner is unmarked');

        // Switching to the unscheduled class must disable BOTH Save for Later and Finalize Attendance with clear reason
        await page.selectOption('select[aria-label="Select assigned class"]', unscheduledPeriodId);
        const unschedText = await page.locator('[data-schedule-code]').textContent();
        assert.match(unschedText, /Not scheduled today|Weekend: No regular class is scheduled/i);
        assert.equal(await page.locator('#offline-authorized-workspace button:has-text("Save for Later")').isDisabled(), true);
        assert.equal(await page.locator('#offline-authorized-workspace button:has-text("Finalize Attendance")').isDisabled(), true);

        // Switch back to today's scheduled class and generate signed offline class QR
        await page.selectOption('select[aria-label="Select assigned class"]', periodId);
        await page.click('#offline-authorized-workspace button:has-text("Generate signed offline class QR")');
        await page.waitForFunction(() => {
          const v = document.querySelector('textarea[aria-label="Signed offline class QR payload"]')?.value || '';
          return v.startsWith('ATTENDIGO-OFFLINE-QR:v1:');
        }, { timeout: 10000 });
        signedOfflineQr = await page.locator('textarea[aria-label="Signed offline class QR payload"]').inputValue();
      }
    });
    assert.ok(signedOfflineQr.startsWith('ATTENDIGO-OFFLINE-QR:v1:'), 'Teacher must generate signed offline class QR');
    await teacherQrRun.context.close();

    // 6. STUDENT: cold offline reopen -> scan Teacher's signed offline QR -> verify local replay blocked -> reconnect -> PostgreSQL commit!
    const studentRun = await testRoleColdOfflineFlow({
      roleName: 'STUDENT',
      mode: 'student',
      username: 'pw_student_' + tag,
      expectedPath: '/student-portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Class QR & Attendance/);
        assert.match(text, /Playwright Learner/);
        await page.fill('input[aria-label="Signed offline class QR code"]', signedOfflineQr);
        await page.click('#offline-authorized-workspace button:has-text("Verify & Save for Later")');
        await page.waitForFunction(() => /Check-in saved for General Science/.test(document.querySelector('.ow-feedback')?.textContent || ''), { timeout: 10000 });
        // Immediate local replay defense must block same QR nonce
        await page.fill('input[aria-label="Signed offline class QR code"]', signedOfflineQr);
        await page.click('#offline-authorized-workspace button:has-text("Verify & Save for Later")');
        await page.waitForFunction(() => /Rejected locally:.*Duplicate/.test(document.querySelector('.ow-feedback')?.textContent || ''), { timeout: 10000 });
      }
    });
    async function waitForOutboxSynced(page, minConfirmed, label) {
      let lastSnap = null;
      for (let i = 0; i < 80; i++) {
        lastSnap = await page.evaluate(async () => {
          try {
            if (!window.AttendigoOffline?.snapshot) return { ready: false };
            return await window.AttendigoOffline.snapshot();
          } catch (e) {
            return { error: e.message };
          }
        });
        if (lastSnap && lastSnap.pending === 0 && Number(lastSnap.confirmedCount) >= minConfirmed) {
          return lastSnap;
        }
        await page.waitForTimeout(250);
      }
      throw Error(`${label} outbox did not finish syncing: ` + JSON.stringify(lastSnap));
    }

    await waitForOutboxSynced(studentRun.page, 1, 'STUDENT');
    const stuQrRows = await pool.query('SELECT COUNT(*)::int AS c FROM class_qr_checkins WHERE school_id=$1 AND student_id=$2', [schoolId, studentId]);
    const stuRcptRows = await pool.query("SELECT COUNT(*)::int AS c FROM offline_sync_receipts WHERE school_id=$1 AND operation_type='STUDENT_OFFLINE_QR'", [schoolId]);
    assert.equal(stuQrRows.rows[0].c, 1, 'Student offline QR check-in must commit exactly 1 class_qr_checkins row');
    assert.equal(stuRcptRows.rows[0].c, 1, 'Student offline QR check-in must commit durable receipt');
    await studentRun.context.close();

    // 7. TEACHER phase 2: cold offline reopen -> Save for Later + safe Cancel + re-save + Finalize Attendance -> reconnect auto-sync -> PostgreSQL commit!
    const teacherRegisterRun = await testRoleColdOfflineFlow({
      roleName: 'TEACHER',
      username: teacher.username,
      expectedPath: '/portal.html',
      afterUnlock: async page => {
        await page.selectOption('select[aria-label="Attendance status for Playwright Learner"]', 'LATE');
        await page.fill('input[aria-label="Note for Playwright Learner"]', 'Offline browser E2E note');
        await page.click('#offline-authorized-workspace button:has-text("Save for Later")');
        await page.waitForFunction(() => /Saved 1 learner mark\(s\) for later/.test(document.querySelector('.ow-feedback')?.textContent || ''), { timeout: 10000 });
        await page.waitForFunction(() => /1 pending/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });

        // Test safe cancellation of unsent local request, then save again + finalize
        await page.click('#offline-authorized-workspace .ow-pending-item button:has-text("Cancel")');
        await page.waitForFunction(() => /0 pending/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });

        await page.selectOption('select[aria-label="Attendance status for Playwright Learner"]', 'LATE');
        await page.fill('input[aria-label="Note for Playwright Learner"]', 'Offline browser E2E note');
        await page.click('#offline-authorized-workspace button:has-text("Save for Later")');
        await page.waitForFunction(() => /1 pending/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });
        await page.click('#offline-authorized-workspace button:has-text("Finalize Attendance")');
        await page.waitForFunction(() => /2 pending/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });

        // Verify mobile bottom nav appears cleanly at 390px without overflow
        await page.setViewportSize({ width: 390, height: 844 });
        const mobileChecks = await page.evaluate(() => ({
          bottomNavVisible: getComputedStyle(document.querySelector('.ow-bottom-nav')).display !== 'none',
          sidebarHidden: getComputedStyle(document.querySelector('.ow-sidebar')).display === 'none',
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
        }));
        assert.equal(mobileChecks.bottomNavVisible, true, 'Mobile 390px must display bottom navigation');
        assert.equal(mobileChecks.sidebarHidden, true, 'Mobile 390px must hide desktop sidebar');
        assert.equal(mobileChecks.noOverflow, true, 'Mobile 390px Teacher offline workspace must have zero horizontal overflow');
        await page.setViewportSize({ width: 1280, height: 900 });
      }
    });
    await waitForOutboxSynced(teacherRegisterRun.page, 2, 'TEACHER');
    const markRows = await pool.query(
      'SELECT status, note FROM manual_attendance_marks WHERE school_id=$1 AND period_id=$2 AND student_id=$3',
      [schoolId, periodId, studentId]
    );
    assert.equal(markRows.rowCount, 1);
    assert.equal(markRows.rows[0].status, 'LATE');
    assert.equal(markRows.rows[0].note, 'Offline browser E2E note');
    const finRows = await pool.query(
      'SELECT finalized FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date',
      [schoolId, periodId, today]
    );
    assert.equal(finRows.rowCount, 1);
    assert.equal(finRows.rows[0].finalized, true, 'Teacher offline register finalization must commit to PostgreSQL');
    await teacherRegisterRun.context.close();

    // 8. GATE_KEEPER: cold offline reopen -> capture BOTH JHS: learner + TCH: staff observations -> reconnect auto-sync -> PostgreSQL + DTR safety verified!
    const gateRun = await testRoleColdOfflineFlow({
      roleName: 'GATE_KEEPER',
      username: gatekeeper.username,
      expectedPath: '/portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Gatekeeper offline capture/);
        await page.fill('#offline-authorized-workspace input[aria-label="Badge QR code"]', 'JHS:' + studentQr);
        await page.click('#offline-authorized-workspace button:has-text("Record gate observation")');
        await page.waitForFunction(() => /Observation saved for later/.test(document.querySelector('.ow-feedback')?.textContent || ''), { timeout: 10000 });
        await page.fill('#offline-authorized-workspace input[aria-label="Badge QR code"]', 'TCH:' + teacher.qrToken);
        await page.click('#offline-authorized-workspace button:has-text("Record gate observation")');
        await page.waitForFunction(() => /2 pending/.test(document.querySelector('.ow-sync-strip')?.textContent || ''), { timeout: 10000 });
      }
    });
    await waitForOutboxSynced(gateRun.page, 2, 'GATE_KEEPER');
    const gateRows = await pool.query(
      'SELECT subject_kind, subject_reference, status FROM offline_gate_observations WHERE school_id=$1 ORDER BY subject_kind',
      [schoolId]
    );
    assert.equal(gateRows.rowCount, 2, 'Both learner and staff offline gate observations must commit');
    assert.deepEqual(gateRows.rows.map(r => r.subject_kind).sort(), ['STAFF', 'STUDENT']);
    const dtrPunches = await pool.query('SELECT COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1', [schoolId]);
    assert.equal(dtrPunches.rows[0].c, 0, 'Offline staff gate observations must never fabricate official DTR punches');
    await gateRun.context.close();

    // 9. Mobile responsive geometry (390px) of the locked offline dashboard shell has zero horizontal overflow
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: useTls });
    const mobilePage = await mobileCtx.newPage();
    await mobilePage.goto(origin + '/offline-dashboard.html', { waitUntil: 'domcontentloaded' });
    const noOverflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert.equal(noOverflow, true, 'offline-dashboard.html must have zero horizontal overflow at 390px');
    await mobileCtx.close();

    const uniqueRoles = [...new Set(rolesVerified)];
    assert.deepEqual(uniqueRoles.sort(), ['DEPARTMENT_HEAD','GATE_KEEPER','PARENT','PRINCIPAL','SCHOOL_ADMIN','STUDENT','TEACHER']);
    console.log(JSON.stringify({
      suite: 'unified-offline-playwright',
      engine: engineName,
      status: 'PASS',
      swRelease: 'attendigo-v494-architecture-consolidation',
      rolesVerified: uniqueRoles,
      coldReopenVerified: true,
      noFalseStorageUnavailable: true,
      noGradeDuplication: true,
      noDuplicatedHeaders: true,
      mobileBottomNavVerified: true,
      preventiveScheduleAndCompletenessBlockingVerified: true,
      safeLocalCancellationVerified: true,
      unifiedLightThemeAndPalette: true,
      diagnosticsPanelVerified: true,
      teacherOfflineQrToStudentSyncVerified: true,
      teacherManualMarksAndFinalizationVerified: true,
      gatekeeperStudentAndStaffDtrSafetyVerified: true,
      online503OutageFallbackVerified: true,
      signOutRevocationVerified: true,
      mobile390NoOverflow: true
    }));
  } catch (err) {
    if (serverStderr) console.error('Server stderr:', serverStderr.slice(-1500));
    throw err;
  } finally {
    if (browser) await browser.close();
    proxy.closeAllConnections?.();
    proxy.close();
    serverProc.kill('SIGTERM');
    if (tlsDir) fs.rmSync(tlsDir, { recursive: true, force: true });
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
