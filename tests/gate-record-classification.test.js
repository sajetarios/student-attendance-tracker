'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {classifyGateRecord,loadLeaveGateContext}=require('../gate-record-classification');
test('DTR label requires a committed slot and event id',()=>{
 assert.equal(classifyGateRecord({autoDtr:{status:'AUTO_RECORDED',slot:'AM_IN'}}).kind,'REVIEW_REQUIRED');
 assert.deepEqual(classifyGateRecord({autoDtr:{status:'AUTO_RECORDED',slot:'AM_IN',eventId:'dtr'}}),
 {gateStatus:'VERIFIED',dtrStatus:'VERIFIED',kind:'DTR_VERIFIED',slot:'AM_IN',dtrEventId:'dtr',reviewRequired:false});
});
test('OB exit and return are evidence remarks, never DTR punches',()=>{
 for(const movement of ['OB_EXIT','OB_RETURN']){
  const result=classifyGateRecord({obContext:{movement,reviewRequired:false}});
  assert.equal(result.kind,'OB_REMARK');assert.equal(result.dtrStatus,'NOT_RECORDED');
 }
});
test('official leave remark is distinct from legacy or pending leave',()=>{
 assert.equal(classifyGateRecord({leaveContext:{approved:true,session:'FULL'}}).kind,'LEAVE_REMARK');
 assert.equal(classifyGateRecord({leaveContext:{approved:false}}).kind,'REVIEW_REQUIRED');
 assert.equal(classifyGateRecord({leaveContext:{approved:true,session:'AM'},obContext:{movement:'OB_EXIT'}}).kind,'REVIEW_REQUIRED');
});
test('leave context reads only official active authorization and exact Manila session',async()=>{
 const input={schoolId:'school',staffUserId:'teacher',schoolDate:'2026-12-01',occurredAt:'2026-12-01T02:00:00Z'};
 const db={query:async(sql,args)=>{
  assert.match(sql,/staff_form48_approved_leaves/);assert.match(sql,/revoked_at IS NULL/);
  assert.match(sql,/Asia\/Manila/);assert.match(sql,/>=session_start/);assert.match(sql,/<session_end/);
  assert.deepEqual(args,['school','teacher','2026-12-01',input.occurredAt]);
  return {rows:[{session:'AM'}]};
 }};
 assert.deepEqual(await loadLeaveGateContext(db,input),{approved:true,session:'AM'});
 assert.equal(await loadLeaveGateContext({query:async()=>({rows:[{session:'AM'},{session:'FULL'}]})},input),null);
});
