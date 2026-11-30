'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const { spawnSync, execFileSync } = require('node:child_process');
const express = require('express');
const { createAsyncApp } = require('../async-app');
const { createApplication } = require('../server');
const { startStandaloneWorker } = require('../sms-worker');
const { resolveMigrationPoolOptions } = require('../scripts/db-migrate');
const { main: startScript } = require('../scripts/attendigo-start');

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const pause = () => new Promise(resolve => setImmediate(resolve));
function fakePool(query) {
  return { ended:0, calls:[], async query(sql,args) { this.calls.push(sql); return query ? query(sql,args) : {rows:[],rowCount:0}; }, async end() {this.ended++;} };
}
const dependencies = () => ({ migrate:async()=>({applied:[],total:105}),preflight:async()=>({status:'not_configured'}),startSmsWorker:()=>({stop:async()=>{}}),startParentPushWorker:()=>null });
async function bind() { const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');return server; }
const closeServer = server => new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
function environment(t, values) {
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  t.after(()=>{for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
}

test('server, entrypoint and standalone SMS imports do not start a pool, listener or worker', () => {
  const result=spawnSync(process.execPath,['-e',"require('./server');require('./scripts/attendigo-start');require('./sms-worker');console.log('import-only')"],{
    cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:5000,env:{...process.env,ATTENDIGO_PRIMARY_DATABASE:'invalid',DATABASE_URL:'postgres://private.invalid/do-not-connect'}
  });
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'import-only');
});

test('async adapter forwards middleware, route, and error-handler rejections without changing app getters', async t => {
  const app=createAsyncApp(express);app.set('fixture','retained');assert.equal(app.get('fixture'),'retained');
  app.get('/route',[(req,res,next)=>next(),async()=>{throw new Error('route failed');}]);
  app.use('/middleware',async()=>{throw new Error('middleware failed');});
  app.get('/empty',async()=>Promise.reject());
  app.use(async(error,req,res,next)=>{if(req.path==='/route')throw new Error('error handler failed');next(error);});
  app.use((error,req,res,next)=>res.status(500).json({error:error.message}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>closeServer(server));
  for(const [route,message] of [['route','error handler failed'],['middleware','middleware failed'],['empty','Asynchronous request failed.']]){
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/'+route,{signal:AbortSignal.timeout(2000)});
    assert.equal(response.status,500);assert.deepEqual(await response.json(),{error:message});
  }
});

test('actual application returns safe HTTP failures for checkout errors, invalid JSON and unhealthy database', async t => {
  const user={session_id:'11111111-1111-4111-8111-111111111111',school_id:'22222222-2222-4222-8222-222222222222',user_id:'33333333-3333-4333-8333-333333333333',role:'SCHOOL_ADMIN',school_code:'SYNTHETIC',school_name:'Synthetic school',teacher_designations:[],must_change_password:false};
  const pool=fakePool(async sql=>{
    if(typeof sql==='object')throw Object.assign(new Error('private-db-password-in-message'),{code:'08006'});
    if(sql.includes('FROM user_sessions us'))return {rowCount:1,rows:[user]};
    return {rowCount:1,rows:[]};
  });
  pool.connect=async()=>{throw Object.assign(new Error('postgres://private-secret@example.invalid'),{code:'53300'});};
  const runtime=createApplication({pool});const server=runtime.app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await closeServer(server);await runtime.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const response=await fetch(base+'/api/enrollments/44444444-4444-4444-8444-444444444444/programs',{method:'POST',signal:AbortSignal.timeout(2000),headers:{Authorization:'Bearer synthetic', 'Content-Type':'application/json'},body:JSON.stringify({programTypeId:'55555555-5555-4555-8555-555555555555',startDate:'2026-11-01'})});
  assert.equal(response.status,500);assert.deepEqual(await response.json(),{error:'Request could not be completed.'});
  const invalid=await fetch(base+'/api/auth/school/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"broken":'});
  assert.equal(invalid.status,400);assert.deepEqual(await invalid.json(),{error:'Invalid JSON request body.'});
  for(const endpoint of ['/health','/api/health']){
    const health=await fetch(base+endpoint);assert.equal(health.status,503);const body=await health.text();assert.match(body,/unavailable/);assert.doesNotMatch(body,/private|password/);
  }
  assert.equal(pool.ended,0,'injected pool remains caller-owned');
});

test('unknown primary mode is refused, and startup wrapper explicitly awaits the server', async t => {
  environment(t,{ATTENDIGO_PRIMARY_DATABASE:'unknown'});
  assert.throws(()=>createApplication({pool:fakePool()}),/Unknown Attendigo primary/);
  let called=false;
  await assert.rejects(startScript({startApplication:async()=>{called=true;}}),/Unknown Attendigo primary/);assert.equal(called,false);
  process.env.ATTENDIGO_PRIMARY_DATABASE='render';
  const pending=deferred();const result=startScript({startApplication:async options=>{assert.equal(options.handleSignals,true);called=true;return pending.promise;}});
  let finished=false;result.then(()=>{finished=true;});await pause();assert.equal(called,true);assert.equal(finished,false);
  pending.resolve('started');assert.equal(await result,'started');
});

test('invalid port and TLS configuration fail before migrations, listeners or workers', async () => {
  for(const options of [{port:-1},{httpsPort:'invalid'},{tls:{cert:'invalid cert',key:'invalid key'}},{certPath:path.join(os.tmpdir(),'attendigo-no-such-cert'),keyPath:path.join(os.tmpdir(),'attendigo-no-such-key')}]){
    let migrated=false,started=false;const pool=fakePool();
    const runtime=createApplication({pool,closePool:true,port:0,httpsPort:0,...options,dependencies:{migrate:async()=>{migrated=true;},startSmsWorker:()=>{started=true;}}});
    await assert.rejects(runtime.start());assert.equal(pool.ended,1);assert.equal(migrated,false);assert.equal(started,false);assert.equal(runtime.listeners.length,0);
  }
});

test('HTTPS bind failure closes the HTTP listener and pool without launching workers', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-runtime-tls-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost'],{stdio:'pipe'});
  const occupied=await bind();t.after(()=>closeServer(occupied));
  const pool=fakePool();let workerStarted=false;
  const runtime=createApplication({pool,closePool:true,port:0,httpsPort:occupied.address().port,host:'127.0.0.1',certPath:cert,keyPath:key,dependencies:{...dependencies(),startSmsWorker:()=>{workerStarted=true;}}});
  await assert.rejects(runtime.start(),error=>error.code==='EADDRINUSE');
  assert.equal(pool.ended,1);assert.equal(workerStarted,false);assert.ok(runtime.listeners.every(server=>!server.listening));
  const successful=createApplication({pool:fakePool(),closePool:true,port:0,httpsPort:0,host:'127.0.0.1',certPath:cert,keyPath:key,dependencies:dependencies()});
  await successful.start();t.after(()=>successful.close());
  const status=await new Promise((resolve,reject)=>{
    const req=https.get({host:'127.0.0.1',port:successful.listeners[1].address().port,path:'/api/health',ca:require('node:fs').readFileSync(cert),servername:'localhost'},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));});req.once('error',reject);
  });
  assert.equal(status,200);
});

