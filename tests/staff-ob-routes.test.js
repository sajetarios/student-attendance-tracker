'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const {registerStaffObRoutes,buildConflictDetail,classifyObWorkflow,summarizeObRequests}=require('../staff-ob-routes');
const code=fs.readFileSync('staff-ob-routes.js','utf8');
const schema=fs.readFileSync('migrations/051_staff_smart_attendance_foundation.sql','utf8');
function fixture(role='TEACHER',departmentId='d1',conflict=false){
 const handlers=new Map(),queries=[],auth={type:'SCHOOL_USER',schoolId:'s1',userId:'u1',role,departmentId};
 const db={query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT 1 FROM staff_official_business_requests current_ob'))return {rowCount:conflict?1:0,rows:conflict?[{}]:[]};
  if(sql.includes('FROM staff_official_business_requests')&&sql.includes("status IN ('PENDING_HEAD','PENDING_ADMIN','APPROVED')"))return {rowCount:0,rows:[]};
  if(sql.includes('FROM staff_form48_approved_leaves'))return {rowCount:0,rows:[]};
  return {rowCount:1,rows:[{request_id:'id1',staff_user_id:'employee1',status:sql.includes('PENDING_ADMIN')?'APPROVED':'PENDING_ADMIN'}]};},
  release(){}};
 const pool={query:db.query,connect:async()=>db};
 registerStaffObRoutes({get:(p,...h)=>handlers.set('GET '+p,h),post:(p,...h)=>handlers.set('POST '+p,h)},pool,
 {authenticateSchoolClient:(req,res,next)=>next(),
  requireSchoolRoles:(...roles)=>(req,res,next)=>roles.includes(req.auth.role)?next():res.status(403).json({error:'Denied'})});
 async function call(method,path,body={},params={}){
  const req={auth,body,params,query:{}};
  const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},
   status(n){this.code=n;return this;},json(value){this.body=value;return this;}};
  const list=handlers.get(method+' '+path);assert.ok(list,'route '+method+' '+path);
  for(let i=0;i<list.length;i++){
   if(res.body)break;
   await new Promise((resolve,reject)=>{
    try{
     let advanced=false;
     const result=list[i](req,res,()=>{advanced=true;resolve();});
     Promise.resolve(result).then(()=>{if(!advanced)resolve();},reject);
    }catch(e){reject(e);}
   });
  }
  return res;
 }
 return {call,queries,auth};
}
test('only staff roles may access OB routes and all reads are school scoped',async()=>{
 const f=fixture('TEACHER');
 const r=await f.call('GET','/api/staff-attendance/official-business');
 assert.equal(r.code,200);
 assert.match(f.queries[0].sql,/o.school_id=\$1 AND o.staff_user_id=\$2/);
 assert.deepEqual(f.queries[0].params,['s1','u1']);
 const head=fixture('DEPARTMENT_HEAD','dept1');
 await head.call('GET','/api/staff-attendance/official-business');
 assert.match(head.queries[0].sql,/o.department_id=\$2/);
 assert.deepEqual(head.queries[0].params,['s1','dept1']);
 const admin=fixture('SCHOOL_ADMIN');
 await admin.call('GET','/api/staff-attendance/official-business');
 assert.deepEqual(admin.queries[0].params,['s1','u1']);
 assert.match(admin.queries[0].sql,/o.staff_user_id=\$2/);
 const student=fixture('STUDENT');
 assert.equal((await student.call('GET','/api/staff-attendance/official-business')).code,403);
});
test('submission requires valid dates, purpose, destination and a department',async()=>{
 const f=fixture();
 const futureDay=new Date(Date.now()+86400000).toISOString().slice(0,10);
 const startsAt=`${futureDay}T08:00:00+08:00`,endsAt=`${futureDay}T17:00:00+08:00`;
 assert.equal((await f.call('POST','/api/staff-attendance/official-business',{purpose:'x',destination:'y'})).code,400);
 assert.equal((await f.call('POST','/api/staff-attendance/official-business',{
  purpose:'Official seminar',destination:'District Office',startsAt,endsAt})).code,201);
 assert.ok(f.queries.some(x=>x.params?.includes('STAFF_OB_SUBMITTED')));
 assert.ok(f.queries.some(x=>x.sql.includes('COMMIT')));
 const noDep=fixture('TEACHER',null);
 assert.equal((await noDep.call('POST','/api/staff-attendance/official-business',{
  purpose:'Official seminar',destination:'District Office',startsAt,endsAt})).code,403);
});
test('department head recommendation and Principal final authorization are distinct',async()=>{
 const path='/api/staff-attendance/official-business/:id/recommend';
 const head=fixture('DEPARTMENT_HEAD','dept1');
 assert.equal((await head.call('POST',path,{decision:'RECOMMEND'},{id:'a6831ee2-24db-42b2-9d27-39d130eb11f1'})).code,200);
 const sql=head.queries.find(x=>x.sql.includes('UPDATE staff_official_business_requests'));
 assert.match(sql.sql,/o.department_id=\$3/);
 assert.match(sql.sql,/o.staff_user_id<>\$4/);
 assert.match(sql.sql,/o.status='PENDING_HEAD'/);
 assert.ok(head.queries.some(x=>x.params?.includes('STAFF_OB_RECOMMENDED')));
 assert.equal((await fixture('TEACHER').call('POST',path,{decision:'RECOMMEND'},{id:'a6831ee2-24db-42b2-9d27-39d130eb11f1'})).code,403);
 const admin=fixture('SCHOOL_ADMIN');
 const principal=fixture('PRINCIPAL',null);
 const final='/api/staff-attendance/official-business/:id/decide';
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 assert.equal((await admin.call('POST',final,{decision:'APPROVE',signedAuthorization:true},{id})).code,403);
 assert.equal((await principal.call('POST',final,{decision:'APPROVE'},{id})).code,400);
 assert.equal((await principal.call('POST',final,{decision:'APPROVE',signedAuthorization:true},{id})).code,200);
 assert.match(principal.queries.find(x=>x.sql.includes('UPDATE staff_official_business_requests')).sql,/status='PENDING_ADMIN'/);
 assert.ok(principal.queries.some(x=>x.params?.includes('STAFF_OB_APPROVED')));
 assert.equal((await head.call('POST',final,{decision:'APPROVE'},{id:'a6831ee2-24db-42b2-9d27-39d130eb11f1'})).code,403);
});
test('approval flags only active weekday classes whose actual class times overlap OB',async()=>{
 const admin=fixture('PRINCIPAL',null);
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 assert.equal((await admin.call('POST','/api/staff-attendance/official-business/:id/decide',
  {decision:'APPROVE',signedAuthorization:true},{id})).code,200);
 const query=admin.queries.find(x=>x.sql.includes('INSERT INTO staff_ob_class_coverage'));
 assert.ok(query,'approval writes affected-class coverage in same transaction');
 assert.match(query.sql,/teacher_period_assignments ta/);
 assert.match(query.sql,/ta.teacher_user_id=ob.staff_user_id/);
 assert.match(query.sql,/class_period_days w/);
 assert.match(query.sql,/EXTRACT\(DOW FROM days.class_date\)/);
 assert.match(query.sql,/AT TIME ZONE 'Asia\/Manila'/);
 assert.match(query.sql,/p.active=TRUE/);
 assert.match(query.sql,/ON CONFLICT\(school_id,request_id,period_id,class_date\) DO NOTHING/);
 assert.deepEqual(query.params,['s1',id]);
 assert.ok(admin.queries.some(x=>x.params?.includes('STAFF_OB_AFFECTED_CLASSES_FLAGGED')));
 const rejected=fixture('PRINCIPAL',null);
 await rejected.call('POST','/api/staff-attendance/official-business/:id/decide',
  {decision:'REJECT'},{id});
 assert.ok(!rejected.queries.some(x=>x.sql.includes('INSERT INTO staff_ob_class_coverage')),
  'rejected OB never flags classes');
});
test('coverage list restricts records to school, requesting staff and department',async()=>{
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 const teacher=fixture('TEACHER');
 assert.equal((await teacher.call('GET','/api/staff-attendance/official-business/:id/coverage',{}, {id})).code,200);
 const query=teacher.queries[0];
 assert.match(query.sql,/c.school_id=\$1 AND c.request_id=\$2/);
 assert.match(query.sql,/o.department_id=\$4/);
 assert.match(query.sql,/o.staff_user_id=\$5/);
 assert.deepEqual(query.params,['s1',id,'TEACHER','d1','u1']);
 assert.equal((await fixture('STUDENT').call('GET','/api/staff-attendance/official-business/:id/coverage',{}, {id})).code,403);
});
test('substitute allocation requires department head and locks school-wide coverage decisions',async()=>{
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 const coverageId='b6831ee2-24db-42b2-9d27-39d130eb11f1';
 const substituteId='c6831ee2-24db-42b2-9d27-39d130eb11f1';
 const path='/api/staff-attendance/official-business/:id/coverage/:coverageId/substitute';
 const teacher=fixture('TEACHER','d1');
 assert.equal((await teacher.call('POST',path,{substituteUserId:substituteId},{id,coverageId})).code,403);
 const head=fixture('DEPARTMENT_HEAD','d1');
 const result=await head.call('POST',path,{substituteUserId:substituteId},{id,coverageId});
 assert.ok([200,409].includes(result.code));
 assert.ok(head.queries.some(x=>x.sql.includes('pg_advisory_xact_lock')));
 const scope=head.queries.find(x=>x.sql.includes('FROM staff_ob_class_coverage c')&&x.sql.includes('FOR UPDATE OF c'));
 assert.match(scope.sql,/o.department_id=\$4/);
 assert.match(scope.sql,/o.status='APPROVED'/);
 assert.match(scope.sql,/c.status='NEEDS_COVERAGE'/);
 assert.ok(head.queries.some(x=>x.sql.includes("role='TEACHER' AND active=TRUE")));
 assert.match(code,/schedule_day_adjustments a/);
 assert.match(code,/teacher_period_substitutions ts/);
 assert.match(code,/staff_ob_class_coverage c/);
 assert.match(code,/STAFF_OB_SUBSTITUTE_ASSIGNED/);
});
test('schema enforces immutable audit, department FKs, status transitions and approval identity',()=>{
 for(const token of ['PENDING_HEAD','PENDING_ADMIN','APPROVED','REJECTED','CANCELLED',
  'staff_attendance_audit_immutable','staff_ob_class_coverage','staff_official_business_requests',
  'head_decided_at','admin_decided_at'])assert.ok(schema.includes(token),token);
 assert.match(code,/BEGIN/);
 assert.match(code,/ROLLBACK/);
 assert.match(code,/COMMIT/);
 assert.match(code,/staff_user_id<>\$3/);
});

