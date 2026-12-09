'use strict';
const crypto=require('node:crypto');
const {draftReceiptHash,receiptProof}=require('./offline-receipt');
const {rollbackTransaction,logSecurityError}=require('./auth-security');
const {components,breakdown,evaluateSubmissionReadiness}=require('./public/jhs-grade-policy');
const {loadSubjectEvidence,resolveLedgerKey}=require('./academic-subject-identity');
const {SUBJECT_CATEGORIES,resolveEffectiveCategory,isAcademicSubject,isLearningIntervention,isGuidanceProgram}=require('./public/subject-classification');
const OP_ID=/^[A-Za-z0-9_.:-]{8,160}$/;
const englishGroup=[20,50,30],practicalGroup=[20,60,20];
const learningAreas=[
 ['English',englishGroup],['Filipino',englishGroup],['Mathematics',englishGroup,['Math']],
 ['Science',englishGroup],['Araling Panlipunan',englishGroup,['AP']],
 ['Values Education',englishGroup,['VE','EsP','Edukasyon sa Pagpapakatao']],['GMRC',englishGroup],
 ['TLE',practicalGroup,['Technology and Livelihood Education']],['EPP',practicalGroup],
 ['MAPEH',practicalGroup],
 ['Music and Arts',practicalGroup,['Music & Arts']],
 ['Physical Education and Health',practicalGroup,['PE and Health','PE & Health']]
].map(([name,weights,aliases=[]])=>({name,weights,aliases}));
function standardArea(subject){
 const name=subject.trim().toLowerCase().replace(/\s*(?:grade\s*|g)?(?:7|8|9|10)$/,'').replace(/\s+/g,' ').trim();
 return learningAreas.find(area=>[area.name,...area.aliases].some(alias=>alias.toLowerCase()===name));
}
function standard(subject){return standardArea(subject)?.weights??null;}
function selectedRule(q){
 const area=learningAreas.find(a=>a.name===q.ruleName);
 if(area)return {name:area.name,weights:area.weights,source:'DepEd Order No. 015, s. 2026'};
 const weights=q.weights,source=typeof q.guideline==='string'?q.guideline.trim():'';
 if(q.ruleName==='Program guideline'&&source.length>0&&source.length<=250&&
   Array.isArray(weights)&&weights.length===3&&weights.every(x=>Number.isInteger(x)&&x>0)&&
   weights.reduce((a,b)=>a+b,0)===100)return {name:q.ruleName,source,weights};
 return null;
}
function calculate(activities,id,w){return breakdown(activities,id,w)?.grade??null;}
function nonAcademicRejectionMessage(category){
 if(isLearningIntervention(category)){
  return 'ARAL / Learning Intervention subjects do not accept regular academic grading rules or term grades (RA 12028 / DepEd Order No. 018, s. 2025). Use Intervention Progress Monitoring instead.';
 }
 if(isGuidanceProgram(category)){
  return 'Guidance Program subjects do not accept numerical academic grades or WW/PT/SA weights (DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021). Use descriptive Homeroom Guidance assessment instead.';
 }
 return 'This subject does not accept regular academic grades.';
}
const catalog=`SELECT DISTINCT p.grade_level grade,p.section,trim(coalesce(nullif(trim(p.subject_name),''),p.period_name)) subject,p.department_id dept,p.subject_id::text AS "subjectId",d.department_name AS "departmentName",s.subject_category AS "catalogSubjectCategory",
 EXISTS(SELECT FROM teacher_period_assignments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$2) teaches,
 EXISTS(SELECT FROM class_adviser_assignments a WHERE a.school_id=p.school_id AND a.grade_level=p.grade_level AND a.section=p.section AND a.adviser_user_id=$2) advises
 FROM class_periods p LEFT JOIN school_departments d ON d.school_id=p.school_id AND d.department_id=p.department_id LEFT JOIN school_subjects s ON s.school_id=p.school_id AND s.subject_id=p.subject_id WHERE p.school_id=$1 AND p.active AND p.department_id IS NOT NULL AND p.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'`;
