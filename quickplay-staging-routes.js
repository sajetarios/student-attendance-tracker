'use strict';
const {createHash,randomUUID}=require('node:crypto');
const path=require('node:path');
const {publicFileHeaders}=require('./public-asset-cache');
const quizSource=require('./quickplay-quiz-staging');
const visualSource=require('./quickplay-cloudflare-visual-staging');
const teamFor=(sessionId,studentId)=>createHash('sha256').update(String(sessionId)+':'+String(studentId)).digest()[0]%2;
const playerLabel=(sessionId,studentId)=>'Player '+createHash('sha256').update(String(sessionId)+':leaderboard:'+String(studentId)).digest('hex').slice(0,8).toUpperCase();
function rankQuizPlayers(rows,sessionId,studentId){
 const ordered=rows.map(r=>({id:String(r.student_id),points:Number(r.points)||0,answered:Number(r.answered)||0}))
   .sort((a,b)=>b.points-a.points||playerLabel(sessionId,a.id).localeCompare(playerLabel(sessionId,b.id)));
 let rank=0,last=null;
 const players=ordered.map((r,i)=>{
   if(r.points!==last){rank=i+1;last=r.points;}
   return {id:r.id,label:playerLabel(sessionId,r.id),rank,points:r.points,answered:r.answered};
 });
 const mine=studentId==null?null:players.find(p=>p.id===String(studentId));
 const publicPlayer=({label,rank,points,answered})=>({label,rank,points,answered});
 return {leaderboard:players.filter(p=>p.points>0).slice(0,5).map(publicPlayer),
   ...(studentId==null?{}:{myRank:mine?.rank??null,myLabel:playerLabel(sessionId,studentId)})};
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const challengeTexts=[
  'Explain an idea in 20 seconds.','Give one example from today’s lesson.',
  'Sum up the topic in just five words.','Connect today’s lesson to real life.',
  'Ask a useful question about the lesson.','Name one similarity or difference.'
];
const fail=(status,message)=>Object.assign(new Error(message),{status});
const clean=(x,max)=>typeof x==='string'&&x.trim().length<=max?x.trim():'';
const grade=x=>clean(x,100).toLowerCase().replace(/^grade\s*/,'').trim();
const section=x=>clean(x,100).toLowerCase();
const norm=x=>"regexp_replace(lower(trim("+x+")), '^grade[[:space:]]*', '')";
const sec=x=>'lower(trim('+x+'))';
function classKeys(body){
  const g=grade(body?.grade),s=section(body?.section);
  if(!g||!s)throw fail(400,'Select an assigned class.');
  return [g,s];
}
function settingsFor(kind,body){
  if(!['wheel','sprint','vote','detective','quiz'].includes(kind))throw fail(400,'Choose a supported game.');
  if(kind==='vote'){
    const choices=Array.isArray(body?.choices)?body.choices.map(x=>clean(x,45)):[];
    if(choices.length!==2||choices.some(x=>!x))throw fail(400,'Enter two voting choices.');
    return {choices};
  }
  if(kind==='quiz'){
    if(![15,20,30,45,60,90,120].includes(body?.durationSeconds))throw fail(400,'Choose a 15, 20, 30, 45, or 60-second round, or 90 or 120 seconds.');
    return {questions:quizSource.validate(body?.questions),durationSeconds:body.durationSeconds};
  }
  if(kind==='detective'){
    const secret=clean(body?.secret,40);
    if(!/^[\p{L}\p{N}][\p{L}\p{N} ]{1,39}$/u.test(secret))throw fail(400,'Enter a two-to-forty-character mystery word.');
    return {secret};
  }
  return {};
}
async function authorizedTeacher(db,auth,g,s){
  const q=[
    'SELECT (',
    'EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=$1 AND ca.adviser_user_id=$2',
      'AND '+norm('ca.grade_level')+'=$3 AND '+sec('ca.section')+'=$4)',
    'OR EXISTS(SELECT 1 FROM class_periods p JOIN teacher_period_assignments tpa',
      'ON tpa.school_id=p.school_id AND tpa.period_id=p.period_id AND tpa.teacher_user_id=$2',
      'WHERE p.school_id=$1 AND p.active=TRUE AND '+norm('p.grade_level')+'=$3',
      'AND (p.section IS NULL OR '+sec('p.section')+'=$4))',
    'OR EXISTS(SELECT 1 FROM class_periods p JOIN teacher_period_substitutions ts',
      "ON ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$2 AND ts.status='ACTIVE'",
      "AND (now() AT TIME ZONE 'Asia/Manila')::date BETWEEN ts.start_date AND ts.end_date",
      'WHERE p.school_id=$1 AND p.active=TRUE AND '+norm('p.grade_level')+'=$3',
      'AND (p.section IS NULL OR '+sec('p.section')+'=$4))',
    ') AS allowed'
  ].join(' ');
  const {rows:[r]}=await db.query(q,[auth.schoolId,auth.userId,g,s]);
  if(!r?.allowed)throw fail(403,'Only the assigned teacher can open this class game.');
}
async function studentClass(db,auth){
  const q=[
    'SELECT coalesce(en.grade_level,s.grade_level) AS grade,coalesce(en.section,s.section) AS section',
    'FROM students s LEFT JOIN LATERAL (',
    'SELECT e.grade_level,e.section FROM student_enrollments e',
    'JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id',
    "WHERE e.school_id=s.school_id AND e.student_id=s.student_id AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED'",
    'ORDER BY e.created_at DESC LIMIT 1) en ON TRUE',
    'WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE AND s.archived_at IS NULL'
  ].join(' ');
  const {rows:[r]}=await db.query(q,[auth.schoolId,auth.studentId]);
  if(!r)throw fail(403,'Active student enrollment is required.');
  return [grade(r.grade),section(r.section)];
}
async function aggregate(db,row,studentId){
  const {rows}=await db.query('SELECT answer,count(*)::int AS count FROM quickplay_live_responses WHERE session_id=$1 AND round=$2 GROUP BY answer',[row.session_id,row.round]);
  const counts=Object.fromEntries(rows.map(r=>[r.answer,Number(r.count)]));
  let mine=null;
  if(studentId){
    const {rows:[m]}=await db.query('SELECT answer FROM quickplay_live_responses WHERE session_id=$1 AND round=$2 AND student_id=$3',[row.session_id,row.round,studentId]);
    mine=m?.answer||null;
  }
  const summary={counts,responded:Object.values(counts).reduce((n,v)=>n+v,0),mine};
  if(row.kind==='quiz'){
    const result=await db.query(
      'SELECT team_index,coalesce(sum(awarded_points),0)::int AS points FROM quickplay_live_responses WHERE session_id=$1 AND team_index IS NOT NULL AND (round<$2 OR ($3 AND round=$2)) GROUP BY team_index',
      [row.session_id,row.round,row.revealed>0]);
    summary.teamScores=[0,0];
    for(const x of result.rows)if([0,1].includes(Number(x.team_index)))summary.teamScores[Number(x.team_index)]=Number(x.points);
    // Rank only answers from completed/revealed rounds; no student names or IDs in the public payload.
    const ranking=await db.query(
      'SELECT student_id,coalesce(sum(awarded_points),0)::int AS points,count(*)::int AS answered FROM quickplay_live_responses WHERE session_id=$1 AND (round<$2 OR ($3 AND round=$2)) GROUP BY student_id',
      [row.session_id,row.round,row.revealed>0]);
    Object.assign(summary,rankQuizPlayers(ranking.rows,row.session_id,studentId));
    if(studentId){
      const own=await db.query('SELECT coalesce(sum(awarded_points),0)::int AS points FROM quickplay_live_responses WHERE session_id=$1 AND student_id=$2 AND (round<$3 OR ($4 AND round=$3))',[row.session_id,studentId,row.round,row.revealed>0]);
      summary.myScore=Number(own.rows[0]?.points||0);
      summary.myTeam=teamFor(row.session_id,studentId);
    }
  }
  return summary;
}
function publicSession(row,stats,teacher){
  const settings=row.settings||{};
  const o={id:row.session_id,kind:row.kind,round:row.round,expiresAt:row.expires_at,
    teacherName:row.teacher_name||undefined,counts:stats.counts,responded:stats.responded,
    submitted:Boolean(stats.mine),myAnswer:stats.mine||undefined};
  if(row.kind==='vote'){
    o.choices=settings.choices;o.revealed=row.revealed>0;
    if(!teacher&&!o.revealed)o.counts={};
  }
  if(row.kind==='wheel')o.challenge=settings.challenge||null;
  if(row.kind==='sprint')o.scores=[row.score_a,row.score_b];
  if(row.kind==='quiz'){
    const questions=Array.isArray(settings.questions)?settings.questions:[];
    const finished=row.round>=questions.length;
    const current=finished?null:questions[row.round];
    const started=row.question_started_at?new Date(row.question_started_at).getTime():0;
    const deadline=started+Number(settings.durationSeconds||20)*1000;
    const expired=!!started&&Date.now()>=deadline;
    const revealed=row.revealed>0;
    o.quiz={
      index:row.round,total:questions.length,
      durationSeconds:Number(settings.durationSeconds||20),
      startedAt:started?new Date(started).toISOString():null,
      deadlineAt:started?new Date(deadline).toISOString():null,
      expired,revealed,finished,
      question:current&&(started||teacher)?{prompt:current.prompt,choices:current.choices,
        ...(current.visual?{visual:current.visual}:{}),
        ...(revealed||teacher?{correctIndex:current.correctIndex,explanation:current.explanation}:{})}:null,
      scores:stats.teamScores||[0,0],
      leaderboard:(revealed||finished)?(stats.leaderboard||[]):[],
      ...(stats.myLabel?{myLabel:stats.myLabel,myRank:stats.myRank??null}:{}),
      ...(teacher?{counts:stats.counts}:{counts:revealed?stats.counts:{}}),
      ...(stats.myTeam===undefined?{}:{myTeam:stats.myTeam,myScore:stats.myScore}),
      ...(stats.mine&&revealed&&current?{myCorrect:Number(stats.mine)===current.correctIndex}:{})
    };
    // Neither the answer key nor the pre-reveal response distribution may reach students.
    if(!teacher){o.counts=o.quiz.counts;}
  }
  if(row.kind==='detective'){
    const chars=Array.from(settings.secret||'');let i=0;
    o.mask=chars.map(ch=>ch===' '?' ':i++<row.revealed?ch:'□').join('');
    o.wordLength=i;o.revealed=i>0&&row.revealed>=i;
  }
  if(teacher){
    o.grade=row.grade_key;o.section=row.section_key;
    if(row.kind==='detective'){o.secret=settings.secret;o.revealCount=row.revealed;}
  }
  return o;
}
async function transaction(pool,task){
  const db=await pool.connect();
  try{await db.query('BEGIN');const value=await task(db);await db.query('COMMIT');return value;}
  catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}
  finally{db.release();}
}
function registerQuickPlayStagingRoutes(app,pool,auth){
  // Bundled PDF.js assets are served same-origin, with no third-party CDN or
  // remote source upload. The paths are fixed; no client-controlled filesystem paths.
  for(const name of ['pdf.mjs','pdf.worker.mjs']){
    app.get('/vendor/attendigo/pdfjs/'+name,(_req,res)=>{
      res.type('application/javascript');
      publicFileHeaders(res);
      res.set('X-Content-Type-Options','nosniff');
      return res.sendFile(path.join(__dirname,'node_modules','pdfjs-dist','legacy','build',name));
    });
  }
  // Bounded cleanup: quiz answers and correct keys are transient classroom data.
  const cleanup=()=>pool.query("DELETE FROM quickplay_live_sessions WHERE session_id IN (SELECT session_id FROM quickplay_live_sessions WHERE expires_at<now()-interval '1 day' ORDER BY expires_at LIMIT 250)")
    .catch(err=>console.warn('QuickPlay cleanup skipped:',err.message));
  const cleanupTimer=setInterval(cleanup,60*60*1000);
  cleanupTimer.unref?.();
  const teacher=auth.requireSchoolRoles('TEACHER');
  const student=(req,res,next)=>req.auth?.type==='STUDENT'?next():res.status(403).json({error:'Student Portal session required.'});
  function route(method,url,role,fn){
    app[method](url,auth.authenticateSchoolClient,role,async(req,res)=>{
      res.set('Cache-Control','no-store, private');
      try{return res.json(await fn(req));}
      catch(e){if(!e.status)console.error('QuickPlay API request failed');
        return res.status(e.status||500).json({error:e.status?e.message:'QuickPlay is currently unavailable.',...(e.requiresVisual===true?{requiresVisual:true}:{}),...(e.limitType==='provider'||e.limitType==='local-rate'?{limitType:e.limitType}:{}),...(e.limitType==='local-rate'&&Number.isFinite(e.retryAfterMs)?{retryAfterMs:Math.max(1000,Math.min(60000,e.retryAfterMs))}:{})});}
    });
  }
  const teacherView=async(db,row)=>publicSession(row,await aggregate(db,row),true);
  async function owned(db,req,id,lock){
    if(!UUID.test(id||''))throw fail(404,'Game not found.');
    const {rows:[r]}=await db.query(
      'SELECT * FROM quickplay_live_sessions WHERE session_id=$1 AND school_id=$2 AND teacher_user_id=$3'+(lock?' FOR UPDATE':''),
      [id,req.auth.schoolId,req.auth.userId]);
    if(!r)throw fail(404,'Game not found.');
    await authorizedTeacher(db,req.auth,r.grade_key,r.section_key);
    return r;
  }
  route('get','/api/teacher/quickplay/quiz/packs',teacher,async()=>{
    const aiEnabled=await visualSource.availableFor(pool);
    return {packs:quizSource.packs,aiEnabled,pdfSupported:aiEnabled,provider:'cloudflare',
      maxPdfBytes:25*1024*1024,visualEnabled:aiEnabled,
      visualMaxPages:visualSource.MAX_PAGES,textMaxPages:visualSource.MAX_TEXT_PAGES,textMaxQuestions:visualSource.MAX_TEXT_QUESTIONS,maxVisualPageBytes:visualSource.MAX_IMAGE_BYTES,maxQuizQuestions:100};
  });
  // Saved quizzes are private to the authenticated teacher and school.
  // No original PDFs, thumbnails, unreviewed drafts, or student records are stored.
  const library='/api/teacher/quickplay/quiz/library';
  route('get',library,teacher,async(req)=>{
    const {rows}=await pool.query(
      "SELECT quiz_id AS id,title,jsonb_array_length(settings->'questions') AS count,created_at FROM quickplay_saved_quizzes WHERE school_id=$1 AND teacher_user_id=$2 ORDER BY created_at DESC LIMIT 30",
      [req.auth.schoolId,req.auth.userId]);
    return {quizzes:rows};
  });
  route('post',library,teacher,async(req)=>{
    const title=clean(req.body?.title,120);
    if(!title||req.body?.reviewed!==true)throw fail(400,'Name and review your assessment before saving.');
    const settings=settingsFor('quiz',req.body),encoded=JSON.stringify(settings);
    const id=randomUUID(),school=req.auth.schoolId,user=req.auth.userId;
    return transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['quickplay-library:'+school+':'+user]);
      const {rows:[quota]}=await db.query('SELECT count(*)::int AS count,COALESCE(sum(octet_length(settings::text)),0)::bigint AS bytes FROM quickplay_saved_quizzes WHERE school_id=$1 AND teacher_user_id=$2',[school,user]);
      if(quota.count>=30||Number(quota.bytes)+Buffer.byteLength(encoded)>30000000)throw fail(409,'Your private quiz library is full. Delete an unused assessment before saving.');
      await db.query('INSERT INTO quickplay_saved_quizzes(quiz_id,school_id,teacher_user_id,title,settings) VALUES($1,$2,$3,$4,$5::jsonb)',[id,school,user,title,encoded]);
      return {id,title,count:settings.questions.length};
    });
  });
  route('get',library+'/:id',teacher,async(req)=>{
    if(!UUID.test(req.params.id||''))throw fail(404,'Quiz not found.');
    const {rows:[row]}=await pool.query('SELECT quiz_id AS id,title,settings FROM quickplay_saved_quizzes WHERE quiz_id=$1 AND school_id=$2 AND teacher_user_id=$3',[req.params.id,req.auth.schoolId,req.auth.userId]);
    if(!row)throw fail(404,'Quiz not found.');
    return {id:row.id,title:row.title,...settingsFor('quiz',row.settings)};
  });
  route('delete',library+'/:id',teacher,async(req)=>{
    if(!UUID.test(req.params.id||''))throw fail(404,'Quiz not found.');
    const result=await pool.query('DELETE FROM quickplay_saved_quizzes WHERE quiz_id=$1 AND school_id=$2 AND teacher_user_id=$3',[req.params.id,req.auth.schoolId,req.auth.userId]);
    if(!result.rowCount)throw fail(404,'Quiz not found.');
    return {deleted:true};
  });
  route('post','/api/teacher/quickplay/quiz/generate',teacher,async(req)=>{
    const questions=await quizSource.generate(req.body?.topic,req.body?.count,req.auth.schoolId,req.auth.userId,req.body?.priorPrompts,{pool,difficulty:req.body?.difficulty});
    return {questions,source:'topic',notice:'AI questions are drafts. Check answers before launching.'};
  });
  route('post','/api/teacher/quickplay/quiz/from-pdf',teacher,async()=>{
    throw fail(410,'Raw PDF upload has been retired. Reload Quiz Studio and select local PDF pages.');
  });
  route('post','/api/teacher/quickplay/quiz/text-from-pdf',teacher,async(req)=>{
    const questions=await visualSource.generateTextPdf(req.body?.pages,req.body?.count,req.auth.schoolId,req.auth.userId,req.body?.teacherConsent,fetch,req.body?.priorPrompts,{pool,style:req.body?.style,difficulty:req.body?.difficulty});
    return {questions,source:'cloudflare-text-pdf',notice:'Only selected lesson text was sent. Review every question and answer.'};
  });
  // Only sanitized PDF-page renderings are sent to Cloudflare. Never use a paid fallback.
  route('post','/api/teacher/quickplay/quiz/visual-from-pdf',teacher,async(req)=>{
    if(req.body?.cropVersion!==2)throw fail(409,'Reload AttendiGo to use the updated Smart Quiz with selective illustrations.');
    const questions=await visualSource.generateVisual(
      req.body?.pages,req.body?.count,req.auth.schoolId,req.auth.userId,req.body?.teacherConsent,fetch,req.body?.priorPrompts,{pool,style:req.body?.style,difficulty:req.body?.difficulty}
    );
    return {questions,source:'cloudflare-visual-pdf',
      notice:'Only selected lesson-page images and text were sent. Review each graph and answer key before playing.'};
  });
  route('get','/api/teacher/quickplay/live',teacher,async(req)=>{
    const [g,s]=classKeys(req.query);
    await authorizedTeacher(pool,req.auth,g,s);
    const {rows:[r]}=await pool.query(
      'SELECT * FROM quickplay_live_sessions WHERE school_id=$1 AND teacher_user_id=$2 AND grade_key=$3 AND section_key=$4 AND closed_at IS NULL AND expires_at>now() ORDER BY created_at DESC LIMIT 1',
      [req.auth.schoolId,req.auth.userId,g,s]);
    return {session:r?await teacherView(pool,r):null};
  });
  route('post','/api/teacher/quickplay/live',teacher,req=>transaction(pool,async db=>{
    const [g,s]=classKeys(req.body);
    const kind=req.body?.kind,settings=settingsFor(kind,req.body);
    const operationId=req.body?.operationId;
    if(!UUID.test(operationId||''))throw fail(400,'Invalid game request ID.');
    await authorizedTeacher(db,req.auth,g,s);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[req.auth.schoolId,g+'|'+s]);
    const {rows:[existing]}=await db.query(
      'SELECT * FROM quickplay_live_sessions WHERE session_id=$1 AND school_id=$2 AND teacher_user_id=$3',
      [operationId,req.auth.schoolId,req.auth.userId]);
    if(existing)return {session:await teacherView(db,existing)};
    await db.query(
      'UPDATE quickplay_live_sessions SET closed_at=coalesce(closed_at,now()) WHERE school_id=$1 AND grade_key=$2 AND section_key=$3 AND closed_at IS NULL',
      [req.auth.schoolId,g,s]);
    const {rows:[r]}=await db.query(
      "INSERT INTO quickplay_live_sessions (session_id,school_id,teacher_user_id,grade_key,section_key,kind,settings,expires_at,question_started_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now()+($8::int * interval '1 minute'),NULL) RETURNING *",
      [operationId,req.auth.schoolId,req.auth.userId,g,s,kind,JSON.stringify(settings),kind==='quiz'?Math.max(20,Math.min(300,15+Math.ceil(settings.questions.length*(settings.durationSeconds+20)/60))):20]);
    await db.query("DELETE FROM quickplay_live_sessions WHERE school_id=$1 AND expires_at<now()-interval '1 day'",[req.auth.schoolId]);
    return {session:await teacherView(db,r)};
  }));
  route('post','/api/teacher/quickplay/live/:id/action',teacher,req=>transaction(pool,async db=>{
    const r=await owned(db,req,req.params.id,true);
    const act=req.body?.action;
    if(act==='close'){
      await db.query('UPDATE quickplay_live_sessions SET closed_at=coalesce(closed_at,now()) WHERE session_id=$1',[r.session_id]);
      return {closed:true};
    }
    if(r.closed_at||new Date(r.expires_at)<=new Date())throw fail(409,'This game has ended.');
    let q='',params=[r.session_id];
    if(r.kind==='quiz'){
      const items=Array.isArray(r.settings?.questions)?r.settings.questions:[];
      if(act==='start'&&r.question_started_at===null&&r.round<items.length){
        q='UPDATE quickplay_live_sessions SET question_started_at=now(),revealed=0 WHERE session_id=$1 RETURNING *';
      }else if(act==='reveal'&&r.question_started_at!==null&&r.round<items.length){
        q='UPDATE quickplay_live_sessions SET revealed=1 WHERE session_id=$1 RETURNING *';
      }else if(act==='next'&&r.question_started_at!==null&&r.round<items.length-1&&
        (r.revealed>0||Date.now()>=new Date(r.question_started_at).getTime()+Number(r.settings.durationSeconds)*1000)){
        q='UPDATE quickplay_live_sessions SET round=round+1,question_started_at=now(),revealed=0 WHERE session_id=$1 RETURNING *';
      }else if(act==='finish'&&r.question_started_at!==null&&r.round===items.length-1&&
        (r.revealed>0||Date.now()>=new Date(r.question_started_at).getTime()+Number(r.settings.durationSeconds)*1000)){
        q='UPDATE quickplay_live_sessions SET round=round+1,question_started_at=NULL,revealed=1 WHERE session_id=$1 RETURNING *';
      }else throw fail(409,'Start, reveal, or finish the current question before advancing.');
      const {rows:[changed]}=await db.query(q,params);
      return {session:await teacherView(db,changed)};
    }
    if(act==='spin'&&r.kind==='wheel'&&Number.isInteger(req.body?.index)&&req.body.index>=0&&req.body.index<challengeTexts.length){
      q="UPDATE quickplay_live_sessions SET settings=jsonb_set(settings,'{challenge}',to_jsonb($2::text),true),round=least(round+1,100) WHERE session_id=$1 RETURNING *";
      params.push(challengeTexts[req.body.index]);
    }else if(act==='point'&&r.kind==='sprint'&&[0,1].includes(req.body?.team)&&r.score_a<5&&r.score_b<5){
      const f=req.body.team===0?'score_a':'score_b';
      q='UPDATE quickplay_live_sessions SET '+f+'='+f+'+1 WHERE session_id=$1 RETURNING *';
    }else if(act==='next'&&r.kind==='sprint'&&r.round<100){
      q='UPDATE quickplay_live_sessions SET round=round+1 WHERE session_id=$1 RETURNING *';
    }else if(act==='reset'&&r.kind==='sprint'&&r.round<100){
      q='UPDATE quickplay_live_sessions SET round=round+1,score_a=0,score_b=0 WHERE session_id=$1 RETURNING *';
    }else if(act==='reveal'&&r.kind==='vote'){
      q='UPDATE quickplay_live_sessions SET revealed=1 WHERE session_id=$1 RETURNING *';
    }else if(act==='reveal'&&r.kind==='detective'){
      q="UPDATE quickplay_live_sessions SET revealed=least(revealed+1,length(regexp_replace(settings->>'secret','[[:space:]]','','g'))),round=least(round+1,100) WHERE session_id=$1 RETURNING *";
    }else if(act==='reset'&&r.kind==='detective'&&r.round<100){
      q='UPDATE quickplay_live_sessions SET revealed=0,round=round+1 WHERE session_id=$1 RETURNING *';
    }else throw fail(400,'Invalid game action.');
    const {rows:[updated]}=await db.query(q,params);
    return {session:await teacherView(db,updated)};
  }));
  route('get','/api/student/quickplay/live',student,async(req)=>{
    const [g,s]=await studentClass(pool,req.auth);
    if(!g||!s)return {sessions:[]};
    const {rows}=await pool.query([
      'SELECT q.*,su.display_name AS teacher_name FROM quickplay_live_sessions q',
      'JOIN school_users su ON su.school_id=q.school_id AND su.user_id=q.teacher_user_id AND su.active=TRUE',
      'WHERE q.school_id=$1 AND q.grade_key=$2 AND q.section_key=$3 AND q.closed_at IS NULL AND q.expires_at>now()',
      'ORDER BY q.created_at DESC LIMIT 2'
    ].join(' '),[req.auth.schoolId,g,s]);
    const sessions=[];
    for(const r of rows)sessions.push(publicSession(r,await aggregate(pool,r,req.auth.studentId),false));
    return {sessions};
  });
  route('post','/api/student/quickplay/live/:id/respond',student,req=>transaction(pool,async db=>{
    const id=req.params.id,responseId=req.body?.responseId;
    if(!UUID.test(id||'')||!UUID.test(responseId||''))throw fail(400,'Invalid response ID.');
    const {rows:[r]}=await db.query('SELECT * FROM quickplay_live_sessions WHERE session_id=$1 AND school_id=$2 FOR SHARE',[id,req.auth.schoolId]);
    if(!r||r.closed_at||new Date(r.expires_at)<=new Date())throw fail(409,'This game is no longer open.');
    const [g,s]=await studentClass(db,req.auth);
    if(!g||!s||g!==r.grade_key||s!==r.section_key)throw fail(403,'This game is not assigned to your class.');
    if(!Number.isInteger(req.body?.round)||req.body.round!==r.round)throw fail(409,'The game has moved to another round.');
    let answer;
    const raw=req.body?.answer;
    if(r.kind==='quiz'){
      const items=r.settings?.questions||[];
      const current=items[r.round];
      const deadline=r.question_started_at?
        new Date(r.question_started_at).getTime()+Number(r.settings.durationSeconds)*1000:0;
      if(!current||!deadline||r.revealed>0||Date.now()>=deadline)throw fail(409,'Answers are closed for this question.');
      if(!['0','1','2','3'].includes(raw))throw fail(400,'Choose A, B, C, or D.');
      answer=raw;
    }else if(r.kind==='vote'){
      if(r.revealed)throw fail(409,'Voting has ended.');
      if(!['0','1'].includes(raw))throw fail(400,'Choose an option.');
      answer=raw;
    }else if(r.kind==='detective'){
      if(r.revealed>=Array.from(r.settings.secret||'').filter(c=>c!==' ').length)throw fail(409,'The word is already revealed.');
      if(typeof raw!=='string'||raw.trim().length<2||raw.trim().length>40)throw fail(400,'Enter a short guess.');
      answer=raw.trim().toLocaleLowerCase()===r.settings.secret.toLocaleLowerCase()?'correct':'incorrect';
    }else{
      if(raw!=='ready')throw fail(400,'Tap Ready to participate.');
      if(r.kind==='wheel'&&!r.settings.challenge)throw fail(409,'The wheel is still spinning.');
      answer='ready';
    }
    const isQuiz=r.kind==='quiz';
    const team=isQuiz?teamFor(r.session_id,req.auth.studentId):null;
    const awarded=isQuiz&&Number(answer)===r.settings.questions[r.round].correctIndex?1:0;
    const {rows:[inserted]}=await db.query(
      'INSERT INTO quickplay_live_responses(response_id,session_id,student_id,round,answer,team_index,awarded_points) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING response_id',
      [responseId,id,req.auth.studentId,r.round,answer,team,isQuiz?awarded:0]);
    const {rows:[mine]}=await db.query(
      'SELECT answer FROM quickplay_live_responses WHERE session_id=$1 AND round=$2 AND student_id=$3',
      [id,r.round,req.auth.studentId]);
    return {saved:!!mine,duplicate:!inserted,submitted:!!mine,correct:r.kind==='detective'?mine?.answer==='correct':undefined};
  }));
}
module.exports={registerQuickPlayStagingRoutes,settingsFor,classKeys,publicSession,challengeTexts,rankQuizPlayers};
