'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {effectiveStaffSchedule,isConfiguredSchedule}=require('../staff-attendance-schedule');
const {buildSmartOverview}=require('../smart-attendance-overview');
const {assertCachedAsset,assertCacheRevisionAtLeast}=require('./support/asset-contract');

const school={workdays:[1,2,3,4,5],
 regularHours:{AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'},saturdayHours:{}};
const employee={workdays:[1,2,3,4,5,6],
 regularHours:school.regularHours,
 saturdayHours:{AM_IN:'08:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'16:00'}};
const staff=[
 {userId:'teacher1',displayName:'Teacher A',role:'TEACHER'},
 {userId:'teacher2',displayName:'Teacher B',role:'TEACHER'}
];
const gate=(staffUserId,eventType,time)=>({staffUserId,eventType,time});
const dtr=(staffUserId,slot,time)=>({staffUserId,slot,time});
const review=(extra={})=>buildSmartOverview({date:'2026-11-20',staff,defaults:school,
 schedules:[],gate:[],dtr:[],ob:[],calendarExceptions:[],...extra});

test('validated school defaults are inherited for staff without an override',()=>{
 assert.equal(isConfiguredSchedule(school),true);
 assert.equal(effectiveStaffSchedule(null,school).source,'SCHOOL');
 assert.equal(effectiveStaffSchedule(employee,school).source,'EMPLOYEE');
 assert.equal(effectiveStaffSchedule(employee,school).schedule.saturdayHours.PM_OUT,'16:00');
 assert.equal(effectiveStaffSchedule(null,null).source,'UNCONFIGURED');
 assert.equal(effectiveStaffSchedule({workdays:[1],regularHours:{}},school).schedule,null);
 assert.equal(effectiveStaffSchedule({workdays:[1],regularHours:{}},school).source,'INVALID_EMPLOYEE');
});
test('no scan does not create an attendance record, exception or absence',()=>{
 const result=review();
 assert.equal(result.verifiedGateEvents,0);
 assert.equal(result.reviewCount,0);
 assert.equal(result.pendingCount,0);
 assert.deepEqual(result.items,[]);
 assert.match(result.notEvaluated,/not treated as an absence/);
 assert.equal(result.safeToApply,false);
});
test('gate evidence without an official DTR is visible as pending verification',()=>{
 const result=review({gate:[gate('teacher1','TIME_IN','07:25')]});
 assert.equal(result.scannedStaff,1);
 assert.equal(result.verifiedGateEvents,1);
 assert.equal(result.pendingCount,1);
 assert.equal(result.items[0].status,'pending');
 assert.equal(result.items[0].dtrCount,0);
 assert.equal(result.items[0].suggestions,1);
});
test('fully recorded valid DTR plus scans is not a review queue item',()=>{
 const result=review({gate:[
  gate('teacher1','TIME_IN','07:25'),gate('teacher1','TIME_OUT','11:58'),
  gate('teacher1','TIME_IN','13:00'),gate('teacher1','TIME_OUT','17:05')
 ],dtr:[
  dtr('teacher1','AM_IN','07:25'),dtr('teacher1','AM_OUT','11:58'),
  dtr('teacher1','PM_IN','13:00'),dtr('teacher1','PM_OUT','17:05')
 ]});
 assert.equal(result.officialDtrStaff,1);
 assert.equal(result.reviewCount,0);
 assert.equal(result.pendingCount,0);
 assert.deepEqual(result.items,[]);
});
test('late OB return is flagged for review but never credited as DTR or overtime',()=>{
 const result=review({gate:[
  gate('teacher1','TIME_IN','07:25'),gate('teacher1','TIME_OUT','09:00'),
  gate('teacher1','TIME_IN','18:00'),gate('teacher1','TIME_OUT','18:15')
 ],ob:[{staffUserId:'teacher1',start:'09:00',end:'17:00',crossDay:false}]});
 assert.equal(result.reviewCount,1);
 assert.equal(result.items[0].status,'review');
 assert.ok(result.items[0].review.includes('OB_RETURN_AFTER_APPROVED_END_REVIEW'));
 assert.equal(result.items[0].dtrCount,0);
 assert.equal(result.safeToApply,false);
});
test('school closure and off-day scans are not assumed absences',()=>{
 const off=buildSmartOverview({date:'2026-11-21',staff,defaults:school,
  gate:[gate('teacher1','TIME_IN','17:54')],calendarExceptions:[]});
 assert.equal(off.infoCount,1);
 assert.equal(off.reviewCount,0);
 assert.ok(off.items[0].review.includes('NOT_SCHEDULED_WORKDAY'));
 const holiday=review({gate:[gate('teacher1','TIME_IN','07:25')],
  calendarExceptions:[{exception_type:'CLOSED'}]});
 assert.equal(holiday.reviewCount,1);
 assert.equal(holiday.items[0].dtrCount,0);
});
test('missing school defaults are one-time setup guidance, not per-day absences',()=>{
 const result=review({defaults:null,gate:[gate('teacher1','TIME_IN','07:25')]});
 assert.equal(result.schoolHoursConfigured,false);
 assert.equal(result.infoCount,1);
 assert.equal(result.reviewCount,0);
 assert.deepEqual(result.items[0].review,['SCHEDULE_UNAVAILABLE']);
});
test('admin endpoint is read-only and school-scoped; self-service still reads verified evidence',()=>{
 const src=fs.readFileSync('staff-gate-dtr-routes.js','utf8');
 const start=src.indexOf("app.get('/api/staff-attendance/admin/smart-overview'");
 const end=src.indexOf('// Physical gate movements',start);
 assert.ok(start>0&&end>start);
 const block=src.slice(start,end);
 assert.match(block,/requireSchoolRoles\('SCHOOL_ADMIN'\)/);
 assert.match(block,/school_id=\$1/);
 assert.match(block,/verification_status='VERIFIED'/);
 assert.match(block,/buildSmartOverview/);
 assert.match(block,/getSchoolForm48Defaults/);
 assert.doesNotMatch(block,/INSERT INTO|UPDATE\s+staff_attendance_events|DELETE FROM/);
 const preview=src.slice(src.indexOf("app.get('/api/staff-attendance/admin/dtr-reconciliation-preview'"),start);
 assert.match(preview,/effectiveStaffSchedule/);
 const personal=src.slice(src.indexOf("app.get('/api/staff-attendance/my/dtr-history'"),
  src.indexOf('// School Admin only:',src.indexOf("app.get('/api/staff-attendance/my/dtr-history'")));
 assert.match(personal,/getSchoolForm48Defaults/);
 assert.match(personal,/effectiveStaffSchedule/);
});
test('overview UI is accessible, responsive and uses versioned PWA assets',()=>{
 const html=fs.readFileSync('public/portal.html','utf8'),
  sw=fs.readFileSync('public/sw.js','utf8'),
  script=fs.readFileSync('public/smart-attendance-overview.js','utf8'),
  css=fs.readFileSync('public/smart-attendance-overview.css','utf8');
 for(const id of ['smartAttendanceOverview','smartAttendanceDate','smartAttendanceItems','smartAttendanceHours','smartHoursSave','form48GateIntelligence'])
  assert.ok(html.includes('id="'+id+'"'),id+' exists');
 assertCachedAsset(html,sw,'smart-attendance-overview.js',{minimumVersion:1});
 assertCachedAsset(html,sw,'smart-attendance-overview.css',{minimumVersion:1});
 assertCacheRevisionAtLeast(sw,274);
 assert.match(script,/user\?\.role!=='SCHOOL_ADMIN'/);
 assert.match(script,/method:'PUT'/);
 assert.match(script,/admin\/form48\/defaults/);
 assert.match(script,/window\.AppDialog\.confirm/);
 assert.match(css,/@media\(max-width:540px\)/);
 assert.match(css,/@media print/);
});

test('reviewed historical departure and documented lunch return are not open exceptions',()=>{
 const input={gate:[gate('teacher1','TIME_IN','07:43'),gate('teacher1','TIME_OUT','12:05'),{...gate('teacher1','TIME_IN','16:51'),reviewedActualExit:true}],
 dtr:[dtr('teacher1','AM_IN','07:43'),dtr('teacher1','AM_OUT','12:05'),dtr('teacher1','PM_OUT','16:51')],
 documentedExceptions:[{staffUserId:'teacher1',slot:'PM_IN',time:'12:30'}]};
 const result=review(input);
 assert.equal(result.reviewCount,0);assert.equal(result.pendingCount,0);assert.equal(result.items[0].status,'info');assert.equal(result.items[0].dtrCount,3);
 assert.equal(review({...input,gate:input.gate.map(x=>({...x,reviewedActualExit:false}))}).reviewCount,1);
 assert.equal(review({...input,documentedExceptions:[]}).pendingCount,1);
 assert.equal(review({...input,calendarExceptions:[{exception_type:'CLOSED'}]}).reviewCount,1);
 const early={...input,gate:input.gate.map((x,i)=>i===0?{...x,time:'04:00'}:x),dtr:input.dtr.map(x=>x.slot==='AM_IN'?{...x,time:'04:00'}:x)};
 assert.equal(review(early).reviewCount,1,'An unrelated morning boundary anomaly remains open');
 assert.equal(result.verifiedGateEvents,3,'Resolved physical scan remains in the scan count');
});

test('valid overnight authorization and correctly paired morning OB do not create a gate exception',()=>{
 const input={gate:[gate('teacher1','TIME_IN','07:02'),gate('teacher1','TIME_OUT','09:01'),gate('teacher1','TIME_IN','09:29')],
  dtr:[dtr('teacher1','AM_IN','07:02')],
  ob:[{staffUserId:'teacher1',start:'00:00',end:'00:02',crossDay:true,startLocal:'2026-11-19 23:30',endLocal:'2026-11-20 00:02',completionStatus:'PENDING_HEAD'},
      {staffUserId:'teacher1',start:'08:28',end:'10:28',crossDay:false,startLocal:'2026-11-20 08:28',endLocal:'2026-11-20 10:28',completionStatus:'PENDING_HEAD'},
      {staffUserId:'teacher1',start:'20:05',end:'22:21',crossDay:false}]};
 const result=review(input);
 assert.equal(result.reviewCount,0);
 assert.equal(result.pendingCount,1,'Unverified DTR slots remain distinct from OB follow-up');
 assert.ok(!result.items[0].review.includes('OB_INTERVAL_AMBIGUOUS'));
 assert.equal(result.items[0].crossDayObIntervals[0].startLocal,'2026-11-19 23:30');
 assert.equal(result.items[0].crossDayObIntervals[0].endLocal,'2026-11-20 00:02');
 assert.equal(result.items[0].obFollowUp.length,2);
 assert.equal(result.items[0].obFollowUp[0].completionStatus,'PENDING_HEAD');
 assert.equal(result.items[0].gateCount,3);
 assert.equal(result.items[0].dtrCount,1);
 assert.equal(result.safeToApply,false);
 const malformed=review({...input,ob:[{...input.ob[0],end:'00:00'},...input.ob.slice(1)]});
 assert.equal(malformed.reviewCount,1);assert.ok(malformed.items[0].review.includes('OB_INTERVAL_AMBIGUOUS'));
 const inconsistent=review({...input,gate:[...input.gate.slice(0,2),gate('teacher1','TIME_OUT','09:29')]});
 assert.equal(inconsistent.reviewCount,1);assert.ok(inconsistent.items[0].review.includes('GATE_HISTORY_AMBIGUOUS'));
 const delayed=review({...input,gate:[...input.gate.slice(0,2),gate('teacher1','TIME_IN','11:45')]});
 assert.equal(delayed.reviewCount,1);assert.ok(delayed.items[0].review.includes('OB_RETURN_AFTER_APPROVED_END_REVIEW'));
});
test('fully recorded DTR and valid overnight authorization are informational, not missing times',()=>{
 const result=review({gate:[gate('teacher1','TIME_IN','07:30'),gate('teacher1','TIME_OUT','12:00'),gate('teacher1','TIME_IN','13:00'),gate('teacher1','TIME_OUT','17:00')],
  dtr:[dtr('teacher1','AM_IN','07:30'),dtr('teacher1','AM_OUT','12:00'),dtr('teacher1','PM_IN','13:00'),dtr('teacher1','PM_OUT','17:00')],
  ob:[{staffUserId:'teacher1',start:'00:00',end:'00:02',crossDay:true,completionStatus:'VERIFIED'}]});
 assert.equal(result.reviewCount,0);assert.equal(result.pendingCount,0);
 assert.equal(result.infoCount,1);assert.equal(result.items[0].obFollowUp[0].completionStatus,'VERIFIED');
});

test('an offline-only employee appears with the exact observation until reviewed',()=>{
 const result=review({offline:[{staffUserId:'teacher1',eventId:'observation',reason:'Clock requires review'}]});
 assert.equal(result.reviewCount,1);
 assert.equal(result.items[0].offlineObservations[0].eventId,'observation');
 assert.equal(result.items[0].dtrCount,0);
 assert.equal(review({offline:[]}).reviewCount,0);
});
