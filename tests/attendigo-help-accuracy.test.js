'use strict';
const {assertCachedAsset,assertCacheRevisionAtLeast}=require('./support/asset-contract');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const guide = require('../public/attendigo-help-topics');
const {registerHelpAiRoutes} = require('../help-ai-routes');
const read = path => fs.readFileSync(path,'utf8');
const portal = read('public/portal.js');
const html = read('public/portal.html');
const leave = read('public/staff-leave-ui.js');
const leaveInbox = read('public/leave-approval-inbox.js');
const ob = read('public/staff-ob-ui.js');
const accounts = read('public/student-portal-accounts.js');
const schedule = read('public/schedule-workspace-ui.js');
const client = read('public/attendigo-help-guide.js');
const aiRoutes = read('help-ai-routes.js');
const sw = read('public/sw.js');

test('every help topic refers to a real live or dynamically generated menu and defines a safe note',()=>{
  const ids = new Set();
  for (const topic of guide.topics) {
    assert.ok(!ids.has(topic.id),'Duplicate topic '+topic.id);
    ids.add(topic.id);
    assert.ok(topic.title && topic.steps.length>=2 && topic.note,'Missing steps or note: '+topic.id);
    assert.ok(topic.roles.length>0, 'Missing role '+topic.id);
    if (topic.nav) {
      const standalone={PRINCIPAL:'principal.html',PARENT:'parent-portal.html',STUDENT:'student-portal.html'};
      const page=(topic.workspace||topic.workflow)&&standalone[topic.roles[0]]?read('public/'+standalone[topic.roles[0]]):html;
      const platformMenu = topic.roles.length===1 && topic.roles[0]==='SUPER_ADMIN' &&
        portal.includes("button.id = '"+topic.nav+"'");
      assert.ok(page.includes('id="'+topic.nav+'"') || leave.includes("id='"+topic.nav+"'") || platformMenu,
        'Unknown menu id '+topic.nav+' for '+topic.id);
    }
  }
});

test('teachers get the actual SF1 import prerequisites and review behavior',()=>{
  assert.equal(guide.match('How do I import SF1?','TEACHER')?.id,'sf1-import');
  assert.equal(guide.match('How do I import SF1?','DEPARTMENT_HEAD'),null);
  assert.match(guide.answer('How do I import SF1?','DEPARTMENT_HEAD').title,/restricted/i);
  const steps=guide.answer('How do I import SF1?','TEACHER').steps.join(' ');
  assert.match(steps,/Class Adviser/);
  assert.match(steps,/active school year/);
  assert.match(steps,/Unassigned/);
  assert.match(portal,/SF1 imports require a Class Adviser designation/);
  assert.match(portal,/\.xls,\.xlsx,\.pdf/);
  assert.match(portal,/5 MB and 2,000 learners/);
});

test('leave requests, leave approvals and certified balances do not share authority',()=>{
  assert.equal(guide.match('How do I apply for leave?','TEACHER')?.id,'leave');
  assert.equal(guide.match('Leave approvals','SCHOOL_ADMIN')?.id,'admin-leave-records');
  assert.equal(guide.match('How do I approve leave?','PRINCIPAL')?.id,'principal-leave-decision');
  assert.equal(guide.match('Leave approvals','DEPARTMENT_HEAD')?.id,'leave-approvals');
  assert.equal(guide.match('How do I approve leave?','TEACHER'),null);
  assert.match(guide.answer('How do I approve leave?','TEACHER').title,/authorized reviewer/);
  assert.equal(guide.match('leave credits','TEACHER')?.id,'leave-credits');
  assert.match(guide.answer('How do I review my leave status?','TEACHER').title,/leave/i);
  assert.ok(leave.includes('Leave Requests'));
  assert.ok(leave.includes('New Leave Request'));
  assert.ok(leave.includes('Print prefilled CSC Form No. 6'));
  assert.ok(leaveInbox.includes('Department recommendation'));
  assert.ok(leaveInbox.includes('signed by the authorized DepEd official'));
});

