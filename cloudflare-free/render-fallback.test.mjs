import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRenderFallback, validateFallbackOrigin, proxyToRender, RENDER_FALLBACK_RULES } from './render-fallback.mjs';
import { productionConfig, RUN_WORKER_FIRST_PATHS } from './production-config.mjs';

const UUID = '12345678-1234-4123-a123-123456789012';
const APP_ORIGIN = 'https://attendigo.tech';
const RENDER_ORIGIN = 'https://student-attendance-tracker-jmp4.onrender.com';

test('allowlist matches exactly the 12 native/heavy endpoints and leaves pure-JS + SF2/SF9 routes on Workers', () => {
  assert.equal(RENDER_FALLBACK_RULES.length, 12);
  const fallbackCases = [
    ['GET', `/api/staff-attendance/official-business/${UUID}/locator-slip`],
    ['HEAD', `/api/staff-attendance/official-business/${UUID}/locator-slip`],
    ['GET', `/api/platform/locator-template-requests/${UUID}/blank-preview`],
    ['GET', `/api/platform/locator-template-requests/${UUID}/recognize`],
    ['POST', `/api/platform/locator-template-requests/${UUID}/sample`],
    ['POST', `/api/platform/locator-template-requests/${UUID}/publish`],
    ['GET', `/api/school/locator-templates/${UUID}/preview`],
    ['POST', '/api/school/locator-template-request'],
    ['POST', '/api/students/sf1/preview'],
    ['POST', '/api/students/sf1/commit'],
    ['POST', '/api/students/import/preview'],
    ['POST', '/api/students/import/commit'],
    ['POST', '/api/teacher/question-maker/from-pdf']
  ];
  for (const [method, path] of fallbackCases) {
    assert.ok(matchRenderFallback(method, path), `Expected fallback for ${method} ${path}`);
  }

  const workerCases = [
    ['GET', '/api/students'],
    ['POST', '/api/students'],
    ['POST', '/api/sync/events'],
    ['POST', '/api/auth/school/login'],
    ['GET', '/api/sf2/preview'],
    ['GET', '/api/sf2/export'],
    ['POST', '/api/sf2/submissions'],
    ['GET', `/api/sf2/submissions/${UUID}/download`],
    ['POST', '/api/jhs-ecr/record'],
    ['POST', '/api/jhs-ecr/sf9/share'],
    ['GET', '/api/jhs-ecr/sf9/export'],
    ['GET', '/api/staff-attendance/official-business'],
    ['POST', '/api/staff-attendance/official-business'],
    ['POST', '/api/teacher/quickplay/quiz/visual-from-pdf'],
    ['GET', '/api/school/locator-templates'],
    ['POST', '/api/school/locator-templates/activate']
  ];
  for (const [method, path] of workerCases) {
    assert.equal(matchRenderFallback(method, path), null, `Unexpected fallback for ${method} ${path}`);
  }
});

test('validateFallbackOrigin rejects insecure, private, malformed, and self-loop origins', () => {
  assert.equal(validateFallbackOrigin(RENDER_ORIGIN, APP_ORIGIN), RENDER_ORIGIN);
  for (const bad of [
    '',
    'http://student-attendance-tracker-jmp4.onrender.com',
    'https://localhost:3000',
    'https://127.0.0.1',
    'https://10.0.0.5',
    'https://192.168.1.2',
    'https://172.16.0.1',
    'https://service.internal',
    'https://attendigo.tech',
    'https://student-attendance-tracker-jmp4.onrender.com/path',
    'https://user:pass@student-attendance-tracker-jmp4.onrender.com'
  ]) {
    assert.equal(validateFallbackOrigin(bad, APP_ORIGIN), null, `Should reject ${bad}`);
  }
});

