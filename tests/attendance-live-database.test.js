'use strict';
// Real production Express routes, real authentication, disposable PostgreSQL.
// No service workers, SMS delivery, cloud calls or deployed databases are started.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');
const { runMigrations } = require('../scripts/migrate');
const { createOpaqueToken, hashToken } = require('../auth-security');
const { createSchool } = require('../create-school');
const { trackPoolShutdown } = require('./helpers/database-pool');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return {promise,resolve}; };

test('live attendance routes preserve exact replay, concurrency and whole-day evidence', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required', timeout: 60000
}, async t => {
  const source = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(source.hostname),'Local disposable PostgreSQL is required');
  const database = 'attendigo_attendance_test_' + crypto.randomUUID().replaceAll('-','');
  const admin = new Pool({connectionString:source.toString()});
  const closeAdmin = trackPoolShutdown(admin);
  await admin.query(`CREATE DATABASE "${database}"`);
  source.pathname = '/' + database;
  const pool = new Pool({connectionString:source.toString(),max:16,connectionTimeoutMillis:5000});
  const closePool = trackPoolShutdown(pool);
  let server, application, beforeQuery, releasePaused;
  t.after(async () => {
    releasePaused?.();
    if(server) await new Promise(resolve=>server.close(resolve));
    if(application) await application.close();
    try { await closePool(); await admin.query(`DROP DATABASE "${database}"`); }
    finally { await closeAdmin(); }
  });
  await runMigrations(pool,{log(){}});
  async function query(target,sql,args) {
    if(beforeQuery) await beforeQuery(sql,args,target);
    return target.query(sql,args);
  }
  const wrapped = {
    query:(...args)=>query(pool,...args),
    async connect(){const client=await pool.connect();return {query:(...args)=>query(client,...args),release:error=>client.release(error)};}
  };
  application = require('../server').createApplication({pool:wrapped});
  server = application.app.listen(0,'127.0.0.1'); await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path,token,body,method='POST') => {
    const response=await fetch(origin+path,{method,signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  };
  const a=await createSchool({pool,schoolCode:'ATTENDANCE-A',schoolName:'Synthetic attendance school A'});
  const b=await createSchool({pool,schoolCode:'ATTENDANCE-B',schoolName:'Synthetic attendance school B'});
  const department=(await pool.query('SELECT department_id FROM school_departments WHERE school_id=$1',[a.school_id])).rows[0].department_id;
  async function staff(school,role,username){
    const dep=(await pool.query('SELECT department_id FROM school_departments WHERE school_id=$1',[school.school_id])).rows[0].department_id;
    const id=(await pool.query(`INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations,must_change_password)
      VALUES($1,$2,$3,'Synthetic staff','test-only-no-password-login',$4,
        CASE WHEN $4='TEACHER' THEN ARRAY['SUBJECT_TEACHER','CLASS_ADVISER']::text[] ELSE ARRAY[]::text[] END,FALSE) RETURNING user_id`,
      [school.school_id,dep,username,role])).rows[0].user_id;
    const token=createOpaqueToken();
    await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
      VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')`,[hashToken(token),school.school_id,id]);
    return {id,token};
  }
  const teacher=await staff(a,'TEACHER','teacher'),otherTeacher=await staff(a,'TEACHER','other-teacher');
  const gate=await staff(a,'GATE_KEEPER','gate'),foreignTeacher=await staff(b,'TEACHER','foreign-teacher');
  const administrator=await staff(a,'SCHOOL_ADMIN','administrator');
  await pool.query(`INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by)
    VALUES($1,$2,'8','A',$3)`,[a.school_id,teacher.id,administrator.id]);
  const schoolYear=(await pool.query(`INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status)
    VALUES($1,'2026-2027','2026-06-01','2027-05-31','ACTIVE') RETURNING school_year_id`,[a.school_id])).rows[0].school_year_id;
  for(let index=1;index<=24;index++){
    const id='SYNTHETIC-'+index;
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile,photo_path)
      VALUES($1,$2,'Synthetic Learner','8','A','09123456789','synthetic.jpg')`,[a.school_id,id]);
    await pool.query(`INSERT INTO student_enrollments(school_id,school_year_id,student_id,grade_level,section,enrollment_date)
      VALUES($1,$2,$3,'8','A',CURRENT_DATE)`,[a.school_id,schoolYear,id]);
  }
  const periods=[];
  for(let index=1;index<=2;index++){
    const id=(await pool.query(`INSERT INTO class_periods(school_id,department_id,period_name,subject_name,grade_level,section,start_time,end_time)
      VALUES($1,$2,$3,'Mathematics','8','A','00:01','23:59') RETURNING period_id`,[a.school_id,department,'Period '+index])).rows[0].period_id;
    periods.push(id);
    for(const user of [teacher,otherTeacher]) await pool.query('INSERT INTO teacher_period_assignments(school_id,period_id,teacher_user_id) VALUES($1,$2,$3)',[a.school_id,id,user.id]);
    for(let weekday=0;weekday<7;weekday++) await pool.query('INSERT INTO class_period_days(school_id,period_id,weekday) VALUES($1,$2,$3)',[a.school_id,id,weekday]);
  }
  await pool.query(`INSERT INTO school_sms_settings(school_id,enabled,class_events,advisory_events,enabled_at)
    VALUES($1,TRUE,TRUE,TRUE,NOW()-INTERVAL '1 day')`,[a.school_id]);
  await pool.query(`INSERT INTO school_cloud_sync_settings(school_id,cloud_base_url,enabled)
    VALUES($1,'https://example.invalid',TRUE)`,[a.school_id]);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const event=(student,extra={})=>({eventId:crypto.randomUUID(),studentId:'SYNTHETIC-'+student,attendanceScope:'CLASS',periodId:periods[0],eventType:'TIME_IN',occurredAt:new Date().toISOString(),schoolDate:today,deviceId:'test-tablet',metadata:{source:'synthetic-qr'},...extra});
  const sync=(events,token=teacher.token)=>request('/api/sync/events',token,{events});
  const absence=(student)=>request('/api/sf2/absence',teacher.token,{studentId:'SYNTHETIC-'+student,date:today,note:'Synthetic verified whole-day evidence for concurrency test.'},'PUT');
  async function counts(student){return (await pool.query(`SELECT
    (SELECT COUNT(*)::int FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND sync_status='ACCEPTED') AS accepted,
    (SELECT COUNT(*)::int FROM sms_outbox o JOIN attendance_events e ON e.event_id=o.event_id WHERE e.school_id=$1 AND e.student_id=$2) AS sms,
    (SELECT COUNT(*)::int FROM school_cloud_sync_outbox o JOIN attendance_events e ON e.event_id=o.event_id WHERE e.school_id=$1 AND e.student_id=$2) AS cloud`,[a.school_id,'SYNTHETIC-'+student])).rows[0];}

  await t.test('concurrent identical requests commit one capture, one SMS intent and one cloud intent',async()=>{
    const capture=event(1),responses=await Promise.all(Array.from({length:8},()=>sync([capture])));
    assert.ok(responses.every(result=>result.status===200));
    assert.deepEqual(responses.map(result=>result.body.results[0].status).sort(),['ACCEPTED',...Array(7).fill('ALREADY_SYNCED')].sort());
    assert.deepEqual(await counts(1),{accepted:1,sms:1,cloud:1});
  });
  await t.test('concurrent natural duplicates retain distinct IDs and replay their original duplicate outcome',async()=>{
    const captures=Array.from({length:8},()=>event(2));
    const responses=await Promise.all(captures.map(capture=>sync([capture])));
    assert.ok(responses.every(result=>result.status===200));
    assert.deepEqual(responses.map(result=>result.body.results[0].status).sort(),['ACCEPTED',...Array(7).fill('DUPLICATE')].sort());
    const index=responses.findIndex(result=>result.body.results[0].status==='DUPLICATE');
    assert.deepEqual((await sync([captures[index]])).body.results[0],responses[index].body.results[0]);
    assert.deepEqual(await counts(2),{accepted:1,sms:1,cloud:1});
    assert.equal((await pool.query("SELECT 1 FROM attendance_events WHERE school_id=$1 AND student_id='SYNTHETIC-2'",[a.school_id])).rowCount,8);
  });
  await t.test('changed replay details, actor and school are rejected without new side effects',async()=>{
    const capture=event(3);assert.equal((await sync([capture])).body.results[0].status,'ACCEPTED');
    const mutations=[{studentId:'SYNTHETIC-4'},{periodId:periods[1]},{eventType:'TIME_OUT'},
      {occurredAt:new Date(Date.parse(capture.occurredAt)+1).toISOString()},
      {deviceId:'different-tablet'},{metadata:{source:'changed'}},{attendanceScope:'ADVISORY',periodId:null}];
    for(const changed of mutations){const response=await sync([{...capture,...changed}]);assert.equal(response.status,200);assert.equal(response.body.results[0].code,'EVENT_REPLAY_CONFLICT');}
    for(const token of [otherTeacher.token,foreignTeacher.token]) assert.equal((await sync([capture],token)).body.results[0].code,'EVENT_REPLAY_CONFLICT');
    assert.deepEqual(await counts(3),{accepted:1,sms:1,cloud:1});
  });
  await t.test('oppositely ordered offline batches cannot deadlock across periods and learners',async()=>{
    const captures=[event(5),event(6,{periodId:periods[1]}),event(5,{periodId:periods[1]}),event(6)];
    const responses=await Promise.all([sync(captures),sync([...captures].reverse())]);
    assert.ok(responses.every(result=>result.status===200));
    const outcomes=responses.flatMap(result=>result.body.results.map(row=>row.status));
    assert.equal(outcomes.filter(status=>status==='ACCEPTED').length,4);
    assert.equal(outcomes.filter(status=>status==='ALREADY_SYNCED').length,4);
  });
  await t.test('malformed members are rejected without rolling back a valid batch member',async()=>{
    const valid=event(7),response=await sync([{...valid,eventId:'invalid'},event(8,{periodId:'invalid'}),event(8,{schoolDate:'2026-02-30'}),event(8,{schoolDate:'2020-01-01'}),valid]);
    assert.equal(response.status,200);
    assert.deepEqual(response.body.results.map(row=>row.status),['REJECTED','REJECTED','REJECTED','REJECTED','ACCEPTED']);
    assert.equal((await counts(7)).accepted,1);
  });
  await t.test('AUTO gate retries return the same server-selected direction and time, including historical rows',async()=>{
    const capture=event(9,{attendanceScope:'SCHOOL',periodId:null,eventType:'AUTO',metadata:{photoVerified:true}});
    delete capture.occurredAt;delete capture.schoolDate;
    const responses=await Promise.all([sync([capture],gate.token),sync([capture],gate.token)]);
    assert.deepEqual(responses.map(result=>result.body.results[0].status).sort(),['ACCEPTED','ALREADY_SYNCED']);
    const results=responses.map(result=>result.body.results[0]);
    assert.equal(results[0].eventType,results[1].eventType);assert.equal(results[0].occurredAt,results[1].occurredAt);
    assert.equal((await sync([{...capture,deviceId:'changed'}],gate.token)).body.results[0].code,'EVENT_REPLAY_CONFLICT');
    await pool.query("UPDATE attendance_events SET metadata=metadata-'_attendigoSubmission' WHERE event_id=$1",[capture.eventId]);
    assert.equal((await sync([capture],gate.token)).body.results[0].status,'ALREADY_SYNCED');
    assert.deepEqual(await counts(9),{accepted:1,sms:1,cloud:1});
  });
  async function waitForAdvisoryWait(){
    for(let attempt=0;attempt<100;attempt++){
      const result=await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND state='active'");
      if(result.rowCount)return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('Competing attendance transaction did not wait on its shared evidence lock');
  }
  async function race(student,absenceFirst){
    const paused=deferred(),resume=deferred();releasePaused=resume.resolve;
    beforeQuery=async(sql,args)=>{
      const needle=absenceFirst?'INSERT INTO sf2_daily_overrides':'INSERT INTO attendance_events';
      if(sql.includes(needle)&&args.includes('SYNTHETIC-'+student)){
        beforeQuery=null;paused.resolve();await resume.promise;
      }
    };
    const capture=event(student),first=absenceFirst?absence(student):sync([capture]);
    try{
      await Promise.race([paused.promise,new Promise((_,reject)=>{const timeout=setTimeout(()=>reject(new Error('Synthetic pause was not reached')),5000);timeout.unref();})]);
      const second=absenceFirst?sync([capture]):absence(student);
      await waitForAdvisoryWait();resume.resolve();
      const [one,two]=await Promise.all([first,second]);
      if(absenceFirst){assert.equal(one.status,200);assert.equal(two.body.results[0].code,'CONFIRMED_ABSENCE');}
      else {assert.equal(one.body.results[0].status,'ACCEPTED');assert.equal(two.status,409);}
      assert.equal((await counts(student)).accepted,absenceFirst?0:1);
      assert.equal((await pool.query('SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2',[a.school_id,'SYNTHETIC-'+student])).rowCount,absenceFirst?1:0);
    }finally{beforeQuery=null;resume.resolve();releasePaused=null;}
  }
  await t.test('absence confirmation commits before a waiting QR presence and the latter remains reviewable',()=>race(10,true));
  await t.test('QR presence commits before a waiting absence confirmation and blocks the contradiction',()=>race(11,false));
  await t.test('manual presence refuses a confirmed whole-day absence without changing the register',async()=>{
    assert.equal((await absence(12)).status,200);
    const response=await request('/api/manual-attendance/sync',teacher.token,{periodId:periods[0],date:today,marks:[{studentId:'SYNTHETIC-12',status:'PRESENT',expectedRevision:0}]});
    assert.equal(response.status,409);assert.equal(response.body.code,'CONFIRMED_ABSENCE');
    assert.equal((await pool.query("SELECT 1 FROM manual_attendance_marks WHERE school_id=$1 AND student_id='SYNTHETIC-12'",[a.school_id])).rowCount,0);
  });
  await t.test('class QR attendance refuses the confirmed absence before writing a check-in',async()=>{
    assert.equal((await absence(15)).status,200);
    const session=(await pool.query(`INSERT INTO class_qr_sessions
      (school_id,period_id,school_date,teacher_user_id,grade_level,section,subject_name,starts_at,ends_at,closes_at,secret)
      VALUES($1,$2,$3,$4,'8','A','Mathematics',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '35 minutes',NOW()+INTERVAL '30 minutes','synthetic-secret') RETURNING session_id`,
      [a.school_id,periods[0],today,teacher.id])).rows[0].session_id;
    const response=await request('/api/class-qr/sessions/'+session+'/manual',teacher.token,{studentId:'SYNTHETIC-15',reason:'Synthetic manual verification.'});
    assert.equal(response.status,409);assert.equal(response.body.code,'CONFIRMED_ABSENCE');
    assert.equal((await pool.query("SELECT 1 FROM class_qr_checkins WHERE school_id=$1 AND student_id='SYNTHETIC-15'",[a.school_id])).rowCount,0);
    assert.equal((await counts(15)).accepted,0);
  });
  await t.test('signed offline QR preserves absence conflicts and reports an existing capture as a durable duplicate',async()=>{
    const priorKey=process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
    const issuer=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const key=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
    process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=key;
    try{
      const now=Date.now();
      const grant=require('../offline-qr-grant').issueOfflineClassQrGrant({
        schoolId:a.school_id,periodId:periods[0],schoolDate:today,teacherUserId:teacher.id,
        gradeLevel:'8',section:'A',subjectName:'Mathematics',startsAt:now-60000,closesAt:now+1800000,
        devicePublicKey:device.publicKey.export({format:'jwk'}),privateKey:key,now
      });
      const tokenPayload=Buffer.from(JSON.stringify({v:1,aud:'attendigo:offline-class-qr-token:v1',
        grantHash:crypto.createHash('sha256').update(grant.payload).digest('base64url'),
        nonce:crypto.randomBytes(18).toString('base64url'),issuedAt:now,expiresAt:now+120000})).toString('base64url');
      const tokenSignature=crypto.sign('sha256',Buffer.from(tokenPayload),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      async function studentToken(student){
        const id=(await pool.query(`INSERT INTO student_accounts(school_id,student_id,username,password_hash,must_change_password)
          VALUES($1,$2,$2,'test-only-no-password-login',FALSE) RETURNING student_account_id`,[a.school_id,'SYNTHETIC-'+student])).rows[0].student_account_id;
        const token=createOpaqueToken();
        await pool.query(`INSERT INTO student_sessions(school_id,student_account_id,token_hash,expires_at)
          VALUES($1,$2,$3,NOW()+INTERVAL '1 hour')`,[a.school_id,id,hashToken(token)]);
        return token;
      }
      const body={operationId:'offline-'+crypto.randomUUID(),grantPayload:grant.payload,grantSignature:grant.signature,tokenPayload,tokenSignature,capturedAtDevice:new Date(now).toISOString()};
      assert.equal((await absence(16)).status,200);
      const refused=await request('/api/class-qr/offline-check-in',await studentToken(16),body);
      assert.equal(refused.status,409);assert.equal(refused.body.code,'CONFIRMED_ABSENCE');
      assert.equal((await pool.query('SELECT 1 FROM offline_sync_receipts WHERE operation_id=$1',[body.operationId])).rowCount,0);
      assert.equal((await sync([event(17)])).body.results[0].status,'ACCEPTED');
      const token=await studentToken(17),retryBody={...body,operationId:'offline-'+crypto.randomUUID()};
      const duplicate=await request('/api/class-qr/offline-check-in',token,retryBody);
      assert.equal(duplicate.status,200);assert.equal(duplicate.body.outcome,'DUPLICATE');
      const replay=await request('/api/class-qr/offline-check-in',token,retryBody);
      assert.equal(replay.body.outcome,'DUPLICATE');assert.equal(replay.body.receiptId,duplicate.body.receiptId);
      assert.equal((await pool.query("SELECT 1 FROM class_qr_checkins WHERE school_id=$1 AND student_id='SYNTHETIC-17'",[a.school_id])).rowCount,0);
      assert.deepEqual(await counts(17),{accepted:1,sms:1,cloud:1});
    }finally{if(priorKey===undefined)delete process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;else process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=priorKey;}
  });
  await t.test('future captures and time-outs without an earlier arrival stay unaccepted and can be reviewed or retried',async()=>{
    const future=new Date(Date.now()+86400000);
    const futureDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(future);
    const refused=await sync([event(19,{occurredAt:future.toISOString(),schoolDate:futureDate})]);
    assert.equal(refused.body.results[0].status,'REJECTED');assert.match(refused.body.results[0].reason,/future/);
    assert.deepEqual(await counts(19),{accepted:0,sms:0,cloud:0});
    const departure=event(18,{eventType:'TIME_OUT'});
    assert.equal((await sync([departure])).body.results[0].code,'MISSING_EARLIER_TIME_IN');
    const arrival=event(18,{occurredAt:new Date(Date.now()-120000).toISOString()});
    assert.equal((await sync([arrival])).body.results[0].status,'ACCEPTED');
    assert.equal((await sync([event(18,{eventType:'TIME_OUT',occurredAt:new Date(Date.now()-180000).toISOString()})])).body.results[0].code,'MISSING_EARLIER_TIME_IN');
    assert.equal((await sync([departure])).body.results[0].status,'ACCEPTED');
    assert.equal((await sync([departure])).body.results[0].status,'ALREADY_SYNCED');
    assert.deepEqual(await counts(18),{accepted:2,sms:2,cloud:2});
  });
  await t.test('exact accepted retries remain acknowledged after finalization, while new captures are blocked',async()=>{
    const capture=event(13);assert.equal((await sync([capture])).body.results[0].status,'ACCEPTED');
    await pool.query(`INSERT INTO class_attendance_finalizations(school_id,period_id,school_date,finalized,roster_count,finalized_by_user_id,finalized_at)
      VALUES($1,$2,$3,TRUE,24,$4,NOW())`,[a.school_id,periods[0],today,teacher.id]);
    assert.equal((await sync([capture])).body.results[0].status,'ALREADY_SYNCED');
    assert.equal((await sync([event(14)])).body.results[0].code,'FINALIZED_REGISTER');
  });
});
