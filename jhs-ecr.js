'use strict';
const components=['Written or oral work','Product or performance task','Summative test 1','Summative test 2','Term examination'];
const englishGroup=[20,50,30],practicalGroup=[20,60,20];
const learningAreas=[
 ['English',englishGroup],['Filipino',englishGroup],['Mathematics',englishGroup,['Math']],
 ['Science',englishGroup],['Araling Panlipunan',englishGroup,['AP']],
 ['Values Education',englishGroup,['VE']],['GMRC',englishGroup],
 ['TLE',practicalGroup,['Technology and Livelihood Education']],['EPP',practicalGroup],
 ['MAPEH',practicalGroup]
].map(([name,weights,aliases=[]])=>({name,weights,aliases}));
function standardArea(subject){
 const name=subject.trim().toLowerCase().replace(/\s*(?:grade\s*)?(?:7|8|9|10)$/,'').trim();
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
function breakdown(activities,id,w){
 if(!w)return null;
 const totals=components.map(()=>[0,0]);
 for(const a of activities){
  if(!Object.hasOwn(a.scores,id))return null;
  totals[a.kind][0]+=a.scores[id];
  totals[a.kind][1]+=a.max;
 }
 if(totals.some(t=>!t[1]))return null;
 const [written,performance,s1,s2,exam]=totals.map(([n,d])=>n/d);
 const points=[written*w[0],performance*w[1],(s1*.3+s2*.3+exam*.4)*w[2]];
 const initialGrade=points.reduce((total,value)=>total+value,0);
 const initial=Math.floor(initialGrade*100+1e-9);
 const lower=[0,468,935,1401,1868,2335,2801,3268,3734,4201,4667,5134,5601,6067,6534];
 const grade=initial>=7000?Math.min(100,75+Math.floor((initial-7000)/118)):60+lower.filter(x=>initial>=x).length-1;
 return {totals,points,initialGrade,grade};
}
function calculate(activities,id,w){return breakdown(activities,id,w)?.grade??null;}
const catalog=`SELECT DISTINCT p.grade_level grade,p.section,trim(coalesce(nullif(trim(p.subject_name),''),p.period_name)) subject,p.department_id dept,
 EXISTS(SELECT FROM teacher_period_assignments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$2) teaches,
 EXISTS(SELECT FROM class_adviser_assignments a WHERE a.school_id=p.school_id AND a.grade_level=p.grade_level AND a.section=p.section AND a.adviser_user_id=$2) advises
 FROM class_periods p WHERE p.school_id=$1 AND p.active AND p.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'`;
function register(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 require('./sf9-report').register(app,pool,{authenticateSchoolClient,requireSchoolRoles});
 const auth=[authenticateSchoolClient,requireSchoolRoles('TEACHER','DEPARTMENT_HEAD')];
 async function handler(req,res){
  const c=await pool.connect();
  try{
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
   const {schoolId,userId,departmentId,role}=req.auth;
   const head=role==='DEPARTMENT_HEAD';
   const years=await c.query("SELECT school_year_id id,school_year_label label,extract(year from start_date)::int start FROM school_years WHERE school_id=$1 AND status='ACTIVE'",[schoolId]);
   const year=years.rows[0];
   const rows=(await c.query(catalog,[schoolId,userId])).rows.filter(r=>head?r.dept===departmentId&&departmentId:r.teaches||r.advises);
   const classes=[];
   for(const r of rows){
    const prev=classes.find(x=>x.grade===r.grade&&x.section===r.section&&x.subject===r.subject&&x.dept===r.dept);
    if(prev){prev.teaches||=r.teaches;prev.advises||=r.advises;}else classes.push(r);
   }
   const done=async data=>{await c.query('COMMIT');res.set('Cache-Control','private, no-store').json(data);};
   if(req.path.endsWith('/classes'))return await done({year,classes,components,head,learningAreas:head?learningAreas.map(({name,weights})=>({name,weights})):undefined});
   const q=req.method==='GET'?req.query:req.body;
   const row=classes.find(r=>r.grade===q.grade&&r.section===q.section&&r.subject===q.subject&&r.dept===q.dept);
   const term=Number(q.term);
   const reject=(status,message)=>{throw Object.assign(new Error(message),{status});};
   if(!year||year.id!==q.year||!row||![1,2,3].includes(term))reject(403,'Refresh and select an assigned class in the active school year.');
   const key=[schoolId,year.id,row.grade,row.section,row.subject,row.dept,term];
   const ruleKey=[schoolId,year.id,row.grade,row.subject,row.dept];
   const rule=(await c.query('SELECT weights,rule_name,guideline FROM jhs_grading_rules WHERE (school_id,year_id,grade,subject,department_id)=($1,$2,$3,$4,$5)',ruleKey)).rows[0];
   const weights=year.start===2026?(rule?.weights||standard(row.subject)):null;
   if(head){
    if(req.method==='POST'){
     if(weights||year.start!==2026)reject(409,'This subject already has a rule or the school year is unsupported.');
     const chosen=selectedRule(q);
     if(!chosen)reject(400,'Select a grading rule. For a separate program, enter its guideline and three positive percentages totaling 100.');
     await c.query(`INSERT INTO jhs_grading_rules(school_id,year_id,grade,subject,department_id,weights,confirmed_by,rule_name,guideline)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[...ruleKey,chosen.weights,userId,chosen.name,chosen.source]);
     return await done({weights:chosen.weights,ruleName:chosen.name,guideline:chosen.source});
    }
    return await done({weights,ruleName:rule?(rule.rule_name||'Previously confirmed rule'):standardArea(row.subject)?.name,
     guideline:rule?rule.guideline:'DepEd Order No. 015, s. 2026'});
   }
   const roster=(await c.query(`SELECT s.student_id id,s.full_name name,s.sex FROM student_enrollments e JOIN students s USING(school_id,student_id) WHERE e.school_id=$1 AND e.school_year_id=$2 AND e.grade_level=$3 AND e.section=$4 AND e.enrollment_status='ENROLLED' AND s.active ORDER BY s.full_name,s.student_id`,key.slice(0,4))).rows;
   const rec=(await c.query('SELECT * FROM jhs_class_records WHERE (school_id,year_id,grade,section,subject,department_id,term)=($1,$2,$3,$4,$5,$6,$7)',key)).rows[0]||{activities:[],revision:0,submitted:null};
   if(req.method==='GET'){
    const details=row.teaches?Object.fromEntries(roster.map(s=>[s.id,breakdown(rec.activities,s.id,weights)])):{};
    const grades=Object.fromEntries(Object.entries(details).map(([id,d])=>[id,d?.grade??null]));
    return await done({roster,weights,revision:rec.revision,activities:row.teaches?rec.activities:[],submitted:rec.submitted,grades,details});
   }
   if(!row.teaches)reject(403,'Only the assigned subject teacher can save scores.');
   if(rec.submitted||q.revision!==rec.revision)reject(409,'This record changed or was submitted. Reopen it to review.');
   if(q.submit){
    if(!roster.length||!weights)reject(400,'A confirmed grading rule and enrolled learners are required.');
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
    rec.activities=rec.activities.filter(x=>x.id!==a.id).concat({id:a.id,title:a.title.trim(),kind:a.kind,max:a.max,followUp:Object.fromEntries(followUp),scores:{...retained,...a.scores}});
   }
   const saved=await c.query(`INSERT INTO jhs_class_records VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,$9) ON CONFLICT(school_id,year_id,grade,section,subject,department_id,term) DO UPDATE SET revision=jhs_class_records.revision+1,activities=excluded.activities,submitted=excluded.submitted WHERE jhs_class_records.revision=$10`,[...key,JSON.stringify(rec.activities),rec.submitted&&JSON.stringify(rec.submitted),rec.revision]);
   if(!saved.rowCount)reject(409,'Another change was saved. Reopen the record.');
   await done({saved:true});
  }catch(e){await c.query('ROLLBACK');const conflict=['40001','23505'].includes(e.code);if(!e.status&&!conflict)console.error('JHS ECR',e.message);res.status(e.status||(conflict?409:500)).json({error:e.status?e.message:conflict?'Another change was saved. Reopen the record.':'Could not load or save this class record.'});}finally{c.release();}
 }
 app.get('/api/jhs-ecr/classes',...auth,handler);
 app.get('/api/jhs-ecr/record',...auth,handler);
 app.post('/api/jhs-ecr/record',...auth,handler);
}
module.exports={register,calculate,standard,selectedRule};
