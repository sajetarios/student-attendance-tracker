'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {correctPolicy}=require('../suspension-policy');
const {summarizeForm48}=require('../form48-calculations');
const {registerSchoolMemoRoutes}=require('../school-memo-routes');
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const school='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const actor='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const date='2026-12-03';
const input={scope:'COMBINED',arrangement:'SUSPENDED',essential:[],date,endDate:date,cutoff:null,expectedRevision:null,reason:'Official work suspension was omitted.'};
function fake(overrides={}){
 const old={title:'Class suspension',audience:'ALL_USERS',scope:'LEARNERS',arrangement:null,date,endDate:date,cutoff:null,essential:[],archived_at:null,resumed_on:null,revision:null,...overrides};
 const queries=[];
 const db={async query(sql,args){
  queries.push({sql,args});
  if(sql.includes('FOR UPDATE OF m'))return {rowCount:1,rows:[old]};
  if(sql.includes('AS personnel,'))return {rowCount:1,rows:[{personnel:4,periods:3}]};
  if(sql.includes('AS revision')&&sql.includes('INSERT INTO school_memo_audit'))return {rowCount:1,rows:[{revision:id}]};
  return {rowCount:0,rows:[]};
 }};
 return {db,queries};
}
test('correction changes same memo, preserves prior scope in audit, and keeps school scope',async()=>{
 const {db,queries}=fake();
 const result=await correctPolicy(db,school,actor,id,input);
 assert.equal(result.after.scope,'COMBINED');
 const update=queries.find(q=>q.sql.includes('UPDATE school_memoranda'));
 assert.deepEqual(update.args.slice(0,4),[school,id,'COMBINED','SUSPENDED']);
 const audit=queries.find(q=>q.sql.includes('INSERT INTO school_memo_audit'));
 const detail=JSON.parse(audit.args[3]);assert.equal(detail.before.scope,'LEARNERS');assert.equal(detail.after.scope,'COMBINED');
 assert.equal(detail.kind,'SUSPENSION_CORRECTION');
 assert.ok(queries.every(q=>!/(DELETE|UPDATE|INSERT INTO)\s+(staff_attendance_events|staff_leave_requests|staff_official_business_requests|school_memo_acknowledgments)/i.test(q.sql)));
});
test('same authorized correction is idempotent and stale revision cannot overwrite',async()=>{
 const {db,queries}=fake({scope:'COMBINED',arrangement:'SUSPENDED'});
 assert.equal((await correctPolicy(db,school,actor,id,input)).alreadyCurrent,true);
 assert.ok(!queries.some(q=>q.sql.includes('INSERT INTO school_memo_audit')));
 const stale=fake({revision:id});
 await assert.rejects(correctPolicy(stale.db,school,actor,id,input),e=>e.policyStatus===409);
});
test('archived, lifted, and staff-only learner directives cannot be silently rewritten',async()=>{
 for(const [old,code] of [[{archived_at:'now'},404],[{resumed_on:date},409],[{audience:'SCHOOL_STAFF'},409]]){
  await assert.rejects(correctPolicy(fake(old).db,school,actor,id,input),e=>e.policyStatus===code);
 }
});
test('the correction endpoint requires Principal authentication and explicit confirmation',async()=>{
 const entries=new Map(),roles=[],app={get(){},post(path,...handlers){entries.set(path,handlers);}};
 const authenticate=()=>{},roleGuard=()=>{};
 registerSchoolMemoRoutes(app,{connect(){throw Error('invalid input must not connect');}},{authenticateSchoolClient:authenticate,requireSchoolRoles(...r){roles.push(r);return roleGuard;}});
 const handlers=entries.get('/api/school-memos/:id/correct-suspension');
 assert.deepEqual(roles,[['PRINCIPAL']]);assert.equal(handlers[0],authenticate);assert.equal(handlers[1],roleGuard);
 const res={set(){return this;},status(code){this.code=code;return this;},json(x){return x;}};
 await handlers.at(-1)({params:{id},body:{...input,confirmed:false}},res);assert.equal(res.code,400);
});
test('Form 48 retains actual attendance while a corrected combined directive waives the affected requirements',()=>{
 const settings={workdays:[4],regularHours:{AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'},saturdayHours:{},dayReviews:{[date]:'ABSENT'}};
 const args={month:'2026-12',today:'2026-12-04',settings,records:[{date,slots:{AM_IN:'07:45'}}],calendar:[{date,type:'CLASS_SUSPENSION'}]};
 const before=summarizeForm48(args).assessments.find(x=>x.date===date);
 assert.equal(before.scheduled,true);
 const after=summarizeForm48({...args,staffSuspensions:[{date,cutoff:null,resumption:null,arrangement:'SUSPENDED',title:'Corrected'}]}).assessments.find(x=>x.date===date);
 assert.equal(after.status,'WORK_SUSPENDED');assert.equal(after.verifiedCount,1);assert.equal(after.scheduled,false);assert.equal(after.lateMinutes,0);assert.equal(after.undertimeMinutes,0);
});
