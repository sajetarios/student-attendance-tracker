'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const source = readFileSync(join(__dirname, '../public/classroom-toolkit.js'), 'utf8').replace('  window.AttendigoClassroomToolkit =', '  window.TestToolkit = Toolkit;\n  window.AttendigoClassroomToolkit =');
const check = (condition, message) => assert.ok(condition, message);
function load(navigator) { const window = { navigator }; const document = {}; runInNewContext(source, { window, document }); return { Toolkit: window.TestToolkit, document }; }

function exercise(Toolkit, document, nav, {modal = true, expected = 'dialog'} = {}) {
  const original = { focus() {}, dataset: { focus: 'classroom' } };
  let requested = 0, shown = 0, removed = 0, closed = 0;
  const controls = { focus() {}, dataset: { focus: 'classroom' }, textContent: '' };
  const listeners = {};
  document.activeElement = original;
  document.fullscreenElement = null;
  document.exitFullscreen = () => { document.fullscreenElement = null; return Promise.resolve(); };
  document.createElement = (tag) => ({
    tag, style: {}, dataset: {}, open: false,
    setAttribute(key) { if (key === 'open') this.open = true; },
    removeAttribute() {},
    addEventListener(type, cb) { listeners[type] = cb; },
    querySelector() { return controls; },
    requestFullscreen() { requested++; document.fullscreenElement = this; return Promise.resolve(); },
    ...(tag === 'dialog' && modal ? {
      showModal() { shown++; this.open = true; },
      close() { closed++; this.open = false; }
    } : {}),
    remove() { removed++; }
  });
  const toolkit = Object.create(Toolkit.prototype);
  const strokes = [{ points: [{ x: 0.2, y: 0.3 }] }];
  Object.assign(toolkit, {
    destroyed: false, visible: true, overlay: null, fullscreenOwned: false,
    state: { view: 'draw', picker: { busy: false }, drawing: { strokes } },
    content: { inert: false, setAttribute() {}, removeAttribute() {}, querySelectorAll() { return [controls]; }, querySelector() { return controls; } },
    element: { appendChild() {} },
    cancelPicker() {}, syncPresentation() {}, render() {}, announce() {}
  });
  toolkit.openPresentation();
  check(toolkit.overlay.tag === expected, 'correct overlay type');
  check(toolkit.content.inert === true, 'teacher editor inert');
  check(toolkit.state.drawing.strokes === strokes, 'drawing preserved at entry');
  return { toolkit, strokes, listeners, get requested() { return requested; }, get shown() { return shown; }, get removed() { return removed; }, get closed() { return closed; } };
}
async function cases(load) {
  const apple = [
    { userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 },
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 },
    { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 }
  ];
  for (const nav of apple) {
    const { Toolkit, document } = load(nav);
    const state = exercise(Toolkit, document, nav);
    check(state.requested === 0 && state.shown === 1, 'Apple focus uses modal, not native fullscreen');
    document.fullscreenElement = null;
    state.toolkit.handleFullscreenChange();
    check(!!state.toolkit.overlay, 'browser fullscreenchange cannot dismiss Apple focus');
    check(state.toolkit.state.drawing.strokes === state.strokes, 'stroke data survives fullscreenchange');
    let prevented = false;
    state.listeners.cancel({ preventDefault() { prevented = true; } });
    check(prevented && state.toolkit.overlay === null && state.closed === 1 && state.removed === 1, 'explicit modal cancellation closes cleanly');
    check(!state.toolkit.content.inert && state.toolkit.state.drawing.strokes === state.strokes, 'editor restored with drawing intact');
  }
  {
    const nav = apple[1]; const { Toolkit, document } = load(nav);
    const state = exercise(Toolkit, document, nav, { modal: false, expected: 'section' });
    check(state.requested === 0 && state.shown === 0, 'Apple fallback does not request native fullscreen');
    state.toolkit.closePresentation();
    check(state.removed === 1 && state.toolkit.overlay === null, 'fallback closes cleanly');
  }
  for (const nav of [
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', platform: 'MacIntel', maxTouchPoints: 0 },
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 0 },
    { userAgent: 'Mozilla/5.0 (Linux; Android 15)', platform: 'Linux armv8l', maxTouchPoints: 5 }
  ]) {
    const { Toolkit, document } = load(nav);
    const state = exercise(Toolkit, document, nav, { expected: 'section' });
    await Promise.resolve();
    check(state.requested === 1 && state.toolkit.fullscreenOwned, 'non-Apple keeps native fullscreen');
    document.fullscreenElement = null;
    state.toolkit.handleFullscreenChange();
    check(state.removed === 1 && state.toolkit.overlay === null && !state.toolkit.content.inert, 'desktop/browser fullscreen exit remains intentional');
  }
}

test('Apple touch classroom focus avoids native fullscreen gestures and preserves desktop fullscreen', async () => cases(load));
