'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const {registerStaffObRoutes}=require('../staff-ob-routes');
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
 assert.equal((await f.call('POST','/api/staff-attendance/official-business',{purpose:'x',destination:'y'})).code,400);
 assert.equal((await f.call('POST','/api/staff-attendance/official-business',{
  purpose:'Official seminar',destination:'District Office',startsAt:'2026-12-02T08:00:00+08:00',
  endsAt:'2026-12-02T17:00:00+08:00'})).code,201);
 assert.ok(f.queries.some(x=>x.params?.includes('STAFF_OB_SUBMITTED')));
 assert.ok(f.queries.some(x=>x.sql.includes('COMMIT')));
 const noDep=fixture('TEACHER',null);
 assert.equal((await noDep.call('POST','/api/staff-attendance/official-business',{
  purpose:'Official seminar',destination:'District Office',startsAt:'2026-12-02T08:00:00+08:00',
  endsAt:'2026-12-02T17:00:00+08:00'})).code,403);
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
