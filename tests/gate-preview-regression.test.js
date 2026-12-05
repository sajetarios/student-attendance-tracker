'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {decideNextGateEvent} = require('../gate-event-decision');
const boundary = require('../gate-attendance-boundary');

const code = fs.readFileSync(require.resolve('../server.js'),'utf8');
const staffId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const badge='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const key='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function route(start,end) {
  const begin=code.indexOf(start), finish=code.indexOf(end,begin);
  assert.ok(begin>=0 && finish>begin,'Gate route markers must remain present');
  return code.slice(begin,finish);
}
function buildHandler(source,pool) {
  let handler;
  const app={post:(_path,...args)=>{handler=args.at(-1);}};
  vm.runInNewContext(source,{
    app,pool,authenticateSchoolClient:()=>{},requireSchoolRoles:()=>{},
    isUuid:value=>/^[a-f0-9]{8}-[a-f0-9-]{27,}$/.test(value),
    require:id=>id.includes('gate-event-decision')?{decideNextGateEvent}:
      id.includes('gate-attendance-boundary')?boundary:
      id.includes('staff-gate-dtr-auto')?{autoRecordVerifiedGateDtr:async()=>({status:'REVIEW_REQUIRED',reason:'SCHEDULE_UNAVAILABLE'})}:
      id==='node:crypto'?crypto:id.startsWith('./')?require('../'+id.slice(2)):require(id),
    ...require('../gate-record-classification'),
    Date,Intl,console
  });
  assert.equal(typeof handler,'function');
  return handler;
}
async function invoke(handler,body,role='GATE_KEEPER'){
  let status=200,result;
  const res={set(){return res;},status(n){status=n;return res;},json(v){result=v;return res;}};
  await handler({body,auth:{schoolId:staffId,userId:staffId,role}},res);
  return {status,result};
}
const previewSource=route("app.post('/api/gate/teacher-event-preview'","// Automatic staff gate punch");
const automaticSource=route("app.post('/api/gate/teacher-auto-event'","// Roster:");

async function preview(opts={}){
  const o={history:[],when:'2026-11-23T07:30:00+08:00',localTime:'07:30',closed:false,photo:true,...opts};
  const calls=[];
  const pool={query:async sql=>{
    calls.push(sql);
    if(sql.includes('FROM school_users'))return {rowCount:o.photo?1:0,rows:o.photo?[{user_id:staffId}]:[]};
    if(sql.includes('clock_timestamp() AS'))return {rows:[{now:o.when,schoolDate:'2026-11-23',localTime:o.localTime}]};
    if(sql.includes('FROM school_calendar_exceptions'))return {rows:o.closed?[{exception_type:'CLOSED'}]:[]};
    if(sql.includes(') movements ORDER BY'))return {rows:o.history.map((eventType,i)=>({eventType,occurredAt:(o.timestamps||[])[i]||'2026-11-23T06:00:00+08:00'}))};
    if(sql.includes('FROM staff_official_business_requests'))return {rows:o.ob||[]};
    if(sql.includes('FROM staff_official_business_requests'))return {rows:[]};
    throw new Error('Unmocked preview query');
  }};
  const output=await invoke(buildHandler(previewSource,pool),{teacherQrToken:badge});
  return {...output,calls};
}
test('read-only preview follows alternating gate movements with AM/PM labels',async()=>{
  const cases=[
    [[], '07:30','AM Time-In'],
    [['TIME_IN'],'11:45','AM Time-Out'],
    [['TIME_IN','TIME_OUT'],'13:00','PM Time-In'],
    [['TIME_IN','TIME_OUT','TIME_IN'],'17:00','PM Time-Out']
  ];
  for(const [history,localTime,label] of cases){
    const {status,result,calls}=await preview({history,localTime});
    assert.equal(status,200);
    assert.equal(result.label,label);
    assert.equal(result.recordingTarget,'PHYSICAL_GATE');
    assert.equal(calls.some(q=>/\b(INSERT|UPDATE|DELETE)\b/.test(q)),false);
  }
});
test('preview rejects closed days, invalid histories and missing staff photo',async()=>{
  assert.equal((await preview({closed:true})).result.status,'BLOCKED');
  assert.equal((await preview({history:['TIME_IN','TIME_IN']})).result.status,'REVIEW');
  assert.equal((await preview({photo:false})).status,404);
  assert.equal((await preview({history:['TIME_IN'],timestamps:['2026-11-23T07:29:20+08:00']})).result.status,'RECENT_SCAN');
});

