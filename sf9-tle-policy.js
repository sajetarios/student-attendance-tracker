'use strict';

// Scope of the reviewed report layout. Other cohorts keep their existing SF9.
const scope={
 school:'e4f0dd17-a6d4-40fc-8a11-8d6b0b797206',
 year:'31427fb0-4e75-4945-ba5b-70f04cd837a0',
 program:'7417bb46-3822-4aea-a7e9-9c58e55d4e2c',
 grade:'Grade 8',section:'SPJ TUVERA'
};
const prefix=['sf9.tle',scope.year,scope.program,scope.grade,scope.section].join('/');
const keys=[1,2,3].map(term=>prefix+'/'+term);
async function readRules(client){
 const {rows}=await client.query('SELECT setting_key,setting_value FROM school_settings WHERE school_id=$1 AND setting_key=ANY($2::text[])',[scope.school,keys]);
 return keys.map(key=>rows.find(row=>row.setting_key===key)?.setting_value??null);
}
function registerTlePolicy(app,pool,auth,eligible){
 const path='/api/jhs-ecr/sf9/tle-policy';
 app.get(path,...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(req.auth.schoolId!==scope.school)return res.json({available:false});
  try{
   const subjects=await pool.query(`SELECT s.subject_id AS id,s.subject_name AS name,d.department_name AS department
    FROM school_subjects s JOIN school_departments d USING(school_id,department_id)
    JOIN school_years y ON y.school_id=s.school_id AND y.school_year_id=$2 AND y.status='ACTIVE'
    WHERE s.school_id=$1 AND s.active AND d.active ORDER BY d.department_name,s.subject_name`,[scope.school,scope.year]);
   res.json({available:subjects.rows.length>0,subjects:subjects.rows.filter(eligible),rules:await readRules(pool)});
  }catch{res.status(503).json({error:'Could not load the SF9 reporting rule.'});}
 });
 app.post(path,...auth,async(req,res)=>{
  if(req.auth.schoolId!==scope.school)return res.sendStatus(403);
  const {subjectId,firstTerm,lastTerm,memo,allAreas}=req.body||{};
  if(![1,2,3].includes(firstTerm)||![1,2,3].includes(lastTerm)||lastTerm<firstTerm||
    typeof subjectId!=='string'||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subjectId))||
    typeof allAreas!=='boolean'||typeof memo!=='string'||!memo.trim()||memo.length>250)return res.status(400).json({error:'Choose a catalog subject, a term range and the issued memo reference.'});
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   const catalog=await c.query(`SELECT s.subject_id AS id,s.subject_name AS name FROM school_subjects s JOIN school_departments d USING(school_id,department_id)
     JOIN school_years y ON y.school_id=s.school_id AND y.school_year_id=$3 AND y.status='ACTIVE'
     WHERE s.school_id=$1 AND s.subject_id=$2 AND s.active AND d.active FOR SHARE OF s,y,d`,[scope.school,subjectId,scope.year]);
   if(!catalog.rowCount||!eligible(catalog.rows[0]))throw Object.assign(Error('Choose an active subject in the current school year.'),{status:409});
   const rule={subjectId,allAreas,memo:memo.trim(),confirmedBy:req.auth.userId};
   const selected=keys.slice(firstTerm-1,lastTerm);
   const saved=await c.query(`INSERT INTO school_settings(school_id,setting_key,setting_value)
    SELECT $1,k,$3::jsonb FROM unnest($2::text[]) AS k ON CONFLICT DO NOTHING`,[scope.school,selected,JSON.stringify(rule)]);
   const rules=await readRules(c);
   if(selected.some(key=>{const existing=rules[keys.indexOf(key)];return existing.subjectId!==subjectId||existing.memo!==rule.memo||existing.allAreas!==allAreas;}))
    throw Object.assign(Error('A selected term already has a different confirmed rule. Choose the terms covered by the new memo.'),{status:409});
   if(saved.rowCount)await c.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
    VALUES($1,'SCHOOL',$2,'SF9_TLE_POLICY_CONFIRMED','school_year',$3,$4::jsonb)`,[scope.school,req.auth.userId,scope.year,JSON.stringify({...rule,firstTerm,lastTerm,program:scope.program,section:scope.section})]);
   await c.query('COMMIT');res.json({rules});
  }catch(e){await c.query('ROLLBACK');res.status(e.status||503).json({error:e.status?e.message:'Could not save the SF9 reporting rule.'});}finally{c.release();}
 });
}
module.exports={scope,readRules,registerTlePolicy};
