'use strict';
// Authenticated acceptance for all eight portals on the deployed candidate.
// Supply the fixture school and dedicated accounts through the environment.
//   STAGING_ORIGIN=https://attendigo-staging.onrender.com \
//   STAGING_DEPLOYMENT_SHA=<FULL_CANDIDATE_SHA> \
//   STAGING_SCHOOL_CODE=<STAGING_CODE> \
//   STAGING_ACCOUNTS_JSON='[{"role":"SCHOOL_ADMIN","username":"...","password":"..."}, ...]' \
//   node scripts/verify-staging-authenticated-offline.cjs
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_ORIGINS = new Set(['https://attendigo-staging.onrender.com']);
const ROLE_ROUTES = {
  SUPER_ADMIN: '/portal.html',
  SCHOOL_ADMIN: '/portal.html',
  DEPARTMENT_HEAD: '/portal.html',
  PRINCIPAL: '/principal.html',
  TEACHER: '/portal.html',
  GATE_KEEPER: '/portal.html',
  PARENT: '/parent-portal.html',
  STUDENT: '/student-portal.html'
};

const MODULE_GUIDES = {
  SUPER_ADMIN: 'platform-reliability',
  SCHOOL_ADMIN: 'monitor-class-registers',
  DEPARTMENT_HEAD: 'schedule-create',
  PRINCIPAL: 'principal-ob-decision',
  TEACHER: 'class-attendance',
  GATE_KEEPER: 'gatekeeper-scan',
  PARENT: 'parent-grade-acknowledgement',
  STUDENT: 'student-qr-confirm'
};

