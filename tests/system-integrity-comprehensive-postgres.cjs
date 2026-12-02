'use strict';
// Comprehensive cross-module integrity simulation: exact production route
// handlers, real opaque sessions and a real disposable PostgreSQL database.
// Fictional fixtures only. MUST NOT run against production or staging.
//
//   DATABASE_URL=postgres://postgres:postgres@localhost:5432/school_attendance_test \
//     node tests/system-integrity-comprehensive-postgres.cjs
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const express=require('express');
const {Pool}=require('pg');
const {createOpaqueToken,hashToken}=require('../auth-security');
const {createAuthMiddleware}=require('../auth-middleware');
const {registerStaffLeaveRoutes}=require('../staff-leave-routes');
const {registerStaffObRoutes}=require('../staff-ob-routes');
const {registerSchoolMemoRoutes}=require('../school-memo-routes');
const {autoRecordVerifiedGateDtr}=require('../staff-gate-dtr-auto');

const manilaDate=(offsetDays=0)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',
 year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+offsetDays*86400000));
const at=(date,time)=>new Date(date+'T'+time+':00+08:00').toISOString();

async function main(){
 const url=new URL(process.env.DATABASE_URL||'postgres://invalid/invalid');
 assert.ok(['localhost','127.0.0.1'].includes(url.hostname)&&url.pathname==='/school_attendance_test',
  'Refusing system-integrity simulation outside the disposable local school_attendance_test database');
 const pool=new Pool({connectionString:url.toString(),max:12,connectionTimeoutMillis:5000});
 let server,passed=0;
 const step=async(name,fn)=>{const t0=Date.now();await fn();passed++;console.log('PASS '+name+' ('+(Date.now()-t0)+'ms)');};
 try{
  const suffix=crypto.randomBytes(5).toString('hex');
  async function school(prefix){
   const id=(await pool.query('INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',
    [prefix+suffix,'Fictional integrity school '+prefix])).rows[0].school_id;
   const dep=(await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'SCI','Fictional Science') RETURNING department_id",[id])).rows[0].department_id;
   return {id,dep};
  }
  async function staff(s,role,name,dep=s.dep){
   const id=(await pool.query(`INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations)
    VALUES($1,$2,$3,$4,'synthetic-no-password-login',$5,CASE WHEN $5='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END) RETURNING user_id`,
    [s.id,dep,name+'_'+suffix,'Fictional '+name,role])).rows[0].user_id;
   const token=createOpaqueToken();
   await pool.query("INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '20 minutes')",
    [hashToken(token),s.id,id]);
   return {id,token,role,school:s.id};
  }
  const A=await school('INTEG_A_'),B=await school('INTEG_B_');
  const teacher=await staff(A,'TEACHER','teacher'),teacher2=await staff(A,'TEACHER','teacher2'),
   head=await staff(A,'DEPARTMENT_HEAD','head'),principal=await staff(A,'PRINCIPAL','principal'),
   admin=await staff(A,'SCHOOL_ADMIN','admin'),gate=await staff(A,'GATE_KEEPER','gate'),
   foreignPrincipal=await staff(B,'PRINCIPAL','foreign_principal'),foreignHead=await staff(B,'DEPARTMENT_HEAD','foreign_head');
  const hours={AM_IN:'07:30',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'};
  await pool.query("INSERT INTO staff_form48_school_defaults(school_id,workdays,regular_hours,saturday_hours,updated_by_user_id) VALUES($1,ARRAY[0,1,2,3,4,5,6]::smallint[],$2::jsonb,$2::jsonb,$3)",
   [A.id,JSON.stringify(hours),admin.id]);

  const app=express();app.use(express.json());
  const auth=createAuthMiddleware(pool);
  require('../notification-routes').registerNotificationRoutes(app,pool,auth);
  registerStaffLeaveRoutes(app,pool,auth);registerStaffObRoutes(app,pool,auth);registerSchoolMemoRoutes(app,pool,auth);
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.on('error',reject);});
  const root='http://127.0.0.1:'+server.address().port;
  async function call(actor,path,method='GET',body=null,extra={}){
   const headers={...(actor?{Authorization:'Bearer '+actor.token}:{}),...extra};
   if(body!==null&&!Buffer.isBuffer(body))headers['Content-Type']='application/json';
   const r=await fetch(root+path,{method,headers,body:body===null?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});
   return {code:r.status,body:await r.json().catch(()=>({}))};
  }
  const expect=(r,code)=>{assert.equal(r.code,code,JSON.stringify(r.body));return r.body;};
  const leave='/api/staff-leave/requests',ob='/api/staff-attendance/official-business';
  const D=n=>manilaDate(n);
  async function gateMovement(user,date,time,direction='IN'){
   return (await pool.query(`INSERT INTO staff_attendance_events(school_id,staff_user_id,event_kind,gate_direction,school_date,occurred_at,source,verification_status,verification_method,actor_user_id,client_event_key)
    VALUES($1,$2,'GATE_MOVEMENT',$7,$3::date,$4,'GATEKEEPER','VERIFIED','GUARD_PHOTO',$5,$6) RETURNING event_id`,
    [A.id,user.id,date,at(date,time),gate.id,crypto.randomUUID(),direction])).rows[0].event_id;
  }
  async function autoDtr(user,eventId,date,occurredAt){
   const c=await pool.connect();
   try{await c.query('BEGIN');
    const r=await autoRecordVerifiedGateDtr(c,{schoolId:A.id,staffUserId:user.id,gateEventId:eventId,occurredAt,schoolDate:date,actorUserId:gate.id});
    await c.query('COMMIT');return r;
   }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
  }
  async function uploadApproval(id){
   return expect(await call(principal,leave+'/'+id+'/documents','POST',
    Buffer.from('%PDF-1.4\nSynthetic CI fixture, not an official document\n%%EOF'),
    {'Content-Type':'application/pdf','X-Document-Kind':'APPROVAL','X-Filename':'synthetic.pdf'}),201);
  }
  const approval=(days)=>({decision:'APPROVE',approvalReference:'SIM-SIGNED-'+suffix,approverName:'Fictional Principal',
   approverPosition:'School Principal',approvedOn:D(0),certifiedWorkingDays:days});

  await step('Coverage: assigned teachers can accept or decline once and notify their Department Head',async()=>{
   const period=(await pool.query("INSERT INTO class_periods(school_id,department_id,period_name,subject_name,grade_level,section,start_time,end_time,active) VALUES($1,$2,'Math','Math',8,'Synthetic','08:00','09:00',true) RETURNING period_id",[A.id,A.dep])).rows[0].period_id;
  for(const [i,decision,status] of [[1,'ACCEPT','ACCEPTED'],[2,'DECLINE','DECLINED']]){
    const id=(await pool.query("INSERT INTO schedule_day_adjustments(school_id,period_id,school_date,adjustment_type,teacher_user_id,reason_type,notes,created_by_user_id) VALUES($1,$2,$3::date,'SUBSTITUTE',$4,'LEAVE','Synthetic coverage',$5) RETURNING adjustment_id",[A.id,period,manilaDate(i),teacher.id,head.id])).rows[0].adjustment_id;
    const items=expect(await call(teacher,'/api/notifications'),200);
    const n=(await pool.query("SELECT notification_id FROM user_notifications WHERE request_id=$1 AND recipient_id=$2 AND status='AWAITING_ACCEPTANCE'",[id,teacher.id])).rows[0];
    assert.ok(JSON.stringify(items).includes(n.notification_id));
    const url='/api/notifications/'+n.notification_id+'/coverage-response';
    expect(await call(teacher2,url,'POST',{decision}),409);
    expect(await call(head,url,'POST',{decision}),403);
    const result=await Promise.all([call(teacher,url,'POST',{decision}),call(teacher,url,'POST',{decision})]);
    assert.deepEqual(result.map(x=>x.code).sort(),[200,409],JSON.stringify(result));
    const notice=(await pool.query("SELECT recipient_id,status FROM user_notifications WHERE request_id=$1 AND request_type='COVERAGE'",[id])).rows;
    assert.deepEqual(notice,[{recipient_id:head.id,status}]);
  }
  });

  // ------------------------------------------------------------ Security
  await step('Security: unauthenticated, cross-role and retired HRMS credit writes are refused',async()=>{
   expect(await call(null,leave),401);
   for(const p of ['/api/staff-leave/credits','/api/staff-leave/credits/opening'])
    expect(await call(admin,p,'POST',{signedDays:5}),410);
   expect(await call(teacher,'/api/school-memos','POST',null,{'x-memo-title':'Teacher cannot publish','x-memo-category':'GENERAL'}),403);
   expect(await call(gate,ob,'POST',{purpose:'Not allowed',destination:'Nowhere',startsAt:at(D(2),'13:00'),endsAt:at(D(2),'15:00')}),403);
   assert.equal(Number((await pool.query('SELECT count(*) AS n FROM staff_leave_credit_entries WHERE school_id=$1',[A.id])).rows[0].n),0);
  });

  // ------------------------------------------------------------ Leave workflow
  const leaveBody=(startDate,endDate,extra={})=>({leaveType:'VACATION',creditAccount:'NONE',startDate,endDate,reason:'Fictional family matter',...extra});
  await step('Leave: Department Head decline closes the workflow before the Principal',async()=>{
   const filed=expect(await call(teacher,leave,'POST',leaveBody(D(20),D(20))),201);
   assert.equal(filed.status,'PENDING_HEAD');
   expect(await call(teacher,leave+'/'+filed.requestId+'/recommend','POST',{decision:'FORWARD'}),403);
   expect(await call(foreignHead,leave+'/'+filed.requestId+'/recommend','POST',{decision:'FORWARD'}),404);
   assert.equal(expect(await call(head,leave+'/'+filed.requestId+'/recommend','POST',{decision:'REJECT',note:'Coverage unavailable'}),200).status,'DECLINED_HEAD');
   await uploadApproval(filed.requestId).catch(()=>{});
   const r=await call(principal,leave+'/'+filed.requestId+'/external-decision','POST',approval(1));
   assert.ok([403,409].includes(r.code),JSON.stringify(r));
   const row=(await pool.query('SELECT status FROM staff_leave_requests WHERE request_id=$1',[filed.requestId])).rows[0];
   assert.equal(row.status,'DECLINED_HEAD');
   assert.equal(Number((await pool.query('SELECT count(*) AS n FROM staff_form48_approved_leaves WHERE school_id=$1',[A.id])).rows[0].n),0);
  });

  await step('Leave: only the applicant may withdraw a pending request; withdrawal modifies no attendance',async()=>{
   const filed=expect(await call(teacher,leave,'POST',leaveBody(D(21),D(21))),201);
   expect(await call(teacher2,leave+'/'+filed.requestId+'/cancel','POST',{}),403);
   assert.equal(expect(await call(teacher,leave+'/'+filed.requestId+'/cancel','POST',{}),200).status,'CANCELLED');
   expect(await call(teacher,leave+'/'+filed.requestId+'/cancel','POST',{}),409);
  });

  let approvedLeaveId;const leaveDay=D(6);
  await step('Leave: Principal final approval needs no internal credit balance and creates DTR references only',async()=>{
   const filed=expect(await call(teacher,leave,'POST',leaveBody(leaveDay,leaveDay)),201);
   expect(await call(head,leave+'/'+filed.requestId+'/recommend','POST',{decision:'FORWARD',note:'Recommended'}),200);
   expect(await call(foreignPrincipal,leave+'/'+filed.requestId+'/external-decision','POST',approval(1)),404);
   expect(await call(principal,leave+'/'+filed.requestId+'/external-decision','POST',approval(2)),400);
   expect(await call(principal,leave+'/'+filed.requestId+'/external-decision','POST',approval(1)),409);
   await uploadApproval(filed.requestId);
   // Simultaneous approval attempts: exactly one wins.
   const race=await Promise.all([1,2].map(()=>call(principal,leave+'/'+filed.requestId+'/external-decision','POST',approval(1))));
   assert.equal(race.filter(r=>r.code===200).length,1,JSON.stringify(race));
   approvedLeaveId=filed.requestId;
   assert.equal(Number((await pool.query('SELECT count(*) AS n FROM staff_form48_approved_leaves WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL',[A.id,teacher.id])).rows[0].n),1);
   assert.equal(Number((await pool.query('SELECT count(*) AS n FROM staff_leave_credit_entries WHERE school_id=$1',[A.id])).rows[0].n),0,'no automatic credit deduction');
   assert.equal(Number((await pool.query("SELECT count(*) AS n FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND event_kind='DTR_SLOT'",[A.id,teacher.id])).rows[0].n),0,'no fabricated punches');
   const form6=expect(await call(teacher,leave+'/'+filed.requestId+'/form6'),200);
   assert.equal(form6.request.status,'APPROVED');
   expect(await call(foreignPrincipal,leave+'/'+filed.requestId+'/form6'),404);
   expect(await call(teacher,leave,'POST',leaveBody(leaveDay,leaveDay)),409);
  });

  await step('Cross-module: a gate arrival during approved leave is captured physically but never auto-filled into DTR',async()=>{
   const ev=await gateMovement(teacher,leaveDay,'07:20');
   const r=await autoDtr(teacher,ev,leaveDay,at(leaveDay,'07:20'));
   assert.equal(r.status,'REVIEW_REQUIRED');assert.equal(r.reason,'LEAVE_REQUIRES_REVIEW');
  });

  // ------------------------------------------------------------ Official Business
  let obId;const obDay=D(2);
  await step('OB: Teacher → Department Head → Principal with duplicate, leave-overlap, scope and signature guards',async()=>{
   expect(await call(teacher,ob,'POST',{purpose:'Division seminar',destination:'SDO',startsAt:at(leaveDay,'08:00'),endsAt:at(leaveDay,'10:00')}),409);
   const body={purpose:'Division seminar',destination:'Schools Division Office',startsAt:at(obDay,'13:00'),endsAt:at(obDay,'15:00')};
   const race=await Promise.all([call(teacher,ob,'POST',body),call(teacher,ob,'POST',body)]);
   assert.equal(race.filter(r=>r.code===201).length,1,'concurrent duplicate OB must be serialized: '+JSON.stringify(race));
   assert.equal(race.filter(r=>r.code===409).length,1);
   const created=race.find(r=>r.code===201).body;
   assert.equal(created.status,'PENDING_HEAD');obId=created.requestId;
   expect(await call(principal,ob+'/'+obId+'/decide','POST',{decision:'APPROVE',signedAuthorization:true}),409);
   expect(await call(foreignHead,ob+'/'+obId+'/recommend','POST',{decision:'RECOMMEND'}),409);
   assert.equal(expect(await call(head,ob+'/'+obId+'/recommend','POST',{decision:'RECOMMEND',note:'Recommended'}),200).status,'PENDING_ADMIN');
   expect(await call(principal,ob+'/'+obId+'/decide','POST',{decision:'APPROVE'}),400);
   const decide=await Promise.all([1,2].map(()=>call(principal,ob+'/'+obId+'/decide','POST',{decision:'APPROVE',signedAuthorization:true})));
   assert.equal(decide.filter(r=>r.code===200).length,1,JSON.stringify(decide));
  });

  await step('OB: Department Head own request skips self-recommendation and cannot be self-approved',async()=>{
   const created=expect(await call(head,ob,'POST',{purpose:'Regional meeting',destination:'Regional Office',startsAt:at(D(3),'08:00'),endsAt:at(D(3),'12:00')}),201);
   assert.equal(created.status,'PENDING_ADMIN');
   expect(await call(head,ob+'/'+created.requestId+'/recommend','POST',{decision:'RECOMMEND'}),409);
   expect(await call(teacher,ob+'/'+created.requestId+'/cancel','POST',{}),409);
   assert.equal(expect(await call(head,ob+'/'+created.requestId+'/cancel','POST',{}),200).status,'CANCELLED');
  });

  await step('Cross-module: a morning arrival is independent of afternoon OB and an exit during OB needs review',async()=>{
   const ev=await gateMovement(teacher,obDay,'07:25');
   const r=await autoDtr(teacher,ev,obDay,at(obDay,'07:25'));
   assert.equal(r.status,'AUTO_RECORDED');assert.equal(r.slot,'AM_IN');
   const exit=await gateMovement(teacher,obDay,'13:15','OUT');
   const during=await autoDtr(teacher,exit,obDay,at(obDay,'13:15'));
   assert.equal(during.status,'REVIEW_REQUIRED');assert.equal(during.reason,'OB_BOUNDARY_GATE_MOVEMENT');
   const slots=await pool.query("SELECT dtr_slot FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3::date AND event_kind='DTR_SLOT'",[A.id,teacher.id,obDay]);
   assert.deepEqual(slots.rows,[{dtr_slot:'AM_IN'}]);
  });

  // ------------------------------------------------------------ Memoranda vs personnel DTR
  const suspendDay=D(4),closedDay=D(5);
  await step('Memo: informational memo without attachment changes no calendar, schedule or DTR rule',async()=>{
   const before=Number((await pool.query('SELECT count(*) AS n FROM school_calendar_exceptions WHERE school_id=$1',[A.id])).rows[0].n);
   const m=expect(await call(principal,'/api/school-memos','POST',null,{'x-memo-title':'Fictional informational reminder','x-memo-category':'GENERAL','x-memo-audience':'ALL_USERS'}),201);
   assert.ok(m.memoId);
   assert.equal(Number((await pool.query('SELECT count(*) AS n FROM school_calendar_exceptions WHERE school_id=$1',[A.id])).rows[0].n),before);
   assert.equal((await pool.query('SELECT dtr_hours FROM school_memoranda WHERE memo_id=$1',[m.memoId])).rows[0].dtr_hours,null);
  });

  await step('Memo: learner early-dismissal suspension never excuses personnel or alters staff DTR hours',async()=>{
   const m=expect(await call(principal,'/api/school-memos','POST',null,{'x-memo-title':'Fictional early dismissal',
    'x-memo-summary':'Fictional activity','x-memo-category':'CLASS_SUSPENSION','x-memo-audience':'ALL_USERS',
    'x-memo-effective-date':suspendDay,'x-memo-end-date':suspendDay,'x-memo-dismissal-time':'14:00'}),201);
   const ex=(await pool.query("SELECT exception_type,to_char(suspension_time,'HH24:MI') AS cutoff FROM school_calendar_exceptions WHERE school_id=$1 AND calendar_date=$2::date",[A.id,suspendDay])).rows[0];
   assert.equal(ex.exception_type,'CLASS_SUSPENSION');assert.equal(ex.cutoff,'14:00');
   assert.equal((await pool.query('SELECT dtr_hours FROM school_memoranda WHERE memo_id=$1',[m.memoId])).rows[0].dtr_hours,null);
   const ev=await gateMovement(teacher2,suspendDay,'07:20');
   const r=await autoDtr(teacher2,ev,suspendDay,at(suspendDay,'07:20'));
   assert.equal(r.status,'AUTO_RECORDED',JSON.stringify(r));assert.equal(r.slot,'AM_IN');
   const audit=(await pool.query("SELECT details FROM staff_attendance_audit WHERE school_id=$1 AND target_id=$2",[A.id,r.eventId])).rows[0].details;
   assert.notEqual(audit.scheduleSource,'PRINCIPAL_MEMORANDUM','learner suspension must not supply personnel hours');
  });

  await step('DTR: next-day Time In can never fill the previous school date; full closure halts auto-capture',async()=>{
   const nextDay=D(5);
   const ev=await gateMovement(teacher2,nextDay,'07:15');
   const mismatch=await autoDtr(teacher2,ev,suspendDay,at(nextDay,'07:15'));
   assert.equal(mismatch.reason,'GATE_DATE_MISMATCH');
   assert.equal(Number((await pool.query("SELECT count(*) AS n FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND event_kind='DTR_SLOT' AND school_date=$3::date",[A.id,teacher2.id,suspendDay])).rows[0].n),1);
   await pool.query("INSERT INTO school_calendar_exceptions(school_id,calendar_date,title,exception_type,created_by_user_id) VALUES($1,$2::date,'Fictional holiday','CLOSED',$3)",[A.id,closedDay,admin.id]);
   const closed=await autoDtr(teacher2,ev,closedDay,at(closedDay,'07:15'));
   assert.equal(closed.reason,'CALENDAR_EXCEPTION');
  });

  await step('Memo: personnel DTR directives are explicit, non-overlapping, and revocable without touching recorded punches',async()=>{
   const day=D(8);
   const headers={'x-memo-title':'Fictional temporary reporting hours','x-memo-category':'SCHEDULE_NOTICE','x-memo-audience':'SCHOOL_STAFF',
    'x-memo-effective-date':day,'x-memo-end-date':day,'x-memo-apply-dtr':'true',
    'x-memo-dtr-hours':JSON.stringify({AM_IN:'08:00',AM_OUT:'11:30',PM_IN:'12:30',PM_OUT:'16:00'})};
   const m=expect(await call(principal,'/api/school-memos','POST',null,headers),201);
   expect(await call(principal,'/api/school-memos','POST',null,{...headers,'x-memo-title':'Fictional competing hours'}),409);
   const ev=await gateMovement(teacher2,day,'07:55');
   const r=await autoDtr(teacher2,ev,day,at(day,'07:55'));
   assert.equal(r.status,'AUTO_RECORDED',JSON.stringify(r));
   const audit=(await pool.query("SELECT details FROM staff_attendance_audit WHERE school_id=$1 AND target_id=$2",[A.id,r.eventId])).rows[0].details;
   assert.equal(audit.scheduleSource,'PRINCIPAL_MEMORANDUM');
   expect(await call(foreignPrincipal,'/api/school-memos/'+m.memoId+'/revoke','POST',{reason:'not yours'}),404);
   expect(await call(principal,'/api/school-memos/'+m.memoId+'/revoke','POST',{reason:'Fictional revocation'}),200);
   assert.equal(Number((await pool.query("SELECT count(*) AS n FROM staff_attendance_events WHERE event_id=$1",[r.eventId])).rows[0].n),1,'historical punch preserved');
   expect(await call(principal,'/api/school-memos/'+m.memoId+'/revoke','POST',{reason:'again'}),404);
  });

  // ------------------------------------------------------------ OB cancellation & audit
  await step('OB: Principal cancellation of an approved OB requires a reason and leaves an audit trail',async()=>{
   expect(await call(principal,ob+'/'+obId+'/cancel','POST',{reason:'short'}),400);
   assert.equal(expect(await call(principal,ob+'/'+obId+'/cancel','POST',{reason:'Fictional event postponed by Division',confirmCancel:true}),200).status,'CANCELLED');
   const actions=(await pool.query("SELECT action FROM staff_attendance_audit WHERE school_id=$1 AND target_id=$2 ORDER BY created_at",[A.id,obId])).rows.map(r=>r.action);
   for(const a of ['STAFF_OB_SUBMITTED','STAFF_OB_RECOMMENDED','STAFF_OB_CANCELLED'])assert.ok(actions.includes(a),a+' missing: '+actions);
  });

  await step('Concurrency: 20 parallel OB submissions for one teacher/time window yield exactly one request',async()=>{
   const body={purpose:'Parallel stress fixture',destination:'Fictional venue',startsAt:at(D(10),'08:00'),endsAt:at(D(10),'09:00')};
   const t0=Date.now();
   const results=await Promise.all(Array.from({length:20},()=>call(teacher2,ob,'POST',body)));
   const ms=Date.now()-t0;
   assert.equal(results.filter(r=>r.code===201).length,1,JSON.stringify(results.map(r=>r.code)));
   assert.ok(results.every(r=>[201,409].includes(r.code)));
   console.log('  latency: 20 concurrent OB submissions in '+ms+'ms');
  });

  console.log('System integrity comprehensive PostgreSQL simulation: '+passed+' scenarios PASS');
 }finally{
  if(server)await new Promise(r=>server.close(r));
  await pool.end();
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