test('substitute choices are restricted to approved uncovered classes and active departmental teachers',async()=>{
 const f=fixture('DEPARTMENT_HEAD','dept1');
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 const coverageId='b6831ee2-24db-42b2-9d27-39d130eb11f1';
 const url='/api/staff-attendance/official-business/:id/coverage/:coverageId/substitutes';
 assert.equal((await f.call('GET',url,{}, {id,coverageId})).code,200);
 const sql=f.queries[0];
 assert.ok(sql.sql.includes('o.department_id=$4'));
 assert.ok(f.queries.some(q=>/u.role='TEACHER' AND u.active=TRUE/.test(q.sql)));
 assert.match(sql.sql,/c.status='NEEDS_COVERAGE'/);
 assert.match(sql.sql,/o.status='APPROVED'/);
 assert.deepEqual(sql.params,['s1',id,coverageId,'dept1']);
 assert.equal((await fixture('TEACHER').call('GET',url,{}, {id,coverageId})).code,403);
});


test('Principal queue is school scoped and excludes own and external Principal requests',async()=>{
 const principal=fixture('PRINCIPAL',null);
 const path='/api/principal/ob-approvals';
 assert.equal((await principal.call('GET',path)).code,200);
 const query=principal.queries[0];
 assert.deepEqual(query.params,['s1','u1',0]);
 assert.match(query.sql,/o.school_id=\$1 AND o.staff_user_id<>\$2/);
 assert.match(query.sql,/u.role IN \('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'\)/);
 for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','STUDENT'])
  assert.equal((await fixture(role).call('GET',path)).code,403);
});
test('Department Head requests enter Principal authorization directly; teachers still require recommendation',async()=>{
 const request={purpose:'Official meeting',destination:'District office',startsAt:new Date(Date.now()+86400000).toISOString(),endsAt:new Date(Date.now()+90000000).toISOString()};
 for(const [role,status] of [['DEPARTMENT_HEAD','PENDING_ADMIN'],['TEACHER','PENDING_HEAD']]){
  const f=fixture(role);
  const response=await f.call('POST','/api/staff-attendance/official-business',request);
  assert.equal(response.code,201);
  assert.equal(response.body.status,status);
  const q=f.queries.find(x=>x.sql.includes('INSERT INTO staff_official_business_requests'));
  assert.equal(q.params[8],status);
 }
});


