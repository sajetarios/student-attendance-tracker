'use strict';
const {rollbackTransaction}=require('./auth-security');
const {loadSubjectEvidence,reconcileReportEntries}=require('./academic-subject-identity');
const {shareTerm,adviserStatus,registerParentReview}=require('./sf9-parent-review');
const {getSchoolForm48Defaults}=require('./form48-bulk-routes');
const {tuveraProgram,tuveraProgress}=require('./sf9-tuvera');
const {evaluateAcademicHonors}=require('./public/jhs-grade-policy');
const {SUBJECT_CATEGORIES,isAcademicSubject,isLearningIntervention,isGuidanceProgram,computeInterventionSummary}=require('./public/subject-classification');
const path=require('node:path');
const Excel=require('exceljs');
const Zip=require('jszip');
const labels=['Filipino','English','Mathematics','Science','Araling Panlipunan','Values Education','TLE','MAPEH','Music and Arts','Physical Education and Health'];
const aliases=[['filipino'],['english'],['math','mathematics'],['science'],['ap','araling panlipunan','aral pan'],['values education','gmrc','gmrc ve','gmrc values education','ve','esp','es p','edukasyon sa pagpapakatao'],['tle','epp','epp tle','technology and livelihood education','technology livelihood education'],['mapeh'],['music and arts','music arts'],['physical education and health','pe and health','pe health','physical education health']];
const fourCompMapehLabels=['Music','Arts','Physical Education','Health'];
const fourCompMapehAliases=[['music'],['arts','art'],['physical education','pe'],['health']];
function key(subject){return subject.toLowerCase().replace(/[^a-z0-9]+/g,' ').replace(/\b(?:grade|g)?\s*(?:7|8|9|10)\b/g,'').trim().replace(/\s+/g,' ');}
const mean=xs=>xs.every(Number.isInteger)?Math.round(xs.reduce((a,b)=>a+b,0)/xs.length):null;
function learningProgress(entries,acceptArea=()=>true){
 const groups=labels.map(()=>[]);
 const fourCompGroups=fourCompMapehLabels.map(()=>[]);
 const review=[];
 for(const entry of entries){
  // Strictly exclude non-academic subjects (Learning Interventions / Guidance Programs)
  // from SF9 academic learning areas, review blockers, general average, and honors.
  if(entry.subjectCategory&&!isAcademicSubject(entry.subjectCategory))continue;
  const candidateKeys=[entry.subject,...(entry.aliases||[])].map(key);
  const indexes=[...new Set(candidateKeys.map(k=>aliases.findIndex(names=>names.includes(k))).filter(i=>i>=0))];
  const index=indexes.length===1?indexes[0]:-1;
  if(index>=0&&acceptArea(labels[index],entry)){
   groups[index].push(entry);
   continue;
  }
  const fourIdx=[...new Set(candidateKeys.map(k=>fourCompMapehAliases.findIndex(names=>names.includes(k))).filter(i=>i>=0))];
  if(fourIdx.length===1&&acceptArea(fourCompMapehLabels[fourIdx[0]],entry)){
   fourCompGroups[fourIdx[0]].push(entry);
   continue;
  }
  review.push(entry);
 }
 const values=groups.map(group=>{
  if(group.length===1)return group[0].terms.slice();
  if(group.length>1)review.push(...group);
  return [null,null,null];
 });
 const twoComp=groups[8].length>0||groups[9].length>0;
 const fourComp=fourCompGroups.some(g=>g.length>0);
 const fourCompValues=fourCompGroups.map(group=>{
  if(group.length===1)return group[0].terms.slice();
  if(group.length>1)review.push(...group);
  return [null,null,null];
 });
 if(twoComp&&fourComp){
  // Mixed 2-component and 4-component MAPEH in the same section requires adviser review.
  for(const g of fourCompGroups)review.push(...g);
 }else if(twoComp){
  if(groups[7].length===1)review.push(groups[7][0]);
  values[7]=values[8].map((grade,t)=>mean([grade,values[9][t]]));
 }else if(fourComp){
  if(groups[7].length===1)review.push(groups[7][0]);
  values[7]=[0,1,2].map(t=>mean(fourCompValues.map(v=>v[t])));
 }
 const finals=values.map(mean);
 const mapehReady=twoComp&&!fourComp?(groups[8].length===1&&groups[9].length===1)
  :fourComp&&!twoComp?fourCompGroups.every(g=>g.length===1)
  :groups[7].length===1;
 const average=mapehReady&&!review.length?mean(finals.slice(0,8)):null;
 const areas=fourComp&&!twoComp
  ?[
     ...labels.slice(0,8).map((label,i)=>({label,terms:values[i],final:finals[i]})),
     ...fourCompMapehLabels.map((label,i)=>({label,terms:fourCompValues[i],final:mean(fourCompValues[i])}))
   ]
  :labels.map((label,i)=>({label,terms:values[i],final:finals[i]}));
 return {areas,average,review,honors:evaluateAcademicHonors({areas,average})};
}
async function loadNonAcademicSf9Summaries(client,[schoolId,yearId,grade,section,studentId],interventionEntries,guidanceEntries,yearRange=null){
 const interventions=[];
 const guidancePrograms=[];
 if(interventionEntries.length){
  const subjectIds=interventionEntries.map(e=>e.catalog_id).filter(Boolean);
  let recordsBySubj=new Map(),attBySubj=new Map();
  if(subjectIds.length){
   try{
    const recRes=await client.query(
     `SELECT subject_id::text AS "subjectId",target_competencies AS "targetCompetencies",
             baseline_assessment AS "baselineAssessment",assessments,
             intervention_status AS "interventionStatus",status_rationale AS "statusRationale",
             teacher_notes AS "teacherNotes",updated_at AS "updatedAt"
      FROM learner_intervention_records
      WHERE school_id=$1 AND school_year_id=$2 AND student_id=$3 AND subject_id=ANY($4::uuid[])`,
     [schoolId,yearId,studentId,subjectIds]);
    recordsBySubj=new Map(recRes.rows.map(r=>[r.subjectId,r]));
   }catch{}
   try{
    const startDate=yearRange?.startDate||null;
    const endDate=yearRange?.endDate||null;
    const attRes=await client.query(
     `WITH target_periods AS (
        SELECT period_id,subject_id::text AS subject_id FROM class_periods
        WHERE school_id=$1 AND grade_level=$2 AND section=$3 AND subject_id=ANY($4::uuid[])
      ), manual_days AS (
        SELECT tp.subject_id,m.school_date,m.period_id,m.status FROM manual_attendance_marks m
        JOIN target_periods tp ON tp.period_id=m.period_id
        WHERE m.school_id=$1 AND m.student_id=$5
          AND ($6::date IS NULL OR m.school_date >= $6::date)
          AND ($7::date IS NULL OR m.school_date <= $7::date)
      ), qr_days AS (
        SELECT tp.subject_id,e.school_date,e.period_id,CASE WHEN bool_or(e.late) THEN 'LATE' ELSE 'PRESENT' END AS status
        FROM attendance_events e JOIN target_periods tp ON tp.period_id=e.period_id
        WHERE e.school_id=$1 AND e.student_id=$5 AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN' AND e.sync_status='ACCEPTED'
          AND ($6::date IS NULL OR e.school_date >= $6::date)
          AND ($7::date IS NULL OR e.school_date <= $7::date)
        GROUP BY tp.subject_id,e.school_date,e.period_id
      ), combined AS (
        SELECT COALESCE(m.subject_id,q.subject_id) AS subject_id,COALESCE(q.status,m.status) AS status
        FROM manual_days m FULL OUTER JOIN qr_days q
          ON q.subject_id=m.subject_id AND q.school_date=m.school_date AND q.period_id=m.period_id
      )
      SELECT subject_id AS "subjectId",count(*)::int AS "totalSessions",
             count(*) FILTER (WHERE status IN ('PRESENT','LATE'))::int AS attended,
             count(*) FILTER (WHERE status='ABSENT')::int AS absent
      FROM combined GROUP BY subject_id`,
     [schoolId,grade,section,subjectIds,studentId,startDate,endDate]);
    attBySubj=new Map(attRes.rows.map(r=>[r.subjectId,{
     totalSessions:Number(r.totalSessions||0),
     attended:Number(r.attended||0),
     absent:Number(r.absent||0),
     participationRate:Number(r.totalSessions)>0?Math.round((Number(r.attended)/Number(r.totalSessions))*100):null
    }]));
   }catch{}
  }
  for(const entry of interventionEntries){
   const rec=entry.catalog_id?recordsBySubj.get(entry.catalog_id)||null:null;
   interventions.push({
    subject:entry.subject,
    subjectId:entry.catalog_id||null,
    subjectCategory:SUBJECT_CATEGORIES.LEARNING_INTERVENTION,
    targetCompetencies:rec?.targetCompetencies||'',
    interventionStatus:rec?.interventionStatus||'CONTINUE_INTERVENTION',
    statusRationale:rec?.statusRationale||'',
    summary:computeInterventionSummary(rec||{}),
    attendance:entry.catalog_id?(attBySubj.get(entry.catalog_id)||{totalSessions:0,attended:0,absent:0,participationRate:null}):{totalSessions:0,attended:0,absent:0,participationRate:null},
    historicalAcademicGradesPreserved:Array.isArray(entry.terms)&&entry.terms.some(Number.isInteger)
   });
  }
 }
 if(guidanceEntries.length){
  const subjectIds=guidanceEntries.map(e=>e.catalog_id).filter(Boolean);
  const ratingsBySubj=new Map();
  if(subjectIds.length){
   try{
    const gRes=await client.query(
     `SELECT subject_id::text AS "subjectId",term,overall_rating AS "overallRating",
             domain_ratings AS "domainRatings",observations
      FROM learner_guidance_assessments
      WHERE school_id=$1 AND school_year_id=$2 AND student_id=$3 AND subject_id=ANY($4::uuid[])
      ORDER BY term`,
     [schoolId,yearId,studentId,subjectIds]);
    for(const row of gRes.rows){
     if(!ratingsBySubj.has(row.subjectId))ratingsBySubj.set(row.subjectId,[]);
     ratingsBySubj.get(row.subjectId).push(row);
    }
   }catch{}
  }
  for(const entry of guidanceEntries){
   const termRows=entry.catalog_id?(ratingsBySubj.get(entry.catalog_id)||[]):[];
   guidancePrograms.push({
    subject:entry.subject,
    subjectId:entry.catalog_id||null,
    subjectCategory:SUBJECT_CATEGORIES.GUIDANCE_PROGRAM,
    terms:[1,2,3].map(t=>termRows.find(r=>Number(r.term)===t)?.overallRating||null),
    details:termRows,
    policyNote:'Non-numerical descriptive assessment attached separately to SF9 (DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021).'
   });
  }
 }
 return {interventions,guidancePrograms};
}
async function reportProgress(client,args,program,yearRange=null){
 const result=await client.query(`WITH expected AS (
   SELECT DISTINCT trim(coalesce(nullif(trim(p.subject_name),''),p.period_name)) subject,p.department_id,
          p.subject_id::text AS subject_id,ss.subject_category
   FROM class_periods p
   LEFT JOIN school_subjects ss ON ss.school_id=p.school_id AND ss.subject_id=p.subject_id
   WHERE p.school_id=$1 AND p.grade_level=$3 AND p.section=$4 AND p.active
 ), submitted AS (
   SELECT subject,department_id,term,(submitted->>$5)::int score FROM jhs_class_records
   WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND section=$4 AND submitted ? $5
 ), subjects AS (
   SELECT subject,department_id,max(subject_id) AS subject_id,max(subject_category) AS subject_category
   FROM (
     SELECT subject,department_id,subject_id,subject_category FROM expected
     UNION ALL
     SELECT subject,department_id,NULL::text AS subject_id,NULL::text AS subject_category FROM submitted
   ) u
   GROUP BY subject,department_id
 )
 SELECT s.subject,s.department_id,s.subject_id,s.subject_category,array_agg(g.score ORDER BY t.term) terms FROM subjects s
 CROSS JOIN generate_series(1,3) t(term) LEFT JOIN submitted g
 ON g.subject=s.subject AND g.department_id=s.department_id AND g.term=t.term
 GROUP BY s.subject,s.department_id,s.subject_id,s.subject_category ORDER BY s.subject,s.department_id`,args);
 const evidence=await loadSubjectEvidence(client,args[0]);
 const reconciled=reconcileReportEntries(evidence,result.rows);
 const academicEntries=reconciled.entries.filter(e=>isAcademicSubject(e.subjectCategory));
 const interventionEntries=reconciled.entries.filter(e=>isLearningIntervention(e.subjectCategory));
 const guidanceEntries=reconciled.entries.filter(e=>isGuidanceProgram(e.subjectCategory));
 const academicIdentityReview=reconciled.review.filter(e=>!e.subjectCategory||isAcademicSubject(e.subjectCategory));
 const report=program?tuveraProgress(academicEntries,program,learningProgress):learningProgress(academicEntries);
 report.review.push(...academicIdentityReview);
 if(academicIdentityReview.length)report.average=null;
 report.honors=evaluateAcademicHonors(report);
 const nonAcademic=await loadNonAcademicSf9Summaries(client,args,interventionEntries,guidanceEntries,yearRange);
 report.interventions=nonAcademic.interventions;
 report.guidancePrograms=nonAcademic.guidancePrograms;
 // The adviser may inspect these normalized submitted entries; they are not
 // a second grade store and never alter prior parent report versions.
 return {report,entries:academicEntries,identityReview:academicIdentityReview};
}
// Resolve the printed school-head identity from the existing School Admin
// signatory settings; a unique active Principal remains the role guard.
async function reportSignatories(client,schoolId,adviser){
 const {rows}=await client.query("SELECT display_name FROM school_users WHERE school_id=$1 AND role='PRINCIPAL' AND active=TRUE ORDER BY user_id LIMIT 2",[schoolId]);
 const result={adviser:adviser||null,schoolHead:null,schoolHeadPosition:null,schoolHeadStatus:rows.length===0?'missing':'ambiguous'};
 if(rows.length!==1)return result;
 const clean=value=>String(value??'').trim().replace(/\s+/g,' ');
 const generic=value=>!value||/^(?:(?:school )?principal(?: [ivx]+)?|school head|(?:acting )?(?:officer[- ]in[- ]charge|oic))$/i.test(value);
 const accountName=clean(rows[0].display_name);
 const defaults=await getSchoolForm48Defaults(client,schoolId);
 const officialName=clean(defaults?.approvedBy),officialPosition=clean(defaults?.approvedPosition);
 if(!generic(officialName)&&officialPosition){
  // A generic account label is not a person's name. A named account that
  // disagrees with the configured signer needs review, not a mixed identity.
  if(!generic(accountName)&&accountName.toLowerCase()!==officialName.toLowerCase())return {...result,schoolHeadStatus:'conflict'};
  return {...result,schoolHead:officialName,schoolHeadPosition:officialPosition,schoolHeadStatus:'assigned'};
 }
 return generic(accountName)?{...result,schoolHeadStatus:'missing_identity'}:
  {...result,schoolHead:accountName,schoolHeadStatus:'missing_position'};
}
async function workbook(student,progress,remarks,months,adviser,schoolHead=null,schoolHeadPosition=null){
 const w=new Excel.Workbook();await w.xlsx.readFile(path.join(__dirname,'templates','SF9-G4-10.xlsx'));
 w.views=[{activeTab:0,firstSheet:0,visibility:'visible'}];
 const s=w.worksheets[0];
 // The template's print area ends at row 52. Later rows contain only formatting.
 if(s._rows.length>52)s._rows.length=52;
 const put=(cell,value)=>{s.getCell(cell).value=value??null;};
 const printedHead=schoolHead&&schoolHeadPosition?schoolHead+' — '+schoolHeadPosition:schoolHead;
 for(const [cell,value] of Object.entries({B7:student.brand?.region,B8:student.brand?.division,B9:null,B10:student.brand?.address,B12:student.school,B15:'School Year '+student.year,B14:"LEARNER’S PERFORMANCE REPORT · DRAFT",C17:student.name,C18:student.lrn,I17:student.age,K17:student.sex,I18:student.grade,K18:student.section,B27:printedHead,H27:adviser,Q41:printedHead,X40:adviser}))put(cell,value);
 if(schoolHead&&schoolHeadPosition)for(const address of ['B27','Q41']){const cell=s.getCell(address);cell.alignment={...cell.alignment,wrapText:false,shrinkToFit:true};}
 const averageRow=32+progress.areas.length;
 if(averageRow>=43){
  for(const range of ['B42:H43','I42:I43','J42:K43'])try{s.unMergeCells(range);}catch{}
  for(let r=42;r<averageRow;r++){
   for(let col=2;col<=11;col++)s.getCell(r,col).style={...s.getCell(41,col).style};
   for(const range of [`B${r}:E${r}`,`J${r}:K${r}`])try{s.mergeCells(range);}catch{}
  }
  for(let col=2;col<=11;col++)s.getCell(averageRow,col).style={...s.getCell(42,col).style};
  for(const range of [`B${averageRow}:H${averageRow}`,`J${averageRow}:K${averageRow}`])try{s.mergeCells(range);}catch{}
  put('B'+averageRow,'General Average');
 }
 progress.areas.forEach(({label,terms,final},i)=>{
  const row=32+i;
  if(averageRow>=43&&i>=6)put('B'+row,label);
  terms.forEach((grade,t)=>put('FGH'[t]+row,grade));
  put('I'+row,final);
  put('J'+row,final==null?null:final>=75?'Passed':'Failed');
 });
 put('I'+averageRow,progress.average);
 put('J'+averageRow,progress.average==null?null:progress.average>=75?'Passed':'Failed');
 for(let t=1;t<=3;t++){const c=s.getCell('Q'+(11+t*4));const text=remarks.find(x=>x.term===t)?.remark;c.value='Term '+t+(text?'\n'+text:'');c.alignment={...c.alignment,vertical:'top',wrapText:true,shrinkToFit:true};}
 const totals=[0,0,0];const recorded=new Set();
 for(const m of months){const offset=(m.month+6)%12;if(offset>10||recorded.has(offset))continue;recorded.add(offset);[m.days,m.present,m.absent].forEach((v,i)=>{s.getCell([5,7,9][i],18+offset).value=v;totals[i]+=v;});}
 if(recorded.size>0)totals.forEach((v,i)=>put('AC'+[5,7,9][i],v));
 // Internal curriculum review remains in the adviser API/workspace, not the parent-facing workbook.
 // ExcelJS rewrites the template image anchor with an attribute that is
 // invalid for oneCellAnchor. Keep the original drawing with its image link.
 const template=await Zip.loadAsync(await require('node:fs/promises').readFile(path.join(__dirname,'templates','SF9-G4-10.xlsx')));
 const output=await Zip.loadAsync(await w.xlsx.writeBuffer());
 const drawing='xl/drawings/drawing1.xml';
 output.file(drawing,await template.file(drawing).async('nodebuffer'));
 const sheet='xl/worksheets/sheet1.xml';
 const xml=await output.file(sheet).async('string');
 // SpreadsheetML orders outlinePr before pageSetUpPr.
 output.file(sheet,xml.replace(/(<pageSetUpPr[^>]*\/>)(<outlinePr[^>]*\/>)/,'$2$1'));
 return output.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
function register(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER')];
 async function route(req,res){
  const q=req.method==='POST'?req.body:req.query;
  if(!q||typeof q.student!=='string'||q.student.length>160||!(/^[0-9a-f-]{36}$/i.test(q.year||'')))return res.status(400).json({error:'Select an enrolled learner and school year.'});
  const {schoolId,userId}=req.auth,args=[schoolId,userId,q.year,q.student];let c;
  res.set('Cache-Control','private, no-store');
  try{
   c=await pool.connect();
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
   const isReadOnly=req.method==='GET';
   const scope=await c.query(`SELECT s.full_name name,s.lrn,s.sex,extract(year from age((NOW() AT TIME ZONE 'Asia/Manila')::date,s.birth_date))::int age,
     e.grade_level grade,e.section,y.school_year_label AS "year",y.status AS "yearStatus",y.start_date,y.end_date,k.school_name school,k.document_branding brand
     FROM student_enrollments e JOIN students s USING(school_id,student_id) JOIN schools k USING(school_id)
     JOIN school_years y USING(school_id,school_year_id) WHERE e.school_id=$1 AND e.school_year_id=$3 AND e.student_id=$4
     AND (${isReadOnly?"y.status IN ('ACTIVE','CLOSED')":"y.status='ACTIVE'"}) AND e.enrollment_status='ENROLLED' AND s.active AND e.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'
     AND EXISTS(SELECT FROM class_adviser_assignments a WHERE a.school_id=e.school_id AND a.adviser_user_id=$2 AND a.grade_level=e.grade_level AND a.section=e.section)`,args);
   const fail=(status,msg)=>{throw Object.assign(new Error(msg),{status});};
   const student=scope.rows[0];if(!student)fail(403,'This learner is outside your active advisory section.');
   const signatories=await reportSignatories(c,schoolId,req.auth.displayName);
   const recordArgs=[schoolId,q.year,student.grade,student.section,q.student];
   const program=await tuveraProgram(c,recordArgs);
   const {report:progress,entries,identityReview}=await reportProgress(c,recordArgs,program,{startDate:student.start_date,endDate:student.end_date});
   if(req.path.endsWith('/share')){
    if(![1,2,3].includes(q.term))fail(400,'Choose a grading period.');
    const hasTermConflict=list=>list.some(entry=>Array.isArray(entry.terms)&&Number.isInteger(entry.terms[q.term-1]));
    if(hasTermConflict(identityReview)||program==='review'||(program&&progress.review.length)||hasTermConflict(progress.review))fail(409,'Review this learner’s program and subject mappings before sharing grades.');
    // Never fall back to raw ECR entries for an SPJ draft: excluded courses
    // (including Advanced English) must not leak into a parent report.
    const shareSource=program==='spj'||progress.areas.some(a=>Number.isInteger(a.terms[q.term-1]))
      ? progress.areas.map(a=>({subject:a.label,terms:a.terms}))
      : entries;
    const grades=shareSource
      .filter(a=>Number.isInteger(a.terms[q.term-1])).map(a=>({subject:a.subject,grade:a.terms[q.term-1]}));
    await shareTerm(c,req,student,grades);
   }
   else if(req.method==='POST'){
    if(![1,2,3].includes(q.term)||typeof q.remark!=='string'||q.remark.length>400||!Number.isInteger(q.revision)||q.revision<0)fail(400,'Choose a term and enter up to 400 characters.');
    const changed=await c.query(`INSERT INTO sf9_adviser_comments SELECT $1,$2,$3,$4,$5,1,$6 WHERE $7::integer=0 OR EXISTS
      (SELECT FROM sf9_adviser_comments WHERE school_id=$1 AND year_id=$2 AND student_id=$3 AND term=$4)
      ON CONFLICT(school_id,year_id,student_id,term) DO UPDATE SET remark=excluded.remark,updated_by=excluded.updated_by,
      revision=sf9_adviser_comments.revision+1 WHERE sf9_adviser_comments.revision=$7`,[schoolId,q.year,q.student,q.term,q.remark.trim(),userId,q.revision]);
    if(!changed.rowCount)fail(409,'This comment changed. Reopen the learner before editing.');
   }
   const comments=(await c.query('SELECT term,remark,revision FROM sf9_adviser_comments WHERE school_id=$1 AND year_id=$2 AND student_id=$3',[schoolId,q.year,q.student])).rows;
   res.set('Cache-Control','private, no-store');
   const months=(await c.query(`SELECT extract(month from s.reporting_month)::int AS "month",to_char(s.reporting_month,'YYYY-MM') AS period,s.revision,s.status,m.days,m.absent,m.present FROM sf2_submissions s JOIN sf9_attendance_months m USING(submission_id)
     WHERE s.school_id=$1 AND s.grade_level=$2 AND s.section=$3 AND s.is_current AND s.reporting_month<=date_trunc('month',now() AT TIME ZONE 'Asia/Manila') AND m.student_id=$4 AND s.reporting_month BETWEEN date_trunc('month',$5::date) AND $6::date`,[schoolId,student.grade,student.section,q.student,student.start_date,student.end_date])).rows;
   if(!req.path.endsWith('/export')){const reports=await adviserStatus(c,[schoolId,q.year,q.student]);await c.query('COMMIT');return res.json({comments,reports,progress,months,signatories});}
   await c.query('COMMIT');
   const bytes=await workbook(student,progress,comments,months,signatories.adviser,signatories.schoolHead,signatories.schoolHeadPosition);
   res.set('Content-Disposition','attachment; filename="SF9-Grade-Report.xlsx"');res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(bytes));
  }catch(e){
   if(!c)return res.status(503).json({error:'SF9 is temporarily unavailable. Reconnect and reopen the learner before retrying.'});
   c=await rollbackTransaction(c);
   res.status(e.status||(['23505','40001'].includes(e.code)?409:500)).json({error:e.status?e.message:['23505','40001'].includes(e.code)?'Another change was saved. Refresh the learner.':'Could not prepare this learner’s SF9.'});
  }finally{c?.release();}
 }
 registerParentReview(app,pool,[authenticateSchoolClient,requireSchoolRoles('PARENT')]);
 app.post('/api/jhs-ecr/sf9/share',...auth,route);
 app.get('/api/jhs-ecr/sf9/comments',...auth,route);app.post('/api/jhs-ecr/sf9/comments',...auth,route);app.get('/api/jhs-ecr/sf9/export',...auth,route);
}
module.exports={register,workbook,learningProgress,reportProgress,reportSignatories};
