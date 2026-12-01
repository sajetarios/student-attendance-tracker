'use strict';
// Isolated, authenticated Teacher ↔ Student Quiz Battle E2E.
// Mandatory guard: never point this at staging or production data.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const express=require('express');
const {Pool}=require('pg');
const {hashPassword,hashToken,createOpaqueToken}=require('../auth-security');
const {createAuthMiddleware}=require('../auth-middleware');
const {registerQuickPlayStagingRoutes}=require('../quickplay-staging-routes');
const {packs}=require('../quickplay-quiz-staging');
const {mathLessonPdf}=require('../scripts/quickplay-cloudflare-math-fixtures.cjs');

function safeDatabase(){
  const url=process.env.DATABASE_URL;
  assert.ok(url,'DATABASE_URL is required');
  const parsed=new URL(url);
  assert.ok(['localhost','127.0.0.1'].includes(parsed.hostname),'Refusing nonlocal database');
  assert.equal(parsed.pathname,'/school_attendance_test','Only disposable test database is allowed');
  return url;
}
function uid(){return crypto.randomUUID();}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function seed(pool){
  const tag=crypto.randomBytes(5).toString('hex');
  const hash=await hashPassword('QuickPlay-Isolated-Test-Password!');
  async function makeSchool(label){
    const {rows:[r]}=await pool.query(
      'INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',
      ['QB'+tag+label,label+' School']);
    const schoolId=r.school_id;
    const {rows:[dept]}=await pool.query(
      'INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,$2,$3) RETURNING department_id',
      [schoolId,'SCI','Science']);
    const {rows:[year]}=await pool.query(
      "INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status) VALUES($1,$2,'2026-06-01','2027-05-31','ACTIVE') RETURNING school_year_id",
      [schoolId,'2026-2027-'+tag]);
    return {schoolId,deptId:dept.department_id,yearId:year.school_year_id};
  }
  async function teacher(school,assigned=true){
    const {rows:[r]}=await pool.query(
      "INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations) VALUES($1,$2,$3,$4,$5,'TEACHER',ARRAY['CLASS_ADVISER']::text[]) RETURNING user_id",
      [school.schoolId,school.deptId,'qb-teacher-'+tag+'-'+uid().slice(0,4),'QuickPlay Teacher',hash]);
    if(assigned)await pool.query(
      "INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by) VALUES($1,$2,'Grade 7','Sapphire',$2)",
      [school.schoolId,r.user_id]);
    const token=createOpaqueToken();
    await pool.query(
      "INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,now()+interval '2 hours')",
      [hashToken(token),school.schoolId,r.user_id]);
    return {userId:r.user_id,token};
  }
  async function student(school,label,section){
    const studentId='QB-'+tag+'-'+label;
    await pool.query(
      "INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile) VALUES($1,$2,$3,'Grade 7',$4,'09000000000')",
      [school.schoolId,studentId,'QuickPlay '+label,section]);
    await pool.query(
      "INSERT INTO student_enrollments(school_id,school_year_id,student_id,grade_level,section,enrollment_date,enrollment_status) VALUES($1,$2,$3,'Grade 7',$4,CURRENT_DATE,'ENROLLED')",
      [school.schoolId,school.yearId,studentId,section]);
    const {rows:[account]}=await pool.query(
      'INSERT INTO student_accounts(school_id,student_id,username,password_hash,must_change_password) VALUES($1,$2,$3,$4,FALSE) RETURNING student_account_id',
      [school.schoolId,studentId,'qb-'+tag+'-'+label,hash]);
    const token=createOpaqueToken();
    await pool.query(
      "INSERT INTO student_sessions(token_hash,school_id,student_account_id,expires_at) VALUES($1,$2,$3,now()+interval '2 hours')",
      [hashToken(token),school.schoolId,account.student_account_id]);
    return {studentId,token};
  }
  const school=await makeSchool('Main'),foreign=await makeSchool('Foreign');
  const staff=await teacher(school,true),unassigned=await teacher(school,false);
  const learnerA=await student(school,'A','Sapphire');
  const learnerB=await student(school,'B','Sapphire');
  const outsider=await student(school,'Other','Emerald');
  const foreignStudent=await student(foreign,'Foreign','Sapphire');
  return {school,foreign,staff,unassigned,learnerA,learnerB,outsider,foreignStudent,tag};
}
async function main(){
  const pool=new Pool({connectionString:safeDatabase(),max:12});
  let server, browser;
  const oldAiKey=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  const oldVisualEnv=Object.fromEntries(['ATTENDIGO_QUIZ_VISUAL_PROVIDER','ATTENDIGO_VISUAL_UNIT_TEST','ATTENDIGO_CLOUDFLARE_ACCOUNT_ID','ATTENDIGO_CLOUDFLARE_AI_TOKEN'].map(k=>[k,process.env[k]]));
  const cloudflareRequests=[];
  const nativeFetch=global.fetch;
  const aiRequests=[];
  process.env.ATTENDIGO_QUIZ_AI_API_KEY='disposable-quiz-e2e-key';
  // Synthetic provider response: genuine browser→API flow, zero paid external calls.
  global.fetch=(url,options)=> {
    if(String(url)==='https://api.openai.com/v1/responses'){
      const payload=JSON.parse(options.body);
      aiRequests.push(payload);
      const count=Number(/You draft (\d+)/.exec(payload.instructions)?.[1]||3);
      return Promise.resolve({ok:true,json:async()=>({
        output:[{content:[{type:'output_text',text:JSON.stringify({
          questions:packs[0].questions.slice(0,count)
        })}]}]
      })});
    }
    if(String(url).includes('https://api.cloudflare.com/client/v4/accounts/')){
      cloudflareRequests.push(JSON.parse(options.body));
      const questions=[
        {prompt:'What are the coordinates of point $P$?',choices:['$(0,1)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===2,'suggested visuals appear; missing crop requires teacher selection');
    const original=cloudflareRequests[0].messages[1].content.find(c=>c.type==='image_url').image_url.url;
    const firstVisual=await teacherPage.locator('.qb-preview-item .qb-question-visual img').first().getAttribute('src');
    check(firstVisual!==original,'original full page is not shown as the quiz visual');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    check(await teacherPage.locator('[data-qp="quiz-approve"]').isDisabled(),'missing illustration blocks approval');
    await teacherPage.locator('[data-qp="quiz-crop"][data-value="2"]').click();
    await teacherPage.locator('[data-qb-crop-edge="left"]').fill('14');
    await teacherPage.locator('[data-qb-crop-edge="top"]').fill('14');
    await teacherPage.locator('[data-qb-crop-edge="right"]').fill('80');
    await teacherPage.locator('[data-qb-crop-edge="bottom"]').fill('72');
    await teacherPage.locator('[data-qp="quiz-crop-save"]').click();
    await teacherPage.locator('.qb-crop-form').waitFor({state:'hidden',timeout:10000});
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,'manual crop creates missing graph');
    check(cloudflareRequests.length===1,'manual crop requires no additional AI request');
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    check(await studentPage.locator('.qps-visual-source img').getAttribute('src')===firstVisual,'only approved redesigned visual reaches students');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(1,0)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(2,5)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(1,2)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
],correctIndex:0,explanation:'Point P is at (0,1).',sourcePage:1,crop:{left:140,top:140,right:800,bottom:720},design:{kind:'coordinate',title:'Linear graph',xMin:-4,xMax:5,yMin:-4,yMax:6,xStep:1,yStep:1,xLabel:'x',yLabel:'y',points:[{x:-2.5,y:-4,label:''},{x:0,y:1,label:'P'},{x:2,y:5,label:'Q'},{x:2.5,y:6,label:''}],connect:true}},
        {prompt:'Which ordered pair identifies point $Q$?',choices:['$(5,2)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(2,5)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(1,5)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$(0,2)
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
],correctIndex:1,explanation:'The graph labels Q at (2,5).',sourcePage:1,crop:{left:140,top:140,right:800,bottom:720}},
        {prompt:'Calculate the slope of the line from P to Q.',choices:['$m=4
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$m=1
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$m=2
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,'$m=5
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
],correctIndex:2,explanation:'$m=\\frac{5-1}{2-0}=2
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
,sourcePage:1,crop:null}
      ];
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}};
      return Promise.resolve({ok:true,json:async()=>answer});
    }
    return nativeFetch(url,options);
  };
  const pdfBytes=Buffer.from([
    '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
    '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
    '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>','endobj',
    'trailer','<< /Root 1 0 R >>','%%EOF'
  ].join('\n'));
  let assertions=0;
  const check=(condition,message)=>{
    assertions++;
    assert.ok(condition,message);
  };
  try{
    const fixture=await seed(pool);
    const app=express();
    app.use(express.json({limit:'2mb'}));
    const auth=createAuthMiddleware(pool);
    registerQuickPlayStagingRoutes(app,pool,auth);
    const classKey=JSON.stringify(['7','sapphire']);
    // Browser fixture mounts real shipping QuickPlay JS against real protected Node routes.
    // The actual Classroom Toolkit module is mounted with synthetic roster data.
    const teacherHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Teacher E2E</title></head><body>',
      '<div id="ctk-test"></div>',
      '<script src="/classroom-toolkit.js"></script>',
      '<script>window.AttendigoClassroomToolkit.mount({element:document.getElementById("ctk-test"),user:',
      JSON.stringify({role:'TEACHER',schoolId:fixture.school.schoolId,userId:fixture.staff.userId}),
      ',students:',JSON.stringify([
        {studentId:fixture.learnerA.studentId,fullName:'QuickPlay Learner A',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.learnerB.studentId,fullName:'QuickPlay Learner B',gradeLevel:'Grade 7',section:'Sapphire'},
        {studentId:fixture.outsider.studentId,fullName:'QuickPlay Learner Other',gradeLevel:'Grade 7',section:'Emerald'}
      ]),'});</script>',
      '<script src="/quickplay-math-staging.js"></script>',
      '<script src="/quickplay-visual-pdf-staging.js"></script>',
      '<script src="/quickplay-quiz-battle-staging.js"></script>',
      '<script src="/quickplay-live-staging.js"></script>',
      '<script src="/quickplay-staging.js"></script></body></html>'
    ].join('');
    const studentHtml=[
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>QuickPlay Student E2E</title></head><body>',
      '<main class="student-page"><header class="student-header">Student Portal</header></main>',
      '<script src="/quickplay-student-staging.js"></script></body></html>'
    ].join('');
    app.get('/test/quiz-teacher.html',(_,res)=>res.type('html').send(teacherHtml));
    app.get('/test/quiz-student.html',(_,res)=>res.type('html').send(studentHtml));
    app.use(express.static(path.join(__dirname,'..','public')));
    server=await new Promise((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const request=async(token,method,url,body)=>{
      const headers={};
      if(token)headers.Authorization='Bearer '+token;
      if(body!==undefined)headers['Content-Type']='application/json';
      const resp=await fetch(origin+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const data=await resp.json().catch(()=>({}));
      return {status:resp.status,data};
    };
    const expectCode=async(token,method,url,body,code)=>{
      const r=await request(token,method,url,body);
      check(r.status===code,method+' '+url+' expected '+code+' got '+r.status+': '+JSON.stringify(r.data).slice(0,210));
      return r.data;
    };
    const teacher=fixture.staff.token,studentA=fixture.learnerA.token,studentB=fixture.learnerB.token;
    const quiz=packs[0].questions.slice(0,3),sessionId=uid();
    await expectCode(null,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(studentA,'GET','/api/teacher/quickplay/quiz/packs',undefined,401);
    await expectCode(teacher,'GET','/api/student/quickplay/live',undefined,403);
    const library=await expectCode(teacher,'GET','/api/teacher/quickplay/quiz/packs',undefined,200);
    check(library.packs.length>=4,'starter packs must be served to teachers');
    check(library.aiEnabled===true&&library.pdfSupported===true,'staging exposes both AI and PDF makers when a private key is configured');
    const pdfPayload={filename:'lesson.pdf',pdfBase64:pdfBytes.toString('base64'),count:3};
    await expectCode(null,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    await expectCode(studentA,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,401);
    const pdfDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,200);
    check(pdfDraft.questions.length===3,'authorized teacher can draft quiz from transient PDF');
    check(aiRequests[0]?.input?.[0]?.content?.[0]?.type==='input_file','PDF is forwarded only as a temporary AI file input');
    check(aiRequests[0]?.store===false,'AI PDF must disable provider-side response storage');
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',
      {...pdfPayload,pdfBase64:Buffer.from('not a pdf'.repeat(20)).toString('base64')},400);
    const topicDraft=await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/generate',
      {topic:'Ecosystems',count:3},200);
    check(topicDraft.questions.length===3,'teacher can also generate questions by lesson topic');
    await expectCode(fixture.unassigned.token,'POST','/api/teacher/quickplay/live',
      {operationId:uid(),kind:'quiz',grade:'7',section:'Sapphire',durationSeconds:20,questions:quiz},403);
    const requestData={operationId:sessionId,grade:'7',section:'Sapphire',kind:'quiz',durationSeconds:20,questions:quiz};
    const created=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(created.session.id===sessionId,'teacher session must match requested operation ID');
    check(created.session.quiz.startedAt===null,'teacher lobby must not auto-start question');
    const idempotent=await expectCode(teacher,'POST','/api/teacher/quickplay/live',requestData,200);
    check(idempotent.session.id===sessionId,'retry must not duplicate game session');
    const before=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(before.sessions.length===1,'student in class can see live game');
    check(before.sessions[0].quiz.question===null,'student lobby cannot see upcoming question');
    check(!JSON.stringify(before).includes('correctIndex'),'no answer key before start');
    const noClass=await expectCode(fixture.outsider.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noClass.sessions.length===0,'other class cannot discover the quiz');
    const noSchool=await expectCode(fixture.foreignStudent.token,'GET','/api/student/quickplay/live',undefined,200);
    check(noSchool.sessions.length===0,'other school cannot discover the quiz');
    await expectCode(fixture.outsider.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},403);
    await expectCode(fixture.foreignStudent.token,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:'1'},409);
    await expectCode(studentA,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},401);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'start'},200);
    const opened=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(opened.sessions[0].quiz.question.choices.length===4,'started question shows four choices');
    check(opened.sessions[0].quiz.question.correctIndex===undefined,'answer must remain secret');
    check(opened.sessions[0].quiz.question.explanation===undefined,'explanation must remain secret');
    check(Object.keys(opened.sessions[0].counts).length===0,'response distribution must remain hidden');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},409);
    const correct=String(quiz[0].correctIndex),wrong=String((quiz[0].correctIndex+1)%4);
    const first=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},200);
    check(first.saved===true&&first.duplicate===false,'first correct answer must save');
    const second=await expectCode(studentB,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(second.saved===true,'wrong answer must also save');
    const retry=await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:wrong},200);
    check(retry.duplicate===true,'second answer cannot override first or earn points');
    const unrevealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(unrevealed.sessions[0].quiz.scores.every(n=>n===0),'team score must not leak before reveal');
    check(unrevealed.sessions[0].quiz.myScore===0,'personal points must not leak before reveal');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const revealed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(revealed.sessions[0].quiz.question.correctIndex===quiz[0].correctIndex,'correct key is revealed after teacher');
    check(revealed.sessions[0].quiz.myCorrect===true,'correct student gets feedback');
    check(revealed.sessions[0].quiz.myScore===1,'correct student gains one point');
    check(revealed.sessions[0].quiz.scores.reduce((a,b)=>a+b,0)===1,'one correct response awards one team point');
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    const rows=await pool.query('SELECT count(*)::int AS n FROM quickplay_live_responses WHERE session_id=$1 AND round=0',[sessionId]);
    check(rows.rows[0].n===2,'one response row per student per round');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:0,answer:correct},409);
    // Expiration is checked against the *server* clock, never the client timer.
    await pool.query("UPDATE quickplay_live_sessions SET question_started_at=now()-interval '2 minutes' WHERE session_id=$1",[sessionId]);
    await expectCode(studentA,'POST','/api/student/quickplay/live/'+sessionId+'/respond',
      {responseId:uid(),round:1,answer:'0'},409);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'next'},200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'reveal'},200);
    const final=await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'finish'},200);
    check(final.session.quiz.finished===true,'teacher can finish last question');
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+sessionId+'/action',{action:'close'},200);
    const closed=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(closed.sessions.length===0,'student banner disappears when game closes');
    console.log('PASS authenticated API flow, school/class authorization, timed rounds, duplicate prevention and scoring: '+assertions+' assertions');

    // Real browser, real API sessions; only the surrounding Portal shell is synthetic.
    const engine=process.env.QB_BROWSER||'chromium';
    const playwright=require('playwright');
    if(!['chromium','webkit'].includes(engine))throw Error('Unexpected browser engine');
    browser=await playwright[engine].launch({headless:true});
    const teacherCtx=await browser.newContext({viewport:{width:1024,height:820},extraHTTPHeaders:{Authorization:'Bearer '+teacher}});
    const studentCtx=await browser.newContext({viewport:{width:390,height:844},extraHTTPHeaders:{Authorization:'Bearer '+studentA}});
    const teacherPage=await teacherCtx.newPage(),studentPage=await studentCtx.newPage();
    const errors=[];
    for(const p of [teacherPage,studentPage])p.on('pageerror',e=>errors.push(e.message));
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    check(await teacherPage.locator('.qp-game-card .qp-game-icon svg').count()===5,'all game cards use outline SVG icons');
    check(await teacherPage.locator('.qp-mark img[src*="attendigo-official-emblem"]').count()===1,'teacher uses official emblem');
    await teacherPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep()?.questions?.length===3,{timeout:10000});
    check(await teacherPage.locator('.qb-class-step [data-qp-class]').count()===1,'teacher can choose class in modal');
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isDisabled(),'quiz cannot launch without class');
    check(await teacherPage.locator('[data-qp="quiz-mode"]').count()===3,'teacher visibly sees ready questions, AI topic and PDF');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===3,'AI answers are shown only in private review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'lesson.pdf',mimeType:'application/pdf',buffer:pdfBytes
    });
    check(await teacherPage.locator('.qb-pdf-selected').count()===1,'uploaded PDF name is visible');
    check(await teacherPage.locator('[data-qb-pdf-file]').count()===0,'selected file must not also show an empty file picker');
    check(await teacherPage.locator('[data-qp="quiz-pdf-clear"]').count()===1,'teacher can replace the PDF');
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'PDF upload requires explicit privacy confirmation');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:10000});
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'PDF draft must be reviewed and class selected');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-preview-item').count()===3,'three grounded PDF draft questions appear for review');
    check(aiRequests.some(x=>x.input?.[0]?.content?.[0]?.type==='input_file'),'browser PDF flow invokes file-based AI generation');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    await teacherPage.waitForFunction(()=>{
      const el=document.querySelector('button[data-qp="quiz-launch"]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'teacher launch follows adaptive primary');
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    await studentPage.waitForFunction(()=>{
      const el=document.querySelector('[data-qps-open]');
      return el&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)';
    },null,{timeout:7000});
    check(await studentPage.locator('[data-qps-open]').evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)'),'student join follows adaptive primary');
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-quiz-lobby').waitFor({timeout:5000});
    await teacherPage.locator('[data-qp="quiz-start"]').click();
    await studentPage.locator('.qps-quiz-answer').first().waitFor({timeout:16000});
    check(await studentPage.locator('.qps-quiz-answer').count()===4,'student sees four large answer buttons');
    await studentPage.locator('.qps-quiz-answer[data-choice="'+quiz[0].correctIndex+'"]').click();
    await studentPage.locator('.qps-success').waitFor({timeout:10000});
    await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),'student sees teacher reveal');
    for(let index=1;index<3;index++){
      await teacherPage.locator('button[data-qp="quiz-next"]').click();
      await teacherPage.waitForFunction(expected=>{
        const text=document.querySelector('.qb-round-progress')?.textContent||'';
        return text.includes('ROUND '+expected+'/3');
      },index+1,{timeout:10000});
      await teacherPage.locator('button[data-qp="quiz-reveal"]').click();
    }
    await teacherPage.locator('button[data-qp="quiz-finish"]').click();
    await teacherPage.locator('.qb-finale').waitFor({timeout:10000});
    await studentPage.locator('.qps-quiz-finale').waitFor({timeout:16000});
    check((await studentPage.locator('.qps-dialog').innerText()).includes('Your points: 1'),
      'student earns exactly one point across browser battle');
    const studentOverflow=await studentPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
    check(!studentOverflow,'student mobile page must not overflow horizontally');
    await teacherPage.locator('.qp-playboard button[data-qp="live-end"]').click();
    await studentPage.waitForFunction(()=>document.querySelector('.qps-banner')?.hidden===true,null,{timeout:16000});
    // Visual PDF regression: render a real synthetic vector-graph PDF in the browser.
    // The provider is mocked; the teacher/student API flow is real and school-scoped.
    process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
    process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
    process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
    process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-visual-test-key';
    await teacherPage.goto(origin+'/test/quiz-teacher.html');
    await teacherPage.locator('.qp-card button').click({timeout:10000});
    await teacherPage.locator('button[data-qp="game"][data-game="quiz"]').click({timeout:10000});
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').click();
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf()
    });
    await teacherPage.locator('.qb-gallery-thumb img').first().waitFor({timeout:14000}).catch(async e=>{
      const state=await teacherPage.evaluate(()=>{
        const p=window.AttendigoQuizBattleStaging?.getPrep?.()||{};
        return {visualEnabled:p.visualEnabled,pdfLoading:p.pdfLoading,pdfPageCount:p.pdfPageCount,
          pdfName:p.pdfName,error:p.error,selected:p.pdfSelectedPages,
          previewLoaded:!!p.pdfPagePreview,module:!!window.AttendigoVisualPdfStaging};
      });
      console.error('VISUAL PDF DIAGNOSTIC (no lesson material):',JSON.stringify(state),'pageErrors:',errors.join(' | '));
      throw e;
    });
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.locator('.qb-ai-review').waitFor({timeout:15000});
    check(cloudflareRequests.length===1,'only one private Cloudflare request');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===3,
      'each teacher draft question retains the source graph');
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    await teacherPage.locator('button[data-qp="quiz-launch"]').click();
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').click();
    await teacherPage.locator('.qb-question-visual img').waitFor({timeout:15000});
    check(await teacherPage.locator('.qb-question-visual img').count()===1,'teacher live presenter shows graph image');
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.locator('[data-qps-open]').click();
    await studentPage.locator('.qps-visual-source img').waitFor({timeout:16000});
    check(await studentPage.locator('.qps-visual-source img').count()===1,'student receives the correct source graph');
    await studentPage.locator('[data-qps-image-expand]').click();
    check(await studentPage.locator('.qps-visual-source').evaluate(el=>el.classList.contains('qps-visual-expanded')),
      'student can enlarge graph without changing their answer');
    const openedVisual=await expectCode(studentA,'GET','/api/student/quickplay/live',undefined,200);
    check(openedVisual.sessions[0].quiz.question.correctIndex===undefined,
      'student cannot access visual question answer key before reveal');
    await teacherPage.locator('[data-qp="quiz-reveal"]').click();
    await studentPage.locator('.qps-quiz-reveal').waitFor({timeout:15000});
    check((await studentPage.locator('.qps-quiz-reveal').innerText()).includes('Answer:'),
      'visual question reveal remains controlled by teacher');
    const visualSession=await expectCode(teacher,'GET','/api/teacher/quickplay/live?grade=7&section=sapphire',undefined,200);
    await expectCode(teacher,'POST','/api/teacher/quickplay/live/'+visualSession.session.id+'/action',{action:'close'},200);
    check(errors.length===0,'frontend must not throw uncaught JS errors: '+errors.join('; '));
    const attendance=await pool.query('SELECT count(*)::int AS total FROM attendance_events WHERE school_id=$1',[fixture.school.schoolId]);
    check(attendance.rows[0].total===0,'Quiz Battle cannot write official attendance');
    console.log('PASS real '+engine+' browser + authenticated teacher/student API flow: '+assertions+' cumulative assertions');
    await teacherCtx.close();await studentCtx.close();
  }finally{
    if(browser)await browser.close().catch(()=>{});
    if(server)await new Promise(resolve=>server.close(resolve));
    await pool.end();
    global.fetch=nativeFetch;
    for(const [key,value] of Object.entries(oldVisualEnv))
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    if(oldAiKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
    else process.env.ATTENDIGO_QUIZ_AI_API_KEY=oldAiKey;
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