test('completion submission, department recommendation, and principal verification are separate role-scoped operations',async()=>{
 const id='11111111-1111-4111-8111-111111111111',base='/api/staff-attendance/official-business/:id/';
 const complete={completedAt:new Date(Date.now()-60000).toISOString(),reference:'Certified locator slip 25',reason:'Transaction extended'};
 const teacher=fixture('TEACHER');
 assert.equal((await teacher.call('POST',base+'complete',complete,{id})).code,201);
 const submission=teacher.queries.find(x=>x.sql.includes('SET\n     completion_at'));
 assert.ok(submission);assert.match(submission.sql,/o.school_id=\$1 AND o.request_id=\$2 AND o.staff_user_id=\$3/);
 assert.equal(submission.params[4],'PENDING_HEAD');
 assert.equal((await teacher.call('POST',base+'completion-decide',{decision:'APPROVE',evidenceVerified:true},{id})).code,403);
 const head=fixture('DEPARTMENT_HEAD');
 assert.equal((await head.call('POST',base+'completion-recommend',{decision:'RECOMMEND'},{id})).code,200);
 assert.match(head.queries.find(x=>x.sql.includes('SET completion_status')).sql,/o.department_id=\$3 AND o.staff_user_id<>\$4/);
 const principal=fixture('PRINCIPAL');
 assert.equal((await principal.call('POST',base+'completion-decide',{decision:'APPROVE'},{id})).code,400);
 assert.equal((await principal.call('POST',base+'completion-decide',{decision:'APPROVE',evidenceVerified:true},{id})).code,200);
 const decision=principal.queries.find(x=>x.sql.includes('SET completion_status'));
 assert.match(decision.sql,/o.school_id=\$1 AND o.request_id=\$2 AND o.staff_user_id<>\$3/);
 assert.equal(decision.params[3],'VERIFIED');
 for(const actor of [teacher,head,principal])assert.equal(actor.queries.some(x=>/INSERT INTO staff_attendance_events|DELETE FROM|SET ends_at/.test(x.sql)),false);
});

