'use strict';
// Disposable PostgreSQL only. Synthetic schools, overlapping department circles,
// distinct department-bound presenter grants and real authenticated HTTP redemption.
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const express=require('express');
const {Pool}=require('pg');
const {createOpaqueToken,hashToken}=require('../auth-security');
const {createAuthMiddleware}=require('../auth-middleware');
const {registerStaffLunchRoutes,manilaDate}=require('../staff-lunch-routes');
const {call,submit}=require('./department-lunch-scale-driver.cjs');
const {createLunchProfile}=require('./department-lunch-scale-profile.cjs');
const dbUrl=process.env.DATABASE_URL;
const target=dbUrl&&new URL(dbUrl);
assert.ok(target&&['127.0.0.1','localhost','[::1]'].includes(target.hostname)&&
 target.pathname==='/school_attendance_test','Refusing load test outside disposable local school_attendance_test');
const poolMax=Number(process.env.ATTENDIGO_LUNCH_TEST_POOL_MAX||24);
assert.ok(Number.isInteger(poolMax)&&poolMax>0,'Provide a positive pool size');
const departmentCounts=(process.env.ATTENDIGO_LUNCH_TEST_DEPARTMENT_COUNTS||'10,50,100').split(',').map(Number);
assert.ok(departmentCounts.every(count=>Number.isInteger(count)&&count>=3&&count<=100),
 'Provide between 3 and 100 departments per disposable trial');
const maxFreshP95=Number(process.env.ATTENDIGO_LUNCH_MAX_FRESH_P95_MS||0);
assert.ok(Number.isInteger(maxFreshP95)&&maxFreshP95>=0&&(!maxFreshP95||departmentCounts.includes(100)),
 'The latency budget requires a 1,000-connection trial and a positive millisecond threshold');