async function automatic(opts={}){
 const o={history:[],timestamps:[],now:'2026-11-23T17:00:00+08:00',closed:false,photo:true,duplicate:null,expected:undefined,verified:true,...opts};
 const calls=[];
 const pool={connect:async()=>({
   release(){},
   query:async (sql,params)=>{
     calls.push({sql,params});
     if(['BEGIN','ROLLBACK','COMMIT'].includes(sql)||sql.includes('pg_advisory_xact_lock')||/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(sql))return {rows:[],rowCount:0};
     if(sql.includes('SELECT user_id,display_name FROM school_users'))return {rowCount:o.photo?1:0,rows:o.photo?[{user_id:staffId,display_name:'Fictional Teacher'}]:[]};
     if(sql.includes('FROM staff_attendance_events WHERE school_id=$1 AND client_event_key=$2'))return {rowCount:o.duplicate?1:0,rows:o.duplicate?[{eventId:key,staffUserId:staffId,gateDirection:o.duplicate,occurredAt:o.now}]:[]};
     if(sql.includes('FROM staff_attendance_audit a'))return {rowCount:o.priorDtr?1:0,
       rows:o.priorDtr?[{eventId:'ffffffff-ffff-4fff-8fff-ffffffffffff',slot:'AM_IN'}]:[]};
     if(sql.includes('SELECT clock_timestamp() AS occurred_at'))return {rows:[{occurred_at:o.now,school_date:'2026-11-23'}]};
     if(sql.includes('FROM school_calendar_exceptions'))return {rows:o.closed?[{exception_type:'CLOSED'}]:[]};
     if(sql.includes(') gate_history ORDER BY'))return {rows:o.history.map((eventType,i)=>({eventType,occurredAt:o.timestamps[i]||'2026-11-23T07:00:00+08:00'}))};
     if(sql.includes('INSERT INTO staff_attendance_events'))return {rows:[{eventId:key,gateDirection:params[3],occurredAt:o.now}]};
     if(sql.includes('INSERT INTO audit_logs'))return {rowCount:1};
     if(sql.includes("COALESCE(leave_session,'FULL') AS session")&&sql.includes('staff_form48_approved_leaves'))
      return {rows:o.approvedLeave?[{session:o.approvedLeave}]:[]};
     if(sql.includes("INSERT INTO staff_attendance_audit")&&sql.includes("'GATE_RECORD_CLASSIFIED'"))return {rowCount:1,rows:[]};
     if(sql.includes('SELECT details FROM staff_attendance_audit'))return {rows:o.priorClassification?[{details:o.priorClassification}]:[]};
     if(sql.includes('FROM staff_official_business_requests'))return {rows:[]};
     throw new Error('Unmocked automatic recording query');
   }
 })};
 const body={teacherQrToken:badge,photoVerified:o.verified,clientEventKey:key};
 if(o.expected!==undefined)body.expectedGateEventType=o.expected;
 if(o.confirmed!==undefined)body.confirmedMissingReturnExit=o.confirmed;
 const output=await invoke(buildHandler(automaticSource,pool),body);
 return {...output,calls};
}
test('automatic recording alternates gate movements with required audit writes',async()=>{
 for(const [history,type] of [
   [[], 'TIME_IN'],[['TIME_IN'],'TIME_OUT'],[['TIME_IN','TIME_OUT'],'TIME_IN'],
   [['TIME_IN','TIME_OUT','TIME_IN'],'TIME_OUT']
 ]){
   const {status,result,calls}=await automatic({history,expected:type});
   assert.equal(status,201);
   assert.equal(result.event.eventType,type);
   assert.equal(result.gateClassification.kind,'REVIEW_REQUIRED');
   assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO staff_attendance_events')).length,1);
   assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO audit_logs')).length,1);
   assert.equal(calls.some(x=>/INSERT INTO (dtr|ob_|official_business)/i.test(x.sql)),false);
 }
});
test('network retry returns the original audited DTR outcome without duplicate writes',async()=>{
 const recorded=await automatic({duplicate:'IN',priorDtr:true});
 assert.equal(recorded.status,200);
 assert.equal(recorded.result.alreadyRecorded,true);
 assert.equal(recorded.result.autoDtr.status,'AUTO_RECORDED');
 assert.equal(recorded.result.autoDtr.slot,'AM_IN');
 assert.equal(recorded.result.gateClassification.kind,'DTR_VERIFIED');
 assert.equal(recorded.calls.some(x=>x.sql.includes('INSERT INTO')),false);
 const review=await automatic({duplicate:'IN'});
 assert.equal(review.status,200);
 assert.equal(review.result.autoDtr.status,'REVIEW_REQUIRED');
 assert.equal(review.calls.some(x=>x.sql.includes('INSERT INTO')),false);
});
test('changed preview blocks recording and rolls back without an audit row',async()=>{
 const {status,result,calls}=await automatic({history:['TIME_IN'],expected:'TIME_IN'});
 assert.equal(status,409);
 assert.equal(result.status,'PREVIEW_CHANGED');
 assert.equal(calls.some(x=>x.sql==='ROLLBACK'),true);
 assert.equal(calls.some(x=>x.sql.includes('INSERT INTO')),false);
});
test('duplicate QR scans, closed days and ambiguous sequences fail safely',async()=>{
 assert.equal((await automatic({duplicate:'IN'})).result.alreadyRecorded,true);
 assert.equal((await automatic({closed:true})).status,409);
 assert.equal((await automatic({history:['TIME_OUT']})).status,409);
 assert.equal((await automatic({history:['TIME_IN'],timestamps:['2026-11-23T16:59:20+08:00']})).result.status,'RECENT_SCAN');
 assert.equal((await automatic({photo:false})).status,404);
 assert.equal((await automatic({verified:false})).status,400);
});
test('server rejects client-side selection of a gate event',async()=>{
 const source=automaticSource;
 assert.match(source,/validateAutomaticGateRecording/);
 assert.match(source,/expectedGateEventType!==decision.eventType/);
 assert.match(source,/pg_advisory_xact_lock/);
});