test('OB completion accepts evidence status without a document number but preserves the server-side changed-end reason check',async()=>{
 const id='11111111-1111-4111-8111-111111111111',route='/api/staff-attendance/official-business/:id/complete';
 const base={completedAt:new Date(Date.now()-60000).toISOString(),reference:'',reason:'',returnDisposition:'HOME',evidenceStatus:'AVAILABLE'};
 const teacher=fixture('TEACHER');
 assert.equal((await teacher.call('POST',route,base,{id})).code,201);
 const submission=teacher.queries.find(x=>x.sql.includes('SET\n     completion_at'));
 assert.ok(submission);
 assert.equal(submission.params[5],'After OB: Returned directly home');
 assert.equal(submission.params[6],'Evidence reported: Physical document available for verification');
 assert.equal(submission.params[7],false);
 assert.match(submission.sql,/date_trunc\('minute',o.ends_at\) OR \$8::boolean/);
 const withReason=fixture('TEACHER');
 assert.equal((await withReason.call('POST',route,{...base,reason:'Transaction ended early',reference:'COA-123'},{id})).code,201);
 const recorded=withReason.queries.find(x=>x.sql.includes('SET\n     completion_at'));
 assert.equal(recorded.params[7],true);
 assert.match(recorded.params[6],/Document reference: COA-123/);
 for(const invalid of [{...base,evidenceStatus:'UNKNOWN'},{...base,returnDisposition:'__proto__'},{...base,evidenceStatus:undefined}]){
  const f=fixture('TEACHER');
  assert.equal((await f.call('POST',route,invalid,{id})).code,400);
 }
 const legacy=fixture('TEACHER');
 assert.equal((await legacy.call('POST',route,{completedAt:base.completedAt,reason:'',reference:''},{id})).code,400);
});

test('principal OB approval and completion both roll back on authorization overlap',async()=>{
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 for(const [suffix,body] of [['decide',{decision:'APPROVE',signedAuthorization:true}],['completion-decide',{decision:'APPROVE',evidenceVerified:true}]]){
  const f=fixture('PRINCIPAL',null,true);
  const r=await f.call('POST','/api/staff-attendance/official-business/:id/'+suffix,body,{id});
  assert.equal(r.code,409);assert.ok(f.queries.some(q=>q.sql==='ROLLBACK'));
  assert.ok(!f.queries.some(q=>q.sql==='COMMIT'||q.sql.includes('INSERT INTO staff_ob_class_coverage')));
 }
});

