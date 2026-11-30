'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {prepareCloudEvent,cloudMetadata,sameCloudEvent,replayResult}=require('../cloud-attendance-replay');
const school='11111111-1111-4111-8111-111111111111';
const period='22222222-2222-4222-8222-222222222222';
const capture=()=>({eventId:crypto.randomUUID(),studentId:'S1',eventType:'TIME_IN',attendanceScope:'CLASS',
  occurredAt:'2026-11-16T00:00:00.000Z',schoolDate:'2026-11-16',late:false,
  student:{studentId:'S1',fullName:'Synthetic historical name',gradeLevel:'8',section:'A'},
  period:{periodName:'Period 1',subjectName:'English',startTime:'08:00',endTime:'09:00',graceMinutes:10},
  metadata:{source:'class-scan',deviceId:'offline-tablet',evidence:{photo:true,sequence:1}}});
function recorded(event=capture(),legacy=false){
  const prepared=prepareCloudEvent(event,school,'SCHOOL001');
  const metadata=cloudMetadata(prepared,event.attendanceScope==='CLASS'?period:null);
  if(legacy)delete metadata._attendigoCloudReceipt;
  return {event_id:event.eventId,school_id:school,student_id:'S1',attendance_scope:event.attendanceScope,
    period_id:event.attendanceScope==='CLASS'?period:null,event_type:event.eventType,
    occurred_at_device:new Date(event.occurredAt),school_date:'2026-11-16',late:false,
    device_id:'CLOUD-SCHOOL001',recorded_by_user_id:null,sync_status:'ACCEPTED',metadata,
    period_name:'Period 1',subject_name:'English',period_grade_level:'8',period_section:'A',
    period_start_time:'08:00:00',period_end_time:'09:00:00'};
}

test('cloud fingerprints cover all capture fields while canonical JSON key order remains replayable',()=>{
  const event=capture(),row=recorded(event);
  const reordered=Object.fromEntries(Object.entries(event).reverse());
  reordered.metadata={evidence:{sequence:1,photo:true},deviceId:'offline-tablet',source:'class-scan'};
  assert.ok(sameCloudEvent(row,prepareCloudEvent(reordered,school,'school001'),school));
  for(const mutation of [
    {student:{...event.student,fullName:'New name'}},
    {student:{...event.student,gradeLevel:'9'}},
    {period:{...event.period,graceMinutes:11}},
    {metadata:{...event.metadata,evidence:{photo:false,sequence:1}}},
    {extraCaptureField:'changed'}
  ])assert.equal(sameCloudEvent(row,prepareCloudEvent({...event,...mutation},school,'SCHOOL001'),school),false);
  assert.ok(sameCloudEvent({...row,period_name:'Renamed after capture'},prepareCloudEvent(event,school,'SCHOOL001'),school),
    'A recorded exact fingerprint must not be reconstructed from mutable master data');
});

test('forwarded metadata cannot choose a cloud receipt or overwrite its school identity',()=>{
  const event=capture(),row=recorded(event);
  const forged={...event,student:{...event.student,fullName:'Forged snapshot'},metadata:{...event.metadata,
    cloudSynced:true,sourceSchoolCode:'OTHER',_attendigoCloudReceipt:row.metadata._attendigoCloudReceipt}};
  const prepared=prepareCloudEvent(forged,school,'SCHOOL001');
  assert.equal(sameCloudEvent(row,prepared,school),false);
  assert.equal(cloudMetadata(prepared,period).sourceSchoolCode,'SCHOOL001');
  assert.notEqual(cloudMetadata(prepared,period)._attendigoCloudReceipt.sha256,row.metadata._attendigoCloudReceipt.sha256);
  assert.equal(prepared.event.metadata._attendigoCloudReceipt,undefined);
});

