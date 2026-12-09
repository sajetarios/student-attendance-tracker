'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {allowedViews}=require('../public/workspace-policy');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const portal=read('public/portal.js'),html=read('public/portal.html'),ui=read('public/jhs-ecr-ui.js'),sw=read('public/sw.js');
test('SF9 link belongs to existing Reports group and has its own view panel',()=>{
 const report=html.slice(html.indexOf('id="reportsNavChildren"'),html.indexOf('id="settingsNavGroup"'));
 assert.match(report,/id="sf9Nav" data-view="sf9" href="\/portal.html\?view=sf9"/);
 for(const id of ['sf9View','sf9Controls','sf9Message','sf9Work'])assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
 assert.match(portal,/if \(view === 'sf9'\) document.dispatchEvent\(new Event\('attendigo:open-sf9'\)\)/);
 assert.match(portal,/orderNavigation\(\$\('reportsNavChildren'\), \['sf2Nav','sf9Nav'\]\)/);
});
test('only adviser designation permits SF9 navigation',()=>{
 const start=portal.indexOf('function allowedViewsForUser()'),end=portal.indexOf('function restoreDestination()',start);
 assert.ok(start>=0&&end>start);
 const code=portal.slice(start,end)+'\nallowedViewsForUser()';
 for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','GATE_KEEPER','SUPER_ADMIN']){
  for(const designations of [[],['SUBJECT_TEACHER'],['CLASS_ADVISER'],['SUBJECT_TEACHER','CLASS_ADVISER']]){
   const views=vm.runInNewContext(code,{user:{role,teacherDesignations:designations},window:{AttendigoWorkspacePolicy:{allowedViews}},schoolEntitlements:{},schoolWorkspaceOffline:()=>false});
   assert.equal(views.includes('sf9'),role==='TEACHER'&&designations.includes('CLASS_ADVISER'));
  }
 }
 assert.match(portal,/\$\('sf9Nav'\)\.hidden = !\(teacher && teacherHas\('CLASS_ADVISER'\)\)/);
});
test('shared renderer keeps SF9 out of ECR mode and preserves server authorization',()=>{
 assert.match(ui,/async function mountEcr\(reportOnly=false\)/);
 assert.match(ui,/const sf9=reportOnly/);
 assert.match(ui,/\['My Advisory Class'\]/);
 assert.doesNotMatch(ui,/\['My Advisory Class','SF9 Reports'\]/);
 assert.match(ui,/!classes.some\(c=>c.advises\)/);
 assert.match(ui,/mountEcr\(true\)/);
 assert.match(ui,/sf9Refresh=\(\)=>\{if\(!dirty\)load\(\);\}/);
 const api=read('sf9-report.js');
 assert.match(api,/class_adviser_assignments/);
 assert.match(api,/requireSchoolRoles\('TEACHER'\)/);
});
test('portal asset and cache versions stay aligned',()=>{
 const v=html.match(/src="(\/portal\.js\?v=[^"]+)"/)[1];
 assert.ok(sw.includes(JSON.stringify(v)));
 const ecr=html.match(/src="(\/jhs-ecr-ui\.js\?v=[^"]+)"/)[1];
 assert.ok(sw.includes(JSON.stringify(ecr)));
 assert.match(ecr,/\/jhs-ecr-ui\.js\?v=aral-unified-\d+$/);
 const lifecycle=read('public/offline-lifecycle.js');
 assert.ok(lifecycle.includes("'"+ecr+"'"), 'offline warmup must load the same ECR asset as the portal and service worker');
});

test('SF9 relocation retains production ECR grade planner placement and filters',()=>{
 assert.match(ui,/gradePlanner\(work\)/);
 assert.match(ui,/Filter by term grade/);
 assert.match(ui,/What-if only: ST2 will not be conducted/);
 assert.match(ui,/function installEcrKeyboardSupport\(root\)/);
});

test('SF9 preview displays the server-provided school-head position and flags conflicting identities',()=>{
 assert.match(ui,/signatories\?\.schoolHeadPosition/);
 assert.match(ui,/schoolHeadStatus==='conflict'/);
 assert.match(ui,/schoolHeadStatus==='missing_position'/);
});

test('SF9 print preview uses A4 portrait, paired signatories, and excludes internal curriculum details',()=>{
 assert.match(ui,/@page\{size:A4 portrait;margin:12mm\}/);
 assert.match(ui,/\.sf9-signatories\{[^}]*break-inside:avoid/);
 assert.match(ui,/preparation\.append\(el\('h3','Adviser-only curriculum review'\)\)/);
 assert.match(ui,/doc\.importNode\(card,true\)/);
});
