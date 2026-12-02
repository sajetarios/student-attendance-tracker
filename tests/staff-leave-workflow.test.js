'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {dateOk,dateSpan,parseRequest,positiveDays,nextStatus,allowReviewer,canView}=require('../staff-leave-policy');
const root=path.join(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
test('leave validates actual dates and rejects impossible or reversed ranges',()=>{
 assert.equal(dateOk('2026-02-30'),false);
 assert.equal(dateOk('2028-02-29'),true);
 assert.equal(dateSpan('2026-11-23','2026-11-24'),2);
 assert.equal(dateSpan('2026-11-25','2026-11-22'),null);
 assert.equal(dateSpan('2026-11-23','2028-11-25'),null);
 assert.equal(positiveDays(0),null);
 assert.equal(positiveDays(2.5),2.5);
 assert.equal(positiveDays(-1),null);
});
test('teacher VSC and maternity leave accounts cannot be misclassified',()=>{
 const base={startDate:'2026-11-23',endDate:'2026-11-24',reason:'Approved medical leave',leaveType:'SICK',creditAccount:'VSC'};
 assert.equal(parseRequest(base).creditAccount,'VSC');
 assert.equal(parseRequest({...base,leaveType:'VSC',creditAccount:'VL'}),null);
 assert.equal(parseRequest({...base,leaveType:'MATERNITY',creditAccount:'SL'}),null);
 assert.equal(parseRequest({...base,startDate:'2026-11-30',endDate:'2026-11-21'}),null);
 assert.equal(parseRequest({...base,reason:'a'}),null);
});
test('administrators cannot self-approve; department heads only recommend in their scope',()=>{
 const a='1',b='2',dept='dep-1';
 const head={staff_user_id:b,department_id:dept,status:'PENDING_HEAD',requester_role:'TEACHER'};
 assert.equal(nextStatus('SCHOOL_ADMIN',true),'PENDING_EXTERNAL');
 assert.equal(nextStatus('DEPARTMENT_HEAD',true),'PENDING_ADMIN');
 assert.equal(nextStatus('TEACHER',false),'PENDING_HEAD');
 assert.equal(allowReviewer('DEPARTMENT_HEAD',a,dept,head,'HEAD'),true);
 assert.equal(allowReviewer('DEPARTMENT_HEAD',a,'other',head,'HEAD'),false);
 assert.equal(allowReviewer('DEPARTMENT_HEAD',b,dept,head,'HEAD'),false);
 assert.equal(allowReviewer('SCHOOL_ADMIN',a,null,{...head,status:'PENDING_ADMIN'},'ADMIN'),false);
 assert.equal(allowReviewer('SCHOOL_ADMIN',b,null,{...head,status:'PENDING_ADMIN'},'ADMIN'),false);
 assert.equal(allowReviewer('SCHOOL_ADMIN',b,null,{...head,status:'PENDING_EXTERNAL'},'EXTERNAL'),false);
 assert.equal(allowReviewer('DEPARTMENT_HEAD',a,dept,{...head,status:'PENDING_EXTERNAL',requester_role:'SCHOOL_ADMIN'},'EXTERNAL'),false);
 for(const status of ['PENDING_ADMIN','PENDING_EXTERNAL']){
  const legacy={...head,status};
  assert.equal(allowReviewer('PRINCIPAL',a,null,legacy,'EXTERNAL'),false);
  assert.equal(allowReviewer('DEPARTMENT_HEAD',a,dept,legacy,'HEAD'),true);
  const pending={...legacy,head_user_id:'head',head_decided_at:'2026-11-20'};
  assert.equal(allowReviewer('PRINCIPAL',a,null,pending,'EXTERNAL'),true);
  assert.equal(allowReviewer('PRINCIPAL',b,null,pending,'EXTERNAL'),false);
  assert.equal(allowReviewer('SCHOOL_ADMIN',a,null,pending,'EXTERNAL'),false);
  assert.equal(allowReviewer('PRINCIPAL',a,null,{...pending,requester_role:'PRINCIPAL'},'EXTERNAL'),false);
 }
 assert.equal(allowReviewer('PRINCIPAL',a,null,head,'EXTERNAL'),false);
 assert.equal(canView('TEACHER',a,dept,head),false);
});
test('external approval requires evidence; HR balances and raw gate scans remain independent',()=>{
 const routes=read('staff-leave-routes.js');
 assert.match(routes,/document_kind='APPROVAL'/);
 assert.match(routes,/Leave credits are managed exclusively by HR/);
 assert.doesNotMatch(routes,/Insufficient officially verified/);
 assert.doesNotMatch(routes,/INSERT INTO staff_leave_credit_entries|UPDATE staff_leave_credit_entries/i);
 assert.match(routes,/staff_form48_approved_leaves/);
 assert.match(routes,/step==='HEAD'\?\(decision==='REJECT'\?'DECLINED_HEAD':'PENDING_ADMIN'\):'PENDING_EXTERNAL'/);
 assert.doesNotMatch(routes,/decision==='REJECT'\?'REJECTED'/);
 assert.doesNotMatch(routes,/INSERT INTO (staff_attendance_events|teacher_gate_events)/i);
 assert.doesNotMatch(routes,/UPDATE (staff_attendance_events|teacher_gate_events)/i);
 const sql=read('migrations/074_deped_leave_vsc_workflow.sql');
 assert.match(sql,/CREATE TABLE IF NOT EXISTS staff_leave_requests/);
 assert.match(sql,/CREATE TABLE IF NOT EXISTS staff_leave_credit_entries/);
 assert.match(sql,/staff_leave_final_evidence/);
 assert.doesNotMatch(sql,/ALTER TABLE staff_attendance_events/i);
 assert.doesNotMatch(sql,/ALTER TABLE teacher_gate_events/i);
});
test('Form 6 prefill keeps school-specific branding and cannot fabricate signatures or salary',()=>{
 const src=read('public/leave-form6.js'),html=read('public/leave-form6.html');
 assert.match(src,/r.schoolName/);
 assert.match(src,/r.departmentName/);
 assert.match(html,/Revised 2020/);
 assert.match(html,/Applicant \(to be supplied\)/);
 assert.match(src,/put\('salary','_________________'\)/);
});


test('principal can record a reason-only disapproval; no leave or timetable activation occurs',async()=>{
 const {registerStaffLeaveRoutes}=require('../staff-leave-routes');
 const {publicInboxRecord}=require('../staff-leave-inbox');
 const id='11111111-1111-4111-8111-111111111111',school='22222222-2222-4222-8222-222222222222',actor='33333333-3333-4333-8333-333333333333',teacher='44444444-4444-4444-8444-444444444444';
 const row={request_id:id,school_id:school,staff_user_id:teacher,requester_role:'TEACHER',status:'PENDING_ADMIN',head_user_id:'head',head_decided_at:'2026-11-20'};
 const log=[],handlers=new Map(),rows=(data=[])=>({rows:data,rowCount:data.length});
 const c={release(){},async query(sql,args=[]){
  log.push({sql,args});
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||sql.includes('pg_advisory_xact_lock'))return rows();
  if(sql.includes('FROM staff_leave_requests r JOIN school_users u'))return rows([row]);
  if(sql.includes("role='PRINCIPAL' AND active=TRUE"))return rows([{display_name:'Verified Principal',teacher_position:'Principal II'}]);
  if(sql.startsWith("UPDATE staff_leave_requests SET status='REJECTED'")){row.status='REJECTED';row.external_reference=null;row.admin_note=args[6];return rows();}
  if(sql.includes('UPDATE class_coverage_offers')||sql.includes('INSERT INTO staff_attendance_audit')||sql.includes('attendigo_notify'))return rows();
  throw Error('Unexpected SQL '+sql);
 }};
 const app={get(){},post(p,...f){handlers.set(p,f.at(-1));}};
 registerStaffLeaveRoutes(app,{connect:async()=>c},{authenticateSchoolClient:()=>{},requireSchoolRoles:()=>()=>{}});
 const invoke=async(role,userId,note)=>{const res={statusCode:200,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};
  await handlers.get('/api/staff-leave/requests/:id/external-decision')({auth:{role,userId,schoolId:school},params:{id},body:{decision:'REJECT',recordPrincipalDisapproval:true,note,approverName:'Untrusted name'}},res);return res;};
 assert.equal((await invoke('SCHOOL_ADMIN',actor,'Not approved')).statusCode,403);
 assert.equal((await invoke('PRINCIPAL',actor,' ')).statusCode,400);
 assert.equal((await invoke('PRINCIPAL',teacher,'Self approval forbidden')).statusCode,403);
 const result=await invoke('PRINCIPAL',actor,'Insufficient supporting basis');
 assert.equal(result.body.status,'REJECTED');
 const update=log.find(x=>x.sql.startsWith("UPDATE staff_leave_requests SET status='REJECTED'"));
 assert.deepEqual(update.args.slice(2,4),['Verified Principal','Principal II']);
 assert.match(update.args[4],/^\\d{4}-\\d{2}-\\d{2}$/);
 assert.equal(update.args[6],'Insufficient supporting basis');
 assert.ok(log.some(x=>x.sql.includes('UPDATE class_coverage_offers')));
 assert.ok(log.some(x=>x.sql.includes('attendigo_notify')));
 assert.ok(!log.some(x=>/INSERT INTO staff_form48_approved_leaves|INSERT INTO schedule_day_adjustments|INSERT INTO staff_attendance_events/.test(x.sql)));
 assert.equal(publicInboxRecord(row,{role:'PRINCIPAL',userId:actor}).disapprovalReason,'Insufficient supporting basis');
 assert.equal(publicInboxRecord(row,{role:'DEPARTMENT_HEAD',userId:actor}).disapprovalReason,'');
 assert.equal((await invoke('PRINCIPAL',actor,'Duplicate')).statusCode,403);
});
test('principal rejection hides and disables approval fields without changing documented SDO workflow',()=>{
 const ui=read('public/leave-approval-inbox.js');
 assert.match(ui,/showField\(working,approving,true\)/);
 assert.match(ui,/showField\(field,!direct,true\)/);
 assert.match(ui,/recordPrincipalDisapproval:true,note:reason/);
 assert.match(ui,/if\(decision==='REJECT'\)classCoverage.panel.open=false/);
 assert.match(read('staff-leave-routes.js'),/Record the SDO submission and official receiving reference/);
});
