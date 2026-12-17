'use strict';
// Real-browser Chromium, WebKit and Firefox E2E test verifying Seamless Native Offline Dashboard Integration
// across ALL SEVEN PORTAL ROLES:
//   SCHOOL_ADMIN, DEPARTMENT_HEAD, PRINCIPAL, TEACHER, GATE_KEEPER, PARENT, STUDENT
// Verifies:
// - Non-blocking sign-in (zero "Preparing offline access…" button stall)
// - Real Service Worker install & control (attendigo-v497-seamless-native-offline) + native shell warming
// - Real Web Crypto non-extractable ECDSA P-256 leases + AES-GCM encrypted IndexedDB v2 snapshots
// - Online-to-offline + simulated standby/resume transitions keep IDENTICAL native dashboard DOM,
//   header, sidebar/nav, school branding, theme, active view, and scroll position (ZERO overlay replacement!)
// - Attendance Sync Center (#connectionStatus) serves as the primary status indicator across all 7 portals
//   while legacy #offlineDeviceReadiness stays hidden
// - True cold browser/PWA reopen offline (tab closed, empty sessionStorage, opened via / and canonical routes)
//   hydrates the exact native portal DOM
// - Teacher native #manualFolio offline: populated class roster (normalized grade/section), genuinely empty
//   class distinction, unscheduled period policy block, signed offline Class QR generation (#mfOfflineQrBox),
//   manual mark + finalization -> reconnect auto-sync -> PostgreSQL manual_attendance_marks + class_attendance_finalizations
// - Student native #studentQrScannerCard offline: cryptographic verification of Teacher's offline QR,
//   local replay rejection, reconnect auto-sync -> PostgreSQL class_qr_checkins + offline_sync_receipts
// - Gatekeeper native #studentScannerPanel offline: JHS: + TCH: photo-verified capture -> reconnect auto-sync ->
//   PostgreSQL actual learner/staff gate attendance; no fabricated DTR slots without prescribed hours
// - Online-but-503 server outage handling + atomic sign-out fail-closed lock
// - Responsive viewports (Desktop 1280x900, iPad 768x1024, Android 390x844, iPhone 375x812) with zero overflow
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

// Derive the expected release from the worker source of truth so a cache bump
// never makes the browser smoke test expect an obsolete release.
const workerSource = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const EXPECTED_SW_RELEASE = workerSource.match(/^const CACHE = ["']([^"']+)["'];/m)?.[1];
assert.match(EXPECTED_SW_RELEASE || '', /^attendigo-v\d+-/, 'service worker release must be versioned');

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

async function waitForAsyncBrowserValue(page, predicate, argument, { timeout = 30000, message = 'Verified browser state' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    // waitForFunction checks predicate truthiness before an async predicate's
    // Promise resolves. Await cryptography and IndexedDB before testing it.
    const value = await page.evaluate(predicate, argument);
    if (value) return value;
    await page.waitForTimeout(Math.min(100, Math.max(0, deadline - Date.now())));
  }
  assert.fail(message + ' did not become available within ' + timeout + 'ms');
}

async function checkTimetableSettingsLayout(page, engineName) {
  const originalViewport = page.viewportSize();
  const originalTheme = await page.evaluate(() => window.DashboardAppearance.get());
  const report = [];
  const artifactDir = process.env.ATTENDIGO_UI_ARTIFACT_DIR
    ? path.join(process.env.ATTENDIGO_UI_ARTIFACT_DIR, engineName, 'SCHOOL_ADMIN', 'timetable-settings') : null;
  if (artifactDir) fs.mkdirSync(artifactDir, {recursive:true});
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => window.DashboardAppearance.select(value), theme);
      for (const width of [1440, 1024, 390, 320]) {
        await page.setViewportSize({width, height:900});
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const geometry = await page.evaluate(() => {
          const issues = [];
          const settings = document.getElementById('timetableSettings');
          const daily = document.getElementById('timetableDailySchedule');
          const editor = document.getElementById('timetableTemplateForm');
          const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
          const bounded = (node, owner) => {
            const a = node.getBoundingClientRect(), b = owner.getBoundingClientRect();
            return a.left >= b.left - 1 && a.right <= b.right + 1;
          };
          const contentWidth = node => node.clientWidth - parseFloat(getComputedStyle(node).paddingLeft) - parseFloat(getComputedStyle(node).paddingRight);
          if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('Page overflows horizontally');
          if (editor.getBoundingClientRect().width < contentWidth(daily) - 2) issues.push('Timetable editor is constrained to a narrow column');
          for (const form of settings.querySelectorAll('form')) {
            if (visible(form) && !bounded(form, settings)) issues.push('Form escapes settings: ' + form.id);
          }
          for (const row of editor.querySelectorAll('.template-block-row')) {
            if (!bounded(row, editor)) issues.push('Time block escapes its editor');
            const controls = [...row.querySelectorAll('input,select,button')].filter(visible);
            for (let i = 0; i < controls.length; i++) {
              const control = controls[i], a = control.getBoundingClientRect();
              if (!bounded(control, row)) issues.push('Time block control escapes its row');
              if (a.height < 43) issues.push('Time block control is too short for touch');
              for (const other of controls.slice(i + 1)) {
                const b = other.getBoundingClientRect();
                if (Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1) {
                  issues.push('Time block controls overlap');
                }
              }
            }
            if (innerWidth <= 390 && [...row.querySelectorAll('.template-mobile-label')].some(label => !visible(label) || label.getBoundingClientRect().height < 10)) issues.push('Phone time-block labels are hidden');
          }
          for (const button of settings.querySelectorAll('[data-timetable-settings-target]')) {
            if (!bounded(button, settings) || button.getBoundingClientRect().height < 43) issues.push('Section shortcut is not a usable touch target');
          }
          return {width:innerWidth, editorWidth:editor.getBoundingClientRect().width, issues};
        });
        report.push({theme, ...geometry});
        if (artifactDir) {
          fs.writeFileSync(path.join(artifactDir, 'geometry.json'), JSON.stringify(report, null, 2));
          // The desktop shell scrolls inside its main area. Capture visible
          // sections instead of a tall element whose offscreen content is clipped.
          for (const [section, id] of [['school-day','timetableSchoolDay'],['daily-timetable','timetableDailySchedule'],['calendar-dates','timetableCalendarDates']]) {
            await page.locator('#' + id + ' [tabindex="-1"]').first().evaluate(node => node.scrollIntoView({block:'start', behavior:'instant'}));
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await page.screenshot({path:path.join(artifactDir, `${theme}-${width}-${section}.png`), animations:'disabled'});
          }
        }
        assert.deepEqual(geometry.issues, [], `${engineName} ${theme} timetable settings at ${width}px`);
      }
    }
  } finally {
    await page.setViewportSize(originalViewport);
    await page.evaluate(value => window.DashboardAppearance.select(value), originalTheme);
  }
}

async function checkSelfService(page, role) {
  if(role==='PRINCIPAL')await page.locator('#principalOpenHelp').click();
  const dialog=page.locator('dialog.ag-service');
  for(const [label,expected] of [['Signed-in devices','This session'],['Support tickets','Service history']]){
    if (!await page.locator('#attendigoHelpPanel').isVisible()) await page.locator('#attendigoHelpLauncher').click();
    if (await page.locator('#attendigoHelpTourBack').isVisible()) await page.locator('#attendigoHelpTourBack').click();
    await page.getByRole('button',{name:label,exact:true}).click();
    await dialog.getByText(expected,{exact:true}).waitFor({timeout:8000});
    if(role==='STUDENT' && label==='Signed-in devices'){
      await dialog.getByText('Recognize this browser',{exact:true}).click();
      await dialog.getByRole('button',{name:'Recognize device'}).click();
      await dialog.getByText('Recognized · Personal phone',{exact:true}).waitFor({timeout:8000});
      await dialog.getByRole('button',{name:'Remove recognition'}).click();
      await dialog.getByText(/Recognition removed/).waitFor({timeout:8000});
    }
    if(role==='STUDENT' && label==='Support tickets'){
      await dialog.getByRole('button',{name:'Create ticket'}).click();
      await dialog.getByText(/^Created ticket /).waitFor({timeout:8000});
    }
    assert.ok(await dialog.evaluate(x=>x.scrollWidth<=x.clientWidth+1),role+' '+label+' must fit');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await dialog.waitFor({state:'detached'});
  }
  if(role==='PRINCIPAL')await page.locator('#principalOverviewNav').click();
  console.log(role+' session and support dialogs passed');
}

