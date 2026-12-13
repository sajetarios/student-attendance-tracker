'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const js = readFileSync(join(root, 'public/classroom-toolkit.js'), 'utf8');
const css = readFileSync(join(root, 'public/classroom-toolkit.css'), 'utf8');
const metricCss = readFileSync(join(root, 'public/attendigo-metric-icons.css'), 'utf8');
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
  const { assertCachedAsset } = require('./support/asset-contract');
  assertCachedAsset(portal, worker, 'classroom-toolkit.js', { minimumVersion: 7 });
  assertCachedAsset(portal, worker, 'classroom-toolkit.css', { minimumVersion: 4 });
  assertCachedAsset(portal, worker, 'classroom-live-activities.js', { minimumVersion: 6 });
  require('./support/asset-contract').assertCacheRevisionAtLeast(worker,512);
  assert.ok(portal.includes('/attendigo-metric-icons.css?v=2'), 'teacher portal loads revised stylesheet');
  assert.ok(worker.includes('/attendigo-metric-icons.css?v=2'), 'offline shell precaches revised stylesheet');
});

test('illustrated live cards do not receive old centered square icon overlays', () => {
  assert.doesNotMatch(metricCss, /--activity-icon|ctk-card-main.*ctk-preview::after/s,
    'dashboard metric styles must not draw a second icon on classroom illustrations');
  assert.match(css, /\.ctk-shell \.ctk-preview::before/, 'original artwork background details remain intact');
  assert.match(css, /\.ctk-shell \.ctk-mini-scene/, 'custom new-tool artwork remains intact');
  assert.match(metricCss, /\.dh-command-metric/, 'dashboard KPI icons and layout are preserved');
});
