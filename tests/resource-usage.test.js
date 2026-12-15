'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {createUsageMeter,combineUsage,classifyModule}=require('../resource-usage');
const {defaults,valid,registerResources}=require('../resource-management');
const {bandwidth,cacheSavings,exchange}=require('../resource-providers');
const {resourceSummary,trafficSeries,onboardingScenario,optimizationTips}=require('../public/platform-resources');
const hour=3600000,month=Date.UTC(2026,11,1),now=month+15.5*24*hour;

test('provider hours replace app samples, missing services stay unknown and Manila days cross UTC',()=>{
 const row={render:[{hour_end:new Date(month+hour),production_mb:40,staging_mb:80}],
  hours:[{bucket:month,first:month,sent:10000000,db:9000},{bucket:month+hour,first:month+hour,sent:2000000,db:1000}]};
 const {usage,history}=combineUsage(row,[],month+1.5*hour);
 assert.equal(usage.production,42);assert.equal(usage.todayMB,42);assert.equal(usage.local,12);
 assert.equal(usage.staging,80);assert.equal(usage.preview,null);assert.ok(Math.abs(usage.db-0.01)<1e-10);
 assert.deepEqual(history[0],[month,40,0.009,80]);
 const daily=trafficSeries(history,month+16*hour,7);
 assert.equal(daily.at(-2).web,42);assert.equal(daily.at(-1).web,null);
 assert.equal(trafficSeries(history,month+2*hour,1).length,24);
 const reset=combineUsage(row,[],Date.UTC(2027,0,1)).usage;
 assert.equal(reset.production,null);
});

test('only production and DB traffic are extrapolated, school shares reconcile and FX fails closed',()=>{
 const usage={month,observedFrom:month,dbFrom:month,production:4000,staging:1000,db:4000,todayMB:150};
 const data={usage,at:now,provider:'Supabase',r2:{gb:10},web:{mb:50,host:'Render'},schools:[
  {learners:3,bytes:0,price:20},{learners:1,bytes:300,price:null}]};
 const s={...defaults,dbCost:100,fx:60,transferRate:0.1};
 assert.ok(valid(s));assert.ok(!valid({...s,transferRate:-1}));assert.ok(!valid({...s,fx:0}));
 assert.ok(!valid({...s,dayLimit:'90'}));assert.ok(!valid({...s,unknown:9}));
 const result=resourceSummary(data,s);
 assert.equal(result.projected,9);assert.equal(result.dbExtra,18);assert.equal(result.renderExtra,36);
 assert.equal(result.total,154);assert.equal(result.meters.at(-1).level,90);
 assert.equal(result.schools[0].cost,91.5);assert.equal(result.schools[0].margin,-71.5);
 assert.equal(result.schools[1].margin,null);assert.equal(result.schools[1].cost,62.5);
 assert.equal(resourceSummary(data,{...s,fx:null}).total,null);
 assert.equal(resourceSummary({...data,usage:null},s).total,null);
 assert.equal(resourceSummary({...data,at:month+100},s).projected,null);
 assert.equal(resourceSummary({...data,exchangeRate:{rate:60}},{...s,fx:null}).total,154);
});

test('only byte counts and authenticated school scope survive sampling and retry across hour boundary',async()=>{
 const pool=new EventEmitter(),stream=new EventEmitter(),schoolId=randomUUID();
 let time=month+hour-1,attempt=0,attempted;
 const meter=createUsageMeter(pool,()=>time);
 pool.emit('connect',{connection:{stream}});
 stream.emit('data',Buffer.from('sensitive'));
 const res=new EventEmitter();
 Object.assign(res,{write(){return true;},end(){this.emit('finish');}});
 meter.middleware({method:'GET',auth:{schoolId},url:'sensitive'},res,()=>{});
 assert.ok(res.write('₱'));res.end(Buffer.alloc(3));
 time+=2;stream.emit('data',Buffer.alloc(9));
 assert.equal(meter.snapshot().length,2);
 pool.query=async(sql,params)=>{
  if(!params)return;
  const list=JSON.parse(params[0]);
  assert.equal(params[0].includes('sensitive'),false);
  assert.deepEqual(list[0].schools,{[schoolId]:6});assert.deepEqual(list[0].modules,{assets:6});assert.equal(list[0].db,9);
  assert.equal(Date.parse(list[0].end_at),month+hour-1);
  if(++attempt===1){attempted=list[0].id;throw Error('uncertain');}
  assert.equal(attempted,list[0].id);
 };
 await meter.flush();assert.equal(meter.snapshot().length,3);
 await meter.flush();assert.equal(meter.snapshot().length,1);
 assert.equal(attempt,2);
});