function register(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 require('./sf9-report').register(app,pool,{authenticateSchoolClient,requireSchoolRoles});
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER','DEPARTMENT_HEAD')];
 async function handler(req,res){
  let c;
  res.set('Cache-Control','private, no-store');
  try{
   c=await pool.connect();
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
   const {schoolId,userId,departmentId,role}=req.auth;
   const head=role==='DEPARTMENT_HEAD';
   const years=await c.query("SELECT school_year_id id,school_year_label label,extract(year from start_date)::int start FROM school_years WHERE school_id=$1 AND status='ACTIVE'",[schoolId]);
   const year=years.rows[0];
   const rows=(await c.query(catalog,[schoolId,userId])).rows.filter(r=>head?r.dept===departmentId&&departmentId:r.teaches||r.advises);
   const classes=[];
   for(const r of rows){
    const subjectCategory=resolveEffectiveCategory({
     subjectCategory:r.catalogSubjectCategory||r.subjectCategory||null,
     subjectName:r.subject,
     hasAuthoritativeCatalog:Boolean(r.subjectId&&(r.catalogSubjectCategory||r.subjectCategory))
    });
    const entry={grade:r.grade,section:r.section,subject:r.subject,dept:r.dept,subjectId:r.subjectId,departmentName:r.departmentName,subjectCategory,teaches:Boolean(r.teaches),advises:Boolean(r.advises)};
    const prev=classes.find(x=>x.grade===entry.grade&&x.section===entry.section&&x.subject===entry.subject&&x.dept===entry.dept&&x.subjectId===entry.subjectId);
    if(prev){prev.teaches||=entry.teaches;prev.advises||=entry.advises;}else classes.push(entry);
   }
   const done=async data=>{await c.query('COMMIT');res.set('Cache-Control','private, no-store').json(data);};
   if(req.path.endsWith('/classes'))return await done({year,classes,components,head,learningAreas:head?learningAreas.map(({name,weights})=>({name,weights})):undefined});
   const q=req.method==='GET'?req.query:req.body;
   const reject=(status,message,errorCode=null)=>{throw Object.assign(new Error(message),{status,errorCode});};
   if(!q||typeof q!=='object'||Array.isArray(q))reject(400,'Select a class and grading period.');
   let matches=classes.filter(r=>r.grade===q.grade&&r.section===q.section&&r.subject===q.subject&&r.dept===q.dept&&(!q.subjectId||r.subjectId===q.subjectId));
   if(!matches.length&&q.subjectId){
    const renamed=classes.filter(r=>r.grade===q.grade&&r.section===q.section&&r.dept===q.dept&&r.subjectId===q.subjectId);
    if(renamed.length===1){
     if(req.method==='POST')reject(409,'This subject was renamed to "'+renamed[0].subject+'". Refresh the class record before saving.','POLICY_CONFLICT');
     matches=renamed;
    }
   }
   if(matches.length>1)reject(409,'More than one catalog subject matches this class. Refresh and select the correct subject.','POLICY_CONFLICT');
   const row=matches[0];
   const term=Number(q.term);
   if(!year||year.id!==q.year||!row||![1,2,3].includes(term))reject(403,'Refresh and select an assigned class in the active school year.');
   const rosterArgs=[schoolId,year.id,row.grade,row.section];
   const loadRoster=async()=>(await c.query(`SELECT s.student_id id,s.full_name name,s.sex FROM student_enrollments e JOIN students s USING(school_id,student_id) WHERE e.school_id=$1 AND e.school_year_id=$2 AND e.grade_level=$3 AND e.section=$4 AND e.enrollment_status='ENROLLED' AND s.active ORDER BY s.full_name,s.student_id`,rosterArgs)).rows;
   // SF9 only needs an authorized advisory roster here, not another teacher's ECR.
   if(req.method==='GET'&&q.rosterOnly==='1'){
    if(head||!row.advises)reject(403,'Only the assigned class adviser can open this roster.');
    return await done({roster:await loadRoster()});
   }
   if(!head&&req.method==='POST'&&!row.teaches)reject(403,'Only the assigned subject teacher can save scores.');
   const evidence=await loadSubjectEvidence(c,schoolId,row.dept);
   const ruleRows=(await c.query('SELECT subject,weights,rule_name,guideline FROM jhs_grading_rules WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND department_id=$4',[schoolId,year.id,row.grade,row.dept])).rows;
   const ruleMatch=resolveLedgerKey(evidence,row,ruleRows);
   const subjectCategory=ruleMatch.subjectCategory||row.subjectCategory||SUBJECT_CATEGORIES.ACADEMIC_SUBJECT;

   // Enforce authoritative subject classification at the backend and calculation-engine levels.
   // Learning Interventions (ARAL) and Guidance Programs NEVER enter academic grading rules or term grades.
   if(!isAcademicSubject(subjectCategory)){
    if(req.method==='POST'){
     reject(422,nonAcademicRejectionMessage(subjectCategory),'POLICY_CONFLICT');
    }
    const roster=head?[]:await loadRoster();
    return await done({
     roster,
     weights:null,
     revision:0,
     activities:[],
     submitted:null,
     grades:{},
     details:{},
     readiness:null,
     requiresAcademicGrades:false,
     subjectCategory,
     policyNotice:nonAcademicRejectionMessage(subjectCategory),
     catalogSubjectId:ruleMatch.id||row.subjectId||null,
     canonicalSubjectName:ruleMatch.subject||row.subject,
     policyVersion:year.start===2026?'DO-015-2026':null
    });
   }

   const rule=ruleMatch.row,ruleKey=[schoolId,year.id,row.grade,ruleMatch.subject,row.dept];
   const standardMatches=[...new Map(ruleMatch.names.map(name=>standardArea(name)).filter(Boolean).map(area=>[area.name,area])).values()];
   const defaultArea=standardMatches.length===1?standardMatches[0]:null;
   const policyVersion=year.start===2026?'DO-015-2026':null;
   const weights=year.start===2026?(rule?.weights||defaultArea?.weights||null):null;
   // Serialize academic writes with the existing catalog rename transaction.
   if(req.method==='POST'&&ruleMatch.id){
    const locked=await c.query('SELECT subject_id,subject_category FROM school_subjects WHERE school_id=$1 AND department_id=$2 AND subject_id=$3 FOR SHARE',[schoolId,row.dept,ruleMatch.id]);
    if(!locked.rowCount)reject(409,'The subject changed. Refresh before saving.','POLICY_CONFLICT');
    if(locked.rows[0].subject_category&&!isAcademicSubject(locked.rows[0].subject_category)){
     reject(422,nonAcademicRejectionMessage(locked.rows[0].subject_category),'POLICY_CONFLICT');
    }
   }
   if(head){
    if(req.method==='POST'){
     if(weights||year.start!==2026)reject(409,'This subject already has a rule or the school year is unsupported.');
     const chosen=selectedRule(q);
     if(!chosen)reject(400,'Select a grading rule. For a separate program, enter its guideline and three positive percentages totaling 100.');
     await c.query(`INSERT INTO jhs_grading_rules(school_id,year_id,grade,subject,department_id,weights,confirmed_by,rule_name,guideline)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[...ruleKey,chosen.weights,userId,chosen.name,chosen.source]);
     return await done({weights:chosen.weights,ruleName:chosen.name,guideline:chosen.source,subjectCategory});
    }
    return await done({weights,ruleName:rule?(rule.rule_name||'Previously confirmed rule'):defaultArea?.name,
     guideline:rule?rule.guideline:defaultArea?'DepEd Order No. 015, s. 2026':null,subjectCategory,requiresAcademicGrades:true});
   }
   const roster=await loadRoster();
   const recordRows=(await c.query('SELECT subject,activities,revision,submitted FROM jhs_class_records WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND section=$4 AND department_id=$5 AND term=$6',[...rosterArgs,row.dept,term])).rows;
   const recordMatch=resolveLedgerKey(evidence,row,recordRows);
   const key=[...rosterArgs,recordMatch.subject,row.dept,term];
   const rec=recordMatch.row||{activities:[],revision:0,submitted:null};
   if(req.method==='GET'){
    const teacherActivities=row.teaches?rec.activities:[];
    const details=row.teaches?Object.fromEntries(roster.map(s=>[s.id,breakdown(teacherActivities,s.id,weights)])):{};
    const grades=Object.fromEntries(Object.entries(details).map(([id,d])=>[id,d?.grade??null]));
    const readiness=row.teaches?evaluateSubmissionReadiness({roster,activities:teacherActivities,weights,submitted:rec.submitted}):null;
    let enrollmentDiagnostics=null;
    if(row.teaches&&!roster.length){
     try{
      const diag=(await c.query(`SELECT
       count(*) FILTER (WHERE e.school_year_id=$2 AND e.grade_level=$3 AND e.section=$4 AND (e.enrollment_status<>'ENROLLED' OR NOT s.active))::int AS "nonEnrolledInSection",
       count(*) FILTER (WHERE e.school_year_id<>$2 AND e.grade_level=$3 AND e.section=$4 AND e.enrollment_status='ENROLLED' AND s.active)::int AS "enrolledOtherYear"
       FROM student_enrollments e JOIN students s USING(school_id,student_id)
       WHERE e.school_id=$1`,rosterArgs)).rows[0];
      if(diag)enrollmentDiagnostics={enrolledCount:0,nonEnrolledInSection:Number(diag.nonEnrolledInSection)||0,enrolledOtherYear:Number(diag.enrolledOtherYear)||0};
     }catch{}
    }
    return await done({roster,weights,revision:rec.revision,activities:teacherActivities,submitted:rec.submitted,grades,details,readiness,...(enrollmentDiagnostics?{enrollmentDiagnostics}:{}),catalogSubjectId:recordMatch.id,canonicalSubjectName:recordMatch.subject,subjectCategory,requiresAcademicGrades:true,policyVersion});
   }
   const operationId=typeof q.operationId==='string'&&q.operationId.trim()?q.operationId.trim():null;
   if(operationId&&!OP_ID.test(operationId))reject(400,'Invalid offline operation identifier.');
   if((q.offlineDraft===true||operationId)&&q.submit)reject(400,'Official grade submission requires an online connection and cannot be queued offline.');
   if(q.policyVersion!==undefined&&q.policyVersion!==policyVersion)reject(409,'Grading policy changed since this draft was captured. Reopen the record before saving.','POLICY_CONFLICT');
   let payloadHash=null,requestHash=null;
   if(operationId){
    requestHash=draftReceiptHash(q);
    payloadHash=crypto.createHash('sha256').update(JSON.stringify({
     year:year.id,grade:row.grade,section:row.section,subject:recordMatch.subject,dept:row.dept,term,
     revision:q.revision,activity:q.activity||null
    })).digest('hex');
    const existingReceipt=await c.query(
     `SELECT receipt_id AS "receiptId",actor_type AS "actorType",actor_id AS "actorId",
             operation_type AS "operationType",payload_sha256 AS "payloadSha256",
             details->>'requestSha256' AS "requestSha256",outcome
      FROM offline_sync_receipts WHERE school_id=$1 AND operation_id=$2`,
     [schoolId,operationId]);
    if(existingReceipt.rowCount){
     const rcp=existingReceipt.rows[0];
     if(rcp.actorType!=='SCHOOL_USER'||rcp.actorId!==String(userId)||rcp.operationType!=='JHS_ECR_ACTIVITY'||
        rcp.outcome!=='ACCEPTED'||rcp.payloadSha256!==payloadHash||(rcp.requestSha256&&rcp.requestSha256!==requestHash)){
      reject(409,'Offline operation ID was reused for a different academic draft.','OPERATION_ID_CONFLICT');
     }
     return await done({saved:true,duplicate:true,receiptId:rcp.receiptId,revision:rec.revision,
      receipt:receiptProof(schoolId,userId,operationId,'JHS_ECR_ACTIVITY',rcp.receiptId,rcp.outcome,requestHash)});
    }
   }
   if(rec.submitted||q.revision!==rec.revision)reject(409,'This record changed or was submitted. Reopen it to review.',rec.submitted?'POLICY_CONFLICT':'REVISION_CONFLICT');
   if(q.submit){
    if(!roster.length||!weights)reject(400,'A confirmed grading rule and enrolled learners are required.');
    const submitReadiness=evaluateSubmissionReadiness({roster,activities:rec.activities,weights,submitted:rec.submitted});
    if(!submitReadiness.ready)reject(400,'Complete every component and learner score before submitting.');
    rec.submitted=Object.fromEntries(roster.map(s=>[s.id,calculate(rec.activities,s.id,weights)]));
    if(Object.values(rec.submitted).includes(null))reject(400,'Complete every component and learner score before submitting.');
   }else{
    const a=q.activity;
    if(!a||typeof a.id!=='string'||!(/^[a-f0-9-]{36}$/i.test(a.id))||typeof a.title!=='string'||!a.title.trim()||a.title.length>100||!Number.isInteger(a.kind)||!components[a.kind]||!Number.isFinite(a.max)||a.max<=0||a.max>100000||!a.scores||typeof a.scores!=='object'||Array.isArray(a.scores))reject(400,'Enter the activity name, component and highest possible score.');
    const ids=new Set(roster.map(s=>s.id));
    if(Object.entries(a.scores).some(([id,n])=>!ids.has(id)||!Number.isFinite(n)||n<0||n>a.max))reject(400,'Check the learner and score range.');
    if(a.kind>=2&&rec.activities.some(x=>x.id!==a.id&&x.kind===a.kind))reject(400,'This examination already exists. Open it to edit scores.');
    const previous=rec.activities.find(x=>x.id===a.id);
    const incoming=a.followUp;
    if(incoming!==undefined&&(!incoming||Array.isArray(incoming)||typeof incoming!=='object'))reject(400,'Check the follow-up entries.');
    const followUp=new Map(Object.entries(previous?.followUp||{}));
    if(incoming!==undefined){
     for(const id of ids)followUp.delete(id);
     for(const [id,item] of Object.entries(incoming)){
      if(!ids.has(id)||!item||!['awaiting','makeup'].includes(item.status))reject(400,'Choose a valid follow-up status for an enrolled learner.');
      if(item.status==='makeup'){
       const date=item.date;
       const time=typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)?Date.parse(date):NaN;
       if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==date)reject(400,'Choose a valid make-up date.');
       followUp.set(id,{status:'makeup',date});
      }else followUp.set(id,{status:'awaiting'});
     }
    }
    for(const id of Object.keys(a.scores))followUp.delete(id);
    const retained=Object.fromEntries(Object.entries(previous?.scores||{}).filter(([id])=>!ids.has(id)));
    if(Object.keys(retained).length&&previous&&(previous.kind!==a.kind||previous.max!==a.max))reject(409,'This activity contains historical learner scores. Keep its assessment component and highest possible score unchanged.','POLICY_CONFLICT');
    rec.activities=rec.activities.filter(x=>x.id!==a.id).concat({id:a.id,title:a.title.trim(),kind:a.kind,max:a.max,followUp:Object.fromEntries(followUp),scores:{...retained,...a.scores}});
   }
   const saved=await c.query(`INSERT INTO jhs_class_records VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,$9) ON CONFLICT(school_id,year_id,grade,section,subject,department_id,term) DO UPDATE SET revision=jhs_class_records.revision+1,activities=excluded.activities,submitted=excluded.submitted WHERE jhs_class_records.revision=$10 RETURNING revision`,[...key,JSON.stringify(rec.activities),rec.submitted&&JSON.stringify(rec.submitted),rec.revision]);
   if(!saved.rowCount)reject(409,'Another change was saved. Reopen the record.','REVISION_CONFLICT');
   let receiptId=null;
   if(operationId){
    const recRow=await c.query(
     `INSERT INTO offline_sync_receipts(school_id,operation_id,actor_type,actor_id,operation_type,payload_sha256,outcome,details)
      VALUES($1,$2,'SCHOOL_USER',$3,'JHS_ECR_ACTIVITY',$4,'ACCEPTED',$5::jsonb)
      RETURNING receipt_id AS "receiptId"`,
     [schoolId,operationId,String(userId),payloadHash,JSON.stringify({
      year:year.id,grade:row.grade,section:row.section,subject:recordMatch.subject,dept:row.dept,term,
      subjectId:recordMatch.id||null,revision:saved.rows[0]?.revision??(rec.revision+1),requestSha256:requestHash
     })]);
    receiptId=recRow.rows[0]?.receiptId||null;
   }
   await done({saved:true,revision:saved.rows[0]?.revision??(rec.revision+1),...(receiptId?{
    receiptId,receipt:receiptProof(schoolId,userId,operationId,'JHS_ECR_ACTIVITY',receiptId,'ACCEPTED',requestHash)
   }:{})});
  }catch(e){
   if(!c)return res.status(503).json({error:'Class records are temporarily unavailable. Reconnect and reopen this record before retrying.'});
   c=await rollbackTransaction(c);
   const conflict=['40001','23505'].includes(e.code);if(!e.status&&!conflict)logSecurityError('JHS ECR',e);
   const errorCode=e.errorCode||(conflict?'REVISION_CONFLICT':undefined);
   res.status(e.status||(conflict?409:500)).json({error:e.status?e.message:conflict?'Another change was saved. Reopen the record.':'Could not load or save this class record.',...(errorCode?{code:errorCode}:{})});
  }finally{c?.release();}
 }
 app.get('/api/jhs-ecr/classes',...auth,handler);
 app.get('/api/jhs-ecr/record',...auth,handler);
 app.post('/api/jhs-ecr/record',...auth,handler);
}
module.exports={register,calculate,standard,selectedRule,learningAreas};
