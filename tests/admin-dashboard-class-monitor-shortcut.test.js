'use strict';
const { allowedViews } = require('../public/workspace-policy');
const test = require('node:test');
const assert = require('node:assert/strict');
const {assertCachedAsset}=require('./support/asset-contract');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..',file),'utf8');
const html=read('public/portal.html');
const portal=read('public/portal.js');
const worker=read('public/sw.js');
const teacher=read('public/class-qr-dashboard-link.js');
const monitor=read('public/class-qr-monitor.js');

test('School Admin indicators link to the matching attendance filters', () => {
  const card = html.slice(html.indexOf('<section id="adminDashboardCard"'), html.indexOf('<div class="stats-grid" id="statsGrid"'));
  for (const attendance of ['SCHEDULED', 'FINALIZED', 'PENDING', 'NOT_DUE']) {
    assert.ok(card.includes('view=classQrMonitor&amp;attendance=' + attendance));
  }
  assert.match(card, /view=schedules&amp;staffing=unassigned/);
  assert.doesNotMatch(card, /view=sf2/);
  assert.doesNotMatch(card, /class-qr-teacher\.html|data-admin-go/);
  assert.match(portal, /view === 'classQrMonitor' && role === 'SCHOOL_ADMIN'/);
  assert.match(monitor, /item\.registerStatus === selectedFilter/);
});

test('SF2 workflows and teacher QR launch remain untouched by admin tile replacement',()=>{
  assert.ok(html.includes('id="sf2View"'));
  assert.ok(html.includes('id="sf2SubmissionsCard"'));
  assert.ok(html.includes('id="sf2SubmitButton"'));
  assert.ok(html.includes('id="sf2Nav"'));
  assert.ok(html.includes('data-go="sf2"'),'Existing role-filtered SF2 action remains');
  assert.ok(['dashboard', 'planner', 'students', 'teachers', 'schedules', 'sf2', 'officialBusiness', 'myGateAttendance'].every(view => allowedViews({ role: 'DEPARTMENT_HEAD' }).includes(view)));
  assert.ok(allowedViews({ role: 'TEACHER', teacherDesignations: ['SUBJECT_TEACHER'] }).includes('sf2'));
  assert.ok(teacher.includes("if (user.role !== 'TEACHER') return"));
  assert.ok(teacher.includes("link.href = '/class-qr-teacher.html'"));
});

test('Cached admin shortcut script uses updated portal version',()=>{
  assertCachedAsset(html,worker,'portal.js',{minimumVersion:203});
  
  const cacheVersion = worker.match(/const CACHE = "attendigo-v(\d+)-[^"]+"/);
  assert.ok(cacheVersion && Number(cacheVersion[1]) >= 220, "newer deployments must retain the admin shortcut cache update");
  
});
