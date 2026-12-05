'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildObDtrRemarks}=require('../ob-dtr-remarks');
const date='2026-11-19';
const ob={requestId:'ob1',purpose:'Seminar',destination:'Training venue',startsAt:'2026-11-19T09:00:00+08:00',endsAt:'2026-11-19T17:00:00+08:00'};
test('approved OB produces DTR remark without generating a slot',()=>{
 const result=buildObDtrRemarks(date,[ob],[]);
 assert.equal(result.length,1);assert.match(result[0].remark,/09:00.*17:00/);
 assert.equal(result[0].actualGateReturn,undefined);
 assert.equal(result[0].slot,undefined);
});
test('6 PM return is a review exception, not automatic overtime or departure',()=>{
 const result=buildObDtrRemarks(date,[ob],[{schoolDate:date,eventType:'TIME_OUT',occurredAt:ob.startsAt},{schoolDate:date,eventType:'TIME_IN',occurredAt:'2026-11-19T18:00:00+08:00'}]);
 assert.equal(result[0].exception,'RETURN_AFTER_APPROVED_END_REVIEW');
 assert.equal(result[0].exceptionRemark,'Gate re-entry 18:00 (1h 00m after OB end).');
 assert.equal(result[0].slot,undefined);
});
test('gate exits and unrelated days do not create return remarks',()=>{
 const events=[{schoolDate:date,eventType:'TIME_OUT',occurredAt:'2026-11-19T18:00:00+08:00'}];
 assert.equal(buildObDtrRemarks(date,[ob],events)[0].exception,undefined);
 assert.equal(buildObDtrRemarks('2026-11-20',[ob],events).length,0);
});
test('unapproved OB is never supplied to the formatter by report query',()=>{
 assert.deepEqual(buildObDtrRemarks(date,[],[]),[]);
});

test('very late OB gate re-entry has a short, exact delay without suggesting overtime',()=>{
 const sample={requestId:'ob2',startsAt:'2026-11-18T00:39:00+08:00',endsAt:'2026-11-18T02:39:00+08:00'};
 const result=buildObDtrRemarks('2026-11-18',[sample],[{schoolDate:'2026-11-18',eventType:'TIME_OUT',occurredAt:sample.startsAt},{
  schoolDate:'2026-11-18',eventType:'TIME_IN',occurredAt:'2026-11-18T15:46:00+08:00'
 }]);
 assert.match(result[0].remark,/^Approved OB 00:39–02:39.*OB exit 00:39.*OB return 15:46/);
 assert.equal(result[0].exceptionRemark,'Gate re-entry 15:46 (13h 07m after OB end).');
 assert.equal(result[0].exception,'RETURN_AFTER_APPROVED_END_REVIEW');
 assert.equal(result[0].slot,undefined);
 assert.doesNotMatch(result[0].exceptionRemark,/overtime|undertime|completed business/i);
});
test('sub-hour delayed return states minutes only',()=>{
 const result=buildObDtrRemarks(date,[ob],[{schoolDate:date,eventType:'TIME_OUT',occurredAt:ob.startsAt},{
  schoolDate:date,eventType:'TIME_IN',occurredAt:'2026-11-19T17:25:00+08:00'
 }]);
 assert.equal(result[0].exceptionRemark,'Gate re-entry 17:25 (25m after OB end).');
});


