'use strict';

// Install before every route, including errors and maintenance responses.
// The CDN policy remains private even if an API uses browser revalidation.
function privateByDefault(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

// Called only by express.static after a successful file lookup, or by the
// fixed vendor file routes. No API or uploaded file can opt in by extension.
const artwork = /^\/(?:assets\/(?:attendigo-[a-z0-9-]+\.(?:svg|png)|admin-campus\.webp)|fonts\/InterVariable(?:-Italic)?\.woff2|media\/attendigo-preview-(?:portrait|landscape)\.jpg)$/;
const vendor = /^\/vendor\/(?:html5-qrcode\.min\.js|attendigo\/pdfjs\/pdf(?:\.worker)?\.mjs)$/;
const code = /^\/[a-z0-9][a-z0-9._-]*\.(?:css|js)$/i;

function publicFileHeaders(res) {
  const req = res.req;
  const file = req.path;
  if (!['GET', 'HEAD'].includes(req.method) || req.headers.authorization ||
      res.hasHeader('Set-Cookie') || file.toLowerCase() === '/sw.js') return;
  const suffix = req.originalUrl.slice(file.length);
  const versioned = /^\?v=[a-z0-9._-]{1,64}(?:&gateReview=\d{1,6})?$/i.test(suffix);
  if (suffix && !versioned) return;
  const stable = artwork.test(file) || vendor.test(file);
  if (!stable && !code.test(file)) return;
  // Login and session code without an explicit release must always go online.
  if (!versioned && file.endsWith('.js') && !stable && file !== '/password-visibility.js') return;
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.setHeader('Cache-Control', stable || versioned ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate');
  res.setHeader('Cloudflare-CDN-Cache-Control', stable ? 'public, max-age=604800' :
    versioned ? 'public, max-age=86400' : 'public, max-age=120, must-revalidate');
}

module.exports = { privateByDefault, publicFileHeaders };
