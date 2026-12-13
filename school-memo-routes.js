'use strict';
const express=require('express');
const suspension=require('./suspension-policy');
const {validDurations,planSchoolShortening,saveSchoolShortening}=require('./shortened-class-schedule');
const {validHours}=require('./form48-calculations');
const {manilaDate}=require('./staff-lunch-routes');
const {createHash}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CATEGORIES=new Set(['GENERAL','SCHOOL_ADVISORY','SCHEDULE_NOTICE','CLASS_SUSPENSION']);
const AUDIENCES=new Set(['ALL_USERS','SCHOOL_STAFF']);
const MIME=new Set(['application/pdf','image/jpeg','image/png']);
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const cleaned=(v,max=160)=>String(v||'').trim().slice(0,max+1);
const decoded=v=>{try{return decodeURIComponent(String(v||''));}catch(_){return '';}};
const validDate=v=>DAY.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&
  new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function validMemoDocument(bytes,mime){
 if(!MIME.has(mime)||!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>4194304)return false;
 if(mime==='application/pdf')return bytes.subarray(0,5).toString('ascii')==='%PDF-';
 if(mime==='image/jpeg')return bytes.length>3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 return bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
}
const DTR_KEYS=['AM_IN','AM_OUT','PM_IN','PM_OUT'];
function readTemporaryHours(raw){
 if(!raw)return null;
 try {
  const input=JSON.parse(decoded(raw));
  if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).length!==4||!Object.keys(input).every(key=>DTR_KEYS.includes(key)))return null;
  const hours=Object.fromEntries(DTR_KEYS.map(key=>[key,String(input[key]||'')]));
  return validHours(hours)?hours:null;
 }catch(_){return null;}
}
function durationDays(from,to){
 return Math.round((Date.parse(to+'T12:00:00Z')-Date.parse(from+'T12:00:00Z'))/86400000);
}
function memoViewer(auth){
 if(auth?.type==='SCHOOL_USER'&&auth.schoolId&&auth.userId)
  return {kind:'SCHOOL_USER',id:auth.userId,schoolId:auth.schoolId,role:auth.role};
 if(auth?.type==='STUDENT'&&auth.schoolId&&auth.studentAccountId)
  return {kind:'STUDENT',id:auth.studentAccountId,schoolId:auth.schoolId,role:'STUDENT'};
 return null;
}
function canReadMemo(viewer,audience){
 return Boolean(viewer)&&(audience==='ALL_USERS'||(audience==='SCHOOL_STAFF'
  &&viewer.kind==='SCHOOL_USER'&&viewer.role!=='PARENT'));
}
function registerSchoolMemoRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const principal=[authenticateSchoolClient,requireSchoolRoles('PRINCIPAL')];
 const raw=express.raw({type:['application/pdf','image/jpeg','image/png'],limit:'4mb'});
 const fail=(res,e)=>{console.error('School memo:',e.message);return res.status(503).json({error:'School memorandum service is temporarily unavailable.'});};
 function viewerAccess(req,res,next){
  const actor=memoViewer(req.auth);
  if(!actor)return res.status(403).json({error:'A school staff, parent, or registered student account is required.'});
  req.memoViewer=actor;next();
 }
 const read=[authenticateSchoolClient,viewerAccess];
 const privateResponse=res=>res.set('Cache-Control','private, no-store');
 async function findMemo(req,res,id,includeContent=false){
  if(!UUID.test(id)){res.status(400).json({error:'Invalid memorandum ID.'});return null;}
  const a=req.memoViewer;
  const result=await pool.query(
    'SELECT '+(includeContent?'m.content,m.content_type,m.filename,':'')+
    'm.memo_id AS "memoId",m.school_id AS "schoolId",m.audience,m.title,m.archived_at FROM school_memoranda m WHERE m.school_id=$1 AND m.memo_id=$2',
    [a.schoolId,id]);
  const memo=result.rows[0];
  if(!memo||(memo.archived_at&&!(includeContent&&a.role==='PRINCIPAL'))){res.status(404).json({error:'This memorandum is not available.'});return null;}
  if(!canReadMemo(a,memo.audience)){res.status(403).json({error:'This memorandum is for school personnel only.'});return null;}
  return memo;
 }
 app.get('/api/school-memos',...read,async(req,res)=>{
  privateResponse(res);
  const viewer=req.memoViewer,limit=Math.min(50,Math.max(1,Number.parseInt(req.query?.limit,10)||20));
  const repository=req.query?.repository==='1';
  const status=repository?String(req.query.status||'all'):'published';
  const allowed=['all','active','upcoming','past','archived','published'];
  const isPrincipal=viewer.role==='PRINCIPAL';
  if(!allowed.includes(status))return res.status(400).json({error:'Invalid memorandum filter.'});
  if(status==='archived'&&!isPrincipal)return res.status(403).json({error:'Archived records are restricted to the principal.'});
  const includeArchived=repository&&isPrincipal&&['all','archived'].includes(status);
  const offset=repository?Math.min(1000000,Math.max(0,Number.parseInt(req.query.offset,10)||0)):0;
  const query=repository?String(req.query.q||'').trim().slice(0,160):'';
  const memoId=repository?String(req.query.id||''):'';
  if(memoId&&!UUID.test(memoId))return res.status(400).json({error:'Invalid memorandum ID.'});
  const oldest=repository&&req.query.sort==='oldest';
  try{
   const result=await pool.query(`
    SELECT m.memo_id AS "memoId",m.title,m.summary,m.category,m.audience,
     to_char(m.effective_date,'YYYY-MM-DD') AS "effectiveDate",
     to_char(m.end_date,'YYYY-MM-DD') AS "endDate",
     m.suspension_scope AS "suspensionScope",m.work_arrangement AS "workArrangement",($2='SCHOOL_USER' AND $3::uuid=ANY(m.essential_ids)) AS "essentialPersonnel",
     to_char(m.resumed_on,'YYYY-MM-DD') AS "resumedOn",to_char(m.resumed_at_time,'HH24:MI') AS "resumedTime",to_char(m.suspension_start,'HH24:MI') AS "policyStart",
     CASE WHEN EXISTS(SELECT 1 FROM school_users viewer WHERE viewer.school_id=m.school_id AND viewer.user_id=$3 AND viewer.role='PRINCIPAL' AND $2='SCHOOL_USER') THEN m.essential_ids ELSE NULL END AS "essentialIds",
     (SELECT a.audit_id::text FROM school_memo_audit a WHERE a.school_id=m.school_id AND a.memo_id=m.memo_id
      AND a.action='RECONCILED' AND a.detail->>'kind'='SUSPENSION_CORRECTION' ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1) AS "correctionRevision",
     (SELECT a.detail->>'reason' FROM school_memo_audit a WHERE a.school_id=m.school_id AND a.memo_id=m.memo_id
      AND a.action='RECONCILED' AND a.detail->>'kind'='SUSPENSION_CORRECTION' ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1) AS "correctionReason",
     m.dtr_hours AS "dtrHours",m.class_period_minutes AS "classPeriodMinutes",m.filename,
     m.published_at AS "publishedAt",m.archived_at AS "archivedAt",u.display_name AS "publisher",
     a.acknowledged_at AS "acknowledgedAt",
     cal.exception_type AS "calendarExceptionType",
     to_char(cal.suspension_time,'HH24:MI') AS "suspensionTime",
     to_char(cal.dismissal_time,'HH24:MI') AS "dismissalTime"
    FROM school_memoranda m
    JOIN school_users u ON u.school_id=m.school_id AND u.user_id=m.published_by
    LEFT JOIN school_memo_acknowledgments a ON a.school_id=m.school_id AND a.memo_id=m.memo_id
     AND a.viewer_kind=$2 AND a.viewer_id=$3
    LEFT JOIN LATERAL (
     SELECT e.exception_type,e.suspension_time,e.dismissal_time
     FROM school_calendar_exceptions e
     WHERE e.school_id=m.school_id AND e.memo_id=m.memo_id
     ORDER BY e.calendar_date ASC LIMIT 1
    ) cal ON TRUE
    WHERE m.school_id=$1 AND (m.archived_at IS NULL OR $6::boolean)
     AND (m.audience='ALL_USERS' OR ($4::boolean AND m.audience='SCHOOL_STAFF'))
     AND ($7='' OR strpos(lower(concat_ws(' ',m.title,m.summary,replace(m.category,'_',' '),m.audience,m.published_at::date::text,m.effective_date::text,m.end_date::text)),lower($7))>0)
     AND ($8='all' OR ($8='published' AND m.archived_at IS NULL)
       OR ($8='archived' AND m.archived_at IS NOT NULL)
       OR (m.archived_at IS NULL AND CASE $8
         WHEN 'active' THEN (m.resumed_on IS NULL OR m.resumed_on>(NOW() AT TIME ZONE 'Asia/Manila')::date) AND m.effective_date<=(NOW() AT TIME ZONE 'Asia/Manila')::date AND (m.end_date IS NULL OR m.end_date>=(NOW() AT TIME ZONE 'Asia/Manila')::date)
         WHEN 'upcoming' THEN m.effective_date>(NOW() AT TIME ZONE 'Asia/Manila')::date
         WHEN 'past' THEN m.resumed_on<=(NOW() AT TIME ZONE 'Asia/Manila')::date OR m.effective_date IS NULL OR m.end_date<(NOW() AT TIME ZONE 'Asia/Manila')::date
         ELSE FALSE END))
     AND ($9::uuid IS NULL OR m.memo_id=$9::uuid)
    ORDER BY m.published_at ${oldest?'ASC':'DESC'},m.memo_id ${oldest?'ASC':'DESC'} LIMIT $5 OFFSET $10`,
    [viewer.schoolId,viewer.kind,viewer.id,
      viewer.kind==='SCHOOL_USER'&&viewer.role!=='PARENT',repository?limit+1:limit,includeArchived,query,status,memoId||null,offset]);
   const rows=result.rows.slice(0,limit);
   return res.json({memoranda:rows,hasMore:repository&&result.rows.length>limit,unacknowledgedInPage:rows.filter(x=>!x.acknowledgedAt).length,
    notice:'Acknowledgment is explicit. Delivery and login alone do not establish that a memorandum was read.'});
  }catch(e){return fail(res,e);}
 });
 app.post('/api/school-memos',...principal,raw,async(req,res)=>{
  privateResponse(res);
  const title=cleaned(decoded(req.headers['x-memo-title']),180),summary=cleaned(decoded(req.headers['x-memo-summary']),1200),
    category=String(req.headers['x-memo-category']||'GENERAL').toUpperCase(),
    audience=String(req.headers['x-memo-audience']||'ALL_USERS').toUpperCase(),
    date=String(req.headers['x-memo-effective-date']||'').trim(),
    endDate=String(req.headers['x-memo-end-date']||'').trim(),
    dtrRequested=String(req.headers['x-memo-apply-dtr']||'false')==='true',
    dtrHours=dtrRequested?readTemporaryHours(req.headers['x-memo-dtr-hours']):null,
    type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase(),
    filename=cleaned(decoded(req.headers['x-filename']||'memo.pdf'),160).replace(/[^a-zA-Z0-9 ._()\-]/g,'_');
  const teachingRequested=req.headers['x-memo-shortened-class']==='true';
  const original=Number(req.headers['x-memo-original-minutes']),adjusted=Number(req.headers['x-memo-adjusted-minutes']);
  const preview=teachingRequested&&req.headers['x-memo-preview']==='true';
  const hasBody=Buffer.isBuffer(req.body)&&req.body.length>0;
  const noFile=!req.headers['x-filename']&&!hasBody&&(!type||type==='application/octet-stream')&&Number(req.headers['content-length']||0)===0;
  const dismissal=String(req.headers['x-memo-dismissal-time']||'').trim();
  const learnerSuspension=category==='CLASS_SUSPENSION';
  let policy;
  try{if(learnerSuspension)policy=suspension.readPolicy(req.headers);}catch(e){return res.status(400).json({error:e.message});}
  const indefinite=learnerSuspension&&req.headers['x-suspension-indefinite']==='true';
  if(learnerSuspension&&(!summary||!validDate(date)||date<manilaDate()||
      (indefinite?Boolean(endDate):!validDate(endDate)||endDate<date||durationDays(date,endDate)>366)||
      dtrRequested||teachingRequested||(dismissal&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(dismissal))))
   return res.status(400).json({error:'Enter a reason, valid dates and a valid suspension start time.'});
  if(dismissal&&!learnerSuspension)return res.status(400).json({error:'A suspension start time requires a suspension directive.'});
  if((teachingRequested&&(!validDurations(original,adjusted)||category!=='SCHEDULE_NOTICE'||audience!=='ALL_USERS'||dtrRequested||
     !date||!endDate||!validDate(date)||!validDate(endDate)||date<manilaDate()||durationDays(date,endDate)>30))||
     (!teachingRequested&&(req.headers['x-memo-original-minutes']||req.headers['x-memo-adjusted-minutes'])))
   return res.status(400).json({error:'Shortened teaching periods require all school users, valid dates and durations, and no personnel DTR adjustment.'});
  if(title.length<5||title.length>180||summary.length>1200||
   !CATEGORIES.has(category)||!AUDIENCES.has(audience)||
   (date&&!validDate(date))||(endDate&&(!validDate(endDate)||!date||endDate<date))||
   (['SCHEDULE_NOTICE','CLASS_SUSPENSION'].includes(category)&&(!date||(!endDate&&!indefinite)))||
   (category==='CLASS_SUSPENSION'&&audience!=='ALL_USERS'&&policy.scope!=='PERSONNEL')||
   (dtrRequested&&(!dtrHours||category!=='SCHEDULE_NOTICE'||
       !date||!endDate||date<manilaDate()||durationDays(date,endDate)>30))||
   (!dtrRequested&&req.headers['x-memo-dtr-hours'])||
   (!noFile&&!preview&&(!filename||!validMemoDocument(req.body,type))))
   return res.status(400).json({error:'Provide valid directive details and effective dates where required. Attachments are optional; attached files must be valid PDF, JPG or PNG. DTR changes require four chronological prescribed times and up to 31 upcoming days.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const planned=teachingRequested?await planSchoolShortening(client,req.auth.schoolId,date,endDate,original,adjusted):[];
   if(preview){
    await client.query('ROLLBACK');
    return res.json({changedPeriods:planned.length,dates:[...new Set(planned.map(p=>p.date))],sample:planned.slice(0,6).map(({date,gradeLevel,section,startTime,endTime})=>({date,gradeLevel,section,startTime,endTime}))});
   }
   const sha=noFile?null:createHash('sha256').update(req.body).digest('hex');
   if(dtrHours){
    // Serialize concurrent Principal publications for this school. No two live
    // prescribed-hour exceptions may compete for the same day.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['memo-dtr:'+req.auth.schoolId]);
    const overlap=await client.query(`
     SELECT memo_id FROM school_memoranda WHERE school_id=$1
      AND archived_at IS NULL AND dtr_hours IS NOT NULL
      AND effective_date<=$3::date AND end_date>=$2::date LIMIT 1`,
      [req.auth.schoolId,date,endDate]);
    if(overlap.rowCount){
     await client.query('ROLLBACK');
     return res.status(409).json({error:'Another active temporary DTR schedule already covers one or more of these dates. Archive or resolve that notice before publishing a conflicting adjustment.',code:'MEMO_DTR_DATE_CONFLICT'});
    }
   }
   if(learnerSuspension){
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), 16016)',[req.auth.schoolId]);
   }
   if(policy){
    if(policy.supersedes){
     const previous=await suspension.endPolicy(client,req.auth.schoolId,req.auth.userId,policy.supersedes,date,summary);
     if(req.headers['x-memo-preview']!=='true')await notifyResumption(client,req.auth.schoolId,policy.supersedes,previous,date,null,'Revised directive: '+title,true);
    }
    const impact=await suspension.planPolicy(client,req.auth.schoolId,date,endDate,dismissal,policy);
    if(req.headers['x-memo-preview']==='true'){await client.query('ROLLBACK');return res.json(impact);}
   }
   const q=await client.query(`
    INSERT INTO school_memoranda(school_id,published_by,title,summary,category,audience,effective_date,end_date,dtr_hours,filename,content_type,content,sha256,class_period_minutes)
    VALUES($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::jsonb,$10,$11,$12,$13,$14::jsonb)
    RETURNING memo_id AS "memoId",published_at AS "publishedAt"`,
    [req.auth.schoolId,req.auth.userId,title,summary,category,audience,date||null,endDate||null,
     dtrHours?JSON.stringify(dtrHours):null,noFile?null:filename,noFile?null:type,noFile?null:req.body,sha,teachingRequested?JSON.stringify({original,adjusted}):null]);
   const id=q.rows[0].memoId;
   if(teachingRequested)await saveSchoolShortening(client,req.auth.schoolId,req.auth.userId,id,planned);
   if(learnerSuspension){
    await client.query(`UPDATE school_memoranda SET suspension_scope=$3,suspension_start=$4::time,work_arrangement=$5,
     essential_ids=$6::uuid[],supersedes=$7 WHERE school_id=$1 AND memo_id=$2`,
     [req.auth.schoolId,id,policy.scope,dismissal||null,policy.scope==='LEARNERS'?null:policy.arrangement,policy.essential,policy.supersedes]);
    await suspension.project(client,req.auth.schoolId,id);
   }
   // Send durable in-app notifications to active school accounts and, for the
   // ALL_USERS audience, active registered student accounts in this school.
   // No unverified browser push delivery is claimed.
   const staff=await client.query(`
    INSERT INTO user_notifications
      (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
    SELECT $1,'SCHOOL_USER',u.user_id,'memo:'||$2::text,'SYSTEM',$3,$4,
      'MEMORANDUM',$2::uuid,'PUBLISHED',
      CASE WHEN u.role='PRINCIPAL' THEN '/principal.html?memo='||$2::text
           WHEN u.role='PARENT' THEN '/parent-portal.html?memo='||$2::text
           ELSE '/portal.html?memo='||$2::text END
    FROM school_users u WHERE u.school_id=$1 AND u.active=TRUE
      AND ($5='ALL_USERS' OR u.role<>'PARENT')
    ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,
    [req.auth.schoolId,id,'School memorandum: '+title,summary.slice(0,280),audience]);
   let learners={rowCount:0};
   if(audience==='ALL_USERS'){
    learners=await client.query(`
     INSERT INTO user_notifications
       (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
     SELECT $1,'STUDENT',sa.student_account_id,'memo:'||$2::text,'SYSTEM',$3,$4,
      'MEMORANDUM',$2::uuid,'PUBLISHED','/student-portal.html?memo='||$2::text
     FROM student_accounts sa JOIN students st ON st.school_id=sa.school_id
        AND st.student_id=sa.student_id AND st.active=TRUE
     WHERE sa.school_id=$1 AND sa.active=TRUE
     ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,
     [req.auth.schoolId,id,'School memorandum: '+title,summary.slice(0,280)]);
   }
   await client.query(`
    INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action,detail)
    VALUES($1,$2,$3,'PUBLISHED',$4::jsonb)`,
    [req.auth.schoolId,id,req.auth.userId,JSON.stringify({category,audience,policy,effectiveDate:date||null,endDate:endDate||null,
      dtrHours,dismissalTime:dismissal||null,classPeriodMinutes:teachingRequested?{original,adjusted}:null,changedPeriods:planned.length,notified:staff.rowCount+learners.rowCount,sha256:sha})]);
   await client.query('COMMIT');
   return res.status(201).json({memoId:id,publishedAt:q.rows[0].publishedAt,
    notifiedAccounts:staff.rowCount+learners.rowCount,
    changedPeriods:planned.length,notice:learnerSuspension?'Suspension published.':teachingRequested?'Published shortened teaching periods; personnel DTR hours remain unchanged.':dtrHours?'Published with date-bounded prescribed DTR hours for school personnel. Actual punches, class timetables, and manual reviews remain unchanged.':'Published as an announcement; no DTR or timetable changes. Delivery does not prove that recipients read the memo.'});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});if(e.policyStatus)return res.status(e.policyStatus).json({error:e.message});if(e.scheduleConflict)return res.status(409).json({error:e.message});return fail(res,e);}finally{client.release();}
 });
 async function notifyResumption(db,schoolId,id,memo,date,time,reason,revised=false){
   await db.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
    SELECT school_id,recipient_kind,recipient_id,'resume:'||request_id,'SYSTEM',$3,$4,'MEMORANDUM',request_id,'RESUMED',action_url
    FROM user_notifications WHERE school_id=$1 AND request_id=$2 AND event_key='memo:'||request_id
    ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[schoolId,id,(revised?'Suspension revised: ':'Resumption: ')+memo.title,date+(time?' '+time:'')+' · '+reason]);
 }
 app.get('/api/suspension-personnel',...principal,async(req,res)=>{
  try{const result=await pool.query("SELECT user_id AS id,display_name AS name FROM school_users WHERE school_id=$1 AND active AND role<>'PARENT' ORDER BY display_name,user_id",[req.auth.schoolId]);
   return privateResponse(res).json({personnel:result.rows});}catch(e){return fail(res,e);}
 });
 app.post('/api/school-memos/:id/correct-suspension',...principal,async(req,res)=>{
  privateResponse(res);
  const b=req.body||{},reason=cleaned(b.reason,500),date=b.date,endDate=b.endDate||null,cutoff=b.cutoff||null;
  if(!UUID.test(req.params.id)||!reason||reason.length>500||!validDate(date)||Number(date.slice(0,4))<2000||Number(date.slice(0,4))>2100||
     (endDate&&(!validDate(endDate)||endDate<date||durationDays(date,endDate)>366))||
     (cutoff&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(cutoff))||
     !['LEARNERS','PERSONNEL','COMBINED'].includes(b.scope)||
     !['SUSPENDED','REMOTE'].includes(b.arrangement)||
     !Array.isArray(b.essential)||b.essential.some(id=>typeof id!=='string'||!UUID.test(id))||
     (b.expectedRevision!==null&&!UUID.test(b.expectedRevision||''))||b.confirmed!==true)
   return res.status(400).json({error:'Confirm the correct suspension scope, dates, work arrangement, and official reason.'});
  let policy;
  try{policy=suspension.readPolicy({'x-suspension-scope':b.scope,'x-work-arrangement':b.arrangement,'x-essential-personnel':b.essential.join(',')});}
  catch(e){return res.status(400).json({error:e.message});}
  const db=await pool.connect(),{schoolId,userId}=req.auth;
  try{
   await db.query('BEGIN');await suspension.lockSchool(db,schoolId);
   const result=await suspension.correctPolicy(db,schoolId,userId,req.params.id,{...policy,date,endDate,cutoff,reason,expectedRevision:b.expectedRevision});
   if(!result.alreadyCurrent){
    const scopeText={LEARNERS:'Classes only; personnel attendance unchanged',PERSONNEL:'Personnel work only',COMBINED:'Classes and personnel work'}[result.after.scope];
    const body=(scopeText+(result.after.arrangement==='REMOTE'?' · Remote work':result.after.arrangement==='SUSPENDED'?' · Work suspended':'')+
     ' · '+date+(endDate?' to '+endDate:' until lifted')+(cutoff?' from '+cutoff:' · full day')+' · '+reason).slice(0,280);
    await db.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
     SELECT school_id,recipient_kind,recipient_id,'memo-correction:'||$3::text,'SYSTEM',$4,$5,'MEMORANDUM',request_id,'PUBLISHED',action_url
     FROM user_notifications WHERE school_id=$1 AND request_id=$2 AND event_key='memo:'||request_id
     ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[schoolId,req.params.id,result.revision,'Suspension corrected: '+result.title,body]);
   }
   await db.query('COMMIT');
   return res.json({corrected:!result.alreadyCurrent,alreadyCurrent:result.alreadyCurrent,notice:result.alreadyCurrent?'The suspension is already up to date.':'Suspension corrected. Regenerate reports to use the corrected policy. Actual attendance, approvals and original publication history are preserved.'});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});if(e.policyStatus)return res.status(e.policyStatus).json({error:e.message});return fail(res,e);}finally{db.release();}
 });
 app.post('/api/school-memos/:id/resume',...principal,async(req,res)=>{
  const time=req.body?.time||null;
  if(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return res.status(400).json({error:'Enter a valid resumption time.'});
  const date=req.body?.date,reason=cleaned(req.body?.reason,500);
  if(!UUID.test(req.params.id)||!validDate(date)||!reason||reason.length>500)return res.status(400).json({error:'Enter a resumption date and reason.'});
  const db=await pool.connect(),{schoolId,userId}=req.auth;
  try{await db.query('BEGIN');await suspension.lockSchool(db,schoolId);
   const memo=await suspension.endPolicy(db,schoolId,userId,req.params.id,date,reason,time);
   await notifyResumption(db,schoolId,req.params.id,memo,date,time,reason);
   await db.query('COMMIT');return res.json({resumedOn:date});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});if(e.policyStatus)return res.status(e.policyStatus).json({error:e.message});return fail(res,e);}finally{db.release();}
 });
 app.get('/api/school-memos/:id/file',...read,async(req,res)=>{
  privateResponse(res);
  try{
   const m=await findMemo(req,res,req.params.id,true);if(!m)return;
   if(!m.content)return res.status(404).json({error:'No attachment was provided.'});
   res.set('X-Content-Type-Options','nosniff');
   res.set('Content-Security-Policy',"sandbox; default-src 'none'");
   res.set('Content-Type',m.content_type);
   res.set('Content-Disposition','attachment; filename="'+String(m.filename).replace(/[^a-zA-Z0-9 ._()\-]/g,'_')+'"');
   return res.send(m.content);
  }catch(e){return fail(res,e);}
 });
 app.post('/api/school-memos/:id/acknowledge',...read,async(req,res)=>{
  privateResponse(res);
  try{
   const m=await findMemo(req,res,req.params.id);if(!m)return;
   const v=req.memoViewer;
   const result=await pool.query(`
    INSERT INTO school_memo_acknowledgments(school_id,memo_id,viewer_kind,viewer_id)
    VALUES($1,$2,$3,$4)
    ON CONFLICT(school_id,memo_id,viewer_kind,viewer_id) DO NOTHING
    RETURNING acknowledged_at AS "acknowledgedAt"`,
    [v.schoolId,m.memoId,v.kind,v.id]);
   const receipt=result.rowCount?result.rows[0]:(await pool.query(`
    SELECT acknowledged_at AS "acknowledgedAt" FROM school_memo_acknowledgments
    WHERE school_id=$1 AND memo_id=$2 AND viewer_kind=$3 AND viewer_id=$4`,
    [v.schoolId,m.memoId,v.kind,v.id])).rows[0];
   if(!receipt?.acknowledgedAt)throw Error('Acknowledgment receipt unavailable');
   return res.json({acknowledged:true,alreadyAcknowledged:!result.rowCount,acknowledgedAt:receipt.acknowledgedAt,
    notice:'Your explicit acknowledgment has been recorded. It does not imply approval of the memo.'});
  }catch(e){return fail(res,e);}
 });
 app.get('/api/school-memos/:id/receipts',...principal,async(req,res)=>{
  privateResponse(res);
  if(!UUID.test(req.params.id))return res.status(400).json({error:'Invalid memorandum ID.'});
  try{
   const result=await pool.query(`
    SELECT m.memo_id,
      (SELECT COUNT(*)::int FROM user_notifications n WHERE n.school_id=m.school_id
       AND n.event_key='memo:'||m.memo_id::text) AS "notifiedAccounts",
      (SELECT COUNT(*)::int FROM school_memo_acknowledgments a
       WHERE a.school_id=m.school_id AND a.memo_id=m.memo_id) AS "acknowledgedAccounts"
    FROM school_memoranda m WHERE m.school_id=$1 AND m.memo_id=$2`,
    [req.auth.schoolId,req.params.id]);
   if(!result.rowCount)return res.status(404).json({error:'Memorandum not found.'});
   const row=result.rows[0];
   return res.json({notifiedAccounts:row.notifiedAccounts,acknowledgedAccounts:row.acknowledgedAccounts,
    notice:'Notified is an in-app inbox record, not proof of screen display. Acknowledged is an explicit user action.'});
  }catch(e){return fail(res,e);}
 });
 app.post('/api/school-memos/:id/archive',...principal,async(req,res)=>{
  privateResponse(res);
  if(!UUID.test(req.params.id))return res.status(400).json({error:'Invalid memorandum ID.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Never sever the current/future operational calendar source by archiving
   // the supporting Principal memo before the School Admin clears the link.
   const dependent=await client.query(`SELECT 1 FROM school_memoranda WHERE school_id=$1 AND memo_id=$2 AND suspension_scope IS NOT NULL AND resumed_on IS NULL AND (end_date IS NULL OR end_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date) UNION ALL SELECT 1 FROM school_calendar_exceptions
     WHERE school_id=$1 AND memo_id=$2 AND calendar_date>=(NOW() AT TIME ZONE 'Asia/Manila')::date
     UNION ALL SELECT 1 FROM schedule_day_adjustments
     WHERE school_id=$1 AND memo_id=$2 AND school_date>=(NOW() AT TIME ZONE 'Asia/Manila')::date
     LIMIT 1`,[req.auth.schoolId,req.params.id]);
   if(dependent.rowCount){
    await client.query('ROLLBACK');
    return res.status(409).json({error:'This memorandum is linked to a current or upcoming calendar/schedule change. First update the existing change in School Calendar or Date-Specific Changes.'});
   }
   const result=await client.query(`
    UPDATE school_memoranda SET archived_at=NOW(),archived_by=$3
    WHERE school_id=$1 AND memo_id=$2 AND archived_at IS NULL RETURNING memo_id`,
    [req.auth.schoolId,req.params.id,req.auth.userId]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Active memorandum not found.'});}
   await client.query(`INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action)
     VALUES($1,$2,$3,'ARCHIVED')`,[req.auth.schoolId,req.params.id,req.auth.userId]);
   await client.query('COMMIT');
   return res.json({archived:true,notice:'Memo is archived, not deleted. Previous delivery and read history remain in the audit ledger.'});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return fail(res,e);}finally{client.release();}
 });
 // Transactional revocation for Principals: reverts only future/unrecorded linked
 // schedule adjustments and calendar exceptions while preserving historical attendance.
 app.post('/api/school-memos/:id/revoke',...principal,async(req,res)=>{
  privateResponse(res);
  if(!UUID.test(req.params.id))return res.status(400).json({error:'Invalid memorandum ID.'});
  const reason=cleaned(req.body?.reason||'Revoked by Principal',500);
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), 16016)',[req.auth.schoolId]);
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['memo-dtr:'+req.auth.schoolId]);
   const found=await client.query(
    `SELECT memo_id,title,audience,archived_at,suspension_scope FROM school_memoranda
     WHERE school_id=$1 AND memo_id=$2 FOR UPDATE`,
    [req.auth.schoolId,req.params.id]);
   if(!found.rowCount||found.rows[0].archived_at){
    await client.query('ROLLBACK');
    return res.status(404).json({error:'Active memorandum not found.'});
   }
   const memo=found.rows[0];
   if(memo.suspension_scope){await client.query('ROLLBACK');return res.status(409).json({error:'Use Lift suspension to preserve its effective history.'});}
   const revertedAdjustments=await client.query(
    `DELETE FROM schedule_day_adjustments a
     WHERE a.school_id=$1 AND a.memo_id=$2
       AND a.school_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
       AND NOT EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=a.school_id AND e.period_id=a.period_id AND e.school_date=a.school_date AND e.sync_status='ACCEPTED')
       AND NOT EXISTS(SELECT 1 FROM class_qr_sessions s WHERE s.school_id=a.school_id AND s.period_id=a.period_id AND s.school_date=a.school_date)
       AND NOT EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=a.school_id AND m.period_id=a.period_id AND m.school_date=a.school_date)
       AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=a.school_id AND f.period_id=a.period_id AND f.school_date=a.school_date AND f.finalized=TRUE)
     RETURNING adjustment_id`,
    [req.auth.schoolId,memo.memo_id]);
   const revertedCalendar=await client.query(
    `DELETE FROM school_calendar_exceptions
     WHERE school_id=$1 AND memo_id=$2
       AND calendar_date >= (NOW() AT TIME ZONE 'Asia/Manila')::date
     RETURNING exception_id`,
    [req.auth.schoolId,memo.memo_id]);
   await client.query(
    `UPDATE school_memoranda SET archived_at=NOW(),archived_by=$3
     WHERE school_id=$1 AND memo_id=$2`,
    [req.auth.schoolId,memo.memo_id,req.auth.userId]);
   await client.query(
    `INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action,detail)
     VALUES($1,$2,$3,'REVOKED',$4::jsonb)`,
    [req.auth.schoolId,memo.memo_id,req.auth.userId,JSON.stringify({
     reason,revertedAdjustments:revertedAdjustments.rowCount,revertedCalendar:revertedCalendar.rowCount
    })]);
   await client.query(`
    INSERT INTO user_notifications
      (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
    SELECT $1,'SCHOOL_USER',u.user_id,'memo-revoked:'||$2::text,'SYSTEM',$3,$4,
      'MEMORANDUM',$2::uuid,'REVOKED',
      CASE WHEN u.role='PRINCIPAL' THEN '/principal.html?memo='||$2::text
           WHEN u.role='PARENT' THEN '/parent-portal.html?memo='||$2::text
           ELSE '/portal.html?memo='||$2::text END
    FROM school_users u WHERE u.school_id=$1 AND u.active=TRUE
      AND ($5='ALL_USERS' OR u.role<>'PARENT')
    ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,
    [req.auth.schoolId,memo.memo_id,'Memorandum revoked: '+memo.title,
     reason.slice(0,280),memo.audience]);
   if(memo.audience==='ALL_USERS'){
    await client.query(`
     INSERT INTO user_notifications
       (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
     SELECT $1,'STUDENT',sa.student_account_id,'memo-revoked:'||$2::text,'SYSTEM',$3,$4,
      'MEMORANDUM',$2::uuid,'REVOKED','/student-portal.html?memo='||$2::text
     FROM student_accounts sa JOIN students st ON st.school_id=sa.school_id
        AND st.student_id=sa.student_id AND st.active=TRUE
     WHERE sa.school_id=$1 AND sa.active=TRUE
     ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,
     [req.auth.schoolId,memo.memo_id,'Memorandum revoked: '+memo.title,reason.slice(0,280)]);
   }
   await client.query('COMMIT');
   return res.json({
    revoked:true,archived:true,
    revertedAdjustments:revertedAdjustments.rowCount,
    revertedCalendar:revertedCalendar.rowCount,
    notice:'Memorandum revoked and archived. Future unrecorded schedule/calendar directives were reverted; historical records remain intact.'
   });
  }catch(e){await client.query('ROLLBACK').catch(()=>{});return fail(res,e);}finally{client.release();}
 });
}
module.exports={registerSchoolMemoRoutes,validMemoDocument,memoViewer,canReadMemo,readTemporaryHours,durationDays};