test('OB coverage uses production teacher designations, not obsolete teacher_type',()=>{
 assert.doesNotMatch(code,/\bteacher_type\b/);
 assert.equal((code.match(/'SUBJECT_TEACHER'=ANY\(COALESCE\((?:u\.)?teacher_designations,ARRAY\[\]::text\[\]\)\)/g)||[]).length,2);
});
test('Principal correction requires evidence and reason, guards previous time and audits it',async()=>{
 const id='11111111-1111-4111-8111-111111111111',path='/api/staff-attendance/official-business/:id/completion-decide';
 const expectedCompletionAt=new Date(Date.now()-60000).toISOString(),correctedCompletedAt=new Date(Date.now()-120000).toISOString();
 const payload={decision:'APPROVE',evidenceVerified:true,expectedCompletionAt,correctedCompletedAt,correctionReason:'Verified actual end on signed evidence'};
 for(const body of [{...payload,evidenceVerified:false},{...payload,correctionReason:''},{...payload,expectedCompletionAt:''},{...payload,correctedCompletedAt:expectedCompletionAt}]){
  assert.equal((await fixture('PRINCIPAL').call('POST',path,body,{id})).code,400);
 }
 assert.equal((await fixture('TEACHER').call('POST',path,payload,{id})).code,403);
 const f=fixture('PRINCIPAL',null);
 assert.equal((await f.call('POST',path,payload,{id})).code,200);
 const update=f.queries.find(q=>q.sql.includes('SET completion_status'));
 assert.match(update.sql,/o.completion_at=\$7::timestamptz/);
 assert.equal(update.params[5].toISOString(),correctedCompletedAt);
 assert.equal(update.params[6].toISOString(),expectedCompletionAt);
 const audit=f.queries.find(q=>q.params?.includes('STAFF_OB_COMPLETION_VERIFIED'));
 assert.equal(JSON.parse(audit.params[4]).previousCompletedAt,expectedCompletionAt);
 assert.equal(JSON.parse(audit.params[4]).correctionReason,payload.correctionReason);
 const conflict=fixture('PRINCIPAL',null,true);
 const r=await conflict.call('POST',path,payload,{id});
 assert.equal(r.code,409);assert.equal(r.body.code,'OB_COMPLETION_CONFLICT');
 assert.equal(conflict.queries.some(q=>q.sql==='COMMIT'),false);
});

test('recorded Dec 1-2 cross-midnight overtime vs morning seminar conflict diagnosis and resolution',()=>{
 const overtimeStart=Date.parse('2026-12-01T23:30:00+08:00');
 const overtimeAuthEnd=Date.parse('2026-12-02T00:02:00+08:00');
 const overtimeErroneousCompletion=Date.parse('2026-12-02T11:10:00+08:00');
 const overtimeActualCompletion=Date.parse('2026-12-02T00:02:00+08:00');
 const seminarStart=Date.parse('2026-12-02T08:28:00+08:00');
 const seminarEnd=Date.parse('2026-12-02T10:28:00+08:00');
 const overlapMinutes=(aStart,aEnd,bStart,bEnd)=>Math.max(0,(Math.min(aEnd,bEnd)-Math.max(aStart,bStart))/60000);
 // Authorized intervals alone (Dec 1 23:30–Dec 2 00:02 vs Dec 2 08:28–10:28) do NOT overlap.
 assert.equal(overlapMinutes(overtimeStart,overtimeAuthEnd,seminarStart,seminarEnd),0);
 // Erroneous Dec 2 11:10 AM completion timestamp extends GREATEST(ends_at, completion_at) across the 8:28–10:28 AM seminar (exact 120-min overlap).
 const effectiveErroneousEnd=Math.max(overtimeAuthEnd,overtimeErroneousCompletion);
 const mins=overlapMinutes(overtimeStart,effectiveErroneousEnd,seminarStart,seminarEnd);
 assert.equal(mins,120);
 const detail=buildConflictDetail({
  requestId:'ob-overtime',conflictMode:'COMPLETION',kind:'OB',conflictId:'ob-seminar',
  label:'District Seminar',destination:'Division Office',
  startsAt:'2026-12-02T08:28:00+08:00',endsAt:'2026-12-02T10:28:00+08:00',
  affectedStartsAt:'2026-12-01T23:30:00+08:00',affectedEndsAt:'2026-12-02T11:10:00+08:00',
  authorizedEndsAt:'2026-12-02T00:02:00+08:00',
  overlapStartsAt:'2026-12-02T00:28:00.000Z',overlapEndsAt:'2026-12-02T02:28:00.000Z',
  overlapMinutes:mins
 });
 assert.equal(detail.overlapMinutes,120);
 assert.equal(detail.durationText,'2h');
 assert.equal(detail.overlapStartsAt,'2026-12-02T00:28:00.000Z');
 assert.equal(detail.overlapEndsAt,'2026-12-02T02:28:00.000Z');
 assert.match(detail.responsibleOfficer,/Principal/);
 assert.match(detail.reason,/2h/);
 assert.deepEqual(detail.resolutionActions,['CORRECT_COMPLETION','RETURN_FOR_CORRECTION','AMEND_AUTHORIZATION','CANCEL_AUTHORIZATION']);
 // Correcting completion time to verified actual duty end (Dec 2 12:02 AM) eliminates the overlap cleanly.
 const effectiveCorrectedEnd=Math.max(overtimeAuthEnd,overtimeActualCompletion);
 assert.equal(overlapMinutes(overtimeStart,effectiveCorrectedEnd,seminarStart,seminarEnd),0);
});