test('next morning entry is evidence for separate attendance, never prior PM_OUT',()=>{
 const request={requestId:'overnight',startsAt:'2026-11-25T16:26:00+08:00',endsAt:'2026-11-25T17:26:00+08:00'};
 const gate=[{schoolDate:'2026-11-25',eventType:'TIME_OUT',occurredAt:'2026-11-25T16:26:00+08:00'},
 {schoolDate:'2026-11-26',eventType:'TIME_IN',occurredAt:'2026-11-26T07:45:00+08:00'}];
 const now=Date.parse('2026-11-26T08:00:00+08:00');
 const prior=buildObDtrRemarks('2026-11-25',[request],gate,now)[0];
 assert.equal(prior.exception,'OB_NO_SAME_DAY_RETURN_REVIEW');
 assert.match(prior.exceptionRemark,/separate gate entry/);
 assert.equal(prior.actualGateReturn,undefined);assert.equal(prior.slot,undefined);
 assert.equal(prior.nextDayGateEntry,gate[1].occurredAt);
 assert.deepEqual(buildObDtrRemarks('2026-11-26',[request],gate,now),[]);
 assert.equal(buildObDtrRemarks('2026-11-25',[request],gate.slice(0,1),now)[0].exception,'OB_NO_SAME_DAY_RETURN_REVIEW');
 assert.equal(buildObDtrRemarks('2026-11-25',[request],gate.slice(0,1),Date.parse('2026-11-25T17:00:00+08:00'))[0].exception,undefined);
 assert.equal(buildObDtrRemarks('2026-11-25',[request],gate.slice(1),now)[0].exception,undefined);
});


test('verified completion replaces unresolved review without inventing DTR punches; pending completion does not extend coverage',()=>{
 const sample={...ob,completionStatus:'VERIFIED',completionAt:'2026-11-20T00:30:00+08:00',coverageEndsAt:'2026-11-20T00:30:00+08:00'};
 const prior=buildObDtrRemarks(date,[sample],[])[0];
 assert.match(prior.remark,/Verified OB completion 2026-11-20 00:30/);
 assert.equal(prior.exception,undefined);assert.equal(prior.slot,undefined);
 assert.equal(buildObDtrRemarks('2026-11-20',[sample],[]).length,1);
 const pending={...sample,completionStatus:'PENDING_PRINCIPAL'};
 assert.equal(buildObDtrRemarks(date,[pending],[])[0].exception,'OB_COMPLETION_REVIEW');
 assert.equal(buildObDtrRemarks('2026-11-20',[pending],[]).length,0);
});

test('verified in-window OB exit and early return are printed without a synthetic slot',()=>{
 const gate=[{schoolDate:date,eventType:'TIME_IN',occurredAt:date+'T07:00:00+08:00'},
  {schoolDate:date,eventType:'TIME_OUT',occurredAt:date+'T09:05:00+08:00'},
  {schoolDate:date,eventType:'TIME_IN',occurredAt:date+'T10:15:00+08:00'},
  {schoolDate:date,eventType:'TIME_OUT',occurredAt:date+'T17:10:00+08:00'}];
 const r=buildObDtrRemarks(date,[ob],gate)[0];
 assert.match(r.remark,/OB exit 09:05.*OB return 10:15/);
 assert.equal(r.actualGateExit,gate[1].occurredAt);
 assert.equal(r.actualGateReturn,gate[2].occurredAt);
 assert.equal(r.exception,undefined);assert.equal(r.slot,undefined);
});
test('a later unrelated arrival never replaces an observed in-window return',()=>{
 const gate=[{schoolDate:date,eventType:'TIME_OUT',occurredAt:date+'T09:05:00+08:00'},
  {schoolDate:date,eventType:'TIME_IN',occurredAt:date+'T10:15:00+08:00'},
  {schoolDate:date,eventType:'TIME_OUT',occurredAt:date+'T17:05:00+08:00'},
  {schoolDate:date,eventType:'TIME_IN',occurredAt:date+'T18:00:00+08:00'}];
 const r=buildObDtrRemarks(date,[ob],gate)[0];
 assert.equal(r.actualGateReturn,gate[1].occurredAt);
 assert.equal(r.exception,undefined);
});
test('two same-day authorizations pair each trip separately and unapproved requests are ignored',()=>{
 const a={...ob,endsAt:date+'T10:00:00+08:00'},b={...ob,requestId:'ob2',startsAt:date+'T13:00:00+08:00',endsAt:date+'T15:00:00+08:00'};
 const gate=['09:01','09:55','13:05','14:40'].map((time,i)=>({schoolDate:date,eventType:i%2?'TIME_IN':'TIME_OUT',occurredAt:date+'T'+time+':00+08:00'}));
 const rows=buildObDtrRemarks(date,[a,b],gate);
 assert.equal(rows[0].actualGateReturn,gate[1].occurredAt);
 assert.equal(rows[1].actualGateReturn,gate[3].occurredAt);
 assert.deepEqual(buildObDtrRemarks(date,[{...a,status:'PENDING_HEAD'}],gate),[]);
});
test('early departure is flagged and verified completion retains gate evidence',()=>{
 const gate=[{schoolDate:date,eventType:'TIME_OUT',occurredAt:date+'T08:50:00+08:00'},
  {schoolDate:date,eventType:'TIME_IN',occurredAt:date+'T16:45:00+08:00'}];
 assert.equal(buildObDtrRemarks(date,[ob],gate)[0].exception,'EARLY_OB_DEPARTURE_REVIEW');
 const verified={...ob,completionStatus:'VERIFIED',completionAt:date+'T16:45:00+08:00'};
 assert.match(buildObDtrRemarks(date,[verified],gate)[0].remark,/Verified OB completion.*OB exit 08:50.*OB return 16:45/);
});

