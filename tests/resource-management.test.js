'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerResources,storage,valid}=require('../resource-management');
const {resourceSummary}=require('../public/platform-resources');
const {snapshotReads}=require('../snapshot-reads');
const {createDatabaseBatchQueue}=require('../database-batch-queue');
const settings={budget:1500,dbCost:500,webCost:500,r2Cost:125,dbLimit:2,r2Limit:10,webLimit:500};
test('missing readings are unknown and alert levels are inclusive',()=>{
 const data={provider:'Supabase',db:{gb:1},web:{mb:450},r2:{},schools:[{price:500,learners:1},{price:null,learners:2}]};
 const result=resourceSummary(data,settings);
 assert.deepEqual(result.meters.map(m=>m.level),[75,50,90,0]);
 assert.equal(result.schools[0].margin,125);
 assert.equal(result.schools[1].margin,null);
 assert.equal(result.meters[3].pct,null);
 assert.equal(resourceSummary(data,{...settings,dbCost:null}).total,null);
 assert.equal(valid(settings),true);
 for(const bad of [{budget:0},{r2Limit:-1},{webCost:'5'},{dbCost:Infinity},{extra:1}])assert.equal(valid({...settings,...bad}),false);
});
test('cloud metrics require a recent observation and never relay credentials or provider errors',async()=>{
 const env={ATTENDIGO_CF_ACCOUNT_ID:'a',ATTENDIGO_CF_ANALYTICS_TOKEN:'token',ATTENDIGO_CF_R2_BUCKET:'bucket'};
 assert.deepEqual(await storage(env,async()=>{throw Error('token');}),{status:'Unavailable'});
 const mock=datetime=>async()=>({ok:true,json:async()=>({data:{viewer:{accounts:[{r2StorageAdaptiveGroups:[{dimensions:{datetime},max:{payloadSize:1e9,metadataSize:0}}]}]}}})});
 assert.equal((await storage(env,mock(new Date().toISOString()))).gb,1);
 assert.equal((await storage(env,mock('2020-01-01'))).status,'Unavailable');
});
test('both resource endpoints use platform guards and reject stale or invalid updates',async()=>{
 const guard=[()=>{},()=>{}],routes={};
 let mode='ok';
 const pool={options:{max:4},totalCount:2,idleCount:1,waitingCount:0,async query(sql,args){
  if(mode==='fail')throw Error('private');
  if(sql.includes('INSERT')){assert.equal(args[2],'admin');return {rowCount:mode==='ok'?1:0,rows:[{revision:1}]};}
  return {rows:sql.includes('pg_database_size')?[{gb:1}]:[]};
 }};
 registerResources({get:(...r)=>routes.get=r,put:(...r)=>routes.put=r},pool,{authenticatePlatform:guard[0],requirePlatformAdmin:guard[1]});
 for(const r of Object.values(routes))assert.deepEqual(r.slice(1,3),guard);
 async function request(method,body){
  const res={code:200,status(n){this.code=n;return this;},set(k,v){assert.equal(v,'no-store');},json(data){this.data=data;}};
  await routes[method].at(-1)({auth:{userId:'admin'},query:{},body},res);
  return res;
 }
 const body={revision:0,settings};
 assert.equal((await request('get')).data.connections.busy,1);
 assert.equal((await request('put',body)).data.revision,1);
 assert.equal((await request('put',{})).code,400);
 mode='conflict';assert.equal((await request('put',body)).code,409);
 mode='fail';assert.equal((await request('get')).code,503);
 assert.equal((await request('put',body)).code,503);
});
test('snapshot sharing isolates SQL, tenant and mutable rows, with no settled reuse',async()=>{
 let calls=0;
 const read=snapshotReads({query:async()=>({rows:[{n:++calls}]})});
 const [a,b]=await Promise.all([read('roster',['a']),read('roster',['a']),read('roster',['b']),read('schedule',['a'])]);
 a.rows[0].n=8;
 assert.equal(b.rows[0].n,1);assert.equal(calls,3);
 await read('roster',['a']);assert.equal(calls,4);
});
test('overflow admission is bounded and never re-executes a completed batch',async()=>{
 const seen=[];
 const run=createDatabaseBatchQueue({pool:{options:{max:1}},batchSize:1,maxQueued:1,overflowWaiters:1,delayMs:0,
  groupKey:()=>0,memberKey:x=>x,unavailable:()=>null,execute:async xs=>{seen.push(...xs);return xs;}});
 assert.deepEqual(await Promise.all([run(1),run(2),run(3)]),[1,2,null]);
 assert.deepEqual(seen,[1,2]);
});