test('workflow classification presents one clear primary status and accurate 6-KPI summary counts',()=>{
 const pendingHead=classifyObWorkflow({status:'PENDING_HEAD',staffRole:'TEACHER',completionStatus:'NONE'});
 assert.equal(pendingHead.primaryStatusCode,'PENDING_RECOMMENDATION');
 assert.equal(pendingHead.stageStep,2);
 const pendingPrincipal=classifyObWorkflow({status:'PENDING_ADMIN',staffRole:'TEACHER',completionStatus:'NONE'});
 assert.equal(pendingPrincipal.primaryStatusCode,'PENDING_AUTHORIZATION');
 assert.equal(pendingPrincipal.stageStep,3);
 const pendingCompletion=classifyObWorkflow({status:'APPROVED',staffRole:'TEACHER',completionStatus:'PENDING_PRINCIPAL'});
 assert.equal(pendingCompletion.primaryStatusCode,'PENDING_COMPLETION_VERIFICATION');
 assert.equal(pendingCompletion.primaryStatus,'Pending completion verification');
 assert.equal(pendingCompletion.stageStep,6);
 const withConflict=classifyObWorkflow({status:'APPROVED',staffRole:'TEACHER',completionStatus:'PENDING_PRINCIPAL',completionConflicts:[{overlapMinutes:120}]});
 assert.equal(withConflict.primaryStatusCode,'NEEDS_RESOLUTION');
 assert.equal(withConflict.hasConflict,true);
 const needsCoverage=classifyObWorkflow({status:'APPROVED',staffRole:'TEACHER',completionStatus:'NONE',coverageSummary:{total:2,unresolvedCount:1,upcomingUncovered:1,elapsedUncovered:0,status:'NEEDS_COVERAGE'}});
 assert.equal(needsCoverage.primaryStatusCode,'COVERAGE_REQUIRED');
 const completed=classifyObWorkflow({status:'APPROVED',staffRole:'TEACHER',completionStatus:'VERIFIED'});
 assert.equal(completed.primaryStatusCode,'COMPLETED');
 assert.equal(completed.stageStep,8);
 const summary=summarizeObRequests([
  {status:'PENDING_HEAD',staffRole:'TEACHER',completionStatus:'NONE',...pendingHead},
  {status:'PENDING_ADMIN',staffRole:'TEACHER',completionStatus:'NONE',...pendingPrincipal},
  {status:'APPROVED',staffRole:'TEACHER',completionStatus:'PENDING_PRINCIPAL',...pendingCompletion},
  {status:'APPROVED',staffRole:'TEACHER',completionStatus:'PENDING_PRINCIPAL',completionConflicts:[{overlapMinutes:120}],...withConflict},
  {status:'APPROVED',staffRole:'TEACHER',completionStatus:'NONE',coverageSummary:{total:2,unresolvedCount:1},...needsCoverage},
  {status:'APPROVED',staffRole:'TEACHER',completionStatus:'VERIFIED',...completed}
 ]);
 assert.equal(summary.pendingRecommendation,1);
 assert.equal(summary.pendingAuthorization,1);
 assert.equal(summary.pendingCompletion,2);
 assert.equal(summary.coverageRequired,1);
 assert.equal(summary.needsResolution,1);
 assert.equal(summary.completed,1);
 assert.equal(summary.allPending,4);
});

