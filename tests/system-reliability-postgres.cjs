'use strict';
// Isolated CI database only: refuse any remote or production target.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {EventEmitter}=require('node:events');
const {createSystemReliability}=require('../system-reliability');
const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.CI,'true');
assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
assert.equal(url.pathname,'/school_attendance_test');
const pool=new Pool({connectionString:url.toString()});
async function main(){
 const suffix=Date.now().toString(36);
 const school=(await pool.query("INSERT INTO schools(school_code,school_name) VALUES($1,'Synthetic Reliability School') RETURNING school_id",['REL-'+suffix])).rows[0].school_id;
 const platform=(await pool.query("INSERT INTO platform_users(username,display_name,password_hash) VALUES($1,'Synthetic Platform Admin','not-a-real-password-hash') RETURNING user_id",['rel-'+suffix])).rows[0].user_id;
 for(const [i,outcome] of ['ACCEPTED','REVIEW_REQUIRED','REJECTED'].entries())await pool.query("INSERT INTO offline_sync_receipts(school_id,operation_id,actor_type,actor_id,operation_type,payload_sha256,outcome) VALUES($1,$2,'STUDENT','synthetic','STUDENT_OFFLINE_QR',$3,$4)",[school,'reliability-'+suffix+'-'+i,'a'.repeat(64),outcome]);
 const routes={};const app={get:(p,...h)=>routes[p]=h,patch:(p,...h)=>routes[p]=h,post:(p,...h)=>routes[p]=h};
 const guard=()=>{};
 const svc=createSystemReliability(pool,{logger:{warn:()=>{}}});
 svc.register(app,{authenticatePlatform:guard,requirePlatformAdmin:guard,authenticateSchoolClient:guard});
 const response=()=>({statusCode:200,body:null,status(c){this.statusCode=c;return this;},json(b){this.body=b;return this;},sendStatus(c){this.statusCode=c;return this;}});
 const report=routes['/api/offline/readiness-diagnostic'].at(-1);
 const request={auth:{type:'STUDENT',role:'STUDENT',schoolId:school,studentAccountId:'synthetic'},body:{status:'READY',schoolId:'untrusted'}};
 const first=response();await report(request,first);assert.equal(first.statusCode,204);
 const dup=response();await report(request,dup);assert.equal(dup.statusCode,204);
 assert.equal(Number((await pool.query("SELECT sum(reports)::int n FROM system_reliability_readiness WHERE school_id=$1",[school])).rows[0].n),1);
 const denied=response();await report({...request,body:{status:'UNTRUSTED'}},denied);assert.equal(denied.statusCode,400);
 function traffic(code){
  for(let i=0;i<12;i++){
   const res=new EventEmitter();res.statusCode=code;svc.middleware({path:'/api/synthetic'},res,()=>{});res.emit('finish');
  }
 }
 traffic(503);const sample=await svc.run();assert.ok(sample,'First sample must complete with actual PostgreSQL queries');assert.equal(sample.application.dbAvailable,true);
 assert.ok(sample.sync.receipts.some(x=>x.outcome==='ACCEPTED'));
 assert.equal(sample.application.poolLimit,pool.options.max);
 assert.equal(sample.application.poolWaiting,0);
 assert.ok(sample.application.poolBusy<=sample.application.poolLimit);
 assert.ok(sample.application.poolUtilizationPercent>=0&&sample.application.poolUtilizationPercent<=100);
 assert.equal((await pool.query("SELECT 1 FROM system_reliability_incidents WHERE incident_key='api-5xx'")).rowCount,0);
 traffic(503);assert.ok(await svc.run());
 const inc=await pool.query("SELECT status,observations FROM system_reliability_incidents WHERE incident_key='api-5xx'");
 assert.equal(inc.rows[0].status,'OPEN');
 const notifications=()=>pool.query("SELECT count(*)::int n FROM user_notifications WHERE recipient_id=$1 AND recipient_kind='PLATFORM' AND event_key LIKE 'reliability:api-5xx:%'",[platform]);
 assert.equal((await notifications()).rows[0].n,1);
 traffic(503);assert.ok(await svc.run());assert.equal((await notifications()).rows[0].n,1);
 const patch=routes['/api/platform/reliability/incidents/:key'].at(-1),ack=response();
 await patch({params:{key:'api-5xx'},body:{status:'ACKNOWLEDGED'},auth:{userId:platform}},ack);
 assert.equal(ack.body.status,'ACKNOWLEDGED');
 traffic(200);assert.ok(await svc.run());
 const cleared=(await pool.query("SELECT status,history FROM system_reliability_incidents WHERE incident_key='api-5xx'")).rows[0];
 assert.equal(cleared.status,'RESOLVED');assert.ok(cleared.history.some(h=>h.action==='CONDITION_CLEARED'));
 const steps=['Run encrypted production backup & offsite upload','Independently retrieve and verify encrypted offsite archive',
  'Restore encrypted archive into isolated attendigo_restore_test database','Reconcile restored public records to the exported source snapshot','Verify aggregate integrity, SF2 SHA-256 checksums, and academic subject reconciliation (no PII)',
  'Verify migration lineage on the restored copy'];
 const observed=Date.now(); let current=observed,conclusion='failure';
 const provider=createSystemReliability(pool,{now:()=>current,env:{ATTENDIGO_PRIMARY_DATABASE:'supabase',RENDER_SERVICE_ID:'srv-dbq25k6k1f9s73dd36i0'},fetchBackupEvidence:async url=>{
  if(conclusion==='unavailable')throw Error('simulated provider outage');
  const run={id:100,run_attempt:1,head_branch:'main',head_repository:{full_name:'sajetarios/student-attendance-tracker'},event:'schedule',status:'completed',conclusion,run_started_at:new Date(observed-60000).toISOString()};
  const job={status:'completed',conclusion:'success',steps:steps.map((name,i)=>({name,conclusion:'success',started_at:new Date(observed-50000+i*2000).toISOString(),completed_at:new Date(observed-49000+i*2000).toISOString()}))};
  return {ok:true,json:async()=>url.includes('/workflows/')?{workflow_runs:[run]}:{jobs:[job]}};
 }});
 provider.register(app,{authenticatePlatform:guard,requirePlatformAdmin:guard,authenticateSchoolClient:guard});
 const backupIncident=async()=>(await pool.query("SELECT status FROM system_reliability_incidents WHERE incident_key='production-backup-verification'")).rows[0].status;
 const monitorIncident=async()=>(await pool.query("SELECT status FROM system_reliability_incidents WHERE incident_key='production-monitor-schedule'")).rows[0].status;
 const backupNotices=async()=>(await pool.query("SELECT count(*)::int n FROM user_notifications WHERE recipient_id=$1 AND recipient_kind='PLATFORM' AND event_key LIKE 'reliability:production-backup-verification:%'",[platform])).rows[0].n;
 assert.ok(await provider.run()); assert.ok(await provider.run());
 assert.equal(await backupIncident(),'OPEN'); assert.equal(await backupNotices(),1);
 assert.equal(await monitorIncident(),'OPEN');
 current+=360000; conclusion='unavailable'; assert.ok(await provider.run());
 assert.equal(await backupIncident(),'OPEN');
 assert.equal(await monitorIncident(),'OPEN');
 current+=360000; conclusion='success'; assert.ok(await provider.run());
 assert.equal(await backupIncident(),'RESOLVED');
 assert.equal(await monitorIncident(),'RESOLVED');
 const evidence=response(); await routes['/api/platform/reliability'].at(-1)({query:{}},evidence);
 assert.equal(evidence.body.release.backup.status,'OBSERVED');
 assert.equal(evidence.body.release.backup.scope,'Application public schema');
 assert.equal(evidence.body.release.backup.rpo,null);
 assert.equal(evidence.body.release.monitoring.status,'OBSERVED');
 current+=4*3600000;assert.ok(await provider.run());
 assert.equal(await monitorIncident(),'OPEN','a missing scheduled run raises an actionable incident');
 assert.equal(await backupIncident(),'RESOLVED','a recent daily restore remains current');
 current+=36*3600000;assert.ok(await provider.run());
 assert.equal(await backupIncident(),'OPEN','an overdue restore reopens the incident instead of clearing it');
 const migration=evidence.body.release.migration;
 assert.equal(migration.version,124);
 assert.equal(migration.status,'VERIFIED');
 assert.equal(migration.verifiedFunctions,16);
 assert.ok(migration.appliedAt instanceof Date);
 const authenticator=evidence.body.release.authenticatorMigration;
 assert.equal(authenticator.version,125);
 assert.equal(authenticator.status,'VERIFIED');
 assert.equal(authenticator.verifiedColumns,3);
 assert.equal(authenticator.clientAccessRestricted,true);
 assert.equal((await pool.query("SELECT count(*)::int n FROM offline_sync_receipts WHERE school_id=$1",[school])).rows[0].n,3);
 const rls=await pool.query("SELECT relrowsecurity FROM pg_class WHERE relname IN ('system_reliability_snapshot','system_reliability_incidents','system_reliability_readiness')");
 assert.equal(rls.rowCount,3);assert.ok(rls.rows.every(x=>x.relrowsecurity));
 console.log(JSON.stringify({suite:'system-reliability-postgres',status:'PASS',deduplication:true,authenticatedReadiness:true,incidentAcknowledgment:true,recoveryObservation:true,backupFailureAndVerifiedRecovery:true,overdueMonitorAndBackup:true,receiptPreservation:true,rls:true}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());
