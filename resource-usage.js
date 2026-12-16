'use strict';
const {randomUUID}=require('node:crypto');
const meters=new WeakMap(),histories=new WeakMap();
const hour=3600000, day=24*hour;
const floorHour=t=>Math.floor(t/hour)*hour;
const monthStart=t=>new Date(new Date(t).toISOString().slice(0,7)+'-01T00:00:00Z').getTime();
function sample(now){
 return {id:randomUUID(),start:now,end:now,sent:0,db:0,schools:Object.create(null),modules:Object.create(null)};
}

// Only fixed categories leave this function; no request path or identifier is retained.
const patterns=[
 ['sync',/^\/api\/(?:offline|cloud-sync|sync)(?:[-/]|$)/],
 ['classAttendance',/^\/api\/(?:class-qr|manual-attendance|attendance)(?:[-/]|$)/],
 ['personnelAttendance',/^\/api\/(?:staff-attendance|gate|form48|staff-ob|staff-leave|missing-scan)(?:[-/]|$)/],
 ['academic',/^\/api\/(?:ecr|jhs|sf9|grades|shs|academic|interventions|guidance)(?:[-/]|$)/],
 ['reports',/^\/api\/(?:sf1|sf2|sf10|reports)(?:[-/]|$)/],
 ['learning',/^\/api\/(?:classroom|quickplay|planner|question-maker)(?:[-/]|$)/],
 ['accounts',/^\/api\/(?:auth|students|student|parent|guardians|users)(?:[-/]|$)/],
 ['scheduling',/^\/api\/(?:schedules|timetable|periods|departments|subjects)(?:[-/]|$)/],
 ['platform',/^\/api\/platform(?:\/|$)/],
 ['notifications',/^\/api\/(?:notifications|sms)(?:[-/]|$)/]
];
const moduleKeys=new Set(['assets','otherApi',...patterns.map(([key])=>key)]);
function classifyModule(path){
 const p=typeof path==='string'?path.split('?')[0]:'';
 if(!p.startsWith('/api/'))return 'assets';
 return patterns.find(([,pattern])=>pattern.test(p))?.[0]||'otherApi';
}
function addModules(target,source){
 for(const [key,value] of Object.entries(source||{})){
  if(moduleKeys.has(key)&&Number.isFinite(value)&&value>=0)target[key]=(target[key]||0)+value;
 }
}

// Install before compression so the final outgoing body is counted once.
// Never retain a body, request URL, IP, cookie, SQL statement or user ID.
function createUsageMeter(pool,clock=Date.now){
 let live=sample(clock()),pending=[],writing,lastCleanup=0;
 function close(at){
  live.end=Math.max(live.start,at);
  pending.push(live);
  if(pending.length>288)pending.shift();
 }
 function current(){
  const now=clock();
  if(floorHour(live.start)<floorHour(now)){
   close(floorHour(live.start)+hour-1);
   live=sample(floorHour(now));
  }
  return now;
 }
 pool.on('connect',client=>{
  const stream=client.connection?.stream;
  if(!stream)return;
  const count=buf=>{current();live.db+=buf.length;};
  stream.on('data',count);
  stream.once('close',()=>stream.removeListener('data',count));
 });
 function middleware(req,res,next){
  if(req.method==='HEAD')return next();
  let sent=0;
  for(const method of ['write','end']){
   const original=res[method];
   res[method]=function(chunk,encoding){
    if(typeof chunk==='string')sent+=Buffer.byteLength(chunk,typeof encoding==='string'?encoding:undefined);
    else if(ArrayBuffer.isView(chunk))sent+=chunk.byteLength;
    return original.apply(this,arguments);
   };
  }
  res.once('finish',()=>{
   if(res.statusCode===304||res.statusCode===204||!sent)return;
   current();live.sent+=sent;
   const module=classifyModule(req.path||req.url);live.modules[module]=(live.modules[module]||0)+sent;
   const key=req.auth?.schoolId;
   if(typeof key==='string'&&/^[0-9a-f-]{36}$/i.test(key))live.schools[key]=(live.schools[key]||0)+sent;
  });
  next();
 }
 async function persist(){
  const now=current();
  close(now);
  live=sample(now);
  // A retry after an uncertain write uses the same UUID. Keep at most one day in memory.
  const batch=pending.slice();
  const values=batch.map(x=>({id:x.id,start_at:new Date(x.start),end_at:new Date(x.end),
   sent:x.sent,db:x.db,schools:x.schools,modules:x.modules}));
  await pool.query(`INSERT INTO platform_usage_samples(sample_id,started_at,ended_at,sent_bytes,received_db_bytes,school_bytes,module_bytes)
   SELECT id,start_at,end_at,sent,db,schools,modules FROM jsonb_to_recordset($1::jsonb)
   AS s(id uuid,start_at timestamptz,end_at timestamptz,sent bigint,db bigint,schools jsonb,modules jsonb)
   ON CONFLICT(sample_id) DO NOTHING`,[JSON.stringify(values)]);
  pending=pending.filter(x=>!batch.includes(x));
  if(now-lastCleanup>day){
   await pool.query("DELETE FROM platform_usage_samples WHERE ended_at < now()-interval '40 days'");
   await pool.query("DELETE FROM platform_render_hours WHERE hour_end < now()-interval '40 days'");
   lastCleanup=now;
  }
 }
 const observedPersist=require('./maintenance').watch(pool,'Usage samples',300000,persist);
 function flush(){
  if(!writing)writing=observedPersist().catch(()=>console.warn('Resource sample persistence delayed.')).finally(()=>{writing=null;});
  return writing;
 }
 function snapshot(){
  const end=current();
  return [...pending,{...live,end,schools:{...live.schools},modules:{...live.modules}}];
 }
 const meter={middleware,flush,snapshot,async stop(){await writing;await flush();}};
 meters.set(pool,meter);
 return meter;
}

