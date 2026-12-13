'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {defaultPolicy,statusFor,snapshot,applyChange,inventory,validateSettings,createHelpGovernance}=require('../help-governance');
const catalog=require('../public/attendigo-help-topics');
const fs=require('node:fs');
test('reviewed baseline is tied to the deployed sources and invalid guides cannot be approved',()=>{
 const p=defaultPolicy(), topic=inventory.find(t=>t.id==='dtr');
 assert.ok(topic.valid);
 assert.equal(statusFor({...topic,valid:false},p),'invalid');
 assert.equal(statusFor({...topic,reviewed:false},p),'review');
 assert.equal(statusFor(topic,{...p,mode:'manual'}),'review');
 const approved=applyChange(p,{action:'approve',topicId:topic.id,fingerprint:topic.fingerprint,reviewed:true});
 assert.equal(statusFor(topic,approved),'active');
 assert.equal(statusFor({...topic,fingerprint:'new',reviewed:false},approved),'review');
 assert.equal(applyChange(p,{action:'approve',topicId:topic.id,fingerprint:'old',reviewed:true}),null);
 const retired=applyChange(approved,{action:'retire',topicId:topic.id,fingerprint:topic.fingerprint});
 assert.equal(statusFor(topic,retired),'retired');
 assert.equal(statusFor(topic,applyChange(retired,{action:'restore',topicId:topic.id,fingerprint:topic.fingerprint})),topic.reviewed?'active':'review');
 assert.equal(snapshot(p).revision,catalog.revision);
 assert.equal(new Set(inventory.map(t=>t.id)).size,catalog.topics.length);
 assert.ok(inventory.every(t=>t.valid),'Each currently published topic requires structural validation');
});
test('provider settings are constrained and governance routes use both platform guards',async()=>{
 assert.equal(validateSettings({mode:'hybrid',aiEnabled:true,provider:'custom',dailyLimit:100}),null);
 assert.equal(validateSettings({mode:'hybrid',aiEnabled:true,provider:'cloudflare',dailyLimit:501}),null);
 assert.equal(validateSettings({mode:'hybrid',aiEnabled:true,provider:'cloudflare',dailyLimit:100,model:'../../unsafe'}),null);
 const registry=[],auth=()=>{},admin=()=>{};
 let policy={};
 const pool={query:async()=>({rows:[{version:1,policy}],rowCount:1})};
 const gov=createHelpGovernance(pool);
 gov.register({get:(...args)=>registry.push(args),put:(...args)=>registry.push(args)},{authenticatePlatform:auth,requirePlatformAdmin:admin},()=>null);
 assert.equal(registry.length,2);
 registry.forEach(route=>{assert.equal(route[0],'/api/platform/help-center');assert.equal(route[1],auth);assert.equal(route[2],admin);});
 const staff=await gov.staff('TEACHER');
 assert.ok(!staff.activeIds.includes('form48-admin'));
 assert.ok(!staff.activeIds.includes('school-settings'));
 const dtr=inventory.find(t=>t.id==='dtr');
 assert.equal(staff.activeIds.includes('dtr'),dtr.reviewed,'Changed release fingerprints must require review, not auto-approval');
 // Simulate explicit approval of this exact guide revision; never change the deployed manifest.
 policy=applyChange(defaultPolicy(),{action:'approve',topicId:'dtr',fingerprint:dtr.fingerprint,reviewed:true});
 const reviewedStaff=await gov.staff('TEACHER');
 assert.ok(reviewedStaff.activeIds.includes('dtr'));
 assert.ok(!reviewedStaff.activeIds.includes('form48-admin'));
 assert.ok(!reviewedStaff.activeIds.includes('school-settings'));
 assert.match(fs.readFileSync('migrations/108_help_governance.sql','utf8'),/ENABLE ROW LEVEL SECURITY/);
});

