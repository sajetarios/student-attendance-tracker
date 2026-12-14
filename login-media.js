'use strict';

// Only the public login document needs access to the dedicated media bucket.
const origin = 'https://media.attendigo.tech';
const assets = new Set([
  '/media/Attendigo-4K-Landscape.mp4', '/media/Attendigo-4K-Portrait.mp4',
  '/media/attendigo-preview-landscape.webp', '/media/attendigo-preview-portrait.webp'
]);

function policy(path, csp) {
  if (path !== '/portal-login.html') return csp;
  return csp.replace(/(?:^|; )(?:connect|img|media)-src [^;]+/g, directive => directive + ' ' + origin + '/media/');
}

// Older tabs may still use local paths. Never proxy the body or forward query data.
function redirect(req, res, next) {
  if (!['GET', 'HEAD'].includes(req.method)) return next();
  let path;
  try { path = require('node:path').posix.normalize(decodeURIComponent(req.path)); }
  catch { return next(); }
  if (!assets.has(path)) return next();
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.redirect(302, origin + path);
}
module.exports = {policy, redirect};