test('observed final exit after missed return requires explicit guard confirmation and matching history',async()=>{
 const p=await preview({history:['TIME_IN','TIME_OUT'],localTime:'17:00',when:'2026-11-23T17:00:00+08:00'});
 assert.equal(p.result.canConfirmMissingReturnExit,true);
 const recorded=await automatic({history:['TIME_IN','TIME_OUT'],expected:'TIME_IN',confirmed:true});
 assert.equal(recorded.status,201);
 assert.equal(recorded.result.event.eventType,'TIME_OUT');
 const write=recorded.calls.find(x=>x.sql.includes('INSERT INTO staff_attendance_events'));
 assert.equal(write.params[8],'GUARD_CONFIRMED_EXIT_MISSING_RETURN');
 const audit=recorded.calls.find(x=>x.sql.includes('INSERT INTO audit_logs'));
 assert.equal(JSON.parse(audit.params[3]).confirmedMissingReturnExit,true);
 assert.equal((await automatic({history:['TIME_IN'],expected:'TIME_OUT',confirmed:true})).status,409);
 assert.equal((await automatic({history:['TIME_IN','TIME_OUT'],expected:'TIME_IN',confirmed:true,verified:false})).status,400);
});

test('an approved leave gate event remains a physical remark and retry preserves classification',async()=>{
 const scanned=await automatic({approvedLeave:'FULL'});
 assert.equal(scanned.status,201);
 assert.equal(scanned.result.gateClassification.kind,'LEAVE_REMARK');
 assert.equal(scanned.result.gateClassification.dtrStatus,'NOT_RECORDED');
 const retry=await automatic({duplicate:'IN',priorClassification:scanned.result.gateClassification});
 assert.equal(retry.status,200);
 assert.equal(retry.result.gateClassification.kind,'LEAVE_REMARK');
 assert.equal(retry.calls.some(x=>x.sql.includes('INSERT INTO')),false);
});

test('compact gate preview exposes approved same-day OB before departure without assigning a DTR slot',async()=>{
 const ob={requestId:'fictional-ob',status:'APPROVED',startsAt:'2026-11-23T08:00:00+08:00',endsAt:'2026-11-23T12:00:00+08:00',purpose:'Division meeting',destination:'Division office'};
 const arrival=await preview({ob:[ob,{...ob,requestId:'pending',status:'PENDING_HEAD'}]});
 assert.equal(arrival.result.obContext,null);
 assert.equal(arrival.result.obDisplay.length,1);
 assert.equal(arrival.result.obDisplay[0].purpose,ob.purpose);
 assert.equal(arrival.result.obDisplay[0].movement,null);
 assert.equal(arrival.result.recordingTarget,'PHYSICAL_GATE');
 const departure=await preview({history:['TIME_IN'],when:'2026-11-23T08:05:00+08:00',localTime:'08:05',ob:[ob]});
 assert.equal(departure.result.obContext.movement,'OB_EXIT');
 assert.equal(departure.result.obDisplay[0].movement,'OB_EXIT');
 const late=await preview({history:['TIME_IN','TIME_OUT'],timestamps:['2026-11-23T07:00:00+08:00','2026-11-23T08:05:00+08:00'],when:'2026-11-23T12:30:00+08:00',localTime:'12:30',ob:[ob]});
 assert.equal(late.result.obDisplay[0].movement,'OB_RETURN');
 assert.equal(late.result.obDisplay[0].lateReturn,true);
 assert.equal(late.result.obDisplay[0].reviewRequired,true);
 assert.deepEqual((await preview()).result.obDisplay,[]);
});
test('compact OB strip uses text nodes, does not change registered photo sizing, and keeps authorization before confirmation',()=>{
 const js=fs.readFileSync('public/portal.js','utf8'), html=fs.readFileSync('public/portal.html','utf8');
 const render=js.slice(js.indexOf('function showGateObStrip'),js.indexOf('async function showGatePersonResult'));
 assert.match(render,/textContent/);
 assert.doesNotMatch(render,/innerHTML/);
 assert.match(render,/host\.replaceChildren\(\)/);
 assert.match(render,/host\.hidden=true/);
 assert.match(render,/createElement\(tag\)/);
 assert.ok(html.indexOf('id="studentScanNoticeOb"')<html.indexOf('id="studentScanNoticeConfirmation"'));
 assert.match(html,/id="studentScanNoticeOb"[^>]*hidden/);
 assert.match(html,/max-width:min\(180px,60vw\); max-height:185px/);
});
