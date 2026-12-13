'use strict';
// System-integrity regression suite: deterministic, pure-function checks for
// the DTR / OB / Leave / Memorandum / Offline policy decisions that must never
// silently regress. Runs under `npm test` (node --test tests/*.test.js).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chooseSafeAutoSlot}=require('../staff-gate-dtr-auto');
const {buildObDtrRemarks}=require('../ob-dtr-remarks');
const {summarizeForm48,validHours}=require('../form48-calculations');
const {dutySlotWithinSession}=require('../staff-leave-sessions');
const policy=require('../staff-leave-policy');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');

const HOURS={AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'};
const settings={workdays:[1,2,3,4,5],regularHours:HOURS,saturdayHours:null};
const mv=(id,eventType,time)=>({eventId:id,eventType,time});

// ---------------------------------------------------------------- DTR
test('DTR: regular four-slot day maps each verified gate movement to exactly one slot',()=>{
 const seq=[mv('a','TIME_IN','07:20'),mv('b','TIME_OUT','12:02'),mv('c','TIME_IN','12:55'),mv('d','TIME_OUT','17:05')];
 const expected=['AM_IN','AM_OUT','PM_IN','PM_OUT'];
 const slots={};
 seq.forEach((m,i)=>{
  const r=chooseSafeAutoSlot({movements:seq.slice(0,i+1),existingSlots:{...slots},hours:HOURS,gateEventId:m.eventId});
  assert.equal(r.status,'MATCHED',JSON.stringify(r));
  assert.equal(r.slot,expected[i]);
  slots[r.slot]=m.time;
 });
});

test('DTR: a first scan that is not a Time In, out-of-order or excess scans fail closed to review',()=>{
 assert.equal(chooseSafeAutoSlot({movements:[mv('x','TIME_OUT','07:00')],hours:HOURS,gateEventId:'x'}).status,'REVIEW_REQUIRED');
 assert.equal(chooseSafeAutoSlot({movements:[],hours:HOURS,gateEventId:'x'}).status,'REVIEW_REQUIRED');
 const five=['TIME_IN','TIME_OUT','TIME_IN','TIME_OUT','TIME_IN'].map((t,i)=>mv(String(i),t,'0'+(7+i)+':00'));
 assert.equal(chooseSafeAutoSlot({movements:five,hours:HOURS,gateEventId:'4'}).reason,'UNUSUAL_GATE_SEQUENCE');
 // A delayed/stale event that is not the latest movement is never auto-assigned.
 const two=[mv('a','TIME_IN','07:20'),mv('b','TIME_OUT','12:00')];
 assert.equal(chooseSafeAutoSlot({movements:two,hours:HOURS,gateEventId:'a'}).reason,'GATE_EVENT_NOT_LATEST');
});

test('DTR: duplicate scan of an already-verified slot is never overwritten',()=>{
 const r=chooseSafeAutoSlot({movements:[mv('a','TIME_IN','07:20')],existingSlots:{AM_IN:'07:20'},hours:HOURS,gateEventId:'a'});
 assert.equal(r.status,'REVIEW_REQUIRED');
});

test('DTR: half-day leave never auto-fills the leave session; AM leave allows PM arrival only',()=>{
 const pmArrival=[mv('p','TIME_IN','12:55')];
 const am=chooseSafeAutoSlot({movements:pmArrival,hours:HOURS,gateEventId:'p',halfDayLeaveSession:'AM'});
 assert.ok(am.status==='MATCHED'?am.slot==='PM_IN':true,JSON.stringify(am));
 const pm=chooseSafeAutoSlot({movements:[mv('a','TIME_IN','07:20'),mv('b','TIME_OUT','12:01'),mv('c','TIME_IN','12:58')],
  existingSlots:{AM_IN:'07:20',AM_OUT:'12:01'},hours:HOURS,gateEventId:'c',halfDayLeaveSession:'PM'});
 assert.equal(pm.status,'REVIEW_REQUIRED');
 assert.equal(dutySlotWithinSession({slot:'AM_IN',time:'07:30',leaveSession:'AM',leaveStart:'07:30',leaveEnd:'12:00',dutyStart:'13:00',dutyEnd:'17:00'}),false);
 assert.equal(dutySlotWithinSession({slot:'PM_IN',time:'12:50',leaveSession:'AM',leaveStart:'07:30',leaveEnd:'12:00',dutyStart:'13:00',dutyEnd:'17:00'}),true);
 assert.equal(dutySlotWithinSession({slot:'PM_OUT',time:'17:00',leaveSession:'PM',leaveStart:'13:00',leaveEnd:'17:00',dutyStart:'07:30',dutyEnd:'12:00'}),false);
});

test('DTR: Form 48 approved leave days are excused, never fabricated punches, and missing punches are not approved absences',()=>{
 const r=summarizeForm48({month:'2026-11',today:'2026-11-30',settings,
  approvedLeaves:[{from:'2026-11-23',to:'2026-11-24',leaveType:'SICK',creditAccount:'NONE',approvalReference:'REF-1'}],
  records:[{date:'2026-11-25',slots:{AM_IN:'07:45',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'16:30'}}]});
 const by=d=>r.assessments.find(a=>a.date===d);
 assert.equal(by('2026-11-23').status,'APPROVED_LEAVE');
 assert.equal(by('2026-11-24').status,'APPROVED_LEAVE');
 assert.equal(by('2026-11-22').status==='APPROVED_LEAVE',false,'Sunday is not counted as leave');
 assert.ok(r.summary?r.summary.tardyMinutes>=15:r.tardyMinutes>=15);
 const day=by('2026-11-26');
 assert.notEqual(day.status,'APPROVED_LEAVE');
});

test('DTR: invalid / non-chronological prescribed hours are rejected',()=>{
 assert.equal(validHours(HOURS),true);
 assert.equal(validHours({AM_IN:'12:00',AM_OUT:'07:30',PM_IN:'13:00',PM_OUT:'17:00'}),false);
 assert.equal(validHours({AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00'}),false);
});

// ---------------------------------------------------------------- OB
const OB={requestId:'ob1',startsAt:'2026-11-24T13:00:00+08:00',endsAt:'2026-11-24T15:00:00+08:00',purpose:'Division meeting',destination:'SDO'};

test('OB: next-day Time In is a separate entry and is never treated as previous-day Time Out',()=>{
 const gate=[
  {schoolDate:'2026-11-24',eventType:'TIME_IN',occurredAt:'2026-11-24T07:20:00+08:00'},
  {schoolDate:'2026-11-24',eventType:'TIME_OUT',occurredAt:'2026-11-24T13:02:00+08:00'},
  {schoolDate:'2026-11-25',eventType:'TIME_IN',occurredAt:'2026-11-25T07:18:00+08:00'}];
 const [r]=buildObDtrRemarks('2026-11-24',[OB],gate,Date.parse('2026-11-25T09:00:00+08:00'));
 assert.equal(r.exception,'OB_NO_SAME_DAY_RETURN_REVIEW');
 assert.equal(r.nextDayGateEntry,'2026-11-25T07:18:00+08:00');
 assert.match(r.exceptionRemark,/separate gate entry/);
 assert.equal('actualGateReturn' in r,false);
});

test('OB: unverified return after approved end is flagged for review, not auto-approved',()=>{
 const gate=[{schoolDate:'2026-11-24',eventType:'TIME_OUT',occurredAt:'2026-11-24T13:00:00+08:00'},
  {schoolDate:'2026-11-24',eventType:'TIME_IN',occurredAt:'2026-11-24T16:10:00+08:00'}];
 const [r]=buildObDtrRemarks('2026-11-24',[OB],gate,Date.parse('2026-11-24T18:00:00+08:00'));
 assert.equal(r.exception,'RETURN_AFTER_APPROVED_END_REVIEW');
 assert.match(r.exceptionRemark,/1h 10m after OB end/);
 assert.match(r.remark,/^Approved OB 13:00–15:00 · OB exit 13:00 · OB return 16:10$/);
 assert.equal(r.actualGateExit,gate[0].occurredAt);
 assert.equal(r.actualGateReturn,gate[1].occurredAt);
 assert.equal(r.slot,undefined);
});

test('OB: verified completion is labeled, pending completion is never an official DTR punch',()=>{
 const [v]=buildObDtrRemarks('2026-11-24',[{...OB,completionStatus:'VERIFIED',completionAt:'2026-11-24T16:00:00+08:00'}],[],Date.parse('2026-11-25'));
 assert.match(v.remark,/Verified OB completion 2026-11-24 16:00/);
 const [p]=buildObDtrRemarks('2026-11-24',[{...OB,completionStatus:'PENDING_REVIEW'}],[],Date.parse('2026-11-25'));
 assert.equal(p.exception,'OB_COMPLETION_REVIEW');
 assert.match(p.exceptionRemark,/not an official DTR punch/);
});

test('OB: multi-day OB spans dates and Manila midnight boundaries are respected',()=>{
 const multi={...OB,startsAt:'2026-11-24T08:00:00+08:00',endsAt:'2026-11-26T17:00:00+08:00'};
 for(const d of ['2026-11-24','2026-11-25','2026-11-26'])
  assert.match(buildObDtrRemarks(d,[multi],[],Date.parse('2026-11-27'))[0].remark,/spans reporting date/);
 assert.equal(buildObDtrRemarks('2026-11-23',[multi]).length,0);
 assert.equal(buildObDtrRemarks('2026-11-27',[multi]).length,0);
 // 23:30 UTC on 11-23 is 07:30 Manila on 11-24.
 const utcEdge={...OB,startsAt:'2026-11-23T23:30:00Z',endsAt:'2026-11-24T01:00:00Z'};
 assert.equal(buildObDtrRemarks('2026-11-23',[utcEdge]).length,0);
 assert.equal(buildObDtrRemarks('2026-11-24',[utcEdge]).length,1);
 assert.deepEqual(buildObDtrRemarks('not-a-date',[OB]),[]);
});

// ---------------------------------------------------------------- Leave workflow
test('Leave: Teacher → Department Head → Principal; Head decline cannot reach Principal',()=>{
 const req={staff_user_id:'t1',department_id:'d1',requester_role:'TEACHER',status:'PENDING_HEAD'};
 assert.equal(policy.nextStatus('TEACHER',true),'PENDING_HEAD');
 assert.equal(policy.nextStatus('TEACHER',false),'PENDING_HEAD');
 assert.equal(policy.allowReviewer('DEPARTMENT_HEAD','h1','d1',req,'HEAD'),true);
 assert.equal(policy.allowReviewer('DEPARTMENT_HEAD','h2','d2',req,'HEAD'),false,'cross-department head blocked');
 assert.equal(policy.allowReviewer('PRINCIPAL','p1',null,req,'EXTERNAL'),false,'Principal cannot skip Head recommendation');
 assert.equal(policy.allowReviewer('PRINCIPAL','p1',null,{...req,status:'DECLINED_HEAD'},'EXTERNAL'),false);
 assert.equal(policy.allowReviewer('PRINCIPAL','p1',null,{...req,status:'REJECTED'},'EXTERNAL'),false);
 assert.equal(policy.allowReviewer('PRINCIPAL','p1',null,{...req,status:'PENDING_ADMIN',head_user_id:'h1',head_decided_at:'2026-11-29'},'EXTERNAL'),true);
 assert.equal(policy.allowReviewer('SCHOOL_ADMIN','a1',null,{...req,status:'PENDING_ADMIN'},'ADMIN'),false);
});

test('Leave: self-approval is impossible at every stage, including the Principal own leave',()=>{
 const own={staff_user_id:'p1',department_id:null,requester_role:'PRINCIPAL',status:'PENDING_EXTERNAL'};
 for(const action of ['HEAD','EXTERNAL','REVISION','ADMIN'])
  assert.equal(policy.allowReviewer('PRINCIPAL','p1',null,own,action),false,action);
 assert.equal(policy.allowReviewer('SCHOOL_ADMIN','a1',null,own,'EXTERNAL'),true);
});

test('Leave: half-day is single-date only; date spans and days are bounded',()=>{
 const base={leaveType:'SICK',creditAccount:'NONE',startDate:'2026-11-24',endDate:'2026-11-24',reason:'Fever'};
 assert.equal(policy.parseRequest({...base,leaveSession:'AM'}).leaveSession,'AM');
 assert.equal(policy.parseRequest({...base,endDate:'2026-11-25',leaveSession:'PM'}),null);
 assert.equal(policy.parseRequest({...base,leaveType:'MATERNITY',leaveSession:'AM'}),null);
 assert.equal(policy.parseRequest({...base,endDate:'2026-11-23'}),null,'end before start');
 assert.equal(policy.parseRequest({...base,startDate:'2026-02-30',endDate:'2026-02-30'}),null);
 assert.equal(policy.dateSpan('2026-11-27','2026-12-01'),5,'weekend-spanning calendar span');
 assert.equal(policy.positiveDays(0.5),0.5);
 assert.equal(policy.positiveDays(0),null);
});

test('Leave: Attendigo is not an HRMS — credit writes retired with 410 and no balance gate on approval',()=>{
 const routes=read('staff-leave-routes.js');
 assert.match(routes,/res\.status\(410\)/);
 assert.doesNotMatch(routes,/INSUFFICIENT_(LEAVE_)?CREDITS?/);
 assert.doesNotMatch(routes,/INSERT INTO staff_leave_credit_entries[^;]*DEDUCT/i);
 assert.doesNotMatch(read('public/staff-leave-ui.js'),/renderCredits/);
});

// ---------------------------------------------------------------- Memo / scheduling separation
test('Memoranda: only staff-audience SCHEDULE_NOTICE memos with explicit dtr_hours change personnel DTR hours',()=>{
 for(const f of ['staff-gate-dtr-auto.js','staff-leave-sessions.js']){
  const src=read(f);
  assert.match(src,/dtr_hours IS NOT NULL/,f);
  assert.match(src,/audience IN \('ALL_USERS','SCHOOL_STAFF'\)/,f);
  assert.match(src,/category='SCHEDULE_NOTICE'/,f);
 }
 // Conflicting personnel memos fail closed rather than choosing one silently.
 assert.match(read('staff-gate-dtr-auto.js'),/evaluateGateSchedule\(schedule,weekday,calendar.rows,dtrMemos.rows\)/);
 const decision=require('../staff-attendance-schedule').evaluateGateSchedule({workdays:[1]},1,[],[{hours:{}},{hours:{}}]);
 assert.equal(decision.reason,'CONFLICTING_DTR_MEMORANDA');
});

// ---------------------------------------------------------------- Offline / migrations
test('Offline: bounded clock skew, versioned service worker and advisory-locked migrations are in place',()=>{
 assert.match(read('public/offline-authorization-store.js'),/MAX_CLOCK_SKEW_MS\s*=\s*10\s*\*\s*60\s*\*\s*1000/);
 require('./support/asset-contract').assertCacheRevisionAtLeast(read('public/sw.js'),512);
 assert.doesNotMatch(read('public/gate-offline.js'),/attendigo-v486-unified-offline-first/);
 const migrate=read('scripts/migrate.js');
 assert.match(migrate,/MIGRATION_ADVISORY_LOCK_KEY\s*=\s*742081619/);
 assert.match(migrate,/pg_advisory_lock\(\$1\)', \[MIGRATION_ADVISORY_LOCK_KEY\]/);
 assert.match(migrate,/103_system_integrity_rls_and_guards\.sql/);
 const m103=read('migrations/103_system_integrity_rls_and_guards.sql');
 assert.match(m103,/ENABLE ROW LEVEL SECURITY/i);
 assert.match(m103,/OFFICIAL_BUSINESS/);
 assert.doesNotMatch(m103,/DROP TABLE/i,'legacy data must be preserved');
});
