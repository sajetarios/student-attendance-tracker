'use strict';
const CACHE = 'attendigo-shell-v15';
const SHELL = [
  '/', '/index.html', '/portal-login.html', '/portal.html', '/student-portal.html',
  '/parent-portal.html', '/parent-admin.html', '/parent-register.html', '/offline.html',
  '/styles.css', '/portal.css', '/parent-admin.css', '/responsive.css', '/comfort-ui.css',
  '/app-enhance.css', '/password-visibility.css', '/app-enhance.js', '/password-visibility.js',
  '/app.js', '/offline-store.js', '/portal.js', '/portal-login.js', '/login-routing.js',
  '/student-portal.js', '/parent-portal.js', '/parent-admin.js', '/parent-register.js',
  '/manifest.webmanifest', '/vendor/html5-qrcode.min.js'
];
const STATIC_PATHS = new Set(SHELL);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key !== CACHE && (key.startsWith('attendigo-shell-') || key.startsWith('school-attendance-shell-')))
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Explicit static allowlist: private photos, reports, API responses, and unknown routes never enter Cache Storage.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || request.headers.has('Authorization') || !STATIC_PATHS.has(url.pathname)) return;
  const key = url.pathname; // Version query strings use the same verified static fallback.
  event.respondWith(fetch(request).then(response => {
    if (response.ok && response.type === 'basic' && !response.redirected && !/no-store|private/i.test(response.headers.get('Cache-Control') || '')) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then(cache => cache.put(key, copy)).catch(() => {}));
    }
    return response;
  }).catch(async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key);
    if (cached) return cached;
    if (request.mode === 'navigate') return (await cache.match('/offline.html')) || new Response('School server unavailable. Reconnect to the school network.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return new Response('This application asset is not available offline.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }));
});
