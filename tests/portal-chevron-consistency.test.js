const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');

test('expandable staff and principal navigation share the chevron capsule', () => {
  const css = read('attendigo-portal-layout.css');
  assert.match(css, /#sidebar\.sidebar \.nav-group-toggle\[aria-expanded="true"\] > \.nav-chevron,\s*#main > #principalSidebar\.principal-sidebar\[open\] > \.principal-menu-toggle > \.principal-menu-chevron\s*\{[^}]*border-radius: 999px;[^}]*background: #354e88;[^}]*color: #c0f4df/);
  assert.match(css, /\.principal-menu-chevron svg\s*\{[^}]*transform: rotate\(-90deg\)/);
  assert.match(read('portal.html'), /class="nav-group-toggle"[^>]*aria-expanded="true"/);
  assert.match(read('principal.html'), /<details class="principal-sidebar" id="principalSidebar"[^>]*open>/);
});

test('native and fallback portals use the new stylesheet without removing the legacy offline entry', () => {
  for (const shell of ['portal.html', 'principal.html', 'student-portal.html', 'parent-portal.html', 'offline-dashboard.html']) {
    assert.match(read(shell), /\/attendigo-portal-layout\.css\?v=4/);
  }
  const sw = read('sw.js');
  const required = sw.slice(sw.indexOf('const OFFLINE_REQUIRED'), sw.indexOf('const SHELL'));
  assert.match(required, /"\/attendigo-portal-layout\.css\?v=3"/);
  assert.match(required, /"\/attendigo-portal-layout\.css\?v=4"/);
});