const historySql=`WITH samples AS MATERIALIZED (
 SELECT * FROM platform_usage_samples WHERE ended_at >= $1 AND NOT(sample_id=ANY($2::uuid[]))
), hours AS (
 SELECT date_trunc('hour',ended_at) AS bucket,min(started_at) AS first,
 sum(sent_bytes)::float8 AS sent,sum(received_db_bytes)::float8 AS db
 FROM samples GROUP BY 1
), schools AS (
 SELECT k AS school,sum(v::bigint)::float8 AS bytes FROM samples,
 LATERAL jsonb_each_text(school_bytes) AS schools(k,v) WHERE ended_at >= $3 AND $4 GROUP BY k
), modules AS (
 SELECT k AS module,sum(v::bigint)::float8 AS bytes FROM samples,
 LATERAL jsonb_each_text(module_bytes) AS modules(k,v) WHERE ended_at >= $3 AND $4 GROUP BY k
)
SELECT (SELECT json_agg(hours) FROM hours) AS hours,
 (SELECT json_object_agg(school,bytes) FROM schools) AS schools,
 (SELECT json_object_agg(module,bytes) FROM modules) AS modules,
 (SELECT json_agg(h) FROM platform_render_hours h WHERE hour_end > $1 AND hour_end <= now()) AS render`;

// Merge disjoint observations only. The provider's timestamp closes the preceding hour.
// A local reading can fill an unreported production hour, never an absent staging hour.
function combineUsage(row,local,now){
 const month=monthStart(now),today=Math.floor((now+8*hour)/day)*day-8*hour;
 const buckets=new Map(),bySchool=Object.assign(Object.create(null),row.schools),byModule=Object.create(null);
 addModules(byModule,row.modules);
 const entry=t=>{
  const at=floorHour(t);
  if(!buckets.has(at))buckets.set(at,{at});
  return buckets.get(at);
 };
 for(const x of row.hours||[])Object.assign(entry(+new Date(x.bucket)),{sent:x.sent,db:x.db,first:+new Date(x.first)});
 for(const x of local){
  const b=entry(x.end);
  b.sent=(b.sent||0)+x.sent;b.db=(b.db||0)+x.db;b.first=Math.min(b.first??x.start,x.start);
  if(x.end>=month){
   for(const [id,n] of Object.entries(x.schools))bySchool[id]=(bySchool[id]||0)+n;
   addModules(byModule,x.modules);
  }
 }
 for(const x of row.render||[]){
  const end=+new Date(x.hour_end);
  if(end>now)continue;
  Object.assign(entry(end-hour),{production:x.production_mb,staging:x.staging_mb,preview:x.preview_mb});
 }
 const history=[],usage={month,today,observedFrom:null,reportedThrough:null,production:null,staging:null,preview:null,
  local:null,db:null,todayMB:null,reportedHours:0,localHours:0};
 const add=(key,n)=>{if(Number.isFinite(n))usage[key]=(usage[key]||0)+n;};
 for(const b of [...buckets.values()].sort((x,y)=>x.at-y.at)){
  const localMB=b.sent==null?null:b.sent/1e6,dbMB=b.db==null?null:b.db/1e6;
  const web=b.production??localMB;
  const other=b.staging==null&&b.preview==null?null:(b.staging||0)+(b.preview||0);
  history.push([b.at,web,dbMB,other]);
  if(b.at>=today)add('todayMB',web);
  if(b.at<month)continue;
  if(web!=null)usage.observedFrom??=Math.max(month,b.production!=null?b.at:b.first);
  if(b.production!=null){usage.reportedThrough=b.at+hour;usage.reportedHours++;}
  else if(localMB!=null)usage.localHours++;
  if(dbMB!=null)usage.dbFrom??=Math.max(month,b.first);
  add('production',web);add('staging',b.staging);add('preview',b.preview);add('local',localMB);add('db',dbMB);
 }
 return {usage,history,bySchool,byModule};
}
async function readUsage(pool,full,provider=[],clock=Date.now){
 const local=meters.get(pool)?.snapshot()||[],now=clock(),month=monthStart(now);
 const since=new Date(Math.min(month,floorHour(now)-8*day));
 // Reuse the persisted part while the same in-memory samples are excluded.
 // New flushes, hour changes and month boundaries invalidate it automatically.
 const ids=local.map(x=>x.id),key=[floorHour(now),full,...ids].join(':');
 let cached=histories.get(pool);
 if(!cached||cached.key!==key||now-cached.at>=300000){
  cached={key,at:now,read:pool.query(historySql,[since,ids,new Date(month),full])};
  histories.set(pool,cached);
 }
 let row;
 try{row=(await cached.read).rows[0]||{};}
 catch(error){if(histories.get(pool)===cached)histories.delete(pool);throw error;}
 const hours=new Map((row.render||[]).map(x=>[Date.parse(x.hour_end),x]));
 for(const x of provider){
  const key=Date.parse(x.hour_end);
  hours.set(key,{...hours.get(key),...x});
 }
 return combineUsage({...row,render:[...hours.values()]},local,now);
}
module.exports={createUsageMeter,readUsage,combineUsage,classifyModule};
