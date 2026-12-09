'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Pool}=require('pg');
(async()=>{
 if(!process.env.TEST_DATABASE_URL)throw Error('TEST_DATABASE_URL required; never run on the production database');
 const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,ssl:false});
 const q=s=>pool.query(s);
 try{
  await q('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  await q('CREATE TABLE schools (school_id uuid primary key,school_name text)');
  await q('CREATE TABLE school_users (school_id uuid not null,user_id uuid not null,role text,display_name text,teacher_position text,active bool,department_id uuid,teacher_status text,leave_start_date date,expected_return_date date,primary key(school_id,user_id))');
  const foundation=fs.readFileSync(path.join(__dirname,'../migrations/051_staff_smart_attendance_foundation.sql'),'utf8');
  await q(foundation.slice(foundation.indexOf('CREATE TABLE staff_attendance_audit ('),foundation.indexOf('CREATE INDEX staff_attendance_audit_target_idx')));
  await q('CREATE TABLE school_departments (school_id uuid not null,department_id uuid not null,department_name text,primary key(school_id,department_id))');
  await q("CREATE TABLE staff_form48_approved_leaves(leave_id uuid primary key, school_id uuid,staff_user_id uuid,leave_type text CHECK(leave_type IN ('MATERNITY','PATERNITY','SICK','VACATION','OTHER')),start_date date,end_date date,approval_reference text,recorded_by_user_id uuid,revoked_at timestamptz)");
  await q(fs.readFileSync(path.join(__dirname,'../migrations/074_deped_leave_vsc_workflow.sql'),'utf8'));
  await q(fs.readFileSync(path.join(__dirname,'../migrations/075_department_optional_for_leave_applicant.sql'),'utf8'));
  await q(fs.readFileSync(path.join(__dirname,'../migrations/101_staff_leave_sessions_and_revisions.sql'),'utf8'));
  // Minimal scheduling projections used by the real, school-scoped leave coverage query.
  // This isolated smoke database intentionally does not run the full school timetable migrations.
  await q("CREATE TABLE class_periods (school_id uuid NOT NULL,period_id uuid NOT NULL,active bool NOT NULL,effective_from date,effective_to date,PRIMARY KEY(school_id,period_id))");
  await q("CREATE TABLE teacher_period_assignments (school_id uuid NOT NULL,period_id uuid NOT NULL,teacher_user_id uuid NOT NULL)");
  await q("CREATE TABLE teacher_period_substitutions (school_id uuid NOT NULL,period_id uuid NOT NULL,substitute_teacher_user_id uuid NOT NULL,status text NOT NULL,start_date date NOT NULL,end_date date NOT NULL)");
  await q("CREATE TABLE schedule_day_adjustments (school_id uuid NOT NULL,school_date date NOT NULL,teacher_user_id uuid,reason_type text,notes text)");
  await q("CREATE TABLE staff_ob_class_coverage (school_id uuid NOT NULL,substitute_user_id uuid,status text,class_date date NOT NULL)");
  await q("CREATE TABLE class_coverage_offers (school_id uuid NOT NULL,source text NOT NULL,request_id uuid NOT NULL)");
  const optionalDepartment=await q("SELECT is_nullable FROM information_schema.columns WHERE table_name='staff_leave_requests' AND column_name='department_id'");
  assert.equal(optionalDepartment.rows[0].is_nullable,'YES');
  await q("INSERT INTO schools VALUES('00000000-0000-4000-8000-000000000001','Test School')");
  await q("INSERT INTO school_departments VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','English')");
  await q("INSERT INTO school_users(school_id,user_id,role,display_name,teacher_position,active,department_id) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','TEACHER','Fictional Teacher','Teacher I',true,'00000000-0000-4000-8000-000000000002')");
  await q("INSERT INTO school_users(school_id,user_id,role,display_name,teacher_position,active,department_id) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','SCHOOL_ADMIN','Fictional Administrator','Principal',true,'00000000-0000-4000-8000-000000000002')");
  await q("INSERT INTO staff_leave_requests(school_id,staff_user_id,department_id,leave_type,credit_account,start_date,end_date,reason) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','SICK','VSC','2026-11-23','2026-11-24','Documented sickness')");
  // Principal applicant may have no teaching department, but cannot approve their own request.
  await q("INSERT INTO school_users(school_id,user_id,role,display_name,teacher_position,active,department_id) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000005','PRINCIPAL','Fictional Principal','Principal',true,NULL)");
  await q("INSERT INTO school_users(school_id,user_id,role,display_name,teacher_position,active,department_id) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000006','DEPARTMENT_HEAD','Fictional Head','Master Teacher',true,'00000000-0000-4000-8000-000000000002')");
  await q("INSERT INTO staff_leave_requests(school_id,staff_user_id,department_id,leave_type,credit_account,start_date,end_date,reason,status) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000005',NULL,'VACATION','NONE','2026-11-25','2026-11-26','Authorized leave application','PENDING_EXTERNAL')");
  await assert.rejects(q("INSERT INTO staff_leave_requests(school_id,staff_user_id,department_id,leave_type,credit_account,start_date,end_date,reason,leave_session) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','SICK','VSC','2026-11-23','2026-11-24','Invalid multi-day half-day','AM')"),/staff_leave_request_partial_check/i);
  await assert.rejects(q("INSERT INTO staff_form48_approved_leaves(leave_id,school_id,staff_user_id,leave_type,start_date,end_date,approval_reference,recorded_by_user_id,leave_session) VALUES(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','SICK','2026-11-23','2026-11-23','PARTIAL-INVALID','00000000-0000-4000-8000-000000000004','AM')"),/staff_form48_leave_session_check/i);
  const principalCount=await q("SELECT COUNT(*)::int AS count FROM staff_leave_requests WHERE department_id IS NULL AND status='PENDING_EXTERNAL'");
  assert.equal(principalCount.rows[0].count,1,'principal leave with no department is supported');

  // Exercise reviewer-scoped SQL against actual temporary PostgreSQL (not mocks).
  const {registerStaffLeaveInboxRoutes}=require('../staff-leave-inbox-routes');
  let handler;
  const app={get:(route,...parts)=>{if(route==='/api/staff-leave/inbox')handler=parts.at(-1);}};
  registerStaffLeaveInboxRoutes(app,pool,{authenticateSchoolClient:()=>{},requireSchoolRoles:()=>()=>{}});
  assert.equal(typeof handler,'function');
  async function inbox(role,userId,dept,filter,qString){
   let code=200,reply;
   const req={auth:{role,schoolId:'00000000-0000-4000-8000-000000000001',userId,departmentId:dept},
    query:{filter,q:qString,limit:'10',offset:'0'}};
   const res={set:()=>res,status:n=>{code=n;return res;},json:x=>{reply=x;return res;}};
   await handler(req,res);
   return {code,reply};
  }
  const adminInbox=await inbox('SCHOOL_ADMIN','00000000-0000-4000-8000-000000000004',null,'ACTION','');
  assert.equal(adminInbox.code,200,JSON.stringify(adminInbox.reply));
  assert.equal(adminInbox.reply.counts.action,1,'separate principal request visible to authorized admin');
  assert.equal(adminInbox.reply.requests.length,1);
  assert.equal(adminInbox.reply.requests[0].actions.recordOfficialDecision,true);
  assert.equal(adminInbox.reply.requests[0].coverageApplicable,false,'principal without teaching assignments has no coverage panel');
  await q("INSERT INTO class_periods VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010',true,'2026-11-01','2026-11-30')");
  await q("INSERT INTO teacher_period_assignments VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000003')");
  const headInbox=await inbox('DEPARTMENT_HEAD','00000000-0000-4000-8000-000000000006',
   '00000000-0000-4000-8000-000000000002','ACTION','Fictional');
  assert.equal(headInbox.code,200,JSON.stringify(headInbox.reply));
  assert.equal(headInbox.reply.counts.action,1);
  assert.equal(headInbox.reply.requests.length,1);
  assert.equal(headInbox.reply.requests[0].leaveType,null,'reviewer view excludes medical leave subtype');
  assert.equal(headInbox.reply.requests.some(x=>x.own),false);
  assert.equal(headInbox.reply.requests[0].coverageApplicable,true,'teacher with an overlapping assignment retains coverage workflow');
  // An administrator's role alone must not imply classroom duties, nor hide genuine assignments.
  await q("INSERT INTO staff_leave_requests(school_id,staff_user_id,department_id,leave_type,credit_account,start_date,end_date,reason,status) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','VACATION','NONE','2026-11-25','2026-11-26','Administrative leave','PENDING_EXTERNAL')");
  const adminOwn=async()=>{
   const result=await inbox('SCHOOL_ADMIN','00000000-0000-4000-8000-000000000004',null,'ALL','Fictional Administrator');
   assert.equal(result.code,200,JSON.stringify(result.reply));
   assert.equal(result.reply.requests.length,1);
   return result.reply.requests[0];
  };
  assert.equal((await adminOwn()).coverageApplicable,false,'non-teaching administrator has no coverage panel');
  await q("INSERT INTO class_periods VALUES('00000000-0000-4000-8000-000000000099','00000000-0000-4000-8000-000000000010',true,'2026-11-01','2026-11-30')");
  await q("INSERT INTO teacher_period_assignments VALUES('00000000-0000-4000-8000-000000000099','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000004')");
  assert.equal((await adminOwn()).coverageApplicable,false,'another school must not create local coverage duties');
  await q("INSERT INTO teacher_period_substitutions VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000004','ACTIVE','2026-11-25','2026-11-26')");
  assert.equal((await adminOwn()).coverageApplicable,true,'genuine temporary teaching duty remains visible');
  await q("DELETE FROM teacher_period_substitutions");
  await q("INSERT INTO teacher_period_assignments VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000004')");
  assert.equal((await adminOwn()).coverageApplicable,true,'administrator with a real teaching load retains coverage workflow');
  await q("UPDATE class_periods SET effective_to='2026-11-24' WHERE school_id='00000000-0000-4000-8000-000000000001'");
  assert.equal((await adminOwn()).coverageApplicable,false,'expired teaching assignment does not create future duties');
  await q("INSERT INTO class_coverage_offers SELECT school_id,'LEAVE',request_id FROM staff_leave_requests WHERE staff_user_id='00000000-0000-4000-8000-000000000004'");
  assert.equal((await adminOwn()).coverageApplicable,true,'existing coverage history remains accessible after timetable changes');
  console.log('School-scoped, assignment-aware leave coverage: PASS');
  console.log('Principal without department, school-scoped inbox, role actions and SQL search: PASS');

  await assert.rejects(q("UPDATE staff_leave_requests SET status='APPROVED'"),/staff_leave_final_evidence/i);
  await assert.rejects(q("INSERT INTO staff_leave_credit_entries(school_id,staff_user_id,credit_account,entry_kind,signed_days,entered_by_user_id,status,verified_by_user_id,verified_at) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','VSC','EARNED',2,'00000000-0000-4000-8000-000000000004','VERIFIED','00000000-0000-4000-8000-000000000004',now())"),/staff_leave_credits_certified/i);
  await q("INSERT INTO staff_leave_credit_entries(school_id,staff_user_id,credit_account,entry_kind,signed_days,entered_by_user_id,status) VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','VSC','EARNED',1.5,'00000000-0000-4000-8000-000000000003','PROPOSED')");
  const balance=await q("SELECT COALESCE(SUM(signed_days) FILTER(WHERE status='VERIFIED'),0)::numeric as days FROM staff_leave_credit_entries");
  assert.equal(Number(balance.rows[0].days),0,'proposed credits cannot enter the certified balance');
  const oldLeave=await q("INSERT INTO staff_form48_approved_leaves VALUES(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','VSC','2026-11-23','2026-11-24','SO-100','00000000-0000-4000-8000-000000000004',NULL) RETURNING leave_type");
  assert.equal(oldLeave.rows[0].leave_type,'VSC','DTR annotation allows VSC without changing gate slots');
  // Exercise the exact live leave-status SQL in temporary PostgreSQL.
  const {getStaffLeaveStatus,gateVisibleLeave}=require('../staff-approved-leave-status');
  await q("INSERT INTO staff_form48_approved_leaves VALUES(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','SICK',(now() AT TIME ZONE 'Asia/Manila')::date,(now() AT TIME ZONE 'Asia/Manila')::date,'TEST-TODAY','00000000-0000-4000-8000-000000000004',NULL)");
  const todayInbox=await inbox('SCHOOL_ADMIN','00000000-0000-4000-8000-000000000004',null,'ALL','');
  assert.equal(todayInbox.code,200);
  assert.equal(todayInbox.reply.counts.onLeaveToday,1,'verified active leave count is school-wide and distinct');
  const declinedInbox=await inbox('SCHOOL_ADMIN','00000000-0000-4000-8000-000000000004',null,'CLOSED_DECLINED','');
  assert.equal(declinedInbox.code,200);
  assert.equal(declinedInbox.reply.counts.closedDeclined,0);
  assert.equal(declinedInbox.reply.requests.length,0);
  const status=await getStaffLeaveStatus(pool,'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003');
  assert.equal(status.status,'ACTIVE','approved leave must be recognized on local school date');
  assert.equal(gateVisibleLeave(status).leaveType,undefined,'Gatekeeper cannot inspect leave type');
  await q("UPDATE staff_form48_approved_leaves SET revoked_at=now() WHERE approval_reference='TEST-TODAY'");
  const revokedInbox=await inbox('SCHOOL_ADMIN','00000000-0000-4000-8000-000000000004',null,'ALL','');
  assert.equal(revokedInbox.reply.counts.onLeaveToday,0,'revoked records are not counted');
  const after=await getStaffLeaveStatus(pool,'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003');
  assert.notEqual(after.approvalReference,'TEST-TODAY','revoked records cannot appear');
  console.log('Read-only leave lookup and revoked-approval rules: PASS');
  console.log('Leave schema, evidence checks, unverified credit exclusion and Form48 VSC mapping: PASS');
 }finally{await pool.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
