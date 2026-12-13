'use strict';

async function shareTerm(client, req, student, reportGrades) {
 const {schoolId,userId}=req.auth;
 const {year,term,student:id}=req.body;
 if(!Number.isInteger(term)||term<1||term>3)throw Object.assign(Error('Choose a grading period.'),{status:400});
 const grades=reportGrades??(await client.query(`SELECT subject,(submitted->>$6)::int AS grade FROM jhs_class_records
   WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND section=$4 AND term=$5 AND submitted ? $6
   ORDER BY subject,department_id`,[schoolId,year,student.grade,student.section,term,id])).rows;
 if(!grades.length)throw Object.assign(Error('This learner has no submitted grades for this term.'),{status:409});
 const args=[schoolId,year,id,term];
 const {rows}=await client.query(`SELECT remark FROM sf9_adviser_comments WHERE school_id=$1 AND year_id=$2 AND student_id=$3 AND term=$4`,args);
 const remark=rows[0]?.remark||'';
 await client.query(`WITH previous AS (SELECT version,grades,remark FROM sf9_parent_reports
   WHERE school_id=$1 AND year_id=$2 AND student_id=$3 AND term=$4 ORDER BY version DESC LIMIT 1)
   INSERT INTO sf9_parent_reports(school_id,year_id,student_id,term,version,grades,remark,shared_by)
   SELECT $1,$2,$3,$4,COALESCE((SELECT version FROM previous),0)+1,$5::jsonb,$6,$7
   WHERE NOT EXISTS(SELECT FROM previous WHERE grades=$5::jsonb AND remark=$6)`,[...args,JSON.stringify(grades),remark,userId]);
}

async function adviserStatus(client,args){
 return (await client.query(`WITH latest AS (SELECT DISTINCT ON(term) id,term,version FROM sf9_parent_reports
   WHERE school_id=$1 AND year_id=$2 AND student_id=$3 ORDER BY term,version DESC)
   SELECT term,version,ARRAY(SELECT u.display_name FROM sf9_parent_receipts a
   JOIN school_users u ON u.user_id=a.parent_id WHERE a.report_id=l.id ORDER BY a.acknowledged_at) AS parents
   FROM latest l ORDER BY term`,args)).rows;
}

function registerParentReview(app,pool,auth){
 const linkedBase=`FROM sf9_parent_reports r JOIN parent_student_links l ON l.school_id=r.school_id AND l.student_id=r.student_id
   JOIN students s ON s.school_id=r.school_id AND s.student_id=r.student_id
   JOIN school_years y ON y.school_year_id=r.year_id AND y.school_id=r.school_id
   WHERE r.school_id=$1 AND l.parent_user_id=$2 AND r.student_id=$3 AND l.status='APPROVED'
   `;
 const latest=`NOT EXISTS(SELECT FROM sf9_parent_reports newer WHERE newer.school_id=r.school_id AND newer.year_id=r.year_id
     AND newer.student_id=r.student_id AND newer.term=r.term AND newer.version>r.version)`;
 const path='/api/parent/children/:studentId/grades';
 app.get(path,...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
   // Linked guardians keep read access to versions they previously acknowledged
   // even after graduation/deactivation; unacknowledged latest reports require active status.
   const reports=await pool.query(`SELECT r.id,r.term,r.version,r.grades,r.remark,y.school_year_label AS year,
    (SELECT acknowledged_at FROM sf9_parent_receipts WHERE report_id=r.id AND parent_id=$2) AS acknowledged, (${latest} AND s.active) AS current `+linkedBase+
    ` AND ((s.active AND (${latest})) OR EXISTS(SELECT FROM sf9_parent_receipts WHERE report_id=r.id AND parent_id=$2)) ORDER BY y.start_date DESC,r.term DESC,r.version DESC`,[req.auth.schoolId,req.auth.userId,req.params.studentId]);
   res.json({reports:reports.rows});
  }catch{res.status(503).json({error:'Could not load shared grades.'});}
 });
 app.post(path+'/:reportId/acknowledge',...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(req.params.reportId))return res.sendStatus(400);
  try{
   const result=await pool.query(`INSERT INTO sf9_parent_receipts(report_id,parent_id)
    SELECT r.id,l.parent_user_id `+linkedBase+` AND s.active AND r.id=$4 AND (${latest}) ON CONFLICT(report_id,parent_id)
    DO UPDATE SET acknowledged_at=sf9_parent_receipts.acknowledged_at RETURNING acknowledged_at`,
    [req.auth.schoolId,req.auth.userId,req.params.studentId,req.params.reportId]);
   if(!result.rowCount)return res.status(409).json({error:'This report is no longer available. Refresh the grades.'});
   res.json({acknowledged:result.rows[0].acknowledged_at});
  }catch{res.status(503).json({error:'Could not record your acknowledgement. Please retry.'});}
 });
}
module.exports={shareTerm,adviserStatus,registerParentReview};