test('elapsed class periods block retroactive substitute assignment and support audited documentation without schedule_day_adjustments',async()=>{
 const reqId='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 const covId='b6831ee2-24db-42b2-9d27-39d130eb11f2';
 const subId='c6831ee2-24db-42b2-9d27-39d130eb11f3';
 const makeFixture=(role,elapsed=true)=>{
  const handlers=new Map(),queries=[],auth={type:'SCHOOL_USER',schoolId:'s1',userId:'u1',role,departmentId:'d1'};
  const db={query:async(sql,params)=>{queries.push({sql,params});
   if(sql.includes('FROM staff_ob_class_coverage c')&&sql.includes('JOIN staff_official_business_requests o')){
    return {rowCount:1,rows:[{coverage_id:covId,request_id:reqId,period_id:'p1',class_date:'2026-12-01',department_id:'d1',staff_user_id:'t1',status:'NEEDS_COVERAGE',ob_status:'APPROVED',period_name:'Math 10',grade_level:'Grade 10',section:'Rizal',start_time:'07:00',end_time:'08:00',is_elapsed:elapsed}]};
   }
   return {rowCount:1,rows:[{coverage_id:covId,status:'ELAPSED_DOCUMENTED',documentation_note:'Handled by department chair',documented_at:'2026-12-02T03:00:00.000Z'}]};
  },release(){}};
  const pool={query:db.query,connect:async()=>db};
  registerStaffObRoutes({get:(p,...h)=>handlers.set('GET '+p,h),post:(p,...h)=>handlers.set('POST '+p,h)},pool,
   {authenticateSchoolClient:(req,res,next)=>next(),
    requireSchoolRoles:(...roles)=>(req,res,next)=>roles.includes(req.auth.role)?next():res.status(403).json({error:'Denied'})});
  async function call(method,path,body={},params={}){
   const req={auth,body,params,query:{}};
   const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   for(const fn of handlers.get(method+' '+path)){if(res.body)break;await new Promise((ok,err)=>{let n=false;Promise.resolve(fn(req,res,()=>{n=true;ok();})).then(()=>{if(!n)ok();},err);});}
   return res;
  }
  return {call,queries};
 };
 // Retroactive substitute assignment on an elapsed class must be blocked.
 const dhSub=makeFixture('DEPARTMENT_HEAD',true);
 const subRes=await dhSub.call('POST','/api/staff-attendance/official-business/:id/coverage/:coverageId/substitute',{substituteUserId:subId},{id:reqId,coverageId:covId});
 assert.equal(subRes.code,409);
 assert.equal(subRes.body.code,'COVERAGE_PERIOD_ELAPSED');
 assert.equal(dhSub.queries.some(q=>q.sql.includes('schedule_day_adjustments')),false);
 // Teacher cannot document elapsed coverage.
 assert.equal((await makeFixture('TEACHER',true).call('POST','/api/staff-attendance/official-business/:id/coverage/:coverageId/document',{outcome:'ELAPSED_DOCUMENTED',note:'Covered by peer'},{id:reqId,coverageId:covId})).code,403);
 // Note is required.
 assert.equal((await makeFixture('DEPARTMENT_HEAD',true).call('POST','/api/staff-attendance/official-business/:id/coverage/:coverageId/document',{outcome:'ELAPSED_DOCUMENTED',note:''},{id:reqId,coverageId:covId})).code,400);
 // Authorized Department Head/Principal can document elapsed period with audit and zero schedule_day_adjustments writes.
 const dhDoc=makeFixture('DEPARTMENT_HEAD',true);
 const docRes=await dhDoc.call('POST','/api/staff-attendance/official-business/:id/coverage/:coverageId/document',{outcome:'ELAPSED_DOCUMENTED',note:'Supervised by Science Dept Chair'},{id:reqId,coverageId:covId});
 assert.equal(docRes.code,200);
 assert.ok(dhDoc.queries.some(q=>q.params?.includes('STAFF_OB_COVERAGE_DOCUMENTED')));
 assert.equal(dhDoc.queries.some(q=>q.sql.includes('schedule_day_adjustments')),false);
 assert.ok(dhDoc.queries.some(q=>q.sql==='COMMIT'));
});

