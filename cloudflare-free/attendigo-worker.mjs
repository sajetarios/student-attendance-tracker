// Unified production Cloudflare Workers Free entrypoint for AttendiGo.
// Preserves PasswordEngine and LoginBudget SQLite Durable Objects, uncached
// Hyperdrive AUTH_DB isolation, exact CSP & cache policies, role-gated HTML,
// full pure-JS Express API (~430 endpoints including native SF2/SF9 Excel), explicit
// Render fallback for the 12 native/heavy endpoints, and single-owner cron jobs.
import { httpServerHandler } from 'cloudflare:node';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import health from './production-health.mjs';
import auth from './auth-entry.mjs';
import { createPoolState, runWithPoolState } from './request-pool.mjs';
import { runWithContext } from './request-context.mjs';
import { matchRenderFallback, proxyToRender } from './render-fallback.mjs';
import { runAttendigoScheduled } from './attendigo-jobs.mjs';
import { containsCredentialsInQuery } from '../credential-url-guard.js';
import loginMedia from '../login-media.js';
import staticMeta from 'attendigo:static-meta';

export { PasswordEngine, LoginBudget } from './auth-entry.mjs';

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const HEALTH_PATHS = new Set(['/health', '/api/health', '/api/startup-readiness']);
const SESSION_ROUTES = new Set([
  'GET /api/auth/me',
  'GET /api/auth/offline-context',
  'POST /api/auth/offline-lease',
  'POST /api/auth/logout',
  'POST /api/auth/school/login',
  'POST /api/auth/student/login',
  'POST /api/auth/platform/login',
  'POST /api/auth/school/change-password'
]);
const ACCOUNT_PAGES = new Set([
  '/', '/index.html', '/portal-login.html', '/force-password-change.html',
  '/parent-register.html', '/platform-setup.html',
  '/portal.html', '/student-portal.html', '/parent-portal.html'
]);
const ROLE_GATED_HTML = new Set(['/principal.html', '/admin-sdo-coordination.html']);
const LOCATION_PAGES = new Set(['/portal.html', '/principal.html', '/staff-lunch-checkin.html']);
const R2_MEDIA_ORIGIN = 'https://media.attendigo.tech';
const R2_MEDIA_ASSETS = new Set([
  '/media/Attendigo-4K-Landscape.mp4',
  '/media/Attendigo-4K-Portrait.mp4',
  '/media/attendigo-preview-landscape.webp',
  '/media/attendigo-preview-portrait.webp'
]);
const ARTWORK_RE = /^\/(?:assets\/(?:attendigo-[a-z0-9-]+\.(?:svg|png)|admin-campus\.webp)|fonts\/InterVariable(?:-Italic)?\.woff2|media\/attendigo-preview-(?:portrait|landscape)\.jpg)$/;
const VENDOR_RE = /^\/vendor\/(?:html5-qrcode\.min\.js|attendigo\/pdfjs\/pdf(?:\.worker)?\.mjs)$/;
const CODE_RE = /^\/[a-z0-9][a-z0-9._-]*\.(?:css|js)$/i;
const RECHECK_SCHEDULE = new Set(['/schedule-form-layout.css', '/schedule-workspace-ui.js']);
const INTERNAL_CTX_HEADER = 'x-attendigo-internal-ctx';
const LEGACY_RENDER_HEADER = 'x-attendigo-legacy-render';

const API_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
};

// Map request tokens across the cloudflare:node httpServerHandler boundary so
// AsyncLocalStorage pool + env context is guaranteed per concurrent request.
const activeRequests = new Map();
let expressApp = null;

function getExpressApp() {
  if (!expressApp) {
    expressApp = require('attendigo:express-app');
  }
  return expressApp;
}

const nodeServer = createServer((req, res) => {
  const token = req.headers[INTERNAL_CTX_HEADER];
  delete req.headers[INTERNAL_CTX_HEADER];
  const entry = typeof token === 'string' ? activeRequests.get(token) : null;
  if (!entry) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, private' });
    res.end(JSON.stringify({ error: 'Service unavailable.' }));
    return;
  }
  const app = getExpressApp();
  runWithPoolState(entry.poolState, () => runWithContext(entry.context, () => {
    try {
      app(req, res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, private' });
        res.end(JSON.stringify({ error: 'Internal server error.' }));
      }
    }
  }));
});
nodeServer.listen(8080);
const expressDispatch = httpServerHandler({ port: 8080 });

function syncProcessEnv(env) {
  if (!env || typeof process === 'undefined' || !process.env) return;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') process.env[key] = value;
  }
}

