'use strict';
const day=86400000;
const iso=t=>new Date(t).toISOString();
const number=x=>Number.isFinite(x)&&x>=0;
const timeout=()=>({signal:AbortSignal.timeout(3500),redirect:'error'});

// Only fixed destinations. No application or tenant data is sent for FX.
async function exchange(request=fetch,now=Date.now()){
 try{
  const res=await request('https://api.frankfurter.dev/v2/rate/USD/PHP',timeout());
  if(res.ok){
   const {base,quote,rate,date}=await res.json();
   const age=now-Date.parse(date);
   if(base==='USD'&&quote==='PHP'&&number(rate)&&rate>0&&rate<1000&&age>=0&&age<7*day)
    return {rate,date};
  }
 }catch{}
 return null;
}

async function cacheSavings(env=process.env,request=fetch,now=Date.now()){
 const {ATTENDIGO_CF_ZONE_ID:zone,ATTENDIGO_CF_ANALYTICS_TOKEN:token}=env;
 if(!zone||!token)return {status:'Not connected'};
 const date=iso(now).slice(0,10);
 const query=`query Cache($zone: string!, $date: Date!) {
  viewer { zones(filter: {zoneTag: $zone}) {
   httpRequests1dGroups(limit: 1, filter: {date: $date}) {
    sum { bytes cachedBytes requests cachedRequests }
   }
  }}
 }`;
 try{
  const res=await request('https://api.cloudflare.com/client/v4/graphql',{
   ...timeout(),method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
   body:JSON.stringify({query,variables:{zone,date}})
  });
  if(res.ok){
   const body=await res.json(),sum=body.data?.viewer?.zones?.[0]?.httpRequests1dGroups?.[0]?.sum;
   if(!body.errors?.length&&sum){
    const {bytes,cachedBytes,requests,cachedRequests}=sum;
    if([bytes,cachedBytes,requests,cachedRequests].every(number)&&cachedBytes<=bytes&&cachedRequests<=requests)
     return {status:'Observed',date,bytes,cachedBytes,requests,cachedRequests};
   }
  }
 }catch{}
 return {status:'Unavailable'};
}

async function bandwidth(env=process.env,request=fetch,now=Date.now()){
 const token=env.ATTENDIGO_RENDER_READ_TOKEN,resource=env.ATTENDIGO_RENDER_SERVICE_ID||env.RENDER_SERVICE_ID;
 if(!token||!/^srv-[a-z0-9]+$/.test(resource||''))return [];
 const end=Math.floor(now/3600000)*3600000,start=end-7*day;
 try{
  const params=new URLSearchParams({resource,startTime:iso(start),endTime:iso(end)});
  const res=await request('https://api.render.com/v1/metrics/bandwidth?'+params,{
   ...timeout(),headers:{Accept:'application/json',Authorization:'Bearer '+token}
  });
  if(!res.ok)return [];
  const series=await res.json();
  if(!Array.isArray(series)||series.length!==1||series[0].unit?.toLowerCase()!=='mb')return [];
  return series[0].values.filter(p=>number(p.value)&&Date.parse(p.timestamp)>start&&Date.parse(p.timestamp)<=end&&
   Date.parse(p.timestamp)%3600000===0).map(p=>({hour_end:p.timestamp,production_mb:p.value}));
 }catch{return [];}
}
module.exports={exchange,cacheSavings,bandwidth};
