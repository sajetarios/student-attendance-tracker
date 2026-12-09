'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify,filterInput,releaseInfo,CHECKS,createSystemReliability}=require('../system-reliability');
test('diagnostics distinguish ordinary inactivity from repeated server failure',()=>{
 const base={requests:1,errors:1,slow:1,queuedOld:0,integrity:0,readinessFailures:0};
 assert.equal(classify(base).some(x=>x.active),false);
 assert.equal(classify({...base,requests:30,errors:5}).find(x=>x.key==='api-5xx').active,true);
 assert.equal(classify({...base,queuedOld:1}).find(x=>x.key==='cloud-retry-old').active,true);
});
test('filters reject untrusted values; backup status never assumes a successful backup',()=>{
 assert.equal(filterInput({severity:"HIGH' OR 1=1"}),null);
 assert.equal(filterInput({from:'2026-02-30'}),null);
 assert.ok(filterInput({status:'ACKNOWLEDGED',from:'2026-11-01'}));
 assert.equal(releaseInfo({ATTENDIGO_PRIMARY_DATABASE:'supabase',ATTENDIGO_BACKUP_KEY_BASE64:'configured',ATTENDIGO_BACKUP_SIGNED_PUT_URL:'configured'}).backup.status,'NOT_VERIFIED');
 assert.equal(releaseInfo({}).backup.lastSuccessfulBackup,null);
 assert.ok(CHECKS.every(([,sql])=>/^SELECT/.test(sql)&&!/UPDATE|DELETE|INSERT/i.test(sql)));
});
test('both operational administration routes are protected; client readiness writes are authenticated',()=>{
 const routes=[];const app={get:(...a)=>routes.push(a),patch:(...a)=>routes.push(a),post:(...a)=>routes.push(a)};
 const auth=()=>{},admin=()=>{},school=()=>{};
 createSystemReliability({}).register(app,{authenticatePlatform:auth,requirePlatformAdmin:admin,authenticateSchoolClient:school});
 assert.equal(routes.length,3);
 assert.deepEqual(routes[0].slice(1,3),[auth,admin]);assert.deepEqual(routes[1].slice(1,3),[auth,admin]);assert.equal(routes[2][1],school);
});
test('concurrent failed sampling shares one diagnostic attempt and returns no healthy result',async()=>{
 let calls=0;const svc=createSystemReliability({connect:async()=>{calls++;throw Error('secret');}},{logger:{warn:()=>{}}});
 const a=svc.run(),b=svc.run();assert.equal(a,b);assert.equal(await a,null);assert.equal(calls,1);
});

test('history retains actual timestamps and bounds older observations without fabricating missing values',()=>{
 const {mergeObservationHistory}=require('../system-reliability');
 const t=Date.UTC(2026,10,30,8),application={averageApiMs:null,dbLatencyMs:8,requests:0,errors:0};
 const first={application};
 const points=mergeObservationHistory({checked_at:new Date(t-300000).toISOString(),report:first},first,t);
 assert.equal(points.length,2);
 assert.equal(points[0].values.averageApiMs,null);
 assert.equal(points[1].values.dbLatencyMs,8);
 let history=[];
 for(let i=0;i<35*24*12;i++){
  const at=t-(35*24*12-i)*300000;
  history=mergeObservationHistory({checked_at:new Date(at-300000).toISOString(),report:{application,history}},first,at);
 }
 assert.ok(history.length<=1050);
 assert.ok(history.every(p=>p.t>=t-300000-30*86400000));
 assert.ok(history.every(p=>p.values.requests===0&&p.values.averageApiMs===null));
});
test('provider metrics remain explicitly unconfigured without credentials',async()=>{
 const routes=[]; const app={get:(...a)=>routes.push(a),patch:()=>{},post:()=>{}};
 const pool={query:async()=>({rows:[]})};
 const svc=createSystemReliability(pool,{env:{},logger:{warn:()=>{}}});
 svc.register(app,{authenticatePlatform:()=>{},requirePlatformAdmin:()=>{},authenticateSchoolClient:()=>{}});
 let data;await routes[0][3]({query:{}},{json:v=>{data=v;},status:()=>({json:()=>{}})});
 assert.equal(data.infrastructure.status,'NOT_CONFIGURED');
 assert.equal(data.stale,true);
});

test('bounded latency observations never invent a percentile for empty or overflow samples',()=>{
 const {latencyBucket,latencyPercentile,LATENCY_BUCKETS}=require('../system-reliability');
 const counts=Array(LATENCY_BUCKETS.length+1).fill(0);
 assert.equal(latencyPercentile(counts,.95),null);
 for(const ms of [...Array(95).fill(499),...Array(5).fill(20000)])counts[latencyBucket(ms)]++;
 assert.equal(latencyPercentile(counts,.50),500);
 assert.equal(latencyPercentile(counts,.95),500);
 assert.equal(latencyPercentile(counts,.99),null);
 assert.equal(counts.at(-1),5);
});
