'use strict';
const {shareTerm,adviserStatus,registerParentReview}=require('./sf9-parent-review');
const path=require('node:path');
const Excel=require('exceljs');
const Zip=require('jszip');
const labels=['Filipino','English','Mathematics','Science','Araling Panlipunan','Values Education','TLE','MAPEH','Music and Arts','Physical Education and Health'];
const aliases=[['filipino'],['english'],['math','mathematics'],['science'],['ap','araling panlipunan'],['values education','gmrc ve','gmrc values education','ve','esp'],['tle','epp tle','technology and livelihood education'],['mapeh'],['music and arts','music arts'],['physical education and health','pe and health','pe health']];
function key(subject){return subject.toLowerCase().replace(/[^a-z0-9]+/g,' ').replace(/\b(?:grade|g)?\s*(?:7|8|9|10)\b/g,'').trim().replace(/\s+/g,' ');}
const mean=xs=>xs.every(Number.isInteger)?Math.round(xs.reduce((a,b)=>a+b,0)/xs.length):null;
async function workbook(student,grades,remarks,months,adviser){
 const w=new Excel.Workbook();await w.xlsx.readFile(path.join(__dirname,'templates','SF9-G4-10.xlsx'));
 w.views=[{activeTab:0,firstSheet:0,visibility:'visible'}];
 const s=w.worksheets[0];
 // The template's print area ends at row 52. Later rows contain only formatting.
 if(s._rows.length>52)s._rows.length=52;
 const put=(cell,value)=>{s.getCell(cell).value=value??null;};
 for(const [cell,value] of Object.entries({B7:student.brand?.region,B8:student.brand?.division,B9:null,B10:student.brand?.address,B12:student.school,B15:'School Year '+student.year,B14:"LEARNER’S PERFORMANCE REPORT · DRAFT",C17:student.name,C18:student.lrn,I17:student.age,K17:student.sex,I18:student.grade,K18:student.section,H27:adviser,X40:adviser}))put(cell,value);
 const values=labels.map(()=>[null,null,null]);const seen=new Set(),extra=[];
 for(const g of grades){
  const i=aliases.findIndex(a=>a.includes(key(g.subject))),slot=i+'-'+g.term;
  if(i<0||seen.has(slot)){extra.push(g);if(i>=0)values[i][g.term-1]=null;continue;}
  seen.add(slot);values[i][g.term-1]=g.grade;
 }
 for(let t=0;t<3;t++){if(values[8][t]!=null||values[9][t]!=null)values[7][t]=mean([values[8][t],values[9][t]]);}
 const finals=values.map(mean);
 values.forEach((v,i)=>{const r=32+i;v.forEach((n,t)=>put('FGH'[t]+r,n));put('I'+r,finals[i]);if(finals[i]!=null)put('J'+r,finals[i]>=75?'Passed':'Failed');});
 const average=extra.length?null:mean(finals.slice(0,8));put('I42',average);if(average!=null)put('J42',average>=75?'Passed':'Failed');
 for(let t=1;t<=3;t++){const c=s.getCell('Q'+(11+t*4));const text=remarks.find(x=>x.term===t)?.remark;c.value='Term '+t+(text?'\n'+text:'');c.alignment={...c.alignment,vertical:'top',wrapText:true,shrinkToFit:true};}
 const totals=[0,0,0];const recorded=new Set();
 for(const m of months){const offset=(m.month+6)%12;if(offset>10||recorded.has(offset))continue;recorded.add(offset);[m.days,m.present,m.absent].forEach((v,i)=>{s.getCell([5,7,9][i],18+offset).value=v;totals[i]+=v;});}
 if(recorded.size===11)totals.forEach((v,i)=>put('AC'+[5,7,9][i],v));
 if(extra.length){const notes=w.addWorksheet('Subject review');notes.addRow(['Subject requiring review','Term','Submitted grade']);for(const g of grades)notes.addRow([g.subject,g.term,g.grade]);}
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
  const {schoolId,userId}=req.auth,args=[schoolId,userId,q.year,q.student];const c=await pool.connect();
  try{
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
   const scope=await c.query(`SELECT s.full_name name,s.lrn,s.sex,extract(year from age(current_date,s.birth_date))::int age,
     e.grade_level grade,e.section,y.school_year_label AS "year",y.start_date,y.end_date,k.school_name school,k.document_branding brand
     FROM student_enrollments e JOIN students s USING(school_id,student_id) JOIN schools k USING(school_id)
     JOIN school_years y USING(school_id,school_year_id) WHERE e.school_id=$1 AND e.school_year_id=$3 AND e.student_id=$4
     AND y.status='ACTIVE' AND e.enrollment_status='ENROLLED' AND s.active AND e.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'
     AND EXISTS(SELECT FROM class_adviser_assignments a WHERE a.school_id=e.school_id AND a.adviser_user_id=$2 AND a.grade_level=e.grade_level AND a.section=e.section)`,args);
   const fail=(status,msg)=>{throw Object.assign(new Error(msg),{status});};
   const student=scope.rows[0];if(!student)fail(403,'This learner is outside your active advisory section.');
   if(req.path.endsWith('/share'))await shareTerm(c,req,student);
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
   if(!req.path.endsWith('/export')){const reports=await adviserStatus(c,[schoolId,q.year,q.student]);await c.query('COMMIT');return res.json({comments,reports});}
   const grades=(await c.query(`SELECT subject,term,(submitted->>$5)::int grade FROM jhs_class_records WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND section=$4 AND submitted ? $5`,[schoolId,q.year,student.grade,student.section,q.student])).rows;
   const months=(await c.query(`SELECT extract(month from s.reporting_month)::int AS "month",m.days,m.absent,m.present FROM sf2_submissions s JOIN sf9_attendance_months m USING(submission_id)
     WHERE s.school_id=$1 AND s.grade_level=$2 AND s.section=$3 AND s.is_current AND m.student_id=$4 AND s.reporting_month BETWEEN date_trunc('month',$5::date) AND $6::date`,[schoolId,student.grade,student.section,q.student,student.start_date,student.end_date])).rows;
   await c.query('COMMIT');
   const bytes=await workbook(student,grades,comments,months,req.auth.displayName);
   res.set('Content-Disposition','attachment; filename="SF9-Grade-Report.xlsx"');res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(bytes));
  }catch(e){await c.query('ROLLBACK');res.status(e.status||(['23505','40001'].includes(e.code)?409:500)).json({error:e.status?e.message:['23505','40001'].includes(e.code)?'Another change was saved. Refresh the learner.':'Could not prepare this learner’s SF9.'});}finally{c.release();}
 }
 registerParentReview(app,pool,[authenticateSchoolClient,requireSchoolRoles('PARENT')]);
 app.post('/api/jhs-ecr/sf9/share',...auth,route);
 app.get('/api/jhs-ecr/sf9/comments',...auth,route);app.post('/api/jhs-ecr/sf9/comments',...auth,route);app.get('/api/jhs-ecr/sf9/export',...auth,route);
}
module.exports={register,workbook};
