'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify,filterInput,releaseInfo,CHECKS,createSystemReliability}=require('../system-reliability');
const {createBackupEvidence,createMonitorEvidence}=require('../recovery-evidence');
test('diagnostics distinguish ordinary inactivity from repeated server failure',()=>{
 const base={requests:1,errors:1,slow:1,queuedOld:0,integrity:0,readinessFailures:0};
 assert.equal(classify(base).some(x=>x.active),false);
 assert.equal(classify({...base,requests:30,errors:5}).find(x=>x.key==='api-5xx').active,true);
 assert.equal(classify({...base,queuedOld:1}).find(x=>x.key==='cloud-retry-old').active,true);
 assert.equal(classify({...base,poolWaiting:2}).find(x=>x.key==='database-pool-wait').active,true);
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

const recoveryTime=Date.UTC(2026,11,9,10);
const recoverySteps=['Run encrypted production backup & offsite upload','Independently retrieve and verify encrypted offsite archive','Restore encrypted archive into isolated attendigo_restore_test database','Reconcile restored public records to the exported source snapshot','Verify aggregate integrity, SF2 SHA-256 checksums, and academic subject reconciliation (no PII)','Verify migration lineage on the restored copy'];
const backupRun=(id,conclusion,branch='release/production-assurance-20261209')=>({id,conclusion,head_branch:branch,head_repository:{full_name:'sajetarios/student-attendance-tracker'},event:'workflow_dispatch',status:'completed',run_attempt:1,run_started_at:new Date(recoveryTime+id*60000).toISOString()});
const completeRecovery=(id,stepNames=recoverySteps)=>({jobs:[{status:'completed',conclusion:'success',steps:stepNames.map((name,i)=>({name,conclusion:'success',started_at:new Date(recoveryTime+(id*60+i*6)*1000).toISOString(),completed_at:new Date(recoveryTime+(id*60+i*6+5)*1000).toISOString()}))}]});
const recoveryEnv={ATTENDIGO_PRIMARY_DATABASE:'supabase',RENDER_SERVICE_ID:'srv-dbq25k6k1f9s73dd36i0'};

test('backup evidence verifies the full drill and identifies a newer failed run without inferring RPO',async()=>{
 const calls=[];
 const evidence=createBackupEvidence({env:recoveryEnv,now:()=>recoveryTime+3600000,fetchImpl:async (url,opts)=>{
  assert.equal(opts.redirect,'error');
  calls.push(url);
  const data=url.includes('/workflows/')?{workflow_runs:[backupRun(6,'success','some-other-branch'),backupRun(5,'failure'),backupRun(4,'success')]}:completeRecovery(4);
  return {ok:true,json:async()=>data};
 }});
 const [a,b]=await Promise.all([evidence(),evidence()]);
 assert.equal(a,b);
 assert.equal(calls.length,2);
 assert.match(calls[1],/runs\/4\/attempts\/1\/jobs/);
 assert.equal(a.status,'REQUIRES_ATTENTION');
 assert.equal(a.incidentActive,true);
 assert.equal(a.runId,4);
 assert.equal(a.latestRunId,5);
 assert.equal(a.drillSeconds,29);
 assert.equal(a.rpo,undefined);
});

test('skipped readback, stale evidence, and unavailable sources are distinguished',async()=>{
 let now=recoveryTime+3600000;
 const getEvidence=(job,env=recoveryEnv)=>createBackupEvidence({env,now:()=>now,fetchImpl:async url=>({ok:true,json:async()=>url.includes('/workflows/')?{workflow_runs:[backupRun(4,'success')]}:job})});
 assert.equal((await getEvidence(completeRecovery(4,recoverySteps.filter((_,i)=>i!==1)))()).status,'NOT_VERIFIED');
 assert.equal((await getEvidence(completeRecovery(4))()).status,'OBSERVED');
 now+=48*3600000;
 const stale=await getEvidence(completeRecovery(4))();
 assert.equal(stale.status,'STALE');
 assert.equal(stale.incidentActive,true,'an old successful restore cannot clear an active backup alert');
 assert.equal((await getEvidence(completeRecovery(4),{...recoveryEnv,RENDER_SERVICE_ID:'srv-staging'})()).status,'NOT_CONFIGURED');
 assert.equal((await createBackupEvidence({env:recoveryEnv,fetchImpl:async()=>{throw Error('network missing');}})()).status,'UNAVAILABLE');
});

test('monitor schedule evidence catches missing runs even after a successful manual check',async()=>{
 let now=recoveryTime+4*3600000;
 const scheduled={...backupRun(1,'success','main'),event:'schedule'};
 const manual={...backupRun(239,'success','main')};
 let runs=[manual,scheduled],calls=0;
 const evidence=createMonitorEvidence({env:recoveryEnv,now:()=>now,fetchImpl:async(url,opts)=>{
  calls++;assert.match(url,/production-health-monitor/);assert.equal(opts.redirect,'error');
  return {ok:true,json:async()=>({workflow_runs:runs})};
 }});
 const [a,b]=await Promise.all([evidence(),evidence()]);
 assert.equal(a,b);assert.equal(calls,1);
 assert.equal(a.status,'OVERDUE');assert.equal(a.incidentActive,true);
 assert.equal(a.latestRunId,239);assert.equal(a.scheduledRunId,1);
 assert.equal(a.lastSuccessfulMonitor,manual.run_started_at);
 runs=[{...backupRun(240,'success','main'),event:'schedule'}];now+=6*60000;
 const recovered=await evidence();
 assert.equal(recovered.status,'OBSERVED');assert.equal(recovered.incidentActive,false);
});

test('monitor evidence preserves unknown, failed and skipped observations without inventing recovery',async()=>{
 const run={...backupRun(1,'failure','main'),event:'schedule'};
 const get=rows=>createMonitorEvidence({env:recoveryEnv,now:()=>recoveryTime+3600000,
  fetchImpl:async()=>({ok:true,json:async()=>({workflow_runs:rows})})})();
 assert.equal((await get([run])).status,'REQUIRES_ATTENTION');
 assert.equal((await get([{...run,conclusion:'skipped'}])).incidentActive,true);
 assert.equal((await get([{...run,conclusion:'success',head_repository:{full_name:'untrusted/fork'}}])).status,'OVERDUE');
 assert.equal((await get([])).incidentActive,true);
 const unavailable=await createMonitorEvidence({env:recoveryEnv,fetchImpl:async()=>{throw Error('network unavailable');}})();
 assert.equal(unavailable.status,'UNAVAILABLE');assert.equal(unavailable.incidentActive,undefined);
 assert.equal((await createMonitorEvidence({env:{}})()).status,'NOT_CONFIGURED');
});

test('only the exact authorized push recovery drill can supply backup evidence without widening monitor trust',async()=>{
 const approved={...backupRun(4,'success','ops/verify-production-recovery-20261212'),event:'push'};
 const get=run=>createBackupEvidence({env:recoveryEnv,now:()=>recoveryTime+3600000,
  fetchImpl:async url=>({ok:true,json:async()=>url.includes('/workflows/')?{workflow_runs:[run]}:completeRecovery(4)})})();
 assert.equal((await get(approved)).status,'OBSERVED');
 assert.equal((await get({...approved,head_branch:'ops/another-branch'})).status,'NOT_VERIFIED');
 assert.equal((await get({...approved,head_branch:'fix/render-login-landing'})).status,'NOT_VERIFIED');
 assert.equal((await get({...approved,event:'pull_request'})).status,'NOT_VERIFIED');
 assert.equal((await get({...approved,head_repository:{full_name:'untrusted/fork'}})).status,'NOT_VERIFIED');
 const monitor=await createMonitorEvidence({env:recoveryEnv,now:()=>recoveryTime+3600000,
  fetchImpl:async()=>({ok:true,json:async()=>({workflow_runs:[approved,{...approved,head_branch:'main'}]})})})();
 assert.equal(monitor.status,'OVERDUE');assert.equal(monitor.lastScheduledAt,null);
});