const {scopedSource}=require('../help-feature-contracts');
test('each portal has a reviewed workspace tour and can retire it independently',()=>{
 const roles=['SUPER_ADMIN','SCHOOL_ADMIN','PRINCIPAL','DEPARTMENT_HEAD','TEACHER','GATE_KEEPER','STUDENT','PARENT'];
 const workspaces=inventory.filter(topic=>topic.workspace);
 assert.equal(workspaces.length,8);
 for(const role of roles){
  const own=workspaces.filter(topic=>topic.roles.includes(role));
  assert.equal(own.length,1,role);
  assert.equal(statusFor(own[0],defaultPolicy()),'active');
  assert.ok(catalog.tourPlan(own[0].id,role).length>1);
  assert.deepEqual(catalog.tourPlan(own[0].id,roles.find(other=>other!==role)),[]);
 }
});
test('SF1 guide remains verified against its scoped workflow, not unrelated shared changes',()=>{
 const topic=inventory.find(t=>t.id==='sf1-import');
 assert.ok(topic.valid);assert.ok(topic.reviewed,topic.changed.join(', '));
 assert.equal(statusFor(topic,defaultPolicy()),'active');
 const html=fs.readFileSync('public/portal.html','utf8');
 const js=fs.readFileSync('public/portal.js','utf8');
 for(const [file,source] of [['public/portal.html',html],['public/portal.js',js]]){
  assert.equal(scopedSource('sf1-import',file,source),scopedSource('sf1-import',file,source+'\n/* unrelated dashboard change */\n'));
 }
 assert.notEqual(scopedSource('sf1-import','public/portal.html',html),scopedSource('sf1-import','public/portal.html',html.replace('id="studentImportFile"','id="studentImportFileChanged"')));
 assert.equal(scopedSource('sf1-import','public/portal.html',html.replace('id="studentImportModal"','id="oldImportModal"')),null);
 assert.notEqual(scopedSource('sf1-import','public/portal.js',js),scopedSource('sf1-import','public/portal.js',js.replace('Only blank fields are filled;','Existing fields are overwritten;')));
 const auth=fs.readFileSync('auth-middleware.js','utf8');
 assert.equal(scopedSource('sf1-import','auth-middleware.js',auth),scopedSource('sf1-import','auth-middleware.js',auth.replace('Platform authentication required.','Platform sign-in required.')));
 assert.notEqual(scopedSource('sf1-import','auth-middleware.js',auth),scopedSource('sf1-import','auth-middleware.js',auth.replace('Authentication required.','School sign-in required.')));
 const permissionFile='role-permissions.js';
 const permissions=fs.readFileSync(permissionFile,'utf8');
 const permissionScope=source=>scopedSource('sf1-import',permissionFile,source);
 assert.equal(permissionScope(permissions),permissionScope(permissions.replace('schedules.configure.school','schedules.configure.calendar')));
 assert.notEqual(permissionScope(permissions),permissionScope(permissions.replace('students.manage','students.manage.example')));
});


test('reviewed module journeys use current role boundaries and exact source contracts',()=>{
 assert.deepEqual(catalog.tourPlan('schedule-create','SCHOOL_ADMIN'),[]);
 assert.equal(catalog.match('Staffing queue','SCHOOL_ADMIN')?.id,'school-admin-staffing');
 const guides=inventory.filter(t=>t.workflow);
 assert.equal(guides.length,40);
 assert.ok(inventory.every(topic=>topic.valid&&topic.reviewed), 'Every published guide needs a reviewed contract');
 for(const id of ['platform-reliability','platform-schools','school-settings','schedule-create','form48-admin','student-account','official-business','school-admin-personal-ob','section','schedule','teacher-assignment','guardian','leave-credits','lunch-qr-scan']) {
  assert.ok(guides.some(topic=>topic.id===id),id);
 }
 for(const topic of guides){
  assert.ok(topic.valid,topic.id);
  assert.equal(statusFor(topic,defaultPolicy()),'active',topic.id);
  for(const role of topic.roles)assert.ok(catalog.tourPlan(topic.id,role).length>1,topic.id+' '+role);
  const unauthorized=['TEACHER','SCHOOL_ADMIN','PRINCIPAL','DEPARTMENT_HEAD','STUDENT','PARENT','GATEKEEPER','SUPER_ADMIN'].find(role=>!topic.roles.includes(role));
  if(unauthorized)assert.deepEqual(catalog.tourPlan(topic.id,unauthorized),[]);
  assert.equal(statusFor({...topic,reviewed:false,fingerprint:'changed'},defaultPolicy()),'review');
 }
 assert.equal(catalog.match('How do I approve leave?','PRINCIPAL')?.id,'principal-leave-decision');
 assert.equal(catalog.match('How do I approve leave?','TEACHER'),null);
 assert.equal(catalog.match('Leave approvals','SCHOOL_ADMIN')?.id,'admin-leave-records');
 assert.equal(catalog.match('Leave approvals','DEPARTMENT_HEAD')?.id,'leave-approvals');
 assert.match(catalog.answer('class attendance','TEACHER').steps.join(' '),/learners scan the teacher/);
 assert.equal(catalog.match('E-Class Record','TEACHER')?.id,'teacher-ecr-assessments');
 assert.equal(catalog.match('SF9','TEACHER')?.id,'teacher-sf9-report');
 assert.deepEqual(catalog.tourPlan('guardian','DEPARTMENT_HEAD'),[]);
 assert.deepEqual(catalog.tourPlan('teacher-assignment','SCHOOL_ADMIN'),[]);
});

