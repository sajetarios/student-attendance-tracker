'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/sw.js'), 'utf8');

function worker() {
  const handlers = {}, entries = new Map(), writes = [], requests = [];
  let offline = false;
  const cache = {
    async match(key) { return entries.get(typeof key === 'string' ? key : key.url)?.clone(); },
    async put(key, value) { writes.push(key); entries.set(key, value.clone()); },
    async add(key) { requests.push(key); entries.set(key, new Response('<html>Public shell</html>', { headers: { 'content-type': 'text/html' } })); }
  };
  vm.runInNewContext(source, {
    URL, Response, AbortController, setTimeout, clearTimeout,
    self: { location: { origin: 'https://attendigo.tech' }, addEventListener: (name, callback) => { handlers[name] = callback; }, skipWaiting: async () => {} },
    caches: { open: async () => cache, match: cache.match },
    fetch: async request => {
      requests.push(typeof request === 'string' ? request : request.url);
      if (offline) throw Error('School transport unavailable');
      return new Response('<html>Public shell</html>', { headers: { 'content-type': 'text/html' } });
    }
  });
  return { handlers, entries, writes, requests, setOffline: value => { offline = value; },
    async navigate(url) {
      let result;
      handlers.fetch({ request: { url, mode: 'navigate', method: 'GET', headers: { has: () => false } }, respondWith: promise => { result = promise; } });
      return result;
    } };
}

test('external class and lunch QR navigation caches only static base shells and reopens them offline', async () => {
  for (const url of [
    'https://attendigo.tech/class-qr-checkin.html?sessionId=class-id&token=private-qr',
    'https://attendigo.tech/staff-lunch-checkin.html#id=lunch-id&token=private-qr'
  ]) {
    const w = worker(), path = new URL(url).pathname;
    const online = await w.navigate(url);
    assert.equal(online.status, 200);
    assert.deepEqual(w.writes, [path]);
    assert.ok([...w.entries.keys()].every(key => !/[?#]/.test(key)));
    w.setOffline(true);
    const offline = await w.navigate(url);
    assert.equal(await offline.text(), '<html>Public shell</html>');
    assert.equal(await w.navigate('https://attendigo.tech/api/auth/me'), undefined, 'identity remains a live API boundary');
  }
});

test('public QR shells and their required handlers are installed atomically', async () => {
  const w = worker();
  let installing;
  w.handlers.install({ waitUntil: value => { installing = value; } });
  await installing;
  for (const path of ['/class-qr-checkin.html', '/staff-lunch-checkin.html', '/staff-lunch-checkin.js?v=6',
    '/offline-authorization-store.js?v=2', '/offline-attendance.js?v=8']) {
    assert.ok(w.requests.includes(path), 'required scanner dependency: ' + path);
  }
  assert.ok(w.requests.filter(path => path.endsWith('.html')).every(path => !/[?#]/.test(path)));
});

test('portal warming refuses QR credentials or fragments in HTML cache keys', async () => {
  const w = worker();
  let warming, reply;
  w.handlers.message({
    data: { type: 'ATTENDIGO_WARM_PORTAL_SHELL', route: '/portal.html', assets: [
      '/class-qr-checkin.html?sessionId=s&token=private-qr',
      '/staff-lunch-checkin.html#id=s&token=private-qr',
      '/staff-lunch-checkin.html', '/class-qr-checkin.html'
    ] },
    ports: [{ postMessage: data => { reply = data; } }], waitUntil: value => { warming = value; }
  });
  await warming;
  assert.equal(reply.ok, true);
  assert.ok(w.requests.includes('/class-qr-checkin.html'));
  assert.ok(w.requests.includes('/staff-lunch-checkin.html'));
  assert.ok(!w.requests.some(path => path.includes('private-qr')));
  assert.ok(!w.writes.some(path => path.includes('private-qr')));
});
