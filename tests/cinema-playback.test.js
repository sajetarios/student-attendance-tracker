const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('blocked sign-in autoplay automatically shows matching motion without a play button', async () => {
  const { root, video, open, panel, window, document, orientation } = fixture();
  let allowed = false, calls = 0;
  video.pause = () => { video.paused = true; video.dispatchEvent(new Event('pause')); };
  video.load = () => { video.error = null; };
  video.play = async () => {
    calls++;
    if (!allowed) throw new Error('NotAllowedError');
    video.paused = false;
    video.dispatchEvent(new Event('playing'));
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/attendigo-cinematic.js'), 'utf8'),
    { window, document, setTimeout, clearTimeout, location: {search: ''}, navigator: {onLine: true} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(video.src, 'https://media.attendigo.tech/media/Attendigo-4K-Portrait.mp4');
  assert.equal(video.crossOrigin, 'anonymous');
  assert.equal(video.muted && video.playsInline, true);
  assert.equal(root.child.className, 'attendigo-cinema-motion');
  assert.equal(root.child.src, 'https://media.attendigo.tech/media/attendigo-preview-portrait.webp');
  const portrait = root.child;
  portrait.dispatchEvent(new Event('load'));
  assert.ok(root.classList.contains('has-media'));
  orientation.matches = false;
  orientation.dispatchEvent(new Event('change'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(portrait.removed, true);
  assert.equal(root.classList.contains('has-media'), false);
  assert.match(root.child.src, /landscape.webp/);
  assert.match(video.src, /Landscape.mp4/);
  allowed = true;
  video.dispatchEvent(new Event('canplay'));
  assert.equal(root.child.removed, true);
  assert.equal(video.classList.contains('is-playing'), true);
  open.dispatchEvent(new Event('click'));
  assert.equal(video.paused, true);
  panel.child.dispatchEvent(new Event('click'));
  assert.equal(video.paused, false);
});

test('the login sheet starts concealed and still works if the cinema script fails', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/portal-login.html'), 'utf8');
  const init = html.match(/<body class="login-page">\s*<script>([\s\S]*?)<\/script>/);
  assert.ok(init && init.index < html.indexOf('<main class="login-shell">'));
  assert.doesNotMatch(html, /attendigo-cinema-preview/);
  const classes = new Set();
  const document = Object.assign(new EventTarget(), {body:{classList:{
    add: c => classes.add(c), contains: c => classes.has(c),
    remove: (...names) => names.forEach(name => classes.delete(name))
  }}});
  vm.runInNewContext(init[1], {document});
  assert.ok(classes.has('attendigo-cinema-ready'));
  document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.equal(classes.size, 0);
});

function fixture() {
  const element = () => {
    const classes = new Set();
    return Object.assign(new EventTarget(), {
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
      setAttribute() {}, removeAttribute() {}, focus() {}, remove() { this.removed = true; },
      appendChild(child) { this.child = child; }, insertBefore(child) { this.child = child; }
    });
  };
  const root = element(), video = element(), open = element(), shell = element(), panel = element();
  const ids = { attendigoCinema: root, attendigoCinemaVideo: video, attendigoCinemaOpen: open };
  const document = Object.assign(element(), {
    body: element(), createElement: element, getElementById: id => ids[id],
    querySelector: selector => selector === '.login-shell' ? shell : panel
  });
  const orientation = Object.assign(element(), { matches: true });
  const window = Object.assign(element(), { matchMedia: query => query.includes("orientation") ? orientation : {matches:false} });
  return { root, video, open, panel, window, document, orientation };
}

test('one transfer for play and storage, cache reuse, and no staging or direct sign-in transfers', async () => {
  const data = new Map();
  const cache = {
    match: async key => data.get(key)?.clone(),
    put: async (key, response) => data.set(key, response),
    delete: async key => data.delete(key)
  };
  let transfers = 0, request;
  async function boot({ hostname = 'attendigo.tech', search = '', onLine = true, fail = false, saveData = false } = {}) {
    const { root, video, open, panel, window, document } = fixture();
    window.caches = { open: async name => {
      assert.equal(name, 'attendigo-optional-cinema-v1');
      return cache;
    }};
    video.pause = () => { video.paused = true; };
    video.load = () => {};
    video.play = async () => { video.paused = false; video.dispatchEvent(new Event('playing')); };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/attendigo-cinematic.js'), 'utf8'), {
      window, document, caches: window.caches, location: {hostname, search},
      navigator: {onLine, connection: {saveData}}, URL, URLSearchParams, Response, AbortController,
      setTimeout, clearTimeout, fetch: async (url, options) => {
        request = {url, options};
        transfers++;
        if (fail) throw new Error('connection interrupted');
        return new Response('fixture', {headers: {'Content-Type': 'video/mp4'}});
      }
    });
    await new Promise(resolve => setImmediate(resolve));
    return { root, video, open, panel, document };
  }
  const hostname = 'attendigo-staging.onrender.com';
  for (const options of [{hostname}, {search:'?signin=1'}, {saveData:true}]) {
    const page = await boot(options);
    assert.ok(page.document.body.classList.contains('attendigo-cinema-opened'));
    assert.equal(page.video.src, undefined);
  }
  assert.equal(transfers, 0);
  const first = await boot();
  assert.match(first.video.src, /^blob:/);
  assert.equal(data.size, 1);
  assert.equal(request.url, 'https://media.attendigo.tech/media/Attendigo-4K-Portrait.mp4');
  assert.equal(request.options.credentials, 'omit');
  assert.equal(request.options.redirect, 'error');
  assert.ok(data.has('/media/Attendigo-4K-Portrait.mp4'));
  const second = await boot();
  if (!second.video.src) await require("node:events").once(second.video, "playing", {signal:AbortSignal.timeout(1500)});
  assert.match(second.video.src, /^blob:/);
  assert.equal(second.video.paused, false);
  assert.equal(second.root.child, undefined, 'cached playback skips the animated preview');
  const offline = await boot({onLine:false});
  offline.panel.child.dispatchEvent(new Event('click'));
  await require("node:events").once(offline.video, "playing", {signal:AbortSignal.timeout(1500)});
  assert.match(offline.video.src, /^blob:/);
  assert.equal(transfers, 1);
  data.clear();
  const failed = await boot({fail:true});
  failed.open.dispatchEvent(new Event('click'));
  assert.ok(failed.document.body.classList.contains('attendigo-cinema-opened'));
  assert.equal(data.size, 0);
  assert.equal(transfers, 2);
});

test('media access is scoped to login and only four legacy assets redirect', () => {
  const {policy, redirect} = require('../login-media');
  const csp = "script-src 'self'; media-src 'self' blob:; img-src 'self' data:; connect-src 'self'";
  assert.equal(policy('/portal.html', csp), csp);
  const login = policy('/portal-login.html', csp);
  assert.equal(login.split('https://media.attendigo.tech/media/').length, 4);
  assert.equal(login.split(';')[0], "script-src 'self'");
  const urls = [];
  let passed = 0;
  const res = {setHeader() {}, redirect: (code, url) => urls.push([code, url])};
  for (const path of ['/media/Attendigo-4K-Landscape.mp4','/media/Attendigo-4K-Portrait.mp4',
    '/media/attendigo-preview-landscape.webp','/media/attendigo-preview-portrait.webp']) {
    redirect({path, method:'GET', query:{token:'private'}}, res, () => passed++);
    assert.deepEqual(urls.at(-1), [302, 'https://media.attendigo.tech' + path]);
  }
  for (const path of ['/api/sync/events','/media/other.mp4','/offline-dashboard.html','/sw.js']) {
    redirect({path, method:'GET'}, res, () => passed++);
  }
  assert.equal(passed, 4);
  assert.equal(urls.length, 4);
});

test('a cold visit requests the preview before a stalled MP4 and keeps sign-in usable', async () => {
  const {root, video, open, panel, window, document} = fixture();
  const events = [];
  const create = document.createElement;
  document.createElement = tag => {
    const node = create();
    if (tag === 'img') Object.defineProperty(node, 'src', { set(url) { events.push(url); } });
    return node;
  };
  window.caches = {open: async () => ({match: async () => undefined})};
  video.pause = () => { video.paused = true; };
  video.load = () => {};
  video.play = async () => video.dispatchEvent(new Event('playing'));
  let finish;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/attendigo-cinematic.js'), 'utf8'), {
    window, document, caches: window.caches, location: {search:''}, navigator: {onLine:true},
    URL, URLSearchParams, Response, AbortController, setTimeout, clearTimeout,
    fetch: (url, options) => {
      events.push(url);
      assert.equal(options.priority, 'low');
      return new Promise(resolve => { finish = resolve; });
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [
    'https://media.attendigo.tech/media/attendigo-preview-portrait.webp',
    'https://media.attendigo.tech/media/Attendigo-4K-Portrait.mp4'
  ]);
  assert.equal(root.child.fetchPriority, 'high');
  root.child.dispatchEvent(new Event('load'));
  assert.ok(root.classList.contains('has-media'));
  open.dispatchEvent(new Event('click'));
  assert.ok(document.body.classList.contains('attendigo-cinema-opened'));
  finish(new Response('fixture', {headers: {'Content-Type':'video/mp4'}}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(video.classList.contains('is-playing'), false);
  panel.child.dispatchEvent(new Event('click'));
  assert.ok(video.classList.contains('is-playing'));
  assert.ok(root.child.removed);
  URL.revokeObjectURL(video.src);
});
