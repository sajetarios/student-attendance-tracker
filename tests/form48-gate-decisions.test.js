'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {registerStaffGateDtrRoutes}=require('../staff-gate-dtr-routes');
const {summarizeForm48}=require('../form48-calculations');
const {assertCachedAsset}=require('./support/asset-contract');
const window={};
vm.runInNewContext(fs.readFileSync('public/form48-report.js','utf8'),{window});
const render=window.attendigoForm48RenderCopy;
const staffUserId='33333333-3333-4333-8333-333333333333',month='2026-12',date=month+'-15';
const scan=(time,status,day=date,eventType='TIME_IN')=>({schoolDate:day,eventType,
 occurredAt:day+'T'+time+':00+08:00',reviewStatus:status});

async function report(gate,{arrival,role='SCHOOL_ADMIN',ob=[],fail=false}={}){
 const events=[{schoolDate:month+'-01',slot:'AM_IN',localTime:'07:23'},
  {schoolDate:date,slot:'AM_OUT',localTime:'11:32'},{schoolDate:date,slot:'PM_IN',localTime:'11:52'}];
 if(arrival)events.push({schoolDate:date,slot:'AM_IN',localTime:arrival});
 let get;
 const calls=[],app={get(path,...handlers){if(path.endsWith('/form48'))get=handlers.at(-1);},post(){}};
 const pool={async query(sql,args){
  calls.push({sql,args});
  if(sql.includes('actual_gate ORDER BY')){
   if(fail)throw Error('Gate evidence unavailable');
   return {rows:gate};
  }
  if(sql.includes('FROM school_users'))return {rowCount:1,rows:[{displayName:'Test employee',role:'TEACHER'}]};
  if(sql.includes('FROM staff_official_business_requests'))return {rows:ob};
  if(sql.includes('FROM staff_missing_scan_requests'))return {rows:[]};
  if(sql.includes("event_kind='DTR_SLOT'"))return {rows:events};
  throw Error('Unexpected report query');
 }};
 registerStaffGateDtrRoutes(app,pool,{authenticateSchoolClient(){},requireSchoolRoles:()=>()=>{}});
 const res={code:200,set(){},status(n){this.code=n;return this;},json(body){this.body=body;}};
 await get({auth:{type:'SCHOOL_USER',role,schoolId:'A'},query:{staffUserId,month}},res);
 return {...res,calls};
}
function copies(data){
 const settings={workdays:[1,2,3,4,5],regularHours:{AM_IN:'07:00',AM_OUT:'11:30',PM_IN:'13:00',PM_OUT:'16:30'}};
 const analysis=summarizeForm48({month,today:date,settings,records:data.records});
 return ["Office's","Employee's"].map(kind=>render(data,analysis,kind));
}
test('Form 48 resolves the latest school and event review and linked request in the existing gate read',async()=>{
 const {calls,code}=await report([scan('09:58','REJECTED')]);
 assert.equal(code,200);
 const {sql,args}=calls.find(c=>c.sql.includes('actual_gate ORDER BY'));
 assert.deepEqual(args,['A',staffUserId,'2026-12-01','2027-01-01']);
 assert.match(sql,/a.school_id=g.school_id/);
 assert.match(sql,/a.target_id=g.event_id AND action='GATE_REVIEW'/);
 assert.match(sql,/ORDER BY \(details->>'revision'\)::int DESC LIMIT 1/);
 assert.match(sql,/m.school_id=g.school_id AND m.staff_user_id=g.staff_user_id/);
 assert.match(sql,/COALESCE\(m.status,last_action.details->>'status','OPEN'\)/);
 assert.ok(calls.every(c=>!/(INSERT INTO|DELETE FROM|UPDATE )/i.test(c.sql)));
});
test('both copies omit rejected time, later re-entry and footnote, preserving slots and monthly total',async()=>{
 const pending=await report([scan('09:58','EXPLAIN')]);
 for(const html of copies(pending.body))assert.match(html,/9:58 AM\*[\s\S]+form48-gate-note/);
 for(const status of ['REJECTED','HEAD_REJECTED','ADMIN_REJECTED','DOCUMENTED','GATE_ONLY','AUTHORIZED','DTR_CORRECTED']){
  const {body}=await report([scan('09:58',status),scan('11:52','OPEN')]);
  assert.notEqual(body.evidenceRevision,pending.body.evidenceRevision);
  assert.equal(body.records[14].slots.AM_IN,null);
  assert.equal(body.records[14].verifiedCount,2);
  for(const html of copies(body)){
   assert.match(html,/<td>15<\/td><td><\/td><td>11:32 AM<\/td><td>11:52 AM<\/td><td><\/td>/);
   assert.doesNotMatch(html,/9:58 AM|form48-gate-(note|evidence)|pending authorized/);
   assert.match(html,/TOTAL<\/th><td>0<\/td><td>23<\/td>/);
  }
 }
});
test('a separate open scan keeps its own marker while an authorized correction wins over gate evidence',async()=>{
 const {body}=await report([scan('09:58','REJECTED'),scan('09:58','CLARIFY',month+'-16')],{arrival:'07:12'});
 for(const html of copies(body)){
  assert.match(html,/<td>15<\/td><td>7:12 AM<\/td>/);
  assert.match(html,/<td>16<\/td><td><span[^>]+>9:58 AM\*/);
  assert.equal(html.split('form48-gate-note').length,2);
 }
});
test('physical return remains available for OB reconciliation after denial of DTR credit',async()=>{
 const ob=[{requestId:'test',startsAt:date+'T07:00:00+08:00',endsAt:date+'T09:00:00+08:00'}];
 const {body}=await report([scan('07:00','OPEN',date,'TIME_OUT'),scan('09:58','REJECTED')],{ob});
 assert.equal(body.records[14].obRemarks[0].exception,'RETURN_AFTER_APPROVED_END_REVIEW');
 assert.match(body.records[14].obRemarks[0].exceptionRemark,/09:58/);
 assert.equal(body.records[14].slots.AM_IN,null);
});
test('unauthorized access or a failed review read never supplies a printable result',async()=>{
 const denied=await report([],{role:'TEACHER'});
 assert.equal(denied.code,403);assert.equal(denied.calls.length,0);
 const failed=await report([],{fail:true});
 assert.equal(failed.code,503);assert.equal(failed.body.records,undefined);
});
test('both staff portals request the updated gate review assets from the offline shell',()=>{
 const html=fs.readFileSync('public/portal.html','utf8'),sw=fs.readFileSync('public/sw.js','utf8');
 assertCachedAsset(html,sw,'form48-report.js',{minimumVersion:28.1});
 for(const page of [html,fs.readFileSync('public/principal.html','utf8')])
  assertCachedAsset(page,sw,'missing-scan-ui.js',{minimumVersion:10});
});
