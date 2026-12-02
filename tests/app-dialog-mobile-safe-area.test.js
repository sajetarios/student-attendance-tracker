'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {assertCachedAsset,assertCacheRevisionAtLeast}=require('./support/asset-contract');
const css=fs.readFileSync('public/app-dialog.css','utf8');
const page=fs.readFileSync('public/portal.html','utf8');
const sw=fs.readFileSync('public/sw.js','utf8');

test('mobile dialogs reserve safe areas without changing confirmation logic',()=>{
 assert.match(css, /@media \(max-width: 560px\)/);
 for(const side of ['top','right','bottom','left'])
  assert.ok(css.includes('env(safe-area-inset-'+side+', 0px)'),side);
 assert.match(css, /max-height:\s*min\(85dvh, calc\(100dvh - 24px/);
 assert.match(css, /\.app-dialog-card\s*\{[^}]*overflow: auto/s);
 assert.match(css, /\.app-dialog-actions\s*\{[^}]*display: flex/s);
});
test('all staff dashboards and offline shell reference the same refreshed dialog CSS',()=>{
 assertCachedAsset(page,sw,'app-dialog.css',{minimumVersion:3});
 assertCacheRevisionAtLeast(sw,269);
});

test('OB completion isolates the native time picker and scrolls fields independently of actions',()=>{
 const js=fs.readFileSync('public/app-dialog.js','utf8');
 const ob=fs.readFileSync('public/staff-ob-ui.js','utf8');
 assert.match(ob,/layout:'ob-completion'/);
 assert.match(js,/obCompletion && control.type === 'time'/);
 assert.match(js,/cue.textContent = 'Select time'/);
 assert.match(js,/picker.dataset.empty = String\(control.value === ''\)/);
 assert.match(css,/\.app-dialog-ob-completion \.app-dialog-card \.app-dialog-fields\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)!important;[^}]*overflow:auto/s);
 assert.match(css,/\.app-dialog-ob-completion \.app-dialog-card \.app-dialog-actions\s*\{[^}]*position:static!important/s);
 assertCachedAsset(page,sw,'app-dialog.css',{minimumVersion:4});
 assertCachedAsset(page,sw,'app-dialog.js',{minimumVersion:3});
 assertCachedAsset(page,sw,'staff-ob-ui.js',{minimumVersion:15});
});
