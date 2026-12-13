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
  const oldVisualEnv=Object.fromEntries(['ATTENDIGO_QUIZ_VISUAL_PROVIDER','ATTENDIGO_VISUAL_UNIT_TEST','ATTENDIGO_CLOUDFLARE_ACCOUNT_ID','ATTENDIGO_CLOUDFLARE_AI_TOKEN'].map(k=>[k,process.env[k]]));
  const cloudflareRequests=[];
  const nativeFetch=global.fetch;
  const aiRequests=[],textPdfRequests=[];
  Object.assign(process.env,{ATTENDIGO_QUIZ_VISUAL_PROVIDER:'cloudflare',ATTENDIGO_VISUAL_UNIT_TEST:'1',ATTENDIGO_CLOUDFLARE_ACCOUNT_ID:'0123456789abcdef0123456789abcdef',ATTENDIGO_CLOUDFLARE_AI_TOKEN:'synthetic-visual-test-key'});
  // Synthetic provider response: genuine browser→API flow, zero paid external calls.
  global.fetch=(url,options)=> {
    if(String(url).includes('api.openai.com'))throw Error('Retired provider must never be invoked');
    if(String(url).includes('https://api.cloudflare.com/client/v4/accounts/')){
      const payload=JSON.parse(options.body);
      if(typeof payload.messages[1].content==='string'){
        const input=JSON.parse(payload.messages[1].content),isPdf=Array.isArray(input.pages);
        (isPdf?textPdfRequests:aiRequests).push(payload);
        const count=Number(/(?:You draft |Draft exactly )(\d+)/.exec(payload.messages[0].content)?.[1]||3);
        const prior=input.priorPrompts||[];
        const questions=Array.from({length:count},(_,i)=>({...packs[0].questions[i%5],prompt:packs[0].questions[i%5].prompt+' (item '+(prior.length+i+1)+')',...(isPdf?{sourcePage:input.pages[0].pageNumber}:{})}));
        return Promise.resolve({ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}})});
      }
      cloudflareRequests.push(payload);
      const questions=[
        {prompt:'What are the coordinates of point $P$?',choices:['$(0,1)$','$(1,0)$','$(2,5)$','$(1,2)$'],correctIndex:0,explanation:'Point P is at (0,1).',sourcePage:1,visualKind:'diagram',crop:{left:140,top:140,right:800,bottom:720},design:{kind:'coordinate',title:'Linear graph',xMin:-4,xMax:5,yMin:-4,yMax:6,xStep:1,yStep:1,xLabel:'x',yLabel:'y',points:[{x:-2.5,y:-4,label:''},{x:0,y:1,label:'P'},{x:2,y:5,label:'Q'},{x:2.5,y:6,label:''}],connect:true}},
        {prompt:'What does the slope of a straight line describe?',choices:['Rate of change','Area','Perimeter','Volume'],correctIndex:0,explanation:'Slope describes the rate of change.',sourcePage:1,visualKind:'text',crop:{left:140,top:140,right:800,bottom:720}},
        {prompt:'Calculate the slope of the line from P to Q.',choices:['$m=4$','$m=1$','$m=2$','$m=5$'],correctIndex:2,explanation:'$m=\\frac{5-1}{2-0}=2$',sourcePage:1,visualKind:'diagram',crop:null}
      ];
      const count=Number(/Create exactly (\d+)/.exec(payload.messages[1].content[0].text)?.[1]||3);
      const offset=(cloudflareRequests.length-1)*2;
      const sourcePages=payload.messages[1].content.filter(c=>c.type==='text'&&/^Lesson PDF page \d+/.test(c.text)).map(c=>Number(/^Lesson PDF page (\d+)/.exec(c.text)[1]));
      const items=Array.from({length:count},(_,i)=>{const index=offset+i;const q=index<3?questions[index]:{...questions[1],prompt:questions[1].prompt+' (item '+(index+1)+')'};return {...q,sourcePage:sourcePages[i%sourcePages.length]};});
      const answer={success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:items})}}]}};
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
    await expectCode(teacher,'POST','/api/teacher/quickplay/quiz/from-pdf',pdfPayload,410);
    check(aiRequests.length===0&&cloudflareRequests.length===0,'legacy raw PDF route is retired without invoking any provider');
    const libraryPath='/api/teacher/quickplay/quiz/library';
    await expectCode(studentA,'GET',libraryPath,undefined,401);
    await expectCode(teacher,'POST',libraryPath,{title:'Unreviewed',questions:quiz,durationSeconds:20},400);
    const saved=await expectCode(teacher,'POST',libraryPath,{title:'Private synthetic quiz',reviewed:true,questions:quiz,durationSeconds:20},200);
    const savedPath=libraryPath+'/'+saved.id;
    const own=await expectCode(teacher,'GET',savedPath,undefined,200);
    check(own.questions.length===3,'saved quiz preserves the complete assessment');
    const otherList=await expectCode(fixture.unassigned.token,'GET',libraryPath,undefined,200);
    check(otherList.quizzes.every(q=>q.id!==saved.id),'other teacher cannot list private quiz');
    await expectCode(fixture.unassigned.token,'GET',savedPath,undefined,404);
    await expectCode(fixture.unassigned.token,'DELETE',savedPath,undefined,404);
    await expectCode(teacher,'DELETE',savedPath,undefined,200);
    await expectCode(teacher,'GET',savedPath,undefined,404);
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
    check(await teacherPage.locator('.qb-studio-overview').count()===1,'teacher has dedicated assessment summary');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="ai"]').click();
    await teacherPage.locator('[data-qb-count]').fill('12');
    await teacherPage.locator('[data-qb-count]').press('Tab');
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().count===12);
    await teacherPage.locator('[data-qb-topic]').fill('Ecosystems');
    await teacherPage.locator('[data-qp="quiz-generate"]').click();
    await teacherPage.waitForFunction(()=>{const s=window.AttendigoQuizBattleStaging?.getPrep?.();return s&&!s.generating&&s.questions.length===12;},null,{timeout:20000});
    check(aiRequests.length===3,'one teacher click sends both topic batches automatically');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'AI draft must not launch before teacher approval');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.locator('[data-qp="quiz-approve"]').click();
    check(await teacherPage.locator('.qb-review .qb-answer-private').count()===12,'AI answers are shown only in private review');
    check(await teacherPage.locator('.qb-private-option').count()===48,'private review shows all answer options');
    check(aiRequests.every(x=>x.response_format.type==='json_object'),'all topic requests use Cloudflare structured responses');
    await teacherPage.locator('[data-qb-library-title]').fill('Reusable classroom assessment');
    await teacherPage.locator('[data-qp="quiz-library-save"]').click();
    await teacherPage.locator('[data-qp="quiz-library-open"]').waitFor({timeout:15000});
    await teacherPage.locator('[data-qp="quiz-library-open"]').first().click();
    await teacherPage.locator('[data-qp="quiz-library-open-confirm"]').click();
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().mode==='saved');
    check(await teacherPage.locator('.qb-preview-item').count()===12,'saved assessment opens without generating again');
    check(aiRequests.length===3,'reopening saved quiz makes no additional AI requests');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),'reopened quiz requires teacher review');
    await teacherPage.locator('[data-qp="quiz-mode"][data-value="packs"]').click();
    await teacherPage.locator('[data-qp="quiz-count"][data-value="3"]').click();
    await teacherPage.locator('.qb-class-step [data-qp-class]').selectOption(classKey);
    check(await teacherPage.locator('button[data-qp="quiz-launch"]').isEnabled(),'class selection enables launch');
    // Live polling can replace the controls between independent browser evaluations.
    // Assert the actual enabled control's rendered brand color in a single retryable read.
    const teacherPageBrand=await teacherPage.waitForFunction(selector=>{
      const el=document.querySelector(selector);
      return !!(el&&!el.disabled&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)');
    },'button[data-qp="quiz-launch"]',{timeout:10000});
    check(await teacherPageBrand.jsonValue()===true,'teacher launch follows adaptive primary');
    await teacherPageBrand.dispose();
    await teacherPage.locator('button[data-qp="quiz-launch"]').click({timeout:10000});
    await teacherPage.locator('.qb-lobby [data-qp="quiz-start"]').waitFor({timeout:15000});
    await studentPage.goto(origin+'/test/quiz-student.html');
    await studentPage.locator('.qps-banner:not([hidden]) [data-qps-open]').waitFor({timeout:16000});
    await studentPage.waitForFunction(()=>Array.from(document.styleSheets).some(s=>s.href?.includes('/quickplay-brand-staging.css')));
    await studentPage.evaluate(()=>document.documentElement.style.setProperty('--ap-primary','#352575'));
    check(await studentPage.locator('.qps-banner-icon svg').count()===1,'student banner uses matching outline icon');
    // Live polling can replace the controls between independent browser evaluations.
    // Assert the actual enabled control's rendered brand color in a single retryable read.
    const studentPageBrand=await studentPage.waitForFunction(selector=>{
      const el=document.querySelector(selector);
      return !!(el&&!el.disabled&&getComputedStyle(el).backgroundColor==='rgb(53, 37, 117)');
    },'[data-qps-open]',{timeout:10000});
    check(await studentPageBrand.jsonValue()===true,'student join follows adaptive primary');
    await studentPageBrand.dispose();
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
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().loaded===true,null,{timeout:15000});
    check(await teacherPage.locator('[data-qp="quiz-mode"][data-value="pdf"]').getAttribute('aria-pressed')==='true','asynchronous starter-pack loading must not reset the selected PDF mode');
    await teacherPage.locator('[data-qb-pdf-file]').setInputFiles({
      name:'synthetic-grade8-graph.pdf',mimeType:'application/pdf',buffer:mathLessonPdf(10)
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
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().pdfLoading===false);
    check(await teacherPage.locator('.qb-gallery-count').innerText()==='0 selected','multi-page PDF starts with no selected pages');
    await teacherPage.locator('[data-qp="quiz-pdf-all"]').click();
    check(await teacherPage.locator('.qb-gallery-count').innerText()==='10 selected','select-all includes pages across galleries');
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','select-all includes the lesson page');
    await teacherPage.locator('[data-qp="quiz-pdf-none"]').click();
    check(await teacherPage.locator('.qb-gallery-count').innerText()==='0 selected','clear selection updates counter');
    const sixthPage=teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="6"]');
    await sixthPage.scrollIntoViewIfNeeded();
    const originalScroll=await teacherPage.evaluate(()=>{
      const page=document.querySelector('dialog.qp-dialog[open] .qp-page');
      window.__quizGalleryScrollNode=page;
      return page.scrollTop;
    });
    check(originalScroll>0,'multi-page gallery can be scrolled');
    await sixthPage.click();
    check(await sixthPage.getAttribute('aria-pressed')==='true','sixth page selected');
    check(await teacherPage.evaluate(top=>{const page=document.querySelector('dialog.qp-dialog[open] .qp-page');return page===window.__quizGalleryScrollNode&&Math.abs(page.scrollTop-top)<=2;},originalScroll),'selecting a thumbnail keeps the same scroll container and position');
    await sixthPage.click();
    check(await sixthPage.getAttribute('aria-pressed')==='false','deselection updates the same thumbnail');
    await teacherPage.locator('[data-qp="quiz-gallery-next"]').click();
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="7"]').waitFor();
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().pdfLoading===false);
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="7"]').click();
    await teacherPage.locator('[data-qp="quiz-gallery-prev"]').click();
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().pdfLoading===false);
    check(await teacherPage.locator('.qb-gallery-count').innerText()==='1 selected','selection survives gallery navigation');
    await teacherPage.locator('[data-qp="quiz-pdf-none"]').click();
    await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').click();
    check(await teacherPage.locator('[data-qp="quiz-pdf-toggle"][data-value="1"]').getAttribute('aria-pressed')==='true','teacher selected page');
    check((await teacherPage.locator('.qb-gallery-thumb img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,'),'PDF page rendered locally');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    check(await teacherPage.locator('[data-qb-pdf-generation-mode]').inputValue()==='auto','Smart balanced is the default');
    await teacherPage.locator('[data-qb-pdf-generation-mode]').selectOption('text');
    await teacherPage.locator('[data-qb-count]').fill('10');
    await teacherPage.locator('[data-qb-count]').press('Tab');
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().count===10);
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
    await teacherPage.waitForFunction(()=>{const s=window.AttendigoQuizBattleStaging?.getPrep?.();return s&&!s.generating&&s.questions.length===10;},null,{timeout:20000});
    check(textPdfRequests.length===1,'ten text questions use a single Cloudflare call');
    check(JSON.parse(textPdfRequests[0].messages[1].content).pages.every(p=>typeof p.text==='string'&&!p.imageData),'fast PDF mode sends only text');
    check(cloudflareRequests.length===0,'fast PDF mode never invokes multimodal provider');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===0,'fast questions have no screenshot attachments');
    await teacherPage.locator('[data-qp="quiz-clear-draft"]').click();
    await teacherPage.locator('[data-qp="quiz-clear-confirm"]').click();
    await teacherPage.locator('[data-qp="quiz-pdf-more"]').click();
    await teacherPage.locator('[data-qp="quiz-pdf-back"]').click();
    await teacherPage.locator('[data-qp="quiz-pdf-all"]').click();
    check(await teacherPage.locator('.qb-gallery-count').innerText()==='10 selected','all ten illustrated pages selected for latency regression');
    await teacherPage.locator('[data-qp="quiz-pdf-configure"]').click();
    await teacherPage.locator('[data-qb-pdf-generation-mode]').selectOption('auto');
    await teacherPage.locator('[data-qb-count]').fill('10');
    await teacherPage.locator('[data-qb-count]').press('Tab');
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().count===10);
    check(await teacherPage.locator('[data-qp="quiz-generate-pdf"]').isDisabled(),'consent required before sending PDF images');
    await teacherPage.locator('[data-qb-pdf-consent]').check();
    // Hold actual browser requests so the teacher can scroll between AI batches.
    const visualRoute='**/api/teacher/quickplay/quiz/visual-from-pdf';
    let requestIndex=0;
    const releases={};
    const gates=Object.fromEntries([2,3,5].map(n=>[n,new Promise(resolve=>{releases[n]=resolve;})]));
    await teacherPage.route(visualRoute,async route=>{
      const n=++requestIndex;
      if(gates[n])await gates[n];
      await route.continue();
    });
    try{
      await teacherPage.locator('[data-qp="quiz-generate-pdf"]').click();
      await teacherPage.waitForFunction(()=>{const s=window.AttendigoQuizBattleStaging.getPrep();return s.generating&&s.questions.length===2;},null,{timeout:20000});
      const anchor=await teacherPage.evaluate(()=>{
        const page=document.querySelector('dialog.qp-dialog[open] .qp-page');
        const question=page.querySelector('#qb-question-0');
        page.scrollTop+=question.getBoundingClientRect().top-page.getBoundingClientRect().top-24;
        window.__quizGenerationScrollNode=page;
        return {top:page.scrollTop,offset:question.getBoundingClientRect().top-page.getBoundingClientRect().top};
      });
      check(anchor.top>0,'teacher can scroll to completed questions during AI generation');
      const anchorPreserved=()=>teacherPage.evaluate(offset=>{
        const page=document.querySelector('dialog.qp-dialog[open] .qp-page');
        const item=page?.querySelector('#qb-question-0');
        return page===window.__quizGenerationScrollNode&&page.scrollTop>0&&!!item&&
          Math.abs(item.getBoundingClientRect().top-page.getBoundingClientRect().top-offset)<=8;
      },anchor.offset);
      releases[2]();
      await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging.getPrep().questions.length===4,null,{timeout:20000});
      check(await anchorPreserved(),'the next AI batch preserves the scroll container and visible question');
      releases[3]();
      await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging.getPrep().questions.length===8,null,{timeout:25000});
      check(await anchorPreserved(),'subsequent AI updates do not return the teacher to the header');
      releases[5]();
      await teacherPage.waitForFunction(()=>{const s=window.AttendigoQuizBattleStaging?.getPrep?.();return s&&!s.generating&&s.questions.length===10;},null,{timeout:25000});
      check(await anchorPreserved(),'completion and automatic Review transition preserve the visible question');
    }finally{
      Object.values(releases).forEach(release=>release());
      await teacherPage.unroute(visualRoute);
    }
    check(cloudflareRequests.length===5,'ten illustrated pages finish five visual batches without the previous five-minute stall');
    check(await teacherPage.evaluate(()=>window.AttendigoQuizBattleStaging.getPrep().pdfAnalysisSummary)==='10 visual/scanned pages · 0 text pages','illustrations are not downgraded to bypass rate limits');
    check(await teacherPage.evaluate(()=>window.AttendigoQuizBattleStaging.getPrep().retryUntil===0),'no local cooldown remains after ten-page generation');
    check(cloudflareRequests[0].messages[1].content.some(c=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/jpeg;base64,')),
      'Cloudflare receives selected PDF page image');
    check(!JSON.stringify(cloudflareRequests[0]).includes('%PDF-'),'raw PDF is never forwarded to Cloudflare');
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===0,'essential graphs must not be attached before source verification');
    check(await teacherPage.locator('#qb-question-1 .qb-question-visual img').count()===0,'text question must ignore the AI crop');
    check(await teacherPage.locator('#qb-question-1 .qb-neutral-option').count()===4,'text question has four native answer choices');
    check(await teacherPage.locator('.qb-preview-item [data-correct]').count()===0,'neutral answer preview does not disclose the answer key');
    const original=cloudflareRequests[0].messages[1].content.find(c=>c.type==='image_url').image_url.url;
    let firstVisual;
    check(await teacherPage.locator('.qb-preview-item math').count()>=1,
      'math expressions are rendered with MathML');
    check(await teacherPage.locator('[data-qp="quiz-launch"]').isDisabled(),
      'visual AI draft must be privately approved');
    await teacherPage.locator('[data-qp="quiz-review"]').click();
    await teacherPage.waitForFunction(()=>window.AttendigoQuizBattleStaging?.getPrep?.().enhancingCount===0,null,{timeout:15000});
    check(await teacherPage.locator('[data-qp="quiz-approve"]').isDisabled(),'missing illustration blocks approval');
    check(await teacherPage.locator('[data-qp="quiz-crop"][data-value="1"]').count()===0,'ordinary text does not require visual review');
    check((await teacherPage.locator('#qb-question-0 .qb-visual-badge').innerText()).includes('Auto-enhanced'),'prepared source figure shows Auto-enhanced status');
    check((await teacherPage.locator('#qb-question-2 .qb-visual-badge').innerText()).includes('Needs manual review'),'missing crop shows Needs manual review status');
    check(await teacherPage.locator('#qb-question-0 .qb-visual-compare-card .qb-compare-figure img').count()===2,'private review compares original source and enhanced classroom-ready version');
    for(const i of [0,2]){
      await teacherPage.locator('[data-qp="quiz-crop"][data-value="'+i+'"]').click();
      check(await teacherPage.locator('[data-qp="quiz-design-save"]').count()===0,'no unsafe redesign override');
      if(i===0){
        check(await teacherPage.locator('.qb-auto-preview img').count()===1,'AI-selected source figure is automatically prepared');
        check(await teacherPage.locator('.qb-crop-adjust').evaluate(el=>!el.open),'manual crop adjustment is optional');
      }else{
        check(await teacherPage.locator('[data-qp="quiz-crop-save"]').isDisabled(),'missing source region cannot be confirmed');
        await teacherPage.locator('[data-qb-crop-edge="left"]').fill('14');
        await teacherPage.locator('[data-qb-crop-edge="top"]').fill('14');
        await teacherPage.locator('[data-qb-crop-edge="right"]').fill('80');
        await teacherPage.locator('[data-qb-crop-edge="bottom"]').fill('72');
        await teacherPage.locator('[data-qp="quiz-crop-preview"]').click();
        await teacherPage.locator('.qb-auto-preview img').waitFor({timeout:15000});
      }
      await teacherPage.locator('[data-qb-crop-confirm]').check();
      await teacherPage.locator('[data-qp="quiz-crop-save"]').click();
      await teacherPage.locator('.qb-crop-form').waitFor({state:'hidden',timeout:10000});
      if(i===0)check(await teacherPage.locator('[data-qp="quiz-approve"]').isDisabled(),'every essential figure needs verification');
    }
    check(await teacherPage.locator('.qb-preview-item .qb-question-visual img').count()===2,'only teacher-verified originals are attached');
    const enhancedSrc=await teacherPage.locator('#qb-question-0 .qb-question-visual img').getAttribute('src');
    // Verify teacher can switch to the untouched original version and back to enhanced in one click.
    await teacherPage.locator('#qb-question-0 [data-qp="quiz-visual-use-original"]').click();
    const originalCropSrc=await teacherPage.locator('#qb-question-0 .qb-question-visual img').getAttribute('src');
    check(originalCropSrc!==enhancedSrc&&originalCropSrc!==original,'teacher can select the untouched original crop version');
    await teacherPage.locator('#qb-question-0 [data-qp="quiz-visual-accept-enhanced"]').click();
    firstVisual=await teacherPage.locator('#qb-question-0 .qb-question-visual img').getAttribute('src');
    check(firstVisual===enhancedSrc,'teacher can restore the enhanced classroom-ready version');
    check(firstVisual!==original,'original full page is not shown as the quiz visual');
    check(cloudflareRequests.length===5,'manual crop requires no additional AI request');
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
    check(await studentPage.locator('.qps-visual-source img').getAttribute('src')===firstVisual,'only the approved original figure reaches students');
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
  }
}
main().catch(error=>{console.error('QuickPlay full E2E failed:',error.stack||error.message);process.exitCode=1});