test('student account directions use each role’s visible navigation',()=>{
  const topic=guide.answer('Where are student account requests?','TEACHER');
  assert.equal(topic.topic?.id,'student-account');
  assert.equal(topic.topic.nav,'studentsNav');
  assert.match(topic.steps.join(' '),/My Students and choose Account Requests/);
  assert.match(topic.steps.join(' '),/choose Portal accounts in the People navigation/);
  assert.equal(guide.tourPlan('student-account','TEACHER')[1].selector,'#studentAccountsTab');
  assert.equal(guide.tourPlan('student-account','SCHOOL_ADMIN')[1].selector,'#adminStudentAccountsLink');
  assert.ok(portal.includes("link.id = 'adminStudentAccountsLink'"));
  assert.equal(guide.match('student login','DEPARTMENT_HEAD'),null);
  assert.ok(portal.includes("studentAccountsNav').hidden = true"));
  assert.ok(html.includes('id="studentAccountsTab"'));
  assert.ok(accounts.includes('School Admin approves all account operations'));
});

test('SF2 guidance respects adviser submission, personal copies and read-only monitoring',()=>{
  assert.equal(guide.match('How to generate SF2?','TEACHER')?.id,'sf2');
  assert.equal(guide.match('How to generate SF2?','DEPARTMENT_HEAD')?.id,'sf2');
  assert.equal(guide.match('How to generate SF2?','SCHOOL_ADMIN'),null);
  assert.equal(guide.match('How do I submit official SF2?','DEPARTMENT_HEAD'),null);
  const steps=guide.answer('How to generate SF2?','TEACHER').steps.join(' ');
  assert.match(steps,/Class Advisers/);
  assert.match(steps,/Subject Teachers/);
  assert.match(steps,/gray means unrecorded, not absent/);
  assert.match(steps,/LIS-issued SF2/);
  assert.ok(portal.includes('Download subject report'));
  assert.ok(portal.includes('Select an assigned subject.'));
  assert.ok(portal.includes('Submit SF2 preparation'));
  assert.ok(html.includes('Full-day closures and suspensions are excluded.'));
});

test('gatekeeper and administrator Form 48 are not mixed with staff self-service',()=>{
  assert.equal(guide.match('How to scan a teacher QR?','GATE_KEEPER')?.id,'gatekeeper-scan');
  assert.equal(guide.match('Where is my DTR?','TEACHER')?.id,'dtr');
  assert.equal(guide.match('How to print employee DTR?','SCHOOL_ADMIN')?.id,'form48-admin');
  assert.equal(guide.match('How to print employee DTR?','TEACHER'),null);
  assert.ok(portal.includes("'Gate scanner'"));
  assert.ok(html.includes('id="form48ReportsNav"'));
  assert.ok(html.includes('id="myGateAttendanceNav"'));
});

test('Lunch QR guidance preserves the signed-in staff browser and separates offline review from official attendance',()=>{
  for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN']){
    assert.equal(guide.match('lunch qr',role)?.id,'lunch-qr-scan');
    const answer=guide.answer('lunch qr asks sign in',role);
    assert.equal(answer.topic.id,'lunch-qr-scan');
    assert.match(answer.steps.join(' '),/same browser or installed Attendigo/);
    assert.match(answer.steps.join(' '),/copy that QR link/);
    assert.match(answer.steps.join(' '),/previously prepared device/);
    assert.match(answer.steps.join(' '),/independent review before it can become a verified DTR entry/);
    assert.deepEqual(guide.tourPlan('lunch-qr-scan',role).slice(1).map(step=>step.selector),
      ['#staffLunchScannerCard','#staffLunchScannerOpen','#staffLunchScannerStatus']);
  }
  for(const role of ['STUDENT','PARENT','GATE_KEEPER','PRINCIPAL'])assert.deepEqual(guide.tourPlan('lunch-qr-scan',role),[]);
  assert.equal(guide.match('generate lunch qr','TEACHER')?.id,'lunch-qr-presenter');
  assert.match(guide.answer('generate lunch qr','TEACHER').steps.join(' '),/Lunch QR ready offline.*Wait for Saved on this device before closing the tab.*fresh location check/);
});

