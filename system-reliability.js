'use strict';
// Operational monitoring is intentionally read-only for all school records.
// Only aggregate diagnostics and the incident journal may be written.
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const { createBackupEvidence } = require('./recovery-evidence');
const { rollbackTransaction } = require('./auth-security');
const { readMigrationSet } = require('./scripts/migrate');
const INTERVAL = 5 * 60 * 1000;
const STALE = 15 * 60 * 1000;
const ROLES = new Set(['SCHOOL_ADMIN','DEPARTMENT_HEAD','PRINCIPAL','TEACHER','GATE_KEEPER','STUDENT','PARENT']);
const READINESS = new Set(['READY','INCOMPLETE','ASSETS_INCOMPLETE','SNAPSHOT_UNAVAILABLE','AUTHORIZATION_UNAVAILABLE']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['OPEN','ACKNOWLEDGED','INVESTIGATING','RESOLVED']);
const SEVERITIES = new Set(['CRITICAL','HIGH','MEDIUM','INFORMATIONAL']);
const CATEGORIES = new Set(['APPLICATION','SYNC','INTEGRITY','PROVISIONING','DIAGNOSTICS']);
const REPORT_COLUMNS = 'incident_key,category,severity,school_id,description,status,first_seen,last_seen,resolved_at,observations,recurrence,history';
const SEARCH_PATH_MIGRATION = '124_production_function_search_paths.sql';
const AUTHENTICATOR_MIGRATION = '125_privileged_authenticator.sql';

let searchPathManifest;
async function migrationEvidence(pool, now) {
 const evidence = { version:124, expectedFunctions:16, checkedAt:new Date(now()).toISOString() };
 try {
  searchPathManifest ??= readMigrationSet().then(migrations => {
   const migration = migrations.find(entry => entry.name === SEARCH_PATH_MIGRATION);
   const signatures = [...migration.raw.matchAll(/^ALTER FUNCTION (public\.[a-z_]+\([^)]*\)) SET search_path TO pg_catalog, public, pg_temp;$/gm)]
    .map(match => match[1]);
   if (signatures.length !== evidence.expectedFunctions || new Set(signatures).size !== signatures.length) {
    throw Error('Reviewed search-path migration manifest is invalid.');
   }
   return { checksum:migration.hash, signatures };
  });
  const { checksum, signatures } = await searchPathManifest;
  const { rows:[row] } = await pool.query(`SELECT migration.applied_at AS "appliedAt", migration.checksum = $2 AS "checksumMatches",
   (SELECT count(*)::int FROM unnest($3::text[]) AS expected(signature)
    JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(expected.signature)
    WHERE NOT p.prosecdef AND 'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig)) AS "verifiedFunctions"
   FROM (SELECT 1) check_target LEFT JOIN public.schema_migrations migration ON migration.migration_name = $1`,
  [SEARCH_PATH_MIGRATION, checksum, signatures]);
  const complete = row.checksumMatches === true && row.verifiedFunctions === evidence.expectedFunctions;
  const status = row.appliedAt == null ? 'PENDING' : complete ? 'VERIFIED' : 'MISMATCH';
  return { ...evidence, status, appliedAt:row.appliedAt, verifiedFunctions:row.verifiedFunctions };
 } catch {
  return { ...evidence, status:'UNAVAILABLE' };
 }
}

let authenticatorManifest;
async function authenticatorMigrationEvidence(pool, now) {
 const evidence = {version:125,expectedColumns:3,checkedAt:new Date(now()).toISOString()};
 try {
  authenticatorManifest ??= readMigrationSet().then(files=>files.find(file=>file.name===AUTHENTICATOR_MIGRATION).hash);
  const {rows:[row]}=await pool.query(`WITH expected(table_name,column_name,data_type) AS (VALUES
    ('school_users','privileged_mfa','jsonb'),('platform_users','privileged_mfa','jsonb'),('user_sessions','mfa_version','uuid'))
   SELECT migration.applied_at AS "appliedAt",migration.checksum=$2 AS "checksumMatches",
    (SELECT count(*)::int FROM expected e JOIN information_schema.columns c
      ON c.table_schema='public' AND c.table_name=e.table_name AND c.column_name=e.column_name AND c.data_type=e.data_type) AS "verifiedColumns",
    NOT EXISTS (SELECT 1 FROM expected e JOIN pg_catalog.pg_class t ON t.oid=pg_catalog.to_regclass('public.'||e.table_name)
      JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attname=e.column_name AND NOT a.attisdropped
      JOIN pg_catalog.pg_roles r ON r.rolname IN ('anon','authenticated')
      WHERE pg_catalog.has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE')
        OR pg_catalog.has_column_privilege(r.oid,t.oid,a.attnum,'SELECT,INSERT,UPDATE')) AS "clientAccessRestricted"
   FROM (SELECT 1) target LEFT JOIN public.schema_migrations migration ON migration.migration_name=$1`,
  [AUTHENTICATOR_MIGRATION,await authenticatorManifest]);
  const {appliedAt,verifiedColumns,clientAccessRestricted}=row;
  const complete=row.checksumMatches===true&&verifiedColumns===evidence.expectedColumns&&clientAccessRestricted===true;
  return {...evidence,appliedAt,verifiedColumns,clientAccessRestricted,status:appliedAt==null?'PENDING':complete?'VERIFIED':'MISMATCH'};
 } catch {
  return {...evidence,status:'UNAVAILABLE'};
 }
}