test('startup worker failure drains already started workers before closing the pool', async () => {
  const release=deferred(),stopStarted=deferred();const pool=fakePool();
  const runtime=createApplication({pool,closePool:true,port:0,host:'127.0.0.1',dependencies:{...dependencies(),startSmsWorker:()=>({stop:async()=>{stopStarted.resolve();await release.promise;}}),startParentPushWorker:()=>{throw new Error('synthetic startup worker failure');}}});
  const starting=runtime.start();const rejected=assert.rejects(starting,/synthetic startup worker failure/);
  await stopStarted.promise;assert.equal(pool.ended,0);release.resolve();await rejected;
  assert.equal(pool.ended,1);assert.ok(runtime.listeners.every(server=>!server.listening));
});

test('shutdown cancels startup during migration without opening a later listener', async () => {
  const entered=deferred(),release=deferred(),pool=fakePool();
  const runtime=createApplication({pool,closePool:true,port:0,dependencies:{migrate:async()=>{entered.resolve();await release.promise;return {applied:[],total:105};}}});
  const starting=runtime.start();const rejected=assert.rejects(starting,/cancelled/);await entered.promise;
  const closing=runtime.close();assert.equal(pool.ended,0);release.resolve();await closing;await rejected;
  assert.equal(pool.ended,1);assert.equal(runtime.listeners.length,0);
});