test('student and Gatekeeper guidance distinguishes durable pending captures, receipt confirmation and review',()=>{
  const student=guide.answer('offline attendance sync','STUDENT').steps.join(' ');
  assert.match(student,/same class QR resumes/);assert.match(student,/Pending confirmation/);assert.match(student,/Needs teacher review/);
  const gate=guide.answer('gate scanner','GATE_KEEPER').steps.join(' ');
  assert.match(gate,/scan one badge at a time/);assert.match(gate,/storage succeeded/);
  assert.match(gate,/not a confirmed DTR entry/);assert.match(gate,/retry its existing confirmation/);
  assert.match(gate,/keep saved browser data/);
});

test('OB, timetables and other restricted actions use current UI labels',()=>{
  assert.equal(guide.match('Official Business request','TEACHER')?.id,'official-business');
  assert.match(guide.answer('Official Business request','TEACHER').steps.join(' '),/Start \(Philippine time\)/);
  assert.ok(ob.includes('Submit My Official Business request'));
  assert.ok(ob.includes('Track your own requests, Principal decisions and completion reports.'));
  assert.equal(guide.match('school timetable settings','TEACHER'),null);
  assert.equal(guide.match('school timetable settings','SCHOOL_ADMIN')?.id,'school-settings');
  assert.match(guide.answer('school timetable settings','SCHOOL_ADMIN').steps.join(' '),/School Schedule Settings/);
  assert.match(guide.answer('school timetable settings','SCHOOL_ADMIN').steps.join(' '),/Bell & calendar settings/);
  assert.ok(schedule.includes("label:'Bell & calendar settings'"));
  assert.ok(schedule.includes('New department class'));
});

test('unverified/unauthorized questions never become guessed generative guidance',async t=>{
  assert.equal(guide.match('Please make a payroll deduction','TEACHER'),null);
  assert.match(guide.answer('Please make a payroll deduction','TEACHER').note,/will not guess/i);
  assert.ok(client.includes('response.topic && !unavailable'));
  assert.ok(client.includes('This feature is not available to your account'));
  t.mock.method(globalThis,'fetch',()=>assert.fail('Unverified guidance reached the provider'));
  const routes=new Map();
  const app={get(){},post(path,...handlers){routes.set(path,handlers.at(-1));}};
  const governance={staff:async()=>({policy:{aiEnabled:true,provider:'cloudflare'},activeIds:['guardian']})};
  const originalAccount=process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID;
  const originalToken=process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN;
  t.after(()=>{
    if(originalAccount===undefined)delete process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID;
    else process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID=originalAccount;
    if(originalToken===undefined)delete process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN;
    else process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN=originalToken;
  });
  process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='a'.repeat(32);
  process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-fixture';
  registerHelpAiRoutes(app,()=>{},governance);
  for(const question of ['Please make a payroll deduction','How do I manage a guardian contact?','Where is my DTR?']){
    const res={set(){},status(code){this.code=code;return this;},json(){}};
    await routes.get('/api/help/ask')({auth:{role:'TEACHER',teacherDesignations:['SUBJECT_TEACHER']},body:{question}},res);
    assert.equal(res.code,422,question);
  }
  assert.ok(aiRoutes.includes('Do not add any steps or UI names not stated'));
  assertCacheRevisionAtLeast(sw,311);
  assertCachedAsset(html,sw,'attendigo-help-topics.js',{minimumVersion:4});
  assertCachedAsset(html,sw,'attendigo-help-guide.js',{minimumVersion:4});
});
