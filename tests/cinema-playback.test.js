const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('blocked sign-in autoplay automatically shows matching motion without a play button', async () => {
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
  assert.match(video.src, /Portrait.mp4/);
  assert.equal(video.muted && video.playsInline, true);
  assert.equal(root.child.className, 'attendigo-cinema-motion');
  assert.match(root.child.src, /portrait.webp/);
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
