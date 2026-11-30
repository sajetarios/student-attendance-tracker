'use strict';
const {assertCacheRevisionAtLeast}=require('./support/asset-contract');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=n=>fs.readFileSync(path.join(__dirname,'..','public',n),'utf8');
const js=read('teacher-dashboard.js'),css=read('teacher-dashboard.css'),html=read('portal.html'),sw=read('sw.js');
test('V3 is a teacher-only, read-only presentation layer',()=>{
 assert.doesNotThrow(()=>new vm.Script(js));
 assert.match(js,/user\?\.role !== 'TEACHER'/);
 assert.match(js,/attendigoStaffIdentity\.then\(init\)/);
 assert.doesNotMatch(js,/fetch\s*\(|\/api\/|method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)/);
});
test('No fabricated schedule data; uses existing permission-controlled timetable shortcut',()=>{
 assert.match(js,/\[data-go="schedules"\]/);
 assert.match(js,/timetableAction\.click\(\)/);
 assert.match(js,/timetableButton\.disabled=true/);
 assert.match(js,/Actual class times are shown in My Timetable/);
});
test('Attendance figures are read from existing learner metrics without changing their calculations',()=>{
 const shared=read('attendigo-role-workspaces.js');
 for(const id of ['learnerPresent','learnerTotal','learnerSummaryCard'])assert.match(shared,new RegExp(id));
 for(const id of ['dashboardScanCta','quickActionsCard','recentActivityCard'])assert.match(js,new RegExp(id));
 assert.match(shared,/MutationObserver/);
 assert.match(shared,/Not an official daily attendance rate/);
 assert.match(shared,/if\(!summary\|\|!total\|\|!present\|\|\$\('axTeachingProgress'\)\)return/);
 assert.doesNotMatch(js,/MutationObserver|teacher-v3-progress|localStorage\.setItem/);
});
test('V3 design is branded, responsive and dark mode compatible',()=>{
 assert.match(css,/html\.attendigo-teacher-v3/);
 assert.match(css,/@media\(max-width:700px\)/);
 assert.match(css,/html\[data-ui-theme="dark"\]/);
 assert.match(css,/prefers-reduced-motion/);
 assert.match(css,/focus-visible/);
});
test('PWA and portal load exactly one canonical teacher dashboard and no retired assets',()=>{
 for(const name of ['teacher-dashboard.css?v=1','teacher-dashboard.js?v=1']){
  assert.ok(html.includes(name));
  assert.ok(sw.includes(name));
 }
 for(const source of [html,sw]) {
  assert.equal((source.match(/teacher-dashboard\.js\?v=1/g)||[]).length,1);
  assert.equal((source.match(/teacher-dashboard\.css\?v=1/g)||[]).length,1);
  assert.doesNotMatch(source,/teacher-dashboard-v[23]\.(js|css)/);
 }
 for(const name of ['teacher-dashboard-v2.js','teacher-dashboard-v3.js','teacher-dashboard-v2.css','teacher-dashboard-v3.css'])assert.equal(fs.existsSync(path.join(__dirname,'..','public',name)),false);
 assertCacheRevisionAtLeast(sw,253);
});
