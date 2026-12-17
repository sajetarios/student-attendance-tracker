'use strict';
const {singleFlight}=require('./db-connection-reliability');
const fields=['budget','dbCost','webCost','r2Cost','dbLimit','webLimit','r2Limit'];
const {readUsage}=require('./resource-usage');
const {exchange,cacheSavings,bandwidth}=require('./resource-providers');
const defaults={budget:1500,dbCost:0,webCost:0,r2Cost:0,dbLimit:0.5,webLimit:512,r2Limit:10,
 bandwidthLimit:5,transferLimit:5,dayLimit:150,bandwidthRate:0.15,transferRate:0,r2Rate:0.015,fx:null};
const extended=Object.keys(defaults);
function valid(settings){
 if(!settings||Array.isArray(settings)||typeof settings!=='object')return false;
 const keys=Object.keys(settings).length===fields.length?fields:extended;
 return Object.keys(settings).length===keys.length&&keys.every(key=>{
  const v=settings[key];
  return Object.hasOwn(settings,key)&&(v===null||(Number.isFinite(v)&&v<=1e9&&
   (key.endsWith('Cost')||key.endsWith('Rate')?v>=0:v>0)));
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
const schoolSql=`SELECT s.school_id,s.school_name AS name,coalesce(l.n,0)::int AS learners,
 CASE WHEN ss.status='ACTIVE' AND ss.starts_at<=now() AND (ss.ends_at IS NULL OR ss.ends_at>now())
 THEN (coalesce(ss.agreed_price_php,p.monthly_price_php)-ss.discount_php)::float8 END AS price
 FROM schools s LEFT JOIN school_subscriptions ss USING(school_id)
 LEFT JOIN platform_plans p ON p.plan_id=ss.plan_id
 LEFT JOIN (SELECT school_id,count(*) n FROM students WHERE active GROUP BY school_id) l ON l.school_id=s.school_id
 WHERE s.active ORDER BY s.school_name,s.school_id`;
function registerResources(app,pool,{authenticatePlatform,requirePlatformAdmin}){
 const guard=[authenticatePlatform,requirePlatformAdmin];
 const cloud=cached(()=>storage(),300000);
 const fx=cached(()=>process.env.RENDER==='true'?exchange():Promise.resolve(null),6*3600000);
 const edge=cached(()=>cacheSavings(),900000);
 const render=cached(()=>bandwidth(),900000);
 const schools=cached(async()=>(await pool.query(schoolSql)).rows,60000);
 const database=cached(async()=>({gb:(await pool.query('SELECT pg_database_size(current_database())::float8 / 1e9 AS gb')).rows[0].gb,at:new Date()}),60000);
 const url='/api/platform/resources';
 app.get(url,...guard,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   const connections={busy:pool.totalCount-pool.idleCount,limit:pool.options.max,waiting:pool.waitingCount};
   const latest=(await pool.query('SELECT settings,revision,changed_at FROM platform_resource_budgets ORDER BY revision DESC LIMIT 1')).rows[0];
   const full=req.query.summary!=='1';
   const [db,r2,rows,exchangeRate,cache,traffic]=await Promise.all([
    database().catch(()=>null),cloud(),full?schools():null,fx(),full?edge():null,
    render().then(points=>readUsage(pool,full,points)).catch(()=>null)
   ]);
   const settings={...defaults,...latest?.settings};
   // A legacy budget-only revision has no prices to carry over. Preview the free-tier
   // assumptions without writing a revision or replacing any saved price.
   const starter=!latest||(!Object.hasOwn(latest.settings,'bandwidthLimit')&&
    ['dbCost','webCost','r2Cost'].every(k=>latest.settings[k]==null));
   if(starter)for(const key of fields)if(key!=='budget'&&settings[key]==null)settings[key]=defaults[key];
   res.json({revision:latest?.revision||0,changed_at:latest?.changed_at,starter,settings,db,r2,connections,
    exchangeRate,cache,usage:traffic?.usage??null,history:full?traffic?.history.slice(-192):null,
    schools:rows?.map(({school_id,...school})=>({...school,bytes:traffic?traffic.bySchool[school_id]||0:null}))??null,
    modules:full&&traffic?traffic.byModule:null,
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
    SELECT $1::integer+1,COALESCE((SELECT settings FROM platform_resource_budgets
      WHERE revision=$1),'{}'::jsonb) || $2::jsonb,$3 WHERE $1=COALESCE((SELECT MAX(revision) FROM platform_resource_budgets),0)
    ON CONFLICT DO NOTHING RETURNING revision`,[revision,JSON.stringify(settings),req.auth.userId]);
   if(!result.rowCount)return res.status(409).json({error:'Another administrator saved changes. Reload before editing.'});
   res.json(result.rows[0]);
  }catch{res.status(503).json({error:'Save unconfirmed. Reload and check the saved values.'});}
 });
}
module.exports={registerResources,storage,valid,defaults};
