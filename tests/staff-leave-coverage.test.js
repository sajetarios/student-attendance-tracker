'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseCoveragePlan,preview,validatePlan,applyPlan,removeUnusedCoverage}=require('../staff-leave-coverage');
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',
 c='33333333-3333-4333-8333-333333333333',d='44444444-4444-4444-8444-444444444444';
const row={request_id:a,staff_user_id:b,department_id:c,start_date:'2027-01-05',end_date:'2027-01-05',leave_session:'FULL',status:'PENDING_HEAD'};
const choice={periodId:a,classDate:'2027-01-05',substituteUserId:d};
const period={periodId:a,classDate:choice.classDate,startTime:'08:00',endTime:'09:00',effectiveTeacherId:b,originalTeacherId:b,canAssign:true};
const candidates=[{userId:d,displayName:'Substitute'}];
function fakeDb({available=true,write=true,periods=[period],teachers=candidates}={}){
 const seen=[];return {seen,query:async(sql,args)=>{
  seen.push({sql,args});
  if(sql.includes('WITH effective AS'))return {rows:periods,rowCount:periods.length};
  if(sql.includes('SELECT u.user_id AS "userId"'))return {rows:available?teachers:[],rowCount:available?teachers.length:0};
  if(sql.includes('INSERT INTO class_coverage_offers'))return {rows:write?[{offer_id:a}]:[],rowCount:write?1:0};
  if(sql.includes('INSERT INTO schedule_day_adjustments'))return {rows:write?[{adjustment_id:a}]:[],rowCount:write?1:0};
  return {rows:[],rowCount:0};
 }};
}
test('strict coverage inputs reject malformed and duplicate assignments',()=>{
 assert.deepEqual(parseCoveragePlan(undefined),[]);
 assert.deepEqual(parseCoveragePlan([choice]),[choice]);
 assert.throws(()=>parseCoveragePlan([choice,choice]),/Duplicate/);
 assert.throws(()=>parseCoveragePlan([{...choice,substituteUserId:'bad'}]),/Invalid/);
});
test('provisional coverage is read-only and lists candidates',async()=>{
 const db=fakeDb();const p=await preview(db,'school',row,c,true);
 assert.equal(p.coverage[0].status,'NEEDS_COVERAGE');
 assert.deepEqual(p.coverage[0].substitutes,candidates);
 assert.equal(db.seen.some(q=>/INSERT|DELETE|UPDATE/.test(q.sql)),false);
 const plan=await validatePlan(db,'school',row,c,[choice]);
 assert.equal(plan[0].substituteName,'Substitute');
 assert.equal(plan[0].startTime,'08:00');
});
test('leave coverage suggests eligible teachers assigned to the linked subject',async()=>{
 const teachers=[
  {userId:c,displayName:'First by name',teachesSubject:false},
  {userId:d,displayName:'Same subject',teachesSubject:true}
 ];
 const db=fakeDb({teachers});
 const result=await preview(db,'school',row,c,true);
 assert.deepEqual(result.coverage[0].substitutes,[teachers[1],teachers[0]]);
 const lookup=db.seen.find(query=>query.sql.includes('AS "teachesSubject"'));
 assert.equal(lookup.args[8],period.periodId);
 assert.match(lookup.sql,/assigned\.subject_id=target\.subject_id/);
 assert.match(lookup.sql,/teaching\.school_id=assigned\.school_id/);
 assert.deepEqual((await preview(db,'school',row,c,false)).coverage[0].substitutes,[]);
});
test('a stale or unavailable substitute never changes the timetable',async()=>{
 const db=fakeDb({available:false});
 await assert.rejects(validatePlan(db,'school',row,c,[choice]),/no longer available/);
 const result=await applyPlan(db,'school',row,c,[{...choice,startTime:'08:00',endTime:'09:00'}],null);
 assert.deepEqual(result,{assigned:0,pending:0,unavailable:1});
 assert.equal(db.seen.some(q=>q.sql.includes('INSERT INTO schedule_day_adjustments')),false);
});
test('approval sends an offer, and explicit acceptance activates only an unrecorded conflict-free class',async()=>{
 const db=fakeDb();const plan=await validatePlan(db,'school',row,c,[choice]);
 assert.deepEqual(await applyPlan(db,'school',row,c,plan,null),{assigned:0,pending:1,unavailable:0});
 assert.ok(db.seen.some(q=>q.sql.includes('INSERT INTO class_coverage_offers')));
 assert.ok(db.seen.some(q=>q.sql.includes('attendigo_notify')));
 assert.equal(db.seen.some(q=>q.sql.includes('INSERT INTO schedule_day_adjustments')),false);
 assert.deepEqual(await applyPlan(db,'school',row,c,plan,null,true),{assigned:1,pending:0,unavailable:0});
 const insert=db.seen.find(q=>q.sql.includes('INSERT INTO schedule_day_adjustments'));
 assert.match(insert.sql,/ON CONFLICT\(school_id,period_id,school_date\) DO NOTHING/);
 for(const table of ['attendance_events','manual_attendance_marks','class_qr_sessions','class_attendance_finalizations'])assert.ok(insert.sql.includes(table));
 assert.equal(insert.args[5],'Leave coverage '+row.request_id);

});
test('leave revision releases only linked future coverage without existing attendance evidence',async()=>{
 const db=fakeDb();await removeUnusedCoverage(db,'school',row,'2027-01-04');
 const q=db.seen[0];
 assert.match(q.sql,/reason_type='LEAVE'/);assert.match(q.sql,/clock_timestamp/);
 assert.match(q.sql,/class_attendance_finalizations/);
 assert.deepEqual(q.args,['school','Leave coverage '+row.request_id,'2027-01-04']);
});

