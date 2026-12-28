// Explicit, fail-closed Render origin fallback for ONLY the 15 native/heavy
// AttendiGo endpoints (@napi-rs/canvas, tesseract OCR, exceljs, @stackline/xlsx,
// server-side pdfjs-dist) and optional legacy disk-only read fallbacks.
// Never retries writes on another host after an uncertain result.

const UUID_SEG = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

export const RENDER_FALLBACK_RULES = Object.freeze([
  // Locator Slip canvas rasterization / print PDF / Tesseract OCR (7 endpoints)
  { method: 'GET', pattern: new RegExp(`^/api/staff-attendance/official-business/${UUID_SEG}/locator-slip$`), reason: 'locator-canvas' },
  { method: 'GET', pattern: new RegExp(`^/api/platform/locator-template-requests/${UUID_SEG}/blank-preview$`), reason: 'locator-canvas' },
  { method: 'GET', pattern: new RegExp(`^/api/platform/locator-template-requests/${UUID_SEG}/recognize$`), reason: 'locator-ocr' },
  { method: 'POST', pattern: new RegExp(`^/api/platform/locator-template-requests/${UUID_SEG}/sample$`), reason: 'locator-canvas' },
  { method: 'POST', pattern: new RegExp(`^/api/platform/locator-template-requests/${UUID_SEG}/publish$`), reason: 'locator-canvas' },
  { method: 'GET', pattern: new RegExp(`^/api/school/locator-templates/${UUID_SEG}/preview$`), reason: 'locator-canvas' },
  { method: 'POST', pattern: /^\/api\/school\/locator-template-request$/, reason: 'locator-canvas' },
  // Heavy ExcelJS / XLSX / PDFJS binary imports & official DepEd exports (8 endpoints)
  { method: 'POST', pattern: /^\/api\/students\/sf1\/preview$/, reason: 'sf1-binary-parser' },
  { method: 'POST', pattern: /^\/api\/students\/sf1\/commit$/, reason: 'sf1-binary-parser' },
  { method: 'POST', pattern: /^\/api\/students\/import\/preview$/, reason: 'exceljs-import' },
  { method: 'POST', pattern: /^\/api\/students\/import\/commit$/, reason: 'exceljs-import' },
  { method: 'GET', pattern: /^\/api\/sf2\/export$/, reason: 'sf2-exceljs' },
  { method: 'POST', pattern: /^\/api\/sf2\/submissions$/, reason: 'sf2-exceljs' },
  { method: 'GET', pattern: /^\/api\/jhs-ecr\/sf9\/export$/, reason: 'sf9-exceljs' },
  { method: 'POST', pattern: /^\/api\/teacher\/question-maker\/from-pdf$/, reason: 'pdfjs-extract' }
]);

const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|::1|\[::1\]|.*\.local$|.*\.internal$|.*\.localhost$)/i;
const SESSION_COOKIE_RE = /(?:^|;\s*)__Host-attendigo-(?:staff|student)=/;

const ALLOWED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'if-none-match',
  'if-modified-since',
  'x-attendigo-queue-owner',
  'x-attendigo-cookie-auth',
  'x-attendigo-client',
  'x-requested-with'
];

const FALLBACK_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
};

export function matchRenderFallback(method, pathname) {
  const m = method === 'HEAD' ? 'GET' : String(method || '').toUpperCase();
  for (const rule of RENDER_FALLBACK_RULES) {
    if (rule.method === m && rule.pattern.test(pathname)) return rule;
  }
  return null;
}

export function validateFallbackOrigin(rawOrigin, appOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin) return null;
  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
  if (parsed.username || parsed.password) return null;
  if (PRIVATE_HOST_RE.test(parsed.hostname)) return null;
  if (appOrigin && parsed.origin === appOrigin) return null;
  return parsed.origin;
}

function jsonError(status, error, code) {
  const body = code ? { error, code } : { error };
  return Response.json(body, { status, headers: FALLBACK_SECURITY_HEADERS });
}

export async function proxyToRender(request, env, fetcher = fetch) {
  const url = new URL(request.url);
  const appOrigin = env?.APP_ORIGIN;
  if (!appOrigin || url.protocol !== 'https:' || url.origin !== appOrigin) {
    return jsonError(403, 'Invalid origin.', 'ORIGIN_DENIED');
  }
  const fallbackOrigin = validateFallbackOrigin(env?.RENDER_FALLBACK_ORIGIN, appOrigin);
  if (!fallbackOrigin) {
    return jsonError(503, 'This document service is temporarily unavailable.', 'FALLBACK_UNCONFIGURED');
  }

  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const cookieHeader = request.headers.get('cookie') || '';
  const hasSessionCookie = SESSION_COOKIE_RE.test(cookieHeader);

  if (isWrite && hasSessionCookie) {
    const fetchSite = request.headers.get('sec-fetch-site') || '';
    const origin = request.headers.get('origin') || '';
    if (fetchSite && fetchSite !== 'same-origin') {
      return jsonError(403, 'Cross-origin session action blocked.', 'CSRF_ORIGIN_DENIED');
    }
    if (origin) {
      if (origin !== appOrigin) {
        return jsonError(403, 'Cross-origin session action blocked.', 'CSRF_ORIGIN_DENIED');
      }
    } else if (fetchSite !== 'same-origin') {
      return jsonError(403, 'A trusted same-origin request is required.', 'CSRF_ORIGIN_REQUIRED');
    }
  }

  const targetUrl = fallbackOrigin + url.pathname + url.search;
  const forwardHeaders = new Headers();
  for (const name of ALLOWED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) forwardHeaders.set(name, value);
  }
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) forwardHeaders.set('x-forwarded-for', cfIp);
  forwardHeaders.set('x-forwarded-proto', 'https');
  if (isWrite && hasSessionCookie) {
    // Edge CSRF check already verified Origin === APP_ORIGIN & Sec-Fetch-Site === same-origin.
    // Align Origin to Render's host so Render's own host-based CSRF middleware accepts the proxy call.
    forwardHeaders.set('origin', fallbackOrigin);
    forwardHeaders.set('sec-fetch-site', 'same-origin');
  }

  let upstream;
  try {
    upstream = await fetcher(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual'
    });
  } catch {
    // Never retry a write on another host after an uncertain network result.
    return jsonError(503, 'Document service is temporarily unavailable. Please try again.', 'FALLBACK_UNREACHABLE');
  }

  // Never follow or leak redirects to internal Render URLs.
  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonError(502, 'Unexpected upstream response.', 'FALLBACK_BAD_GATEWAY');
  }

  const outHeaders = new Headers(FALLBACK_SECURITY_HEADERS);
  const contentType = upstream.headers.get('content-type');
  if (contentType) outHeaders.set('Content-Type', contentType);
  const contentDisposition = upstream.headers.get('content-disposition');
  if (contentDisposition) outHeaders.set('Content-Disposition', contentDisposition);
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) outHeaders.set('Content-Length', contentLength);
  const retryAfter = upstream.headers.get('retry-after');
  if (retryAfter) outHeaders.set('Retry-After', retryAfter);
  // Explicitly omit Set-Cookie from fallback responses so session cookies are only issued by edge auth.

  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders
  });
}