function releaseInfo(env=process.env) {
 let release=null;
 try { release=fs.readFileSync(path.join(__dirname,'public/sw.js'),'utf8').match(/const CACHE = "([^"]+)"/)?.[1] || null; } catch {}
 const commit=/^[a-f0-9]{40}$/.test(env.RENDER_GIT_COMMIT||'') ? env.RENDER_GIT_COMMIT : null;
 return {commit,release,provider:env.ATTENDIGO_PRIMARY_DATABASE==='supabase'?'Supabase':'Render PostgreSQL',
  backup:{status:'NOT_VERIFIED',lastSuccessfulBackup:null,lastRestoreTest:null,retention:null,rpo:null,rto:null,
   encryptedBackupTool:true,independentDestinationConfigured:Boolean(env.ATTENDIGO_BACKUP_SIGNED_PUT_URL&&env.ATTENDIGO_BACKUP_KEY_BASE64),
   note:'Configuration is not proof of a successful backup. Provider retention and an actual restore must be independently verified.'}};
}
function classify({requests,errors,slow,queuedOld,integrity,readinessFailures,poolWaiting}) {
 return [
  {key:'api-5xx',category:'APPLICATION',severity:'HIGH',active:requests>=10&&errors>=3&&errors/requests>=0.1,description:'At least 3 server errors and 10% of API requests failed in the observation window.'},
  {key:'api-slow',category:'APPLICATION',severity:'HIGH',active:requests>=10&&slow>=3&&slow/requests>=0.2,description:'At least 20% of observed API requests exceeded two seconds.'},
  {key:'database-pool-wait',category:'DIAGNOSTICS',severity:'HIGH',active:poolWaiting>0,description:'Requests were waiting for an application database connection in two consecutive diagnostic samples. Review connection usage and long-running queries.'},
  {key:'cloud-retry-old',category:'SYNC',severity:'HIGH',active:queuedOld>0,description:'Server-observed cloud operations have repeated retries and are older than one hour.'},
  {key:'attendance-invariants',category:'INTEGRITY',severity:'HIGH',active:integrity>0,description:'Read-only integrity checks found records requiring authorized review. No school records were changed.'},
  {key:'readiness-reports',category:'PROVISIONING',severity:'MEDIUM',active:readinessFailures>=10,description:'At least 10 incomplete readiness reports in the last hour; counts are reports, not devices.'}
 ];
}
const CHECKS = [
 ['duplicateActiveLearnerNumbers', "SELECT school_id,count(*)::int AS n FROM (SELECT school_id,btrim(lrn) FROM students WHERE active AND btrim(lrn) ~ '^[0-9]{12}$' GROUP BY school_id,btrim(lrn) HAVING count(*)>1) x GROUP BY school_id"],
 ['duplicateAcceptedLearnerPunches', "SELECT school_id,count(*)::int AS n FROM (SELECT school_id,student_id,school_date,attendance_scope,period_id,event_type FROM attendance_events WHERE school_date >= (now() AT TIME ZONE 'Asia/Manila')::date - 7 AND sync_status='ACCEPTED' GROUP BY school_id,student_id,school_date,attendance_scope,period_id,event_type HAVING count(*)>1) x GROUP BY school_id"],
 ['duplicatePersonnelGateEvents', "SELECT school_id,count(*)::int AS n FROM (SELECT school_id,teacher_user_id,school_date,event_type FROM teacher_gate_events WHERE school_date >= (now() AT TIME ZONE 'Asia/Manila')::date - 7 GROUP BY school_id,teacher_user_id,school_date,event_type HAVING count(*)>1) x GROUP BY school_id"],
 ['unlinkedLearnerAttendance', "SELECT a.school_id,count(*)::int AS n FROM attendance_events a LEFT JOIN students s ON s.school_id=a.school_id AND s.student_id=a.student_id LEFT JOIN class_periods p ON p.school_id=a.school_id AND p.period_id=a.period_id WHERE a.school_date >= (now() AT TIME ZONE 'Asia/Manila')::date - 7 AND (s.student_id IS NULL OR (a.attendance_scope='CLASS' AND p.period_id IS NULL)) GROUP BY a.school_id"],
 ['invalidLeaveDateRanges', "SELECT school_id,count(*)::int AS n FROM staff_leave_requests WHERE submitted_at>=now()-interval '30 days' AND end_date<start_date GROUP BY school_id"],
 ['invalidObDateRanges', "SELECT school_id,count(*)::int AS n FROM staff_official_business_requests WHERE submitted_at>=now()-interval '30 days' AND ends_at<=starts_at GROUP BY school_id"],
 ['unresolvedSubmittedSf2', "SELECT school_id,count(*)::int AS n FROM sf2_submissions WHERE is_current AND submitted_at>=now()-interval '30 days' AND (summary->'conflicts' <> '0'::jsonb OR summary->'pending' <> '0'::jsonb) GROUP BY school_id"]
];