async function main() {
  const url = process.env.DATABASE_URL;
  assert.ok(url && new URL(url).pathname === '/school_attendance_test' && ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
    'Refusing browser E2E outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signingKeyB64 = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
  assert.ok(['chromium', 'webkit', 'firefox'].includes(engineName), 'Choose a supported browser engine');
  const useTls = engineName !== 'chromium';
  // Keep the upstream below the Linux ephemeral port range. Let the OS
  // allocate the proxy socket to avoid races with outbound test connections.
  const appPort = 20100 + Math.floor(Math.random() * 4000);
  const pool = new Pool({ connectionString: url, max: 8 });

  const tag = crypto.randomBytes(4).toString('hex');
  const schoolCode = 'PWUOF_' + tag.toUpperCase();
  const password = 'OfflineTest!Password123';
  const passwordHash = await hashPassword(password);
  const platformUsername = 'pw_platform_' + tag;
  await pool.query('INSERT INTO platform_users(username, display_name, password_hash) VALUES($1,$2,$3)',
    [platformUsername, 'Workspace test platform admin', passwordHash]);
  const today = manilaDate();
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  const historyDates = [2, 1].map(days =>
    new Date(new Date(today + 'T00:00:00Z').getTime() - days * 86400000).toISOString().slice(0, 10));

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

  const adminOb = (await pool.query(`INSERT INTO staff_official_business_requests
    (school_id,staff_user_id,department_id,purpose,destination,starts_at,ends_at,status)
    VALUES($1,$2,$3,'Synthetic personal OB','School division office',NOW()+interval '60 days',NOW()+interval '60 days 1 hour','PENDING_ADMIN')
    RETURNING request_id`,[schoolId,schoolAdmin.userId,deptId])).rows[0].request_id;

  // Enroll student with "Grade 7" while Period uses "7" to prove normalized grade matching works end-to-end!
  const studentId = 'PWSTU-' + tag;
  const studentQr = crypto.randomUUID();
  await pool.query(
    "INSERT INTO students(student_id, school_id, full_name, last_name, first_name, grade_level, section, sex, parent_mobile, qr_token, active) VALUES($1,$2,'Playwright Learner','Learner','Playwright','Grade 7','B','FEMALE','09000000001',$3,TRUE)",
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
  for (const date of historyDates) {
    await pool.query(
      `INSERT INTO attendance_events(event_id, school_id, device_id, student_id, attendance_scope, event_type, occurred_at_device, school_date)
       VALUES($1,$2,'browser-fixture',$3,'SCHOOL','TIME_IN',$4::date + TIME '08:00',$4)`,
      [crypto.randomUUID(), schoolId, studentId, date]
    );
  }

  // Valid PNG, including the IDAT checksum verified by the Firefox image decoder.
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  for (const [kind,id] of [['STAFF',teacher.userId],['STUDENT',studentId]]) {
    await pool.query(`INSERT INTO official_profile_photos(school_id,subject_kind,subject_id,original_data,image_data,thumb_data,original_mime,image_mime,modified_by_user_id)
      VALUES($1,$2,$3,$4,$4,$4,'image/png','image/png',$5)`,[schoolId,kind,id,photo,schoolAdmin.userId]);
  }

  // Explicit operating day makes the synthetic scenario deterministic on weekends.
  await pool.query('INSERT INTO school_operating_days(school_id,weekday,is_operating_day) VALUES($1,$2,TRUE) ON CONFLICT(school_id,weekday) DO UPDATE SET is_operating_day=TRUE', [schoolId, weekday]);

  // Active full-day class period for Teacher (uses "Grade 7" / "B" matching enrolled learner)
  const periodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 1','General Science','Grade 7','B','00:01','23:59',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolId, periodId, weekday]);
  await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolId, periodId, teacher.userId]);

  // Keep the Student QR success case separate from the manual register finalized below.
  // A finalized register must continue to reject later QR check-ins.
  const qrPeriodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 4','Offline QR Science','Grade 7','B','00:01','23:59',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolId, qrPeriodId, weekday]);
  await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolId, qrPeriodId, teacher.userId]);

  // Genuinely empty assigned class period (0 enrolled learners) to verify genuinely-empty vs missing-cache handling
  const emptyPeriodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 3','Empty Elective','Grade 8','EmptySec','00:01','23:59',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolId, emptyPeriodId, weekday]);
  await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolId, emptyPeriodId, teacher.userId]);

  // Unscheduled class period (different weekday) to verify schedule-policy enforcement
  const otherWeekday = (weekday + 2) % 7;
  const unscheduledPeriodId = (await pool.query(
    `INSERT INTO class_periods(school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
     VALUES($1,$2,'Period 2','World History','Grade 7','B','10:00','11:00',TRUE) RETURNING period_id`,
    [schoolId, deptId]
  )).rows[0].period_id;
  await pool.query('INSERT INTO class_period_days(school_id, period_id, weekday) VALUES($1,$2,$3)', [schoolId, unscheduledPeriodId, otherWeekday]);
  await pool.query('INSERT INTO teacher_period_assignments(school_id, period_id, teacher_user_id) VALUES($1,$2,$3)', [schoolId, unscheduledPeriodId, teacher.userId]);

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

  let transportOffline = false;
  let serverOutage = false;
  const handleProxy = (req, res) => {
    if (transportOffline) {
      if (useTls) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close' });
        res.end('{"ok":false,"dbAvailable":false,"offline":true}');
      } else {
        req.socket.destroy();
      }
      return;
    }
    const pathname = new URL(req.url, origin).pathname;
    if (serverOutage && ['/principal.html', '/api/offline/reachability', '/api/auth/me'].includes(pathname)) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end('{"ok":false,"dbAvailable":false}');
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
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
  const origin = `${useTls ? 'https' : 'http'}://localhost:${proxy.address().port}`;

  let browser;
  const rolesVerified = [];
  const paritySnapshots = {};

  async function captureNativeSignature(page) {
    return page.evaluate(() => ({
      pathname: location.pathname,
      visibility: document.documentElement.style.visibility || '',
      hasOverlayReplacement: Boolean(document.getElementById('attendigo-inline-offline') || document.getElementById('offline-authorized-workspace')),
      hasLockNotice: Boolean(document.getElementById('attendigoOfflineLockNotice')),
      syncCenterPresent: Boolean(document.getElementById('connectionStatus')),
      syncCenterVisible: Boolean(document.getElementById('connectionStatus') && !document.getElementById('connectionStatus').hidden),
      legacyReadinessHidden: !document.getElementById('offlineDeviceReadiness') || document.getElementById('offlineDeviceReadiness').hidden === true,
      schoolTitle: (document.getElementById('schoolTitle')?.textContent || document.getElementById('studentSchoolName')?.textContent || document.getElementById('parentSchoolName')?.textContent || '').trim(),
      sidebarCount: document.querySelectorAll('.side-nav .nav-item:not([hidden]), #principalNavigation .principal-nav-item:not([hidden])').length,
      uiTheme: document.documentElement.dataset.uiTheme || document.documentElement.dataset.theme || 'light',
      scrollY: Math.round(window.scrollY),
      bodyText: (document.body.textContent || '').slice(0, 6000)
    }));
  }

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

  try {
    await waitForServer(`http://127.0.0.1:${appPort}`);
    if (engineName === 'chromium') {
      browser = await playwright.chromium.launch({
        headless: true,
        ...(process.env.CI !== 'true' && fs.existsSync('/usr/bin/google-chrome') ? { executablePath: '/usr/bin/google-chrome' } : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage']
      });
    } else {
      browser = await playwright[engineName].launch({ headless: true, timeout: 45000 });
    }

    // The cinematic landing keeps credentials hidden until the user explicitly
    // opens the form. Exercise that real path rather than bypassing the UI.
    async function exposeSignInForm(page) {
      const openCinemaSignIn = page.locator('#attendigoCinemaOpen');
      if (await openCinemaSignIn.count()) {
        await openCinemaSignIn.waitFor({ state: 'visible', timeout: 15000 });
        assert.equal(await page.locator('#loginForm').isVisible(), false,
          'cinematic landing should not display the credential form before Sign in');
        await openCinemaSignIn.click();
        await page.locator('#loginForm').waitFor({ state: 'visible', timeout: 15000 });
        assert.equal(await page.locator('#attendigoCinemaVideo').evaluate(video => video.paused), true,
          'cinematic video must pause while the credential form is open');
      }
    }

    async function testRoleSeamlessOfflineFlow({ roleName, mode = 'school', username, expectedPath, waitExtraOnline, afterColdOffline }) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', ignoreHTTPSErrors: useTls });
      let phase = 'sign-in';
      try {
        const onlinePage = await context.newPage();
        await onlinePage.goto(origin + '/portal-login.html', { waitUntil: 'domcontentloaded' });
        await exposeSignInForm(onlinePage);
        await onlinePage.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 15000 });
        if (mode === 'student') await onlinePage.click('#studentMode');
        await onlinePage.fill('#schoolCode', schoolCode);
        await onlinePage.fill('#username', username);
        await onlinePage.fill('#password', password);

        // Verify non-blocking sign-in (navigates immediately, never displays "Preparing offline access…")
        const signIn = onlinePage.locator('#signInButton');
        const actionabilityStart = Date.now();
        await signIn.click({ trial: true, timeout: 15000 });
        const loginStart = Date.now();
        const loginPhases = { actionabilityWaitMs: loginStart - actionabilityStart };
        const isLogin = request => request.method()==='POST' && /^\/api\/auth\/(school|student)\/login$/.test(new URL(request.url()).pathname);
        const isDestination = request => request.isNavigationRequest() && new URL(request.url()).pathname===expectedPath;
        const onRequest = request => {
          if(isLogin(request))loginPhases.authRequestMs=Date.now()-loginStart;
          if(isDestination(request))loginPhases.navigationRequestMs=Date.now()-loginStart;
        };
        const onResponse = response => {
          if(isLogin(response.request()))loginPhases.authResponseMs=Date.now()-loginStart;
          if(isDestination(response.request()))loginPhases.navigationResponseMs=Date.now()-loginStart;
        };
        onlinePage.on('request',onRequest);onlinePage.on('response',onResponse);
        let loginDurationMs;
        try {
          await Promise.all([
            // Preserve the original strict six-second foreground navigation gate.
            onlinePage.waitForURL(u => u.pathname === expectedPath, { timeout: 20000, waitUntil: 'commit' }).then(()=>{loginPhases.navigationCommitMs=Date.now()-loginStart;}),
            signIn.click({ noWaitAfter: true }).then(()=>{loginPhases.clickCompleteMs=Date.now()-loginStart;})
          ]);
          loginDurationMs=Date.now()-loginStart;
        } finally {
          onlinePage.off('request',onRequest);onlinePage.off('response',onResponse);
          // Role and elapsed times only; never record credentials or tokens.
          console.log('Sign-in phase timing '+engineName+' '+roleName+' '+JSON.stringify(loginPhases));
        }
        assert.ok(loginDurationMs < 6000, `${roleName} non-blocking sign-in took too long (${loginDurationMs}ms)`);

        phase = 'service-worker setup';
        // Ensure the current Service Worker controls this origin and warms the native portal shell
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
          if (swRelease === EXPECTED_SW_RELEASE) break;
          await onlinePage.waitForTimeout(250);
        }
        assert.equal(swRelease, EXPECTED_SW_RELEASE, 'SW must match ' + EXPECTED_SW_RELEASE + ' for ' + roleName);

        phase = 'verified lease, encrypted snapshot and cached shell';
        // Wait for verified cryptographic lease + complete encrypted snapshot + SW-confirmed cached native shell & assets
        await waitForAsyncBrowserValue(onlinePage, async ({ expectedRoute, expectedRole }) => {
          const readiness = window.AttendigoOfflineLifecycle?.getReadiness?.();
          if (readiness?.status !== 'READY' || readiness.role !== expectedRole) return false;
          if (readiness?.complete !== true || readiness?.shellCached !== true) return false;
          if (!Number(readiness?.assetSummary?.cachedCount || 0)) return false;
          const cachedShell = await caches.match(expectedRoute);
          const cachedLogin = await caches.match('/portal-login.html');
          if (!cachedShell || !cachedLogin) return false;
          const loginDocument = new DOMParser().parseFromString(await cachedLogin.text(), 'text/html');
          for (const asset of ['portal-login.js','attendigo-install.js']) {
            const url = loginDocument.querySelector('script[src^="/' + asset + '?v="]')?.getAttribute('src');
            if (!url || !await caches.match(url)) return false;
          }
          const claims = await window.AttendigoOfflineAuthorizationStore?.authorize(expectedRole);
          const snapshot = claims ? await window.AttendigoOfflineSnapshots?.read(claims) : null;
          return Boolean(claims?.role === expectedRole && snapshot?.role === expectedRole &&
            snapshot.schoolId === claims.schoolId && snapshot.accountId === claims.accountId);
        }, { expectedRoute: expectedPath, expectedRole: roleName === 'TEACHER_QR' ? 'TEACHER' : roleName },
        { timeout: 30000, message: roleName + ' signed lease, snapshot and cached shell' });
        if (waitExtraOnline) {
          phase = 'authenticated online workflow';
          await waitExtraOnline(onlinePage);
        }
        await onlinePage.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

        // Wait for document to become visible (session-guard revealed native portal)
        await onlinePage.waitForFunction(() => document.documentElement.style.visibility !== 'hidden', null, { timeout: 15000 });

        phase = 'role-scoped interactive help';
        const helpTopics = require('../public/attendigo-help-topics');
        const ownWorkspace = helpTopics.forRole(roleName).find(topic => topic.workspace);
        await onlinePage.locator('#attendigoHelpLauncher').waitFor({ state: 'attached', timeout: 15000 });
        const guidePolicy = await onlinePage.evaluate(async () => {
          const response = await fetch('/api/help/config', { cache: 'no-store' });
          return { status: response.status, ...(await response.json()) };
        });
        assert.equal(guidePolicy.status, 200, roleName + ' help policy authentication');
        assert.equal(guidePolicy.revision, helpTopics.revision, roleName + ' help catalog revision');
        const workspaceIds = guidePolicy.activeIds.filter(id => id.startsWith('workspace-'));
        assert.deepEqual(workspaceIds, [ownWorkspace.id], roleName + ' only receives its own workspace tour');
        if (roleName === 'STUDENT' || roleName === 'PARENT') assert.equal(guidePolicy.aiEnabled, false);

        phase = 'own sessions and school support';
        await checkSelfService(onlinePage,roleName);
        phase = 'authenticated layout';
        // Check each authenticated role, not just the final Gatekeeper session.
        if (process.env.ATTENDIGO_UI_LAYOUT_AUDIT === '1') {
          const layoutAudit=require('./support/responsive-portal-geometry.cjs');
          await layoutAudit.auditAuthenticatedPortal(onlinePage, roleName, engineName);
          if(roleName==='TEACHER')await layoutAudit.auditLeaveRequest(onlinePage,engineName);
        }

        // Capture online native signature & probe
        await onlinePage.evaluate(() => {
          window.__offlineInPageProbe = 'original-native-document';
          window.scrollTo({ top: 120, behavior: 'instant' });
        });
        await onlinePage.waitForTimeout(150);
        const onlineSig = await captureNativeSignature(onlinePage);
        assert.equal(onlineSig.hasOverlayReplacement, false, roleName + ' online must have no replacement overlay');
        assert.equal(onlineSig.syncCenterVisible, true, roleName + ' must display Attendance Sync Center');
        assert.equal(onlineSig.legacyReadinessHidden, true, roleName + ' must hide legacy readiness banner');

        phase = 'online to offline transition';
        // 1) LIVE ONLINE -> OFFLINE TRANSITION + SIMULATED STANDBY/RESUME
        // Must NEVER replace the native dashboard DOM, hide the page, or reset scroll!
        transportOffline = true;
        if (engineName !== 'webkit') await context.setOffline(true);
        await onlinePage.evaluate(async () => {
          await window.AttendigoConnectivity?.probe?.({ trigger: 'e2e-offline' });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await onlinePage.waitForTimeout(500);

        const liveOfflineSig = await captureNativeSignature(onlinePage);
        assert.equal(liveOfflineSig.pathname, onlineSig.pathname, roleName + ' live offline must preserve exact pathname');
        assert.equal(liveOfflineSig.visibility, '', roleName + ' live offline/standby must NEVER blank/hide native dashboard');
        assert.equal(liveOfflineSig.hasOverlayReplacement, false, roleName + ' live offline must NEVER replace DOM with overlay');
        assert.equal(liveOfflineSig.hasLockNotice, false, roleName + ' live offline must NOT lock an already-verified session');
        assert.equal(liveOfflineSig.syncCenterVisible, true, roleName + ' Sync Center must remain visible offline');
        assert.equal(liveOfflineSig.schoolTitle, onlineSig.schoolTitle, roleName + ' school branding title must remain identical');
        if (roleName === 'SCHOOL_ADMIN') {
          assert.equal(await onlinePage.locator('#classQrAdminMonitorNav').isVisible(), false);
          assert.equal(await onlinePage.locator('#academicAdminNav').isVisible(), false);
          assert.equal(await onlinePage.locator('#adminOverviewStudents').textContent(), 'Offline');
        } else {
          assert.equal(liveOfflineSig.sidebarCount, onlineSig.sidebarCount, roleName + ' navigation count must remain identical');
        }
        assert.ok(Math.abs(liveOfflineSig.scrollY - onlineSig.scrollY) <= 4, roleName + ` scroll position must remain preserved (before=${onlineSig.scrollY}, after=${liveOfflineSig.scrollY})`);
        assert.equal(await onlinePage.evaluate(() => window.__offlineInPageProbe), 'original-native-document',
          roleName + ' must retain the exact original document across offline/standby transitions');

        phase = 'offline cold reopen and reconnect';
        // 2) TRUE COLD BROWSER / PWA REOPEN WHILE OFFLINE (tab closed, empty sessionStorage, opened from '/')
        await onlinePage.close();
        const coldPage = await context.newPage();
        await coldPage.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        await coldPage.waitForURL(u => u.pathname === expectedPath, { timeout: 20000 });
        const leaseRole = roleName === 'TEACHER_QR' ? 'TEACHER' : roleName;
        await coldPage.waitForFunction(role => {
          const context = window.__attendigoOfflineContext;
          return document.documentElement.style.visibility !== 'hidden' && context?.claims?.role === role;
        }, leaseRole, { timeout: 20000 });
        if (roleName === 'PRINCIPAL') {
          await coldPage.waitForFunction(title => {
            return document.getElementById('schoolTitle')?.textContent === title &&
              document.getElementById('generatedAt')?.textContent?.startsWith('Cached snapshot');
          }, onlineSig.schoolTitle, { timeout: 10000 });
        }
        await coldPage.waitForTimeout(400);

        const coldSig = await captureNativeSignature(coldPage);
        const hasPriorToken = await coldPage.evaluate(() => Boolean(sessionStorage.getItem('schoolAttendance.accessToken')));
        assert.equal(hasPriorToken, false, roleName + ' cold reopen must start with no sessionStorage accessToken');
        assert.equal(coldSig.pathname, expectedPath, roleName + ' cold reopen must land on canonical native route');
        assert.equal(coldSig.hasOverlayReplacement, false, roleName + ' cold reopen must render native dashboard, NOT replacement overlay');
        assert.equal(coldSig.hasLockNotice, false, roleName + ' cold reopen with valid lease must NOT show lock notice');
        assert.equal(coldSig.syncCenterVisible, true, roleName + ' cold reopen must display Attendance Sync Center');
        assert.equal(coldSig.legacyReadinessHidden, true, roleName + ' cold reopen must keep legacy readiness hidden');
        assert.equal(coldSig.bodyText.includes('Device storage unavailable'), false, roleName + ' must not show false storage error');
        assert.equal(coldSig.bodyText.includes('Grade Grade'), false, roleName + ' must not duplicate Grade prefix');
        if (onlineSig.schoolTitle) {
          assert.equal(coldSig.schoolTitle, onlineSig.schoolTitle, roleName + ' cold reopen must preserve school title');
        }
        if (onlineSig.sidebarCount > 0 && roleName !== 'SCHOOL_ADMIN') {
          assert.equal(coldSig.sidebarCount, onlineSig.sidebarCount, roleName + ' cold reopen must preserve native navigation items');
        }

        paritySnapshots[roleName] = {
          path: expectedPath,
          loginDurationMs,
          schoolTitle: coldSig.schoolTitle,
          sidebarCount: coldSig.sidebarCount,
          syncCenterVisible: coldSig.syncCenterVisible,
          zeroOverlayReplacement: true,
          scrollPreserved: liveOfflineSig.scrollY === onlineSig.scrollY
        };

        let resultData = null;
        if (afterColdOffline) {
          phase = 'offline role actions';
          resultData = await afterColdOffline(coldPage, context);
        }

        // 3) SEAMLESS RECONNECT: restores online connectivity in-place without replacing UI
        phase = 'reconnection';
        await coldPage.evaluate(() => { window.__reconnectProbe = 'same-native-doc'; });
        transportOffline = false;
        if (engineName !== 'webkit') await context.setOffline(false);
        await coldPage.evaluate(async () => {
          await window.AttendigoConnectivity?.probe?.({ trigger: 'e2e-reconnect' });
        });
        await coldPage.waitForFunction(() => window.AttendigoConnectivity?.isOnline?.() === true, null, { timeout: 15000 });
        assert.equal(await coldPage.evaluate(() => window.__reconnectProbe), 'same-native-doc',
          roleName + ' reconnect must recover in-place without disruptive page reload');

        rolesVerified.push(roleName === 'TEACHER_QR' ? 'TEACHER' : roleName);
        return { page: coldPage, context, resultData };
      } catch (err) {
        transportOffline = false;
        console.error('Seamless native offline role failure:', roleName, phase);
        if (process.env.GITHUB_ACTIONS === 'true') {
          console.error(`::error title=Offline role acceptance::${engineName} ${roleName} stopped during ${phase}`);
        }
        await context.close();
        throw err;
      }
    }

    // 1. SCHOOL_ADMIN (native /portal.html)
    const platformContext = await browser.newContext({ ignoreHTTPSErrors: useTls });
    try {
      const platformPage = await platformContext.newPage();
      // Exercise immediate sign-in while optional landing media loads. Keep the
      // full load event and its original 30-second deadline as a separate gate.
      await Promise.all([
        platformPage.goto(origin + '/portal-login.html?mode=platform', { waitUntil: 'load', timeout: 30000 }),
        platformPage.locator('#attendigoCinemaOpen').waitFor({ state: 'visible', timeout: 15000 })
          .then(() => exposeSignInForm(platformPage))
      ]);
      const loginHeaders=(await platformPage.request.get(origin + '/portal-login.html?mode=platform')).headers();
      assert.match(loginHeaders['content-security-policy'], /(?:^|; )form-action 'self'(?:;|$)/);
      await platformPage.fill('#username', platformUsername);
      await platformPage.fill('#password', password);
      await platformPage.click('#signInButton');
      await platformPage.locator('#platformWorkspace').waitFor({state:'visible'});
      await platformPage.locator('#platformSchoolCount').waitFor({state:'visible'});
      await platformPage.locator('#attendigoHelpLauncher').waitFor({state:'attached',timeout:15000});
      await checkSelfService(platformPage,'SUPER_ADMIN');
      await platformPage.locator('.ag-summary summary').click();
      await platformPage.locator('.ag-summary').getByText('Recorded this month').waitFor({timeout:8000});
      await platformPage.locator('.ag-summary summary').click();
      await platformPage.locator('#platformPlansNav').click();
      await platformPage.locator('#platformPlansSchool').selectOption(schoolId,{timeout:8000});
      await platformPage.getByRole('button',{name:'Billing & Subscriptions',exact:true}).click();
      const ledger=platformPage.locator('dialog.ag-service');
      await ledger.getByText('Playwright Offline High School',{exact:true}).waitFor({timeout:8000});
      await ledger.getByText('Subscription renewals',{exact:true}).waitFor({timeout:8000});
      assert.equal(await ledger.locator('[name=currentPassword]').count(),0);
      await ledger.getByRole('button',{name:'Close',exact:true}).click();
      await ledger.waitFor({state:'detached'});
      await platformPage.getByRole('button',{name:'School Data Management',exact:true}).click();
      const recordsDialog=platformPage.locator('dialog.ag-service');
      await recordsDialog.getByText('Export school data',{exact:true}).waitFor({timeout:8000});
      await recordsDialog.getByText('Data retention',{exact:true}).waitFor({timeout:8000});
      assert.equal(await recordsDialog.locator('[name=currentPassword]').count(),2);
      assert.equal(await recordsDialog.locator('[name=billingStart]').count(),0);
      await recordsDialog.getByRole('button',{name:'Close',exact:true}).click();
      await platformPage.locator('#sidebar [data-view="platform"]').click();
      const guideResponse = await platformPage.request.get(origin + '/api/platform/help/config');
      assert.equal(guideResponse.status(), 200);
      const guidePolicy = await guideResponse.json();
      assert.deepEqual([...guidePolicy.activeIds].sort(), ['platform-reliability','platform-schools','workspace-platform']);
      const catalog = require('../public/attendigo-help-topics');
      for (const id of guidePolicy.activeIds) {
        assert.equal(guidePolicy.topicRevisions[id], catalog.topicRevisions[id]);
      }
      await platformPage.locator('#attendigoHelpLauncher').click();
      await platformPage.locator('#attendigoHelpTourEntry').click();
      await platformPage.locator('.ah-tour-choice[data-tour-topic="platform-reliability"]').click();
      const coach = platformPage.locator('.ah-tour-coach');
      await coach.getByText('Step 1 of 5', {exact:true}).waitFor({state:'visible'});
      await platformPage.locator('#platformReliabilityNav').click();
      await coach.getByText('Step 2 of 5', {exact:true}).waitFor({state:'visible'});
      await platformPage.locator('#platformReliabilityFiltersToggle').click();
      await coach.getByRole('button', { name:'Next', exact:true }).click();
      await coach.getByText('Step 3 of 5', {exact:true}).waitFor({state:'visible'});
      await platformPage.locator('#platformReliability_status').waitFor({state:'visible'});
      await platformPage.locator('.ah-tour-ring').waitFor({state:'visible'});
      await coach.getByRole('button', { name:'Exit on-screen guide' }).click();
      await platformPage.locator('#attendigoHelpClose').click();
      await platformPage.locator('#attendigoHelpPanel').waitFor({ state: 'hidden' });
      // Exercise the real role, page shell and resource API at phone width.
      // A working diagnostics graph alone used to pass with no cost panel.
      const originalSize = platformPage.viewportSize();
      await platformPage.setViewportSize({width:390,height:844});
      const costs = platformPage.locator('#platformResourceHost');
      await costs.locator('#meters .tile').first().waitFor({state:'visible'});
      assert.equal(await costs.count(), 1);
      assert.equal(await costs.locator('#meters .tile').count(), 4);
      assert.equal(await costs.locator('#webPlot button').count(), 24);
      await costs.locator('[data-days="7"]').click();
      assert.equal(await costs.locator('#dbPlot button').count(), 7);
      await costs.locator('#configure').click();
      await costs.locator('#budget').fill('1700');
      assert.match(await costs.locator('#period').innerText(), /Unsaved preview/);
      await costs.locator('#reset').click();
      assert.doesNotMatch(await costs.locator('#period').innerText(), /Unsaved preview/);
      await costs.locator('#edit > summary').click();
      assert.equal(await costs.evaluate(host => {
        const hero = document.getElementById('platformReliabilityRefresh');
        const box = host.getBoundingClientRect();
        return box.width > 0 && box.bottom <= hero.getBoundingClientRect().top &&
          box.left >= 0 && box.right <= window.innerWidth + 1;
      }), true, 'Cost panel should fit above diagnostics on mobile');
      await platformPage.setViewportSize(originalSize);
      assert.equal(guidePolicy.aiEnabled, false);
      assert.equal((await platformPage.request.get(origin + '/api/help/config')).status(), 401);
      assert.equal((await platformPage.request.get(origin + '/api/school-years/active-enrollment')).status(), 401);
      const forbidden = await platformPage.request.get(origin + '/portal.html?view=classroomToolkit', {maxRedirects:0});
      assert.equal(forbidden.status(), 302);
      assert.equal(forbidden.headers().location, '/portal.html');
      if (process.env.ATTENDIGO_UI_LAYOUT_AUDIT === '1') {
        await platformPage.locator('#sidebar [data-view="platform"]').click();
        await platformPage.locator('#platformSchoolsInsight').waitFor({state:'visible'});
        await require('./support/responsive-portal-geometry.cjs').auditAuthenticatedPortal(platformPage, 'SUPER_ADMIN', engineName);
      }
      console.log(engineName + ' authenticated Super Admin platform and school boundary passed');
    } finally {
      await platformContext.close();
    }

    const staffingTeacher = await mkStaff('TEACHER', 'pw_staffing_' + tag);
    const adminRun = await testRoleSeamlessOfflineFlow({
      roleName: 'SCHOOL_ADMIN',
      username: schoolAdmin.username,
      expectedPath: '/portal.html',
      waitExtraOnline: async page => {
        await page.waitForFunction(() => document.getElementById('adminOverviewStudents').textContent === '1');
        await page.waitForFunction(() => document.getElementById('adminScheduledCount').textContent === '3');
        const schedule = await (await page.request.get(origin + '/api/class-qr/today')).json();
        const notDue = schedule.classes.filter(period => period.registerStatus === 'NOT_DUE').length;
        assert.equal(await page.locator('#adminNotDueCount').textContent(), String(notDue));
        assert.equal(await page.locator('#schedulesNav .nav-label').textContent(), 'School Schedule Settings');
        const obApi = origin + '/api/staff-attendance/official-business';
        const personalOb = await page.request.get(obApi + '?scope=department');
        assert.equal(personalOb.status(), 200);
        const payload = await personalOb.json();
        assert.equal(payload.requests.length, 1);
        assert.equal(payload.requests[0].requestId, adminOb);
        assert.equal(Object.hasOwn(payload.requests[0], 'coverageSummary'), false);
        assert.equal(Object.hasOwn(payload.summary, 'coverageRequired'), false);
        assert.equal((await page.request.get(obApi + '/' + adminOb + '/coverage')).status(), 403);
        assert.equal((await page.request.get(origin + '/api/gate/my-activity')).status(), 403);
        await page.locator('#myGateAttendanceNav').evaluate(node => node.click());
        await page.locator('#obList').getByText('Synthetic personal OB', {exact:true}).waitFor({state:'visible'});
        assert.equal(await page.locator('#obSummaryGrid [data-ob-filter="coverage_required"]').count(), 0);
        await page.locator('#dashboardNav').evaluate(node => node.click());
        assert.equal(await page.locator('#adminSardoDisclosure').isVisible(), true);
        const sardo = await page.request.get(origin + '/api/sardo');
        assert.equal(sardo.status(), 200);
        assert.match(sardo.headers()['cache-control'], /no-store/);
        const followup = await page.request.post(origin + '/api/sardo/followup', { data: {} });
        assert.equal(followup.status(), 403);
        await page.locator('#adminDashboardCard a[href*="attendance=NOT_DUE"]').click();
        await page.waitForFunction(() => document.getElementById('message').dataset.state === 'success');
        assert.equal(await page.locator('#classQrAttendanceFilter').inputValue(), 'NOT_DUE');
        assert.equal(await page.locator('#classRows tr:has(.class-qr-status)').count(), notDue);
        await page.locator('#dashboardNav').click();
        const yearResponse = await page.request.get(origin + '/api/school-years/active-enrollment');
        assert.deepEqual((await yearResponse.json()).enrollment, {schoolYearId:syId,label:'2026-2027-' + tag,enrolled:1});
        const forbidden = await page.request.get(origin + '/portal.html?view=classroomToolkit', {maxRedirects:0});
        assert.equal(forbidden.status(), 302);
        assert.equal(forbidden.headers().location, '/portal.html');
        for (const id of ['classroomToolkitNav', 'plannerNav', 'classAttendanceNav', 'ecrNav', 'sf9Nav', 'teacherLunchQrNav']) {
          assert.equal(await page.locator('#' + id).isVisible(), false, id + ' must be hidden for School Admin');
        }
        const monitor = '/portal.html?view=classQrMonitor&attendance=SCHEDULED';
        assert.equal((await page.request.get(origin + monitor, {maxRedirects:0})).status(), 200);
        await page.locator('#adminDashboardCard a[href*="attendance=SCHEDULED"]').click();
        assert.equal(new URL(page.url()).searchParams.get('attendance'), 'SCHEDULED');
        await page.waitForFunction(() => document.getElementById('message').dataset.state === 'success');
        assert.equal(await page.locator('#classQrAttendanceFilter').inputValue(), 'SCHEDULED');
        assert.equal(await page.locator('#classRows tr').count(), 3);
        const openClass = (await pool.query(`INSERT INTO class_periods
          (school_id, department_id, period_name, subject_name, grade_level, section, start_time, end_time, active)
          VALUES($1,$2,'Staffing check','Media Literacy','Grade 9','Staffing','08:00','09:00',TRUE) RETURNING period_id`,
          [schoolId, deptId])).rows[0].period_id;
        await pool.query('INSERT INTO class_period_days(school_id,period_id,weekday) VALUES($1,$2,$3)',[schoolId,openClass,weekday]);
        try {
          await page.locator('#dashboardNav').click();
          await page.waitForFunction(() => document.getElementById('adminUnassignedCount').textContent === '1');
          await page.locator('#adminDashboardCard a[href*="staffing=unassigned"]').click();
          await page.locator('#scheduleTabregular').waitFor({state:'visible'});
          assert.equal(await page.locator('#scheduleTabweekly').isVisible(), false);
          assert.equal(await page.locator('#weeklyTimetableWorkspace').isVisible(), false);
          assert.equal(await page.locator('#showScheduleForm').isVisible(), false);
          const recurring = page.locator(`tr[data-schedule-period-id="${openClass}"]`);
          const selectTeacher = recurring.getByRole('combobox');
          await selectTeacher.selectOption(staffingTeacher.userId);
          assert.equal(await recurring.locator('[data-edit-period], [data-delete-period]').count(), 0);
          const reason = 'Department Head unavailable for this fixture';
          const originHeaders = {origin};
          const assignment = origin + '/api/periods/' + openClass + '/assignments';
          assert.equal((await page.request.post(assignment,{headers:originHeaders,data:{teacherUserId:staffingTeacher.userId}})).status(),400);
          assert.equal((await page.request.patch(origin + '/api/periods/' + openClass,{headers:originHeaders,data:{}})).status(),403);
          await recurring.getByRole('button',{name:'Assign',exact:true}).click();
          const override = page.getByRole('dialog',{name:'Confirm staffing override'});
          await override.getByLabel('Reason').fill(reason);
          const assignTeacher = override.getByRole('button',{name:'Assign teacher',exact:true});
          // Validate pointer actionability before exercising keyboard submission in Firefox.
          if (engineName === 'firefox') {
            await assignTeacher.click({trial:true});
            await assignTeacher.focus();
          }
          await Promise.all([
            page.waitForResponse(response => response.url().endsWith(`/api/periods/${openClass}/assignments`) && response.request().method() === 'POST' && response.ok()),
            engineName === 'firefox' ? assignTeacher.press('Enter') : assignTeacher.click()
          ]);
          await recurring.waitFor({state:'detached'});
          const audit = await pool.query("SELECT details FROM audit_logs WHERE school_id=$1 AND entity_id=$2 AND action='SCHOOL_ADMIN_ASSIGN_TEACHER_PERIOD'",[schoolId,staffingTeacher.userId+':'+openClass]);
          assert.equal(audit.rows[0].details.reason,reason);
          await page.locator('#scheduleTabregular').focus();
          await page.keyboard.press('End');
          await page.locator('#timetableTemplateForm').waitFor();
          assert.equal(await page.locator('#weeklyTimetableWorkspace').isVisible(), false);
          await page.locator('#templateName').fill('Fixture bell template');
          await page.locator('#calendarExceptionTitle').fill('Unsaved calendar draft');
          for (const target of ['timetableCalendarDates','timetableSchoolDay','timetableDailySchedule']) {
            const jump = page.locator(`[data-timetable-settings-target="${target}"]`);
            await jump.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(id => document.getElementById(id).contains(document.activeElement), target);
            assert.equal(await page.locator('#templateName').inputValue(), 'Fixture bell template', 'Jump navigation preserves the timetable draft');
            assert.equal(await page.locator('#calendarExceptionTitle').inputValue(), 'Unsaved calendar draft', 'Jump navigation preserves the calendar draft');
          }
          assert.equal(await page.locator('#timetableDailySchedule #timetableTemplateList').count(), 1);
          assert.equal(await page.locator('#timetableDailySchedule #timetableArchiveSection').count(), 1);
          assert.equal(await page.locator('#timetableCalendarDates #calendarExceptionList').count(), 1);
          await page.locator('#addTemplateBlock').click();
          let blocks = page.locator('#templateBlockRows .template-block-row');
          assert.equal(await blocks.count(), 2);
          await blocks.nth(1).locator('[data-block-start]').fill('06:30');
          await blocks.nth(1).locator('[data-block-end]').fill('07:30');
          await page.locator('#sortTemplateBlocks').click();
          assert.equal(await blocks.first().locator('[data-block-start]').inputValue(), '06:30');
          await page.locator('[data-add-template-type="BREAK"]').click();
          await page.locator('[data-add-template-type="LUNCH"]').click();
          assert.equal(await blocks.count(), 4);
          assert.equal(await blocks.last().locator('[data-block-type]').inputValue(), 'LUNCH');
          await blocks.last().locator('[data-remove-block]').click();
          assert.equal(await blocks.count(), 3);
          assert.equal(await blocks.last().locator('[data-block-type]').inputValue(), 'BREAK');
          await page.locator('#saveTemplateButton').click();
          await page.locator('#timetableTemplateList').getByText('Fixture bell template', {exact:true}).waitFor();
          const savedTemplates = await (await page.request.get(origin + '/api/scheduling-config/templates')).json();
          const savedTemplate = savedTemplates.templates.find(template => template.name === 'Fixture bell template');
          assert.deepEqual(savedTemplate.periods.map(block => [block.startTime, block.endTime, block.blockType]), [
            ['06:30','07:30','CLASS'],['07:30','08:30','CLASS'],['08:30','08:45','BREAK']
          ], 'Reorganized timetable editor retains the authenticated save contract');
          await page.locator('#calendarExceptionType').selectOption('SHORTENED_DAY');
          assert.equal(await page.locator('#calendarDismissalWrap').isVisible(), true);
          assert.equal(await page.locator('#calendarMemoWrap').isVisible(), false);
          await page.locator('#calendarExceptionType').selectOption('CLASS_SUSPENSION');
          assert.equal(await page.locator('#calendarMemoWrap').isVisible(), true);
          assert.equal(await page.locator('#calendarMemoId').evaluate(node => node.required), true);
          assert.equal(await page.locator('#calendarDismissalWrap').isVisible(), false);
          await page.locator('#calendarExceptionType').selectOption('SPECIAL_CLASS');
          assert.equal(await page.locator('#calendarSchedulesWrap').isVisible(), true);
          await page.locator('#calendarExceptionType').selectOption('CLOSED');
          assert.equal(await page.locator('#calendarSchedulesWrap').isVisible(), false);
          assert.equal(await page.locator('#calendarMemoId').evaluate(node => node.required), false);
          const calendarDate = new Date(new Date(today + 'T00:00:00Z').getTime() + 30 * 86400000).toISOString().slice(0,10);
          await page.locator('#calendarExceptionDate').fill(calendarDate);
          await page.locator('#calendarExceptionTitle').fill('Fixture calendar holiday');
          await page.locator('#calendarExceptionForm button[type="submit"]').click();
          await page.locator('#calendarExceptionList').getByText(calendarDate + ' · Fixture calendar holiday', {exact:true}).waitFor();
          await page.locator('#calendarExceptionDate').fill(calendarDate);
          await page.locator('#calendarExceptionTitle').fill('Unsaved conflicting calendar draft');
          const [conflictResponse] = await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/api/scheduling-config/calendar-exceptions') && response.request().method() === 'POST'),
            page.locator('#calendarExceptionForm button[type="submit"]').click()
          ]);
          assert.equal(conflictResponse.status(), 409);
          await page.waitForFunction(() => /already.*calendar exception/i.test(document.getElementById('calendarExceptionFeedback').textContent));
          assert.equal(await page.locator('#calendarExceptionTitle').inputValue(), 'Unsaved conflicting calendar draft', 'Rejected save preserves the calendar draft');
          assert.equal(await page.locator('#calendarExceptionForm button[type="submit"]').isEnabled(), true);
          await page.locator('#addTemplateBlock').click();
          await page.locator('[data-add-template-type="BREAK"]').click();
          await checkTimetableSettingsLayout(page, engineName);
          console.log(engineName + ' School Admin timetable layout, navigation, saved blocks and calendar conflict passed');
          await page.locator('#scheduleSettingsTab').focus();
          await page.keyboard.press('Home');
          await page.locator('#scheduleTabregular[aria-selected=true]').waitFor();
          await page.setViewportSize({width:320,height:850});
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
          await page.setViewportSize({width:1280,height:900});
        } finally {
          await pool.query('DELETE FROM class_periods WHERE school_id=$1 AND period_id=$2',[schoolId,openClass]);
          await pool.query('DELETE FROM school_users WHERE school_id=$1 AND user_id=$2',[schoolId,staffingTeacher.userId]);
        }
        for (const [id,panel] of [
          ['studentsNav','studentsView'],['parentsNav','parentsView'],['form48ReportsNav','form48ReportsView'],
          ['offlineScanReviewsNav','offlineScanReviewsView'],['cloudSyncNav','cloudSyncView'],['schoolBrandingNav','schoolBrandingView']
        ]) {
          await page.locator('#'+id).evaluate(node=>node.click());
          await page.locator('#'+panel).waitFor({state:'visible'});
          assert.equal(await page.locator('.module-section-nav').count(), 0, panel + ' uses its native controls');
          if(id==='studentsNav') {
            const viewport = page.viewportSize();
            try {
              await page.setViewportSize({width:768,height:844});
              const [filters, actions] = await Promise.all([
                page.locator('#studentRosterPanel .student-filter-row').boundingBox(),
                page.locator('#studentRosterPanel .student-bulk-actions').boundingBox()
              ]);
              assert.ok(filters && actions && actions.y>=filters.y+filters.height-1,
                'learner roster actions must stay below the filters at tablet width');
            } finally {
              await page.setViewportSize(viewport);
            }
          }
          if(id==='parentsNav') {
            await page.locator('#parentRows').getByText('PARENT User',{exact:true}).waitFor();
            await page.locator('#parentsView [data-tab="verified"]').click();
            await page.locator('#parentSearch').fill('no matching parent');
            await page.getByText('No matches. Clear the search or choose another category.').waitFor();
          }
        }
        await page.locator('#dashboardNav').click();
        await page.locator('#adminEnrollmentLink').click();
        await page.waitForFunction(expected => document.getElementById('academicEnrollmentRows').textContent.includes(expected), studentId);
        assert.equal(await page.locator('#academicEnrollmentStatus').inputValue(), 'ENROLLED');
        await page.locator('#dashboardNav').click();
        await page.waitForFunction(() => document.getElementById('adminOverviewStudents').textContent === '1');
        await page.locator('#studentsNav').evaluate(node => node.click());
        await page.locator('#studentsView').waitFor({state:'visible'});
        await page.locator('#attendigoHelpLauncher').click();
        await page.locator('#attendigoHelpTourEntry').click();
        await page.locator('.ah-tour-choice[data-tour-topic="student-account"]').click();
        const guide = page.locator('.ah-tour-coach');
        await guide.getByText('Step 2 of 5', {exact:true}).waitFor({state:'visible'});
        await guide.getByText('Portal accounts', {exact:true}).waitFor({state:'visible'});
        await page.locator('.ah-tour-ring').waitFor({state:'visible'});
        await page.locator('#adminStudentAccountsLink').click();
        await page.locator('#sapSearch').waitFor({state:'visible'});
        // The coach moves when the new workspace scrolls into position. Use
        // keyboard activation so its position cannot change the click target.
        await guide.getByRole('button', {name:'Next',exact:true}).press('Enter');
        await guide.getByText('Find a learner', {exact:true}).waitFor({state:'visible'});
        await page.locator('.ah-tour-ring').waitFor({state:'visible'});
        await guide.getByRole('button', {name:'Exit on-screen guide',exact:true}).click();
        await page.locator('#dashboardNav').evaluate(node => node.click());
      },
      afterColdOffline: async page => {
        assert.equal(await page.locator('#classQrAdminMonitorNav').isVisible(), false);
        assert.equal(await page.locator('#adminOverviewStudents').textContent(), 'Offline');
        assert.equal(await page.locator('#adminNotDueCount').textContent(), 'Offline');
        assert.equal(await page.locator('#adminSardoStatus').textContent(), 'Offline');
        const title = await page.locator('#schoolTitle').textContent();
        assert.match(title, /Playwright Offline High School/);
        assert.equal((await page.locator('#statStudents').textContent()).trim(), '1', 'School Admin offline snapshot must show activeStudents = 1');
        assert.equal(await page.locator('#studentForm button[type="submit"]').first().isDisabled(), true, 'Admin online-only create student must be disabled offline');
      }
    });
    await adminRun.context.close();

    const reviewDates = require('../sardo-routes').schoolDays(today, [], []).slice(-5);
    const reviewDate = reviewDates.at(-1);
    await pool.query(`INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by)
      VALUES($1,$2,'Grade 7','B',$3)`, [schoolId, teacher.userId, schoolAdmin.userId]);
    await pool.query(`INSERT INTO sf2_daily_overrides(school_id,student_id,school_date,recorded_by_user_id)
      SELECT $1,$2,day,$4 FROM unnest($3::date[]) AS days(day)`, [schoolId, studentId, reviewDates, teacher.userId]);

    // 2. DEPARTMENT_HEAD (native /portal.html)
    const dhRun = await testRoleSeamlessOfflineFlow({
      roleName: 'DEPARTMENT_HEAD',
      username: deptHead.username,
      expectedPath: '/portal.html',
      waitExtraOnline: async page => {
        assert.equal((await page.request.put(origin + '/api/scheduling-config/operating-days', {headers:{Origin:origin},data:{days:[]}})).status(), 403);
        await page.waitForFunction(() => /^\d+$/.test(document.getElementById('dhUncoveredClasses').textContent));
        await page.locator('[data-dh-coverage-filter="UNCOVERED"]').click();
        assert.equal(await page.locator('#departmentCoverageFilter').inputValue(), 'UNCOVERED');
        assert.equal((await page.request.get(origin + '/api/sardo')).status(), 200);
        await page.locator('#dashboardNav').evaluate(node => node.click());
        await page.locator('#sardoRows').getByRole('button', { name: 'Review SF2', exact: true }).click();
        await page.locator('#sf2View').waitFor({ state: 'visible' });
        await page.locator('#sf2Rows td:focus').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#sf2Month').inputValue(), reviewDate.slice(0, 7));
        assert.equal(await page.locator('#sf2Grade').inputValue(), 'Grade 7');
        assert.equal(await page.locator('#sf2Section').inputValue(), 'B');
        assert.match(await page.locator('#sf2Rows td:focus span').getAttribute('title'), new RegExp('^' + reviewDate));
        assert.match(await page.locator('#sf2Feedback').textContent(), /review is open for Playwright Learner/i);
        await page.locator('#dashboardNav').evaluate(node => node.click());
      },
      afterColdOffline: async page => {
        const title = await page.locator('#schoolTitle').textContent();
        assert.match(title, /Playwright Offline High School/);
      }
    });
    await dhRun.context.close();
    await pool.query('DELETE FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2 AND school_date=ANY($3::date[])', [schoolId, studentId, reviewDates]);
    await pool.query('DELETE FROM class_adviser_assignments WHERE school_id=$1 AND adviser_user_id=$2 AND grade_level=$3 AND section=$4',
      [schoolId, teacher.userId, 'Grade 7', 'B']);

    // 3. PRINCIPAL (native /principal.html + 503 outage + sign-out fail-closed revocation)
    const principalRun = await testRoleSeamlessOfflineFlow({
      roleName: 'PRINCIPAL',
      username: principal.username,
      expectedPath: '/principal.html',
      afterColdOffline: async page => {
        const text = await page.locator('body').textContent();
        assert.match(text, /Playwright Offline High School/);
        assert.equal(await page.locator('#principalMemoForm button[type="submit"]').first().isDisabled(), true, 'Principal online-only memo publish must be disabled offline');
      }
    });
    // Re-establish the verified lease and complete cache after the previous
    // reconnect, then test a new 503 outage while navigator.onLine is true.
    await principalRun.page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAsyncBrowserValue(principalRun.page, async () => {
      const readiness = window.AttendigoOfflineLifecycle?.getReadiness?.();
      if (readiness?.status !== 'READY' || !readiness.shellCached) return false;
      const claims = await window.AttendigoOfflineAuthorizationStore.authorize('PRINCIPAL');
      return Boolean(claims && await window.AttendigoOfflineSnapshots.read(claims));
    }, null, { timeout: 30000, message: 'Principal restored offline preparation' });
    const principalPage = principalRun.page;
    await principalPage.setViewportSize({ width: 390, height: 844 });
    const principalMenu = principalPage.locator('#principalMenuToggle');
    const principalNav = principalPage.locator('#principalNavigation');
    await principalMenu.waitFor({ state: 'visible' });
    await principalNav.waitFor({ state: 'hidden' });
    await principalMenu.press('Enter');
    const principalReports = principalNav.locator('button[data-section="reports"]');
    await principalReports.press('Escape');
    assert.equal(await principalMenu.evaluate(el => el === document.activeElement), true);
    await principalMenu.press('Enter');
    await principalReports.press('Enter');
    await principalPage.locator('#reportsPanel').waitFor({ state: 'visible' });
    assert.equal(await principalPage.locator('#reportsPanel[data-module-surface]').count(), 1);
    assert.equal(await principalPage.locator('.module-section-nav').count(), 0, 'Principal Reports uses its native controls');
    await principalNav.waitFor({ state: 'hidden' });
    assert.equal(await principalPage.locator('#principalCurrentSection').textContent(), 'Reports');
    assert.equal(await principalReports.getAttribute('aria-current'), 'page');
    await principalPage.locator('#principalOpenHelp').click();
    await principalPage.locator('#principalHelpTitle').waitFor({ state: 'visible' });
    await principalPage.locator('#attendigoHelpLauncher').click();
    const helpPanel = principalPage.locator('#attendigoHelpPanel');
    await helpPanel.waitFor({ state: 'visible' });
    const helpBounds = await helpPanel.boundingBox();
    assert.ok(helpBounds.x >= 0 && helpBounds.y >= 0 &&
      helpBounds.x + helpBounds.width <= 390 && helpBounds.y + helpBounds.height <= 844);
    await principalPage.keyboard.press('Escape');
    await helpPanel.waitFor({ state: 'hidden' });
    assert.equal(await principalPage.locator('#attendigoHelpLauncher').evaluate(el => el === document.activeElement), true);
    await principalPage.locator('#principalHelpDefinitions').click();
    await principalPage.locator('#definitionsPanel').waitFor({ state: 'visible' });
    await principalMenu.press('Enter');
    await principalNav.locator('#principalApprovalsNav').press('Enter');
    const approvalLinks = principalPage.getByRole('navigation', { name: 'Approval queues and exceptions' });
    await approvalLinks.getByRole('button', { name: 'Leave approvals' }).click();
    assert.equal(await principalPage.locator('#leaveApprovals').evaluate(el => el === document.activeElement), true);
    await approvalLinks.getByRole('button', { name: 'Lunch QR exceptions' }).click();
    assert.equal(await principalPage.locator('#principalLunchReview').evaluate(el => el.open), true);
    await principalPage.setViewportSize({ width: 1280, height: 900 });
    await principalNav.waitFor({ state: 'visible' });
    serverOutage = true;
    const outagePage = await principalRun.context.newPage();
    await outagePage.goto(origin + '/principal.html', { waitUntil: 'domcontentloaded' });
    await outagePage.waitForFunction(() => document.documentElement.style.visibility !== 'hidden', null, { timeout: 15000 });
    // Revealing the native page can precede hydration of its cached branding.
    await outagePage.waitForFunction(
      title => document.getElementById('schoolTitle')?.textContent.trim() === title,
      'Playwright Offline High School',
      { timeout: 15000 }
    );
    const outageSig = await captureNativeSignature(outagePage);
    assert.equal(outageSig.hasOverlayReplacement, false, '503 outage must render native Principal portal, not overlay');
    assert.equal(outageSig.schoolTitle, 'Playwright Offline High School');
    await outagePage.close();
    serverOutage = false;

    // Sign out online, then go offline and verify /principal.html fails closed!
    await principalRun.page.reload({ waitUntil: 'domcontentloaded' });
    await principalRun.page.waitForFunction(() => document.documentElement.style.visibility !== 'hidden', null, { timeout: 15000 });
    await Promise.all([
      principalRun.page.waitForURL(u => u.pathname === '/portal-login.html', { timeout: 15000 }),
      principalRun.page.click('#signOut')
    ]);
    transportOffline = true;
    if (engineName !== 'webkit') await principalRun.context.setOffline(true);
    const afterLogoutPage = await principalRun.context.newPage();
    await afterLogoutPage.goto(origin + '/principal.html', { waitUntil: 'domcontentloaded' });
    await afterLogoutPage.locator('#attendigoOfflineLockNotice').waitFor({ state: 'visible', timeout: 15000 });
    transportOffline = false;
    await principalRun.context.close();

    async function checkHistoryRange(page, prefix) {
      // A school date is a calendar value, not midnight in the server's time
      // zone. Verify the actual authenticated API and encrypted snapshot so a
      // UTC CI process cannot conceal Manila's previous-day serialization bug.
      const historyPath = prefix === 'student' ? '/api/student/attendance'
        : '/api/parent/children/' + encodeURIComponent(studentId) + '/attendance';
      const historyResponse = await page.request.get(origin + historyPath);
      assert.equal(historyResponse.status(), 200, prefix + ' authenticated history');
      const history = (await historyResponse.json()).attendance.filter(row => row.scope === 'SCHOOL');
      assert.deepEqual(history.map(row => row.schoolDate).sort(), historyDates,
        prefix + ' API must retain the exact date-only school dates');
      // READY was observed earlier, but background preparation may replace the
      // lease while this online API request runs. Capture one stable verified
      // snapshot instead of turning a transient PROVISIONING read into failure.
      const cachedHistory = await waitForAsyncBrowserValue(page, async prefix => {
        const role = prefix.toUpperCase();
        const store = window.AttendigoOfflineAuthorizationStore;
        try {
          const generation = await store.checkpoint(role);
          const claims = await store.authorize(role);
          if (!claims || claims.role !== role) return null;
          const snapshot = await window.AttendigoOfflineSnapshots.read(claims);
          if (!snapshot || snapshot.role !== role || snapshot.schoolId !== claims.schoolId || snapshot.accountId !== claims.accountId) return null;
          const history = prefix === 'student' ? snapshot.data?.student?.recentAttendance : snapshot.data?.parent?.recentEvents;
          if (!Array.isArray(history)) return null;
          const current = await store.authorize(role);
          const fields = ['role', 'schoolId', 'accountId', 'departmentId', 'epoch', 'device', 'issuedAt', 'expiresAt'];
          if (!current || fields.some(field => (current[field] ?? null) !== (claims[field] ?? null)) ||
              await store.checkpoint(role) !== generation) return null;
          return history;
        } catch { return null; }
      }, prefix, { timeout: 30000, message: prefix + ' stable verified encrypted attendance history' });
      assert.ok(Array.isArray(cachedHistory), prefix + ' encrypted attendance history must be available');
      assert.deepEqual(cachedHistory.filter(row => row.scope === 'SCHOOL').map(row => row.schoolDate).sort(), historyDates,
        prefix + ' offline history must preserve the same date-only school dates');
      const date = page.locator('#' + prefix + 'AttendanceDate');
      const from = page.locator('#' + prefix + 'HistoryFrom');
      const to = page.locator('#' + prefix + 'HistoryTo');
      const heading = page.locator('#' + prefix + 'HistoryRangeHeading');
      const chart = page.locator('#' + prefix + 'ActivityInsight');
      const oldViewport = page.viewportSize();
      try {
        await date.selectOption('RANGE');
        await from.fill(historyDates[1]);
        await to.fill(historyDates[0]);
        await page.getByText('The end date must be on or after the start date.').waitFor();
        assert.equal(await chart.isVisible(), false);
        await to.fill(historyDates[1]);
        await chart.locator('.insight-row').filter({hasText:'Gate events'}).locator('.insight-count').filter({hasText:/^1$/}).waitFor();
        await from.fill(historyDates[0]);
        await chart.locator('.insight-row').nth(1).waitFor();
        assert.deepEqual(await chart.locator('.insight-count').allTextContents(), ['1','1']);
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewportSize({width,height:900});
          const [a,b,title] = await Promise.all([from.boundingBox(),to.boundingBox(),heading.boundingBox()]);
          assert.ok(a && b && title && a.width>0 && b.width>0 && a.x+a.width<=width && b.x+b.width<=width);
          // Firefox protocol quad-endpoint subtraction can round 44px down; native DOMRect.height retains the rendered size.
          const renderedHeights = await page.evaluate(prefix => ({
            from:document.getElementById(prefix+'HistoryFrom').getBoundingClientRect().height,
            to:document.getElementById(prefix+'HistoryTo').getBoundingClientRect().height
          }), prefix);
          if (!(renderedHeights.from>=44 && renderedHeights.to>=44)) {
            try {
              const geometry = await page.evaluate(prefix => {
                const describe = node => {
                  const css = getComputedStyle(node), rect = node.getBoundingClientRect();
                  const ancestors = [];
                  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                    const style = getComputedStyle(parent);
                    ancestors.push({tag:parent.tagName,id:parent.id,className:parent.className,transform:style.transform,zoom:style.getPropertyValue('zoom')||null});
                  }
                  return {id:node.id,domRect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height,top:rect.top,right:rect.right,bottom:rect.bottom,left:rect.left},
                    computed:{height:css.height,minHeight:css.minHeight,minBlockSize:css.minBlockSize,boxSizing:css.boxSizing,transform:css.transform,zoom:css.getPropertyValue('zoom')||null},
                    offsetHeight:node.offsetHeight,clientHeight:node.clientHeight,ancestors};
                };
                return {from:describe(document.getElementById(prefix+'HistoryFrom')),to:describe(document.getElementById(prefix+'HistoryTo')),
                  heading:describe(document.getElementById(prefix+'HistoryRangeHeading')),scrollY,scrollX,dpr:devicePixelRatio,innerWidth,innerHeight};
              }, prefix);
              const diagnostic = {engineName,prefix,width,a,b,title,renderedHeights,...geometry};
              console.error('History range touch target failure: '+JSON.stringify(diagnostic));
              if (process.env.ATTENDIGO_UI_ARTIFACT_DIR) {
                const artifactDir = path.join(process.env.ATTENDIGO_UI_ARTIFACT_DIR,engineName,prefix.toUpperCase(),'history-range');
                fs.mkdirSync(artifactDir,{recursive:true});
                fs.writeFileSync(path.join(artifactDir,'touch-target-'+width+'.json'),JSON.stringify(diagnostic,null,2));
                await page.screenshot({path:path.join(artifactDir,'touch-target-'+width+'.png'),fullPage:true,animations:'disabled'});
              }
            } catch (error) {
              console.error('History range diagnostic capture failed: '+JSON.stringify({engineName,prefix,width,a,b,title,renderedHeights,error:String(error)}));
            }
          }
          assert.ok(renderedHeights.from>=44 && renderedHeights.to>=44, 'date fields retain their touch targets');
          assert.ok(title.y+title.height<=a.y && title.y+title.height<=b.y, 'the group heading precedes the fields');
          assert.ok(a.x+a.width<=b.x || a.y+a.height<=b.y, 'date controls must fit without overlapping');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        }
        if (prefix==='student') {
          const {contrast} = require('../public/attendigo-adaptive-palette');
          const colors = await page.locator('#studentHomeHeader').evaluate(card => {
            const toHex = color => {
              const channels = color.match(/\d*\.?\d+/g).slice(0,3).map(Number);
              return '#' + channels.map(n=>Math.round(color.startsWith('color(')?n*255:n).toString(16).padStart(2,'0')).join('');
            };
            const css = getComputedStyle(card);
            const surfaces = [css.backgroundColor, ...(css.backgroundImage.match(/rgb\([^)]+\)|color\(srgb[^)]+\)/g)||[])].map(toHex);
            const text = ['studentSchoolLabel','studentWelcome','studentWelcomeDescription']
              .map(id=>toHex(getComputedStyle(document.getElementById(id)).color));
            return {surfaces,text};
          });
          for (const background of colors.surfaces) {
            for (const text of colors.text) assert.ok(contrast(background,text)>=4.5, 'Student welcome copy must be readable against its brand banner');
          }
        }
      } finally {
        await date.selectOption('LATEST');
        if (oldViewport) await page.setViewportSize(oldViewport);
      }
    }

    // 4. PARENT (native /parent-portal.html)
    const parentRun = await testRoleSeamlessOfflineFlow({
      roleName: 'PARENT',
      username: parent.username,
      expectedPath: '/parent-portal.html',
      waitExtraOnline: page => checkHistoryRange(page, 'parent'),
      afterColdOffline: async page => {
        const text = await page.locator('body').textContent();
        assert.match(text, /Playwright Learner/);
      }
    });
    await parentRun.context.close();

    // 5. TEACHER (native /portal.html -> #manualFolio):
    //    - Populated roster (ZERO "No enrolled learners are cached"!)
    //    - Genuinely empty class distinction
    //    - Signed offline Class QR inside #mfOfflineQrBox
    //    - Manual mark + Finalize Attendance -> reconnect auto-sync -> PostgreSQL!
    let signedOfflineQr = '';
    const teacherRun = await testRoleSeamlessOfflineFlow({
      roleName: 'TEACHER',
      username: teacher.username,
      expectedPath: '/portal.html',
      waitExtraOnline: page => waitForAsyncBrowserValue(page, async pid => {
        const claims = await window.AttendigoOfflineAuthorizationStore?.authorize('TEACHER');
        const snap = claims ? await window.AttendigoOfflineSnapshots?.read(claims) : null;
        return Boolean(snap?.data?.teacher?.offlineQrGrants?.[pid]?.signature);
      }, qrPeriodId, { timeout: 20000, message: 'Teacher signed offline QR grant' }),
      afterColdOffline: async page => {
        // Navigate to native Class Attendance view inside the native sidebar
        await page.click('.side-nav .nav-item[data-view="classAttendance"]');
        await page.locator('#mfPeriod').waitFor({ state: 'visible', timeout: 15000 });
        await page.locator('#classAttendanceView[data-module-surface] .manual-tabs').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.module-section-nav').count(), 0, 'Offline Class Attendance uses its native tabs');

        // Select populated Grade 7 B period -> learner MUST appear (never "No enrolled learners are cached"!)
        await page.selectOption('#mfPeriod', periodId);
        await page.waitForFunction(() => (document.getElementById('mfRows')?.textContent || '').includes('Playwright Learner'), null, { timeout: 10000 });
        const populatedText = await page.locator('#mfRows').textContent();
        assert.equal(populatedText.includes('No enrolled learners are cached'), false, 'Populated class must NEVER say no enrolled learners are cached');

        // Select genuinely empty class -> must report genuinely empty, NOT missing cache!
        await page.selectOption('#mfPeriod', emptyPeriodId);
        await page.waitForFunction(() => /no learners are currently enrolled/i.test(document.getElementById('mfRows')?.textContent || ''), null, { timeout: 10000 });

        // Issue the Student QR for a separate scheduled class that remains open.
        await page.selectOption('#mfPeriod', qrPeriodId);
        await page.waitForFunction(() => (document.getElementById('mfRows')?.textContent || '').includes('Playwright Learner'), null, { timeout: 10000 });
        await page.locator('#mfOfflineQrBtn').waitFor({ state: 'visible', timeout: 10000 });
        await page.click('#mfOfflineQrBtn');
        await page.waitForFunction(() => (document.getElementById('mfOfflineQrPayload')?.value || '').startsWith('ATTENDIGO-OFFLINE-QR:v1:'), null, { timeout: 10000 });
        signedOfflineQr = await page.locator('#mfOfflineQrPayload').inputValue();

        // Mark Playwright Learner LATE, save marks, and finalize day offline inside native #manualFolio
        await page.selectOption('#mfPeriod', periodId);
        await page.waitForFunction(() => (document.getElementById('mfRows')?.textContent || '').includes('Playwright Learner'), null, { timeout: 10000 });
        await page.getByRole('combobox',{name:'Attendance for Playwright Learner',exact:true}).selectOption('LATE');
        await page.click('#mfSync');
        await waitForAsyncBrowserValue(page, async () => {
          const s = await window.AttendigoOffline?.snapshot?.();
          return Number(s?.pending || 0) >= 1;
        }, null, { timeout: 10000, message: 'Durable offline manual marks' });

        // Confirm the actual AppDialog; finalization is a required part of this gate.
        await page.click('#mfFinalize');
        const finalizationDialog = page.getByRole('dialog', { name: 'Finalize class attendance', exact: true });
        await finalizationDialog.waitFor({ state: 'visible', timeout: 10000 });
        await finalizationDialog.getByRole('button', { name: 'Finalize', exact: true }).click();
        const finalizationQueue = await waitForAsyncBrowserValue(page, async () => {
          const rows = await window.AttendigoOffline.pending();
          const signoff = rows.find(row => row.type === 'REGISTER_SIGNOFF');
          if (!signoff) return null;
          return {
            rows: rows.map(row => ({ type: row.type, status: row.status })),
            signoff: await window.AttendigoOffline.inspect(signoff.id)
          };
        }, null, { timeout: 10000, message: 'Durable offline register finalization' });
        assert.deepEqual(finalizationQueue.rows.map(row => row.type).sort(), ['MANUAL_MARKS', 'REGISTER_SIGNOFF']);
        assert.ok(finalizationQueue.rows.every(row => row.status === 'PENDING'), 'Both attendance operations must remain pending during the outage');
        assert.deepEqual(finalizationQueue.signoff.payload, { periodId, date: today, action: 'FINALIZE' });
      }
    });
    assert.ok(signedOfflineQr.startsWith('ATTENDIGO-OFFLINE-QR:v1:'), 'Teacher must generate signed offline class QR inside native portal');
    await waitForOutboxSynced(teacherRun.page, 2, 'TEACHER');
    const markRows = await pool.query(
      'SELECT status, note FROM manual_attendance_marks WHERE school_id=$1 AND period_id=$2 AND student_id=$3',
      [schoolId, periodId, studentId]
    );
    assert.equal(markRows.rowCount, 1, 'Teacher offline manual mark must commit to PostgreSQL');
    assert.equal(markRows.rows[0].status, 'LATE');
    const finalizedRows = await pool.query(
      `SELECT school_date::text AS "schoolDate", finalized, roster_count AS "rosterCount", finalized_by_user_id AS "actorId"
       FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date`,
      [schoolId, periodId, today]
    );
    assert.deepEqual(finalizedRows.rows, [{ schoolDate: today, finalized: true, rosterCount: 1, actorId: teacher.userId }],
      'Teacher offline sign-off must finalize the exact manual register in PostgreSQL');
    await teacherRun.context.close();

    // 6. STUDENT (native /student-portal.html -> #studentQrScannerCard):
    //    - Verify Teacher's signed offline QR natively, reject duplicate replay, reconnect -> PostgreSQL!
    const studentRun = await testRoleSeamlessOfflineFlow({
      roleName: 'STUDENT',
      mode: 'student',
      username: 'pw_student_' + tag,
      expectedPath: '/student-portal.html',
      waitExtraOnline: page => checkHistoryRange(page, 'student'),
      afterColdOffline: async page => {
        const text = await page.locator('body').textContent();
        assert.match(text, /Playwright Learner/);
        await page.locator('#studentScanQr:not([disabled])').waitFor({ state: 'visible', timeout: 10000 });
        await page.click('#studentScanQr');
        await page.locator('#studentQrScannerCard').waitFor({ state: 'visible', timeout: 10000 });
        await page.click('#studentQrScannerCard details > summary');
        await page.locator('#studentQrLink').waitFor({ state: 'visible', timeout: 10000 });
        await page.fill('#studentQrLink', signedOfflineQr);
        await page.click('#studentQrPasteForm button[type="submit"]');
        await page.locator('#studentQrConfirm:not([disabled])').waitFor({ state: 'visible', timeout: 10000 });
        await page.click('#studentQrConfirm');
        await page.waitForFunction(() => /saved|queued|pending/i.test(document.getElementById('studentQrFeedback')?.textContent || ''), null, { timeout: 10000 });
        // Immediate local replay rejection
        await page.fill('#studentQrLink', signedOfflineQr);
        await page.click('#studentQrPasteForm button[type="submit"]');
        await page.waitForFunction(() => /duplicate|already|rejected/i.test(document.getElementById('studentQrFeedback')?.textContent || ''), null, { timeout: 10000 });
      }
    });
    await waitForOutboxSynced(studentRun.page, 1, 'STUDENT');
    const stuQrRows = await pool.query(
      `SELECT s.period_id AS "periodId" FROM class_qr_checkins c
       LEFT JOIN class_qr_sessions s ON s.session_id=c.session_id AND s.school_id=c.school_id
       WHERE c.school_id=$1 AND c.student_id=$2`,
      [schoolId, studentId]
    );
    const stuRcptRows = await pool.query("SELECT COUNT(*)::int AS c FROM offline_sync_receipts WHERE school_id=$1 AND operation_type='STUDENT_OFFLINE_QR'", [schoolId]);
    assert.equal(stuQrRows.rowCount, 1, 'Student offline QR check-in must commit exactly 1 class_qr_checkins row');
    assert.equal(stuQrRows.rows[0].periodId, qrPeriodId, 'Student QR check-in must belong to the separate open class');
    assert.equal(stuRcptRows.rows[0].c, 1, 'Student offline QR check-in must commit durable receipt');
    await studentRun.context.close();

    // 7. GATE_KEEPER (native /portal.html -> #studentScannerPanel + #nativeGateOfflineBox):
    //    - Capture JHS: learner + TCH: staff photo-verified movements -> reconnect -> actual PostgreSQL attendance.
    const gateRun = await testRoleSeamlessOfflineFlow({
      roleName: 'GATE_KEEPER',
      username: gatekeeper.username,
      expectedPath: '/portal.html',
      waitExtraOnline: async page => {
        const own = await page.request.get(origin + '/api/gate/my-activity?actorId=' + schoolAdmin.userId);
        assert.equal(own.status(), 200);
        assert.deepEqual(await own.json(), {schoolDate:today,learnerMovements:0,staffMovements:0});
        await page.waitForFunction(() => document.getElementById('gateShiftStatus')?.textContent.includes('No accepted movements'));
      },
      afterColdOffline: async page => {
        await page.locator('#nativeGateOfflineBadge').waitFor({ state: 'visible', timeout: 10000 });
        const modal = page.locator('dialog[aria-labelledby="offlineGateVerifyHeading"]');
        async function verifyGatePhoto(badge, label) {
          await page.fill('#nativeGateOfflineBadge', badge);
          await page.click('#nativeGateOfflineSubmit');
          await modal.waitFor({state:'visible',timeout:10000});
          const photo = modal.getByRole('img', { name: 'Registered identity photo' });
          assert.equal(await photo.evaluate(async image => {
            await image.decode();
            return image.naturalWidth > 0;
          }).catch(() => false), true, `${label} cached identity photo must decode`);
          await modal.getByRole('button',{name:'Verify & Record IN',exact:true}).click({timeout:10000});
        }
        await verifyGatePhoto('JHS:' + studentQr, 'Learner');
        await page.waitForFunction(() => /VERIFIED IN SAVED OFFLINE/i.test(document.getElementById('nativeGateOfflinePreview')?.textContent || ''), null, { timeout: 10000 });

        // A count inserted above the form can move Check badge during the next click.
        // Preserve the immediate second scan, then check the actual visible count below.
        await verifyGatePhoto('TCH:' + teacher.qrToken, 'Staff');
        await waitForAsyncBrowserValue(page, async () => {
          const s = await window.AttendigoOffline?.snapshot?.();
          return Number(s?.pending || 0) >= 2;
        }, null, { timeout: 10000, message: 'Durable learner and teacher gate captures' });
        await page.waitForFunction(() => {
          const queue = document.getElementById('nativeGateOfflineQueue');
          const submit = document.getElementById('nativeGateOfflineSubmit');
          return queue && !queue.hidden && /^2 saved scans/.test(queue.textContent) &&
            queue.getBoundingClientRect().top >= submit.getBoundingClientRect().bottom;
        }, null, { timeout: 10000 });
      }
    });
    await waitForOutboxSynced(gateRun.page, 2, 'GATE_KEEPER');
    const gateRows = await pool.query(
      'SELECT subject_kind, subject_reference, status FROM offline_gate_observations WHERE school_id=$1 ORDER BY subject_kind',
      [schoolId]
    );
    assert.equal(gateRows.rowCount, 2, 'Both learner and staff offline gate observations must commit');
    assert.deepEqual(gateRows.rows.map(r => r.subject_kind).sort(), ['STAFF', 'STUDENT']);
    assert.ok(gateRows.rows.every(r=>r.status==='CLOSED_REVIEWED'),'Signed photo-verified offline movements must reconcile, not remain observation-only');
    const staffGate = await pool.query("SELECT gate_direction,notes FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND event_kind='GATE_MOVEMENT' AND verification_status='VERIFIED'",[schoolId,teacher.userId]);
    assert.equal(staffGate.rowCount,1,'Offline verified teacher must appear in physical gate attendance');
    assert.equal(staffGate.rows[0].gate_direction,'IN');
    assert.equal(staffGate.rows[0].notes,'OFFLINE_DEVICE_SIGNED_CAPTURE');
    const learnerGate = await pool.query("SELECT event_type,metadata FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND school_date=$3 AND attendance_scope='SCHOOL' AND sync_status='ACCEPTED'",[schoolId,studentId,today]);
    assert.equal(learnerGate.rowCount,1,'Offline verified learner must appear in actual school attendance');
    assert.equal(learnerGate.rows[0].event_type,'TIME_IN');
    assert.equal(learnerGate.rows[0].metadata.photoVerified,true);
    const dtrPunches = await pool.query("SELECT COUNT(*)::int AS c FROM staff_attendance_events WHERE school_id=$1 AND event_kind='DTR_SLOT'", [schoolId]);
    assert.equal(dtrPunches.rows[0].c,0,'Without prescribed hours, no DTR slot may be invented');

    // 8. Responsive viewport checks (Desktop 1280, iPad 768, Android 390, iPhone 375)
    for (const [label, width, height] of [['desktop', 1280, 900], ['ipad', 768, 1024], ['android', 390, 844], ['iphone', 375, 812]]) {
      await gateRun.page.setViewportSize({ width, height });
      await gateRun.page.waitForTimeout(150);
      const noOverflow = await gateRun.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      assert.equal(noOverflow, true, `Native portal must have zero horizontal overflow on ${label} (${width}x${height})`);
    }

    // 9. Already-open native dashboard offline authorization expiration:
    //    (a) Extended offline operation auto-locks when signed lease expires, preserving pending attendance records!
    //    (b) Standby/resume wake after expiration immediately locks an already-open online->offline dashboard!
    await gateRun.page.setViewportSize({ width: 1280, height: 900 });
    await gateRun.page.reload({ waitUntil: 'domcontentloaded' });
    await gateRun.page.waitForFunction(() => document.documentElement.style.visibility !== 'hidden', null, { timeout: 15000 });
    await gateRun.page.waitForFunction(() => window.AttendigoOfflineLifecycle?.getReadiness?.()?.status === 'READY', null, { timeout: 25000 });

    // Transition already-open online dashboard into offline mode and save a pending offline gate observation
    transportOffline = true;
    if (engineName !== 'webkit') await gateRun.context.setOffline(true);
    await gateRun.page.evaluate(async () => {
      await window.AttendigoConnectivity?.probe?.({ trigger: 'e2e-expiry-offline', forceImmediate: true });
    });
    await gateRun.page.waitForFunction(() => window.AttendigoConnectivity?.isOnline?.() === false, null, { timeout: 10000 });
    await gateRun.page.click('#studentScannerToggle');
    await gateRun.page.locator('#nativeGateOfflineBadge').waitFor({ state: 'visible', timeout: 10000 });
    await gateRun.page.fill('#nativeGateOfflineBadge', 'JHS:' + studentQr);
    await gateRun.page.click('#nativeGateOfflineSubmit');
    // The prior two gate observations have synced. Confirm the NEW review capture
    // finished and read back its exact committed encrypted outbox record before expiry.
    assert.equal((await gateRun.page.evaluate(() => window.AttendigoOffline.snapshot())).pending, 0,
      'Earlier gate observations must not count as the new expiry-test capture');
    await gateRun.page.locator('dialog[aria-labelledby="offlineGateVerifyHeading"]').getByRole('button',{name:'Save for review',exact:true}).click({timeout:10000});
    await gateRun.page.waitForFunction(() => /Saved for review/i.test(document.getElementById('nativeGateOfflinePreview')?.textContent || ''), null, { timeout: 10000 });
    const savedBeforeExpiry = await gateRun.page.evaluate(async () => {
      const rows = await window.AttendigoOffline.pending();
      return rows.filter(row => row.type === 'GATE_OBSERVATION').map(row => ({ id: row.id, owner: row.owner, encrypted: row.encrypted }));
    });
    assert.equal(savedBeforeExpiry.length, 1, 'The new gate review observation must be committed to the outbox');
    assert.ok(savedBeforeExpiry[0].encrypted?.ciphertext?.length, 'New gate observation must be encrypted at rest');

    // Shorten an already-authorized lease using the real disposable server signer.
    // Provisioning (begin/complete) is an authenticated ONLINE operation and deliberately
    // creates a fail-closed PROVISIONING state. Calling it while offline races the
    // dashboard's focus/connectivity revalidation and can lock before the expiry test.
    // Install a signed, shorter fixture atomically, retaining the existing device key,
    // account, epoch, trusted issuer and clock observations. No production code or
    // verification policy is bypassed; the browser must verify the new signature.
    const previousGrant = await gateRun.page.evaluate(async () => {
      const store = window.AttendigoOfflineAuthorizationStore;
      const verified = await window.AttendigoInlineOffline.revalidateAuthorization({
        trigger: 'e2e-before-short-lease', forceLockIfUnauthorized: true
      });
      const claims = await store.authorize('GATE_KEEPER');
      return { authorized: Boolean(verified?.authorized), claims, generation: await store.checkpoint('GATE_KEEPER') };
    });
    assert.equal(previousGrant.authorized, true, 'Native dashboard must be authorized before shortening its lease');
    assert.equal(previousGrant.claims?.role, 'GATE_KEEPER');
    assert.equal(previousGrant.claims?.accountId, String(gatekeeper.userId));
    assert.equal(previousGrant.claims?.schoolId, String(schoolId));
    assert.ok(previousGrant.generation);
    const originalClaims = previousGrant.claims;
    const shortExpiry = Date.now() + 6000;
    assert.ok(shortExpiry > originalClaims.issuedAt && shortExpiry < originalClaims.expiresAt,
      'Expiry fixture must shorten, never extend, the existing authorization');
    const originalPayload = Buffer.from(JSON.stringify(originalClaims)).toString('base64url');
    const shortPayload = Buffer.from(JSON.stringify({ ...originalClaims, expiresAt: shortExpiry })).toString('base64url');
    const shortSignature = crypto.sign('sha256', Buffer.from(shortPayload), {
      key: signer.privateKey, dsaEncoding: 'ieee-p1363'
    }).toString('base64url');
    const shortCompleted = await gateRun.page.evaluate(async ({ generation, originalPayload, shortPayload, shortSignature, shortExpiry }) => {
      // Test-only fixture: compare and replace the signed lease in one transaction.
      // The existing grant must not have been revoked or superseded.
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('attendigo-offline-authorization-v1', 1);
        open.onerror = () => reject(open.error);
        open.onblocked = () => reject(Error('Authorization fixture database blocked'));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('roles', 'readwrite');
          const roles = tx.objectStore('roles');
          let installed = false;
          const request = roles.get('GATE_KEEPER');
          request.onsuccess = () => {
            const row = request.result;
            if (row?.state !== 'AUTHORIZED' || row.generation !== generation || row.lease?.payload !== originalPayload) {
              tx.abort();
              return;
            }
            roles.put({ ...row, lease: { ...row.lease, payload: shortPayload, signature: shortSignature } });
            installed = true;
          };
          tx.oncomplete = () => { db.close(); installed ? resolve() : reject(Error('Signed lease fixture not installed')); };
          tx.onabort = tx.onerror = () => { db.close(); reject(tx.error || Error('Authorization fixture superseded')); };
        };
      });
      const store = window.AttendigoOfflineAuthorizationStore;
      const signedClaims = await store.authorize('GATE_KEEPER');
      if (signedClaims?.expiresAt !== shortExpiry) return { authorized: false, reason: 'SIGNED_LEASE_REJECTED' };
      // A focus-triggered revalidation may already be in flight for the original
      // still-valid grant. Recheck once after it settles to schedule the shorter lease.
      let reval = await window.AttendigoInlineOffline.revalidateAuthorization({
        trigger: 'e2e-short-lease', forceLockIfUnauthorized: true
      });
      if (reval?.authorized && reval.claims?.expiresAt !== shortExpiry) {
        reval = await window.AttendigoInlineOffline.revalidateAuthorization({
          trigger: 'e2e-short-lease-current', forceLockIfUnauthorized: true
        });
      }
      return { authorized: Boolean(reval?.authorized), expiry: reval?.claims?.expiresAt, reason: reval?.reason || null };
    }, { generation: previousGrant.generation, originalPayload, shortPayload, shortSignature, shortExpiry });
    assert.equal(shortCompleted.authorized, true,
      'Short-lived signed lease must validate and preserve already-open native dashboard while unexpired: ' + JSON.stringify(shortCompleted));
    assert.equal(shortCompleted.expiry, shortExpiry, 'Native enforcement must track the NEW signed expiry, not the original lease');
    assert.equal(await gateRun.page.locator('#attendigoOfflineLockNotice').count(), 0, 'Must NOT lock before lease expires');

    // Extended offline operation past lease expiry -> MUST auto-lock without reload or user action!
    await gateRun.page.locator('#attendigoOfflineLockNotice').waitFor({ state: 'visible', timeout: 10000 });
    const expiryCheck = await gateRun.page.evaluate(async () => {
      const notice = document.getElementById('attendigoOfflineLockNotice');
      const hiddenSiblings = [...document.body.children]
        .filter(c => c !== notice && c.tagName !== 'SCRIPT' && c.tagName !== 'STYLE' && c.tagName !== 'LINK')
        .every(c => c.style.visibility === 'hidden' && c.getAttribute('aria-hidden') === 'true');
      return { lockReason: notice?.dataset?.lockReason || null, hiddenSiblings };
    });
    assert.equal(expiryCheck.lockReason, 'LEASE_EXPIRED', 'Extended offline auto-lock must record LEASE_EXPIRED');
    assert.equal(expiryCheck.hiddenSiblings, true, 'Underlying sensitive native DOM children must be hidden when locked');
    // Read the actual persisted record by primary key, not a database-wide count
    // or an authorized UI snapshot (access must be locked after expiry). Allow
    // brief IndexedDB connection recovery, but never accept a missing, replaced,
    // unencrypted or altered record. The outage stays in force throughout.
    const persistedAfterExpiry = await gateRun.page.evaluate(async (expected) => {
      const read = () => new Promise((resolve, reject) => {
        const req = indexedDB.open('attendigo-device-attendance-v1', 2);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('events', 'readonly');
          const recordReq = tx.objectStore('events').get(expected.id);
          let row;
          recordReq.onsuccess = () => { row = recordReq.result; };
          tx.oncomplete = () => { db.close(); resolve(row ? { id: row.id, owner: row.owner, encrypted: row.encrypted } : null); };
          tx.onabort = tx.onerror = () => { db.close(); reject(tx.error || Error('Outbox read failed')); };
        };
      });
      let observed = null, error = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          observed = await read();
          error = null;
          if (observed) break;
        } catch (err) { error = String(err?.name || 'Storage error'); }
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
      return { record: observed, error };
    }, savedBeforeExpiry[0]);
    assert.deepEqual(persistedAfterExpiry.record, savedBeforeExpiry[0],
      'Pending attendance record must survive authorization expiration unchanged (read error: ' + persistedAfterExpiry.error + ')');
    const unsyncedGateRows = await pool.query('SELECT COUNT(*)::int AS c FROM offline_gate_observations WHERE school_id=$1', [schoolId]);
    assert.equal(unsyncedGateRows.rows[0].c, 2, 'The new observation must not reach the server during the simulated outage');

    // Standby/resume wake after offline expiration on an already-open online->offline dashboard
    transportOffline = false;
    if (engineName !== 'webkit') await gateRun.context.setOffline(false);
    const standbyPage = await gateRun.context.newPage();
    await standbyPage.goto(origin + '/portal.html', { waitUntil: 'domcontentloaded' });
    await standbyPage.waitForFunction(() => document.documentElement.style.visibility !== 'hidden', null, { timeout: 15000 });
    await standbyPage.waitForFunction(() => window.AttendigoOfflineLifecycle?.getReadiness?.()?.status === 'READY', null, { timeout: 25000 });
    // Enter offline outage, revoke/expire authorization while hidden (standby), then wake via visibilitychange
    transportOffline = true;
    if (engineName !== 'webkit') await gateRun.context.setOffline(true);
    await standbyPage.evaluate(async () => {
      await window.AttendigoConnectivity?.probe?.({ trigger: 'e2e-standby-expiry', forceImmediate: true });
      await window.AttendigoOfflineAuthorizationStore.revoke('GATE_KEEPER');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await standbyPage.locator('#attendigoOfflineLockNotice').waitFor({ state: 'visible', timeout: 10000 });
    await standbyPage.close();
    transportOffline = false;
    if (engineName !== 'webkit') await gateRun.context.setOffline(false);
    await gateRun.context.close();

    const uniqueRoles = [...new Set(rolesVerified)];
    assert.deepEqual(uniqueRoles.sort(), ['DEPARTMENT_HEAD', 'GATE_KEEPER', 'PARENT', 'PRINCIPAL', 'SCHOOL_ADMIN', 'STUDENT', 'TEACHER']);
    console.log(JSON.stringify({
      suite: 'unified-offline-playwright',
      engine: engineName,
      status: 'PASS',
      swRelease: EXPECTED_SW_RELEASE,
      rolesVerified: uniqueRoles,
      paritySnapshots,
      swConfirmedAssetCachingBeforeReadyVerified: true,
      alreadyOpenOfflineAuthorizationExpirationVerified: true,
      pendingAttendancePreservedAfterExpiration: true,
      zeroOverlayReplacementAcrossAll7Roles: true,
      scrollPositionPreservedAcrossOfflineAndStandby: true,
      coldReopenNativeDashboardParityVerified: true,
      historySchoolDatesPreservedOnlineAndOffline: true,
      populatedAndGenuinelyEmptyRosterDistinctionVerified: true,
      teacherNativeOfflineQrToStudentSyncVerified: true,
      teacherNativeManualMarksSyncVerified: true,
      gatekeeperNativeStudentAndStaffDtrSafetyVerified: true,
      online503NativeFallbackVerified: true,
      signOutFailClosedLockVerified: true,
      responsiveViewportsZeroOverflow: ['1280x900', '768x1024', '390x844', '375x812']
    }, null, 2));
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

main().catch(err => {
  if (process.env.GITHUB_ACTIONS === 'true') {
    const failure = String(err.message).split('\n')[0].slice(0, 300).replaceAll('%', '%25');
    console.error(`::error title=Authenticated browser acceptance::${failure}`);
  }
  console.error(err);
  process.exitCode = 1;
});