test('provider responses cannot inject totals, secrets, or stale exchange rates',async()=>{
 const reply=v=>async()=>({ok:true,json:async()=>v});
 const env={ATTENDIGO_RENDER_READ_TOKEN:'private',RENDER_SERVICE_ID:'srv-abc',ATTENDIGO_CF_ZONE_ID:'z',ATTENDIGO_CF_ANALYTICS_TOKEN:'private'};
 const reading={timestamp:new Date(now-hour).toISOString(),value:42};
 assert.deepEqual(await bandwidth(env,reply([{unit:'mb',values:[reading,{...reading,value:-1}]}]),now),
  [{hour_end:reading.timestamp,production_mb:42}]);
 assert.deepEqual(await bandwidth(env,reply([{unit:'bytes',values:[reading]}]),now),[]);
 const sum={bytes:200,cachedBytes:150,requests:4,cachedRequests:3,secret:'private'};
 const source=reply({data:{viewer:{zones:[{httpRequests1dGroups:[{sum}]}]}}});
 const result=await cacheSavings(env,source,now);
 assert.equal(result.cachedBytes,150);assert.ok(!JSON.stringify(result).includes('private'));
 sum.cachedBytes=300;assert.equal((await cacheSavings(env,source,now)).status,'Unavailable');
 const rate={base:'USD',quote:'PHP',date:'2026-12-15',rate:62};
 assert.equal((await exchange(reply(rate),now)).rate,62);
 assert.equal(await exchange(reply(rate),now+10*24*hour),null);
});

test('legacy budget-only setups preview free plans and preserve the saved budget, summaries omit school data',async()=>{
 let get;
 const pool={options:{max:4},idleCount:0,totalCount:1,waitingCount:0,async query(sql){
  if(sql.includes('SELECT settings'))return {rows:[{revision:3,settings:{budget:1100,webCost:null,dbCost:null,r2Cost:null}}]};
  if(sql.includes('pg_database_size'))return {rows:[{gb:.1}]};
  if(sql.includes('FROM schools s'))throw Error('should not read schools');
  return {rows:[{schools:{private:125}}]};
 }};
 registerResources({get(...r){get=r.at(-1);},put(){}},pool,{});
 const res={set(){},json(x){this.data=x;}};
 await get({query:{summary:'1'}},res);
 assert.equal(res.data.starter,true);assert.equal(res.data.settings.budget,1100);
 assert.equal(res.data.settings.webCost,0);assert.equal(res.data.schools,null);
 assert.equal(res.data.history,null);assert.equal(JSON.stringify(res.data).includes('private'),false);
});

test('module telemetry exposes fixed aggregate categories, never paths or arbitrary keys',()=>{
 assert.equal(classifyModule('/api/class-qr/sessions/private-student-id?token=secret'),'classAttendance');
 assert.equal(classifyModule('/api/platform/resources'),'platform');
 assert.equal(classifyModule('/api/private/sensitive'),'otherApi');
 const model=combineUsage({modules:{classAttendance:42,private:99}},[{id:'x',start:month,end:month+1,sent:3,db:0,schools:{},modules:{classAttendance:3}}],now);
 assert.deepEqual({...model.byModule},{classAttendance:45});
});
test('onboarding uses incremental threshold charges and never assumes missing provider observations are free',()=>{
 const s={...defaults,dbCost:100,fx:60,transferRate:0.1};
 const data={usage:{month,observedFrom:month,dbFrom:month,production:4000,staging:1000,db:4000,todayMB:150},at:now,provider:'Supabase',r2:{gb:10},web:{mb:50,host:'Render'},schools:[{learners:1000,bytes:200,price:500}]};
 const model=resourceSummary(data,s);
 assert.equal(model.total,154);
 assert.equal(model.schools[0].costPerStudent,.154);
 const scenario=onboardingScenario(data,s,model,1000,500,0);
 assert.equal(scenario.incremental,129);
 assert.equal(scenario.newTotal,283);
 assert.equal(scenario.contribution,371);
 assert.equal(scenario.portfolioMargin,717);
 assert.equal(onboardingScenario({...data,r2:null},s,model,1000,500,0).incremental,null);
 assert.ok(optimizationTips(model,{connections:{waiting:2}}).some(t=>t.includes('waiting')));
});
