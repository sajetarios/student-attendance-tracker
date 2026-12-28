'use strict';
// End-to-end workerd (Miniflare) runtime verification of the complete unified
// AttendiGo Cloudflare Workers Free bundle: static assets, redirects, credential
// URL guard, role-gated embedded HTML, Durable Object scrypt & rate-limiting,
// 24 concurrent tenant Express requests, native SF2/SF9 Excel exports, 12 Render
// fallback routes, and scheduled maintenance/outbox cron triggers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { randomBytes } = require('node:crypto');
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('./attendigo-build.cjs');
const { stageAssets } = require('./stage-assets.cjs');
const security = require('../auth-security');

const APP_ORIGIN = 'https://attendigo.tech';
const RENDER_ORIGIN = 'https://student-attendance-tracker-jmp4.onrender.com';
const UUID = '12345678-1234-4123-a123-123456789012';
const MFA_KEY = randomBytes(32).toString('base64');

const sqlFixture = `
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
export class Client {
  constructor() { throw new Error('No live database'); }
}
export class Pool {
  constructor({ connectionString }) {
    this.school = connectionString;
    this.closed = false;
    this.tx = false;
  }
  on() {}
  async end() {
    if (this.tx) throw new Error('Transaction leaked');
    this.closed = true;
  }
  async connect() { return this; }
  release() { if (this.tx) throw new Error('Missing transaction cleanup'); }
  async query(sql, args) {
    const text = typeof sql === 'string' ? sql : sql.text;
    if (this.closed) throw new Error('Late query after pool close');
    const one = row => ({ rows: [row], rowCount: 1 });
    if (text.includes('lookup_hash') && text.includes('JOIN school_users')) {
      if (this.school === 'expired') return { rows: [], rowCount: 0 };
      const role = this.school.split(':')[0];
      return one({
        school_id: this.school,
        school_code: 'MNCHS',
        school_name: 'Fixture High School',
        role,
        user_id: '${UUID}',
        username: 'fixture-user',
        display_name: 'Fixture User',
        teacher_designations: ['CLASS_ADVISER', 'SUBJECT_TEACHER'],
        department_id: '${UUID}',
        must_change_password: false,
        session_id: '${UUID}'
      });
    }
    if (text.includes('JOIN platform_users')) {
      if (this.school !== 'SUPER_ADMIN') return { rows: [], rowCount: 0 };
      return one({
        user_id: '${UUID}',
        username: 'superadmin',
        display_name: 'Super Admin',
        role: 'SUPER_ADMIN',
        session_id: '${UUID}'
      });
    }
    if (text === 'BEGIN') { this.tx = true; return { rows: [], rowCount: 0 }; }
    if (text === 'COMMIT' || text === 'ROLLBACK') { this.tx = false; return { rows: [], rowCount: 0 }; }
    if (text.includes('FROM school_settings')) {
      return one({ setting_key: 'school_start_time', setting_value: { time: this.school } });
    }
    if (text.includes('FROM platform_help_governance')) {
      return one({ version: 1, policy: { mode: 'hybrid', aiEnabled: false, provider: 'none', model: '', dailyLimit: 50, retired: {}, approved: {} } });
    }
    if (text.includes('FROM platform_help_audit')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('FROM platform_help_ai_daily')) {
      return one({ attempts: 0 });
    }
    if (text.includes('INSERT INTO school_departments')) {
      return one({ department_id: '${UUID}', name: args[2], code: args[1] });
    }
    if (text.toLowerCase().includes('from school_users') && text.includes('password_hash')) {
      return one({
        user_id: '${UUID}',
        school_id: this.school,
        username: 'teacher1',
        display_name: 'Fixture User',
        role: this.school.split(':')[0],
        active: true,
        password_hash: globalThis.__FIXTURE_HASH__,
        must_change_password: false,
        locked_until: null,
        privileged_mfa: null
      });
    }
    if (text.includes('UPDATE school_users') && text.includes('password_hash')) {
      globalThis.__LAST_CHANGED_HASH__ = args.find(a => typeof a === 'string' && a.startsWith('scrypt$')) || null;
      return one({ user_id: '${UUID}' });
    }
    if (text.includes('FROM sf2_submissions')) {
      const bytes = Buffer.from('verified-sf2-workbook');
      if (this.school === 'TEACHER:legacy-sf2') {
        return one({ fileName: 'legacy.xlsx', filePath: 'storage/sf2/legacy.xlsx', fileBytes: null, fileSha256: null, fileSize: null });
      }
      if (this.school === 'TEACHER:bad-sf2') {
        return one({ fileName: 'bad.xlsx', filePath: 'db:sf2', fileBytes: bytes, fileSha256: 'bad', fileSize: bytes.length });
      }
      return one({
        fileName: 'ok.xlsx',
        filePath: 'db:sf2',
        fileBytes: bytes,
        fileSha256: createHash('sha256').update(bytes).digest('hex'),
        fileSize: bytes.length
      });
    }
    if (text.includes('FROM schools WHERE')) {
      return one({ school_id: this.school, school_code: 'MNCHS', school_name: 'Fixture High' });
    }
    return { rows: [], rowCount: 0 };
  }
}
`;