function normalizePath(pathname) {
  try {
    const decoded = decodeURIComponent(pathname);
    const parts = [];
    for (const seg of decoded.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    return '/' + parts.join('/');
  } catch {
    return pathname;
  }
}

function applyStaticHeaders(request, url, response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  headers.set(
    'Permissions-Policy',
    'camera=(self), microphone=(self), geolocation=' + (LOCATION_PAGES.has(url.pathname) ? '(self)' : '()')
  );
  if (url.pathname === '/portal-login.html') {
    headers.set('Content-Security-Policy', loginMedia.policy(url.pathname, staticMeta.enforcedCsp));
    headers.set('Content-Security-Policy-Report-Only', loginMedia.policy(url.pathname, staticMeta.reportOnlyCsp));
  } else {
    headers.set('Content-Security-Policy', staticMeta.enforcedCsp);
    headers.set('Content-Security-Policy-Report-Only', staticMeta.reportOnlyCsp);
  }

  // Exact parity with public-asset-cache.js: private by default unless explicitly public.
  const isOkRead = ['GET', 'HEAD'].includes(request.method) && response.status >= 200 && response.status < 300;
  const hasAuth = Boolean(request.headers.get('authorization'));
  const hasCookieSet = headers.has('set-cookie');
  const file = url.pathname;
  const suffix = url.search || '';
  const versioned = /^\?v=[a-z0-9._-]{1,64}(?:&gateReview=\d{1,6})?$/i.test(suffix);
  const stable = ARTWORK_RE.test(file) || VENDOR_RE.test(file);
  const allowPublic = isOkRead && !hasAuth && !hasCookieSet &&
    file.toLowerCase() !== '/sw.js' &&
    !RECHECK_SCHEDULE.has(file + suffix) &&
    (!suffix || versioned) &&
    (stable || (CODE_RE.test(file) && (versioned || !file.endsWith('.js') || file === '/password-visibility.js')));

  if (allowPublic) {
    headers.delete('Pragma');
    headers.delete('Expires');
    headers.set('Cache-Control', stable || versioned ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate');
    headers.set(
      'Cloudflare-CDN-Cache-Control',
      stable ? 'public, max-age=604800' : versioned ? 'public, max-age=86400' : 'public, max-age=120, must-revalidate'
    );
  } else {
    headers.set('Cache-Control', 'no-store, private');
    headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
    headers.set('Pragma', 'no-cache');
    headers.set('Expires', '0');
  }
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function wwwRedirectIfApplicable(request, url, env) {
  if (!env?.APP_ORIGIN) return null;
  let appUrl;
  try { appUrl = new URL(env.APP_ORIGIN); } catch { return null; }
  const wwwHost = env.WWW_HOSTNAME || ('www.' + appUrl.hostname);
  if (url.hostname.toLowerCase() !== wwwHost.toLowerCase()) return null;
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 403, headers: API_SECURITY_HEADERS });
  }
  if (containsCredentialsInQuery(url.pathname + url.search)) {
    return new Response(null, {
      status: 303,
      headers: {
        Location: appUrl.origin + '/portal-login.html',
        'Cache-Control': 'no-store, private',
        'Referrer-Policy': 'no-referrer'
      }
    });
  }
  return new Response(null, {
    status: 301,
    headers: {
      Location: appUrl.origin + url.pathname + url.search,
      'Cache-Control': 'public, max-age=300',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
    }
  });
}

async function dispatchExpress(request, url, env, ctx, Driver = Pool, fetcher = fetch) {
  const connectionString = env?.AUTH_DB?.connectionString;
  if (!connectionString) {
    return Response.json({ error: 'Database unavailable.' }, { status: 503, headers: API_SECURITY_HEADERS });
  }
  const db = new Driver({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 3500,
    query_timeout: 10000,
    idleTimeoutMillis: 1000
  });
  db.on('error', () => console.error('Attendigo database client disconnected'));

  const poolState = createPoolState(db);
  const token = randomUUID();
  const cfIp = request.headers.get('cf-connecting-ip') || '';
  const sanitizedHeaders = new Headers(request.headers);
  sanitizedHeaders.set(INTERNAL_CTX_HEADER, token);
  sanitizedHeaders.set('x-forwarded-proto', 'https');
  if (cfIp) sanitizedHeaders.set('x-forwarded-for', cfIp);
  else sanitizedHeaders.delete('x-forwarded-for');

  // Keep a clone of the original GET/HEAD request in case a legacy disk-only SF2 fallback triggers.
  const canLegacyFallback = ['GET', 'HEAD'].includes(request.method) && Boolean(env?.RENDER_FALLBACK_ORIGIN);
  const expressReq = new Request(request.url, {
    method: request.method,
    headers: sanitizedHeaders,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
    redirect: 'manual'
  });

  activeRequests.set(token, {
    poolState,
    context: { env, ctx, cfIp, requestOrigin: url.origin }
  });

  try {
    const response = await expressDispatch.fetch(expressReq, env, ctx);
    // Fully materialize response body before closing request-scoped Hyperdrive pool.
    const bodyBytes = request.method === 'HEAD' ? null : await response.arrayBuffer();
    const isLegacyRender = response.headers.get(LEGACY_RENDER_HEADER) === '1';
    if (isLegacyRender && canLegacyFallback) {
      return await proxyToRender(request, env, fetcher);
    }
    const outHeaders = new Headers(response.headers);
    outHeaders.delete(LEGACY_RENDER_HEADER);
    return new Response(bodyBytes, {
      status: response.status,
      statusText: response.statusText,
      headers: outHeaders
    });
  } finally {
    poolState.active = false;
    activeRequests.delete(token);
    await db.end().catch(() => console.error('Attendigo pool cleanup failed'));
  }
}