test('an unrelated catalog revision preserves matching guides for the verified role', () => {
 const activeIds=['dtr','class-attendance','platform-schools'];
 const topicRevisions={
  dtr:catalog.topicRevisions.dtr,
  'class-attendance':'changed',
  'platform-schools':catalog.topicRevisions['platform-schools']
 };
 assert.deepEqual(catalog.compatibleTopicIds({revision:'another-release',activeIds,topicRevisions},'TEACHER'),['dtr']);
 assert.deepEqual(catalog.compatibleTopicIds({revision:'another-release',activeIds},'TEACHER'),[]);
 assert.deepEqual(catalog.compatibleTopicIds({revision:catalog.revision,activeIds:['dtr']},'TEACHER'),['dtr']);
});

test('staff-only QR monitoring changes do not invalidate the student check-in guide', () => {
 const file='class-qr-routes.js';
 const source=fs.readFileSync(file,'utf8');
 const fingerprint=value=>scopedSource('student-qr-confirm',file,value);
 const staffRoute="app.get('/api/class-qr/monitor'";
 const studentRoute="app.post('/api/class-qr/check-in'";
 assert.ok(source.includes(staffRoute)&&source.includes(studentRoute));
 assert.equal(fingerprint(source),fingerprint(source.replace(staffRoute, "app.get('/api/class-qr/admin-monitor'")));
 assert.notEqual(fingerprint(source),fingerprint(source.replace(studentRoute, "app.post('/api/class-qr/confirm'")));
});

test('teacher assignment and timetable fingerprint their own backend contracts', () => {
 const source=fs.readFileSync('server.js','utf8');
 const assignmentRole="'/api/periods/bulk-assignments', authenticateSchoolClient, requireSchoolRoles('DEPARTMENT_HEAD')";
 const changed=source.replace(assignmentRole,assignmentRole.replace("'DEPARTMENT_HEAD'","'SCHOOL_ADMIN'"));
 assert.notEqual(source,changed);
 assert.notEqual(scopedSource('teacher-assignment','server.js',source),scopedSource('teacher-assignment','server.js',changed));
 assert.equal(scopedSource('schedule','server.js',source),scopedSource('schedule','server.js',changed));
});

test('Toolkit helper contracts do not invalidate unrelated tools', () => {
 const file='public/classroom-toolkit.js';
 const source=fs.readFileSync(file,'utf8');
 const changed=source.replace('aria-label="Timer type"','aria-label="Clock mode"');
 assert.notEqual(scopedSource('classroom-timer',file,source),scopedSource('classroom-timer',file,changed));
 assert.equal(scopedSource('classroom-groups',file,source),scopedSource('classroom-groups',file,changed));
 assert.equal(scopedSource('classroom-picker',file,source),scopedSource('classroom-picker',file,changed));
});

test('QR walkthrough reviews include the shipped session, durable capture and reconciliation sources',()=>{
 const manifest=require('../help-reviewed-manifest.json');
 const expected={
  'lunch-qr-scan':['public/staff-lunch-checkin.js','public/staff-lunch-checkin.html','public/staff-lunch-ui.js','public/offline-authorization-store.js','public/offline-attendance.js','staff-lunch-offline.js','staff-lunch-redemption.js'],
  'gatekeeper-scan':['public/portal.js','public/gate-offline.js','public/gate-offline.html','public/offline-authorization-store.js','public/offline-attendance.js','gate-offline-routes.js'],
  'student-qr-confirm':['public/student-qr-scanner.js','public/student-qr-offline.js','public/student-qr-offline-page.js','public/class-qr-checkin.html','public/offline-authorization-store.js','public/offline-attendance.js','class-qr-routes.js']
 };
 for(const [id,files] of Object.entries(expected)){
  const reviewed=manifest.workflowReviews[id];assert.ok(reviewed,id);
  for(const file of files)assert.ok(reviewed[3].some(([path,digest])=>path===file&&/^[a-f0-9]{40}$/.test(digest)),id+' must review '+file);
  const topic=inventory.find(item=>item.id===id);assert.ok(topic.valid&&topic.reviewed,id);
  assert.equal(statusFor({...topic,reviewed:false,fingerprint:'changed'},defaultPolicy()),'review');
 }
});