test('proxyToRender enforces edge CSRF, aligns Origin for Render, strips Set-Cookie, and blocks redirects', async () => {
  let called = 0;
  let capturedUrl = null;
  let capturedInit = null;
  const mockFetch = async (url, init) => {
    called++;
    capturedUrl = url;
    capturedInit = init;
    return new Response('xlsx-bytes', {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="SF2.xlsx"',
        'Set-Cookie': '__Host-attendigo-staff=should-be-stripped; HttpOnly'
      }
    });
  };

  // Cross-origin cookie write blocked before hitting upstream.
  const crossOrigin = await proxyToRender(
    new Request(APP_ORIGIN + '/api/students/sf1/preview', {
      method: 'POST',
      headers: {
        cookie: '__Host-attendigo-staff=tok',
        origin: 'https://evil.invalid',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json'
      },
      body: '{}'
    }),
    { APP_ORIGIN, RENDER_FALLBACK_ORIGIN: RENDER_ORIGIN },
    mockFetch
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(called, 0);

  // Valid same-origin cookie write forwards with rewritten Origin matching Render host.
  const okWrite = await proxyToRender(
    new Request(APP_ORIGIN + '/api/students/sf1/preview?grade=7', {
      method: 'POST',
      headers: {
        cookie: '__Host-attendigo-staff=tok',
        origin: APP_ORIGIN,
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '203.0.113.9',
        'content-type': 'application/json'
      },
      body: '{"test":true}'
    }),
    { APP_ORIGIN, RENDER_FALLBACK_ORIGIN: RENDER_ORIGIN },
    mockFetch
  );
  assert.equal(okWrite.status, 200);
  assert.equal(called, 1);
  assert.equal(capturedUrl, RENDER_ORIGIN + '/api/students/sf1/preview?grade=7');
  assert.equal(capturedInit.redirect, 'manual');
  assert.equal(capturedInit.headers.get('origin'), RENDER_ORIGIN);
  assert.equal(capturedInit.headers.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(okWrite.headers.get('set-cookie'), null);
  assert.equal(okWrite.headers.get('content-disposition'), 'attachment; filename="SF2.xlsx"');
  assert.match(okWrite.headers.get('cache-control'), /no-store/);
  assert.equal(await okWrite.text(), 'xlsx-bytes');

  // Upstream redirect is rejected with 502 instead of leaking internal URL.
  const redir = await proxyToRender(
    new Request(APP_ORIGIN + '/api/sf2/export', { method: 'GET' }),
    { APP_ORIGIN, RENDER_FALLBACK_ORIGIN: RENDER_ORIGIN },
    async () => new Response(null, { status: 302, headers: { Location: 'https://internal.invalid' } })
  );
  assert.equal(redir.status, 502);

  // Network failure returns 503 with exactly 1 upstream attempt (no write retry).
  let attempts = 0;
  const failed = await proxyToRender(
    new Request(APP_ORIGIN + '/api/sf2/submissions', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: '{}'
    }),
    { APP_ORIGIN, RENDER_FALLBACK_ORIGIN: RENDER_ORIGIN },
    async () => { attempts++; throw new Error('network timeout'); }
  );
  assert.equal(failed.status, 503);
  assert.equal(attempts, 1);
});

test('productionConfig preserves Hyperdrive, SQLite DOs, Static Assets, and fail-closed defaults', () => {
  const hd = '0123456789abcdef0123456789abcdef';
  const priv = productionConfig({ hyperdriveId: hd });
  assert.equal(priv.name, 'attendigo-api');
  assert.equal(priv.workers_dev, false);
  assert.equal(priv.preview_urls, false);
  assert.deepEqual(priv.routes, []);
  assert.equal(priv.vars.AUTH_ENABLED, 'false');
  assert.equal(priv.vars.API_ENABLED, 'false');
  assert.equal(priv.vars.JOB_OWNER, 'render');
  assert.equal(priv.triggers, undefined);
  assert.deepEqual(priv.assets.run_worker_first, [...RUN_WORKER_FIRST_PATHS]);

  const pub = productionConfig({ hyperdriveId: hd, publicRoutes: true, authEnabled: true, apiEnabled: true, enableCron: true, jobOwner: 'cloudflare' });
  assert.equal(pub.routes.length, 2);
  assert.equal(pub.vars.AUTH_ENABLED, 'true');
  assert.equal(pub.vars.API_ENABLED, 'true');
  assert.equal(pub.vars.ATTENDIGO_REQUIRE_PRIVILEGED_MFA, 'false');
  assert.equal(pub.vars.ATTENDIGO_ENABLE_MFA_ENROLLMENT, 'true');
  assert.deepEqual(pub.triggers.crons, ['* * * * *']);
  assert.throws(() => productionConfig({ hyperdriveId: 'bad' }));
  assert.throws(() => productionConfig({ hyperdriveId: hd, renderFallbackOrigin: 'https://attendigo.tech' }));
});