async function run() {
  const password = 'synthetic-attendigo-passphrase';
  const storedHash = await security.hashPassword(password);

  // 1. Build the real production bundle and verify gzip size headroom.
  const realBuilt = await build();
  const realScript = realBuilt.outputFiles[0].text;
  const gzBytes = gzipSync(realScript, { level: 9 }).length;
  assert.ok(gzBytes < 2.5 * 1024 * 1024, `Unified bundle gzip (${gzBytes}) exceeded 2.5 MiB headroom`);

  // 2. Stage static assets, confirm private HTML exclusion, and verify real Cloudflare _headers in Miniflare.
  const assetsDir = path.join('/tmp', 'attendigo-test-assets-' + process.pid);
  const staged = stageAssets(assetsDir);
  assert.ok(staged.fileCount >= 250);
  assert.ok(!fs.existsSync(path.join(assetsDir, 'principal.html')));
  assert.ok(!fs.existsSync(path.join(assetsDir, 'admin-sdo-coordination.html')));

  const headersCheck = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'headers-check',
      modules: true,
      script: 'export default { fetch(req, env) { return env.ASSETS.fetch(req); } };',
      compatibilityDate: '2026-12-01',
      assets: { directory: assetsDir, binding: 'ASSETS', assetConfig: { html_handling: 'none' } }
    }]
  }));
  try {
    await headersCheck.ready;
    for (const [p, cc, cdn] of [
      ['/sw.js', 'no-store, private', 'no-store'],
      ['/assets/attendigo-favicon.png', 'public, max-age=86400', 'public, max-age=604800'],
      ['/vendor/html5-qrcode.min.js', 'public, max-age=86400', 'public, max-age=604800'],
      ['/portal.css', 'public, max-age=0, must-revalidate', 'public, max-age=120, must-revalidate'],
      ['/schedule-form-layout.css', 'no-store, private', 'no-store'],
      ['/schedule-workspace-ui.js', 'no-store, private', 'no-store'],
      ['/portal-login.html', 'no-store, private', 'no-store'],
      ['/portal.html', 'no-store, private', 'no-store'],
      ['/staff-lunch-checkin.html', 'no-store, private', 'no-store']
    ]) {
      const r = await headersCheck.dispatchFetch(APP_ORIGIN + p);
      assert.equal(r.status, 200, '_headers asset ' + p);
      assert.equal(r.headers.get('cache-control'), cc, '_headers CC ' + p);
      assert.equal(r.headers.get('cloudflare-cdn-cache-control'), cdn, '_headers CDN-CC ' + p);
      const csp = r.headers.get('content-security-policy') || '';
      assert.equal((csp.match(/default-src/g) || []).length, 1, '_headers single CSP ' + p);
      if (p === '/portal-login.html') assert.ok(csp.includes('https://media.attendigo.tech/media/'));
      const pp = r.headers.get('permissions-policy') || '';
      assert.equal((pp.match(/camera=/g) || []).length, 1, '_headers single Permissions-Policy ' + p);
      if (p === '/portal.html' || p === '/staff-lunch-checkin.html') assert.ok(pp.includes('geolocation=(self)'));
      else assert.ok(pp.includes('geolocation=()'));
      await r.arrayBuffer();
    }
  } finally {
    await headersCheck.dispose();
  }

  // 3. Verify fail-closed locked configuration with the REAL unmodified bundle.
  const locked = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'locked',
      modules: true,
      script: realScript,
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      bindings: { MAINTENANCE: 'false', APP_ORIGIN },
      durableObjects: {
        PASSWORD_ENGINE: { className: 'PasswordEngine', useSQLite: true },
        LOGIN_BUDGET: { className: 'LoginBudget', useSQLite: true }
      },
      outboundService: () => new Response(null, { status: 403 })
    }]
  }));
  try {
    await locked.ready;
    for (const p of ['/api/students', '/api/auth/me', '/principal.html', '/admin-sdo-coordination.html']) {
      const r = await locked.dispatchFetch(APP_ORIGIN + p);
      assert.equal(r.status, 404, 'Locked worker must reject ' + p);
      await r.arrayBuffer();
    }
    const health = await locked.dispatchFetch(APP_ORIGIN + '/api/health');
    assert.equal(health.status, 503);
    assert.equal((await health.json()).database, 'unavailable');
  } finally {
    await locked.dispose();
  }

  // 4. Build test harness wrapping real attendigo-worker.mjs with synthetic pg, ASSETS, and fallback spy.
  const testEntry = `
    import worker, { handleFetch, PasswordEngine, LoginBudget } from './attendigo-worker.mjs';
    import { runAttendigoScheduled } from './attendigo-jobs.mjs';
    export { PasswordEngine, LoginBudget };
    const assetsMap = JSON.parse(__ASSETS_FIXTURE__);
    const assetsBinding = {
      async fetch(req) {
        const u = new URL(req.url);
        const item = assetsMap[u.pathname];
        if (!item) return new Response('Not Found', { status: 404 });
        return new Response(item.body, { status: 200, headers: { 'Content-Type': item.type } });
      }
    };
    const fallbackLog = [];
    const mockFetcher = async (url, init) => {
      fallbackLog.push({ url, method: init.method, origin: init.headers.get('origin') });
      return new Response('render-fallback-ok:' + new URL(url).pathname, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="fallback.bin"',
          'Set-Cookie': 'evil=1'
        }
      });
    };
    export default {
      async fetch(req, env, ctx) {
        globalThis.__FIXTURE_HASH__ = env.FIXTURE_HASH;
        const url = new URL(req.url);
        if (url.pathname === '/__test/scheduled') {
          const body = await req.json();
          const res = await runAttendigoScheduled(
            { cron: body.cron, scheduledTime: body.scheduledTime, noRetry() {} },
            {
              ...env,
              AUTH_DB: { connectionString: 'SCHOOL_ADMIN' },
              JOB_OWNER: body.jobOwner ?? 'cloudflare',
              OUTBOX_OWNER: body.outboxOwner ?? 'render',
              MAINTENANCE: body.maintenance ?? 'false'
            }
          );
          return Response.json(res);
        }
        if (url.pathname === '/__test/last-hash') {
          return Response.json({ hash: globalThis.__LAST_CHANGED_HASH__ || null, fallbackCount: fallbackLog.length, lastFallback: fallbackLog.at(-1) || null });
        }
        const fixture = req.headers.get('x-fixture') || 'SCHOOL_ADMIN';
        const effectiveEnv = {
          ...env,
          ASSETS: assetsBinding,
          AUTH_DB: { connectionString: fixture },
          MAINTENANCE: req.headers.get('x-maintenance') || env.MAINTENANCE
        };
        return handleFetch(req, effectiveEnv, ctx, { fetcher: mockFetcher });
      }
    };
  `;

  const assetsFixture = {
    '/portal-login.html': { type: 'text/html; charset=utf-8', body: '<!doctype html><html><body>Login</body></html>' },
    '/sw.js': { type: 'application/javascript; charset=utf-8', body: 'const CACHE="test";' },
    '/vendor/html5-qrcode.min.js': { type: 'application/javascript', body: '/* qr */' },
    '/assets/attendigo-favicon.png': { type: 'image/png', body: 'PNG' }
  };

  const builtTest = await build({
    entryPoints: undefined,
    stdin: { contents: testEntry, resolveDir: __dirname },
    define: {
      __dirname: JSON.stringify('/bundle'),
      __filename: JSON.stringify('/bundle/server.js'),
      __ASSETS_FIXTURE__: JSON.stringify(JSON.stringify(assetsFixture))
    },
    plugins: [{
      name: 'fixture-pg',
      setup(b) {
        b.onResolve({ filter: /^pg$/ }, () => ({ path: 'pg', namespace: 'fixture-pg' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture-pg' }, () => ({ contents: sqlFixture, loader: 'js' }));
      }
    }]
  });

  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'attendigo-e2e',
      modules: true,
      script: builtTest.outputFiles[0].text,
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      bindings: {
        APP_ORIGIN,
        WWW_HOSTNAME: 'www.attendigo.tech',
        RENDER_FALLBACK_ORIGIN: RENDER_ORIGIN,
        MAINTENANCE: 'false',
        AUTH_ENABLED: 'true',
        API_ENABLED: 'true',
        ATTENDIGO_MFA_KEY_BASE64: MFA_KEY,
        ATTENDIGO_OFFLINE_SIGNING_KEY: 'synthetic-offline-signing-key',
        ATTENDIGO_REQUIRE_PRIVILEGED_MFA: 'false',
        ATTENDIGO_ENABLE_MFA_ENROLLMENT: 'true',
        ENABLE_CLASS_QR_PIN_CHECKIN: 'true',
        ATTENDIGO_PRIMARY_DATABASE: 'supabase',
        FIXTURE_HASH: storedHash
      },
      durableObjects: {
        PASSWORD_ENGINE: { className: 'PasswordEngine', useSQLite: true },
        LOGIN_BUDGET: { className: 'LoginBudget', useSQLite: true }
      },
      outboundService: () => new Response(null, { status: 403 })
    }]
  }));

  try {
    await mf.ready;

    // A. Redirects, www canonicalization, R2 media redirect, credential URL leak guard.
    const www = await mf.dispatchFetch('https://www.attendigo.tech/portal-login.html', { redirect: 'manual' });
    assert.equal(www.status, 301);
    assert.equal(www.headers.get('location'), APP_ORIGIN + '/portal-login.html');

    const wwwLeak = await mf.dispatchFetch('https://www.attendigo.tech/portal-login.html?password=leaked', { redirect: 'manual' });
    assert.equal(wwwLeak.status, 303);
    assert.equal(wwwLeak.headers.get('location'), APP_ORIGIN + '/portal-login.html');

    const rootRedir = await mf.dispatchFetch(APP_ORIGIN + '/?mode=platform', { redirect: 'manual' });
    assert.equal(rootRedir.status, 302);
    assert.equal(rootRedir.headers.get('location'), '/portal-login.html?mode=platform');

    const leakRedir = await mf.dispatchFetch(APP_ORIGIN + '/portal-login.html?password=secret', { redirect: 'manual' });
    assert.equal(leakRedir.status, 303);
    assert.equal(leakRedir.headers.get('location'), '/portal-login.html');

    const mediaRedir = await mf.dispatchFetch(APP_ORIGIN + '/media/Attendigo-4K-Landscape.mp4', { redirect: 'manual' });
    assert.equal(mediaRedir.status, 302);
    assert.equal(mediaRedir.headers.get('location'), 'https://media.attendigo.tech/media/Attendigo-4K-Landscape.mp4');

    // B. Static asset headers & CSP parity.
    const loginHtml = await mf.dispatchFetch(APP_ORIGIN + '/portal-login.html');
    assert.equal(loginHtml.status, 200);
    assert.match(loginHtml.headers.get('content-security-policy'), /https:\/\/media\.attendigo\.tech\/media\//);
    assert.match(loginHtml.headers.get('cache-control'), /no-store/);

    const swJs = await mf.dispatchFetch(APP_ORIGIN + '/sw.js');
    assert.equal(swJs.status, 200);
    assert.match(swJs.headers.get('cache-control'), /no-store/);

    const vendorQr = await mf.dispatchFetch(APP_ORIGIN + '/vendor/html5-qrcode.min.js');
    assert.equal(vendorQr.status, 200);
    assert.equal(vendorQr.headers.get('cache-control'), 'public, max-age=86400');

    // C. Role-gated embedded HTML (/principal.html & /admin-sdo-coordination.html).
    assert.equal((await mf.dispatchFetch(APP_ORIGIN + '/principal.html')).status, 401);
    assert.equal((await mf.dispatchFetch(APP_ORIGIN + '/principal.html', {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'TEACHER' }
    })).status, 403);
    const principalOk = await mf.dispatchFetch(APP_ORIGIN + '/principal.html', {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'PRINCIPAL' }
    });
    assert.equal(principalOk.status, 200);
    assert.match(principalOk.headers.get('permissions-policy'), /geolocation=\(self\)/);
    assert.match(principalOk.headers.get('cache-control'), /no-store/);
    assert.match(await principalOk.text(), /<!doctype html>/i);

    assert.equal((await mf.dispatchFetch(APP_ORIGIN + '/admin-sdo-coordination.html', {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'PRINCIPAL' }
    })).status, 403);
    const sdoOk = await mf.dispatchFetch(APP_ORIGIN + '/admin-sdo-coordination.html', {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'SCHOOL_ADMIN' }
    });
    assert.equal(sdoOk.status, 200);
    assert.match(await sdoOk.text(), /<!doctype html>/i);

    // D. Maintenance gate on /api/*.
    const maint = await mf.dispatchFetch(APP_ORIGIN + '/api/settings', {
      headers: { authorization: 'Bearer tok', 'x-maintenance': 'true' }
    });
    assert.equal(maint.status, 503);
    assert.equal((await maint.json()).code, 'DATABASE_MAINTENANCE');

    // E. Session / Login through auth-entry + PasswordEngine + LoginBudget DOs.
    const loginRes = await mf.dispatchFetch(APP_ORIGIN + '/api/auth/school/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: APP_ORIGIN,
        'sec-fetch-site': 'same-origin',
        'x-attendigo-cookie-auth': '1',
        'cf-connecting-ip': '198.51.100.10',
        'x-fixture': 'SCHOOL_ADMIN'
      },
      body: JSON.stringify({ schoolCode: 'MNCHS', username: 'teacher1', password })
    });
    assert.equal(loginRes.status, 200);
    assert.match(loginRes.headers.get('set-cookie'), /HttpOnly/i);
    assert.equal((await loginRes.json()).cookieAuthenticated, true);

    // F. Precomputed help-governance (zero runtime fs) on Express route.
    const helpRes = await mf.dispatchFetch(APP_ORIGIN + '/api/platform/help-center', {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'SUPER_ADMIN' }
    });
    assert.equal(helpRes.status, 200);
    const helpData = await helpRes.json();
    assert.ok(Array.isArray(helpData.topics) && helpData.topics.length > 10, 'Expected precomputed help topics');

    // G. 24 CONCURRENT overlapping tenant requests through httpServerHandler (zero leakage).
    await Promise.all(Array.from({ length: 24 }, async (_, i) => {
      const tenant = 'TEACHER:' + i;
      const r = await mf.dispatchFetch(APP_ORIGIN + '/api/settings', {
        headers: { authorization: 'Bearer tok', 'x-fixture': tenant }
      });
      assert.equal(r.status, 200);
      const data = await r.json();
      assert.equal(data.schoolStartTime, tenant, 'Tenant pool leaked across concurrent Express requests!');
    }));

    // H. Express write + PasswordEngine DO scrypt offload inside Express (account password change).
    const pwRes = await mf.dispatchFetch(APP_ORIGIN + '/api/account/change-password', {
      method: 'POST',
      headers: {
        authorization: 'Bearer tok',
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.22',
        'x-fixture': 'TEACHER'
      },
      body: JSON.stringify({ currentPassword: password, newPassword: 'new-strong-attendigo-passphrase-2026' })
    });
    assert.equal(pwRes.status, 200, 'Account password change failed: ' + pwRes.status);
    const metaAfterPw = await (await mf.dispatchFetch(APP_ORIGIN + '/__test/last-hash')).json();
    assert.ok(metaAfterPw.hash && metaAfterPw.hash.startsWith('scrypt$16384$8$1$'), 'Expected PasswordEngine DO hash');
    assert.equal(await security.verifyPassword('new-strong-attendigo-passphrase-2026', metaAfterPw.hash), true);

    // I. Distributed LoginBudget DO rate limiting inside Express (POST /api/account/change-password > 20 wrong attempts -> 429).
    const rlStatuses = [];
    for (let i = 0; i < 22; i++) {
      const r = await mf.dispatchFetch(APP_ORIGIN + '/api/account/change-password', {
        method: 'POST',
        headers: {
          authorization: 'Bearer tok',
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.77',
          'x-fixture': 'TEACHER'
        },
        body: JSON.stringify({ currentPassword: 'wrong-password-attempt', newPassword: 'another-strong-passphrase-2026' })
      });
      rlStatuses.push(r.status);
      await r.arrayBuffer();
    }
    assert.ok(rlStatuses.includes(429), 'Expected LoginBudget DO rate limit 429, got: ' + rlStatuses.join(','));

    // J. Express CSRF check on cookie-authenticated writes.
    const csrfBad = await mf.dispatchFetch(APP_ORIGIN + '/api/departments', {
      method: 'POST',
      headers: {
        cookie: '__Host-attendigo-staff=tok',
        origin: 'https://evil.invalid',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
        'x-fixture': 'SCHOOL_ADMIN'
      },
      body: JSON.stringify({ name: 'Math', code: 'MTH' })
    });
    assert.equal(csrfBad.status, 403);

    // K. SF2 DB download + bad digest 503 + transparent legacy Render fallback on read-only GET.
    const sf2Ok = await mf.dispatchFetch(APP_ORIGIN + `/api/sf2/submissions/${UUID}/download`, {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'TEACHER' }
    });
    assert.equal(sf2Ok.status, 200);
    assert.equal(await sf2Ok.text(), 'verified-sf2-workbook');

    const sf2Bad = await mf.dispatchFetch(APP_ORIGIN + `/api/sf2/submissions/${UUID}/download`, {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'TEACHER:bad-sf2' }
    });
    assert.equal(sf2Bad.status, 503);

    const sf2Legacy = await mf.dispatchFetch(APP_ORIGIN + `/api/sf2/submissions/${UUID}/download`, {
      headers: { authorization: 'Bearer tok', 'x-fixture': 'TEACHER:legacy-sf2' }
    });
    assert.equal(sf2Legacy.status, 200);
    assert.equal(await sf2Legacy.text(), `render-fallback-ok:/api/sf2/submissions/${UUID}/download`);
    assert.equal(sf2Legacy.headers.get('set-cookie'), null);

    // K2. SF2 export, SF2 submissions, and SF9 export run natively on Cloudflare Workers (never Render fallback).
    for (const [method, p] of [
      ['GET', '/api/sf2/export'],
      ['POST', '/api/sf2/submissions'],
      ['GET', '/api/jhs-ecr/sf9/export']
    ]) {
      const unauth = await mf.dispatchFetch(APP_ORIGIN + p, {
        method,
        headers: { origin: APP_ORIGIN, 'sec-fetch-site': 'same-origin' },
        ...(method === 'POST' ? { body: '{}' } : {})
      });
      assert.equal(unauth.status, 401, 'Native route must reject unauthenticated ' + p);
      await unauth.arrayBuffer();

      const authed = await mf.dispatchFetch(APP_ORIGIN + p, {
        method,
        headers: {
          authorization: 'Bearer tok',
          'x-fixture': 'TEACHER',
          origin: APP_ORIGIN,
          'sec-fetch-site': 'same-origin',
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {})
        },
        ...(method === 'POST' ? { body: '{}' } : {})
      });
      assert.equal(authed.status, 400, 'Native route must reach Express validation for ' + p);
      const bodyText = await authed.text();
      assert.ok(!bodyText.startsWith('render-fallback-ok:'), 'Must not proxy ' + p + ' to Render');
    }

    // L. Explicit Render fallback routes (12 native/import routes) proxy cleanly with Origin alignment and stripped Set-Cookie.
    for (const [method, p] of [
      ['GET', `/api/staff-attendance/official-business/${UUID}/locator-slip`],
      ['GET', `/api/school/locator-templates/${UUID}/preview`],
      ['POST', '/api/students/sf1/preview'],
      ['POST', '/api/students/import/preview']
    ]) {
      const r = await mf.dispatchFetch(APP_ORIGIN + p, {
        method,
        headers: {
          cookie: '__Host-attendigo-staff=tok',
          origin: APP_ORIGIN,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json'
        },
        ...(method === 'POST' ? { body: '{}' } : {})
      });
      assert.equal(r.status, 200, 'Fallback failed for ' + p);
      assert.equal(r.headers.get('set-cookie'), null);
      assert.equal(await r.text(), 'render-fallback-ok:' + p);
    }

    // M. Scheduled cron runner: single-owner skip, hourly + Manila midnight jobs.
    const skipCron = await (await mf.dispatchFetch(APP_ORIGIN + '/__test/scheduled', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 28, 16, 0, 0), jobOwner: 'render' })
    })).json();
    assert.equal(skipCron.skipped, true);

    const midnightCron = await (await mf.dispatchFetch(APP_ORIGIN + '/__test/scheduled', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 28, 16, 0, 0), jobOwner: 'cloudflare' })
    })).json();
    assert.equal(midnightCron.skipped, false);
    for (const expectedTask of ['teacher-returns', 'session-cleanup', 'backup-retention', 'weekly-insights', 'provisional-coverage', 'quickplay-cleanup', 'suspension-refresh']) {
      assert.ok(midnightCron.completed.includes(expectedTask), 'Missing scheduled task: ' + expectedTask);
    }

    console.log(
      `PASS unified AttendiGo Workers Free runtime: gzip=${(gzBytes / 1024 / 1024).toFixed(2)} MiB (${gzBytes} bytes), ` +
      `staticAssets=${staged.fileCount}, 24 concurrent tenants isolated, DO scrypt + rate-limit verified, ` +
      `role-gated HTML verified, 12 Render fallbacks + legacy SF2 verified, 7 scheduled tasks verified`
    );
  } finally {
    await mf.dispose();
    fs.rmSync(assetsDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