test('gate scan distinguishes authorized OB exit and its matching return from regular arrival',()=>{
 const {describeObGateMovement}=require('../ob-dtr-remarks');
 const move=(eventType,time)=>({schoolDate:date,eventType,occurredAt:date+'T'+time+':00+08:00'});
 assert.equal(describeObGateMovement([ob],[],move('TIME_IN','09:05')),null);
 assert.equal(describeObGateMovement([ob],[],move('TIME_OUT','09:05')).movement,'OB_EXIT');
 assert.equal(describeObGateMovement([ob],[move('TIME_OUT','09:05')],move('TIME_IN','10:15')).movement,'OB_RETURN');
 assert.equal(describeObGateMovement([ob],[move('TIME_OUT','09:05')],move('TIME_IN','18:00')).reviewRequired,true);
 assert.equal(describeObGateMovement([{...ob,status:'PENDING_HEAD'}],[],move('TIME_OUT','09:05')),null);
});

test('an unmatched morning entry is not evidence of a late OB return',()=>{
 const d='2026-12-02';
 const overnight={requestId:'overnight',startsAt:'2026-12-01T22:02:00+08:00',endsAt:d+'T00:02:00+08:00'};
 const entry={schoolDate:d,eventType:'TIME_IN',occurredAt:d+'T07:02:00+08:00'};
 const r=buildObDtrRemarks(d,[overnight],[entry],Date.parse(d+'T07:14:00+08:00'))[0];
 assert.equal(r.actualGateReturn,undefined);assert.equal(r.exception,undefined);
 const priorExit={schoolDate:'2026-12-01',eventType:'TIME_OUT',occurredAt:overnight.startsAt};
 const paired=buildObDtrRemarks(d,[overnight],[priorExit,entry],Date.parse(d+'T07:14:00+08:00'))[0];
 assert.equal(paired.actualGateReturn,undefined);
 assert.notEqual(paired.exception,'RETURN_AFTER_APPROVED_END_REVIEW');
});
test('a verified cross-midnight return during approved hours remains an OB movement',()=>{
 const overnight={requestId:'overnight',startsAt:'2026-12-01T22:00:00+08:00',endsAt:'2026-12-02T01:00:00+08:00'};
 const gate=[{schoolDate:'2026-12-01',eventType:'TIME_OUT',occurredAt:overnight.startsAt},{schoolDate:'2026-12-02',eventType:'TIME_IN',occurredAt:'2026-12-02T00:30:00+08:00'}];
 const r=buildObDtrRemarks('2026-12-02',[overnight],gate)[0];
 assert.equal(r.actualGateReturn,gate[1].occurredAt);
});

