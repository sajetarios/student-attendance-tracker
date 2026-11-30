'use strict';
// Synthetic schools on a test-owned local database. Uses the production Express
// routes and real PostgreSQL transactions; no workers or external providers run.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {once}=require('node:events');
const {Pool}=require('pg');
const {runMigrations}=require('../scripts/migrate');
const {createSchool}=require('../create-school');
const {createOpaqueToken,hashToken}=require('../auth-security');
const {trackPoolShutdown}=require('./helpers/database-pool');
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

test('cloud HTTP replay and presence share production absence integrity on PostgreSQL',{
  skip:!process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required',timeout:90000
},async t=>{
  const source=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(source.hostname),'A local disposable cluster is required');
  assert.ok(['/attendigo_test','/school_attendance_test'].includes(source.pathname),'Use the isolated PostgreSQL wrapper');
  assert.equal(process.env.NODE_ENV,'test','The production runtime must not be started by this test');
  const database='attendigo_cloud_test_'+crypto.randomUUID().replaceAll('-','');
  const admin=new Pool({connectionString:source.toString()});
  const closeAdmin=trackPoolShutdown(admin);
  await admin.query(`CREATE DATABASE "${database}"`);
  source.pathname='/'+database;
  const pool=new Pool({connectionString:source.toString(),max:16,connectionTimeoutMillis:5000});
  const closePool=trackPoolShutdown(pool);
  const previousSecret=process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON;
  let application,server,beforeQuery,releasePaused;
  t.after(async()=>{
    beforeQuery=null;releasePaused?.();
    if(server)await new Promise(resolve=>server.close(resolve));
    if(application)await application.close();
    try {await closePool();await admin.query(`DROP DATABASE "${database}"`);}
    finally{
      await closeAdmin();
      if(previousSecret===undefined)delete process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON;
      else process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON=previousSecret;
    }
  });
  await runMigrations(pool,{log(){}});
  const version=(await pool.query('SHOW server_version')).rows[0].server_version;
  t.diagnostic('Runtime: '+process.version+'; PostgreSQL '+version+'; loopback production Express; synthetic schools only.');
  const wrapped={
    query:(...args)=>query(pool,...args),
    async connect(){const client=await pool.connect();return {query:(...args)=>query(client,...args),release:err=>client.release(err)};}
  };
  async function query(target,sql,args=[]){
    if(beforeQuery)await beforeQuery(sql,args);
    return target.query(sql,args);
  }
  const school=await createSchool({pool,schoolCode:'CLOUD-SYNTHETIC-A',schoolName:'Synthetic Cloud School A'});
  const foreign=await createSchool({pool,schoolCode:'CLOUD-SYNTHETIC-B',schoolName:'Synthetic Cloud School B'});
  const secret=crypto.randomBytes(32).toString('hex'),foreignSecret=crypto.randomBytes(32).toString('hex');
  process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON=JSON.stringify({[school.school_code]:secret,[foreign.school_code]:foreignSecret});
  const department=(await pool.query('SELECT department_id FROM school_departments WHERE school_id=$1',[school.school_id])).rows[0].department_id;
  const teacher=(await pool.query(`INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,teacher_designations,must_change_password)
    VALUES($1,$2,'synthetic-cloud-teacher','Synthetic Cloud Teacher','test-only-no-password-login','TEACHER',
      ARRAY['SUBJECT_TEACHER','CLASS_ADVISER']::text[],FALSE) RETURNING user_id`,[school.school_id,department])).rows[0].user_id;
  const token=createOpaqueToken();
  await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
    VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')`,[hashToken(token),school.school_id,teacher]);
  await pool.query(`INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by)
    VALUES($1,$2,'8','A',$2)`,[school.school_id,teacher]);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const year=Number(today.slice(0,4));
  const schoolYear=(await pool.query(`INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status)
    VALUES($1,$2,$3,$4,'ACTIVE') RETURNING school_year_id`,
    [school.school_id,year+'-'+(year+1),year+'-01-01',year+'-12-31'])).rows[0].school_year_id;
  for(let i=1;i<=24;i++){
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile,photo_path)
      VALUES($1,$2,'Synthetic Learner','8','A','09123456789','synthetic.jpg')`,[school.school_id,'CLOUD-LEARNER-'+i]);
    await pool.query(`INSERT INTO student_enrollments(school_id,school_year_id,student_id,grade_level,section,enrollment_date)
      VALUES($1,$2,$3,'8','A',$4)`,[school.school_id,schoolYear,'CLOUD-LEARNER-'+i,today]);
  }
  const periods=[];
  for(let index=0;index<2;index++){
    const period=(await pool.query(`INSERT INTO class_periods(school_id,department_id,period_name,subject_name,grade_level,section,start_time,end_time)
      VALUES($1,$2,$3,'Mathematics','8','A','00:00','23:59') RETURNING period_id`,
      [school.school_id,department,'Period '+(index+1)])).rows[0].period_id;
    periods.push(period);
    await pool.query('INSERT INTO teacher_period_assignments(school_id,period_id,teacher_user_id) VALUES($1,$2,$3)',[school.school_id,period,teacher]);
    for(let weekday=0;weekday<7;weekday++)await pool.query('INSERT INTO class_period_days(school_id,period_id,weekday) VALUES($1,$2,$3)',[school.school_id,period,weekday]);
  }
  await pool.query(`INSERT INTO school_sms_settings(school_id,enabled,school_events,class_events,advisory_events,enabled_at)
    VALUES($1,TRUE,TRUE,TRUE,TRUE,NOW()-INTERVAL '1 day')`,[school.school_id]);
  application=require('../server').createApplication({pool:wrapped});
  server=application.app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const capture=(student,period=0,extra={})=>({eventId:crypto.randomUUID(),studentId:'CLOUD-LEARNER-'+student,
    attendanceScope:'CLASS',eventType:'TIME_IN',occurredAt:new Date().toISOString(),schoolDate:today,late:false,
    student:{studentId:'CLOUD-LEARNER-'+student,fullName:'Synthetic capture snapshot',gradeLevel:'8',section:'A'},
    period:{periodName:'Period '+(period+1),subjectName:'Mathematics',startTime:'00:00',endTime:'23:59',graceMinutes:10},
    metadata:{source:'synthetic-cloud-scan',captureDevice:'synthetic-offline-tablet'},...extra});
  function signed(body,key=secret){
    const raw=JSON.stringify(body),stamp=String(Date.now()),nonce=crypto.randomUUID();
    return {raw,nonce,headers:{'Content-Type':'application/json','X-Cloud-Timestamp':stamp,'X-Cloud-Nonce':nonce,
      'X-Cloud-Signature':crypto.createHmac('sha256',key).update(stamp+'.'+nonce+'.').update(raw).digest('hex')}};
  }
  async function send(path,body,headers,method='POST'){
    const response=await fetch(origin+path,{method,signal:AbortSignal.timeout(12000),headers,body});
    const text=await response.text();
    let data;try{data=JSON.parse(text);}catch{assert.fail('Non-JSON response '+response.status+' '+text.slice(0,180));}
    return {status:response.status,body:data};
  }
  const signedSend=(path,envelope)=>send(path,envelope.raw,envelope.headers);
  const sync=(events,target=school,key=secret)=>signedSend('/api/cloud-sync/receive',signed({schoolCode:target.school_code,events},key));
  const userRequest=(path,body,method='POST')=>send(path,JSON.stringify(body),{'Content-Type':'application/json',Authorization:'Bearer '+token},method);
  const absence=student=>userRequest('/api/sf2/absence',{
    studentId:'CLOUD-LEARNER-'+student,date:today,note:'Synthetic verified whole-day absence evidence.'},'PUT');
  const operation=(student,extra={})=>({operationId:crypto.randomUUID(),type:'MANUAL_MARKS',date:today,
    actorUsername:'synthetic-cloud-teacher',
    period:{periodName:'Period 1',subjectName:'Mathematics',gradeLevel:'8',section:'A',startTime:'00:00',endTime:'23:59'},
    marks:[{studentId:'CLOUD-LEARNER-'+student,status:'PRESENT',note:'Synthetic verified paper mark.',expectedRevision:0,revision:1}],...extra});
  const manual=op=>signedSend('/api/cloud-sync/receive-operations',signed({schoolCode:school.school_code,operation:op}));
  const direct=events=>userRequest('/api/sync/events',{events:events.map(event=>({eventId:event.eventId,
    studentId:event.studentId,attendanceScope:'CLASS',periodId:periods[Number(event.period.periodName.slice(-1))-1],
    eventType:event.eventType,occurredAt:event.occurredAt,schoolDate:event.schoolDate,deviceId:'synthetic-direct-tablet',
    metadata:{source:'synthetic-direct-scan'}}))});
  async function counts(student){return (await pool.query(`SELECT
    (SELECT COUNT(*)::int FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND sync_status='ACCEPTED') AS accepted,
    (SELECT COUNT(*)::int FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND sync_status='DUPLICATE') AS duplicates,
    (SELECT COUNT(*)::int FROM sms_outbox s JOIN attendance_events e ON e.event_id=s.event_id WHERE e.school_id=$1 AND e.student_id=$2) AS sms`,
    [school.school_id,'CLOUD-LEARNER-'+student])).rows[0];}

  await t.test('simultaneous exact cloud retries write one capture and one SMS intent',async()=>{
    const event=capture(1),responses=await Promise.all(Array.from({length:6},()=>sync([event])));
    assert.ok(responses.every(r=>r.status===200));
    assert.deepEqual(responses.map(r=>r.body.results[0].status).sort(),['ACCEPTED',...Array(5).fill('ALREADY_SYNCED')].sort());
    assert.deepEqual(await counts(1),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('changed event, learner snapshot, metadata, source and class never acknowledge the original UUID',async()=>{
    const event=capture(2);assert.equal((await sync([event])).body.results[0].status,'ACCEPTED');
    const original=(await pool.query('SELECT * FROM attendance_events WHERE event_id=$1',[event.eventId])).rows[0];
    const mutations=[{studentId:'CLOUD-LEARNER-3',student:{...event.student,studentId:'CLOUD-LEARNER-3'}},
      {student:{...event.student,fullName:'Changed snapshot'}},{student:{...event.student,gradeLevel:'9'}},
      {period:{...event.period,periodName:'Period 2'}},{eventType:'TIME_OUT'},
      {attendanceScope:'ADVISORY',period:null},{late:true},
      {occurredAt:new Date(Date.parse(event.occurredAt)+1).toISOString()},
      {schoolDate:today.slice(0,8)+(today.endsWith('01')?'02':'01')},
      {metadata:{...event.metadata,source:'changed',_attendigoCloudReceipt:original.metadata._attendigoCloudReceipt}}];
    for(const change of mutations){
      const response=await sync([{...event,...change}]);assert.equal(response.status,200);
      assert.equal(response.body.results[0].status,'REJECTED',JSON.stringify(change));
    }
    const foreignResponse=await sync([event],foreign,foreignSecret);
    assert.equal(foreignResponse.status,200);assert.equal(foreignResponse.body.results[0].status,'REJECTED');
    assert.deepEqual((await pool.query('SELECT * FROM attendance_events WHERE event_id=$1',[event.eventId])).rows[0],original);
    assert.deepEqual(await counts(2),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('concurrent natural duplicates retain UUID receipts and their original duplicate target without extra SMS',async()=>{
    const events=Array.from({length:5},()=>capture(3));
    const responses=await Promise.all(events.map(event=>sync([event])));
    assert.ok(responses.every(r=>r.status===200));
    assert.deepEqual(responses.map(r=>r.body.results[0].status).sort(),['ACCEPTED',...Array(4).fill('DUPLICATE')].sort());
    const index=responses.findIndex(r=>r.body.results[0].status==='DUPLICATE');
    assert.deepEqual((await sync([events[index]])).body.results[0],responses[index].body.results[0]);
    assert.equal((await sync([{...events[index],late:true}])).body.results[0].status,'REJECTED');
    assert.deepEqual(await counts(3),{accepted:1,duplicates:4,sms:1});
    assert.equal((await pool.query('SELECT 1 FROM attendance_events WHERE event_id=$1 AND duplicate_of=$2',
      [events[index].eventId,responses[index].body.results[0].duplicateOf])).rowCount,1);
  });

  await t.test('historical rows remain replayable with retained field equality and honest snapshot limits',async()=>{
    const event=capture(4);assert.equal((await sync([event])).body.results[0].status,'ACCEPTED');
    await pool.query("UPDATE attendance_events SET metadata=metadata-'_attendigoCloudReceipt' WHERE event_id=$1",[event.eventId]);
    assert.equal((await sync([event])).body.results[0].status,'ALREADY_SYNCED');
    assert.equal((await sync([{...event,metadata:{...event.metadata,captureDevice:'changed'}}])).body.results[0].status,'REJECTED');
    assert.equal((await sync([{...event,period:{...event.period,startTime:'00:01'}}])).body.results[0].status,'REJECTED');
    // Legacy fullName was never stored on attendance_events. A historical
    // replay cannot manufacture that missing snapshot from today's student.
    assert.equal((await sync([{...event,student:{...event.student,fullName:'Unrecorded legacy name'}}])).body.results[0].status,'ALREADY_SYNCED');
    assert.deepEqual(await counts(4),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('malformed members cannot roll back a valid member and every authenticated nonce is one-use',async()=>{
    const valid=capture(5),envelope=signed({schoolCode:school.school_code,events:[
      {...valid,eventId:'invalid'},{...valid,eventId:crypto.randomUUID(),schoolDate:'2026-02-30'},valid]});
    const result=await signedSend('/api/cloud-sync/receive',envelope);
    assert.equal(result.status,200);assert.deepEqual(result.body.results.map(r=>r.status),['REJECTED','REJECTED','ACCEPTED']);
    assert.equal((await signedSend('/api/cloud-sync/receive',envelope)).status,409);
    assert.equal((await pool.query('SELECT 1 FROM cloud_sync_nonces WHERE nonce=$1',[envelope.nonce])).rowCount,1);
  });

  await t.test('confirmed whole-day absence blocks class and advisory presence while preserving school gate evidence',async()=>{
    assert.equal((await absence(6)).status,200);
    const events=[capture(6),capture(6,0,{attendanceScope:'ADVISORY',period:null}),capture(6,0,{attendanceScope:'SCHOOL',period:null})];
    const result=await sync(events);assert.equal(result.status,200);
    assert.deepEqual(result.body.results.map(r=>r.status),['REJECTED','REJECTED','ACCEPTED']);
    assert.ok(result.body.results.slice(0,2).every(r=>/whole-day absence/.test(r.reason)));
    assert.deepEqual(await counts(6),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('manual presence conflicts roll back earlier marks and audit rows while preserving review and the consumed nonce',async()=>{
    assert.equal((await absence(8)).status,200);
    const op=operation(7);op.marks.push({...op.marks[0],studentId:'CLOUD-LEARNER-8',status:'LATE'});
    const envelope=signed({schoolCode:school.school_code,operation:op});
    const result=await signedSend('/api/cloud-sync/receive-operations',envelope);
    assert.equal(result.status,200);assert.equal(result.body.results[0].status,'NEEDS_REVIEW');
    assert.equal(result.body.results[0].code,'DAILY_ABSENCE_CONFLICT');
    for(const table of ['manual_attendance_marks','manual_attendance_audit'])
      assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE school_id=$1 AND student_id=ANY($2::text[])`,
        [school.school_id,['CLOUD-LEARNER-7','CLOUD-LEARNER-8']])).rowCount,0);
    assert.equal((await pool.query('SELECT 1 FROM cloud_sync_operation_receipts WHERE operation_id=$1',[op.operationId])).rowCount,0);
    assert.equal((await signedSend('/api/cloud-sync/receive-operations',envelope)).status,409);
  });

  async function waitForAdvisoryWait(){
    for(let attempt=0;attempt<100;attempt++){
      const pending=await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND state='active'");
      if(pending.rowCount)return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('The competing writer did not wait on the shared learner-day advisory lock');
  }
  async function race(student,kind,absenceFirst){
    const paused=deferred(),resume=deferred();releasePaused=resume.resolve;
    beforeQuery=async(sql,args)=>{
      const needle=absenceFirst?'INSERT INTO sf2_daily_overrides':kind==='manual'?'INSERT INTO manual_attendance_marks':'INSERT INTO attendance_events';
      if(sql.includes(needle) && args.includes('CLOUD-LEARNER-'+student)){
        beforeQuery=null;paused.resolve();await resume.promise;
      }
    };
    const event=capture(student),op=operation(student);
    const presence=()=>kind==='manual'?manual(op):sync([event]);
    const first=absenceFirst?absence(student):presence();
    try{
      await Promise.race([paused.promise,new Promise((_,reject)=>{
        const timer=setTimeout(()=>reject(Error('The synthetic transaction pause was not reached')),5000);timer.unref();
      })]);
      const second=absenceFirst?presence():absence(student);
      await waitForAdvisoryWait();resume.resolve();
      const [one,two]=await Promise.all([first,second]);
      if(absenceFirst){
        assert.equal(one.status,200);assert.equal(two.status,200);
        assert.equal(two.body.results[0].status,kind==='manual'?'NEEDS_REVIEW':'REJECTED');
        if(kind==='manual')assert.equal(two.body.results[0].code,'DAILY_ABSENCE_CONFLICT');
        else assert.match(two.body.results[0].reason,/whole-day absence/);
      }else{
        assert.equal(one.status,200);assert.equal(one.body.results[0].status,'ACCEPTED');assert.equal(two.status,409);
      }
      assert.equal((await pool.query('SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2',
        [school.school_id,'CLOUD-LEARNER-'+student])).rowCount,absenceFirst?1:0);
      const table=kind==='manual'?'manual_attendance_marks':'attendance_events';
      assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE school_id=$1 AND student_id=$2`,
        [school.school_id,'CLOUD-LEARNER-'+student])).rowCount,absenceFirst?0:1);
    }finally{beforeQuery=null;resume.resolve();releasePaused=null;}
  }
  await t.test('cloud QR waits for a committing absence and retains the conflict for review',()=>race(9,'qr',true));
  await t.test('absence waits for a committing cloud QR presence and rejects the contradiction',()=>race(10,'qr',false));
  await t.test('cloud manual presence waits for a committing absence and enters review',()=>race(11,'manual',true));
  await t.test('absence waits for a committing cloud manual presence and rejects the contradiction',()=>race(12,'manual',false));

  await t.test('reversed multi-class cloud batches and direct/cloud batches finish without lock inversion',async()=>{
    const make=(a,b)=>[capture(a),capture(b,1),capture(a,1),capture(b)];
    const first=make(13,14),second=make(13,14).reverse();
    let responses=await Promise.all([sync(first),sync(second)]);
    assert.ok(responses.every(r=>r.status===200),JSON.stringify(responses));
    let statuses=responses.flatMap(r=>r.body.results.map(v=>v.status));
    assert.equal(statuses.filter(s=>s==='ACCEPTED').length,4);assert.equal(statuses.filter(s=>s==='DUPLICATE').length,4);
    responses=await Promise.all([sync(make(15,16)),direct(make(15,16).reverse())]);
    assert.ok(responses.every(r=>r.status===200),JSON.stringify(responses));
    statuses=responses.flatMap(r=>r.body.results.map(v=>v.status));
    assert.equal(statuses.filter(s=>s==='ACCEPTED').length,4);assert.equal(statuses.filter(s=>s==='DUPLICATE').length,4);
    for(const student of [13,14,15,16])assert.deepEqual(await counts(student),{accepted:2,duplicates:2,sms:2});
  });

  await t.test('concurrent typed receipt retries apply once and altered replays remain reviewable',async()=>{
    const op=operation(17),responses=await Promise.all([manual(op),manual(op)]);
    assert.ok(responses.every(r=>r.status===200));
    assert.deepEqual(responses.map(r=>r.body.results[0].status).sort(),['ACCEPTED','ALREADY_SYNCED']);
    assert.equal((await pool.query('SELECT 1 FROM cloud_sync_operation_receipts WHERE operation_id=$1',[op.operationId])).rowCount,1);
    assert.equal((await pool.query("SELECT 1 FROM manual_attendance_audit WHERE school_id=$1 AND student_id='CLOUD-LEARNER-17'",[school.school_id])).rowCount,1);
    const changed={...op,marks:[{...op.marks[0],status:'LATE'}]};
    const result=await manual(changed);assert.equal(result.status,200);assert.equal(result.body.results[0].code,'OPERATION_ID_CONFLICT');
  });

  await t.test('new cloud captures reject future clock skew and mismatched Manila dates while preserving valid batch members',async()=>{
    const future=new Date(Date.now()+10*60*1000);
    const futureDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(future);
    const yesterday=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10);
    const result=await sync([capture(20,0,{occurredAt:future.toISOString(),schoolDate:futureDay}),
      capture(20,0,{schoolDate:yesterday}),capture(20)]);
    assert.equal(result.status,200);assert.deepEqual(result.body.results.map(r=>r.status),['REJECTED','REJECTED','ACCEPTED']);
    assert.match(result.body.results[0].reason,/future.*preserve/i);
    assert.match(result.body.results[1].reason,/Asia\/Manila/);
    assert.deepEqual(await counts(20),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('cloud checkout requires an earlier accepted arrival in the exact class scope and can retry after arrival sync',async()=>{
    const day=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10);
    const event=extra=>capture(21,0,{schoolDate:day,occurredAt:day+'T04:02:00.000Z',eventType:'TIME_OUT',...extra});
    const checkout=event();
    const checkRejected=async candidate=>{
      const result=await sync([candidate]);assert.equal(result.status,200);
      assert.equal(result.body.results[0].status,'REJECTED');
      assert.equal(result.body.results[0].code,'MISSING_EARLIER_TIME_IN');
      assert.match(result.body.results[0].reason,/Preserve.*review or retry/);
      assert.equal((await pool.query('SELECT 1 FROM attendance_events WHERE event_id=$1',[candidate.eventId])).rowCount,0);
    };
    await checkRejected(checkout);
    const wrongScope=event({eventType:'TIME_IN',occurredAt:day+'T04:00:00.000Z',attendanceScope:'SCHOOL',period:null});
    const wrongPeriod=capture(21,1,{eventType:'TIME_IN',schoolDate:day,occurredAt:day+'T04:00:00.000Z'});
    assert.deepEqual((await sync([wrongScope,wrongPeriod])).body.results.map(r=>r.status),['ACCEPTED','ACCEPTED']);
    await checkRejected(checkout);
    const arrival=event({eventType:'TIME_IN',occurredAt:day+'T04:01:00.000Z'});
    assert.equal((await sync([arrival])).body.results[0].status,'ACCEPTED');
    await checkRejected(event({occurredAt:day+'T04:00:59.999Z'}));
    await checkRejected(event({occurredAt:day+'T04:01:00.000Z'}));
    assert.equal((await sync([checkout])).body.results[0].status,'ACCEPTED');
    assert.equal((await sync([checkout])).body.results[0].status,'ALREADY_SYNCED');
    assert.deepEqual(await counts(21),{accepted:4,duplicates:0,sms:4});
  });

  await t.test('committed historical cloud captures still replay without fabricating arrivals or rewriting timestamps',async()=>{
    const future=new Date(Date.now()+10*60*1000);
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(future);
    const event=capture(22,0,{attendanceScope:'SCHOOL',period:null,eventType:'TIME_OUT',schoolDate:day,occurredAt:future.toISOString()});
    await pool.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,
      occurred_at_device,school_date,late,metadata,sync_status)
      VALUES($1,$2,$3,$4,'SCHOOL','TIME_OUT',$5,$6,FALSE,$7::jsonb,'ACCEPTED')`,
      [event.eventId,school.school_id,'CLOUD-'+school.school_code,event.studentId,event.occurredAt,day,
        JSON.stringify({...event.metadata,cloudSynced:true,sourceSchoolCode:school.school_code})]);
    const original=(await pool.query('SELECT * FROM attendance_events WHERE event_id=$1',[event.eventId])).rows[0];
    const result=await sync([event]);assert.equal(result.status,200);assert.equal(result.body.results[0].status,'ALREADY_SYNCED');
    assert.deepEqual((await pool.query('SELECT * FROM attendance_events WHERE event_id=$1',[event.eventId])).rows[0],original);
    assert.equal((await pool.query("SELECT 1 FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND event_type='TIME_IN'",
      [school.school_id,event.studentId])).rowCount,0);
    assert.deepEqual(await counts(22),{accepted:1,duplicates:0,sms:1});
  });

  await t.test('finalized registers reject new cloud scans while exact committed captures still replay',async()=>{
    const event=capture(18);assert.equal((await sync([event])).body.results[0].status,'ACCEPTED');
    await pool.query(`INSERT INTO class_attendance_finalizations(school_id,period_id,school_date,finalized,roster_count,finalized_by_user_id,finalized_at)
      VALUES($1,$2,$3,TRUE,24,$4,NOW())`,[school.school_id,periods[0],today,teacher]);
    assert.equal((await sync([event])).body.results[0].status,'ALREADY_SYNCED');
    const newResult=await sync([capture(19)]);assert.equal(newResult.status,200);
    assert.equal(newResult.body.results[0].status,'REJECTED');assert.match(newResult.body.results[0].reason,/finalized/);
    assert.deepEqual(await counts(19),{accepted:0,duplicates:0,sms:0});
  });
});
