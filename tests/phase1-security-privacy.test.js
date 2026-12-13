'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerAuthRoutes } = require('../auth-routes');
const { hashPassword } = require('../auth-security');
const { parseSf1Base64 } = require('../sf1-import-parser');
const { isPrivateOrReservedIp, validateCloudSyncUrl } = require('../cloud-sync-routes');

const root = path.resolve(__dirname, '..');

test('Phase 1: enforced CSP eliminates unsafe-inline in script-src and hashes static inline scripts', () => {
  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSrc, /function computeStaticCspScriptHashes\(/);
  assert.match(serverSrc, /const ENFORCED_CSP = \[/);
  const scriptSrcLine = serverSrc.match(/`script-src[^`]+`/);
  assert.ok(scriptSrcLine, 'ENFORCED_CSP must define script-src');
  assert.doesNotMatch(scriptSrcLine[0], /'unsafe-inline'/, 'script-src must not allow unsafe-inline');
  assert.match(serverSrc, /res\.setHeader\('Content-Security-Policy', ENFORCED_CSP\)/);
  assert.match(serverSrc, /const jsonParserSmall = express\.json\(\{ limit: '64kb' \}\)/);
  assert.match(serverSrc, /const jsonParserStandard = express\.json\(\{ limit: '512kb'/);
  assert.match(serverSrc, /SCHOOL_SETTINGS_UPDATED/);
});

test('Phase 1: browser cookie-only login omits raw accessToken from JSON while preserving Bearer CLI logins', async () => {
  const password = 'Valid-Test-Password-2026!';
  const hash = await hashPassword(password);
  const routes = new Map();
  const app = new Proxy({}, {
    get: (_t, method) => (route, ...handlers) => routes.set(`${method.toUpperCase()} ${route}`, handlers.at(-1))
  });
  const pool = {
    async query(sql) {
      if (sql.includes('FROM schools WHERE lower(school_code)')) {
        return { rowCount: 1, rows: [{ school_id: '11111111-1111-4111-8111-111111111111', school_code: 'SEC01', school_name: 'Sec School' }] };
      }
      if (sql.includes('FROM school_users su')) {
        return {
          rowCount: 1,
          rows: [{
            user_id: '22222222-2222-4222-8222-222222222222', username: 'admin1', display_name: 'Admin One',
            password_hash: hash, role: 'SCHOOL_ADMIN', teacher_designations: [], department_id: null,
            department_code: null, active: true, must_change_password: false,
            failed_login_attempts: 0, locked_until: null, privileged_mfa: null, session_version: 3
          }]
        };
      }
      return { rowCount: 1, rows: [] };
    }
  };
  registerAuthRoutes(app, pool);
  const handler = routes.get('POST /api/auth/school/login');

  async function callLogin(extraHeaders = {}) {
    const headers = {};
    const res = {
      statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
      setHeader(k, v) { headers[k] = v; },
      getHeader(k) { return headers[k]; }
    };
    await handler({
      body: { schoolCode: 'SEC01', username: 'admin1', password },
      headers: extraHeaders,
      get(k) { return extraHeaders[k.toLowerCase()] || extraHeaders[k]; },
      ip: '127.0.0.1',
      path: '/api/auth/school/login'
    }, res);
    return { status: res.statusCode, body: res.body, headers };
  }

  const browserLogin = await callLogin({ 'x-attendigo-cookie-auth': '1' });
  assert.equal(browserLogin.status, 200);
  assert.equal(browserLogin.body.cookieAuthenticated, true);
  assert.equal(browserLogin.body.accessToken, undefined, 'Cookie-only browser login must not expose accessToken in JSON');
  assert.match(String(browserLogin.headers['Set-Cookie']), /__Host-attendigo-staff=.+; Path=\/; HttpOnly; Secure; SameSite=Lax/);

  const apiLogin = await callLogin({});
  assert.equal(apiLogin.status, 200);
  assert.ok(apiLogin.body.accessToken, 'CLI/device login without cookie-only header keeps Bearer compatibility');
});

test('Phase 1: Cloud Sync SSRF validator blocks private IPv4, IPv6, CGNAT, link-local, and loopback', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.5', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  for (const bad of ['http://169.254.169.254/latest/meta-data', 'https://127.0.0.1/sync', 'https://[::1]/sync', 'https://100.64.1.2/sync', 'ftp://example.com']) {
    const check = await validateCloudSyncUrl(bad);
    assert.equal(check.ok, false, `Expected URL ${bad} to be rejected`);
  }
});

test('Phase 1: SF1 XLSX parser rejects crafted ZIP bomb central directory before ExcelJS decompression', async () => {
  const localMagic = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(1000, 10);      // total entries = 1000 (> 250 limit)
  eocd.writeUInt32LE(0, 12);
  eocd.writeUInt32LE(0, 16);
  const bomb = Buffer.concat([localMagic, eocd]);
  await assert.rejects(
    () => parseSf1Base64(bomb.toString('base64'), 'xlsx'),
    /too many entries/i
  );
});

test('Phase 1: manual-folio removes plaintext localStorage PII persistence and uses full roster on sync', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'manual-folio.js'), 'utf8');
  assert.doesNotMatch(src, /localStorage\.setItem\(\s*(?:rosterKey|draftKey)\(/, 'manual-folio.js must not write learner rosters or drafts to localStorage');
  assert.match(src, /sessionStorage\.setItem\(/);
  assert.match(src, /const allowed\s*=\s*new Set\(roster\(\)\.map\(/, 'sync() must submit all marked roster learners regardless of active search/status filters');
});

test('Phase 1: memo PDF download uses sandbox CSP and attachment disposition', () => {
  const src = fs.readFileSync(path.join(root, 'school-memo-routes.js'), 'utf8');
  assert.match(src, /res\.set\('Content-Security-Policy',\s*"sandbox; default-src 'none'"\)/);
  assert.match(src, /res\.set\('Content-Disposition',\s*'attachment; filename="/);
});

test('Phase 1: RA 10173 privacy notice page and consent flow exist', () => {
  const notice = fs.readFileSync(path.join(root, 'public', 'privacy-notice.html'), 'utf8');
  assert.match(notice, /RA 10173/);
  assert.match(notice, /72\)\s*hours|seventy-two \(72\) hours/i);
  const parentReg = fs.readFileSync(path.join(root, 'public', 'parent-register.html'), 'utf8');
  assert.match(parentReg, /privacyConsentAccepted/);
  assert.match(parentReg, /\/privacy-notice\.html/);
});

test('Phase 1: auth-middleware enforces session_version and device credential expiry', () => {
  const src = fs.readFileSync(path.join(root, 'auth-middleware.js'), 'utf8');
  assert.match(src, /us\.session_version IS NULL OR us\.session_version = su\.session_version/);
  assert.match(src, /us\.session_version IS NULL OR us\.session_version = pu\.session_version/);
  assert.match(src, /c\.expires_at IS NULL OR c\.expires_at > NOW\(\)/);
});

test('Phase 1: no inline script tags injected via document.write in portal.js', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'portal.js'), 'utf8');
  assert.doesNotMatch(src, /document\.write\([^\n]*<script/i);
  assert.doesNotMatch(src, /<small>SCHOOL ATTENDANCE<\/small>/);
});
