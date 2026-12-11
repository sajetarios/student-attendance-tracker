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
  const portalAsset=read('public/portal.html').match(/\/portal\.js\?v=(\d+)/);
  assert.ok(portalAsset&&Number(portalAsset[1])>=258);
  assert.ok(read('public/sw.js').includes(portalAsset[0]));
  assert.match(read('public/parent-admin.html'),/parent-admin\.js\?v=6/);
});

test('school gate rule settings are scoped to admins and preserve existing authoritative API',()=>{
  const html=read('public/portal.html');
  assert.match(html,/id="gateArrivalSettingsForm"[^>]*hidden/);
  assert.match(portal,/if \(!form \|\| user\?\.role !== 'SCHOOL_ADMIN'\) return;/);
  assert.match(portal,/await api\('\/api\/settings', \{method:'PUT'/);
  assert.match(portal,/schoolGraceMinutes > 240/);
});
test('attendance submission guard rejects concurrent actions and restores controls',()=>{
  const start=portal.indexOf('  let attendanceSubmissionPending = false;');
  const end=portal.indexOf('  async function recordTeacherAutomaticGatePunch()',start);
  const controls={studentTimeIn:{disabled:false,isConnected:true},studentTimeOut:{disabled:true,isConnected:true}};
  const ctx={$:id=>controls[id]};
  vm.runInNewContext(portal.slice(start,end)+'\nthis.begin = beginAttendanceSubmission;',ctx);
  const finish=ctx.begin();
  assert.equal(controls.studentTimeIn.disabled,true);
  assert.equal(ctx.begin(),null);
  finish();
  assert.equal(controls.studentTimeIn.disabled,false);
  assert.equal(controls.studentTimeOut.disabled,true);
  assert.equal(typeof ctx.begin(),'function');
  assert.equal((portal.match(/finally \{ finishSubmission\(\); \}/g)||[]).length,5);
});
test('roster photo loading is lazy, bounded, and separate from identity verification',()=>{
  assert.match(portal,/new IntersectionObserver\(entries/);
  assert.match(portal,/rosterPhotoCache.size > 300/);
  assert.match(portal,/hydrateRosterPhotos\(host, revision\)/);
  assert.match(portal,/const photo = await photoDataUrl\(person.photoUrl, user.role === 'GATE_KEEPER'\)/);
  const photoLoader=portal.slice(portal.indexOf('  async function photoDataUrl('),portal.indexOf('\n  function ',portal.indexOf('  async function photoDataUrl(')));
  assert.match(photoLoader,/fetch\(photoUrl, \{ credentials: 'same-origin', cache: 'no-store' \}\)/);
  assert.doesNotMatch(photoLoader,/Authorization|Bearer/);
  assert.match(photoLoader,/if \(!requireGatePhoto\) return ''/);
  assert.match(portal,/rosterPhotoCache.clear\(\)/);
});