export async function handleFetch(request, env, ctx, { Driver = Pool, fetcher = fetch } = {}) {
  syncProcessEnv(env);
  if (!ALLOWED_METHODS.has(request.method)) {
    return new Response(null, { status: 405, headers: API_SECURITY_HEADERS });
  }
  const url = new URL(request.url);

  // 1. Canonical www -> apex redirect (preserving credential-leak guard).
  const wwwRedirect = wwwRedirectIfApplicable(request, url, env);
  if (wwwRedirect) return wwwRedirect;

  // 2. Fast-path health / readiness endpoints (no Express startup overhead).
  if (HEALTH_PATHS.has(url.pathname)) {
    return health.fetch(request, env, ctx);
  }

  // 3. Non-API routes (redirects, credential-leak guard, role-gated HTML, static assets).
  if (!url.pathname.startsWith('/api/')) {
    if (request.method === 'GET' && ACCOUNT_PAGES.has(url.pathname) &&
        containsCredentialsInQuery(url.pathname + url.search)) {
      const target = (url.pathname === '/' || url.pathname === '/index.html')
        ? '/portal-login.html' : url.pathname;
      return new Response(null, {
        status: 303,
        headers: {
          Location: target,
          'Cache-Control': 'no-store, private',
          'Referrer-Policy': 'no-referrer'
        }
      });
    }
    if (['GET', 'HEAD'].includes(request.method) && (url.pathname === '/' || url.pathname === '/index.html')) {
      const target = '/portal-login.html' + (url.searchParams.get('mode') === 'platform' ? '?mode=platform' : '');
      return new Response(null, {
        status: 302,
        headers: {
          Location: target,
          'Cache-Control': 'no-store, private',
          'Referrer-Policy': 'no-referrer'
        }
      });
    }
    if (['GET', 'HEAD'].includes(request.method)) {
      const norm = normalizePath(url.pathname);
      if (R2_MEDIA_ASSETS.has(norm)) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: R2_MEDIA_ORIGIN + norm,
            'Cache-Control': 'public, max-age=300'
          }
        });
      }
    }
    if (ROLE_GATED_HTML.has(url.pathname)) {
      if (env?.API_ENABLED !== 'true') {
        return Response.json({ error: 'Not found' }, { status: 404, headers: API_SECURITY_HEADERS });
      }
      if (!env.APP_ORIGIN || url.protocol !== 'https:' || url.origin !== env.APP_ORIGIN) {
        return new Response(null, { status: 403, headers: API_SECURITY_HEADERS });
      }
      return dispatchExpress(request, url, env, ctx, Driver, fetcher);
    }
    if (env?.ASSETS && ['GET', 'HEAD'].includes(request.method)) {
      const assetRes = await env.ASSETS.fetch(request);
      return applyStaticHeaders(request, url, assetRes);
    }
    return Response.json({ error: 'Not found' }, { status: 404, headers: API_SECURITY_HEADERS });
  }

  // 4. Maintenance gate for all /api/* traffic (matches server.js read-only maintenance).
  if (env?.MAINTENANCE !== 'false') {
    return Response.json(
      {
        error: 'Attendigo is completing secure database maintenance. Your records are safe. Please try again shortly.',
        code: 'DATABASE_MAINTENANCE'
      },
      { status: 503, headers: API_SECURITY_HEADERS }
    );
  }

  // 5. Hardened session & credential routes via proven auth-entry + Durable Objects.
  const routeKey = request.method + ' ' + url.pathname;
  if (SESSION_ROUTES.has(routeKey)) {
    if (env?.AUTH_ENABLED !== 'true') {
      return Response.json({ error: 'Not found' }, { status: 404, headers: API_SECURITY_HEADERS });
    }
    return auth.fetch(request, env, ctx);
  }

  // 6. Fail closed when full API activation flag is off (private deployment safety).
  if (env?.API_ENABLED !== 'true') {
    return Response.json({ error: 'Not found' }, { status: 404, headers: API_SECURITY_HEADERS });
  }
  if (!env.APP_ORIGIN || url.protocol !== 'https:' || url.origin !== env.APP_ORIGIN) {
    return new Response(null, { status: 403, headers: API_SECURITY_HEADERS });
  }

  // 7. Explicit Render origin fallback for the 15 native/heavy endpoints.
  if (matchRenderFallback(request.method, url.pathname)) {
    return proxyToRender(request, env, fetcher);
  }

  // 8. Full pure-JS Express API (~427 endpoints) over per-request Hyperdrive pool.
  return dispatchExpress(request, url, env, ctx, Driver, fetcher);
}

export default {
  fetch(request, env, ctx) {
    return handleFetch(request, env, ctx);
  },
  async scheduled(event, env) {
    syncProcessEnv(env);
    await runAttendigoScheduled(event, env);
  }
};