test('Principal schedule amendment enforces role, stale-value guards, overlap rollback, and audit trail',async()=>{
 const id='a6831ee2-24db-42b2-9d27-39d130eb11f1';
 const path='/api/staff-attendance/official-business/:id/amend';
 const body={
  expectedStartsAt:'2026-12-01T23:30:00+08:00',expectedEndsAt:'2026-12-02T00:02:00+08:00',
  startsAt:'2026-12-01T23:30:00+08:00',endsAt:'2026-12-02T00:30:00+08:00',
  amendmentReason:'Aligned with signed DepEd travel order',confirmAmendment:true
 };
 const makeAmendFixture=(role,conflict=false,existingStarts=body.expectedStartsAt,existingEnds=body.expectedEndsAt)=>{
  const handlers=new Map(),queries=[],auth={type:'SCHOOL_USER',schoolId:'s1',userId:'u1',role,departmentId:role==='PRINCIPAL'?null:'d1'};
  const db={query:async(sql,params)=>{queries.push({sql,params});
   if(sql.includes('SELECT 1 FROM staff_official_business_requests current_ob'))return {rowCount:conflict?1:0,rows:conflict?[{}]:[]};
   if(sql.includes('FROM staff_official_business_requests o')&&sql.includes('FOR UPDATE OF o')){
    return {rowCount:1,rows:[{request_id:id,staff_user_id:'employee1',status:'APPROVED',starts_at:existingStarts,ends_at:existingEnds,completion_status:null,completion_at:null}]};
   }
   if(sql.includes('UPDATE staff_official_business_requests')){
    return {rowCount:1,rows:[{request_id:id,status:'APPROVED',starts_at:body.startsAt,ends_at:body.endsAt}]};
   }
   return {rowCount:0,rows:[]};
  },release(){}};
  const pool={query:db.query,connect:async()=>db};
  registerStaffObRoutes({get:(p,...h)=>handlers.set('GET '+p,h),post:(p,...h)=>handlers.set('POST '+p,h)},pool,
   {authenticateSchoolClient:(req,res,next)=>next(),
    requireSchoolRoles:(...roles)=>(req,res,next)=>roles.includes(req.auth.role)?next():res.status(403).json({error:'Denied'})});
  async function call(method,route,reqBody={},params={}){
   const req={auth,body:reqBody,params,query:{}};
   const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   for(const fn of handlers.get(method+' '+route)){if(res.body)break;await new Promise((ok,err)=>{let n=false;Promise.resolve(fn(req,res,()=>{n=true;ok();})).then(()=>{if(!n)ok();},err);});}
   return res;
  }
  return {call,queries};
 };
 assert.equal((await makeAmendFixture('DEPARTMENT_HEAD').call('POST',path,body,{id})).code,403);
 assert.equal((await makeAmendFixture('TEACHER').call('POST',path,body,{id})).code,403);
 for(const bad of [{...body,confirmAmendment:false},{...body,amendmentReason:'short'},{...body,endsAt:body.expectedEndsAt}]){
  assert.equal((await makeAmendFixture('PRINCIPAL').call('POST',path,bad,{id})).code,400);
 }
 // Stale expected timestamps must be rejected with 409.
 assert.equal((await makeAmendFixture('PRINCIPAL',false,'2026-12-01T22:00:00+08:00',body.expectedEndsAt).call('POST',path,body,{id})).code,409);
 // Valid amendment succeeds and audits previous + new schedule.
 const ok=makeAmendFixture('PRINCIPAL',false);
 const res=await ok.call('POST',path,body,{id});
 assert.equal(res.code,200);
 const audit=ok.queries.find(q=>q.params?.includes('STAFF_OB_AUTHORIZATION_AMENDED'));
 assert.ok(audit);
 const detail=JSON.parse(audit.params[4]);
 assert.equal(detail.previousStartsAt,new Date(body.expectedStartsAt).toISOString());
 assert.equal(detail.previousEndsAt,new Date(body.expectedEndsAt).toISOString());
 assert.equal(detail.amendmentReason,body.amendmentReason);
 // Overlapping amended schedule rolls back cleanly with structured 409.
 const blocked=makeAmendFixture('PRINCIPAL',true);
 const conflictRes=await blocked.call('POST',path,body,{id});
 assert.equal(conflictRes.code,409);
 assert.equal(conflictRes.body.code,'OB_AUTHORIZATION_CONFLICT');
 assert.equal(blocked.queries.some(q=>q.sql==='COMMIT'),false);
 assert.ok(blocked.queries.some(q=>q.sql==='ROLLBACK'));
});

