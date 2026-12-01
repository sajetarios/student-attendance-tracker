'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const js = readFileSync(join(root, 'public/classroom-toolkit.js'), 'utf8');
const css = readFileSync(join(root, 'public/classroom-toolkit.css'), 'utf8');
const portal = readFileSync(join(root, 'public/portal.html'), 'utf8');
const worker = readFileSync(join(root, 'public/sw.js'), 'utf8');

test('every active Classroom Toolkit tool receives a custom illustrative scene', () => {
  const original = ['timer', 'groups', 'picker', 'agenda', 'tasks', 'mode', 'draw', 'score'];
  const live = ['pulse', 'parking', 'flash', 'brain', 'cloud', 'confidence', 'tally'];
  for (const id of original) {
    assert.match(js, new RegExp("case '" + id + "': return"), id + ' retains its custom scene');
  }
  for (const id of live) {
    assert.match(js, new RegExp("case '" + id + "': return [^\\n]*ctk-mini-scene"), id + ' uses rich art');
    assert.match(css, new RegExp('\\.ctk-shell \\.ctk-mini-' + id + '|\\.ctk-shell \\.ctk-' + id + '-'), id + ' has distinct styling');
  }
  assert.doesNotMatch(js, /case 'pulse': case 'confidence': case 'tally':/, 'no generic shared bars remain');
  assert.match(js, /aria-hidden="true"[^>]*>\$\{preview\(tool\.id\)\}/, 'decorative scenes remain hidden from assistive technology');
});

test('the unified artwork preserves accessible motion and compact grid behavior', () => {
  assert.match(css, /\[data-layout="list"\] \.ctk-card \.ctk-mini-scene/, 'list layout scales illustrations');
  assert.match(css, /max-width: 719px[\s\S]*?\.ctk-card \.ctk-mini-scene/, 'phone layout scales illustrations');
  assert.match(css, /\[data-motion="off"\] \*/, 'teacher motion preference is respected');
  assert.match(css, /prefers-reduced-motion: reduce/, 'OS reduced-motion preference is respected');
  assert.match(css, /\.ctk-art-paper/, 'card illustrations share tactile surface styling');
});

test('the teacher portal and offline shell fetch the same new toolkit assets', () => {
  for (const ref of ['/classroom-toolkit.js?v=5', '/classroom-toolkit.css?v=4']) {
    assert.ok(portal.includes(ref), 'portal includes ' + ref);
    assert.ok(worker.includes(ref), 'service worker caches ' + ref);
  }
  assert.match(worker, /attendigo-v510-live-classroom-results/);
});
