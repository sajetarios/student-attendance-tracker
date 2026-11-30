'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { prepareSubmission, submissionMetadata, sameSubmission, lockSubmissionBatch } = require('../attendance-event-replay');
const { schoolDateKey } = require('../attendance-write-integrity');

const auth = { type:'SCHOOL_USER', role:'TEACHER', schoolId:randomUUID(), userId:randomUUID(), teacherDesignations:['SUBJECT_TEACHER'] };
const capture = () => ({ eventId:randomUUID(), studentId:'SYNTHETIC-1', attendanceScope:'CLASS', periodId:randomUUID(), eventType:'TIME_IN', occurredAt:'2026-11-23T00:00:00.123Z', schoolDate:'2026-11-23', deviceId:'synthetic-device', metadata:{source:'QR',nested:{a:1,b:2}} });
function stored(prepared, status = 'ACCEPTED') {
  const {event} = prepared;
  return {school_id:auth.schoolId,student_id:event.studentId,attendance_scope:event.attendanceScope,
    period_id:event.periodId,event_type:event.eventType,occurred_at_device:new Date(event.occurredAt),
    school_date:event.schoolDate,device_id:prepared.rawDeviceId,recorded_by_user_id:prepared.actorUserId,
    sync_status:status,metadata:submissionMetadata(prepared)};
}

test('replay binds every capture field, actor and device; JSON key order is immaterial', () => {
  const input = capture(), prepared = prepareSubmission(input, auth), row = stored(prepared);
  assert.equal(sameSubmission(row, prepareSubmission({...input,metadata:{nested:{b:2,a:1},source:'QR'}},auth),auth.schoolId),true);
  for (const change of [{studentId:'SYNTHETIC-2'},{periodId:randomUUID()},{eventType:'TIME_OUT'},
    {occurredAt:'2026-11-23T00:00:00.124Z'},{schoolDate:'2026-11-24',occurredAt:'2026-11-24T00:00:00.123Z'},
    {deviceId:'other-device'},{metadata:{source:'QR',nested:{a:9,b:2}}}]) {
    assert.equal(sameSubmission(row,prepareSubmission({...input,...change},auth),auth.schoolId),false);
  }
  assert.equal(sameSubmission(row,prepareSubmission(input,{...auth,userId:randomUUID()}),auth.schoolId),false);
  assert.equal(sameSubmission(row,prepared,randomUUID()),false);
});

test('historical rows compare retained fields and preserve duplicate identity', () => {
  const input=capture(),prepared=prepareSubmission(input,auth),row=stored(prepared,'DUPLICATE');
  row.metadata=input.metadata;
  assert.equal(sameSubmission(row,prepared,auth.schoolId),true);
  assert.equal(sameSubmission({...row,event_type:'TIME_OUT'},prepared,auth.schoolId),false);
  assert.equal(sameSubmission({...row,sync_status:'REJECTED'},prepared,auth.schoolId),false);
});

test('AUTO retries bind the original request while retaining the server selected movement and clock', () => {
  const gate={...auth,role:'GATE_KEEPER'},input={eventId:randomUUID(),studentId:'SYNTHETIC-1',attendanceScope:'SCHOOL',eventType:'AUTO',deviceId:'gate',metadata:{photoVerified:true}};
  const prepared=prepareSubmission(input,gate);
  Object.assign(prepared.event,{eventType:'TIME_IN',occurredAt:'2026-11-23T00:00:00.000Z',schoolDate:'2026-11-23'});
  const row=stored(prepared);
  assert.equal(sameSubmission(row,prepareSubmission(input,gate),auth.schoolId),true);
  assert.equal(sameSubmission(row,prepareSubmission({...input,deviceId:'another-gate'},gate),auth.schoolId),false);
  row.metadata=input.metadata;
  assert.equal(sameSubmission(row,prepareSubmission(input,gate),auth.schoolId),true,'pre-fingerprint server-timed gate retry');
  assert.equal(input.eventType,'AUTO','caller capture stays unchanged');
});

test('capture validation distinguishes malformed fields, clock conflicts and unsafe metadata', () => {
  const input=capture();
  for(const change of [{eventId:'not-a-uuid'},{periodId:'invalid'},{studentId:''},
    {schoolDate:'2026-02-30'},{schoolDate:'2026-11-22'},{occurredAt:'invalid'},
    {metadata:{large:'x'.repeat(65537)}}]) {
      const prepared=prepareSubmission({...input,...change},auth);
      assert.ok(prepared.error||prepared.timeIssue);
    }
  assert.throws(()=>schoolDateKey('2026-02-30'));
  assert.equal(schoolDateKey(new Date('2026-11-23T00:00:00Z')),'2026-11-23');
  assert.equal(schoolDateKey(require('pg').types.getTypeParser(1082)('2026-12-01')),'2026-12-01',
    'PostgreSQL DATE preserves its calendar date when the host timezone is east of UTC');
  assert.equal(prepareSubmission({...input,occurredAt:'2026-11-23T08:00:00.123+08:00'},auth).fingerprint,
    prepareSubmission(input,auth).fingerprint);
  const future=new Date(Date.now()+86400000);
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(future);
  assert.match(prepareSubmission({...input,occurredAt:future.toISOString(),schoolDate:date},auth).timeIssue,/future/);
});

test('reversed overlapping batches use one deterministic event/class/learner lock order', async () => {
  const a=capture(),b={...capture(),studentId:'SYNTHETIC-2'};
  const record=async list=>{const calls=[];await lockSubmissionBatch({query:async(_sql,args)=>calls.push(args)},auth.schoolId,list.map(v=>prepareSubmission(v,auth)),auth);return calls;};
  assert.deepEqual(await record([a,b,a]),await record([b,a]));
  const calls=await record([a,b]);
  assert.equal(calls.filter(args=>args[0]==='ATTENDANCE_EVENT').length,2);
  assert.ok(calls.slice(-2).every(args=>args[1].startsWith('LEARNER_DAY:')));
});
