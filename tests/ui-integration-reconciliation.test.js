'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const portal=read('public/portal.js');
const parent=read('public/parent-admin.js');
test('roster initializes section filters before reading the selected section for all roles',()=>{
  const start=portal.indexOf('  function refreshBulkQrSections()');
  const end=portal.indexOf('  function makeQrCard(',start);
  const grade={value:'8'}, section={value:'B',innerHTML:''};
  const context={$:id=>id==='bulkQrGrade'?grade:section,students:[{gradeLevel:'8',section:'A'},{gradeLevel:'8',section:'B'},{gradeLevel:'9',section:'C'}],esc:String};
  vm.runInNewContext(portal.slice(start,end)+'\nrefreshBulkQrSections();',context);
  assert.match(section.innerHTML,/value="A"/);
  assert.match(section.innerHTML,/value="B"/);
  assert.doesNotMatch(section.innerHTML,/value="C"/);
  assert.equal(section.value,'B');
  assert.match(portal,/async function renderStudents\(\) \{[\s\S]{0,180}refreshBulkQrSections\(\);/);
  assert.match(portal,/if \(revision !== rosterRenderRevision\) return;/);
});
test('submitted SF2 uses server filename, validates workbook and delays object URL cleanup',()=>{
  const start=portal.indexOf("if (download) {",portal.indexOf("refreshSf2Submissions"));
  const end=portal.indexOf('} else if (collect)',start);
  const code=portal.slice(start,end);
  assert.match(code,/Content-Disposition/);
  assert.match(code,/if \(!blob.size\)/);
  assert.match(code,/setTimeout\(\(\) => URL.revokeObjectURL\(url\), 10000\)/);
  assert.match(portal,/absenceType: String\(type\).trim\(\).toUpperCase\(\)/);
});
test('inactive parent link actions are unavailable and successful creation clears error styling',()=>{
  assert.ok(parent.includes('x.active?`<button class="outline-button small-btn" data-link='));
  assert.match(parent,/lastParents.some\(parent=>String\(parent.userId\)===b.dataset.link&&parent.active\)/);
  assert.ok(parent.includes("Parent account created and child relationship approved.';$('createFeedback').className='form-feedback'"));
});
test('updated portal assets are cache-versioned',()=>{
  assert.match(read('public/portal.html'),/portal\.js\?v=253/);
  assert.match(read('public/sw.js'),/portal\.js\?v=253/);
  assert.match(read('public/parent-admin.html'),/parent-admin\.js\?v=6/);
});
