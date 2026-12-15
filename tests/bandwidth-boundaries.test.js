'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const {privateByDefault, publicFileHeaders} = require('../public-asset-cache');
const {registerNotificationRoutes} = require('../notification-routes');
const root = path.join(__dirname, '../public');
const worker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

async function local(t, register) {
  const app = express();
  app.use(privateByDefault);
  register(app);
  app.use(express.static(root, {setHeaders: publicFileHeaders}));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => server.close());
  return (uri, options) => fetch('http://127.0.0.1:' + server.address().port + uri, options);
}

test('only resolved public assets with clean release keys opt in to the CDN', async t => {
  const get = await local(t, app => {
    app.get('/api/photos/:name', (_req, res) => res.send('sample'));
    app.get('/api/attendance', (_req, res) => res.sendStatus(401));
    app.get('/session.js', (_req, res) => res.cookie('sample', '1').send('sample'));
  });
  for (const url of ['/assets/attendigo-login-4k.svg', '/fonts/InterVariable.woff2',
    '/vendor/html5-qrcode.min.js', '/portal.css', '/password-visibility.js',
    '/universal-notifications.js?v=19&gateReview=4', '/portal.js?v=297']) {
    const res = await get(url, {method: 'HEAD'});
    assert.equal(res.status, 200, url);
    assert.match(res.headers.get('cloudflare-cdn-cache-control'), /^public, max-age=[1-9]/, url);
    assert.match(res.headers.get('cache-control'), /^public,/, url);
    assert.equal(res.headers.get('pragma'), null);
  }
  for (const url of ['/api/attendance', '/api/photos/photo.png?v=3', '/API/photos/a.js?v=1',
    '/session.js?v=4', '/missing.js?v=1', '/portal.html?v=1', '/sw.js?v=5', '/portal.js',
    '/portal.css?v=1&token=sample', '/portal.css?v=1&v=2', '/assets/attendigo-logo.png?name=sample']) {
    const res = await get(url);
    assert.match(res.headers.get('cache-control'), /private/, url);
    assert.equal(res.headers.get('cloudflare-cdn-cache-control'), 'no-store', url);
    await res.body.cancel();
  }
  const auth = await get('/portal.js?v=297', {headers: {Authorization: 'Bearer example'}});
  assert.equal(auth.headers.get('cloudflare-cdn-cache-control'), 'no-store');
  await auth.body.cancel();
});

test('inbox validation requires the same authorized recipient, query, and current page', async t => {
  let title = 'Approved', queries = 0, fail = false;
  const auth = (req, res, next) => {
    if (!req.headers.actor) return res.sendStatus(401);
    req.auth = {type: 'SCHOOL_USER', userId: req.headers.actor, schoolId: req.headers.school};
    next();
  };
  const pool = {async query(sql) {
    queries++;
    if (fail) throw Error('synthetic offline database');
    return {rows: sql.includes('count(*)') ? [{count:1}] : [{title}]};
  }};
  const get = await local(t, app => registerNotificationRoutes(app, pool,
    {authenticateSchoolClient:auth, authenticatePlatform:auth}));
  const uri = '/api/notifications?limit=6';
  const headers = {actor:'a', school:'1'};
  const first = await get(uri, {headers});
  assert.equal((await first.json()).notifications[0].title, title);
  const tag = first.headers.get('etag');
  assert.match(tag, /^W\/"inbox-/);
  headers['If-None-Match'] = tag;
  const unchanged = await get(uri, {headers});
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  assert.equal(queries, 4);
  assert.equal(unchanged.headers.get('cloudflare-cdn-cache-control'), 'no-store');
  assert.match(unchanged.headers.get('cache-control'), /private, no-store/);
  for (const other of [{school:'2'}, {actor:'b'}]) {
    assert.equal((await get(uri, {headers:{...headers,...other}})).status, 200);
  }
  assert.equal((await get(uri + '&filter=UNREAD', {headers})).status, 200);
  assert.equal((await get(uri, {headers:{'If-None-Match':tag}})).status, 401);
  title = 'Revised';
  assert.equal((await get(uri, {headers})).status, 200);
  fail = true;
  assert.equal((await get(uri, {headers})).status, 503);
});

test('worker carries forward only byte-verified public files and refuses private warm keys', async () => {
  const handlers = {}, old = new Map(), copied = [], downloads = [];
  const cache = {add:async url => downloads.push(url), put:async url => copied.push(url)};
  const ctx = vm.createContext({self:{crypto:crypto.webcrypto, addEventListener:(n, f) => {handlers[n]=f;},
    skipWaiting:async()=>{}}, caches:{open:async()=>cache,match:async url=>old.get(url)?.clone()}});
  vm.runInContext(worker, ctx);
  const pinned = vm.runInContext('REUSABLE_ASSETS', ctx);
  const required = vm.runInContext('OFFLINE_REQUIRED', ctx);
  for (const [file, hash] of Object.entries(pinned)) {
    const body = fs.readFileSync(path.join(root, file));
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'), hash, file);
    for (const url of required.filter(u => u.split('?')[0] === file)) old.set(url, new Response(body));
  }
  assert.ok(old.size >= 8);
  const broken = '/vendor/html5-qrcode.min.js';
  old.set(broken, new Response('damaged'));
  let pending;
  handlers.install({waitUntil:p=>{pending=p;}});
  await pending;
  assert.equal(copied.length, old.size - 1);
  assert.ok(downloads.includes(broken));
  assert.ok(downloads.includes('/staff-lunch-checkin.js?v=8'));
  assert.ok(copied.every(url => old.has(url) && !downloads.includes(url)));
  for (const key of ['/api/photos/me', '/API/attendance', '/assets/../api/file.js?v=2',
    '/assets/photo.png', '/portal.js?token=x', '/portal.js?v=1&qr=x', '/sw.js', '/health',
    '/api/gate/offline/review/1/photo', '/portal.html#token', '//example.org/x.js']) {
    assert.equal(ctx.publicDependency(key), false, key);
  }
  for (const page of ['portal', 'student-portal', 'parent-portal', 'principal']) {
    const html = fs.readFileSync(path.join(root, page+'.html'), 'utf8');
    for (const [,uri] of html.matchAll(/(?:src|href)="(\/[^"]+\.(?:css|js|woff2|svg|png|webp)(?:\?[^"]+)?)"/g)) {
      assert.ok(ctx.publicDependency(uri), uri);
    }
  }
});