const listenBacklog=Number(process.env.ATTENDIGO_LUNCH_TEST_BACKLOG||511);
assert.ok(Number.isInteger(listenBacklog)&&listenBacklog>0,'Provide a positive listen backlog');
const pool=new Pool({connectionString:dbUrl,max:poolMax,connectionTimeoutMillis:30000});
const position=(lat=9,lon=125)=>({latitude:lat,longitude:lon,accuracyMeters:10,capturedAt:Date.now()});
const sharedDriver=process.env.ATTENDIGO_LUNCH_TEST_SHARED_DRIVER==='1';
const fetchDriver=sharedDriver||process.env.ATTENDIGO_LUNCH_TEST_FETCH_DRIVER==='1';
// Keep the original Node drivers available for comparison. The release fixture
// runs the same four synchronized HTTP clients with independent event loops.
const isolatedDriver=!fetchDriver&&process.env.ATTENDIGO_LUNCH_HTTP_WORKER==='python';
async function isolatedBurst(origin, shards, count) {
 const {spawn}=require('node:child_process');
 const {createInterface}=require('node:readline');
 const clients=shards.map(()=>spawn('python3',['-I',require.resolve('./department-lunch-http-worker.py')],{stdio:['pipe','pipe','inherit']}));
 try{
  const ready=clients.map(()=>Promise.withResolvers());
  const results=Promise.all(clients.map((child,i)=>new Promise((resolve,reject)=>{
   let result;
   child.on('error',reject);
   child.stdin.on('error',reject);
   const lines=createInterface({input:child.stdout});
   lines.on('line',line=>{
    if(line==='ready')ready[i].resolve();
    else try{result=JSON.parse(line);}catch(error){reject(error);}
   });
   child.once('close',code=>{
    if(code!==0||!Array.isArray(result)||result.length!==shards[i].length)return reject(new Error('Missing cold HTTP results'));
    resolve(result);
   });
   child.stdin.write(JSON.stringify({origin,scans:shards[i]})+'\n');
  })));
  await Promise.race([results,Promise.all(ready.map(s=>s.promise))]);
  const startAt=Date.now()+50;
  clients.forEach(c=>c.stdin.end(startAt+'\n'));
  const rows=await results;
  return Array.from({length:count},(_,i)=>rows[i%rows.length][Math.floor(i/rows.length)]);
 } finally {
  clients.forEach(c=>{if(c.exitCode===null)c.kill();});
 }
}
async function submitCold(origin,scans){
 if(sharedDriver)return submit(origin,scans);
 const workerCount=fetchDriver?1:4;
 const shards=Array.from({length:workerCount},()=>[]);
 scans.forEach((scan,index)=>shards[index%workerCount].push(scan));
 if(isolatedDriver)return isolatedBurst(origin,shards,scans.length);
 const workers=shards.map(()=>fork(require.resolve('./department-lunch-scale-driver.cjs')));
 const ready=workers.map(()=>Promise.withResolvers());
 const results=workers.map((client,index)=>new Promise((resolve,reject)=>{
  const failed=error=>{ready[index].reject(error);reject(error);};
  client.once('error',failed);
  client.once('exit',code=>failed(new Error('Cold Lunch QR client exited ('+code+')')));
  client.on('message',message=>{
   if(message.ready)ready[index].resolve();
   else{
    client.send({acknowledged:true},error=>{if(error)failed(error);});
    if(message.error)failed(new Error(message.error));
    else resolve(message.results);
   }
  });
  client.send({origin,scans:shards[index],http:!fetchDriver},error=>{if(error)failed(error);});
 }));
 const allResults=Promise.all(results);
 try{
  await Promise.race([allResults,Promise.all(ready.map(state=>state.promise))]);
  const startAt=Date.now()+50;
  workers.forEach(client=>client.send({startAt}));
  const completed=await allResults;
  return scans.map((_,index)=>completed[index%workerCount][Math.floor(index/workerCount)]);
 }catch(error){
  workers.forEach(client=>client.kill());
  throw error;
 }
}
function stats(values){
 const a=[...values].sort((x,y)=>x-y);
 return {p50Ms:Math.round(a[Math.floor((a.length-1)*.50)]),p95Ms:Math.round(a[Math.floor((a.length-1)*.95)]),p99Ms:Math.round(a[Math.floor((a.length-1)*.99)]),maxMs:Math.round(a[a.length-1])};
}
async function main(){
 const app=express();
 const profile=process.env.ATTENDIGO_LUNCH_PROFILE==='1'?createLunchProfile(pool,stats):null;
 if(profile)app.use(profile.request);
 app.use(require('../staff-lunch-http').parseLunchJson);
 app.use(express.json());
 const {authenticateSchoolClient,requireSchoolRoles}=createAuthMiddleware(pool);
 registerStaffLunchRoutes(app,pool,{authenticateSchoolClient:profile?profile.authenticate(authenticateSchoolClient):authenticateSchoolClient,requireSchoolRoles});
 const listen=()=>new Promise((resolve,reject)=>{
  const listener=app.listen(0,'127.0.0.1',listenBacklog,()=>resolve(listener));
  listener.once('error',reject);
 });
 const close=listener=>new Promise(resolve=>{
  listener.close(resolve);
  listener.closeAllConnections();
 });
 const origin=listener=>'http://127.0.0.1:'+listener.address().port;
 const server=await listen();
 const base=origin(server);
 try{
  for(const count of departmentCounts){
   const school=randomUUID(),suffix=school.slice(0,8),deps=[],users=[],sessions=[],assignments=[],settings=[];
   await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)',[school,'SCALE_'+suffix,'Synthetic isolated scale '+count]);
   for(let i=0;i<count;i++){
    const id=randomUUID(),campus=i%2,latitude=campus?9.02:9,longitude=125;
    deps.push({id,code:'DEPT'+i,name:'Department '+i,campus,latitude,longitude,staff:[]});
   }
   await pool.query(`INSERT INTO school_departments(department_id,school_id,department_code,department_name)
    SELECT x.id,$1,x.code,x.name FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,code text,name text)`,[school,JSON.stringify(deps)]);
   function person(dept,role,name){
    const id=randomUUID(),token=createOpaqueToken();
    users.push({id,dep:dept.id,role,name});
    sessions.push({id,hash:hashToken(token)});
    return {id,token};
   }
   const principal=person(deps[0],'PRINCIPAL','principal');
   for(const [i,d] of deps.entries()){
    d.presenter=person(d,'TEACHER','presenter'+i);
    for(let j=0;j<10;j++)d.staff.push(person(d,'TEACHER','scanner'+i+'_'+j));
    assignments.push({id:randomUUID(),dep:d.id,teacher:d.presenter.id});
   }
   await pool.query(`INSERT INTO school_users(user_id,school_id,department_id,username,display_name,password_hash,role,teacher_designations)
    SELECT x.id,$1,x.dep,x.name,x.name,'synthetic-load-test-no-login',x.role,
      CASE WHEN x.role='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END
    FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,dep uuid,role text,name text)`,[school,JSON.stringify(users)]);
   await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
    SELECT x.hash,'SCHOOL',$1,x.id,NOW()+INTERVAL '20 minutes' FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,hash text)`,[school,JSON.stringify(sessions)]);
   const campuses=[];
   for(let i=0;i<2;i++){
    const created=await call(base,'/campuses',{name:'Campus '+i,latitude:i?9.02:9,longitude:125,radiusMeters:600,evidenceReference:'Synthetic verified campus record '+i,attested:true},principal.token);
    assert.equal(created.status,201,JSON.stringify(created.body));campuses.push(created.body.campusId);
   }
   for(const d of deps)settings.push({key:'staff_lunch_geo_'+d.id,point:{latitude:d.latitude,longitude:d.longitude,radiusMeters:120,campusId:campuses[d.campus]}});
   await pool.query(`INSERT INTO school_settings(school_id,setting_key,setting_value)
    SELECT $1,x.key,x.point FROM jsonb_to_recordset($2::jsonb) AS x(key text,point jsonb)`,[school,JSON.stringify(settings)]);
   await pool.query(`INSERT INTO staff_lunch_presenter_assignments(assignment_id,school_id,presenter_user_id,school_date,dtr_slot,assigned_by_user_id,department_id)
    SELECT x.id,$1,x.teacher,$2::date,'PM_IN',$3,x.dep FROM jsonb_to_recordset($4::jsonb) AS x(id uuid,dep uuid,teacher uuid)`,[school,manilaDate(),principal.id,JSON.stringify(assignments)]);
   const issued=await Promise.all(deps.map(d=>call(base,'/challenges',{slot:'PM_IN',location:position(d.latitude,d.longitude)},d.presenter.token)));
   assert.equal(issued.filter(r=>r.status===201).length,count,JSON.stringify(issued.filter(r=>r.status!==201).slice(0,5)));
   const cross=await call(base,'/redeem',{challengeId:issued[0].body.challengeId,token:issued[0].body.token,location:position(deps[1].latitude,deps[1].longitude)},deps[1].staff[0].token);
   assert.equal(cross.status,403,'Cross-campus redemption must be denied');
   const overlap=await call(base,'/redeem',{challengeId:issued[0].body.challengeId,token:issued[0].body.token,location:position(deps[2].latitude,deps[2].longitude)},deps[2].staff[0].token);
   assert.equal(overlap.status,403,'Overlapping geofence must not grant cross-department access');
   // The setup and denial checks have already opened connections to the first
   // listener. A fresh origin isolates the timed burst from those connections.
   const coldServer=await listen();
   const coldOrigin=origin(coldServer);
   let coldConnections=0;
   coldServer.on('connection',()=>{coldConnections++;});
   let peakPoolWaiters=0;
   const samplePool=setInterval(()=>{peakPoolWaiters=Math.max(peakPoolWaiters,pool.waitingCount);},10);
   const scans=deps.flatMap((d,i)=>d.staff.map(u=>({ staffId:u.id, token:u.token, challengeId:issued[i].body.challengeId,
    challengeToken:issued[i].body.token, latitude:d.latitude, longitude:d.longitude })));
   profile?.start();
   const results=await submitCold(coldOrigin,scans)
    .finally(async()=>{clearInterval(samplePool);await close(coldServer);});
   const timings=profile?.finish(results);
   assert.equal(coldConnections,results.length,'Every timed scan must use a newly accepted connection');
   const verified=results.filter(r=>r.status===201&&r.body.status==='VERIFIED').length;
   assert.equal(verified,count*10,'All valid redemptions must be verified within existing QR rules');
   const duplicates=await pool.query(`SELECT count(*)::int AS n FROM (
     SELECT staff_user_id,school_date,dtr_slot FROM staff_attendance_events WHERE school_id=$1 AND verification_status='VERIFIED'
     GROUP BY staff_user_id,school_date,dtr_slot HAVING count(*)>1) x`,[school]);
   assert.equal(duplicates.rows[0].n,0);
   const {rows:[committed]}=await pool.query(`SELECT
    (SELECT count(*)::int FROM staff_attendance_events WHERE school_id=$1 AND verification_status='VERIFIED') AS events,
    (SELECT count(*)::int FROM staff_attendance_challenge_redemptions WHERE school_id=$1) AS redemptions,
    (SELECT count(*)::int FROM staff_attendance_audit WHERE school_id=$1 AND action='LUNCH_DTR_VERIFIED') AS audits`,[school]);
   assert.deepEqual(committed,{events:count*10,redemptions:count*10,audits:count*10});
   const {rows:ledger}=await pool.query(`SELECT e.event_id,e.staff_user_id,r.challenge_id
    FROM staff_attendance_events e
    JOIN staff_attendance_challenge_redemptions r ON r.school_id=e.school_id AND r.event_id=e.event_id AND r.staff_user_id=e.staff_user_id
    JOIN staff_attendance_audit a ON a.school_id=e.school_id AND a.target_id=e.event_id AND a.actor_user_id=e.staff_user_id
      AND a.target_type='STAFF_ATTENDANCE_EVENT' AND a.action='LUNCH_DTR_VERIFIED'
    WHERE e.school_id=$1 AND e.verification_status='VERIFIED'`,[school]);
   const expected=results.map(({body},i)=>({event_id:body.eventId,staff_user_id:scans[i].staffId,challenge_id:scans[i].challengeId}));
   const recordKeys=records=>new Set(records.map(record=>JSON.stringify(record)));
   assert.deepEqual(recordKeys(ledger),recordKeys(expected),
    'The committed event, redemption, and audit must belong to each acknowledged scan');
   const started=results.map(result=>result.startedAt);
   const launchSpreadMs=Math.round(Math.max(...started)-Math.min(...started));
   const redemptionLatency=stats(results.map(x=>x.ms));
   console.log(JSON.stringify({departments:count,poolMax,listenBacklog,driver:isolatedDriver?'four-python-http-clients':sharedDriver?'shared-fetch':fetchDriver?'separate-fetch':'four-http-clients',launchSpreadMs,peakPoolWaiters,coldConnections,concurrentRedemptions:count*10,verified,committed,
    duplicateVerifiedSlots:duplicates.rows[0].n,issuanceLatency:stats(issued.map(x=>x.ms)),redemptionLatency,timings}));
   if(count===100&&maxFreshP95){
    assert.ok(redemptionLatency.p95Ms<maxFreshP95,
     `Cold Lunch QR p95 was ${redemptionLatency.p95Ms} ms. Release requires less than ${maxFreshP95} ms.`);
   }
  }
 }finally{await close(server);await pool.end();}
}
main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