test('a fingerprint never bypasses comparison with the stored capture and source fields',()=>{
  const event=capture(),prepared=prepareCloudEvent(event,school,'SCHOOL001'),row=recorded(event);
  for(const mutation of [
    {event_id:crypto.randomUUID()},{school_id:crypto.randomUUID()},{student_id:'S2'},
    {attendance_scope:'ADVISORY'},{period_id:crypto.randomUUID()},{period_id:null},
    {event_type:'TIME_OUT'},{occurred_at_device:new Date('2026-11-16T00:00:00.001Z')},
    {school_date:'2026-11-17'},{late:true},{sync_status:'REJECTED'},
    {device_id:'changed'},{recorded_by_user_id:crypto.randomUUID()},
    {metadata:{...row.metadata,sourceSchoolCode:'OTHER'}},
    {metadata:{...row.metadata,cloudSynced:false}},
    {metadata:{...row.metadata,source:'changed'}}
  ])assert.equal(sameCloudEvent({...row,...mutation},prepared,school),false,JSON.stringify(mutation));
});

test('historical cloud retries compare every retained field without inventing missing learner snapshots',()=>{
  const event=capture(),row=recorded(event,true);
  const prepared=prepareCloudEvent(event,school,'SCHOOL001');
  assert.ok(sameCloudEvent(row,prepared,school));
  assert.equal(row.metadata._attendigoCloudReceipt,undefined);
  for(const mutation of [
    {period_name:'Period 2'},{subject_name:'Mathematics'},{period_grade_level:'9'},
    {period_section:'B'},{period_start_time:'08:01:00'},{period_end_time:'09:01:00'},
    {metadata:{...row.metadata,source:'changed'}}
  ])assert.equal(sameCloudEvent({...row,...mutation},prepared,school),false,JSON.stringify(mutation));
  const nameChanged={...event,student:{...event.student,fullName:'Not retained on the historical event'}};
  assert.ok(sameCloudEvent(row,prepareCloudEvent(nameChanged,school,'SCHOOL001'),school),
    'Old fullName snapshots were not stored and cannot truthfully be compared');
  const gate={...event,attendanceScope:'SCHOOL',period:null};
  const oldGate=recorded(gate,true);
  assert.ok(sameCloudEvent(oldGate,prepareCloudEvent(gate,school,'SCHOOL001'),school));
  assert.ok(sameCloudEvent(oldGate,prepareCloudEvent({...gate,student:{...gate.student,gradeLevel:'9'}},school,'SCHOOL001'),school),
    'Old non-class grade snapshots were not stored; current master data must not manufacture them');
});

test('invalid cloud event identities, dates and descriptors are isolated before database casts',()=>{
  const event=capture();
  const cases=[null,[],{...event,eventId:'invalid'},{...event,schoolDate:'2026-02-30'},
    {...event,occurredAt:'invalid'},{...event,studentId:'different'},
    {...event,student:{...event.student,studentId:''}},
    {...event,period:{...event.period,startTime:'25:00'}},
    {...event,period:{...event.period,endTime:'09:99'}},{...event,period:null},
    {...event,metadata:[]},{...event,late:'true'},
    {...event,metadata:{data:'x'.repeat(262144)}}];
  for(const input of cases)assert.ok(prepareCloudEvent(input,school,'SCHOOL001').error);
  let nested={};for(let n=0;n<40;n++)nested={nested};
  assert.ok(prepareCloudEvent({...event,metadata:nested},school,'SCHOOL001').error);
});

test('durable cloud duplicates replay their original duplicate target',()=>{
  const original=crypto.randomUUID(),duplicate=crypto.randomUUID();
  assert.deepEqual(replayResult({sync_status:'DUPLICATE',duplicate_of:original},duplicate),
    {eventId:duplicate,status:'DUPLICATE',duplicateOf:original});
  assert.deepEqual(replayResult({sync_status:'ACCEPTED'},original),{eventId:original,status:'ALREADY_SYNCED'});
});

test('cloud preparation identifies future and mismatched Manila dates without losing an existing replay identity',()=>{
  const event=capture();
  assert.equal(prepareCloudEvent(event,school,'SCHOOL001').timeIssue,null);
  const mismatch=prepareCloudEvent({...event,schoolDate:'2026-11-17'},school,'SCHOOL001');
  assert.match(mismatch.timeIssue,/Asia\/Manila/);assert.ok(mismatch.fingerprint);
  const future=new Date(Date.now()+10*60*1000);
  const schoolDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(future);
  const prepared=prepareCloudEvent({...event,occurredAt:future.toISOString(),schoolDate},school,'SCHOOL001');
  assert.match(prepared.timeIssue,/future/);assert.ok(prepared.fingerprint);
});
