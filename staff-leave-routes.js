'use strict';
const {randomUUID,createHash}=require('node:crypto');
const express=require('express');
const {dateKey,certifiedSession,prescribedLeaveDays}=require('./staff-leave-sessions');
const {parseRevision,planRevision}=require('./staff-leave-revisions');
const {lockStaffAuthorization,approvedObOverlapsLeave}=require('./attendance-authorization-conflicts');
const {parseRequest,positiveDays,dateOk,dateSpan,canView,nextStatus,allowReviewer}=require('./staff-leave-policy');
const {notifyLeaveTransition,statusLabelFor}=require('./staff-leave-inbox');
const {reopenAffectedSubstituteCoverages}=require('./teacher-availability');
const {queueCoverageOffer,closeStale,cancelPendingOffers,flushExpiredIfNeeded,activateOffer,activateLeaveOffer}=require('./coverage-acknowledgment');
const coverage=require('./staff-leave-coverage');
const {SCHEMES,manilaToday,sickFilingBasis,sickAccountForScheme,requiredSickEvidence}=
 require('./staff-leave-deped-sick');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ROLES=['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'];
const sqlErr=(res,error)=>{console.error('DepEd leave workflow:',error.message);return res.status(503).json({error:'Leave management is temporarily unavailable. No attendance record was modified.'});};
function registerStaffLeaveRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const auth=[authenticateSchoolClient,requireSchoolRoles(...ROLES)];
 const audit=(c,req,action,id,details)=>c.query(
  'INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',
  [req.auth.schoolId,req.auth.userId,action,'STAFF_LEAVE_REQUEST',id,JSON.stringify(details)]);
 const rosterSql='SELECT r.*,to_char(r.start_date,\'YYYY-MM-DD\') AS start_date,to_char(r.end_date,\'YYYY-MM-DD\') AS end_date,u.role AS requester_role,u.display_name AS staff_name, u.teacher_position AS staff_position, u.department_id AS current_department_id, s.school_name, d.department_name, '+coverage.COVERAGE_SCOPE_SQL+' AS coverage_applicable '+
  'FROM staff_leave_requests r JOIN school_users u ON u.school_id=r.school_id AND u.user_id=r.staff_user_id '+
  'JOIN schools s ON s.school_id=r.school_id LEFT JOIN school_departments d ON d.school_id=r.school_id AND d.department_id=r.department_id ';
 const find=async(c,req,id,lock=false)=>{
  const q=await c.query(rosterSql+' WHERE r.school_id=$1 AND r.request_id=$2'+(lock?' FOR UPDATE OF r':''),
   [req.auth.schoolId,id]);
  return q.rows[0]||null;
 };
 async function getStaff(req,res,id,lock=false,c=pool){
  if(!UUID.test(id)){res.status(400).json({error:'Valid request ID required.'});return null;}
  const row=await find(c,req,id,lock);
  if(!row){res.status(404).json({error:'Leave request not found.'});return null;}
  if(!canView(req.auth.role,req.auth.userId,req.auth.departmentId,row) &&
     !(req.auth.role==='DEPARTMENT_HEAD'&&row.requester_role==='SCHOOL_ADMIN'&&row.status==='PENDING_EXTERNAL')){
   res.status(403).json({error:'Leave request is outside your permitted scope.'});return null;
  }
  return row;
 }
 const printable=r=>({
  requestId:r.request_id,staffUserId:r.staff_user_id,staffName:r.staff_name,staffRole:r.requester_role,
  staffPosition:r.staff_position||'',departmentName:r.department_name||'',schoolName:r.school_name,
  coverageApplicable:r.coverage_applicable!==false,
  leaveType:r.leave_type,creditAccount:r.credit_account,startDate:r.start_date,
  endDate:r.end_date,leaveSession:r.leave_session||'FULL',reason:r.reason,details:r.details,commutation:r.commutation,
  status:r.status,statusLabel:statusLabelFor(r),filingBasis:r.filing_basis||'STANDARD',submittedAt:r.submitted_at,headNote:r.head_note||'',
  adminNote:r.admin_note||'',disapprovalReason:r.status==='REJECTED'&&!r.external_reference?r.admin_note||'':'',certifiedWorkingDays:r.certified_working_days,
  externalReference:r.external_reference||'',externalApprover:r.external_approver||'',
  externalApproverPosition:r.external_approver_position||'',externalApprovedOn:r.external_approved_on,
  headReviewedAt:r.head_decided_at,adminReviewedAt:r.admin_reviewed_at,
  verifiedAt:r.verified_at,revision:r.revision
 });
 app.get('/api/staff-leave/my/status',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  try{
   const leave=await require('./staff-approved-leave-status').getStaffLeaveStatus(
    pool,req.auth.schoolId,req.auth.userId);
   return res.json({leave});
  }catch(error){return sqlErr(res,error);}
 });
 app.get('/api/staff-leave/requests',...auth,async(req,res)=>{
  try{
   let where='WHERE r.school_id=$1',args=[req.auth.schoolId];
   if(['TEACHER','PRINCIPAL'].includes(req.auth.role)){where+=' AND r.staff_user_id=$2';args.push(req.auth.userId);}
   if(req.auth.role==='DEPARTMENT_HEAD'){
    where+=' AND (r.staff_user_id=$2 OR r.department_id=$3)';
    args.push(req.auth.userId,req.auth.departmentId||null);
   }
   const rows=await pool.query(rosterSql+' '+where+' ORDER BY r.submitted_at DESC LIMIT 200',args);
   res.json({requests:rows.rows.map(printable)});
  }catch(e){sqlErr(res,e);}
 });
 app.get('/api/staff-leave/overlaps',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.role!=='SCHOOL_ADMIN')
   return res.status(403).json({error:'Only the school administrator may review school-wide leave attendance overlaps.'});
  const date=String(req.query?.date||require('./staff-lunch-routes').manilaDate());
  if(!dateOk(date))return res.status(400).json({error:'Select a valid Philippine school date.'});
  try{
   // A physical visit or punch during an approved leave session is an audit exception,
   // not proof of return to duty and never an automatic DTR time punch.
   const data=await pool.query(
    "WITH movement AS ("+
    " SELECT e.staff_user_id AS staff_id,e.occurred_at,e.dtr_slot FROM staff_attendance_events e "+
    " WHERE e.school_id=$1 AND e.school_date=$2::date AND e.event_kind IN ('GATE_MOVEMENT','DTR_SLOT') "+
    "   AND e.verification_status='VERIFIED' "+
    " UNION ALL SELECT t.teacher_user_id,t.occurred_at,NULL::text AS dtr_slot FROM teacher_gate_events t "+
    " WHERE t.school_id=$1 AND t.school_date=$2::date AND t.photo_verified=TRUE "+
    "   AND NOT EXISTS (SELECT 1 FROM staff_attendance_events e WHERE e.school_id=t.school_id "+
    "    AND e.legacy_gate_event_id=t.event_id)) "+
    " SELECT m.staff_id AS \"staffUserId\",u.display_name AS \"staffName\", "+
    " COUNT(*)::int AS \"movementCount\", "+
    " to_char(MIN(m.occurred_at) AT TIME ZONE 'Asia/Manila','HH24:MI') AS \"firstMovement\", "+
    " to_char(MAX(m.occurred_at) AT TIME ZONE 'Asia/Manila','HH24:MI') AS \"lastMovement\" "+
    " FROM movement m JOIN school_users u ON u.school_id=$1 AND u.user_id=m.staff_id "+
    " WHERE EXISTS(SELECT 1 FROM staff_form48_approved_leaves l "+
    " WHERE l.school_id=$1 AND l.staff_user_id=m.staff_id AND l.revoked_at IS NULL "+
    " AND l.start_date<=$2::date AND l.end_date>=$2::date "+
    " AND (COALESCE(l.leave_session,'FULL')='FULL' "+
    "   OR (m.dtr_slot IS NOT NULL AND m.dtr_slot LIKE l.leave_session || '_%') "+
    "   OR (m.dtr_slot IS NULL AND (l.session_start IS NULL OR l.session_end IS NULL "+
    "       OR ((m.occurred_at AT TIME ZONE 'Asia/Manila')::time >= l.session_start "+
    "           AND (m.occurred_at AT TIME ZONE 'Asia/Manila')::time <= l.session_end))))) "+
    " GROUP BY m.staff_id,u.display_name ORDER BY u.display_name LIMIT 100",
    [req.auth.schoolId,date]);
   return res.json({schoolDate:date,overlaps:data.rows,
    notice:'Read-only exception list. Original gate movements and approved leave remain unchanged.'});
  }catch(err){return sqlErr(res,err);}
 });
 app.get('/api/staff-leave/requests/:id/form6',...auth,async(req,res)=>{
  try{
   const row=await getStaff(req,res,req.params.id);
   if(!row)return;
   // This is a prefill dataset. Any missing salary, balances, or signatures remain blank.
   const credits={rows:[]}; // Official balances are maintained exclusively by HR.
   const days=await pool.query(
    'SELECT COUNT(*)::int AS estimated FROM generate_series($2::date,$3::date,interval \'1 day\') AS dates(day) '+
    'LEFT JOIN school_operating_days op ON op.school_id=$1 AND op.weekday=EXTRACT(DOW FROM dates.day)::int '+
    'LEFT JOIN school_calendar_exceptions ce ON ce.school_id=$1 AND ce.calendar_date=dates.day::date '+
    "WHERE (COALESCE(op.is_operating_day,FALSE)=TRUE OR ce.exception_type='OPEN') " +
    "AND ce.exception_type IS DISTINCT FROM 'CLOSED'",
    [req.auth.schoolId,row.start_date,row.end_date]);
   const estimatedBase=Number(days.rows[0]?.estimated||0);
   const estimatedDays=row.leave_session&&row.leave_session!=='FULL'?(estimatedBase>0?0.5:0):estimatedBase;
   res.json({formVersion:'CS Form No. 6 Revised 2020',request:printable(row),estimatedSchoolWorkingDays:estimatedDays,
    credits:[],creditBalanceAuthority:'EXTERNAL_HR',applicantSignature:null,certifyingOfficerSignature:null,
    recommendingOfficerSignature:null,approvingOfficerSignature:null,
    officialMonthlySalary:null});
  }catch(e){sqlErr(res,e);}
 });
 // The employee cannot self-certify a leave scheme. Roles such as TEACHER or
 // DEPARTMENT_HEAD do not prove a VSC entitlement or any reassignment.
 app.get('/api/staff-leave/my/credit-scheme',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  try{
   const q=await pool.query('SELECT leave_scheme AS "leaveScheme",hr_reference AS "hrReference",certified_at AS "certifiedAt" FROM staff_leave_credit_schemes WHERE school_id=$1 AND staff_user_id=$2',
    [req.auth.schoolId,req.auth.userId]);
   res.json({leaveScheme:q.rows[0]?.leaveScheme||'UNVERIFIED',
    hrReference:q.rows[0]?.hrReference||null,certifiedAt:q.rows[0]?.certifiedAt||null});
  }catch(e){sqlErr(res,e);}
 });
 app.post('/api/staff-leave/staff/:id/credit-scheme',...auth,async(req,res)=>{
  if(req.auth.role!=='SCHOOL_ADMIN')return res.status(403).json({error:'School Admin access required.'});
  const staffId=String(req.params.id||''),leaveScheme=String(req.body?.leaveScheme||''),
   hrReference=String(req.body?.hrReference||'').trim();
  if(!UUID.test(staffId)||!SCHEMES.includes(leaveScheme)||hrReference.length<3||hrReference.length>200)
   return res.status(400).json({error:'Select the verified leave scheme and enter the official personnel document reference.'});
  if(staffId===req.auth.userId)
   return res.status(403).json({error:'An employee cannot certify their own leave entitlement. Ask another authorized officer.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const target=await client.query(
    "SELECT 1 FROM school_users WHERE school_id=$1 AND user_id=$2 AND active=TRUE AND role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','GATE_KEEPER','PRINCIPAL') FOR SHARE",
    [req.auth.schoolId,staffId]);
   if(!target.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Active staff member not found in this school.'});}
   await client.query('INSERT INTO staff_leave_credit_schemes(school_id,staff_user_id,leave_scheme,hr_reference,certified_by_user_id,certified_at) VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(school_id,staff_user_id) DO UPDATE SET leave_scheme=EXCLUDED.leave_scheme,hr_reference=EXCLUDED.hr_reference,certified_by_user_id=EXCLUDED.certified_by_user_id,certified_at=now()',
    [req.auth.schoolId,staffId,leaveScheme,hrReference,req.auth.userId]);
   await audit(client,req,'LEAVE_CREDIT_SCHEME_CERTIFIED',staffId,{staffUserId:staffId,leaveScheme,hrReference});
   await client.query('COMMIT');
   res.json({leaveScheme,status:'HR_VERIFIED',notice:'Employee leave classification recorded for HR reference. Leave credits are managed exclusively by HR.'});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});sqlErr(res,e);}finally{client.release();}
 });
 app.post('/api/staff-leave/requests',...auth,async(req,res)=>{
  const input=parseRequest(req.body);
  if(!input)return res.status(400).json({error:'Enter a valid leave type, credit account, reason, and dates (up to 367 calendar days).'});
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[req.auth.schoolId+':leave:'+req.auth.userId]);
   const staff=await c.query('SELECT department_id,role,active FROM school_users WHERE school_id=$1 AND user_id=$2 FOR UPDATE',
    [req.auth.schoolId,req.auth.userId]);
   if(!staff.rowCount||!staff.rows[0].active){await c.query('ROLLBACK');return res.status(403).json({error:'An active school employee account is required.'});}
   const overlaps=await c.query('SELECT request_id FROM staff_leave_requests WHERE school_id=$1 AND staff_user_id=$2 AND status NOT IN (\'REJECTED\',\'CANCELLED\',\'DECLINED_HEAD\') AND start_date<=$4::date AND end_date>=$3::date AND (leave_session=\'FULL\' OR $5=\'FULL\' OR leave_session=$5) LIMIT 1',
    [req.auth.schoolId,req.auth.userId,input.startDate,input.endDate,input.leaveSession]);
   const old=await c.query('SELECT leave_id FROM staff_form48_approved_leaves WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$4::date AND end_date>=$3::date AND (leave_session=\'FULL\' OR $5=\'FULL\' OR leave_session=$5) LIMIT 1',
    [req.auth.schoolId,req.auth.userId,input.startDate,input.endDate,input.leaveSession]);
   if(overlaps.rowCount||old.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'An overlapping leave request or recorded approval already exists.'});}
   const heads=await c.query('SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND role=\'DEPARTMENT_HEAD\' AND user_id<>$3 AND active=TRUE LIMIT 1',
    [req.auth.schoolId,staff.rows[0].department_id,req.auth.userId]);
   if(req.auth.role==='TEACHER'&&!heads.rowCount){
    await c.query('ROLLBACK');return res.status(409).json({error:'Ask the School Admin to assign an active Department Head to your department before submitting leave.'});
   }
   const scheme=await c.query('SELECT leave_scheme AS "leaveScheme" FROM staff_leave_credit_schemes WHERE school_id=$1 AND staff_user_id=$2',
     [req.auth.schoolId,req.auth.userId]);
   const filingBasis=sickFilingBasis(input.leaveType,input.startDate,input.endDate,manilaToday());
   const verifiedScheme=scheme.rows[0]?.leaveScheme||'UNVERIFIED';
   // Under the regular teachers' leave scheme, birthday SPL is not an automatic
   // entitlement. Do not allow a teaching-VSC account to file as regular SPL.
   if(input.leaveType==='SPECIAL_PRIVILEGE'&&verifiedScheme==='TEACHING_VSC'){
    await c.query('ROLLBACK');
    return res.status(409).json({error:'Special Privilege Leave is generally excluded for personnel under the teaching leave system. Ask the School Admin to verify the applicable leave category instead.'});
   }
   // Client choices are proposals, never authorization to charge a different
   // employee leave-credit account. Enforce certified scheme server-side.
   const permitted=verifiedScheme==='TEACHING_VSC'?['NONE','VSC']:
    verifiedScheme==='REGULAR_VL_SL'?['NONE','VL','SL']:['NONE'];
   if(input.leaveType!=='SICK'&&input.leaveType!=='VSC'&&
      !['MATERNITY','PATERNITY'].includes(input.leaveType)&&
      !permitted.includes(input.creditAccount)){
    await c.query('ROLLBACK');
    return res.status(409).json({error:'The selected credit account is not authorized by the officially verified leave scheme. Refresh your application or ask the School Admin to verify your entitlement.'});
   }
   const creditAccount=input.leaveType==='SICK'
    ?(sickAccountForScheme(verifiedScheme)||'NONE'):input.creditAccount;
   const status=nextStatus(req.auth.role,heads.rowCount>0),id=randomUUID();
   await c.query('INSERT INTO staff_leave_requests(request_id,school_id,staff_user_id,department_id,leave_type,credit_account,start_date,end_date,reason,details,commutation,status,filing_basis,leave_session) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
    [id,req.auth.schoolId,req.auth.userId,staff.rows[0].department_id,input.leaveType,creditAccount,
     input.startDate,input.endDate,input.reason,input.details,input.commutation,status,filingBasis,input.leaveSession]);
   await audit(c,req,'LEAVE_SUBMITTED',id,{status,dates:[input.startDate,input.endDate],creditAccount,filingBasis});
   await notifyLeaveTransition(c,{schoolId:req.auth.schoolId,requestId:id,staffUserId:req.auth.userId,
    departmentId:staff.rows[0].department_id,requesterRole:staff.rows[0].role,status});
   await c.query('COMMIT');
   res.status(201).json({requestId:id,status,creditAccount,filingBasis,
    notice:filingBasis==='POST_RETURN'
     ?'Sick leave filed after the specified absence dates. The School Admin must verify actual return-to-duty date, prompt filing, supervisor notice and applicable credit records. DTR remains pending until official approval.'
     :'Leave submitted for review. The DTR is unchanged until official approval is verified.'});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});sqlErr(res,e);}
  finally{c.release();}
 });
 app.get('/api/staff-leave/requests/:id/coverage',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  try{
   const row=await getStaff(req,res,req.params.id);if(!row)return;
   const closed=!['PENDING_HEAD','PENDING_ADMIN','PENDING_EXTERNAL','APPROVED'].includes(row.status);
   if(closed||row.coverage_applicable===false)
    return res.json({applicable:false,coverage:[],limited:false,summary:{affected:0,accepted:0,confirmed:0,provisionalAccepted:0,pending:0,uncovered:0},plannedCoverage:[],canPlan:false,closed});
   const canPlan=req.auth.role==='DEPARTMENT_HEAD'&&req.auth.departmentId===row.department_id&&
    req.auth.userId!==row.staff_user_id&&(['PENDING_ADMIN','PENDING_EXTERNAL','APPROVED'].includes(row.status)||allowReviewer(req.auth.role,req.auth.userId,req.auth.departmentId,row,'HEAD'));
   const result=await coverage.preview(pool,req.auth.schoolId,row,req.auth.userId,canPlan);
   await flushExpiredIfNeeded(pool,req.auth.schoolId,result.offers);
   let plannedCoverage=[];
   if(row.status!=='APPROVED'&&row.head_user_id){
    const planned=await pool.query(`SELECT details->'coveragePlan' AS plan FROM staff_attendance_audit
     WHERE school_id=$1 AND target_id=$2 AND target_type='STAFF_LEAVE_REQUEST' AND action='LEAVE_HEAD_REVIEWED'
     AND actor_user_id=$3 ORDER BY created_at DESC,audit_id DESC LIMIT 1`,[req.auth.schoolId,row.request_id,row.head_user_id]);
    plannedCoverage=Array.isArray(planned.rows[0]?.plan)?planned.rows[0].plan:[];
   }
   const applicable=result.coverage.length>0||result.offers.length>0||plannedCoverage.length>0;
   return res.json({applicable,coverage:result.coverage,limited:result.limited,summary:result.summary,plannedCoverage,canPlan:applicable&&canPlan,provisional:row.status!=='APPROVED'});
  }catch(e){return sqlErr(res,e);}
 });
 app.post('/api/staff-leave/requests/:id/coverage',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.role!=='DEPARTMENT_HEAD'||!req.auth.departmentId)return res.status(403).json({error:'Department Head required.'});
  let choices;try{choices=coverage.parseCoveragePlan(req.body?.coveragePlan);}catch(e){return res.status(400).json({error:e.message});}
  const c=await pool.connect();
  try{
   await c.query('BEGIN');await coverage.lockCoverage(c,req.auth.schoolId);
   await closeStale(c,req.auth.schoolId);
   const row=await getStaff(req,res,req.params.id,true,c);if(!row){await c.query('ROLLBACK');return;}
   const allowedPending=['PENDING_ADMIN','PENDING_EXTERNAL'].includes(row.status)&&(row.requester_role!=='TEACHER'||Boolean(row.head_user_id));
   if((row.status!=='APPROVED'&&!allowedPending)||row.department_id!==req.auth.departmentId||row.staff_user_id===req.auth.userId){
    await c.query('ROLLBACK');return res.status(403).json({error:'Recommended or approved leave in your department required.'});
   }
   if(row.coverage_applicable===false){
    await c.query('ROLLBACK');return res.status(409).json({error:'No class coverage applies to this leave request.'});
   }
   await lockStaffAuthorization(c,req.auth.schoolId,row.staff_user_id);
   let plan;try{plan=await coverage.validatePlan(c,req.auth.schoolId,row,req.auth.userId,choices);}
   catch(e){if(e.code)throw e;await c.query('ROLLBACK').catch(()=>{});return res.status(409).json({error:e.message});}
   const session=await coverage.sessionFor(c,req.auth.schoolId,row);
   const provisional=row.status!=='APPROVED';
   const result=await coverage.applyPlan(c,req.auth.schoolId,row,req.auth.userId,plan,session,false,null,{provisional});
   await audit(c,req,'LEAVE_COVERAGE_ASSIGNED',row.request_id,{...result,provisional});
   await c.query('COMMIT');
   return res.json({...result,provisional,notice:result.pending+' coverage request(s) sent'+(provisional?' (provisional until official approval)':'')+'; '+result.unavailable+' need review.'});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});return sqlErr(res,e);}finally{c.release();}
 });
 async function stagedDecision(req,res,step){
  const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
  if(!UUID.test(req.params.id)||!['FORWARD','REJECT'].includes(decision)||note.length>1000)
   return res.status(400).json({error:'Valid request, FORWARD/REJECT decision, and short note required.'});
  if(decision==='REJECT'&&note.length<3)return res.status(400).json({error:'Give a reason when recommending disapproval.'});
  let choices;try{choices=coverage.parseCoveragePlan(req.body?.coveragePlan);}catch(e){return res.status(400).json({error:e.message});}
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   if(step==='HEAD'||decision==='REJECT')await coverage.lockCoverage(c,req.auth.schoolId);
   const row=await getStaff(req,res,req.params.id,true,c);
   if(!row){await c.query('ROLLBACK');return;}
   if(!allowReviewer(req.auth.role,req.auth.userId,req.auth.departmentId,row,step)){
    await c.query('ROLLBACK');return res.status(403).json({error:'This request cannot be reviewed at your level or by its applicant.'});
   }
   let coveragePlan=[];
   if(step==='HEAD'&&decision==='FORWARD'&&choices.length){
    await closeStale(c,req.auth.schoolId);
    try{coveragePlan=await coverage.validatePlan(c,req.auth.schoolId,row,req.auth.userId,choices);}
    catch(e){if(e.code)throw e;await c.query('ROLLBACK').catch(()=>{});return res.status(409).json({error:e.message});}
   }
   // Department Heads may stop an application from progressing internally but cannot issue a final official leave disapproval.
   // A positive recommendation proceeds to the Principal, while an internal decline closes this workflow.
   const status=step==='HEAD'?(decision==='REJECT'?'DECLINED_HEAD':'PENDING_ADMIN'):'PENDING_EXTERNAL';
   const col=step==='HEAD'?'head_user_id=$4,head_decided_at=NOW(),head_note=$5':
    'admin_user_id=$4,admin_reviewed_at=NOW(),admin_note=$5';
   await c.query('UPDATE staff_leave_requests SET status=$3,'+col+',revision=revision+1 WHERE school_id=$1 AND request_id=$2',
    [req.auth.schoolId,req.params.id,status,req.auth.userId,note]);
   let coverageRequestsSent=0,coverageUnavailable=0;
   if(step==='HEAD'&&decision==='FORWARD'&&coveragePlan.length){
    for(const choice of coveragePlan){
     const queued=await queueCoverageOffer(c,{
      schoolId:req.auth.schoolId,source:'LEAVE',requestId:row.request_id,coverageId:null,
      periodId:choice.periodId,classDate:choice.classDate,startTime:choice.startTime,endTime:choice.endTime,
      originalId:row.staff_user_id,substituteId:choice.substituteUserId,assignedBy:req.auth.userId,provisional:true
     });
     if(queued)coverageRequestsSent++;else coverageUnavailable++;
    }
   }else if(status==='DECLINED_HEAD'){
    await cancelPendingOffers(c,req.auth.schoolId,{source:'LEAVE',requestId:row.request_id});
   }
   await audit(c,req,'LEAVE_'+step+'_REVIEWED',req.params.id,{decision,status,coveragePlan,coverageRequestsSent,coverageUnavailable});
   await notifyLeaveTransition(c,{schoolId:req.auth.schoolId,requestId:row.request_id,
    staffUserId:row.staff_user_id,departmentId:row.department_id,requesterRole:row.requester_role,status});
   await c.query('COMMIT');res.json({requestId:req.params.id,status,coverageRequestsSent,coverageUnavailable});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});sqlErr(res,e);}
  finally{c.release();}
 }
 app.post('/api/staff-leave/requests/:id/cancel',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!UUID.test(req.params.id))return res.status(400).json({error:'Valid leave request required.'});
  const reason=String(req.body?.reason||'Withdrawn by applicant').trim().slice(0,500);
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await coverage.lockCoverage(c,req.auth.schoolId);
   const row=await getStaff(req,res,req.params.id,true,c);
   if(!row){await c.query('ROLLBACK');return;}
   if(String(row.staff_user_id)!==String(req.auth.userId)){
    await c.query('ROLLBACK');return res.status(403).json({error:'Only the applicant may withdraw a pending leave request.'});
   }
   if(!['PENDING_HEAD','PENDING_ADMIN','PENDING_EXTERNAL'].includes(row.status)){
    await c.query('ROLLBACK');return res.status(409).json({error:'Only pending leave requests can be withdrawn. Approved leaves require an authorized revision.'});
   }
   await c.query("UPDATE staff_leave_requests SET status='CANCELLED',revision=revision+1 WHERE school_id=$1 AND request_id=$2",
    [req.auth.schoolId,row.request_id]);
   const cancelledOffers=await cancelPendingOffers(c,req.auth.schoolId,{source:'LEAVE',requestId:row.request_id});
   await audit(c,req,'LEAVE_WITHDRAWN_BY_APPLICANT',row.request_id,{previousStatus:row.status,reason,cancelledOffers});
   await notifyLeaveTransition(c,{schoolId:req.auth.schoolId,requestId:row.request_id,
    staffUserId:row.staff_user_id,departmentId:row.department_id,requesterRole:row.requester_role,status:'CANCELLED'});
   await c.query('COMMIT');
   return res.json({requestId:row.request_id,status:'CANCELLED',notice:'Pending leave request withdrawn. No attendance record was modified.'});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});return sqlErr(res,e);}finally{c.release();}
 });
 app.post('/api/staff-leave/requests/:id/recommend',...auth,(req,res)=>stagedDecision(req,res,'HEAD'));
 app.post('/api/staff-leave/requests/:id/admin-review',...auth,(req,res)=>stagedDecision(req,res,'ADMIN'));
 app.post('/api/staff-leave/requests/:id/external-decision',...auth,async(req,res)=>{
  const decision=String(req.body?.decision||'').toUpperCase();
  const principal=req.auth.role==='PRINCIPAL';
  let reference=String(req.body?.approvalReference||'').trim(),
   approver=String(req.body?.approverName||'').trim(),
   position=String(req.body?.approverPosition||'').trim(),
   approvedOn=String(req.body?.approvedOn||''),
   days=positiveDays(req.body?.certifiedWorkingDays);
  const note=principal?'':String(req.body?.note||'').trim();
  if(!UUID.test(req.params.id)||!['APPROVE','REJECT'].includes(decision)||note.length>1000)
   return res.status(400).json({error:'Choose a valid leave request and decision.'});
  if(!principal&&req.auth.role!=='SCHOOL_ADMIN')return res.status(403).json({error:'An authorized decision maker is required.'});
  if(!principal&&req.body?.recordPrincipalDisapproval)return res.status(403).json({error:'A Principal account is required.'});
  if(!principal&&(reference.length<3||reference.length>120||approver.length<3||approver.length>120||
    position.length<3||position.length>120||!dateOk(approvedOn)||(decision==='APPROVE'&&!days)))
   return res.status(400).json({error:'Complete the official division decision details.'});
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await coverage.lockCoverage(c,req.auth.schoolId);
   const row=await getStaff(req,res,req.params.id,true,c);
   if(!row){await c.query('ROLLBACK');return;}
   if(!allowReviewer(req.auth.role,req.auth.userId,req.auth.departmentId,row,'EXTERNAL')){
    await c.query('ROLLBACK');return res.status(403).json({error:'External approval must be recorded by another authorized school officer.'});
   }
   if(row.requester_role==='PRINCIPAL'){
    const sdo=await c.query("SELECT 1 FROM principal_sdo_handoffs WHERE school_id=$1 AND kind='LEAVE' AND request_id=$2 AND submitted_at IS NOT NULL",
     [req.auth.schoolId,row.request_id]);
    const signed=await c.query("SELECT 1 FROM staff_leave_documents d JOIN school_users uploader ON uploader.school_id=d.school_id AND uploader.user_id=d.uploaded_by_user_id WHERE d.school_id=$1 AND d.request_id=$2 AND d.document_kind='APPROVAL' AND uploader.role='SCHOOL_ADMIN' AND d.uploaded_by_user_id<>$3 LIMIT 1",
     [req.auth.schoolId,row.request_id,row.staff_user_id]);
    if(!sdo.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Record the SDO submission and official receiving reference before the principal leave decision.'});}
    if(!signed.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'The principal requires a signed official approval or disapproval document before the decision can be recorded.'});}
   }
   if(principal){
    const officer=await c.query("SELECT display_name,teacher_position FROM school_users WHERE school_id=$1 AND user_id=$2 AND role='PRINCIPAL' AND active=TRUE",[req.auth.schoolId,req.auth.userId]);
    if(!officer.rows[0]?.display_name||row.head_user_id===req.auth.userId){
     await c.query('ROLLBACK');return res.status(403).json({error:'A different authorized Principal must decide this application.'});
    }
    approver=officer.rows[0].display_name;
    position=officer.rows[0].teacher_position||'School Principal';
    approvedOn=manilaToday();
    reference='AttendiGo leave '+row.request_id;
    if(decision==='APPROVE'){
     days=row.leave_session&&row.leave_session!=='FULL'?0.5:await prescribedLeaveDays(c,req.auth.schoolId,row);
     if(!days){await c.query('ROLLBACK');return res.status(409).json({error:'Ask the School Admin to verify the employee’s prescribed working days for these dates.'});}
    }
   }
   if(decision==='REJECT'){
     await c.query('UPDATE staff_leave_requests SET status=\'REJECTED\',external_reference=$3,external_approver=$4,external_approver_position=$5,external_approved_on=$6,verified_by_user_id=$7,verified_at=now(),revision=revision+1 WHERE school_id=$1 AND request_id=$2',
      [req.auth.schoolId,row.request_id,reference,approver,position,approvedOn,req.auth.userId]);
     const cancelledOffers=await cancelPendingOffers(c,req.auth.schoolId,{source:'LEAVE',requestId:row.request_id});
     await audit(c,req,'LEAVE_EXTERNAL_DISAPPROVED',row.request_id,{approvalReference:reference,cancelledOffers,...(note?{reason:note}:{})});
    await notifyLeaveTransition(c,{schoolId:req.auth.schoolId,requestId:row.request_id,
     staffUserId:row.staff_user_id,departmentId:row.department_id,requesterRole:row.requester_role,status:'REJECTED'});
    await c.query('COMMIT');
    return res.json({status:'REJECTED',notice:'Leave disapproved. The applicant has been notified.'});
   }
   const maxSpan=dateSpan(row.start_date,row.end_date);
   if(maxSpan&&days>maxSpan){
    await c.query('ROLLBACK');
    return res.status(400).json({error:'Certified working days cannot exceed the calendar span of the leave dates.'});
   }
   // Sick leave may be submitted upon return. Attendigo documents the official
   // HR reference and DTR classification without maintaining or deducting leave credits.
   let chargeAccount=row.credit_account||'NONE';
   if(row.leave_type==='SPECIAL_PRIVILEGE'){
    const schemeForSpl=await c.query('SELECT leave_scheme FROM staff_leave_credit_schemes WHERE school_id=$1 AND staff_user_id=$2',
     [req.auth.schoolId,row.staff_user_id]);
    if(schemeForSpl.rows[0]?.leave_scheme!=='REGULAR_VL_SL'||row.commutation!=='NOT_REQUESTED'||days>3){
     await c.query('ROLLBACK');
     return res.status(409).json({error:'SPL approval requires officially verified regular leave eligibility, no commutation, and no more than three certified working days. The School Admin must also verify the annual SPL allowance.'});
    }
    chargeAccount='NONE';
   }
   if(row.leave_type==='WELLNESS'){
    if(row.commutation!=='NOT_REQUESTED'||row.credit_account!=='NONE'){
     await c.query('ROLLBACK');
     return res.status(409).json({error:'Wellness Leave is non-commutable and must not deduct VL, SL or VSC credits. Reconcile this application with the School Admin.'});
    }
    chargeAccount='NONE';
   }
   if(row.leave_type==='SICK'){
    const verifiedScheme=await c.query('SELECT leave_scheme AS "leaveScheme" FROM staff_leave_credit_schemes WHERE school_id=$1 AND staff_user_id=$2',
     [req.auth.schoolId,row.staff_user_id]);
    chargeAccount=sickAccountForScheme(verifiedScheme.rows[0]?.leaveScheme);
    if(!chargeAccount){await c.query('ROLLBACK');
     return res.status(409).json({error:'The School Admin must verify whether this employee uses teaching-personnel VSC or regular VL/SL before recording official sick-leave approval.'});}
    if(requiredSickEvidence(row.leave_type,row.filing_basis,row.start_date,row.end_date)){
     const supporting=await c.query("SELECT 1 FROM staff_leave_documents WHERE school_id=$1 AND request_id=$2 AND document_kind IN ('MEDICAL','AFFIDAVIT') LIMIT 1",
      [req.auth.schoolId,row.request_id]);
     if(!supporting.rowCount){await c.query('ROLLBACK');
      return res.status(409).json({error:'Advance-filed sick leave or illness exceeding five consecutive days requires a medical certificate, or an appropriate sworn affidavit where medical consultation was not obtained. The authorized school personnel must check the document.'});}
    }
   }
   if(!principal){
   const attachment=await c.query(
    "SELECT 1 FROM staff_leave_documents WHERE school_id=$1 AND request_id=$2 AND document_kind='APPROVAL' AND uploaded_by_user_id<>$3 LIMIT 1",
    [req.auth.schoolId,row.request_id,row.staff_user_id]);
   if(!attachment.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Attach the official signed approval (PDF/JPG/PNG) uploaded by an authorized officer before certifying leave.'});}
   }
   await lockStaffAuthorization(c,req.auth.schoolId,row.staff_user_id);
   const leaveSession=row.leave_session||'FULL';
   let session=null;
   if(leaveSession!=='FULL'){
    if(days!==0.5){await c.query('ROLLBACK');return res.status(409).json({error:'The signed half-day decision must explicitly certify 0.5 day.'});}
    session=await certifiedSession(c,req.auth.schoolId,row.staff_user_id,dateKey(row.start_date),leaveSession);
    if(!session){await c.query('ROLLBACK');return res.status(409).json({error:'Confirm the prescribed working hours and any temporary memorandum for the selected half-day before approval.'});}
   }
   if(await approvedObOverlapsLeave(c,req.auth.schoolId,row.staff_user_id,row.start_date,row.end_date,session)){
    await c.query('ROLLBACK');return res.status(409).json({error:'Leave overlaps approved Official Business. Reconcile the authorizations before approving leave.'});}
   const overlap=await c.query('SELECT 1 FROM staff_form48_approved_leaves WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL AND start_date<=$4::date AND end_date>=$3::date AND (leave_session=\'FULL\' OR $5=\'FULL\' OR leave_session=$5) LIMIT 1',
    [req.auth.schoolId,row.staff_user_id,row.start_date,row.end_date,leaveSession]);
   if(overlap.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Overlapping official leave exists. Reconcile before recording approval.'});}
   if(session){
    const intervalCollision=await c.query("SELECT 1 FROM staff_form48_approved_leaves WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL AND start_date=$3::date AND leave_session<>'FULL' AND session_start<$5::time AND session_end>$4::time LIMIT 1",[req.auth.schoolId,row.staff_user_id,row.start_date,session.start,session.end]);
    if(intervalCollision.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'This half-day overlaps a previously approved session. Reconcile prescribed hours first.'});}
   }
   // Credit account is descriptive only. Never check or mutate HR balances.
   const form48id=randomUUID();
   await c.query('INSERT INTO staff_form48_approved_leaves(leave_id,school_id,staff_user_id,leave_type,start_date,end_date,approval_reference,recorded_by_user_id,credit_account,leave_session,session_start,session_end) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [form48id,req.auth.schoolId,row.staff_user_id,row.leave_type,row.start_date,row.end_date,reference,req.auth.userId,chargeAccount,leaveSession,session?.start||null,session?.end||null]);
   await c.query('UPDATE staff_leave_requests SET status=\'APPROVED\',certified_working_days=$3,external_reference=$4,external_approver=$5,external_approver_position=$6,external_approved_on=$7,verified_by_user_id=$8,verified_at=now(),form48_leave_id=$9,credit_account=$10,revision=revision+1 WHERE school_id=$1 AND request_id=$2',
    [req.auth.schoolId,row.request_id,days,reference,approver,position,approvedOn,req.auth.userId,form48id,chargeAccount]);
   let coverageResult={assigned:0,pending:0,unavailable:0};
   // Skip coverage activation only when no teaching assignment, substitute
   // obligation or existing coverage workflow is present. DTR remains separate.
   if(row.coverage_applicable!==false)try{
    await c.query('SAVEPOINT leave_coverage_activation');
    await reopenAffectedSubstituteCoverages(c,{schoolId:req.auth.schoolId,teacherUserId:row.staff_user_id,
      fromDate:row.start_date,toDate:row.end_date,sessionStart:session?.start||null,sessionEnd:session?.end||null,causeLabel:'approved leave'});
    await closeStale(c,req.auth.schoolId);
    const activeOffers=await c.query(`SELECT q.*,to_char(q.class_date,'YYYY-MM-DD') AS class_date,
     to_char(q.start_time,'HH24:MI') AS start_time,to_char(q.end_time,'HH24:MI') AS end_time
     FROM class_coverage_offers q
     WHERE q.school_id=$1 AND q.source='LEAVE' AND q.request_id=$2 AND q.status IN ('PENDING','PROVISIONAL_ACCEPTED')
     ORDER BY q.class_date,q.start_time,q.offer_id FOR UPDATE`,[req.auth.schoolId,row.request_id]);
    for(const offer of activeOffers.rows){
     if(offer.status==='PROVISIONAL_ACCEPTED'){
      const outcome=await activateOffer(c,req,offer,activateLeaveOffer);
      if(outcome.activated)coverageResult.assigned++;else coverageResult.unavailable++;
     }else{
      coverageResult.pending++;
     }
    }
    if(row.head_user_id){
     const existingKeys=await c.query(`SELECT DISTINCT period_id::text||':'||to_char(class_date,'YYYY-MM-DD') AS key
      FROM class_coverage_offers WHERE school_id=$1 AND source='LEAVE' AND request_id=$2`,[req.auth.schoolId,row.request_id]);
     const seenKeys=new Set(existingKeys.rows.map(r=>r.key));
     const proposed=await c.query(`SELECT details->'coveragePlan' AS plan FROM staff_attendance_audit
      WHERE school_id=$1 AND target_id=$2 AND target_type='STAFF_LEAVE_REQUEST'
       AND action='LEAVE_HEAD_REVIEWED' AND actor_user_id=$3
      ORDER BY created_at DESC,audit_id DESC LIMIT 1`,[req.auth.schoolId,row.request_id,row.head_user_id]);
     const plan=Array.isArray(proposed.rows[0]?.plan)?proposed.rows[0].plan:[];
     const missingPlan=plan.filter(ch=>!seenKeys.has(ch.periodId+':'+ch.classDate));
     if(missingPlan.length){
      const approvedRow={...row,status:'APPROVED',form48_leave_id:form48id};
      const extra=await coverage.applyPlan(c,req.auth.schoolId,approvedRow,row.head_user_id,missingPlan,session);
      coverageResult.assigned+=extra.assigned;
      coverageResult.pending+=extra.pending;
      coverageResult.unavailable+=extra.unavailable;
     }
    }
    await c.query('RELEASE SAVEPOINT leave_coverage_activation');
   }catch(error){
    await c.query('ROLLBACK TO SAVEPOINT leave_coverage_activation');
    await c.query('RELEASE SAVEPOINT leave_coverage_activation');
    coverageResult={assigned:0,pending:0,unavailable:null,reviewRequired:true};
    console.error('Leave coverage activation:',error.code||error.name||'unknown');
   }
   await audit(c,req,'LEAVE_COVERAGE_ACTIVATION',row.request_id,coverageResult);
   if(row.head_user_id&&(coverageResult.reviewRequired||coverageResult.unavailable>0)){
    await c.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,status,action_url)
     VALUES($1,'SCHOOL_USER',$2,'leave-coverage-review:'||$3::text,'APPROVAL','Leave class coverage requires review',
     'Some approved leave coverage assignments could not be activated or sent. Review the affected classes.','COVERAGE','NEEDS_COVERAGE','/portal.html#leaveManagement')
     ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[req.auth.schoolId,row.head_user_id,row.request_id]);
   }
   await audit(c,req,'LEAVE_EXTERNAL_APPROVED',row.request_id,{approvalReference:reference,certifiedWorkingDays:days,creditManagement:'EXTERNAL_HR',creditAccount:chargeAccount,filingBasis:row.filing_basis,form48LeaveId:form48id});
   await notifyLeaveTransition(c,{schoolId:req.auth.schoolId,requestId:row.request_id,
    staffUserId:row.staff_user_id,departmentId:row.department_id,requesterRole:row.requester_role,status:'APPROVED'});
   await c.query('COMMIT');
   res.json({status:'APPROVED',creditAccount:chargeAccount,coverage:coverageResult,
    notice:chargeAccount==='VSC'&&row.leave_type==='SICK'
     ?'Documented sick leave approved; VSC reference and VSCA Form 48 remarks recorded; HR determines deductions. Gate/DTR punches remain unchanged.'
     :'Documented leave approved and Form 48 annotation recorded. Original gate/DTR punches are unchanged.'});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});sqlErr(res,e);}
  finally{c.release();}
 });
 // Record a separately signed cancellation or early-return amendment. The
 // original authorization and raw punches are never deleted. HR manages credit balances externally.
 app.post('/api/staff-leave/requests/:id/revision',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const input=parseRevision(req.body);
  if(!UUID.test(req.params.id)||!input)return res.status(400).json({error:'A signed revision, official reference, decision date, reason and current revision are required.'});
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await coverage.lockCoverage(c,req.auth.schoolId);
   const row=await getStaff(req,res,req.params.id,true,c);
   if(!row){await c.query('ROLLBACK');return;}
   if(!allowReviewer(req.auth.role,req.auth.userId,req.auth.departmentId,row,'REVISION')){
    await c.query('ROLLBACK');return res.status(403).json({error:'Only the authorized official (or the designated Admin recording a principal SDO decision) may amend another employee’s approved leave.'});}
   if(row.revision!==input.revision){await c.query('ROLLBACK');return res.status(409).json({error:'Leave record changed. Refresh before recording a revision.'});}
   await lockStaffAuthorization(c,req.auth.schoolId,row.staff_user_id);
   const signed=await c.query(`SELECT d.document_id FROM staff_leave_documents d
    WHERE d.school_id=$1 AND d.request_id=$2 AND d.document_id=$3 AND d.document_kind='REVISION'
    AND d.uploaded_by_user_id=$4 AND NOT EXISTS(SELECT 1 FROM staff_leave_revisions v WHERE v.school_id=d.school_id AND v.document_id=d.document_id)
    FOR UPDATE OF d`,[req.auth.schoolId,row.request_id,input.documentId,req.auth.userId]);
   if(!signed.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Attach a new signed amendment or cancellation document from the authorized official.'});}
   const old=await c.query(`SELECT l.*,to_char(l.start_date,'YYYY-MM-DD') AS start_date,to_char(l.end_date,'YYYY-MM-DD') AS end_date
    FROM staff_form48_approved_leaves l WHERE l.school_id=$1 AND l.staff_user_id=$2 AND l.leave_id=$3 AND l.revoked_at IS NULL FOR UPDATE OF l`,
    [req.auth.schoolId,row.staff_user_id,row.form48_leave_id]);
   const original=old.rows[0];
   if(!original||original.start_date!==row.start_date||original.end_date!==row.end_date||original.credit_account!==row.credit_account||
     original.leave_type!==row.leave_type||(original.leave_session||'FULL')!==(row.leave_session||'FULL')){
    await c.query('ROLLBACK');return res.status(409).json({error:'Official leave and its Form 48 record do not agree. Reconcile the existing evidence first.'});}
   const plan=planRevision(row,input);
   if(!plan){await c.query('ROLLBACK');return res.status(409).json({error:'Revision is not a supported cancellation or shortening. File extensions separately.'});}
   const before={status:row.status,startDate:row.start_date,endDate:row.end_date,leaveSession:row.leave_session||'FULL',
    certifiedWorkingDays:row.certified_working_days,creditAccount:row.credit_account,approvalReference:row.external_reference,
    approverName:row.external_approver,approverPosition:row.external_approver_position,approvedOn:row.external_approved_on,form48LeaveId:row.form48_leave_id};
   await c.query('UPDATE staff_form48_approved_leaves SET revoked_at=NOW(),revoked_by_user_id=$4 WHERE school_id=$1 AND staff_user_id=$2 AND leave_id=$3 AND revoked_at IS NULL',
    [req.auth.schoolId,row.staff_user_id,row.form48_leave_id,req.auth.userId]);
   let replacementId=null;
   if(input.decision==='SHORTEN'){
    replacementId=randomUUID();
    await c.query(`INSERT INTO staff_form48_approved_leaves(leave_id,school_id,staff_user_id,leave_type,start_date,end_date,approval_reference,recorded_by_user_id,credit_account,leave_session)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'FULL')`,[replacementId,req.auth.schoolId,row.staff_user_id,row.leave_type,row.start_date,input.endDate,input.reference,req.auth.userId,row.credit_account]);
    await c.query(`UPDATE staff_leave_requests SET end_date=$3,certified_working_days=$4,form48_leave_id=$5,external_reference=$6,
      external_approver=$7,external_approver_position=$8,external_approved_on=$9,verified_by_user_id=$10,verified_at=now(),revision=revision+1
      WHERE school_id=$1 AND request_id=$2`,[req.auth.schoolId,row.request_id,input.endDate,input.days,replacementId,input.reference,input.approverName,input.approverPosition,input.approvedOn,req.auth.userId]);
   }else{
    await c.query("UPDATE staff_leave_requests SET status='CANCELLED',revision=revision+1 WHERE school_id=$1 AND request_id=$2",[req.auth.schoolId,row.request_id]);
   }
   const releasedCoverage=await coverage.removeUnusedCoverage(c,req.auth.schoolId,row,input.decision==='SHORTEN'?input.endDate:null);
   await cancelPendingOffers(c,req.auth.schoolId,{source:'LEAVE',requestId:row.request_id,afterDate:input.decision==='SHORTEN'?input.endDate:null});
   for(const entry of releasedCoverage.rows){
    await c.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,status,action_url)
     VALUES($1,'SCHOOL_USER',$2,'leave-coverage-release:'||$3::text,'SYSTEM','Temporary class coverage released',
     'A leave authorization was revised. Check your updated teaching schedule.','COVERAGE','CANCELLED','/portal.html')
     ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[req.auth.schoolId,entry.teacher_user_id,entry.adjustment_id]);
   }
   // Historical credit entries are retained unchanged; HR handles adjustments.
   const after={status:input.decision==='CANCEL'?'CANCELLED':'APPROVED',startDate:row.start_date,endDate:input.endDate,
    certifiedWorkingDays:input.days,form48LeaveId:replacementId,approvalReference:input.reference,approverName:input.approverName,
    approverPosition:input.approverPosition,approvedOn:input.approvedOn,creditAccount:plan.account};
   await c.query(`INSERT INTO staff_leave_revisions(school_id,request_id,document_id,actor_user_id,prior_revision,decision,previous_record,replacement_record,approval_reference,reason,restored_days)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11)`,
    [req.auth.schoolId,row.request_id,input.documentId,req.auth.userId,row.revision,input.decision,JSON.stringify(before),JSON.stringify(after),input.reference,input.reason,plan.restoredDays]);
   await audit(c,req,'LEAVE_AUTHORIZED_REVISION',row.request_id,{before,after,documentId:input.documentId,reason:input.reason,restoredDays:0,hrReferenceDaysReduced:plan.hrReferenceDaysReduced});
   await c.query("SELECT attendigo_notify($1,'SCHOOL_USER',$2,$3,'REQUEST',$4,$5,'Leave',$6,$7,$8,TRUE)",
    [req.auth.schoolId,row.staff_user_id,'leave:'+row.request_id+':revision:'+row.revision,'Leave decision revised','A signed leave revision was recorded. Review the updated application and DTR.',row.request_id,after.status,row.requester_role==='PRINCIPAL'?'/principal.html':'/portal.html#leaveManagement']);
   await c.query('COMMIT');
   return res.json({status:after.status,restoredDays:0,hrReferenceDaysReduced:plan.hrReferenceDaysReduced,revision:row.revision+1,notice:'Signed revision recorded. HR determines any credit adjustment; historical records and verified attendance evidence are preserved.'});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});return sqlErr(res,e);}finally{c.release();}
 });
 app.get('/api/staff-leave/staff-roster',...auth,async(req,res)=>{
  if(req.auth.role!=='SCHOOL_ADMIN')return res.status(403).json({error:'Only School Admin may view staff leave classification records.'});
  try{
   const q=await pool.query("SELECT u.user_id AS \"userId\",u.display_name AS \"displayName\",u.teacher_position AS \"position\",u.role,COALESCE(sc.leave_scheme,'UNVERIFIED') AS \"leaveScheme\",sc.hr_reference AS \"hrReference\" FROM school_users u LEFT JOIN staff_leave_credit_schemes sc ON sc.school_id=u.school_id AND sc.staff_user_id=u.user_id WHERE u.school_id=$1 AND u.active=TRUE AND u.role IN ('SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER','GATE_KEEPER','PRINCIPAL') ORDER BY u.display_name LIMIT 1000",[req.auth.schoolId]);
   res.json({staff:q.rows});
  }catch(e){sqlErr(res,e);}
 });
 app.post('/api/staff-leave/credits/opening',...auth,(_req,res)=>res.status(410).json({error:'Leave credits are managed exclusively by HR. Attendigo records attendance documentation only.'}));
 const creditArchiveNotice=(_req,res)=>res.status(410).json({error:'Consult HR for leave balances and credit claims.'});
 app.get('/api/staff-leave/credits/pending',...auth,creditArchiveNotice);
 app.get('/api/staff-leave/credits',...auth,creditArchiveNotice);
 app.post('/api/staff-leave/credits',...auth,(_req,res)=>res.status(410).json({error:'Leave credits are managed exclusively by HR. Attendigo records attendance documentation only.'}));
 app.post('/api/staff-leave/credits/:id/verify',...auth,(_req,res)=>res.status(410).json({error:'Leave credits are managed exclusively by HR. Attendigo records attendance documentation only.'}));
 // Official supporting evidence is private, tenant-scoped, access-checked and never a public asset.
 const readDocument=express.raw({type:['application/pdf','image/png','image/jpeg'],limit:'4mb'});
 const cleanFilename=s=>{
  let raw=String(s||'supporting-document');
  try{raw=decodeURIComponent(raw);}catch{}
  return raw.replace(/[^a-zA-Z0-9 ._()-]/g,'_').slice(0,120)||'supporting-document';
 };
 const contentType=req=>String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
 async function saveDocument(req,res){
  const id=String(req.params.id||''),mime=contentType(req),documentKind=String(req.headers['x-document-kind']||'').toUpperCase();
  if(!UUID.test(id)||!['application/pdf','image/png','image/jpeg'].includes(mime)||
   !['APPLICATION','MEDICAL','AFFIDAVIT','CERTIFICATION','APPROVAL','SPECIAL_ORDER','OTHER','REVISION'].includes(documentKind)||
   !Buffer.isBuffer(req.body)||req.body.length<1||req.body.length>4194304)
   return res.status(400).json({error:'Provide a valid PDF, JPG or PNG file up to 4 MB.'});
  if(!require('./principal-sdo-routes').isFile(req.body,mime))
   return res.status(400).json({error:'Provide a valid PDF, JPG or PNG file with authentic file contents.'});
  try{
   const row=await getStaff(req,res,id);
   if(!row)return;
   if(documentKind==='REVISION'){
    if(!allowReviewer(req.auth.role,req.auth.userId,req.auth.departmentId,row,'REVISION'))
     return res.status(403).json({error:'Only the authorized official may attach a signed leave revision.'});
   }else if(['APPROVED','REJECTED','CANCELLED','DECLINED_HEAD'].includes(row.status)){
    return res.status(409).json({error:'This leave decision is finalized.'});
   }
   if(documentKind==='APPROVAL'){
    if(String(req.auth.userId)===String(row.staff_user_id))
     return res.status(403).json({error:'Applicants cannot upload an official approval document for their own leave request.'});
    if(row.requester_role==='PRINCIPAL'&&req.auth.role!=='SCHOOL_ADMIN')
     return res.status(403).json({error:'Only the designated School Admin may attach a verified external decision to a principal leave request.'});
    if(row.requester_role!=='PRINCIPAL'&&!['PRINCIPAL','SCHOOL_ADMIN'].includes(req.auth.role))
     return res.status(403).json({error:'Only the authorized approving official may attach an official approval document.'});
   }
   const sha=createHash('sha256').update(req.body).digest('hex');
   const name=cleanFilename(req.headers['x-filename']);
   const saved=await pool.query(
    'INSERT INTO staff_leave_documents(school_id,request_id,credit_entry_id,uploaded_by_user_id,document_kind,filename,content_type,content,sha256) VALUES($1,$2,NULL,$3,$4,$5,$6,$7,$8) RETURNING document_id AS "documentId"',
    [req.auth.schoolId,id,req.auth.userId,documentKind,name,mime,req.body,sha]);
   await audit(pool,req,'LEAVE_DOCUMENT_UPLOADED',id,{documentId:saved.rows[0].documentId,documentKind,filename:name,sha256:sha}).catch(()=>{});
   return res.status(201).json({documentId:saved.rows[0].documentId,documentKind,filename:name});
  }catch(e){return sqlErr(res,e);}
 }
 app.post('/api/staff-leave/requests/:id/documents',...auth,readDocument,(req,res)=>saveDocument(req,res,'REQUEST'));
 app.post('/api/staff-leave/credits/:id/documents',...auth,(req,res)=>res.status(410).json({error:'Credit claims are managed by HR.'}));
 app.get('/api/staff-leave/documents/:id',...auth,async(req,res)=>{
  if(!UUID.test(req.params.id))return res.status(400).json({error:'Valid document ID required.'});
  try{
   const doc=await pool.query('SELECT d.*,r.staff_user_id AS leave_staff_id,r.department_id,r.status AS request_status,u.role AS requester_role,c.staff_user_id AS credit_staff_id FROM staff_leave_documents d LEFT JOIN staff_leave_requests r ON r.school_id=d.school_id AND r.request_id=d.request_id LEFT JOIN school_users u ON u.school_id=r.school_id AND u.user_id=r.staff_user_id LEFT JOIN staff_leave_credit_entries c ON c.school_id=d.school_id AND c.credit_entry_id=d.credit_entry_id WHERE d.school_id=$1 AND d.document_id=$2',
    [req.auth.schoolId,req.params.id]);
   if(!doc.rowCount)return res.status(404).json({error:'Document not found.'});
   const d=doc.rows[0],owner=d.leave_staff_id||d.credit_staff_id;
   const principalCanRead=req.auth.role==='PRINCIPAL'&&d.request_id&&canView('PRINCIPAL',req.auth.userId,req.auth.departmentId,{staff_user_id:d.leave_staff_id,requester_role:d.requester_role,status:d.request_status,department_id:d.department_id});
   if(req.auth.userId!==owner&&req.auth.role!=='SCHOOL_ADMIN'&&!principalCanRead&&
    !(req.auth.role==='DEPARTMENT_HEAD'&&!['MEDICAL','AFFIDAVIT'].includes(d.document_kind)&&d.department_id===req.auth.departmentId))
    return res.status(403).json({error:'Document access denied.'});
   res.set('Cache-Control','no-store, private');
   res.set('X-Content-Type-Options','nosniff');
   res.set('Content-Type',d.content_type);
   res.set('Content-Disposition','attachment; filename="'+cleanFilename(d.filename)+'"');
   return res.send(d.content);
  }catch(e){sqlErr(res,e);}
 });
 app.get('/api/staff-leave/requests/:id/documents',...auth,async(req,res)=>{
  try{
   const row=await getStaff(req,res,req.params.id);if(!row)return;
   const q=await pool.query('SELECT document_id AS "documentId",document_kind AS "documentKind",filename,uploaded_at AS "uploadedAt" FROM staff_leave_documents WHERE school_id=$1 AND request_id=$2 ORDER BY uploaded_at DESC',[req.auth.schoolId,row.request_id]);
   res.json({documents:q.rows.filter(d=>!['MEDICAL','AFFIDAVIT'].includes(d.documentKind)||['SCHOOL_ADMIN','PRINCIPAL'].includes(req.auth.role)||req.auth.userId===row.staff_user_id)});
  }catch(e){sqlErr(res,e);}
 });
 app.get('/api/staff-leave/credits/:id/documents',...auth,creditArchiveNotice);
}
module.exports={registerStaffLeaveRoutes};
