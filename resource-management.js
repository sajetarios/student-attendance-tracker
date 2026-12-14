'use strict';
const {singleFlight}=require('./db-connection-reliability');
const fields=['budget','dbCost','webCost','r2Cost','dbLimit','webLimit','r2Limit'];
const empty=Object.fromEntries(fields.map(key=>[key,null]));
function valid(settings){
 return settings && Object.keys(settings).length===fields.length && fields.every(key=>{
  const v=settings[key];
  return v===null || (Number.isFinite(v)&&v<=1e9&&(key.endsWith('Cost')?v>=0:v>0));
 });
}
async function storage(env=process.env,request=fetch){
 const {ATTENDIGO_CF_ACCOUNT_ID:accountTag,ATTENDIGO_CF_ANALYTICS_TOKEN:token,ATTENDIGO_CF_R2_BUCKET:bucketName}=env;
 if(!accountTag||!token||!bucketName)return {status:'Not connected'};
 const now=Date.now();
 try{
  const query=`query Storage($accountTag:string!, $startDate:Time, $endDate:Time, $bucketName:string){
   viewer{accounts(filter:{accountTag:$accountTag}){
    r2StorageAdaptiveGroups(limit:1,filter:{datetime_geq:$startDate,datetime_leq:$endDate,bucketName:$bucketName},
     orderBy:[datetime_DESC]){max{payloadSize metadataSize} dimensions{datetime}}
   }}
  }`;
  const variables={accountTag,bucketName,startDate:new Date(now-86400000).toISOString(),endDate:new Date(now).toISOString()};
  const res=await request('https://api.cloudflare.com/client/v4/graphql',{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
   signal:AbortSignal.timeout(4000),redirect:'error',body:JSON.stringify({query,variables})
  });
  if(res.ok){
   const body=await res.json();
   const point=body.data?.viewer?.accounts?.[0]?.r2StorageAdaptiveGroups?.[0];
   const time=Date.parse(point?.dimensions?.datetime);
   if(!body.errors?.length && time<=now && time>=now-86400000 &&
      [point.max?.payloadSize,point.max?.metadataSize].every(n=>Number.isFinite(n)&&n>=0))
    return {status:'Observed',bucketName,at:new Date(time),gb:(point.max.payloadSize+point.max.metadataSize)/1e9};
  }
 }catch{}
 return {status:'Unavailable'};
}
function cached(read,ttl){
 let until=0,value;
 const run=singleFlight(async()=>{value=await read();until=Date.now()+ttl;return value;});
 return ()=>Date.now()<until?Promise.resolve(value):run();
}
const schoolSql=`SELECT s.school_name AS name,coalesce(l.n,0)::int AS learners,
 CASE WHEN ss.status='ACTIVE' AND ss.starts_at<=now() AND (ss.ends_at IS NULL OR ss.ends_at>now())
 THEN p.monthly_price_php::float8 END AS price
 FROM schools s LEFT JOIN school_subscriptions ss USING(school_id)
 LEFT JOIN platform_plans p ON p.plan_id=ss.plan_id
 LEFT JOIN (SELECT school_id,count(*) n FROM students WHERE active GROUP BY school_id) l ON l.school_id=s.school_id
 WHERE s.active ORDER BY s.school_name,s.school_id`;
function registerResources(app,pool,{authenticatePlatform,requirePlatformAdmin}){
 const guard=[authenticatePlatform,requirePlatformAdmin];
 const cloud=cached(()=>storage(),300000);
 const schools=cached(async()=>(await pool.query(schoolSql)).rows,60000);
 const database=cached(async()=>({gb:(await pool.query('SELECT pg_database_size(current_database())::float8 / 1e9 AS gb')).rows[0].gb,at:new Date()}),60000);
 const url='/api/platform/resources';
 app.get(url,...guard,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   const connections={busy:pool.totalCount-pool.idleCount,limit:pool.options.max,waiting:pool.waitingCount};
   const latest=(await pool.query('SELECT settings,revision,changed_at FROM platform_resource_budgets ORDER BY revision DESC LIMIT 1')).rows[0];
   const [db,r2,rows]=await Promise.all([database().catch(()=>null),cloud(),req.query.summary==='1'?null:schools()]);
   res.json({...(latest||{revision:0,settings:empty}),db,r2,schools:rows,connections,
    web:{mb:process.memoryUsage().rss/1048576,host:process.env.RENDER==='true'?'Render':'App'},
    provider:process.env.ATTENDIGO_PRIMARY_DATABASE==='supabase'?'Supabase':'PostgreSQL',at:new Date()});
  }catch{res.status(503).json({error:'Resource measurements unavailable.'});}
 });
 app.put(url,...guard,async(req,res)=>{
  res.set('Cache-Control','no-store');
  const {revision,settings}=req.body||{};
  if(!valid(settings)||!Number.isSafeInteger(revision)||revision<0||revision>=2147483647)
   return res.status(400).json({error:'Check the budget and allowances.'});
  try{
   const result=await pool.query(`INSERT INTO platform_resource_budgets(revision,settings,changed_by)
    SELECT $1::integer+1,$2::jsonb,$3 WHERE $1=COALESCE((SELECT MAX(revision) FROM platform_resource_budgets),0)
    ON CONFLICT DO NOTHING RETURNING revision`,[revision,JSON.stringify(settings),req.auth.userId]);
   if(!result.rowCount)return res.status(409).json({error:'Another administrator saved changes. Reload before editing.'});
   res.json(result.rows[0]);
  }catch{res.status(503).json({error:'Save unconfirmed. Reload and check the saved values.'});}
 });
}
module.exports={registerResources,storage,valid};