test('coverage scope uses school-scoped teaching assignments, substitutes and existing coverage, not role names',()=>{
 const {COVERAGE_SCOPE_SQL}=require('../staff-leave-coverage');
 for(const table of ['teacher_period_assignments','teacher_period_substitutions','schedule_day_adjustments','staff_ob_class_coverage','class_coverage_offers'])
  assert.ok(COVERAGE_SCOPE_SQL.includes(table));
 assert.match(COVERAGE_SCOPE_SQL,/r\.start_date/);
 assert.match(COVERAGE_SCOPE_SQL,/r\.end_date/);
 assert.doesNotMatch(COVERAGE_SCOPE_SQL,/requester_role|SCHOOL_ADMIN|DEPARTMENT_HEAD/);
});
test('non-teaching leave preview skips timetable processing and returns explicit not applicable',async()=>{
 const {registerStaffLeaveRoutes}=require('../staff-leave-routes');
 const handlers=new Map();
 const app={get:(path,...fns)=>handlers.set(path,fns.at(-1)),post:()=>{}};
 const queries=[];
 const db={query:async(sql,args)=>{queries.push({sql,args});return {rows:[{...row,requester_role:'SCHOOL_ADMIN',status:'PENDING_EXTERNAL',coverage_applicable:false}],rowCount:1};}};
 registerStaffLeaveRoutes(app,db,{authenticateSchoolClient:()=>{},requireSchoolRoles:()=>()=>{}});
 let response;
 const res={set:()=>{},json:value=>{response=value;},status:code=>{throw Error('Unexpected status '+code);}};
 await handlers.get('/api/staff-leave/requests/:id/coverage')({params:{id:a},auth:{schoolId:'school',userId:b,role:'SCHOOL_ADMIN'}},res);
 assert.equal(response.applicable,false);
 assert.equal(response.canPlan,false);
 assert.deepEqual(response.coverage,[]);
 assert.equal(queries.length,1);
});
test('shared approval inbox omits coverage for non-teaching personnel and preserves it for real assignments',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 function element(){return {hidden:false,removed:false,append(){},replaceChildren(){},addEventListener(){},remove(){this.removed=true;},querySelectorAll(){return [];}};}
 const window={},document={createElement:element};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/leave-approval-inbox.js'),'utf8'),{window,document});
 let calls=0;
 const ctx={call:async()=>{calls++;return {applicable:false,coverage:[]};}};
 const panel=window.AttendigoLeaveInbox.coveragePanel;
 assert.equal(panel({coverageApplicable:false,staffRole:'SCHOOL_ADMIN'},ctx),null);
 assert.equal(calls,0);
 const relevant=panel({coverageApplicable:true,staffRole:'SCHOOL_ADMIN',requestId:a},ctx);
 assert.ok(relevant);
 await relevant.load();
 assert.equal(calls,1);
 assert.equal(relevant.panel.hidden,true);
 assert.equal(relevant.panel.removed,true);
 assert.ok(panel({coverageApplicable:true,staffRole:'DEPARTMENT_HEAD'},ctx));
 assert.ok(panel({staffRole:'TEACHER'},ctx));
});