function validateAccounts(accounts) {
  const required = Object.keys(ROLE_ROUTES);
  assert.ok(Array.isArray(accounts) && accounts.length === required.length, 'Exactly eight staging accounts are required');
  const roles = accounts.map(acct => String(acct?.role || '').toUpperCase());
  assert.deepEqual([...roles].sort(), [...required].sort(), 'Each of the eight roles must appear exactly once');
  for (const acct of accounts) {
    assert.ok(typeof acct.username === 'string' && acct.username.trim() && typeof acct.password === 'string' && acct.password.length, 'Each staging role requires credentials');
  }
  return accounts;
}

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
  const expectedDeployment = process.env.STAGING_DEPLOYMENT_SHA;
  if (ALLOWED_ORIGINS.has(origin) || expectedDeployment) {
    assert.match(expectedDeployment || '', /^[a-f0-9]{40}$/, 'STAGING_DEPLOYMENT_SHA must identify the full staging deployment commit');
  }
  const schoolCode = String(process.env.STAGING_SCHOOL_CODE || '').trim();
  const rawAccounts = process.env.STAGING_ACCOUNTS_JSON || '';
  if (!schoolCode || !rawAccounts) {
    throw new Error('STAGING_SCHOOL_CODE and STAGING_ACCOUNTS_JSON are required (never hardcode staging credentials in source).');
  }
  let parsedAccounts;
  try { parsedAccounts = JSON.parse(rawAccounts); }
  catch { throw Error('STAGING_ACCOUNTS_JSON must contain valid JSON.'); }
  const accounts = validateAccounts(parsedAccounts);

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
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256(Buffer.from(await swRes.arrayBuffer())), sha256(swSrc), 'staging must serve the checked-out worker bytes');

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
  let verifiedGuideSteps = 0;
  const verifiedModuleAnchors = [];
  const helpTopics = require('../public/attendigo-help-topics');
  let observedDeployment;
  let phase = '';
  try {
    for (const acct of accounts) {
      const role = String(acct.role || '').toUpperCase();
      const expectedPath = ROLE_ROUTES[role];
      const platform = role === 'SUPER_ADMIN';
      assert.ok(expectedPath, 'Unsupported role: ' + role);
      assert.ok(acct.username && acct.password, 'username and password required for ' + role);

      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        phase = 'sign-in';
        await page.goto(origin + '/portal-login.html' + (platform ? '?mode=platform' : ''), { waitUntil: 'domcontentloaded', timeout: 60000 });
        assert.ok(new URL(page.url()).origin === origin, 'Staging sign-in must stay on the configured origin');
        const openCinema = page.locator('#attendigoCinemaOpen');
        if (await openCinema.count() && await openCinema.isVisible()) await openCinema.click();
        await page.locator('#signInButton:not([disabled])').waitFor({ state: 'visible', timeout: 20000 });
        assert.equal(await page.locator('#loginFactorGroup').isVisible(), false, 'Second-factor entry is hidden before a verified challenge');
        if (role === 'STUDENT') await page.click('#studentMode');
        if (!platform) await page.fill('#schoolCode', schoolCode);
        await page.fill('#username', acct.username);
        await page.fill('#password', acct.password);
        await Promise.all([
          page.waitForURL(u => u.pathname === expectedPath, { timeout: 30000 }),
          page.click('#signInButton')
        ]);

        const actualRole = await page.evaluate(async () => {
          const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
          if (!response.ok) throw new Error('Authenticated identity check failed: ' + response.status);
          return (await response.json()).user?.role;
        });
        assert.equal(actualRole, role, 'Authenticated role must match requested role');

        phase = 'migration and deployment verification';
        const reliability = await page.request.get(origin + '/api/platform/reliability', { maxRedirects: 0 });
        if (platform) {
          assert.equal(reliability.status(), 200, 'Super Admin must reach protected release diagnostics');
          const { release } = await reliability.json();
          assert.equal(release.release, expectedCache, 'Server must report the same release as the public worker');
          if (expectedDeployment) assert.equal(release.commit, expectedDeployment, 'Server must report the exact staging deployment commit');
          assert.equal(release.migration?.version, 124);
          assert.equal(release.migration.status, 'VERIFIED', 'Migration 124 ledger, checksum and deployed search paths must agree');
          assert.equal(release.migration.verifiedFunctions, 16);
          assert.ok(Number.isFinite(Date.parse(release.migration.appliedAt)), 'Migration must have a recorded application time');
          assert.equal(release.authenticatorMigration?.version, 125);
          assert.equal(release.authenticatorMigration.status, 'VERIFIED', 'Authenticator migration ledger and live access boundaries must agree');
          assert.equal(release.authenticatorMigration.verifiedColumns, 3);
          assert.equal(release.authenticatorMigration.clientAccessRestricted, true);
          let databaseProvider;
          if (ALLOWED_ORIGINS.has(origin)) {
            assert.equal(release.provider, 'Supabase', 'Hosted staging must be configured for Supabase');
            const measurement = await page.request.get(origin + '/api/platform/storage', { maxRedirects: 0 });
            assert.equal(measurement.status(), 200, 'Super Admin must reach the measured database diagnostics');
            databaseProvider = (await measurement.json()).storage?.provider;
            assert.equal(databaseProvider, 'Supabase', 'Hosted staging must measure its active Supabase pool');
          }
          observedDeployment = { commit:release.commit, migration:release.migration, authenticatorMigration:release.authenticatorMigration, databaseProvider };
        } else {
          assert.ok([401, 403].includes(reliability.status()), 'School accounts must not read platform release diagnostics');
        }

        phase = 'workspace Help Guide';
        const helpConfigPath = platform ? '/api/platform/help/config' : '/api/help/config';
        const policyResponse = await page.request.get(origin + helpConfigPath, { maxRedirects: 0 });
        assert.equal(policyResponse.status(), 200, 'Help policy must authorize the verified role');
        const policy = await policyResponse.json();
        const ownGuide = helpTopics.forRole(role).find(topic => topic.workspace);
        assert.equal(policy.revision, helpTopics.revision);
        assert.deepEqual(policy.activeIds.filter(id => id.startsWith('workspace-')), [ownGuide.id]);
        if (platform || role === 'STUDENT' || role === 'PARENT') assert.equal(policy.aiEnabled, false);
        const otherConfigPath = platform ? '/api/help/config' : '/api/platform/help/config';
        const otherPolicy = await page.request.get(origin + otherConfigPath, { maxRedirects: 0 });
        assert.ok([401, 403].includes(otherPolicy.status()), 'Other session scope must be rejected');
        if (role === 'PRINCIPAL') await page.locator('#principalOpenHelp').click({ timeout: 15000 });
        await page.locator('#attendigoHelpLauncher').click({ timeout: 15000 });
        await page.locator('#attendigoHelpTourEntry').click({ timeout: 15000 });
        await page.locator(`.ah-tour-choice[data-tour-topic="${ownGuide.id}"]`).click({ timeout: 15000 });
        const tour = page.locator('.ah-tour-coach');
        const steps = helpTopics.tourPlan(ownGuide.id, role);
        const counter = tour.locator('.ah-tour-count');
        await counter.waitFor({ state: 'visible', timeout: 15000 });
        // The launcher skips the navigation step when the relevant view is open.
        if ((await counter.textContent())?.startsWith('Step 2 ')) {
          await tour.getByRole('button', { name: 'Back', exact: true }).click();
        }
        for (const [index, step] of steps.entries()) {
          await tour.getByText(`Step ${index + 1} of ${steps.length}`, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
          const target = page.locator(step.nav ? '#' + step.nav : step.selector);
          await target.waitFor({ state: 'visible', timeout: 15000 });
          await page.locator('.ah-tour-ring').waitFor({ state: 'visible', timeout: 15000 });
          const advance = tour.getByRole('button', { name: index === steps.length - 1 ? 'Finish' : 'Next', exact: true });
          if (step.nav && await advance.isDisabled()) {
            await target.click({ timeout: 15000 });
          } else {
            await advance.click({ timeout: 15000 });
          }
          verifiedGuideSteps++;
        }
        await tour.waitFor({ state: 'detached', timeout: 15000 });

        phase = 'module Help Guide';
        const moduleId = MODULE_GUIDES[role];
        assert.ok(policy.activeIds.includes(moduleId), 'The module guide must be approved for this role');
        assert.equal(policy.topicRevisions[moduleId], helpTopics.topicRevisions[moduleId]);
        const [entry, firstControl] = helpTopics.tourPlan(moduleId, role);
        assert.ok(firstControl?.selector, 'The guide must highlight a module control');
        await page.locator('#attendigoHelpTourEntry').click({ timeout: 15000 });
        await page.locator(`.ah-tour-choice[data-tour-topic="${moduleId}"]`).click({ timeout: 15000 });
        await counter.waitFor({ state: 'visible', timeout: 15000 });
        if ((await counter.textContent())?.startsWith('Step 1 ')) {
          const target = page.locator('#' + entry.nav);
          if (await target.evaluate(element => element.matches('a,button'))) {
            await target.click({ timeout: 15000 });
          } else {
            await tour.getByRole('button', { name: 'Next', exact: true }).click({ timeout: 15000 });
          }
        }
        await tour.locator('.ah-tour-title').getByText(firstControl.label, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
        await page.locator(firstControl.selector).waitFor({ state: 'visible', timeout: 15000 });
        await page.locator('.ah-tour-ring').waitFor({ state: 'visible', timeout: 15000 });
        await tour.getByRole('button', { name: 'Exit on-screen guide', exact: true }).click();
        verifiedModuleAnchors.push({role,topic:moduleId,selector:firstControl.selector});
        if (platform) {
          verifiedRoles.push(role);
          continue;
        }

        phase = 'offline provisioning';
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
        phase = 'offline cold reopen';
        await page.close();
        await context.setOffline(true);
        const coldPage = await context.newPage();
        await coldPage.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await coldPage.waitForURL(url => url.pathname === expectedPath, { timeout: 20000 });
        await coldPage.waitForFunction(verifiedRole => {
          return document.documentElement.style.visibility !== 'hidden' &&
            window.__attendigoOfflineContext?.claims?.role === verifiedRole;
        }, role, { timeout: 20000 });
        assert.equal(await coldPage.evaluate(() => sessionStorage.getItem('schoolAttendance.accessToken')), null);
        assert.equal(await coldPage.locator('#offline-authorized-workspace').isVisible(), false);
        await coldPage.locator('#connectionStatus').waitFor({ state: 'visible', timeout: 15000 });

        phase = 'reconnection';
        const nativePage = await coldPage.evaluateHandle(() => document);
        await context.setOffline(false);
        await coldPage.evaluate(() => window.AttendigoConnectivity.probe({ trigger: 'staging-acceptance' }));
        await coldPage.waitForFunction(() => window.AttendigoConnectivity?.isOnline?.(), null, { timeout: 25000 });
        assert.equal(await coldPage.evaluate(previous => document === previous, nativePage), true);
        await nativePage.dispose();

        // Atomic sign-out revokes offline access
        phase = 'restore online controls for sign-out';
        await coldPage.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
        await coldPage.locator('#attendigoHelpLauncher').waitFor({ state: 'attached', timeout: 15000 });
        assert.equal((await coldPage.request.get(origin + '/api/auth/me')).status(), 200);
        const signOutSelector = role === 'PRINCIPAL' ? '#signOut' : role === 'STUDENT' ? '#studentLogout' : '#logoutButton';
        const signOutBtn = coldPage.locator(signOutSelector);
        if (expectedPath === '/portal.html') {
          if (!await signOutBtn.isVisible()) await coldPage.locator('#accountMenuButton').evaluate(button => button.click());
        } else if (role === 'STUDENT') {
          if (!await signOutBtn.isVisible()) await coldPage.locator('#studentAccountTrigger').evaluate(button => button.click());
        }
        await signOutBtn.waitFor({ state: 'visible', timeout: 15000 });
        phase = 'end the online session';
        await Promise.all([
          coldPage.waitForURL(u => u.pathname === '/portal-login.html', { waitUntil: 'commit', timeout: 20000 }),
          signOutBtn.evaluate(button => button.click(), null, { timeout: 10000 })
        ]);
        assert.equal((await coldPage.request.get(origin + '/api/auth/me')).status(), 401, 'Sign-out must end the online session');
        phase = 'verify offline sign-out revocation';
        await coldPage.waitForFunction(() => typeof window.AttendigoOfflineAuthorizationStore?.authorize === 'function');
        const revoked = await coldPage.evaluate(async role => !(await window.AttendigoOfflineAuthorizationStore.authorize(role)), role);
        assert.equal(revoked, true, role + ' must have no authorized lease after sign-out');
        await context.setOffline(true);
        const lockedPage = await context.newPage();
        const protectedResponse = await lockedPage.goto(origin + expectedPath, { waitUntil: 'domcontentloaded', timeout: 15000 });
        // Chromium's service worker can receive a live denial even when the tab
        // is offline. The local lease above must be revoked in either case.
        if (![401, 403].includes(protectedResponse?.status())) {
          await lockedPage.waitForFunction(() => {
            const lock = document.getElementById('attendigoOfflineLockNotice');
            const login = location.pathname === '/portal-login.html' && document.getElementById('signInButton');
            const fallback = document.querySelector('.workspace-status[aria-labelledby="workspace-title"]');
            return Boolean((lock || login || fallback)?.getClientRects().length);
          }, null, { timeout: 15000 });
        }
        assert.equal(await lockedPage.locator('#offline-authorized-workspace').isVisible(), false, role + ' must fail closed offline after sign-out');
        verifiedRoles.push(role);
      } catch (error) {
        const scrubbed = phase === 'sign-in' ? 'Sign-in could not be verified.' :
          error.message.replaceAll(acct.password, '[password]').replaceAll(acct.username, '[account]').replaceAll(schoolCode, '[school]');
        throw new Error(`${role} ${phase}: ${scrubbed}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  assert.deepEqual([...verifiedRoles].sort(), Object.keys(ROLE_ROUTES).sort(), 'Every role must complete all checks');
  console.log(JSON.stringify({
    suite: 'staging-authenticated-offline',
    origin,
    release: expectedCache,
    deployment: observedDeployment,
    offlineSigningConfigured: true,
    rolesVerified: verifiedRoles,
    roleScopedHelpVerified: true,
    verifiedGuideSteps,
    verifiedModuleAnchors,
    coldReopenVerified: true,
    signOutRevocationVerified: true
  }));
}

if (require.main === module) {
  main().catch(err => { console.error(err.message || err); process.exitCode = 1; });
}

module.exports = { validateOrigin, validateAccounts, ROLE_ROUTES };