test('graceful shutdown drains HTTP requests and is idempotent; maintenance starts no workers', async t => {
  environment(t,{ATTENDIGO_MIGRATION_MODE:'read_only'});
  const reached=deferred(),release=deferred();let workerStarts=0;
  const pool=fakePool(async sql=>{if(typeof sql==='object'){reached.resolve();await release.promise;}return {rows:[],rowCount:0};});
  const runtime=createApplication({pool,closePool:true,port:0,host:'127.0.0.1',dependencies:{...dependencies(),startSmsWorker:()=>{workerStarts++;}}});
  await runtime.start();const base='http://127.0.0.1:'+runtime.listeners[0].address().port;
  const blocked=await fetch(base+'/api/auth/me');assert.equal(blocked.status,503);assert.equal((await blocked.json()).code,'DATABASE_MAINTENANCE');
  const pending=fetch(base+'/api/health');await reached.promise;
  const closing=runtime.close();assert.equal(runtime.close(),closing);await pause();assert.equal(pool.ended,0);
  release.resolve();assert.equal((await pending).status,200);await closing;
  assert.equal(pool.ended,1);assert.equal(workerStarts,0);assert.ok(runtime.listeners.every(server=>!server.listening));
});

test('shutdown waits for an in-flight startup probe before ending its pool', async () => {
  const entered=deferred(),release=deferred(),pool=fakePool();
  const runtime=createApplication({pool,closePool:true,port:0,host:'127.0.0.1',dependencies:{...dependencies(),preflight:async()=>{entered.resolve();await release.promise;}}});
  await runtime.start();await entered.promise;const closing=runtime.close();await pause();assert.equal(pool.ended,0);
  release.resolve();await closing;assert.equal(pool.ended,1);
});

test('standalone SMS refuses missing or invalid Supabase primary rather than using legacy DATABASE_URL', async () => {
  for(const env of [
    {ATTENDIGO_PRIMARY_DATABASE:'supabase',DATABASE_URL:'postgres://legacy.invalid/stale'},
    {ATTENDIGO_PRIMARY_DATABASE:'supabase',SUPABASE_DATABASE_URL:'postgres://wrong.invalid/postgres',DATABASE_URL:'postgres://legacy.invalid/stale'},
    {ATTENDIGO_PRIMARY_DATABASE:'unknown',DATABASE_URL:'postgres://legacy.invalid/stale'}
  ]) await assert.rejects(startStandaloneWorker({env}),/SUPABASE_DATABASE_URL|approved Attendigo|Unknown Attendigo/);
});

test('standalone SMS passes verified Supabase TLS settings into its owned pool', async () => {
  let actual,stopped=0;
  class FakePool extends EventEmitter {constructor(config){super();actual=config;this.ended=0;}async query(sql){assert.equal(sql,'SELECT 1');}async end(){this.ended++;}}
  const env={ATTENDIGO_PRIMARY_DATABASE:'supabase',SUPABASE_DATABASE_URL:'postgres://synthetic:synthetic@db.phnsdwinavsvhfuwltkw.supabase.co:5432/postgres?sslmode=require',DATABASE_URL:'postgres://legacy.invalid/stale'};
  const ca='-----BEGIN CERTIFICATE-----\nSynthetic test CA bytes\n-----END CERTIFICATE-----';
  const runtime=await startStandaloneWorker({env,PoolClass:FakePool,keepAlive:false,resolvePoolOptions:environment=>resolveMigrationPoolOptions(environment,async()=>ca),startWorker:()=>({stop:async()=>{stopped++;}})});
  assert.match(actual.connectionString,/db\.phnsdwinavsvhfuwltkw\.supabase\.co/);assert.doesNotMatch(actual.connectionString,/legacy|sslmode/);assert.equal(actual.ssl.ca,ca);assert.equal(actual.ssl.rejectUnauthorized,true);assert.equal(actual.max,4);
  await runtime.stop();assert.equal(stopped,1);assert.equal(runtime.pool.ended,1);
});

test('standalone SMS cleans up failed readiness/startup and drains a running delivery before its pool', async () => {
  const unavailable=fakePool(async()=>{throw new Error('synthetic unavailable');});
  await assert.rejects(startStandaloneWorker({pool:unavailable,closePool:true,keepAlive:false}),/synthetic unavailable/);assert.equal(unavailable.ended,1);
  const startup=fakePool();await assert.rejects(startStandaloneWorker({pool:startup,closePool:true,keepAlive:false,startWorker:()=>{throw new Error('synthetic worker creation');}}),/synthetic worker creation/);assert.equal(startup.ended,1);
  const release=deferred(),entered=deferred(),pool=fakePool();
  const runtime=await startStandaloneWorker({pool,closePool:true,keepAlive:false,startWorker:()=>({stop:async()=>{entered.resolve();await release.promise;}})});
  const stopping=runtime.stop();assert.equal(runtime.stop(),stopping);await entered.promise;assert.equal(pool.ended,0);release.resolve();await stopping;assert.equal(pool.ended,1);
});
