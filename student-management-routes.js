'use strict';
const ExcelJS = require('exceljs');
const MAX_ROWS = 2000, MAX_BYTES = 5 * 1024 * 1024;
const clean = v => String(v ?? '').replace(/^\uFEFF/, '').trim();
const validText = (value,max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const headerMap = {studentid:'studentId',studentno:'studentId',studentnumber:'studentId',fullname:'fullName',studentname:'fullName',name:'fullName',sex:'sex',gender:'sex',grade:'gradeLevel',gradelevel:'gradeLevel',yearlevel:'gradeLevel',section:'section',lrn:'lrn',parentname:'parentName',guardianname:'parentName',parentmobile:'parentMobile',guardianmobile:'parentMobile'};
function csvRows(text) {
 const rows=[];let row=[],v='',q=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(q){if(c==='"'&&text[i+1]==='"'){v+='"';i++;}else if(c==='"')q=false;else v+=c;}else if(c==='"'&&!v)q=true;else if(c===','){row.push(v);v='';}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(v);v='';if(row.some(x=>clean(x)))rows.push(row);row=[];}else v+=c;}
 row.push(v);if(row.some(x=>clean(x)))rows.push(row);if(q)throw Error('CSV quotation marks are incomplete.');return rows;
}
async function readRows(body){
 let matrix;
 if(typeof body.csvText==='string'){if(Buffer.byteLength(body.csvText)>MAX_BYTES)throw Error('CSV must be 5 MB or smaller.');matrix=csvRows(body.csvText);}
 else if(typeof body.fileBase64==='string'){const b=Buffer.from(body.fileBase64,'base64');if(!b.length||b.length>MAX_BYTES)throw Error('Excel file must be 5 MB or smaller.');const w=new ExcelJS.Workbook();await w.xlsx.load(b);const sh=w.worksheets[0];if(!sh)throw Error('No worksheet found.');matrix=[];sh.eachRow({includeEmpty:false},r=>matrix.push(r.values.slice(1).map(c=>c&&typeof c==='object'&&'text'in c?c.text:c&&typeof c==='object'&&'result'in c?c.result:c==null?'':String(c))));}
 else throw Error('Choose a CSV or Excel (.xlsx) file.');
 if(matrix.length<2||matrix.length-1>MAX_ROWS)throw Error('The file must contain 1–2,000 student rows and a header row.');
 const keys=matrix[0].map(h=>headerMap[clean(h).replace(/(?:\\r\\n|\\n|\\r)+$/gi,'').toLowerCase().replace(/[^a-z0-9]/g,'')]||null);
 for(const k of ['studentId','fullName','sex','gradeLevel','section'])if(!keys.includes(k))throw Error('Required columns: Student ID, Full Name, Sex, Grade Level, Section. Guardian details and LRN are optional.');
 return matrix.slice(1).map((r,i)=>{const o={rowNumber:i+2};keys.forEach((k,j)=>{if(k)o[k]=clean(r[j]);});return o;}).filter(r=>Object.entries(r).some(([key,value])=>key!=='rowNumber'&&clean(value)));
}
function validate(r){const e=[];if(!r.studentId||r.studentId.length>80)e.push('Student ID is required (max 80).');if(!r.fullName||r.fullName.length>200)e.push('Full name is required (max 200).');if(!['MALE','FEMALE'].includes(clean(r.sex).toUpperCase()))e.push('Sex must be Male or Female.');if(!r.gradeLevel||r.gradeLevel.length>40)e.push('Grade level is required (max 40).');if(!r.section||r.section.length>100)e.push('Section is required (max 100).');if((r.parentName||'').length>160)e.push('Parent/guardian full name is too long (max 160).');if((r.parentMobile||'').length>30)e.push('Parent/guardian mobile is too long (max 30).');if((r.lrn||'').length>30)e.push('LRN is too long.');return e;}
function normalizeGradeLevel(value){const text=clean(value).toUpperCase().replace(/\s+/g,' ');const match=text.match(/^(?:GRADE|GR)\s*(\d+)$/)||text.match(/^(\d+)$/);return match?'GRADE '+Number(match[1]):text;}
function normalizeSection(value){return clean(value).toUpperCase().replace(/\s+/g,' ');}
function registerStudentManagementRoutes(app,pool,auth){
 const {authenticateSchoolClient,requireSchoolRoles}=auth;
 const manager=requireSchoolRoles('SCHOOL_ADMIN','TEACHER'),admin=requireSchoolRoles('SCHOOL_ADMIN');
 async function preview(req,rows){
  const ids=[...new Set(rows.map(r=>clean(r.studentId)).filter(Boolean))],lrns=[...new Set(rows.map(r=>clean(r.lrn)).filter(Boolean))];
  const ex=ids.length?await pool.query(
   `SELECT s.student_id AS id,(s.school_id=$1) AS in_school,s.active,s.archived_at,
          CASE WHEN s.school_id=$1 THEN s.full_name ELSE NULL END AS name,
          CASE WHEN s.school_id=$1 THEN COALESCE(en.grade_level,s.grade_level) ELSE NULL END AS grade_level,
          CASE WHEN s.school_id=$1 THEN COALESCE(en.section,s.section) ELSE NULL END AS section
    FROM students s
    LEFT JOIN LATERAL (
      SELECT e.grade_level,e.section FROM student_enrollments e
      JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
      WHERE e.school_id=s.school_id AND e.student_id=s.student_id
        AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED'
      ORDER BY e.created_at DESC LIMIT 1
    ) en ON TRUE WHERE s.student_id=ANY($2::text[])`,
   [req.auth.schoolId,ids]):{rows:[]};
  const em=new Map(ex.rows.map(x=>[x.id,x]));
  const lx=lrns.length?await pool.query('SELECT lrn,student_id FROM students WHERE school_id=$1 AND lrn=ANY($2::text[])',[req.auth.schoolId,lrns]):{rows:[]};
  const lm=new Map(lx.rows.map(x=>[x.lrn,x.student_id]));
  let allowed=[];
  let selectedScope=null;
  let scopeSelectionError=null;
  if(req.auth.role==='TEACHER'){
   if(!req.auth.teacherDesignations?.includes('CLASS_ADVISER'))return rows.map(r=>({...r,action:'ERROR',errors:['Only Class Advisers may bulk-register students.']}));
   const a=await pool.query('SELECT assignment_id AS "assignmentId",grade_level AS "gradeLevel",section FROM class_adviser_assignments WHERE school_id=$1 AND adviser_user_id=$2',[req.auth.schoolId,req.auth.userId]);
   allowed=a.rows;
   const requestedAssignmentId=clean(req.body?.advisoryAssignmentId);
   if(requestedAssignmentId){
    selectedScope=allowed.find(item=>String(item.assignmentId)===requestedAssignmentId)||null;
    if(!selectedScope)scopeSelectionError='The selected import destination is not assigned to your advisory account.';
   }else if(allowed.length===1){
    selectedScope=allowed[0];
   }
   if(selectedScope){
    rows=rows.map(r=>({...r,gradeLevel:selectedScope.gradeLevel,section:selectedScope.section,advisoryScopeApplied:true}));
   }
  }
  const level=await pool.query('SELECT level_mode FROM school_academic_levels WHERE school_id=$1',[req.auth.schoolId]);
  const mode=level.rows[0]?.level_mode||'JHS_ONLY';
  const seen=new Set(),seenLrn=new Set();
  return rows.map(r=>{
   const errors=validate(r),id=clean(r.studentId),lrn=clean(r.lrn),found=em.get(id);
   const grade=normalizeGradeLevel(r.gradeLevel);
   if((['GRADE 11','GRADE 12'].includes(grade)&&mode==='JHS_ONLY')||
      (['GRADE 7','GRADE 8','GRADE 9','GRADE 10'].includes(grade)&&mode==='SHS_ONLY'))
     errors.push('This grade is not enabled in the school academic-level settings.');
   const inAdvisoryScope=req.auth.role!=='TEACHER'||(found?.in_school&&allowed.some(item=>normalizeGradeLevel(item.gradeLevel)===normalizeGradeLevel(found.grade_level)&&normalizeSection(item.section)===normalizeSection(found.section)));
   const existingStudent=found?.in_school?(inAdvisoryScope?{ studentId:id,fullName:found.name,gradeLevel:found.grade_level,section:found.section,active:found.active }:{ outsideAdvisoryScope:true }):null;if(seen.has(id))errors.push('Student ID is duplicated in this file.');seen.add(id);
   if(lrn&&seenLrn.has(lrn))errors.push('LRN is duplicated in this file.');if(lrn)seenLrn.add(lrn);
   if(scopeSelectionError)errors.push(scopeSelectionError);
   if(req.auth.role==='TEACHER'&&!scopeSelectionError&&!allowed.some(item=>normalizeGradeLevel(item.gradeLevel)===normalizeGradeLevel(r.gradeLevel)&&normalizeSection(item.section)===normalizeSection(r.section)))errors.push(allowed.length?'Grade/section is not assigned to your advisory account.':'No advisory section is assigned to your account. Ask the School Administrator to assign your class first.');
   let action='CREATE';
   if(found&&!found.in_school)errors.push('This Student ID is unavailable for registration. Choose a different Student ID.');
   else if(found&&req.auth.role==='TEACHER'&&!inAdvisoryScope)errors.push('Existing learner is outside your assigned advisory section.');
   else if(found&&(!found.active||found.archived_at))errors.push('Student is inactive or archived; ask the administrator to review.');
   else if(found)action=(req.auth.role==='SCHOOL_ADMIN' && req.body?.updateExisting === true)?'UPDATE':'SKIP';
   if(lrn&&lm.has(lrn)&&lm.get(lrn)!==id)errors.push('LRN already belongs to another student.');
   if(errors.length)action='ERROR';
   return {...r,sex:clean(r.sex).toUpperCase(),action,errors,existingStudent};
  });
 }
 app.post('/api/students/import/preview',authenticateSchoolClient,manager,async(req,res)=>{
  try{const rows=await readRows(req.body||{}),checked=await preview(req,rows);const summary={create:0,update:0,skip:0,error:0};checked.forEach(r=>summary[r.action.toLowerCase()]++);res.json({rows:checked,summary,total:checked.length});}
  catch(e){res.status(400).json({error:e.message||'Could not read import file.'});}
 });
 app.post('/api/students/import/commit',authenticateSchoolClient,manager,async(req,res)=>{
  let rows,checked;
  try{rows=await readRows(req.body||{});checked=await preview(req,rows);}catch(e){return res.status(400).json({error:e.message||'Could not read import file.'});}
  const bad=checked.filter(r=>r.action==='ERROR');if(bad.length)return res.status(409).json({error:'Import has errors. Correct the file and preview again.',rows:bad});
  const actionable=checked.filter(r=>r.action!=='SKIP');
  if(!actionable.length)return res.json({ok:true,created:0,updated:0,skipped:checked.length,total:0,message:'All listed students already exist; no records changed.'});
  const c=await pool.connect();let created=0,updated=0,skipped=checked.length-actionable.length;
  try{
   await c.query('BEGIN');const y=await c.query("SELECT school_year_id FROM school_years WHERE school_id=$1 AND status='ACTIVE' FOR SHARE",[req.auth.schoolId]);
   for(const r of actionable){
    const saved=r.action==='CREATE'
     ? await c.query(`INSERT INTO students(school_id,student_id,lrn,full_name,grade_level,section,parent_name,parent_mobile,sex,qr_token)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,gen_random_uuid())
        ON CONFLICT(student_id) DO NOTHING RETURNING student_id`,
        [req.auth.schoolId,r.studentId,r.lrn||null,r.fullName,y.rowCount?'Unassigned':r.gradeLevel,y.rowCount?'Unassigned':r.section,r.parentName||null,r.parentMobile||'',r.sex])
     : await c.query(`UPDATE students SET lrn=COALESCE($3,lrn),full_name=$4,parent_name=COALESCE(NULLIF($5,''),parent_name),parent_mobile=COALESCE(NULLIF($6,''),parent_mobile),sex=$7,qr_token=COALESCE(qr_token,gen_random_uuid()),updated_at=NOW()
        WHERE school_id=$1 AND student_id=$2 AND active=TRUE AND archived_at IS NULL RETURNING student_id`,
        [req.auth.schoolId,r.studentId,r.lrn||null,r.fullName,r.parentName||null,r.parentMobile||'',r.sex]);
    if(!saved.rowCount)throw Object.assign(Error('A record changed during import. Preview again.'),{statusCode:409});
    if(y.rowCount)await c.query(`INSERT INTO student_enrollments(school_id,student_id,school_year_id,grade_level,section,enrollment_date,enrollment_status,created_by_user_id)
     VALUES($1,$2,$3,$4,$5,(NOW() AT TIME ZONE 'Asia/Manila')::date,'ENROLLED',$6)
     ON CONFLICT(school_id,student_id,school_year_id) DO UPDATE SET grade_level=EXCLUDED.grade_level,section=EXCLUDED.section,updated_at=NOW()
     WHERE student_enrollments.enrollment_status='ENROLLED'`,[req.auth.schoolId,r.studentId,y.rows[0].school_year_id,r.gradeLevel,r.section,req.auth.userId]);
    else await c.query('UPDATE students SET grade_level=$3,section=$4 WHERE school_id=$1 AND student_id=$2',[req.auth.schoolId,r.studentId,r.gradeLevel,r.section]);
    if(r.action==='CREATE')created++;else updated++;
   }
   await c.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details) VALUES($1,'SCHOOL',$2,'STUDENT_BULK_IMPORT','student_import',$3,$4::jsonb)`,[req.auth.schoolId,req.auth.userId,require('crypto').randomUUID(),JSON.stringify({created,updated,skipped})]);
   await c.query('COMMIT');res.json({ok:true,created,updated,skipped,total:created+updated});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});res.status(e.statusCode|| (e.code==='23505'?409:500)).json({error:e.message||'Import failed. An LRN may already be registered.'});}finally{c.release();}
 });
 app.post('/api/students/batch',authenticateSchoolClient,requireSchoolRoles('SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER'),async(req,res)=>{
  const role=req.auth.role,isTeacher=role==='TEACHER',isDepartmentHead=role==='DEPARTMENT_HEAD';
  const ids=[...new Set((Array.isArray(req.body?.studentIds)?req.body.studentIds:[]).map(clean).filter(Boolean))],action=clean(req.body?.action).toUpperCase();
  if(!ids.length||ids.length>500||ids.some(x=>x.length>80)||!['ACTIVATE','DEACTIVATE','ARCHIVE','SET_SEX','ASSIGN'].includes(action))return res.status(400).json({error:'Select 1–500 students and a valid action.'});
  if(isTeacher&&(!req.auth.teacherDesignations?.includes('CLASS_ADVISER')||!['SET_SEX','ASSIGN'].includes(action)))return res.status(403).json({error:'Class Advisers may change sex or move learners only within their own advisory sections.'});
  if(isDepartmentHead&&(!req.auth.departmentId||req.auth.departmentCode==='UNASSIGNED'||!['SET_SEX','ASSIGN'].includes(action)))return res.status(403).json({error:'Department Heads may change sex or section only for students in their own department. Account status actions remain School Admin only.'});
  const b=req.body||{};
  // The same name, LRN or guardian detail must never be copied across many
  // learners. Reject these fields even when an old cached client submits them.
  const individualFields=['fullName','lrn','parentName','parentMobile','studentId'];
  if(individualFields.some(key=>Object.prototype.hasOwnProperty.call(b,key)))return res.status(400).json({
   error:'Names, LRNs, student IDs and guardian details cannot be batch-edited. Edit these fields individually for each learner.'
  });
  const submittedFields=Object.keys(b).filter(key=>!['action','studentIds'].includes(key));
  const permissible=action==='SET_SEX'?['sex']:action==='ASSIGN'?['gradeLevel','section']:[];
  if(submittedFields.some(key=>!permissible.includes(key)))return res.status(400).json({error:'This bulk action includes fields that do not belong to the selected operation.'});
  if(action==='SET_SEX'&&!['MALE','FEMALE'].includes(clean(b.sex).toUpperCase()))
   return res.status(400).json({error:'Select Male or Female for this specific group. Use individual Edit for learner-specific changes.'});
  if(action==='ASSIGN'&&(!validText(b.gradeLevel,40)||!validText(b.section,100)))
   return res.status(400).json({error:'Select an existing grade and section.'});
  if(action==='ASSIGN'&&(String(b.gradeLevel)!==clean(b.gradeLevel)||String(b.section)!==clean(b.section)))
   return res.status(400).json({error:'Choose a grade and section without extra spaces.'});
  if(action==='ASSIGN'&&isTeacher&&!req.auth.teacherDesignations?.includes('CLASS_ADVISER'))
   return res.status(403).json({error:'Only assigned Class Advisers may move learners.'});
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   let found;
   if(isTeacher){
    found=await c.query(`SELECT s.student_id FROM students s
      LEFT JOIN LATERAL (SELECT e.grade_level,e.section FROM student_enrollments e JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id WHERE e.school_id=s.school_id AND e.student_id=s.student_id AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED' ORDER BY e.created_at DESC LIMIT 1) en ON TRUE
      WHERE s.school_id=$1 AND s.student_id=ANY($2::text[]) AND s.active=TRUE AND s.archived_at IS NULL
        AND (
          EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=s.school_id AND ca.adviser_user_id=$3 AND ca.grade_level=COALESCE(en.grade_level,s.grade_level) AND ca.section=COALESCE(en.section,s.section))
          OR EXISTS(SELECT 1 FROM student_enrollments pending JOIN school_years pending_sy ON pending_sy.school_id=pending.school_id AND pending_sy.school_year_id=pending.school_year_id
           WHERE pending.school_id=s.school_id AND pending.student_id=s.student_id AND pending.created_by_user_id=$3
             AND pending.section='Unassigned' AND pending.enrollment_status='ENROLLED' AND pending_sy.status='ACTIVE'
             AND EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=s.school_id AND ca.adviser_user_id=$3 AND ca.grade_level=pending.grade_level))
        )
      FOR UPDATE OF s`,[req.auth.schoolId,ids,req.auth.userId]);
   }else if(isDepartmentHead){
    if(!req.auth.departmentId||req.auth.departmentCode==='UNASSIGNED')throw Object.assign(new Error('Your account must be assigned to a department.'),{statusCode:403});
    found=await c.query(`SELECT s.student_id FROM students s
      LEFT JOIN LATERAL (SELECT e.grade_level,e.section FROM student_enrollments e JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id WHERE e.school_id=s.school_id AND e.student_id=s.student_id AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED' ORDER BY e.created_at DESC LIMIT 1) en ON TRUE
      WHERE s.school_id=$1 AND s.student_id=ANY($2::text[]) AND s.active=TRUE AND s.archived_at IS NULL
        AND EXISTS(SELECT 1 FROM class_periods p WHERE p.school_id=s.school_id AND p.department_id=$3 AND p.active=TRUE
          AND p.grade_level=COALESCE(en.grade_level,s.grade_level)
          AND p.section IS NOT NULL AND TRIM(p.section)=COALESCE(en.section,s.section))
      FOR UPDATE OF s`,[req.auth.schoolId,ids,req.auth.departmentId]);
   }else{
    found=await c.query('SELECT student_id,active,archived_at FROM students WHERE school_id=$1 AND student_id=ANY($2::text[]) FOR UPDATE',[req.auth.schoolId,ids]);
   }
   if(found.rowCount!==ids.length||(!isTeacher&&!isDepartmentHead&&!['ACTIVATE','ARCHIVE'].includes(action)&&found.rows.some(x=>!x.active||x.archived_at))||(action==='ARCHIVE'&&found.rows.some(x=>x.archived_at))){
    await c.query('ROLLBACK');return res.status(409).json({error:'Some selected records are unavailable or outside your authorized scope. Refresh and try again.'});
   }
   if(action==='ASSIGN'){
    if(isTeacher){
     const dest=await c.query(`SELECT 1 FROM class_adviser_assignments ca
        WHERE ca.school_id=$1 AND ca.adviser_user_id=$2 AND ca.grade_level=$3 AND ca.section=$4
        UNION SELECT 1 FROM school_sections ss
        WHERE ss.school_id=$1 AND ss.grade_level=$3 AND ss.section_name=$4 AND ss.active=TRUE
          AND EXISTS(SELECT 1 FROM class_adviser_assignments ca
            WHERE ca.school_id=$1 AND ca.adviser_user_id=$2 AND ca.grade_level=$3)
          AND NOT EXISTS(SELECT 1 FROM students s
            JOIN student_enrollments e ON e.school_id=s.school_id AND e.student_id=s.student_id
            JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
            WHERE s.school_id=$1 AND s.student_id=ANY($5::text[]) AND sy.status='ACTIVE'
              AND (e.section<>'Unassigned' OR e.grade_level<>$3 OR e.created_by_user_id<>$2))
        LIMIT 1`,[req.auth.schoolId,req.auth.userId,clean(b.gradeLevel),clean(b.section),ids]);
     if(!dest.rowCount){await c.query('ROLLBACK');return res.status(403).json({error:'You may assign your advisory learners or your own unassigned SF1 imports to a registered section of the same grade.'});}
    }else if(isDepartmentHead){
     const dest=await c.query(`SELECT 1 FROM class_periods WHERE school_id=$1 AND department_id=$2 AND active=TRUE AND grade_level=$3 AND section IS NOT NULL AND TRIM(section)=$4 LIMIT 1`,[req.auth.schoolId,req.auth.departmentId,clean(b.gradeLevel),clean(b.section)]);
     if(!dest.rowCount){await c.query('ROLLBACK');return res.status(403).json({error:'You may assign learners only to an active section in your department.'});}
    }else{
     const dest=await c.query(`SELECT 1 FROM (
        SELECT en.grade_level,en.section FROM student_enrollments en
        JOIN school_years sy ON sy.school_id=en.school_id AND sy.school_year_id=en.school_year_id
        WHERE en.school_id=$1 AND sy.status='ACTIVE' AND en.enrollment_status='ENROLLED'
        UNION
        SELECT p.grade_level,p.section FROM class_periods p WHERE p.school_id=$1 AND p.active=TRUE AND p.section IS NOT NULL
       ) existing WHERE existing.grade_level=$2 AND existing.section=$3 LIMIT 1`,
       [req.auth.schoolId,b.gradeLevel,b.section]);
     if(!dest.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Create or enroll the destination section before bulk-assigning learners to it.'});}
    }
   }
   if(['ACTIVATE','DEACTIVATE','ARCHIVE'].includes(action)){
    const active=action==='ACTIVATE';
    await c.query('UPDATE students SET active=$3,archived_at=CASE WHEN $4 THEN NOW() WHEN $5 THEN NULL ELSE archived_at END,updated_at=NOW() WHERE school_id=$1 AND student_id=ANY($2::text[])',[req.auth.schoolId,ids,active,action==='ARCHIVE',active]);
    await c.query('UPDATE student_accounts SET active=$3,updated_at=NOW() WHERE school_id=$1 AND student_id=ANY($2::text[])',[req.auth.schoolId,ids,active]);
    if(!active)await c.query('UPDATE student_sessions SET revoked_at=NOW() WHERE school_id=$1 AND student_account_id IN (SELECT student_account_id FROM student_accounts WHERE school_id=$1 AND student_id=ANY($2::text[])) AND revoked_at IS NULL',[req.auth.schoolId,ids]);
   }else{
    if(action==='SET_SEX'){
     await c.query('UPDATE students SET sex=$3,updated_at=NOW() WHERE school_id=$1 AND student_id=ANY($2::text[])',
       [req.auth.schoolId,ids,clean(b.sex).toUpperCase()]);
    }
    if(action==='ASSIGN'){
     const y=await c.query("SELECT school_year_id FROM school_years WHERE school_id=$1 AND status='ACTIVE' FOR SHARE",[req.auth.schoolId]);
     if(y.rowCount){
      for(const id of ids){
       const saved=await c.query(`INSERT INTO student_enrollments(school_id,student_id,school_year_id,grade_level,section,enrollment_date,enrollment_status,created_by_user_id)
        VALUES($1,$2,$3,$4,$5,CURRENT_DATE,'ENROLLED',$6)
        ON CONFLICT(school_id,student_id,school_year_id) DO UPDATE SET grade_level=EXCLUDED.grade_level,section=EXCLUDED.section,updated_at=NOW()
        WHERE student_enrollments.enrollment_status='ENROLLED' RETURNING student_id`,[req.auth.schoolId,id,y.rows[0].school_year_id,b.gradeLevel,b.section,req.auth.userId]);
       if(!saved.rowCount)throw Object.assign(new Error('A selected learner has a closed or non-active enrollment. Historical enrollment was not changed.'),{statusCode:409});
      }
     }else{
      if(isTeacher||isDepartmentHead)throw Object.assign(new Error('An active school year is required before changing student placement.'),{statusCode:409});
      for(const id of ids)await c.query('UPDATE students SET grade_level=$3,section=$4,updated_at=NOW() WHERE school_id=$1 AND student_id=$2',[req.auth.schoolId,id,b.gradeLevel,b.section]);
     }
    }
   }
   await c.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
     VALUES($1,'SCHOOL',$2,'STUDENT_BULK_'||$3,'student_batch',$4,$5::jsonb)`,
     [req.auth.schoolId,req.auth.userId,action,require('crypto').randomUUID(),JSON.stringify({studentIds:ids,departmentId:isDepartmentHead?req.auth.departmentId:null,changes:action==='SET_SEX'?{sex:clean(b.sex).toUpperCase()}:action==='ASSIGN'?{gradeLevel:b.gradeLevel,section:b.section}:{status:action}})]);
   await c.query('COMMIT');res.json({ok:true,updated:ids.length,action});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});res.status(e.statusCode||(e.code==='23505'?409:500)).json({error:e.statusCode?e.message:e.code==='23505'?'An LRN is already assigned to another student.':'Could not complete batch action.'});}finally{c.release();}
 });
}
module.exports={registerStudentManagementRoutes};