/* Bounded, real observations. Recent samples retain five-minute resolution;
   older history keeps the latest actual observation per UTC hour. */
function mergeObservationHistory(previous, current, at) {
 const HOUR=3600000,DAY=24*HOUR;
 const fields=['averageApiMs','apiP50UpperMs','apiP95UpperMs','apiP99UpperMs','apiLatencyOverflow','latencySamples','dbLatencyMs','requests','errors','slow','processRssBytes','processCpuCores','poolWaiting','poolUtilizationPercent'];
 const numeric=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
 const point=(report,t)=>({t,values:Object.fromEntries(fields.map(k=>[k,numeric(report.application[k])]))});
 const valid=p=>p&&Number.isFinite(p.t)&&p.t<=at&&p.t>=at-30*DAY&&p.values&&typeof p.values==='object';
 const prior=previous?.report||{},oldTime=Date.parse(previous?.checked_at);
 const all=[...(Array.isArray(prior.history)?prior.history:[])];
 if(prior.application&&Number.isFinite(oldTime))all.push(point(prior,oldTime));
 all.push(point(current,at));
 const slots=new Map();
 for(const p of all.filter(valid).sort((a,b)=>a.t-b.t)){
  const key=p.t>=at-DAY?'recent:'+Math.floor(p.t/300000):'hour:'+Math.floor(p.t/HOUR);
  slots.set(key,{t:p.t,values:Object.fromEntries(fields.map(k=>[k,numeric(p.values[k])]))});
 }
 return [...slots.values()].sort((a,b)=>a.t-b.t).slice(-1050);
}

