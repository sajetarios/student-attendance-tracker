'use strict';
const {randomUUID}=require('node:crypto');
const express=require('express');
const {approvedObConflicts}=require('./attendance-authorization-conflicts');
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const roles=['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'];
function registerStaffObRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const auth=[authenticateSchoolClient,requireSchoolRoles(...roles)];
 const respondError=(res,e)=>{console.error('Staff OB request error:',e.message);return res.status(503).json({error:'Official Business service unavailable.'});};
 const audit=(client,req,action,id,details)=>client.query(
  `INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details)
   VALUES($1,$2,$3,'STAFF_OFFICIAL_BUSINESS',$4,$5::jsonb)`,
  [req.auth.schoolId,req.auth.userId,action,id,JSON.stringify(details)]);
 const ownScope=req=>String(req.query?.scope||'').toLowerCase()==='mine';
 const scoped=(req)=>ownScope(req)?' AND o.staff_user_id=$2':req.auth.role==='DEPARTMENT_HEAD'?(req.query?.scope==='department'?' AND o.department_id=$2 AND o.staff_user_id<>$3':' AND o.department_id=$2'):' AND o.staff_user_id=$2';
 const params=(req)=>ownScope(req)?[req.auth.schoolId,req.auth.userId]:req.auth.role==='DEPARTMENT_HEAD'&&req.query?.scope==='department'?[req.auth.schoolId,req.auth.departmentId,req.auth.userId]:[req.auth.schoolId,req.auth.role==='DEPARTMENT_HEAD'?req.auth.departmentId:req.auth.userId];
 app.get('/api/staff-attendance/official-business',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.role==='DEPARTMENT_HEAD'&&!req.auth.departmentId&&!ownScope(req))return res.status(403).json({error:'Department assignment required.'});
  try{
   const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
    u.display_name AS "staffName",u.role AS "staffRole",o.department_id AS "departmentId",
    o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",
    o.status,o.submitted_at AS "submittedAt",o.decision_note AS "decisionNote",
    o.completion_status AS "completionStatus",o.completion_at AS "completionAt",
    o.completion_reason AS "completionReason",o.completion_reference AS "completionReference",
    o.completion_head_note AS "completionHeadNote",o.completion_decision_note AS "completionDecisionNote",
    o.completion_decided_at AS "completionDecidedAt",o.completion_submitted_at AS "completionSubmittedAt",
    o.head_decided_at AS "headDecidedAt",o.admin_decided_at AS "adminDecidedAt"
    FROM staff_official_business_requests o
    JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    WHERE o.school_id=$1${scoped(req)}
    ORDER BY o.submitted_at DESC LIMIT 100`,params(req));
   return res.json({requests:result.rows});
  }catch(e){return respondError(res,e);}
 });
 // PENDING_ADMIN is the legacy persisted school-authorization stage. The
 // actor for internal OB is the Principal; principal-owned SDO requests stay separate.
 // Install only the exact approved public master; no arbitrary files or employee data.
 app.post('/api/staff-attendance/official-business/locator-template',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),
  express.raw({type:'application/pdf',limit:'120kb'}),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!Buffer.isBuffer(req.body))return res.status(415).json({error:'Select the original official PDF.'});
   const {installTemplate,TEMPLATE_SHA}=require('./locator-slip');
   if(require('node:crypto').createHash('sha256').update(req.body).digest('hex')!==TEMPLATE_SHA)
    return res.status(422).json({error:'This is not the exact original DepEd Revised Annex E PDF. Select the unmodified official form.'});
   try{await installTemplate(pool,req.body);return res.json({installed:true});}
   catch(e){return respondError(res,e);}
  });
 // The official form is available only after recommendation (or direct Head filing).
 app.get('/api/staff-attendance/official-business/:id/locator-slip',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid official business request.'});
   try{
    const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
     u.display_name AS "staffName",u.teacher_position AS position,s.school_name AS "schoolName",
     o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",o.submitted_at AS "submittedAt",
     o.status,s.document_branding AS "documentBranding",d.approved_by_name AS "approvedBy",d.approved_by_position AS "approvedPosition",
     history.identity AS "approvedIdentity"
     FROM staff_official_business_requests o
     JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
     JOIN schools s ON s.school_id=o.school_id
     LEFT JOIN staff_form48_school_defaults d ON d.school_id=o.school_id
     LEFT JOIN LATERAL (SELECT details->'locatorIdentity' AS identity FROM staff_attendance_audit a
      WHERE a.school_id=o.school_id AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS'
       AND a.action='STAFF_OB_APPROVED' AND a.details ? 'locatorIdentity'
      ORDER BY a.created_at DESC LIMIT 1) history ON TRUE
     WHERE o.school_id=$1 AND o.request_id=$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
     AND (o.staff_user_id=$3 OR $4='PRINCIPAL')
     AND (o.status IN ('PENDING_ADMIN','APPROVED') OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD'))`,
     [req.auth.schoolId,req.params.id,req.auth.userId,req.auth.role]);
    if(!result.rowCount)return res.status(404).json({error:'Locator Slip is unavailable for this request or approval stage.'});
    const data=result.rows[0];
    const {documentIdentity,matiFields}=require('./mati-locator-slip');
    // Existing approvals without a saved identity keep the original Annex E.
    const identity=data.status==='APPROVED'?(data.approvedIdentity||{layout:'ANNEX_E'}):documentIdentity(data.documentBranding,data);
    if(identity.layout==='CENTRAL'){
     try{
      const {loadCentralTemplate,centralValues}=require('./central-locator-templates');
      const selected=await loadCentralTemplate(pool,identity.templateId,identity);
      const preview=req.query?.preview==='1';
      const output=await require('./locator-slip-preview').renderCentralLocator(selected.pdf_bytes,selected.mapping,!preview,centralValues(data,identity));
      res.set('Content-Type',preview?'image/png':'application/pdf');
      if(!preview)res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
      res.set('X-Content-Type-Options','nosniff');
      return res.send(output);
     }catch(e){console.error('Central Locator generation:',e.message);return res.status(e.code==='PREVIEW_BUSY'?429:422).json({error:e.code==='PREVIEW_BUSY'?e.message:'The verified division form could not be filled. Check your school identity and request details.'});}
    }
    const {getTemplate,buildLocatorSlip}=require('./locator-slip');
    let template;
    try{template=await getTemplate(pool);}catch(e){console.error('Locator Slip template:',e.message);return res.status(503).json({code:e.code==='LOCATOR_TEMPLATE_REQUIRED'?'LOCATOR_TEMPLATE_REQUIRED':'LOCATOR_TEMPLATE_UNAVAILABLE',error:e.code==='LOCATOR_TEMPLATE_REQUIRED'?e.message:'The Locator Slip master could not be verified. Contact support.'});}
    if(identity.layout==='MATI'){
     let fields;try{fields=matiFields(data,identity);}catch(e){return res.status(422).json({error:e.message});}
     try{
      const preview=req.query?.preview==='1';
      const output=await require('./locator-slip-preview').renderMatiLocator(template,fields,!preview);
      res.set('Content-Type',preview?'image/png':'application/pdf');
      if(!preview)res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
      return res.send(output);
     }catch(e){console.error('Mati Locator Slip:',e.message);return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The Mati Locator Slip could not be prepared. Verify the document fields and retry.'});}
    }
    let pdf;
    try{pdf=buildLocatorSlip(template,data);}catch(e){console.error('Locator Slip generation:',e.message);return res.status(422).json({error:e.message});}
    if(req.query?.preview==='1'){
     try{
      const {renderLocatorPreview}=require('./locator-slip-preview');
      const png=await renderLocatorPreview(pdf);
      res.set('Content-Type','image/png');
      return res.send(png);
     }catch(e){
      console.error('Locator Slip preview:',e.message);
      return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The in-app preview is temporarily unavailable. The PDF can still be downloaded.'});
     }
    }
    // Export a fresh, conventional print PDF from the same verified official page.
    // Never send the incremental source PDF to mobile viewers.
    try{pdf=await require('./locator-slip-preview').renderLocatorPrintPdf(pdf);}
    catch(e){console.error('Locator Slip print PDF:',e.message);return res.status(503).json({error:e.code==='PREVIEW_BUSY'?e.message:'The printable Locator Slip could not be prepared. Please retry.'});}
    res.set('Content-Type','application/pdf');
    res.set('Content-Disposition',(req.query?.download==='1'?'attachment':'inline')+'; filename="Locator-Slip-'+req.params.id+'.pdf"');
    res.set('X-Content-Type-Options','nosniff');
    return res.send(pdf);
   }catch(e){return respondError(res,e);}
  });
 // Preview the same half-open intervals used by the transactional authorization guard.
 async function completionConflictDetails(db,schoolId,requestIds,principalId){
  const result=await db.query(`
   WITH current_ob AS (
    SELECT o.*,GREATEST(o.ends_at,o.completion_at) AS proposed_end
    FROM staff_official_business_requests o JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    WHERE o.school_id=$1 AND o.request_id=ANY($2::uuid[]) AND o.staff_user_id<>$3
     AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN') AND o.status='APPROVED'
     AND o.completion_status IN ('PENDING_PRINCIPAL','VERIFIED')
   ), candidates AS (
    SELECT c.request_id AS "requestId",'OB'::text AS kind,other.request_id::text AS "conflictId",
     other.purpose AS label,other.starts_at AS "startsAt",
     CASE WHEN other.completion_status='VERIFIED' THEN GREATEST(other.ends_at,other.completion_at) ELSE other.ends_at END AS "endsAt",
     c.starts_at AS current_start,c.proposed_end AS current_end
    FROM current_ob c JOIN staff_official_business_requests other
     ON other.school_id=c.school_id AND other.staff_user_id=c.staff_user_id
      AND other.request_id<>c.request_id AND other.status='APPROVED'
    UNION ALL
    SELECT c.request_id,'LEAVE',l.leave_id::text,l.leave_type,
     (CASE WHEN l.leave_session='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila',
     (CASE WHEN l.leave_session='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila',
     c.starts_at,c.proposed_end
    FROM current_ob c JOIN staff_form48_approved_leaves l
     ON l.school_id=c.school_id AND l.staff_user_id=c.staff_user_id AND l.revoked_at IS NULL
    UNION ALL
    SELECT c.request_id,'LEAVE',NULL::text,'Recorded leave status',
     u.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila',
     (u.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila',
     c.starts_at,c.proposed_end
    FROM current_ob c JOIN school_users u ON u.school_id=c.school_id AND u.user_id=c.staff_user_id
     AND u.teacher_status='ON_LEAVE' AND u.leave_start_date IS NOT NULL AND u.expected_return_date IS NOT NULL
   )
   SELECT "requestId",kind,"conflictId",label,"startsAt","endsAt",
    EXTRACT(EPOCH FROM LEAST("endsAt",current_end)-GREATEST("startsAt",current_start))/60 AS "overlapMinutes"
   FROM candidates WHERE "startsAt"<current_end AND "endsAt">current_start
   ORDER BY "requestId","startsAt",kind`,[schoolId,requestIds,principalId]);
  return result.rows;
 }
 app.get('/api/principal/ob-approvals',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const history=req.query?.scope==='history';
  const offset=Math.min(100000,Math.max(0,Number.parseInt(req.query?.offset,10)||0));
  try{
   const result=await pool.query(`SELECT o.request_id AS "requestId",o.staff_user_id AS "staffUserId",
     u.display_name AS "staffName",u.role AS "staffRole",o.department_id AS "departmentId",
     o.purpose,o.destination,o.starts_at AS "startsAt",o.ends_at AS "endsAt",
     o.status,o.submitted_at AS "submittedAt",o.decision_note AS "decisionNote",
    o.completion_status AS "completionStatus",o.completion_at AS "completionAt",
    o.completion_reason AS "completionReason",o.completion_reference AS "completionReference",
    o.completion_head_note AS "completionHeadNote",o.completion_decision_note AS "completionDecisionNote",
    o.completion_decided_at AS "completionDecidedAt",o.completion_submitted_at AS "completionSubmittedAt",
     o.head_decided_at AS "headDecidedAt",o.admin_decided_at AS "decidedAt",
     CASE WHEN o.status='PENDING_ADMIN' THEN COALESCE((
      SELECT a.details->'coveragePlan' FROM staff_attendance_audit a WHERE a.school_id=o.school_id
       AND a.target_id=o.request_id AND a.target_type='STAFF_OFFICIAL_BUSINESS' AND a.action='STAFF_OB_RECOMMENDED'
      ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1),'[]'::jsonb) ELSE '[]'::jsonb END AS "coveragePlan"
    FROM staff_official_business_requests o
    JOIN school_users u ON u.school_id=o.school_id AND u.user_id=o.staff_user_id
    WHERE o.school_id=$1 AND o.staff_user_id<>$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
      AND (${history?"o.status IN ('APPROVED','REJECTED','CANCELLED') AND NOT (o.status='APPROVED' AND COALESCE(o.completion_status,'')='PENDING_PRINCIPAL')":
      "(o.status='PENDING_ADMIN' OR (o.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD') OR (o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL'))"})
    ORDER BY o.submitted_at DESC,o.request_id DESC LIMIT 21 OFFSET $3`,
    [req.auth.schoolId,req.auth.userId,offset]);
   const requests=result.rows.slice(0,20);
   const pending=requests.filter(r=>r.status==='APPROVED'&&r.completionStatus==='PENDING_PRINCIPAL');
   if(pending.length){
    try{
     const conflicts=await completionConflictDetails(pool,req.auth.schoolId,pending.map(r=>r.requestId),req.auth.userId);
     for(const r of pending)r.completionConflicts=conflicts.filter(c=>c.requestId===r.requestId);
    }catch(e){
     console.error('OB completion conflict preview:',e.message);
     for(const r of pending)r.completionConflictCheckUnavailable=true;
    }
   }
   return res.json({requests,hasMore:result.rows.length>20,offset});
  }catch(e){return respondError(res,e);}
 });

 // Read-only candidate assessment. The existing transactional assignment route
 // still revalidates eligibility and conflicts before changing a schedule.
 async function eligibleCoverageTeachers(client,{schoolId,departmentId,staffUserId,reviewerId,classDate,periodId,startTime,endTime}){
  const candidates=await client.query(`
   SELECT u.user_id AS "userId",u.display_name AS "displayName"
   FROM school_users u
   WHERE u.school_id=$1 AND u.department_id=$2 AND u.user_id<>$3 AND u.user_id<>$4
    AND $6::uuid IS NOT NULL AND u.role='TEACHER' AND u.active=TRUE AND COALESCE(u.teacher_status,'ACTIVE')='ACTIVE'
    AND 'SUBJECT_TEACHER'=ANY(COALESCE(u.teacher_designations,ARRAY[]::text[]))
    AND NOT EXISTS(SELECT 1 FROM staff_form48_approved_leaves l
     WHERE l.school_id=u.school_id AND l.staff_user_id=u.user_id AND l.revoked_at IS NULL
      AND $5::date BETWEEN l.start_date AND l.end_date
      AND (COALESCE(l.leave_session,'FULL')='FULL' OR l.session_start IS NULL OR l.session_end IS NULL
       OR ($7::time<l.session_end AND $8::time>l.session_start)))
    AND NOT EXISTS(SELECT 1 FROM staff_official_business_requests ob
     WHERE ob.school_id=u.school_id AND ob.staff_user_id=u.user_id AND ob.status='APPROVED'
      AND ob.starts_at < (($5::date+$8::time) AT TIME ZONE 'Asia/Manila')
      AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at,ob.completion_at) ELSE ob.ends_at END)
       > (($5::date+$7::time) AT TIME ZONE 'Asia/Manila'))
    AND NOT EXISTS(SELECT 1 FROM class_periods p
     WHERE p.school_id=u.school_id AND p.active=TRUE
      AND (p.effective_from IS NULL OR p.effective_from<=$5::date)
      AND (p.effective_to IS NULL OR p.effective_to>=$5::date)
      AND p.start_time<$8::time AND p.end_time>$7::time
      AND (EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id
       AND a.period_id=p.period_id AND a.school_date=$5::date AND a.teacher_user_id=u.user_id AND a.adjustment_type<>'CANCEL')
       OR (EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id
         AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $5::date)::int)
        AND (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id
         AND ta.period_id=p.period_id AND ta.teacher_user_id=u.user_id)
         OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id
          AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=u.user_id
          AND ts.status='ACTIVE' AND $5::date BETWEEN ts.start_date AND ts.end_date)))))
    AND NOT EXISTS(SELECT 1 FROM staff_ob_class_coverage c JOIN class_periods p
     ON p.school_id=c.school_id AND p.period_id=c.period_id
     WHERE c.school_id=u.school_id AND c.class_date=$5::date AND c.status='SUBSTITUTE_ASSIGNED'
      AND c.substitute_user_id=u.user_id AND p.start_time<$8::time AND p.end_time>$7::time)
   ORDER BY u.display_name,u.user_id LIMIT 150`,[schoolId,departmentId,staffUserId,reviewerId,classDate,periodId,startTime,endTime]);
  return candidates.rows;
 }
 async function affectedPendingPeriods(client,schoolId,requestId,departmentId,reviewerId){
   return client.query(`
    SELECT DISTINCT p.period_id AS "periodId",to_char(days.class_date,'YYYY-MM-DD') AS "classDate",
     p.period_name AS "periodName",p.grade_level AS "gradeLevel",p.section,
     to_char(p.start_time,'HH24:MI') AS "startTime",to_char(p.end_time,'HH24:MI') AS "endTime"
    FROM staff_official_business_requests ob
    JOIN LATERAL generate_series((ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
     (ob.ends_at AT TIME ZONE 'Asia/Manila')::date,interval '1 day') AS days(class_date) ON TRUE
    JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
     AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
     AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
    JOIN class_period_days w ON w.school_id=p.school_id AND w.period_id=p.period_id
     AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
    WHERE ob.school_id=$1 AND ob.request_id=$2 AND ob.department_id=$3 AND ob.staff_user_id<>$4
     AND ob.status IN ('PENDING_HEAD','PENDING_ADMIN')
     AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<ob.ends_at
     AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
     AND (EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE' AND a.teacher_user_id=ob.staff_user_id)
      OR (EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id
        AND ta.teacher_user_id=ob.staff_user_id)
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
        AND a.school_date=days.class_date AND a.adjustment_type='SUBSTITUTE')))
     AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
      AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND (ex.suspension_time IS NULL OR p.end_time>ex.suspension_time))))
     AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id
      AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
    ORDER BY "classDate","startTime","periodId" LIMIT 301`,[schoolId,requestId,departmentId,reviewerId]);
 }
 // Provisional plans are retained in the immutable recommendation audit, not in the active timetable.
 function coveragePlanInput(value){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>300)throw Error('Invalid proposed coverage plan.');
  const seen=new Set();
  return value.map(v=>{
   const periodId=String(v?.periodId||''),classDate=String(v?.classDate||''),substituteUserId=String(v?.substituteUserId||'');
   if(!uuid.test(periodId)||!uuid.test(substituteUserId)||!/^\d{4}-\d{2}-\d{2}$/.test(classDate))throw Error('Invalid proposed class coverage entry.');
   const key=periodId+':'+classDate;if(seen.has(key))throw Error('Duplicate proposed class coverage entry.');seen.add(key);
   return {periodId,classDate,substituteUserId};
  });
 }
 async function validateProposedCoverage(client,req,staffUserId,plan){
  if(!plan.length)return [];
  const affected=await affectedPendingPeriods(client,req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId);
  if(affected.rows.length>300)throw Error('Too many affected classes.');
  const confirmed=[];
  for(const choice of plan){
   const period=affected.rows.find(p=>p.periodId===choice.periodId&&p.classDate===choice.classDate);
   if(!period)throw Error('The affected class schedule changed. Refresh the OB review.');
   const candidates=await eligibleCoverageTeachers(client,{schoolId:req.auth.schoolId,departmentId:req.auth.departmentId,
    staffUserId,reviewerId:req.auth.userId,...period});
   const teacher=candidates.find(t=>t.userId===choice.substituteUserId);
   if(!teacher)throw Error('A selected substitute is no longer available. Refresh the coverage plan.');
   if(confirmed.some(p=>p.substituteUserId===choice.substituteUserId&&p.classDate===period.classDate&&
    p.startTime<period.endTime&&p.endTime>period.startTime))throw Error('A substitute cannot cover overlapping periods.');
   confirmed.push({...period,substituteUserId:choice.substituteUserId,substituteName:teacher.displayName});
  }
  return confirmed;
 }
 app.get('/api/staff-attendance/official-business/:id/coverage-preview',authenticateSchoolClient,
  requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!uuid.test(req.params.id)||!req.auth.departmentId)return res.status(400).json({error:'Valid OB request and department required.'});
  try{
   const request=await pool.query(`SELECT staff_user_id,department_id FROM staff_official_business_requests
    WHERE school_id=$1 AND request_id=$2 AND department_id=$3 AND staff_user_id<>$4
     AND status IN ('PENDING_HEAD','PENDING_ADMIN')`,[req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId]);
   if(!request.rowCount)return res.status(404).json({error:'Pending department request not found.'});
   const affected=await affectedPendingPeriods(pool,req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId);
   if(affected.rows.length>300)return res.status(409).json({error:'Too many affected periods to preview safely. Review this request with the schedule administrator.'});
   const coverage=[];
   for(const period of affected.rows){
    const substitutes=await eligibleCoverageTeachers(pool,{schoolId:req.auth.schoolId,departmentId:req.auth.departmentId,
     staffUserId:request.rows[0].staff_user_id,reviewerId:req.auth.userId,...period});
    coverage.push({...period,substitutes,status:'PREVIEW'});
   }
   return res.json({coverage,preview:true});
  }catch(e){return respondError(res,e);}
 });
 app.get('/api/staff-attendance/official-business/:id/coverage',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(!uuid.test(req.params.id))return res.status(400).json({error:'Valid OB request required.'});
  if(req.auth.role==='DEPARTMENT_HEAD'&&!req.auth.departmentId)
   return res.status(403).json({error:'Department assignment required.'});
  try{
   const result=await pool.query(`
    SELECT c.coverage_id AS "coverageId",c.class_date AS "classDate",
     c.period_id AS "periodId",p.period_name AS "periodName",
     p.grade_level AS "gradeLevel",p.section,
     p.start_time AS "startTime",p.end_time AS "endTime",
     c.status,c.substitute_user_id AS "substituteUserId",
     su.display_name AS "substituteName"
    FROM staff_ob_class_coverage c
    JOIN staff_official_business_requests o ON o.school_id=c.school_id
     AND o.request_id=c.request_id
    JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
    LEFT JOIN school_users su ON su.school_id=c.school_id AND su.user_id=c.substitute_user_id
    WHERE c.school_id=$1 AND c.request_id=$2
      AND ($3='PRINCIPAL' OR ($3='SCHOOL_ADMIN' AND o.staff_user_id=$5) OR ($3='DEPARTMENT_HEAD' AND o.department_id=$4)
        OR ($3='TEACHER' AND o.staff_user_id=$5))
    ORDER BY c.class_date,p.start_time LIMIT 300`,
    [req.auth.schoolId,req.params.id,req.auth.role,req.auth.departmentId||null,req.auth.userId]);
   return res.json({coverage:result.rows});
  }catch(e){return respondError(res,e);}
 });
 app.get('/api/staff-attendance/official-business/:id/coverage/:coverageId/substitutes',
  authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id)||!uuid.test(req.params.coverageId)||!req.auth.departmentId)
    return res.status(400).json({error:'Valid OB request, coverage, and department required.'});
   try{
    const result=await pool.query(`
      SELECT o.staff_user_id AS "staffUserId",o.department_id AS "departmentId",
       to_char(c.class_date,'YYYY-MM-DD') AS "classDate",p.period_id AS "periodId",
       to_char(p.start_time,'HH24:MI') AS "startTime",to_char(p.end_time,'HH24:MI') AS "endTime"
      FROM staff_ob_class_coverage c
      JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
      JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
      WHERE c.school_id=$1 AND c.request_id=$2 AND c.coverage_id=$3
       AND o.department_id=$4 AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'`,
      [req.auth.schoolId,req.params.id,req.params.coverageId,req.auth.departmentId]);
    if(!result.rowCount)return res.status(404).json({error:'Approved uncovered class not found.'});
    const substitutes=await eligibleCoverageTeachers(pool,{schoolId:req.auth.schoolId,reviewerId:req.auth.userId,...result.rows[0]});
    return res.json({substitutes});
   }catch(e){return respondError(res,e);}
  });
 async function assignApprovedCoverage(client,req,coverageId,target,substituteId,assignedBy){
  // Never overwrite a previously established schedule adjustment or attendance.
  const adjustment=await client.query(`
   INSERT INTO schedule_day_adjustments
    (adjustment_id,school_id,period_id,school_date,adjustment_type,teacher_user_id,reason_type,reason_note,created_by_user_id)
   SELECT $1,$2,$3,$4::date,'SUBSTITUTE',$5,'OFFICIAL_BUSINESS',$6,$7
   WHERE NOT EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=$2 AND e.period_id=$3 AND e.school_date=$4::date)
    AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=$2 AND f.period_id=$3 AND f.school_date=$4::date AND f.finalized=TRUE)
   ON CONFLICT (school_id,period_id,school_date) DO NOTHING
   RETURNING adjustment_id`,[randomUUID(),req.auth.schoolId,target.period_id,target.class_date,substituteId,
    'OB coverage '+req.params.id,assignedBy]);
  if(!adjustment.rowCount)return false;
  await client.query(`UPDATE staff_ob_class_coverage SET status='SUBSTITUTE_ASSIGNED',substitute_user_id=$4,
    assigned_by_user_id=$5,assigned_at=NOW()
    WHERE school_id=$1 AND request_id=$2 AND coverage_id=$3 AND status='NEEDS_COVERAGE'`,
   [req.auth.schoolId,req.params.id,coverageId,substituteId,assignedBy]);
    await client.query(`
      INSERT INTO user_notifications
       (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,status,action_url)
      SELECT $1,'SCHOOL_USER',u.user_id,'ob-coverage:'||$2::text||':'||u.user_id::text,
       'SYSTEM',CASE WHEN u.user_id=$3 THEN 'New class coverage assignment' ELSE 'Your OB class coverage assigned' END,
       CASE WHEN u.user_id=$3 THEN 'Your Department Head assigned you a class on '||$5::text||' at '||$6::text||'–'||$7::text||'. Check your schedule.'
        ELSE 'Your Department Head assigned '||sub.display_name||' to cover your class on '||$5::text||' at '||$6::text||'–'||$7::text||'. Check your OB request.' END,
       'COVERAGE','SUBSTITUTE_ASSIGNED',CASE WHEN u.user_id=$3 THEN '/portal.html' ELSE '/portal.html?view=officialBusiness' END
      FROM school_users u JOIN school_users sub ON sub.school_id=u.school_id AND sub.user_id=$3
      WHERE u.school_id=$1 AND u.user_id IN ($3,$4)
      ON CONFLICT (recipient_kind,recipient_id,event_key) DO NOTHING`,
      [req.auth.schoolId,coverageId,substituteId,target.staff_user_id,target.class_date,target.start_time,target.end_time]);
  await audit(client,req,'STAFF_OB_SUBSTITUTE_ASSIGNED',req.params.id,{coverageId,substituteUserId:substituteId,
   periodId:target.period_id,classDate:target.class_date,assignedBy});
  return true;
 }
 app.post('/api/staff-attendance/official-business/:id/coverage/:coverageId/substitute',
  authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const substituteId=String(req.body?.substituteUserId||'');
   if(!uuid.test(req.params.id)||!uuid.test(req.params.coverageId)||!uuid.test(substituteId)||
      !req.auth.departmentId)return res.status(400).json({error:'Valid OB, coverage, substitute and department required.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    // Serialize against both OB coverage and scheduling/substitution writers.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    const coverage=await client.query(`
      SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
       to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,
       o.staff_user_id,o.department_id
      FROM staff_ob_class_coverage c
      JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
      JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
      WHERE c.school_id=$1 AND c.request_id=$2 AND c.coverage_id=$3
       AND o.department_id=$4 AND o.status='APPROVED' AND c.status='NEEDS_COVERAGE'
      FOR UPDATE OF c`,[req.auth.schoolId,req.params.id,req.params.coverageId,req.auth.departmentId]);
    if(!coverage.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Approved, uncovered class in your department required.'});}
    const target=coverage.rows[0];
    if(substituteId===target.staff_user_id||substituteId===req.auth.userId){
     await client.query('ROLLBACK');return res.status(409).json({error:'Choose another eligible teacher, not yourself or the absent teacher.'});
    }
    const eligible=await client.query(`SELECT user_id FROM school_users
      WHERE school_id=$1 AND user_id=$2 AND department_id=$3
       AND role='TEACHER' AND active=TRUE AND COALESCE(teacher_status,'ACTIVE')='ACTIVE'
       AND 'SUBJECT_TEACHER'=ANY(COALESCE(teacher_designations,ARRAY[]::text[]))`,
      [req.auth.schoolId,substituteId,req.auth.departmentId]);
    if(!eligible.rowCount){await client.query('ROLLBACK');return res.status(403).json({error:'Substitute must be an active subject teacher in your department.'});}
    const {checkTeacherAvailability}=require('./teacher-availability');
    const availability=await checkTeacherAvailability(client,req.auth.schoolId,substituteId,
      target.class_date,target.start_time,target.end_time);
    if(!availability.available){
      await client.query('ROLLBACK');
      return res.status(409).json({error:availability.message||'Selected substitute teacher is unavailable during this class period.'});
    }
    // Reject overlapping recurring teaching assignments, current substitutions,
    // date-specific teacher changes, and already allocated OB coverage.
    const conflict=await client.query(`
      SELECT 1 FROM class_periods p
      WHERE p.school_id=$1 AND p.period_id<>$4 AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=$3::date)
       AND (p.effective_to IS NULL OR p.effective_to>=$3::date)
       AND p.start_time<$6::time AND p.end_time>$5::time
       AND EXISTS(SELECT 1 FROM class_period_days w WHERE w.school_id=p.school_id
        AND w.period_id=p.period_id AND w.weekday=EXTRACT(DOW FROM $3::date)::int)
       AND (
        EXISTS(SELECT 1 FROM teacher_period_assignments ta WHERE ta.school_id=p.school_id
          AND ta.period_id=p.period_id AND ta.teacher_user_id=$2)
        OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id
          AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$2
          AND ts.status='ACTIVE' AND $3::date BETWEEN ts.start_date AND ts.end_date)
        OR EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=p.school_id
          AND a.period_id=p.period_id AND a.school_date=$3::date
          AND a.teacher_user_id=$2 AND a.adjustment_type<>'CANCEL')
       )
      UNION ALL
      SELECT 1 FROM staff_ob_class_coverage c
      WHERE c.school_id=$1 AND c.class_date=$3::date AND c.period_id<>$4
       AND c.status='SUBSTITUTE_ASSIGNED' AND c.substitute_user_id=$2
       AND EXISTS(SELECT 1 FROM class_periods p WHERE p.school_id=c.school_id
        AND p.period_id=c.period_id AND p.start_time<$6::time AND p.end_time>$5::time)
      LIMIT 1`,
      [req.auth.schoolId,substituteId,target.class_date,target.period_id,
       target.start_time,target.end_time]);
    if(conflict.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Substitute has a conflicting class or coverage assignment at this time.'});}
    if(!await assignApprovedCoverage(client,req,req.params.coverageId,target,substituteId,req.auth.userId)){
     await client.query('ROLLBACK');return res.status(409).json({error:'This class already has a schedule adjustment or attendance. Review it before assigning coverage.'});
    }
    await client.query('COMMIT');
    return res.json({coverageId:req.params.coverageId,status:'SUBSTITUTE_ASSIGNED'});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 app.post('/api/staff-attendance/official-business',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const purpose=String(req.body?.purpose||'').trim(),destination=String(req.body?.destination||'').trim();
  const start=new Date(req.body?.startsAt),end=new Date(req.body?.endsAt);
  if(purpose.length<3||purpose.length>1000||destination.length<2||destination.length>300||
    !Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start||
    end.getTime()-start.getTime()>14*86400000||start.getTime()<Date.now()-86400000)
   return res.status(400).json({error:'Valid purpose, destination and OB start/end (up to 14 days) required.'});
  if(!req.auth.departmentId)return res.status(403).json({error:'A school department must be assigned before requesting OB.'});
  const id=randomUUID(),client=await pool.connect();
  try{
   await client.query('BEGIN');
   const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
   await lockStaffAuthorization(client,req.auth.schoolId,req.auth.userId);
   const dupOb=await client.query(`SELECT 1 FROM staff_official_business_requests
    WHERE school_id=$1 AND staff_user_id=$2
      AND status IN ('PENDING_HEAD','PENDING_ADMIN','APPROVED')
      AND starts_at < $4::timestamptz
      AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END) > $3::timestamptz
    LIMIT 1`,[req.auth.schoolId,req.auth.userId,start,end]);
   if(dupOb.rowCount){
    await client.query('ROLLBACK');
    return res.status(409).json({error:'An overlapping pending or approved Official Business request already exists for these dates/times.'});
   }
   const leaveOverlap=await client.query(`SELECT 1 FROM staff_form48_approved_leaves l
    WHERE l.school_id=$1 AND l.staff_user_id=$2 AND l.revoked_at IS NULL
      AND $3::timestamptz < ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN (l.end_date+1)::timestamp ELSE l.end_date+l.session_end END) AT TIME ZONE 'Asia/Manila')
      AND $4::timestamptz > ((CASE WHEN COALESCE(l.leave_session,'FULL')='FULL' THEN l.start_date::timestamp ELSE l.start_date+l.session_start END) AT TIME ZONE 'Asia/Manila')
    UNION ALL
    SELECT 1 FROM school_users u
    WHERE u.school_id=$1 AND u.user_id=$2 AND u.teacher_status='ON_LEAVE'
      AND u.leave_start_date IS NOT NULL AND u.expected_return_date IS NOT NULL
      AND $3::timestamptz < ((u.expected_return_date+1)::timestamp AT TIME ZONE 'Asia/Manila')
      AND $4::timestamptz > (u.leave_start_date::timestamp AT TIME ZONE 'Asia/Manila')
    LIMIT 1`,[req.auth.schoolId,req.auth.userId,start,end]);
   if(leaveOverlap.rowCount){
    await client.query('ROLLBACK');
    return res.status(409).json({error:'This Official Business request overlaps an approved leave. Reconcile or revise the leave first.'});
   }
   let status=req.auth.role==='DEPARTMENT_HEAD'?'PENDING_ADMIN':'PENDING_HEAD';
   if(status==='PENDING_HEAD'){
    const deptHead=await client.query(
      "SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND role='DEPARTMENT_HEAD' AND active=TRUE AND user_id<>$3 LIMIT 1",
      [req.auth.schoolId,req.auth.departmentId,req.auth.userId]);
    if(!deptHead.rowCount)status='PENDING_ADMIN';
   }
   await client.query(`INSERT INTO staff_official_business_requests
    (request_id,school_id,staff_user_id,department_id,purpose,destination,starts_at,ends_at,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id,req.auth.schoolId,req.auth.userId,req.auth.departmentId,purpose,destination,start,end,status]);
   await audit(client,req,'STAFF_OB_SUBMITTED',id,{departmentId:req.auth.departmentId,startsAt:start.toISOString(),endsAt:end.toISOString(),status});

   await client.query('COMMIT');
   return res.status(201).json({requestId:id,status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/cancel',authenticateSchoolClient,
  requireSchoolRoles('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id))return res.status(400).json({error:'Valid Official Business request required.'});
   const reason=String(req.body?.reason||'').trim();
   const isPrincipal=req.auth.role==='PRINCIPAL';
   if(isPrincipal&&(reason.length<10||reason.length>1000||req.body?.confirmCancel!==true))
    return res.status(400).json({error:'Cancelling an approved Official Business requires confirmation and a reason (10–1000 characters).'});
   if(reason.length>1000)return res.status(400).json({error:'Reason must be 1000 characters or fewer.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const found=await client.query(`SELECT request_id,staff_user_id,status,starts_at,ends_at
     FROM staff_official_business_requests WHERE school_id=$1 AND request_id=$2 FOR UPDATE`,
     [req.auth.schoolId,req.params.id]);
    const row=found.rows[0];
    if(!row){await client.query('ROLLBACK');return res.status(404).json({error:'Official Business request not found.'});}
    const isOwner=String(row.staff_user_id)===String(req.auth.userId);
    const canWithdraw=isOwner&&['PENDING_HEAD','PENDING_ADMIN'].includes(row.status);
    const canPrincipalCancel=isPrincipal&&!isOwner&&['PENDING_HEAD','PENDING_ADMIN','APPROVED'].includes(row.status);
    if(!canWithdraw&&!canPrincipalCancel){
     await client.query('ROLLBACK');
     return res.status(409).json({error:'Only pending requests can be withdrawn by the applicant, and approved requests require Principal cancellation.'});
    }
    const {lockStaffAuthorization}=require('./attendance-authorization-conflicts');
    await lockStaffAuthorization(client,req.auth.schoolId,row.staff_user_id);
    await client.query(`UPDATE staff_official_business_requests
     SET status='CANCELLED',decision_note=COALESCE($3,decision_note),admin_decided_at=CASE WHEN $4 THEN NOW() ELSE admin_decided_at END
     WHERE school_id=$1 AND request_id=$2`,
     [req.auth.schoolId,row.request_id,reason||null,isPrincipal]);
    let clearedCoverage=0;
    if(row.status==='APPROVED'){
     await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
     const cov=await client.query(`UPDATE staff_ob_class_coverage
      SET status='CANCELLED'
      WHERE school_id=$1 AND request_id=$2 AND class_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
        AND status IN ('NEEDS_COVERAGE','SUBSTITUTE_ASSIGNED')
      RETURNING period_id,class_date`,[req.auth.schoolId,row.request_id]);
     clearedCoverage=cov.rowCount;
     for(const item of cov.rows){
      await client.query(`DELETE FROM schedule_day_adjustments a
       WHERE a.school_id=$1 AND a.period_id=$2 AND a.school_date=$3::date
         AND a.adjustment_type='SUBSTITUTE' AND a.reason_type='OFFICIAL_BUSINESS'
         AND NOT EXISTS(SELECT 1 FROM attendance_events ae WHERE ae.school_id=a.school_id AND ae.period_id=a.period_id AND ae.school_date=a.school_date)
         AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=a.school_id AND f.period_id=a.period_id AND f.school_date=a.school_date AND f.finalized=TRUE)`,
       [req.auth.schoolId,item.period_id,item.class_date]);
     }
    }
    await audit(client,req,'STAFF_OB_CANCELLED',row.request_id,{
     previousStatus:row.status,reason:reason||'Withdrawn by applicant',clearedCoverage
    });
    await client.query('COMMIT');
    return res.json({requestId:row.request_id,status:'CANCELLED',clearedCoverage});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 // Completion records actual duty end separately from the signed authorization.
 app.post('/api/staff-attendance/official-business/:id/complete',...auth,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const input=String(req.body?.completedAt||''),reason=String(req.body?.reason||'').trim(),reference=String(req.body?.reference||'').trim();
  const returnOptions={HOME:'Returned directly home',SCHOOL:'Returned to school',OTHER:'Other arrangement'};
  const evidenceOptions={AVAILABLE:'Physical document available for verification',SUBMITTED:'Already submitted to the office',PENDING:'To be submitted'};
  const returnDisposition=req.body?.returnDisposition,evidenceStatus=req.body?.evidenceStatus;
  const structured=returnDisposition!==undefined||evidenceStatus!==undefined;
  if(structured&&(!Object.hasOwn(returnOptions,returnDisposition)||!Object.hasOwn(evidenceOptions,evidenceStatus)||reference.length>200||reason.length>900))
   return res.status(400).json({error:'Choose a valid return arrangement and supporting document status.'});
  const recordedReason=structured?'After OB: '+returnOptions[returnDisposition]+(reason?' | '+reason:''):reason;
  const recordedReference=structured?'Evidence reported: '+evidenceOptions[evidenceStatus]+(reference?' | Document reference: '+reference:''):reference;
  const completedAt=new Date(input);
  const calendarDate=new Date(input.slice(0,10)+'T00:00:00Z');
  if(!uuid.test(req.params.id)||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+08:00)$/.test(input)||
    !Number.isFinite(calendarDate.getTime())||calendarDate.toISOString().slice(0,10)!==input.slice(0,10)||
    !Number.isFinite(completedAt.getTime())||completedAt.getTime()>Date.now()||
    !recordedReference||recordedReference.length>300||recordedReason.length>1000)
   return res.status(400).json({error:'Enter a valid actual completion date/time, evidence reference and reason when the approved time changed.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   let nextCompletionStatus=req.auth.role==='DEPARTMENT_HEAD'?'PENDING_PRINCIPAL':'PENDING_HEAD';
   if(nextCompletionStatus==='PENDING_HEAD'&&req.auth.departmentId){
    const deptHead=await client.query(
      "SELECT 1 FROM school_users WHERE school_id=$1 AND department_id=$2 AND role='DEPARTMENT_HEAD' AND active=TRUE AND user_id<>$3 LIMIT 1",
      [req.auth.schoolId,req.auth.departmentId,req.auth.userId]);
    if(!deptHead.rowCount)nextCompletionStatus='PENDING_PRINCIPAL';
   }
   const result=await client.query(`UPDATE staff_official_business_requests o SET
     completion_at=$4,completion_status=$5,completion_reason=$6,completion_reference=$7,
     completion_submitted_at=NOW(),completion_head_note=NULL,completion_decision_note=NULL,completion_decided_at=NULL
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.staff_user_id=$3 AND o.status='APPROVED'
       AND (o.completion_status IS NULL OR o.completion_status='REJECTED')
       AND $4::timestamptz>=o.starts_at AND $4::timestamptz<=o.starts_at+INTERVAL '14 days'
       AND $4::timestamptz<=NOW()
       AND (date_trunc('minute',$4::timestamptz)=date_trunc('minute',o.ends_at) OR $8::boolean)
     RETURNING request_id,completion_status`,[req.auth.schoolId,req.params.id,req.auth.userId,completedAt,
      nextCompletionStatus,recordedReason,recordedReference,Boolean(reason)]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'OB unavailable, already under review, or invalid actual completion. A changed end time requires a reason.'});}
   await audit(client,req,'STAFF_OB_COMPLETION_SUBMITTED',req.params.id,{completedAt:completedAt.toISOString(),reason,reference,...(structured?{returnDisposition,evidenceStatus}:{}),status:result.rows[0].completion_status});
   await client.query('COMMIT');return res.status(201).json({requestId:req.params.id,completionStatus:result.rows[0].completion_status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/completion-recommend',authenticateSchoolClient,requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
  if(!uuid.test(req.params.id)||!req.auth.departmentId||!['RECOMMEND','REJECT'].includes(decision)||note.length>1000||(decision==='REJECT'&&!note))
   return res.status(400).json({error:'Valid recommendation and department required; rejection requires a reason.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const result=await client.query(`UPDATE staff_official_business_requests o
     SET completion_status=$5,completion_head_note=$6,completion_decided_at=CASE WHEN $5='REJECTED' THEN NOW() ELSE NULL END
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.department_id=$3 AND o.staff_user_id<>$4
      AND o.status='APPROVED' AND o.completion_status='PENDING_HEAD'
      AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','SCHOOL_ADMIN'))
     RETURNING completion_status`,[req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId,
      decision==='RECOMMEND'?'PENDING_PRINCIPAL':'REJECTED',note||null]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Completion unavailable, outside department, already reviewed, or self-review prohibited.'});}
   await audit(client,req,'STAFF_OB_COMPLETION_'+(decision==='RECOMMEND'?'RECOMMENDED':'HEAD_REJECTED'),req.params.id,{note});
   await client.query('COMMIT');return res.json({requestId:req.params.id,completionStatus:result.rows[0].completion_status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/completion-decide',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
  if(!uuid.test(req.params.id)||!['APPROVE','REJECT'].includes(decision)||note.length>1000||
     (decision==='APPROVE'&&req.body?.evidenceVerified!==true)||(decision==='REJECT'&&!note))
   return res.status(400).json({error:'Verify supporting evidence before approval or provide a reason for rejection.'});
  const wantsCorrection=req.body?.correctedCompletedAt!==undefined;
  const correctionReason=String(req.body?.correctionReason||'').trim();
  let correctedAt=null,expectedAt=null;
  if(wantsCorrection){
   const input=String(req.body.correctedCompletedAt||''),expected=String(req.body.expectedCompletionAt||'');
   const validStamp=value=>{
    if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+08:00)$/.test(value))return false;
    const day=new Date(value.slice(0,10)+'T00:00:00Z');
    return Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===value.slice(0,10)&&Number.isFinite(Date.parse(value));
   };
   if(decision!=='APPROVE'||!correctionReason||correctionReason.length>1000||!validStamp(input)||!validStamp(expected)||
    Date.parse(input)>Date.now()||Date.parse(input)===Date.parse(expected))
    return res.status(400).json({error:'Enter a different, valid actual completion time and a reason supported by verified evidence.'});
   correctedAt=new Date(input);expectedAt=new Date(expected);
  }
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const result=await client.query(`UPDATE staff_official_business_requests o
     SET completion_status=$4,completion_decision_note=$5,completion_decided_at=NOW(),
     completion_at=COALESCE($6::timestamptz,o.completion_at)
     WHERE o.school_id=$1 AND o.request_id=$2 AND o.staff_user_id<>$3
      AND o.status='APPROVED' AND o.completion_status='PENDING_PRINCIPAL'
      AND ($6::timestamptz IS NULL OR (o.completion_at=$7::timestamptz AND $6::timestamptz>=o.starts_at
       AND $6::timestamptz<=o.starts_at+INTERVAL '14 days' AND $6::timestamptz<=NOW()))
      AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'))
     RETURNING completion_status,completion_at,staff_user_id,starts_at,ends_at`,[req.auth.schoolId,req.params.id,req.auth.userId,
      decision==='APPROVE'?'VERIFIED':'REJECTED',wantsCorrection?('Evidence-based correction: '+correctionReason).slice(0,1000):note||null,correctedAt,expectedAt]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:wantsCorrection?'Completion changed, is outside the valid interval, or is no longer awaiting review. Refresh before correcting.':'Completion not awaiting Principal verification, already decided, or self-approval prohibited.'});}
   if(decision==='APPROVE'){
    if(await approvedObConflicts(client,req.auth.schoolId,result.rows[0].staff_user_id,req.params.id)){
     const conflicts=await completionConflictDetails(client,req.auth.schoolId,[req.params.id],req.auth.userId);
     await client.query('ROLLBACK');return res.status(409).json({code:'OB_COMPLETION_CONFLICT',conflicts,error:'Verified completion would overlap approved leave or another OB. Review the conflicting authorization, correct the completion using evidence, or return it for correction.'});}
    // If verified OB completion extended past original ends_at, flag any newly overlapped classes.
    const row=result.rows[0];
    if(row.completion_at&&new Date(row.completion_at)>new Date(row.ends_at)){
     const extra=await client.query(`
      INSERT INTO staff_ob_class_coverage
       (school_id,request_id,period_id,class_date,status)
      SELECT $1,$2,p.period_id,days.class_date,'NEEDS_COVERAGE'
      FROM staff_official_business_requests ob
      JOIN LATERAL generate_series(
       (ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
       (GREATEST(ob.ends_at,ob.completion_at) AT TIME ZONE 'Asia/Manila')::date,
       interval '1 day') AS days(class_date) ON TRUE
      JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
       AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
       AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
      JOIN teacher_period_assignments ta ON ta.school_id=p.school_id
       AND ta.period_id=p.period_id AND ta.teacher_user_id=ob.staff_user_id
      JOIN class_period_days w ON w.school_id=p.school_id
       AND w.period_id=p.period_id
       AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
      WHERE ob.school_id=$1 AND ob.request_id=$2
       AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<GREATEST(ob.ends_at,ob.completion_at)
       AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
       AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
         AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND (ex.suspension_time IS NULL OR p.end_time>ex.suspension_time))))
       AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=ob.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
      ON CONFLICT(school_id,request_id,period_id,class_date) DO NOTHING
      RETURNING coverage_id`,[req.auth.schoolId,req.params.id]);
     if(extra.rowCount){
      await audit(client,req,'STAFF_OB_AFFECTED_CLASSES_FLAGGED',req.params.id,{affectedClasses:extra.rowCount,source:'OB_EXTENSION'});
     }
     const startDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(row.starts_at));
     const endDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(row.completion_at));
     await require('./teacher-availability').reopenAffectedSubstituteCoverages(client,{
      schoolId:req.auth.schoolId,teacherUserId:row.staff_user_id,fromDate:startDate,toDate:endDate,
      obStartsAt:row.starts_at,obEndsAt:row.completion_at,causeLabel:'Verified Official Business extension'
     });
    }
   }
   await audit(client,req,decision==='APPROVE'?'STAFF_OB_COMPLETION_VERIFIED':'STAFF_OB_COMPLETION_PRINCIPAL_REJECTED',req.params.id,
    {note,evidenceVerified:decision==='APPROVE',completedAt:result.rows[0].completion_at,...(wantsCorrection?{previousCompletedAt:expectedAt.toISOString(),correctionReason}:{} )});
   await client.query('COMMIT');return res.json({requestId:req.params.id,completionStatus:result.rows[0].completion_status});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
  finally{client.release();}
 });
 app.post('/api/staff-attendance/official-business/:id/recommend',authenticateSchoolClient,
  requireSchoolRoles('DEPARTMENT_HEAD'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   if(!uuid.test(req.params.id)||!req.auth.departmentId)return res.status(400).json({error:'Valid request and department required.'});
   const recommendation=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
   if(!['RECOMMEND','REJECT'].includes(recommendation)||note.length>1000||(recommendation==='REJECT'&&!note))
    return res.status(400).json({error:'Choose RECOMMEND or REJECT with a note up to 1000 characters; rejection requires a reason.'});
   let plan;try{plan=coveragePlanInput(req.body?.coveragePlan);}catch(e){return res.status(400).json({error:e.message});}
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const result=await client.query(`UPDATE staff_official_business_requests o
      SET status=$5,head_user_id=$4,head_decided_at=NOW(),decision_note=$6
      WHERE o.school_id=$1 AND o.request_id=$2 AND o.department_id=$3
       AND o.status='PENDING_HEAD' AND o.staff_user_id<>$4
       AND EXISTS(SELECT 1 FROM school_users u WHERE u.school_id=o.school_id AND u.user_id=o.staff_user_id AND u.role IN ('TEACHER','SCHOOL_ADMIN'))
      RETURNING request_id,status,staff_user_id`,
      [req.auth.schoolId,req.params.id,req.auth.departmentId,req.auth.userId,
       recommendation==='RECOMMEND'?'PENDING_ADMIN':'REJECTED',note||null]);
    if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Request unavailable, already reviewed, outside your department, or self-review prohibited.'});}
    let coveragePlan=[];
    if(recommendation==='RECOMMEND'&&plan.length){
     try{coveragePlan=await validateProposedCoverage(client,req,result.rows[0].staff_user_id,plan);}
     catch(e){await client.query('ROLLBACK');return res.status(409).json({error:e.message});}
    }
    await audit(client,req,recommendation==='RECOMMEND'?'STAFF_OB_RECOMMENDED':'STAFF_OB_HEAD_REJECTED',req.params.id,{note,coveragePlan});

    await client.query('COMMIT');
    return res.json({requestId:req.params.id,status:result.rows[0].status});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
 app.post('/api/staff-attendance/official-business/:id/decide',authenticateSchoolClient,
  requireSchoolRoles('PRINCIPAL'),async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   const decision=String(req.body?.decision||'').toUpperCase(),note=String(req.body?.note||'').trim();
   if(!uuid.test(req.params.id)||!['APPROVE','REJECT'].includes(decision)||note.length>1000||(decision==='REJECT'&&!note))
    return res.status(400).json({error:'Valid request, APPROVE/REJECT decision and note required; disapproval requires a reason.'});
   if(decision==='APPROVE'&&req.body?.signedAuthorization!==true)
    return res.status(400).json({error:'Confirm that you have physically signed the required travel document before authorizing.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    if(decision==='APPROVE'){
     await client.query('SELECT pg_advisory_xact_lock(hashtext($1),16016)',[String(req.auth.schoolId)]);
     await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.auth.schoolId)+':OB_COVERAGE']);
    }
    let confirmedCoverage=0,unavailableCoverage=0;
    const result=await client.query(`UPDATE staff_official_business_requests
      SET status=$4,admin_user_id=$3,admin_decided_at=NOW(),decision_note=$5
      WHERE school_id=$1 AND request_id=$2 AND staff_user_id<>$3
       AND EXISTS (SELECT 1 FROM school_users u WHERE u.school_id=$1 AND u.user_id=staff_official_business_requests.staff_user_id
        AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN')
        AND (staff_official_business_requests.status='PENDING_ADMIN'
         OR (staff_official_business_requests.status='PENDING_HEAD' AND u.role='DEPARTMENT_HEAD')))
       RETURNING request_id,status,staff_user_id,department_id,head_user_id,starts_at,ends_at,
        (SELECT document_branding FROM schools WHERE school_id=$1) AS "documentBranding",
        (SELECT approved_by_name FROM staff_form48_school_defaults WHERE school_id=$1) AS "approvedBy",
        (SELECT approved_by_position FROM staff_form48_school_defaults WHERE school_id=$1) AS "approvedPosition"`,
      [req.auth.schoolId,req.params.id,req.auth.userId,
       decision==='APPROVE'?'APPROVED':'REJECTED',note||null]);
    if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Request not awaiting Principal authorization, already decided, or self-approval prohibited.'});}
    // Flag each affected class date without modifying the recurring timetable.
    // Exclude closed/suspended/cancelled classes; check lesson-time overlap in Asia/Manila.
    if(decision==='APPROVE'){
      if(await approvedObConflicts(client,req.auth.schoolId,result.rows[0].staff_user_id,req.params.id)){
       await client.query('ROLLBACK');return res.status(409).json({error:'OB overlaps approved leave or another approved OB. Reconcile the authorizations first.'});}
      const affected=await client.query(`
       INSERT INTO staff_ob_class_coverage
        (school_id,request_id,period_id,class_date,status)
       SELECT $1,$2,p.period_id,days.class_date,'NEEDS_COVERAGE'
       FROM staff_official_business_requests ob
       JOIN LATERAL generate_series(
        (ob.starts_at AT TIME ZONE 'Asia/Manila')::date,
        (ob.ends_at AT TIME ZONE 'Asia/Manila')::date,
        interval '1 day') AS days(class_date) ON TRUE
       JOIN class_periods p ON p.school_id=ob.school_id AND p.active=TRUE
        AND (p.effective_from IS NULL OR p.effective_from<=days.class_date)
        AND (p.effective_to IS NULL OR p.effective_to>=days.class_date)
       JOIN teacher_period_assignments ta ON ta.school_id=p.school_id
        AND ta.period_id=p.period_id AND ta.teacher_user_id=ob.staff_user_id
       JOIN class_period_days w ON w.school_id=p.school_id
        AND w.period_id=p.period_id
        AND w.weekday=EXTRACT(DOW FROM days.class_date)::int
       WHERE ob.school_id=$1 AND ob.request_id=$2
        AND (days.class_date::date+p.start_time) AT TIME ZONE 'Asia/Manila'<ob.ends_at
        AND (days.class_date::date+p.end_time) AT TIME ZONE 'Asia/Manila'>ob.starts_at
        AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ex WHERE ex.school_id=ob.school_id AND ex.calendar_date=days.class_date
          AND (ex.exception_type='CLOSED' OR (ex.exception_type='CLASS_SUSPENSION' AND (ex.suspension_time IS NULL OR p.end_time>ex.suspension_time))))
        AND NOT EXISTS(SELECT 1 FROM schedule_day_adjustments a WHERE a.school_id=ob.school_id AND a.period_id=p.period_id AND a.school_date=days.class_date AND a.adjustment_type='CANCEL')
       ON CONFLICT(school_id,request_id,period_id,class_date) DO NOTHING
       RETURNING coverage_id`,[req.auth.schoolId,req.params.id]);
      const approved=result.rows[0];
      const planRecord=await client.query(`SELECT details->'coveragePlan' AS plan FROM staff_attendance_audit
       WHERE school_id=$1 AND target_id=$2 AND target_type='STAFF_OFFICIAL_BUSINESS'
        AND action='STAFF_OB_RECOMMENDED' AND actor_user_id=$3
       ORDER BY created_at DESC,audit_id DESC LIMIT 1`,[req.auth.schoolId,req.params.id,approved.head_user_id||null]);
      const plan=Array.isArray(planRecord.rows[0]?.plan)?planRecord.rows[0].plan:[];
      for(const choice of plan){
       const found=await client.query(`SELECT c.coverage_id,c.period_id,to_char(c.class_date,'YYYY-MM-DD') AS class_date,
        to_char(p.start_time,'HH24:MI') AS start_time,to_char(p.end_time,'HH24:MI') AS end_time,o.staff_user_id
        FROM staff_ob_class_coverage c JOIN staff_official_business_requests o ON o.school_id=c.school_id AND o.request_id=c.request_id
        JOIN class_periods p ON p.school_id=c.school_id AND p.period_id=c.period_id
        WHERE c.school_id=$1 AND c.request_id=$2 AND c.period_id=$3 AND c.class_date=$4::date
         AND c.status='NEEDS_COVERAGE' AND o.status='APPROVED' FOR UPDATE OF c`,
        [req.auth.schoolId,req.params.id,choice.periodId,choice.classDate]);
       if(!found.rowCount){unavailableCoverage++;continue;}
       const target=found.rows[0];
       if(target.start_time!==choice.startTime||target.end_time!==choice.endTime){unavailableCoverage++;continue;}
       const candidates=await eligibleCoverageTeachers(client,{schoolId:req.auth.schoolId,departmentId:approved.department_id,
        staffUserId:approved.staff_user_id,reviewerId:approved.head_user_id,classDate:target.class_date,periodId:target.period_id,
        startTime:target.start_time,endTime:target.end_time});
       if(!candidates.some(t=>t.userId===choice.substituteUserId)){unavailableCoverage++;continue;}
       if(await assignApprovedCoverage(client,req,target.coverage_id,target,choice.substituteUserId,approved.head_user_id))confirmedCoverage++;
       else unavailableCoverage++;
      }
      if(unavailableCoverage){
       await client.query(`SELECT attendigo_notify($1,'SCHOOL_USER',$2,'ob-coverage-review:'||$3::text,'SYSTEM',
        'OB coverage requires review',$4,'OFFICIAL_BUSINESS',$3,'NEEDS_COVERAGE','/portal.html?view=officialBusiness')`,
        [req.auth.schoolId,approved.head_user_id,req.params.id,unavailableCoverage+' proposed coverage assignment(s) could not be activated. Review the affected classes.']);
      }
      await audit(client,req,'STAFF_OB_AFFECTED_CLASSES_FLAGGED',req.params.id,
        {affectedClasses:affected.rowCount,confirmedCoverage,unavailableCoverage});
      if(result.rows[0].starts_at&&result.rows[0].ends_at){
       const startDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(result.rows[0].starts_at));
       const endDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date(result.rows[0].ends_at));
       await require('./teacher-availability').reopenAffectedSubstituteCoverages(client,{
        schoolId:req.auth.schoolId,teacherUserId:result.rows[0].staff_user_id,
        fromDate:startDate,toDate:endDate,obStartsAt:result.rows[0].starts_at,
        obEndsAt:result.rows[0].ends_at,causeLabel:'Approved Official Business'
       });
      }
    }
    await audit(client,req,decision==='APPROVE'?'STAFF_OB_APPROVED':'STAFF_OB_PRINCIPAL_REJECTED',req.params.id,{note,authority:'PRINCIPAL',signedAuthorization:decision==='APPROVE',...(decision==='APPROVE'?{locatorIdentity:require('./mati-locator-slip').documentIdentity(result.rows[0].documentBranding,result.rows[0])}:{})});

    await client.query('COMMIT');
    return res.json({requestId:req.params.id,status:result.rows[0].status,confirmedCoverage,unavailableCoverage});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});return respondError(res,e);}
   finally{client.release();}
  });
}
module.exports={registerStaffObRoutes};