test('December 2 delayed OB departure and early return are correctly paired, never DTR slots',()=>{
 const {describeObGateMovement,canConfirmMissingReturnExit}=require('../ob-dtr-remarks');
 const d='2026-12-02';
 const request={requestId:'morning-ob',startsAt:d+'T08:28:00+08:00',endsAt:d+'T10:28:00+08:00',status:'APPROVED'};
 const move=(eventType,time)=>({schoolDate:d,eventType,occurredAt:d+'T'+time+':00+08:00'});
 const history=[move('TIME_IN','07:02'),move('TIME_OUT','09:01')];
 const back=move('TIME_IN','09:29');
 assert.equal(canConfirmMissingReturnExit(history,[request]),false);
 assert.equal(canConfirmMissingReturnExit(history,[request,{...request,requestId:'overlap'}]),false);
 assert.equal(canConfirmMissingReturnExit(history,null),false);
 assert.equal(canConfirmMissingReturnExit(history,[]),true);
 assert.equal(canConfirmMissingReturnExit(history,[{...request,status:'PENDING_HEAD'}]),true);
 assert.equal(canConfirmMissingReturnExit(history,[{...request,startsAt:d+'T20:05:00+08:00',endsAt:d+'T22:21:00+08:00'}]),true);
 assert.equal(describeObGateMovement([request],history,back).movement,'OB_RETURN');
 const result=buildObDtrRemarks(d,[request],[...history,back],Date.parse(back.occurredAt))[0];
 assert.match(result.remark,/OB exit 09:01.*OB return 09:29/);
 assert.equal(result.actualGateReturn,back.occurredAt);
 assert.equal(result.exception,undefined);
 assert.equal(result.slot,undefined);
 const later=move('TIME_IN','11:30');
 assert.equal(describeObGateMovement([request],history,later).movement,'OB_RETURN');
 assert.equal(canConfirmMissingReturnExit(history,[request]),false);
});
test('consecutive OB exits retain raw evidence as a sequence anomaly, not a second trip or invented return',()=>{
 const {describeObGateMovement,pairObGateMovements}=require('../ob-dtr-remarks');
 const d='2026-12-02';
 const request={requestId:'morning-ob',startsAt:d+'T08:28:00+08:00',endsAt:d+'T10:28:00+08:00',status:'APPROVED'};
 const move=(eventType,time)=>({schoolDate:d,eventType,occurredAt:d+'T'+time+':00+08:00'});
 const history=[move('TIME_IN','07:02'),move('TIME_OUT','09:01')];
 const additional=move('TIME_OUT','09:29');
 const events=[...history,additional,move('TIME_IN','09:45')];
 const result=buildObDtrRemarks(d,[request],events,Date.parse(d+'T10:00:00+08:00'))[0];
 assert.equal(pairObGateMovements([request],events).get(request.requestId).length,1);
 assert.equal(result.exception,'OB_GATE_SEQUENCE_REVIEW');
 assert.match(result.exceptionRemark,/Additional exit 09:29/);
 assert.doesNotMatch(result.remark,/OB exit 09:29|OB return/);
 assert.equal(result.actualGateReturn,undefined);
 assert.equal(describeObGateMovement([request],history,additional),null);
 assert.equal(events[2].eventType,'TIME_OUT');
});
test('multiple correctly paired trips on one authorization remain supported',()=>{
 const d='2026-12-02';
 const request={requestId:'morning-ob',startsAt:d+'T08:28:00+08:00',endsAt:d+'T10:28:00+08:00'};
 const events=['09:01','09:29','09:45','10:05'].map((time,i)=>({schoolDate:d,eventType:i%2?'TIME_IN':'TIME_OUT',occurredAt:d+'T'+time+':00+08:00'}));
 const result=buildObDtrRemarks(d,[request],events,Date.parse(d+'T10:10:00+08:00'))[0];
 assert.equal(result.gateMovements.length,2);
 assert.match(result.remark,/OB exit 09:01.*OB return 09:29.*OB exit 09:45.*OB return 10:05/);
 assert.equal(result.exception,undefined);
});