function filterInput(q={}) {
 const {severity,status,category,schoolId,from,to}=q;
 const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
 if ((severity&&!SEVERITIES.has(severity))||(status&&!STATUSES.has(status))||(category&&!CATEGORIES.has(category))||(schoolId&&!UUID.test(schoolId))||(from&&!date(from))||(to&&!date(to))||(from&&to&&from>to)) return null;
 return [severity||null,status||null,category||null,schoolId||null,from||null,to||null];
}
// Fixed-size histogram: constant memory even during high traffic. Report bucket upper
// bounds, not falsely precise percentiles; overflow is unbounded, not zero.
const LATENCY_BUCKETS=[50,100,200,300,500,750,1000,2000,5000,10000];
function latencyBucket(ms){const index=LATENCY_BUCKETS.findIndex(bound=>ms<=bound);return index<0?LATENCY_BUCKETS.length:index;}
function latencyPercentile(counts,p){
 const total=counts.reduce((a,b)=>a+b,0);
 if(!total)return null;
 let seen=0;
 for(let i=0;i<counts.length;i++){seen+=counts[i];if(seen>=Math.ceil(total*p))return LATENCY_BUCKETS[i]??null;}
 return null;
}
// Workers do not expose process counters. Report absent values as unknown.
function optionalMetric(read){try{return read()??null}catch{return null}}
function createSystemReliability(pool,{env=process.env,logger=console,now=()=>Date.now(),interval=INTERVAL,fetchBackupEvidence=fetch}={}) {
 let stats={requests:0,errors:0,slow:0,authDenied:0,loginFailed:0,forbidden:0,throttled:0,latencySum:0};
 const latencyCounts=Array(LATENCY_BUCKETS.length+1).fill(0);
 let capturedSince=now();
 let cpuSince=optionalMetric(()=>process.cpuUsage()), cpuWindowStart=performance.now();
 let flight=null,timer=null,lastAttempt=null,lastError=null,failures=0,ciCache=null;
 const reportLimit=new Map();
 const consecutive=new Map();
 const release=releaseInfo(env);
 const backupEvidence=createBackupEvidence({env,now,fetchImpl:fetchBackupEvidence});
 function middleware(req,res,next) {
  if(req.path.startsWith('/api/')&&!req.path.startsWith('/api/platform/reliability')&&req.path!=='/api/offline/reachability'&&req.path!=='/api/health'){
   const start=performance.now();
   res.once('finish',()=>{const ms=performance.now()-start;stats.requests++;stats.latencySum+=ms;latencyCounts[latencyBucket(ms)]++;if(ms>2000)stats.slow++;if(res.statusCode>=500)stats.errors++;if([401,403,428].includes(res.statusCode))stats.authDenied++;
    if(req.path.endsWith('/login')&&[400,401,403,423].includes(res.statusCode))stats.loginFailed++;
    if(res.statusCode===403)stats.forbidden++;
    if(res.statusCode===429)stats.throttled++;});
  }
  next();
 }
 async function observation(db,item,active) {
  if(active) {
   await db.query(
    "INSERT INTO system_reliability_incidents AS i(incident_key,category,severity,school_id,description,history) VALUES($1,$2,$3,$4,$5,jsonb_build_array(jsonb_build_object('at',now(),'action','DETECTED'))) ON CONFLICT(incident_key) DO UPDATE SET last_seen=now(),severity=EXCLUDED.severity,description=EXCLUDED.description,observations=i.observations+1,recurrence=i.recurrence+CASE WHEN i.status='RESOLVED' THEN 1 ELSE 0 END,status=CASE WHEN i.status='RESOLVED' THEN 'OPEN' ELSE i.status END,resolved_at=NULL,history=CASE WHEN i.status='RESOLVED' THEN (SELECT coalesce(jsonb_agg(value ORDER BY ord),'[]'::jsonb) FROM (SELECT value,ord FROM jsonb_array_elements(i.history||jsonb_build_array(jsonb_build_object('at',now(),'action','REOPENED'))) WITH ORDINALITY AS x(value,ord) ORDER BY ord DESC LIMIT 50) h) ELSE i.history END",
    [item.key,item.category,item.severity,item.schoolId||null,item.description]);
   if(['HIGH','CRITICAL'].includes(item.severity))await db.query(
    "INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,action_url) SELECT NULL,'PLATFORM',p.user_id,'reliability:'||i.incident_key||':'||i.recurrence,'SYSTEM','System reliability: '||i.severity,i.description,'/portal.html?view=platformReliability' FROM platform_users p CROSS JOIN system_reliability_incidents i WHERE p.active AND i.incident_key=$1 AND NOT EXISTS (SELECT 1 FROM user_notifications n WHERE n.recipient_kind='PLATFORM' AND n.recipient_id=p.user_id AND left(n.event_key,length('reliability:'||i.incident_key||':'))='reliability:'||i.incident_key||':' AND n.created_at>now()-interval '1 hour') ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING",
    [item.key]);
  } else {
   await db.query("UPDATE system_reliability_incidents SET status='RESOLVED',resolved_at=now(),history=(SELECT coalesce(jsonb_agg(value ORDER BY ord),'[]'::jsonb) FROM (SELECT value,ord FROM jsonb_array_elements(history||jsonb_build_array(jsonb_build_object('at',now(),'action','CONDITION_CLEARED'))) WITH ORDINALITY AS x(value,ord) ORDER BY ord DESC LIMIT 50) h) WHERE incident_key=$1 AND status<>'RESOLVED'",[item.key]);
  }
 }
 async function sample() {
  lastAttempt=new Date(now()).toISOString();
  const captured={...stats};
  const capturedLatency=latencyCounts.slice(),capturedAt=now();
  const cpuAt=performance.now(), cpu=optionalMetric(()=>process.cpuUsage());
  const cpuWindowMs=cpuAt-cpuWindowStart;
  const cpuMicros=cpu&&cpuSince ? cpu.user-cpuSince.user+cpu.system-cpuSince.system : null;
  const processCpuCores=cpuMicros!==null&&cpuWindowMs>=1000 ? Math.round(cpuMicros/cpuWindowMs/10)/100 : null;
  let db;
  try {
   const backup=await backupEvidence();
   const poolTotal=pool.totalCount??null;
   const poolIdle=pool.idleCount??null;
   const poolWaiting=pool.waitingCount??null;
   const poolLimit=pool.options?.max??null;
   const poolBusy=poolTotal==null||poolIdle==null ? null : Math.max(0,poolTotal-poolIdle);
   const poolUtilizationPercent=poolBusy!=null&&poolLimit>0 ? Math.round(100*poolBusy/poolLimit) : null;
   const started=performance.now();
   db=await pool.connect();
   await db.query('BEGIN');
   await db.query("SET LOCAL statement_timeout='4000ms'");
   await db.query("SET LOCAL lock_timeout='1000ms'");
   const lock=await db.query('SELECT pg_try_advisory_xact_lock(742081620) AS locked');
   if(!lock.rows[0]?.locked){await db.query('ROLLBACK');return null;}
   await db.query('SELECT 1');
   const dbLatencyMs=Math.round(performance.now()-started);
   const receipts=(await db.query("SELECT outcome,count(*)::int AS n,max(received_at) AS latest FROM offline_sync_receipts WHERE received_at>=now()-interval '24 hours' GROUP BY outcome")).rows;
   const cloud=(await db.query("SELECT count(*) FILTER (WHERE status IN ('PENDING','RETRY','PROCESSING'))::int AS queued,count(*) FILTER (WHERE status='RETRY' AND attempts>=3 AND created_at<now()-interval '1 hour')::int AS old_retry FROM (SELECT status,attempts,created_at FROM school_cloud_sync_outbox WHERE status IN ('PENDING','RETRY','PROCESSING') UNION ALL SELECT status,attempts,created_at FROM school_cloud_sync_operations WHERE status IN ('PENDING','RETRY','PROCESSING')) q")).rows[0];
   const readiness=(await db.query("SELECT role,status,sum(reports)::int AS reports,max(bucket) AS latest FROM system_reliability_readiness WHERE bucket>=date_trunc('hour',now())-interval '1 hour' GROUP BY role,status")).rows;
   const integrity={},integrityBySchool={};
   for(const [key,sql] of CHECKS){
    integrity[key]=0;
    for(const row of (await db.query(sql)).rows){
     const n=Number(row.n);
     integrity[key]+=n;
     if(!integrityBySchool[row.school_id])integrityBySchool[row.school_id]={};
     integrityBySchool[row.school_id][key]=n;
    }
   }
   const findings=Object.values(integrity).reduce((a,b)=>a+b,0);
   const readinessFailures=readiness.filter(x=>x.status!=='READY').reduce((a,b)=>a+Number(b.reports),0);
   const report={application:{status:'OBSERVED',dbAvailable:true,dbLatencyMs,requests:captured.requests,errors:captured.errors,slow:captured.slow,authDenied:captured.authDenied,loginFailed:captured.loginFailed,forbidden:captured.forbidden,throttled:captured.throttled,averageApiMs:captured.requests?Math.round(captured.latencySum/captured.requests):null,processRssBytes:optionalMetric(()=>process.memoryUsage().rss),processCpuCores,poolTotal,poolWaiting,poolLimit,poolBusy,poolUtilizationPercent,windowMs:Math.max(0,capturedAt-capturedSince),apiP50UpperMs:latencyPercentile(capturedLatency,0.50),apiP95UpperMs:latencyPercentile(capturedLatency,0.95),apiP99UpperMs:latencyPercentile(capturedLatency,0.99),apiLatencyOverflow:capturedLatency.at(-1),latencySamples:captured.requests},
    sync:{receipts,cloud,readiness,deviceQueue:'UNOBSERVABLE_WHILE_DISCONNECTED'},integrity,integrityBySchool,scope:'Recent records only; invariant checks are not a full historical DTR/SF2 recomputation.',
    recovery:{mechanism:'Existing offline lifecycle and synchronization retries are preserved. This worker only retries non-destructive diagnostics; CONDITION_CLEARED is not proof that a repair action occurred.',previousDiagnosticFailures:failures}};
   const items=classify({requests:captured.requests,errors:captured.errors,slow:captured.slow,queuedOld:Number(cloud.old_retry),integrity:findings,readinessFailures,poolWaiting});
   // Require two consecutive observed unhealthy samples for noisy conditions.
   // Do not resolve an API incident from an empty observation window.
   const next=new Map(consecutive);
   for(const item of items) {
    if(item.category==='INTEGRITY')continue; // School-scoped findings avoid duplicate global alerts.
    if(item.key==='database-pool-wait'&&poolWaiting==null)continue;
    if((item.key==='api-5xx'||item.key==='api-slow')&&captured.requests<10)continue;
    const n=item.active?(next.get(item.key)||0)+1:0;
    next.set(item.key,n);
    if(!item.active||n>=2||item.category==='INTEGRITY') await observation(db,item,item.active);
   }
   if (backup.incidentActive != null) {
    await observation(db,{key:'production-backup-verification',category:'DIAGNOSTICS',severity:'HIGH',
     description:'The latest production backup recovery verification needs attention. Use the workflow record to investigate the failed step.'},backup.incidentActive);
   }
   const openIntegrity=(await db.query("SELECT incident_key,school_id FROM system_reliability_incidents WHERE category='INTEGRITY' AND status<>'RESOLVED'")).rows;
   for(const schoolId of Object.keys(integrityBySchool))await observation(db,{key:'integrity-'+schoolId,category:'INTEGRITY',severity:'HIGH',schoolId,description:'Attendance or learner identity checks found records requiring authorized review. No attendance records were modified.'},true);
   for(const row of openIntegrity)if(!integrityBySchool[row.school_id])await observation(db,{key:row.incident_key},false);
   if(failures>0){
    const recovered={key:'diagnostic-recovery',category:'DIAGNOSTICS',severity:'MEDIUM',description:'A failed diagnostic observation subsequently completed successfully.'};
    await observation(db,recovered,true);
    await observation(db,recovered,false);
   }
   const prior=(await db.query("SELECT checked_at,report FROM system_reliability_snapshot WHERE singleton=true")).rows[0];
   const sampledAt=now();
   report.maintenance=await require('./maintenance').maintenanceSample({db,pool,previous:prior,report,at:sampledAt,commit:release.commit,backup,observe:observation});
   report.history=mergeObservationHistory(prior,report,sampledAt);
   await db.query("INSERT INTO system_reliability_snapshot(singleton,checked_at,report) VALUES(true,$2::timestamptz,$1::jsonb) ON CONFLICT(singleton) DO UPDATE SET checked_at=EXCLUDED.checked_at,report=EXCLUDED.report",[JSON.stringify(report),new Date(sampledAt).toISOString()]);
   // Only diagnostic counters expire, never attendance or incident records.
   await db.query("DELETE FROM system_reliability_readiness WHERE bucket<now()-interval '30 days'");
   await db.query('COMMIT');
   consecutive.clear();for(const [k,v] of next)consecutive.set(k,v);
   // Subtract captured values without losing requests arriving during the sample.
   for(const key of Object.keys(captured))stats[key]=Math.max(0,stats[key]-captured[key]);
   for(let i=0;i<latencyCounts.length;i++)latencyCounts[i]=Math.max(0,latencyCounts[i]-capturedLatency[i]);
   capturedSince=capturedAt;
   cpuSince=cpu;cpuWindowStart=cpuAt;
   failures=0;lastError=null;return report;
  }catch(error){
   db=await rollbackTransaction(db);
   failures++;lastError='DIAGNOSTICS_UNAVAILABLE';
   // Never log raw database messages, SQL parameters, identities or credentials.
   if(failures===1||failures===3)logger.warn('[System reliability] diagnostic sample unavailable; retry is bounded');
   return null;
  }finally{db?.release();}
 }
 function run(){if(flight)return flight;flight=sample().finally(()=>{flight=null;});return flight;}
 function start(){if(timer)return;const tick=async()=>{await run();timer=setTimeout(tick,Math.min(interval*(failures?2**Math.min(failures,3):1),30*60*1000));timer.unref?.();};timer=setTimeout(tick,60000);timer.unref?.();}
 async function ciStatus(){
  if(!release.commit)return {status:'NOT_VERIFIED',reason:'Commit metadata not available'};
  if(ciCache&&now()-ciCache.at<600000)return ciCache.value;
  let value;
  try{
   const response=await fetch('https://api.github.com/repos/sajetarios/student-attendance-tracker/actions/runs?head_sha='+release.commit+'&per_page=100',{headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(env.ATTENDIGO_GITHUB_READ_TOKEN?{Authorization:'Bearer '+env.ATTENDIGO_GITHUB_READ_TOKEN}:{})},signal:AbortSignal.timeout(4000)});
   if(!response.ok){value={status:'UNAVAILABLE',checkedAt:new Date(now()).toISOString(),note:'GitHub workflow verification returned HTTP '+response.status+'.',workflows:[]};ciCache={at:now(),value};return value;}
   const result=await response.json();
   const runs=(result.workflow_runs||[]).filter(x=>x.head_sha===release.commit);
   const latest=new Map();for(const r of runs){if(!latest.has(r.name))latest.set(r.name,{name:r.name,status:r.status,conclusion:r.conclusion});}
   value={status:latest.size?'OBSERVED':'NOT_VERIFIED',checkedAt:new Date(now()).toISOString(),workflows:[...latest.values()],testCounts:null,note:'Workflow conclusions only; individual test counts and deployment status are not inferred.'};
  }catch{value={status:'UNAVAILABLE',note:'GitHub verification could not be retrieved.'};}
  ciCache={at:now(),value};return value;
 }

 // Optional provider integration. Server-only read credential; no key or raw response leaves the server.
 let renderCache=null,renderFlight=null;
 async function renderStatus(){
  const service=env.ATTENDIGO_RENDER_SERVICE_ID||env.RENDER_SERVICE_ID;
  const token=env.ATTENDIGO_RENDER_READ_TOKEN;
  if(!token||!/^srv-[a-z0-9]+$/.test(service||''))return {status:'NOT_CONFIGURED',note:'Render metrics require a server-side read credential and service ID.'};
  if(renderCache&&now()-renderCache.at<300000)return renderCache.value;
  if(renderFlight)return renderFlight;
  renderFlight=(async()=>{
   const request=async(endpoint,params)=>{
    try{
     const response=await fetch('https://api.render.com/v1/'+endpoint+'?'+new URLSearchParams(params),{headers:{Accept:'application/json',Authorization:'Bearer '+token},signal:AbortSignal.timeout(4000)});
     if(!response.ok)return {status:'UNAVAILABLE',httpStatus:response.status};
     return {status:'OBSERVED',data:await response.json()};
    }catch{return {status:'UNAVAILABLE'};}
   };
   const params={resource:service,startTime:new Date(now()-3600000).toISOString(),endTime:new Date(now()).toISOString(),resolutionSeconds:'300'};
   const [cpu,memory,deploys]=await Promise.all([request('metrics/cpu',params),request('metrics/memory',params),request('services/'+service+'/deploys',{limit:'10'})]);
   const series=result=>({status:result.status,httpStatus:result.httpStatus,series:Array.isArray(result.data)?result.data.slice(0,12).map(s=>({unit:typeof s.unit==='string'?s.unit.slice(0,30):null,values:(Array.isArray(s.values)?s.values:[]).filter(p=>Number.isFinite(p.value)&&Number.isFinite(Date.parse(p.timestamp))).slice(-12).map(p=>({timestamp:p.timestamp,value:p.value}))})):[]});
   const deployment=Array.isArray(deploys.data)?deploys.data.map(d=>d.deploy).find(d=>d?.status==='live'):null;
   const value={status:[cpu,memory,deploys].some(r=>r.status==='OBSERVED')?'OBSERVED':'UNAVAILABLE',checkedAt:new Date(now()).toISOString(),cpu:series(cpu),memory:series(memory),deployment:{status:deploys.status,liveCommit:deployment?.commit?.id||null,finishedAt:deployment?.finishedAt||null},note:'Provider measurements are not a guarantee of external uptime.'};
   renderCache={at:now(),value};return value;
  })().finally(()=>{renderFlight=null;});
  return renderFlight;
 }

 function register(app,{authenticatePlatform,requirePlatformAdmin,authenticateSchoolClient}) {
  const guard=[authenticatePlatform,requirePlatformAdmin];
  app.get('/api/platform/reliability',...guard,async(req,res)=>{
   const params=filterInput(req.query);
   if(!params)return res.status(400).json({error:'Invalid reliability filter.'});
   try{
    const [snapshot,incidents,ci,schools,incidentCounts,infrastructure,backup,migration,authenticatorMigration]=await Promise.all([
     pool.query('SELECT checked_at,report FROM system_reliability_snapshot WHERE singleton=true'),
     pool.query('SELECT '+REPORT_COLUMNS+' FROM system_reliability_incidents WHERE ($1::text IS NULL OR severity=$1) AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR category=$3) AND ($4::uuid IS NULL OR school_id=$4) AND ($5::date IS NULL OR last_seen >= $5::date) AND ($6::date IS NULL OR last_seen < $6::date + interval \'1 day\') ORDER BY CASE severity WHEN \'CRITICAL\' THEN 0 WHEN \'HIGH\' THEN 1 WHEN \'MEDIUM\' THEN 2 ELSE 3 END,last_seen DESC LIMIT 100',params),
     ciStatus(),
     pool.query('SELECT school_id,school_code,school_name FROM schools ORDER BY school_name,school_id LIMIT 1000'),
     pool.query("SELECT severity,count(*)::int AS n FROM system_reliability_incidents WHERE status<>'RESOLVED' GROUP BY severity"),renderStatus(),backupEvidence(),migrationEvidence(pool,now),authenticatorMigrationEvidence(pool,now)
    ]);
    const row=snapshot.rows[0]||null;
    const stale=!row||now()-new Date(row.checked_at).getTime()>STALE||Boolean(lastError);
    const security={enrollmentEnabled:env.ATTENDIGO_ENABLE_MFA_ENROLLMENT==='true',
     keyConfigured:/^[a-zA-Z0-9+/]{43}=$/.test(env.ATTENDIGO_MFA_KEY_BASE64||''),
     audit:(await pool.query("SELECT action,created_at FROM audit_logs WHERE action IN ('MFA_REPLACED','MFA_ENROLLED','RECOGNIZED_BROWSER','REMOVED_BROWSER_RECOGNITION','SELF_REVOKE_SESSION','SCHOOL_EXPORT','RETAIN_SCHOOL','ARCHIVE_SCHOOL','PLATFORM_UPDATE_SCHOOL_STATUS') ORDER BY created_at DESC LIMIT 20")).rows};
    res.json({security,release:{...release,backup:{...release.backup,...backup},migration,authenticatorMigration},snapshot:row,stale,lastAttempt,lastError,incidents:incidents.rows,ci,infrastructure,schools:schools.rows,incidentCounts:incidentCounts.rows,limits:'Only connected/reported activity is observed. Render infrastructure, provider backups and physical devices require independent evidence.'});
   }catch{res.status(503).json({error:'Operational diagnostics unavailable. No healthy status can be inferred.'});}
  });
  app.patch('/api/platform/reliability/incidents/:key',...guard,async(req,res)=>{
   const key=req.params.key,status=req.body?.status;
   if(!/^[a-z0-9-]{1,160}$/.test(key)||!['ACKNOWLEDGED','INVESTIGATING'].includes(status))return res.status(400).json({error:'Only acknowledgment or investigation is allowed; resolution requires a verified cleared condition.'});
   try{
    const result=await pool.query("UPDATE system_reliability_incidents SET status=$2,history=(SELECT coalesce(jsonb_agg(value ORDER BY ord),'[]'::jsonb) FROM (SELECT value,ord FROM jsonb_array_elements(history||jsonb_build_array(jsonb_build_object('at',now(),'action',$2::text,'actor',$3::text))) WITH ORDINALITY AS x(value,ord) ORDER BY ord DESC LIMIT 50) h) WHERE incident_key=$1 AND status<>'RESOLVED' RETURNING incident_key,status",[key,status,String(req.auth.userId)]);
    if(!result.rowCount)return res.status(404).json({error:'Open incident not found.'});
    res.json(result.rows[0]);
   }catch{res.status(503).json({error:'Incident update unavailable.'});}
  });
  // No device IDs, learner identities, URLs, free-form text, or secrets accepted.
  // Authenticated school scope is derived from the server, never from the payload.
  app.post('/api/offline/readiness-diagnostic',authenticateSchoolClient,async(req,res)=>{
   const auth=req.auth||{},role=auth.type==='STUDENT'?'STUDENT':auth.role,status=req.body?.status;
   if(auth.mustChangePassword||!ROLES.has(role)||!UUID.test(auth.schoolId||'')||!READINESS.has(status))return res.status(400).json({error:'Invalid readiness diagnostic.'});
   const actor=auth.studentAccountId||auth.userId;
   if(!actor)return res.sendStatus(403);
   const key=auth.schoolId+':'+actor+':'+status;
   const previous=reportLimit.get(key)||0;
   if(now()-previous<600000)return res.sendStatus(204);
   if(reportLimit.size>=10000){for(const [k,v] of reportLimit)if(now()-v>=600000)reportLimit.delete(k);if(reportLimit.size>=10000)return res.sendStatus(429);}
   reportLimit.set(key,now());
   try{
    await pool.query("INSERT INTO system_reliability_readiness(bucket,school_id,role,status) VALUES(date_trunc('hour',now()),$1,$2,$3) ON CONFLICT(bucket,school_id,role,status) DO UPDATE SET reports=system_reliability_readiness.reports+1",[auth.schoolId,role,status]);
    res.sendStatus(204);
   }catch{reportLimit.delete(key);res.sendStatus(503);}
  });
 }
 function stop(){if(timer){clearTimeout(timer);timer=null;}}
 return {middleware,register,start,stop,run,release};
}
module.exports={createSystemReliability,classify,filterInput,releaseInfo,CHECKS,mergeObservationHistory,latencyBucket,latencyPercentile,LATENCY_BUCKETS};
