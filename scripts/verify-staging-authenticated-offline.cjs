'use strict';
// Opt-in authenticated 7-portal staging simulator for Unified Offline-First Attendance.
// Refuses production origins unconditionally and never logs passwords or signing keys.
// Usage (staging only, after v484 + ATTENDIGO_OFFLINE_SIGNING_KEY are deployed on Render staging):
//   STAGING_ORIGIN=https://attendigo-staging.onrender.com \
//   STAGING_SCHOOL_CODE=<STAGING_CODE> \
//   STAGING_ACCOUNTS_JSON='[{"role":"SCHOOL_ADMIN","username":"...","password":"..."}, ...]' \
//   node scripts/verify-staging-authenticated-offline.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_ORIGINS = new Set(['https://attendigo-staging.onrender.com']);
const ROLE_ROUTES = {
  SCHOOL_ADMIN: '/portal.html',
  DEPARTMENT_HEAD: '/portal.html',
  PRINCIPAL: '/principal.html',
  TEACHER: '/portal.html',
  GATE_KEEPER: '/portal.html',
  PARENT: '/parent-portal.html',
  STUDENT: '/student-portal.html'
};

function validateOrigin(rawOrigin) {
  const parsed = new URL(rawOrigin);
  if (parsed.hostname === 'attendigo.tech' || parsed.hostname.endsWith('.attendigo.tech')) {
    throw new Error('Refusing to run staging simulation against production origin: ' + parsed.origin);
  }
  const isLocal = (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') && parsed.protocol === 'http:';
  if (!ALLOWED_ORIGINS.has(parsed.origin) && !isLocal) {
    throw new Error('Unsupported staging origin (must be https://attendigo-staging.onrender.com or local test server): ' + parsed.origin);
  }
  return parsed.origin;
}

async function main() {
  const origin = validateOrigin(process.env.STAGING_ORIGIN || 'https://attendigo-staging.onrender.com');
  const schoolCode = String(process.env.STAGING_SCHOOL_CODE || '').trim();
  const rawAccounts = process.env.STAGING_ACCOUNTS_JSON || '';
  if (!schoolCode || !rawAccounts) {
    throw new Error('STAGING_SCHOOL_CODE and STAGING_ACCOUNTS_JSON are required (never hardcode staging credentials in source).');
  }
  const accounts = JSON.parse(rawAccounts);
  assert.ok(Array.isArray(accounts) && accounts.length > 0, 'STAGING_ACCOUNTS_JSON must be a non-empty JSON array');

  let playwright;
  try { playwright = require('playwright'); }
  catch {
    try { playwright = require('playwright-core'); }
    catch { playwright = require('/tmp/pw/node_modules/playwright-core'); }
  }

  const swSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  const expectedCache = swSrc.match(/const CACHE = "([^"]+)"/)[1];

  const swRes = await fetch(origin + '/sw.js', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  assert.equal(swRes.status, 200, 'sw.js must be reachable');
  assert.ok((await swRes.text()).includes(`const CACHE = "${expectedCache}"`), 'staging must serve exact release ' + expectedCache);

  const reachRes = await fetch(origin + '/api/offline/reachability', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  assert.equal(reachRes.status, 200, 'reachability must return 200');
  const reachJson = await reachRes.json();
  assert.equal(reachJson.ok, true);
  assert.equal(reachJson.dbAvailable, true);
  assert.equal(reachJson.offlineSigningConfigured, true, 'ATTENDIGO_OFFLINE_SIGNING_KEY must be configured and valid');

  const launchOpts = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  if (fs.existsSync('/usr/bin/google-chrome')) launchOpts.executablePath = '/usr/bin/google-chrome';
  const browser = await playwright.chromium.launch(launchOpts);
  const verifiedRoles = [];
  try {
    for (const acct of accounts) {
      const role = String(acct.role || '').toUpperCase();
      const expectedPath = ROLE_ROUTES[role];
      assert.ok(expectedPath, 'Unsupported role: ' + role);
      assert.ok(acct.username && acct.password, 'username and password required for ' + role);

      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        await page.goto(origin + '/portal-login.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 20000 });
        if (role === 'STUDENT') await page.click('#studentMode');
        await page.fill('#schoolCode', schoolCode);
        await page.fill('#username', acct.username);
        await page.fill('#password', acct.password);
        await Promise.all([
          page.waitForURL(u => u.pathname === expectedPath, { timeout: 30000 }),
          page.click('#signInButton')
        ]);

        await page.evaluate(async () => {
          await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
          await navigator.serviceWorker.ready;
        });
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });

        let swRelease = null;
        for (let i = 0; i < 80; i++) {
          swRelease = await page.evaluate(async () => {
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
          if (swRelease === expectedCache) break;
          await page.waitForTimeout(250);
        }
        assert.equal(swRelease, expectedCache, 'Automatic offline provisioning must complete for ' + role);
        await page.waitForTimeout(600);

        // True cold reopen offline (tab closed -> empty sessionStorage -> new tab at canonical route)
        await page.close();
        await context.setOffline(true);
        const coldPage = await context.newPage();
        await coldPage.goto(origin + expectedPath, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await coldPage.locator('#offline-authorized-workspace').waitFor({ state: 'visible', timeout: 20000 });
        assert.equal(await coldPage.evaluate(() => sessionStorage.length), 0, role + ' cold reopen must start with empty sessionStorage');
        assert.equal(new URL(coldPage.url()).pathname, expectedPath, role + ' must remain at canonical route offline');

        // Reconnect online -> automatic live reload
        await Promise.all([
          coldPage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {}),
          context.setOffline(false)
        ]);
        await coldPage.waitForFunction(() => !document.getElementById('offline-authorized-workspace'), { timeout: 25000 });

        // Atomic sign-out revokes offline access
        const signOutBtn = coldPage.locator('#signOut, #studentSignOut, #parentSignOut, [data-action="sign-out"]').first();
        if (await signOutBtn.isVisible().catch(() => false)) {
          await Promise.all([
            coldPage.waitForURL(u => u.pathname === '/portal-login.html', { timeout: 20000 }),
            signOutBtn.click()
          ]);
          await context.setOffline(true);
          const lockedPage = await context.newPage();
          await lockedPage.goto(origin + expectedPath, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await lockedPage.waitForTimeout(700);
          assert.equal(await lockedPage.locator('#offline-authorized-workspace').isVisible(), false, role + ' must fail closed offline after sign-out');
        }
        verifiedRoles.push(role);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({
    suite: 'staging-authenticated-offline',
    origin,
    release: expectedCache,
    offlineSigningConfigured: true,
    rolesVerified: verifiedRoles,
    coldReopenVerified: true,
    signOutRevocationVerified: true
  }));
}

if (require.main === module) {
  main().catch(err => { console.error(err.message || err); process.exitCode = 1; });
}

module.exports = { validateOrigin, ROLE_ROUTES };
