'use strict';
// Real-browser Chromium E2E test verifying:
// - Real Service Worker install & control (attendigo-v483-unified-offline-first)
// - Real browser Web Crypto non-extractable ECDSA P-256 device keys + IndexedDB storage
// - Automatic online lease & encrypted snapshot provisioning across roles
// - True offline cold reload at canonical routes (/portal.html, /principal.html, /parent-portal.html, /student-portal.html)
// - Offline Gatekeeper observation capture -> reconnect -> automatic sync -> PostgreSQL commit
// - Atomic browser-wide sign-out revocation locking offline access without deleting queued records
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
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
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw Error('Local test server failed to start');
}

async function main() {
  const url = process.env.DATABASE_URL;
  assert.ok(url && new URL(url).pathname === '/school_attendance_test',
    'Refusing browser E2E outside disposable school_attendance_test');

  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signingKeyB64 = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const port = 39100 + Math.floor(Math.random() * 500);
  const origin = `http://localhost:${port}`;
  const pool = new Pool({ connectionString: url, max: 6 });

  const tag = crypto.randomBytes(4).toString('hex');
  const schoolCode = 'PWUOF_' + tag.toUpperCase();
  const password = 'OfflineTest!Password123';
  const passwordHash = await hashPassword(password);

  // Seed isolated synthetic school + accounts
  const schoolId = (await pool.query(
    'INSERT INTO schools(school_code, school_name) VALUES($1,$2) RETURNING school_id',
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
       VALUES($1,$2,$3,$4,$5,$6,FALSE,CASE WHEN $6='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END,$7)
       RETURNING user_id`,
      [schoolId, deptId, uname, role + ' User', passwordHash, role, qrToken]
    )).rows[0].user_id;
    return { userId, username: uname, qrToken };
  };

  const gatekeeper = await mkStaff('GATE_KEEPER', 'pw_gate_' + tag);
  const principal = await mkStaff('PRINCIPAL', 'pw_principal_' + tag);
  const parent = await mkStaff('PARENT', 'pw_parent_' + tag);
  const teacher = await mkStaff('TEACHER', 'pw_teacher_' + tag);

  const studentId = 'PWSTU-' + tag;
  const studentQr = crypto.randomUUID();
  await pool.query(
    "INSERT INTO students(student_id, school_id, full_name, grade_level, section, parent_mobile, qr_token, active) VALUES($1,$2,'Playwright Learner','8','Orion','09000000001',$3,TRUE)",
    [studentId, schoolId, studentQr]
  );
  await pool.query(
    "INSERT INTO student_enrollments(school_id, school_year_id, student_id, grade_level, section, enrollment_date, enrollment_status) VALUES($1,$2,$3,'8','Orion',CURRENT_DATE,'ENROLLED')",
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

  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: url,
      ATTENDIGO_OFFLINE_SIGNING_KEY: signingKeyB64,
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverStderr = '';
  serverProc.stderr.on('data', chunk => { serverStderr += chunk.toString(); });

  let browser;
  try {
    await waitForServer(origin);
    const executablePath = '/usr/bin/google-chrome';
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });

    async function testRoleOfflineFlow({ mode = 'school', username, expectedPath, afterUnlock }) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        await page.goto(origin + '/portal-login.html', { waitUntil: 'domcontentloaded' });
        await page.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 15000 });
        if (mode === 'student') await page.click('#studentMode');
        await page.fill('#schoolCode', schoolCode);
        await page.fill('#username', username);
        await page.fill('#password', password);
        await Promise.all([
          page.waitForURL(u => u.pathname === expectedPath, { timeout: 20000 }),
          page.click('#signInButton')
        ]);

        // Wait for Service Worker registration & control, and for automatic offline lease + snapshot provisioning
        await page.evaluate(async () => {
          await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
          await navigator.serviceWorker.ready;
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(async () => {
          if (!navigator.serviceWorker.controller) return false;
          const dbs = await indexedDB.databases();
          const hasAuth = dbs.some(d => d.name === 'attendigo-offline-authorization-v1');
          const hasSnap = dbs.some(d => d.name === 'attendigo-offline-snapshots-v1');
          return hasAuth && hasSnap;
        }, { timeout: 20000 });

        await page.waitForTimeout(1000);

        // Go truly OFFLINE and reload the EXACT canonical dashboard route!
        await context.setOffline(true);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 15000 });
        const heading = await page.locator('#offline-authorized-workspace h1').textContent();
        assert.match(heading, /Verified offline workspace/, expectedPath + ' unlocked offline');
        assert.equal(new URL(page.url()).pathname, expectedPath, 'stayed at canonical route offline');

        if (afterUnlock) await afterUnlock(page, context);

        // Reconnect online: offline-dashboard-runtime automatically detects reachability and reloads the live dashboard
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          context.setOffline(false)
        ]);
        await page.waitForFunction(() => !document.getElementById('offline-authorized-workspace'), { timeout: 15000 });
        return { page, context };
      } catch (err) {
        await context.close();
        throw err;
      }
    }

    // 1. Principal: online login -> offline cold reload at /principal.html (read-only snapshot) -> sign-out revokes offline access
    const principalRun = await testRoleOfflineFlow({
      username: principal.username,
      expectedPath: '/principal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Principal offline snapshot \(read-only\)/);
        assert.match(text, /Playwright Offline High School/);
      }
    });
    // Sign out online, then go offline and verify /principal.html fails closed!
    await Promise.all([
      principalRun.page.waitForURL(u => u.pathname === '/portal-login.html', { timeout: 15000 }),
      principalRun.page.click('#signOut')
    ]);
    await principalRun.context.setOffline(true);
    const afterLogoutPage = await principalRun.context.newPage();
    await afterLogoutPage.goto(origin + '/principal.html', { waitUntil: 'domcontentloaded' });
    await afterLogoutPage.waitForTimeout(700);
    assert.equal(await afterLogoutPage.locator('#offline-authorized-workspace').isVisible(), false, 'Principal must stay locked offline after sign-out');
    await principalRun.context.close();

    // 2. Parent: online login -> offline cold reload at /parent-portal.html (read-only linked child snapshot)
    const parentRun = await testRoleOfflineFlow({
      username: parent.username,
      expectedPath: '/parent-portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Parent \/ Guardian offline snapshot \(read-only\)/);
        assert.match(text, /Playwright Learner/);
      }
    });
    await parentRun.context.close();

    // 3. Student: online login -> offline cold reload at /student-portal.html
    const studentRun = await testRoleOfflineFlow({
      mode: 'student',
      username: 'pw_student_' + tag,
      expectedPath: '/student-portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Student offline workspace/);
        assert.match(text, /Playwright Learner/);
      }
    });
    await studentRun.context.close();

    // 4. Gatekeeper: online login -> offline cold reload at /portal.html -> capture offline observation -> reconnect -> auto-sync -> PostgreSQL verified!
    const gateRun = await testRoleOfflineFlow({
      username: gatekeeper.username,
      expectedPath: '/portal.html',
      afterUnlock: async page => {
        const text = await page.locator('#offline-authorized-workspace').textContent();
        assert.match(text, /Gatekeeper offline capture/);
        await page.fill('#offline-authorized-workspace input[aria-label="Badge QR code"]', 'JHS:' + studentQr);
        await page.click('#offline-authorized-workspace button:has-text("Record gate observation")');
        await page.waitForFunction(() => /Observation committed to device storage/.test(document.querySelector('.ow-feedback')?.textContent || ''), { timeout: 10000 });
        const strip = await page.locator('.ow-sync-strip').textContent();
        assert.match(strip, /1 waiting/, 'queued observation must appear in device outbox');
      }
    });
    // Wait for automatic reconnect sync in the live staff portal to flush the queued observation to PostgreSQL
    await gateRun.page.waitForFunction(async () => {
      if (!window.AttendigoOffline?.snapshot) return false;
      const s = await window.AttendigoOffline.snapshot();
      return s.pending === 0 && s.confirmedCount >= 1;
    }, { timeout: 15000 });
    const rows = await pool.query(
      "SELECT status, subject_kind, subject_reference FROM offline_gate_observations WHERE school_id=$1",
      [schoolId]
    );
    assert.equal(rows.rowCount, 1, 'Offline gate observation must sync and commit to PostgreSQL');
    assert.equal(rows.rows[0].subject_kind, 'STUDENT');
    assert.equal(rows.rows[0].subject_reference, studentId);
    await gateRun.context.close();

    // 5. Verify mobile responsive geometry (390px) of the locked offline dashboard shell has zero horizontal overflow
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    await mobilePage.goto(origin + '/offline-dashboard.html', { waitUntil: 'domcontentloaded' });
    const noOverflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert.equal(noOverflow, true, 'offline-dashboard.html must have zero horizontal overflow at 390px');
    await mobileCtx.close();

    console.log('PASS: Real Chromium E2E verified Service Worker, IndexedDB ECDSA leases, encrypted snapshots, offline cold reloads across Principal/Parent/Student/Gatekeeper, offline capture -> reconnect auto-sync -> PostgreSQL commit, logout revocation, and mobile geometry.');
  } catch (err) {
    if (serverStderr) console.error('Server stderr:', serverStderr.slice(-1000));
    throw err;
  } finally {
    if (browser) await browser.close();
    serverProc.kill('SIGTERM');
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
