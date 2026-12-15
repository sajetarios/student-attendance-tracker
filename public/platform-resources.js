'use strict';
const costHour=3600000;
function resourceSummary(data,s){
 const u=data.usage,now=+new Date(data.at),fx=s.fx??data.exchangeRate?.rate;
 const excluded=[];
 const pace=(mb,from)=>{
  if(mb==null||!Number.isFinite(from)||!Number.isFinite(now))return null;
  const end=new Date(u.month);end.setUTCMonth(end.getUTCMonth()+1);
  // A new process should not turn its first few requests into a monthly spike.
  return now-from<costHour?null:mb*(1+Math.max(0,end-now)/(now-from));
 };
 const other=(u?.staging||0)+(u?.preview||0);
 const web=u?.production==null?null:(u.production+other)/1000;
 const expectedWeb=pace(u?.production,u?.observedFrom),expectedDb=pace(u?.db,u?.dbFrom);
 const projected=expectedWeb==null?null:(expectedWeb+other)/1000;
 function variable(name,gb,limit,rate){
  if(rate===0)return 0;
  if(gb==null||!limit||rate==null){excluded.push(name);return 0;}
  if(gb<=limit)return 0;
  if(!fx){excluded.push(name+' (set ₱ per US dollar)');return 0;}
  return Math.round((gb-limit)*rate*fx*100)/100;
 }
 const renderExtra=variable('Render bandwidth',projected,s.bandwidthLimit,s.bandwidthRate);
 const dbExtra=variable('Database transfer',expectedDb==null?null:expectedDb/1000,s.transferLimit,s.transferRate);
 const r2Extra=variable('R2 storage',data.r2?.gb,s.r2Limit,s.r2Rate);
 const costs=[s.dbCost,s.webCost,s.r2Cost];
 const fixed=costs.every(Number.isFinite)?costs.reduce((a,b)=>a+b,0):null;
 const total=fixed==null||('usage' in data&&s.bandwidthRate>0&&s.bandwidthLimit&&(projected===null||(projected>s.bandwidthLimit&&!fx)))?null:Math.round((fixed+renderExtra+dbExtra+r2Extra)*100)/100;
 const items=[
  ['Projected monthly cost',total,s.budget,'₱'],
  [data.provider+' · database',data.db?.gb,s.dbLimit,'GB'],
  [data.web.host+' · process RAM',data.web.mb,s.webLimit,'MiB'],
  ['Cloudflare · R2',data.r2?.gb,s.r2Limit,'GB']
 ];
 if('usage' in data)items.push(
  ['Render · this month',web,s.bandwidthLimit,'GB'],
  ['Database to app',u?.db==null?null:u.db/1000,s.transferLimit,'GB'],
  ['Production today',u?.todayMB,s.dayLimit,'MB']
 );
 const meters=items.map(([name,value,limit,unit])=>{
  const pct=Number.isFinite(value)&&limit?100*value/limit:null;
  return {name,value,limit,unit,pct,level:[90,75,50].find(n=>pct>=n)||0};
 });
 const schools=data.schools||[],weights=schools.reduce((a,b)=>a+Math.max(1,b.learners),0);
 const bytes=schools.reduce((a,b)=>a+(b.bytes||0),0);
 // Cumulative rounding keeps the school allocations equal to the displayed total.
 let amount=0,allocated=0;
 const split=schools.map((row,i)=>{
  const share=Math.max(1,row.learners)/weights;
  const traffic=bytes?(row.bytes||0)/bytes:share;
  const attributable=renderExtra*(expectedWeb>0?expectedWeb/(expectedWeb+other):0);
  amount+=((total||0)-attributable)*share+attributable*traffic;
  const cents=Math.round((i===schools.length-1?total:amount)*100);
  const cost=total===null?null:(cents-allocated)/100;
  allocated=cents;
  return {...row,cost,costPerStudent:cost===null||row.learners<=0?null:cost/row.learners,margin:cost===null||row.price==null?null:row.price-cost};
 });
 return {meters,total,schools:split,fixed,renderExtra,dbExtra,r2Extra,projected,expectedDb,expectedWeb,excluded,fx};
}

// This is a planning scenario, not a provider invoice or an entitlement.
function onboardingScenario(data,s,model,newLearners,price,extraOverhead){
 const learners=model.schools.reduce((sum,row)=>sum+Math.max(0,row.learners),0);
 const round=n=>Math.round(n*100)/100;
 const mrr=round(model.schools.reduce((sum,row)=>sum+(Number.isFinite(row.price)?row.price:0),0));
 const result={learners,mrr,incremental:null,newTotal:null,contribution:null,portfolioMargin:null,limits:[]};
 if(!learners||!Number.isSafeInteger(newLearners)||newLearners<1||newLearners>100000||
  ![price,extraOverhead].every(n=>Number.isFinite(n)&&n>=0)||!Number.isFinite(model.total)||model.excluded.length)return result;
 const ratio=newLearners/learners;
 let additional=extraOverhead;
 const sources=[
  ['Render bandwidth',model.projected,model.expectedWeb==null?null:model.expectedWeb/1000,s.bandwidthLimit,s.bandwidthRate],
  ['Database transfer',model.expectedDb==null?null:model.expectedDb/1000,model.expectedDb==null?null:model.expectedDb/1000,s.transferLimit,s.transferRate],
  ['Cloudflare R2 storage',data.r2?.gb,data.r2?.gb,s.r2Limit,s.r2Rate]
 ];
 for(const [name,current,scalable,limit,rate] of sources){
  if(![current,scalable,limit,rate].every(Number.isFinite)||limit<=0||rate<0)return result;
  const next=current+scalable*ratio;
  if(next>limit)result.limits.push(name);
  const units=Math.max(0,next-limit)-Math.max(0,current-limit);
  if(units>0&&rate>0&&!model.fx)return result;
  additional+=units*rate*(model.fx||0);
 }
 result.incremental=round(additional);
 result.newTotal=round(model.total+additional);
 result.contribution=round(price-additional);
 result.portfolioMargin=round(mrr+price-result.newTotal);
 return result;
}
function optimizationTips(model,data){
 const messages=[];
 for(const m of model.meters.filter(m=>m.level>=75)){
  if(m.name.includes('bandwidth')||m.name.includes('Production')||m.name.includes('Render · this month'))messages.push('Review high-bandwidth modules. Use conditional requests and cache public assets only; keep school records private.');
  else if(m.name.includes('Database to app')||m.name.includes('database'))messages.push('Review large queries, return only needed columns, and batch synchronization. Do not discard pending attendance.');
  else if(m.name.includes('RAM'))messages.push('Profile memory and request concurrency before upgrading the instance.');
  else if(m.name.includes('R2'))messages.push('Review object sizes and approved retention. Never delete required school records or backups automatically.');
  else if(m.name.includes('Projected monthly'))messages.push('Reconcile actual provider bills and review allowances before onboarding more schools.');
 }
 if(data.connections?.waiting>0)messages.push('Database connections are waiting. Inspect pooling and slow queries before increasing concurrency.');
 return [...new Set(messages)];
}

function trafficSeries(history,now,days){
 const span=days===1?costHour:24*costHour,offset=days===1?0:8*costHour;
 const bucket=t=>Math.floor((t+offset)/span)*span-offset;
 const end=bucket(now),count=days===1?24:days;
 const points=Array.from({length:count},(_,i)=>({at:end-(count-i-1)*span,web:null,db:null,other:null}));
 for(const [at,web,db,other] of history||[]){
  const p=points[count-1-(end-bucket(at))/span];
  if(p)for(const [k,n] of Object.entries({web,db,other}))if(Number.isFinite(n))p[k]=(p[k]||0)+n;
 }
 return points;
}
if(typeof module!=='undefined')module.exports={resourceSummary,trafficSeries,onboardingScenario,optimizationTips};
if(typeof window!=='undefined')window.attendigoStaffIdentity.then(user=>{
 if(user?.role!=='SUPER_ADMIN')return;
 const panel=document.querySelector('[data-platform-tab="reliability"]');
 if(!panel)return;
 let host=panel.querySelector('#platformResourceHost');
 if(host?.shadowRoot)return;
 if(!host){
  host=document.createElement('div');
  host.id='platformResourceHost';
  panel.prepend(host);
 }
 // The shadow tree cannot select the dashboard's theme ancestor directly.
 // Supply the System Health palette even if diagnostics never loads.
 const palette=document.createElement('style');
 palette.textContent=`
 html[data-ui-theme="dark"] #platformResourceHost{
  color-scheme:dark;
  --rh-card:#19283a;--rh-border:#34485e;--rh-text:#edf4ff;
  --rh-muted:#b9c9dd;--rh-blue:#90bbff;--rh-green:#6dd9b7;
  --rh-amber:#ffd584;--rh-red:#ff9d9d;--rh-track:#2a3b50;--rh-control:#132235;
 }
 html[data-ui-theme="light"] #platformResourceHost{color-scheme:light}
 `;
 host.replaceChildren(palette);
 const root=host.attachShadow({mode:'open'});
 root.innerHTML=`
 <style>
 :host{display:block;min-width:0;container-type:inline-size;color:var(--rh-text,#172c46);font:400 15px/1.48 Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;margin-bottom:18px;--edge:var(--rh-border,#d8e2ee);--paper:var(--rh-card,#fff);--soft:var(--rh-control,#f8fafd);--accent:var(--brand,#385bdc)}
 *{box-sizing:border-box;min-width:0}
 article{background:var(--paper);border:1px solid var(--edge);border-radius:18px;padding:clamp(14px,2cqi,24px);box-shadow:0 5px 18px #1739660a;overflow-wrap:anywhere}
 header,.row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
 header{border-bottom:1px solid var(--edge);padding-bottom:16px}
 header div{flex:1 1 180px}
 h3,p{margin:0}h3{font-size:22px;letter-spacing:-.5px}
 small,p,label{color:var(--rh-muted,#53677e);font-size:14px}
 .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:18px 0}
 .tile{background:var(--soft);border:1px solid var(--edge);border-radius:14px;padding:16px}
 #meters .tile:first-child{background:linear-gradient(120deg,#2543af,color-mix(in srgb,var(--accent) 42%,#10275a));background-color:#2543af;color:white;border-color:transparent}
 #meters .tile:first-child small{color:#eef5ff}
 #meters .tile:first-child .track{background:#ffffff45}
 #meters .tile{display:flex;flex-direction:column}#meters .tile small:first-child{flex:1}form .row{justify-content:flex-start;margin-top:14px}
 .tile small:first-child{font-weight:600;display:block}
 .tile small:last-child{font-size:13px}
 strong{display:block;font-size:clamp(18px,2.3cqi,24px);letter-spacing:-.4px;margin-top:5px}
 button,input{font:inherit;border-radius:10px;border:1px solid var(--edge);color:inherit;background:var(--soft);min-height:44px;padding:8px 14px}
 button,summary{cursor:pointer;font-weight:650}button:hover{border-color:var(--accent)}button:disabled{opacity:.6}
 :focus-visible{outline:3px solid var(--rh-blue,#245ca5);outline-offset:3px}
 button.primary{background:#2849b5;background:color-mix(in srgb,var(--accent) 42%,#10275a);color:white;border:0}
 input{display:block;width:100%;margin-top:5px;font-size:16px}
 input[type=range]{padding:0;accent-color:var(--accent);margin:0}
 details{border-top:1px solid var(--edge);margin-top:12px}summary{padding:14px 0 4px}summary::marker{color:var(--rh-blue,#245ca5)}
 details[open] summary{margin-bottom:10px}
 .track{height:7px;margin:12px 0 9px;background:var(--rh-track,#e6edf6);border-radius:8px;overflow:hidden}
 .fill{height:100%;background:#33c99f;border-radius:8px;transition:width .35s}
 [data-level="50"] .fill{background:#65aaff}[data-level="75"] .fill{background:#f2ae35}[data-level="90"] .fill{background:#fa716a}
 #alerts,.loss,#error{color:var(--rh-red,#b52f45)}.gain{color:var(--rh-green,#087c65)}
 #alerts:not(:empty),#error:not(:empty){margin:12px 0}
 .school{padding:12px 0;border-bottom:1px solid var(--edge)}
 #schools{max-height:380px;overflow:auto}#stamp{display:block;margin-top:14px;font-size:13px}
 @container(max-width:900px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
 @container(max-width:510px){.grid{gap:9px}.tile{padding:11px}#fields{grid-template-columns:1fr}header p{font-size:13px}.tile small{font-size:13px}h3{font-size:19px}strong{font-size:16px}}
 @container(max-width:335px){.grid{grid-template-columns:1fr}}
 @media(prefers-reduced-motion:reduce){.fill{transition:none}}
 .graphs{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:10px 0}
 .graph{border:1px solid var(--edge);padding:14px;border-radius:14px}
 .graph strong{font-size:18px}
 .plot{height:128px;display:flex;align-items:stretch;gap:2px;margin-top:10px;border-bottom:1px solid var(--edge);background:repeating-linear-gradient(to bottom,var(--edge) 0 1px,transparent 1px 25%)}
 .plot button{padding:0;border:0;flex:1;background:transparent;position:relative;display:flex;flex-direction:column-reverse;align-items:center;border-radius:3px}
 .plot button:hover,.plot button:focus-visible{background:var(--rh-track,#e6edf6)}
 .plot i{width:85%;max-width:34px;background:var(--rh-blue,#375bd3);border-radius:3px 3px 0 0}
 .plot i.db{background:var(--rh-green,#07856e)}.plot i.other{background:#db9222}
 .plot button:disabled{background:repeating-linear-gradient(135deg,transparent 0 5px,var(--edge) 5px 6px);cursor:default}
 .graph output{font-size:13px;display:block;line-height:1.35;margin-top:8px;min-height:38px}
 .segments{display:flex;gap:4px}.segments button{padding:6px 10px;font-size:14px}
 button[aria-pressed=true]{background:#2745ae;color:white}
 .swatch{display:inline-block;width:10px;height:10px;background:#db9222;border-radius:3px;margin:0 4px}
 #estimate{padding:14px;border-radius:12px;background:var(--soft);margin:10px 0}
 #estimate .row{margin-bottom:6px}#estimate strong{font-size:18px}
 #alerts>div{background:color-mix(in srgb,currentColor 6%,transparent);padding:8px 12px;border-radius:10px;margin-bottom:5px}
 #alerts [data-level="50"]{color:var(--rh-blue,#245ca5)}
 #alerts [data-level="75"]{color:var(--rh-amber,#875205)}
 #sources{display:block;margin:7px 0}
 #capacity{margin:10px 0}.school .row{gap:4px}
 .school small{display:block;margin-top:5px}
 #schools .track{margin:8px 0 2px;height:5px}#schools .fill{background:var(--rh-blue,#375bd3)}
 .sub{font-size:13px;margin-top:4px}
 #body>details>summary{font-size:16px}
 @container(max-width:750px){.graphs{grid-template-columns:1fr} .plot{height:100px}}
 @container(max-width:510px){header div{flex-basis:100%}header button{flex:1} .row{gap:6px}button{padding:7px 10px} .graph{padding:10px}.graph output{min-height:20px} .segments{width:100%}.segments button{flex:1}}
 </style>
 <article>
 <header><div><h3>Cost &amp; resources</h3><p id="period">All active schools · Philippine pesos</p></div>
 <button type="button" class="primary" id="configure">Edit budget</button>
 <button id="refresh" type="button" aria-label="Refresh costs and resources">Refresh</button></header>
 <div id="error" role="alert"></div>
 <div id="body" hidden>
 <div class="grid" id="meters"></div>
 <div id="alerts" role="status"></div>
 <div id="estimate"><div class="row"><b id="pace"></b><b id="balance"></b></div>
 <p id="bill"></p><p id="uncertainty" class="sub"></p></div>
 <div class="row"><b>Live usage · Manila time</b>
 <div class="segments" aria-label="Graph period" role="group">
 <button type="button" data-days="1" aria-pressed="true">24 hours</button>
 <button type="button" data-days="7" aria-pressed="false">7 days</button></div></div>
 <div class="graphs">
 <section class="graph"><b>Render traffic</b><strong id="webTotal"></strong>
 <small>Production <i class="swatch"></i> Staging &amp; preview</small>
 <div class="plot" id="webPlot"></div><div class="row" id="webAxis"></div><output id="webDetail"></output></section>
 <section class="graph"><b>Database transfer</b><strong id="dbTotal"></strong>
 <small>PostgreSQL to this app</small>
 <div class="plot" id="dbPlot"></div><div class="row" id="dbAxis"></div><output id="dbDetail"></output></section>
 </div>
 <p class="sub">Tap a bar for details. Stripes mark missing readings. The current period is still filling.</p>
 <p id="coverage"></p>
 <details open><summary>Bandwidth by module</summary><p class="sub">Measured application response bodies this UTC month from the new counter. CDN hits and earlier unclassified traffic are excluded.</p><div id="moduleBreakdown"></div></details>
 <details open><summary>Recommended optimizations</summary><div id="recommendations"></div></details>
 <div class="grid" id="capacity"></div>
 <p id="connections"></p><small id="sources"></small>
 <details id="allocation" open><summary>School costs &amp; break-even prices</summary>
 <p id="split"></p>
 <input type="search" id="filter" placeholder="Find a school" aria-label="Find a school">
 <div id="schools"></div></details>
 <details open><summary>New school &amp; break-even simulator</summary>
 <p>Assumes the current observed traffic per learner, unchanged provider rates and no extra fixed fees except those entered below. This is a scenario, not a bill.</p>
 <div class="grid"><label>New learners <output id="newLearnerCount"></output><input id="newLearners" type="range" min="100" max="5000" step="100" value="1500"></label>
 <label>Monthly school price (₱)<input id="newPrice" type="number" min="0" max="1000000" step="0.01" value="500"></label>
 <label>Additional monthly overhead (₱)<input id="extraOverhead" type="number" min="0" max="1000000" step="0.01" value="0"></label></div>
 <div class="grid" id="scenarioResults" aria-live="polite"></div><p id="scenarioLimits" class="sub"></p></details>
 <details><summary>Compare provider bills (unsaved)</summary><p>Enter actual invoice totals for the same billing period in pesos. This local comparison is not an imported invoice or payment history; entries are not saved.</p>
 <div class="grid"><label>Supabase invoice (₱)<input id="actualDb" type="number" min="0" max="1000000000" step="0.01"></label><label>Render invoice (₱)<input id="actualWeb" type="number" min="0" max="1000000000" step="0.01"></label><label>Cloudflare invoice (₱)<input id="actualCf" type="number" min="0" max="1000000000" step="0.01"></label></div><p id="actualComparison" aria-live="polite"></p></details>
 <details id="edit"><summary>Budget, provider fees &amp; allowances</summary>
 <form><p>Enter monthly base fees in pesos, excluding the usage charges calculated above. Use 0 for free plans. Change any value to preview its effect.</p>
 <div class="grid" id="fees"></div>
 <label>Adjust monthly budget · ₱100 to ₱50,000<input id="slider" type="range" min="100" max="50000" step="100"></label>
 <p>Alerts appear here and beside System Health at 50%, 75% and 90%. Clearing a limit disables its alert and related estimate.</p>
 <div class="grid" id="fields"></div>
 <p>Rates are US dollars per extra GB. Set 0 for a hard limit or a free tier without paid overages. Leave the exchange rate blank for automatic updates.</p>
 <div class="grid" id="rates"></div>
 <div class="row"><button class="primary">Save settings</button><button type="button" id="reset">Discard edits</button><span id="saved" role="status"></span></div></form></details>
 <details><summary>How readings work</summary>
 <p id="basis"></p>
 <p>Monthly totals use UTC. Daily charts and the production target use Manila time. The projection uses the observed production and database pace after an hour, plus other traffic already recorded. It assumes R2 storage stays at its latest size.</p>
 <p>App readings count response bodies and incoming database traffic. They miss network overhead, failed downloads and other Supabase services. Provider readings replace corresponding production hours when available. Credits, taxes, rounding and unmeasured services can change the bill.</p>
 <p id="setup"></p></details>
 <details><summary>Peak traffic calculator</summary>
 <p>Estimated polling traffic if each user sends one request per interval. Excludes scans, retries and page loads.</p>
 <label>Seconds between requests · <output id="seconds"></output><input id="interval" type="range" min="5" max="120" step="5" value="60"></label>
 <div id="traffic" class="grid"></div></details>
 <small id="stamp"></small></div></article>`;
 const $=id=>root.getElementById(id);
 const form=root.querySelector('form');
 const node=(tag,text,cls='')=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n;};
 const number=n=>n==null?'—':n.toLocaleString('en-PH',{maximumFractionDigits:3});
 const money=n=>n==null?'—':n.toLocaleString('en-PH',{style:'currency',currency:'PHP'});
 const time=t=>t&&Number.isFinite(new Date(t).getTime())?new Date(t).toLocaleString('en-PH',{timeZone:'Asia/Manila'}):'unavailable';
 const labels={budget:'Monthly budget · ₱',dbCost:'Supabase · ₱',webCost:'Render · ₱',r2Cost:'Cloudflare · ₱',
  bandwidthLimit:'Render · GB / month',transferLimit:'DB transfer · GB / month',dayLimit:'Production · MB / day',
  dbLimit:'Database · GB',webLimit:'Process RAM · MiB',r2Limit:'R2 bucket · GB',
  bandwidthRate:'Render · $ / GB',transferRate:'DB transfer · $ / GB',r2Rate:'R2 · $ / GB-month',fx:'₱ per US dollar'};
 for(const [key,label] of Object.entries(labels)){
  const l=node('label',label),input=node('input','');
  Object.assign(input,{id:key,type:'number',min:/Cost$|Rate$/.test(key)?'0':'0.001',max:'1000000000',step:'any',placeholder:key==='fx'?'Automatic':'Unset'});
  l.append(input);$(key==='budget'||key.endsWith('Cost')?'fees':key.endsWith('Limit')?'fields':'rates').append(l);
 }
 let data,revision,dirty=false,saving=false,pending=false,timer,delay=30000;
 const read=()=>Object.fromEntries(Object.keys(labels).map(key=>[key,$(key).value===''?null:Number($(key).value)]));
 const visible=()=>!panel.hidden&&panel.getClientRects().length>0;
 const endpoint='/api/platform/resources';
 let days=1,probe,probedAt=0;
 const mb=n=>n==null?'—':n>=1000?number(n/1000)+' GB':n>0&&n<1?number(n*1000)+' KB':number(n)+' MB';
 // A small, credential-free check of public assets when zone analytics are absent.
 async function checkEdge(){
  if(Date.now()-probedAt<900000||!visible()||document.hidden||data?.cache?.status==='Observed')return;
  probedAt=Date.now();
  const statuses=await Promise.all(['/assets/attendigo-login-4k.svg','/fonts/InterVariable.woff2','/assets/admin-campus.webp?v=1'].map(async url=>{
   try{
    const r=await fetch(url,{method:'HEAD',credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)});
    return r.ok?r.headers.get('cf-cache-status'):null;
   }catch{return null;}
  }));
  probe=statuses.filter(Boolean);
  if(data&&!$('body').hidden)edgeTile();
 }
 function edgeTile(){
  const c=data.cache,tile=$('edge');
  if(!tile)return;
  const observed=c?.status==='Observed';
  const pct=observed&&c.bytes?100*c.cachedBytes/c.bytes:null;
  tile.replaceChildren(node('small','Cloudflare · cache'),
   node('strong',observed?mb(c.cachedBytes/1e6):probe?.length?probe.filter(x=>x==='HIT').length+' / '+probe.length+' hits':probe?'Unavailable':'Checking…'),
   node('small',observed?(pct===null?'No traffic':number(pct)+'% of bytes')+' served from cache today (UTC)':'Public file sample only · '+(c?.status||'No analytics')));
 }
 function chart(key,points){
  const slot=$(key+'Plot'),detail=$(key+'Detail'),web=key==='web';
  const label=at=>new Date(at).toLocaleString('en-PH',{timeZone:'Asia/Manila',...(days===1?{hour:'numeric',hour12:true}:{day:'numeric',month:'short'})});
  const value=p=>web?(p.web==null&&p.other==null?null:(p.web||0)+(p.other||0)):p.db;
  const values=points.map(value).filter(Number.isFinite),max=Math.max(...values,0);
  $(key+'Total').textContent=values.length?mb(values.reduce((a,b)=>a+b,0))+' recorded':'Waiting for traffic';
  const focused=slot.contains(root.activeElement)?root.activeElement?.dataset.at:null;
  const nodes=points.map(p=>{
   const button=node('button','');button.type='button';button.dataset.at=p.at;
   const text=label(p.at)+' · '+(value(p)==null?'No reading':web?mb(p.web)+' production · '+mb(p.other)+' other':mb(p.db)+' received');
   button.setAttribute('aria-label',text);button.title=text;button.disabled=value(p)==null;
   for(const k of web?['web','other']:['db']){
    if(p[k]>0){
     const bar=node('i','',k);bar.style.height=(p[k]/max*100)+'%';button.append(bar);
    }
   }
   button.onclick=button.onfocus=button.onmouseenter=()=>{detail.textContent=text;};
   return button;
  });
  slot.replaceChildren(...nodes);
  $(key+'Axis').replaceChildren(...[0,Math.floor(points.length/2),points.length-1].map(i=>node('small',label(points[i].at))));
  const last=nodes.filter(n=>!n.disabled).at(-1);
  detail.textContent=last?.title||'No samples in this period.';
  if(focused)nodes.find(n=>n.dataset.at===focused)?.focus({preventScroll:true});
 }
 const moduleLabels={assets:'Assets and pages',sync:'Offline synchronization',classAttendance:'Class attendance',personnelAttendance:'Personnel attendance',academic:'Academic records',reports:'School reports',learning:'Classroom tools',accounts:'Accounts and portals',scheduling:'Scheduling',platform:'Platform administration',notifications:'Notifications',otherApi:'Other API traffic'};
 function drawIntelligence(model,s){
  const modules=Object.entries(data.modules||{}).filter(([key,n])=>Object.hasOwn(moduleLabels,key)&&Number.isFinite(n)&&n>0).sort((a,b)=>b[1]-a[1]);
  const totalBytes=modules.reduce((sum,[,n])=>sum+n,0);
  $('moduleBreakdown').replaceChildren(...modules.map(([key,n])=>{
   const section=node('div','','school'),line=node('div','','row'),track=node('div','','track'),bar=node('div','','fill');
   line.append(node('b',moduleLabels[key]),node('small',mb(n/1e6)+' · '+number(100*n/totalBytes)+'%'));
   bar.style.width=100*n/totalBytes+'%';track.append(bar);section.append(line,track);return section;
  }));
  if(!modules.length)$('moduleBreakdown').textContent='No classified observations yet. Historical module usage is unknown.';
  const tips=optimizationTips(model,data);
  $('recommendations').replaceChildren(...(tips.length?tips:['No measured utilization warning currently. Continue monitoring provider coverage and bills.']).map(t=>node('p',t,'sub')));
  const amount=id=>$(id).value===''||!$(id).validity.valid?NaN:Number($(id).value);
  const learners=Number($('newLearners').value);$('newLearnerCount').value=number(learners);
  const scenario=onboardingScenario(data,s,model,learners,amount('newPrice'),amount('extraOverhead'));
  const entries=[['Current active plan MRR',scenario.mrr],['Additional infrastructure & overhead',scenario.incremental],['New portfolio monthly cost',scenario.newTotal],['New school contribution / month',scenario.contribution],['Portfolio contribution / month',scenario.portfolioMargin],['Incremental break-even price',scenario.incremental]];
  $('scenarioResults').replaceChildren(...entries.map(([name,value])=>{
   const tile=node('div','','tile');tile.append(node('small',name),node('strong',money(value)));return tile;
  }));
  $('scenarioLimits').textContent=scenario.incremental==null?'A reliable scenario needs observed traffic, active learners, valid provider allowances and a complete cost estimate.':(scenario.limits.length?'Projected allowance exceeded: '+scenario.limits.join(', ')+'. Check possible plan upgrades. ':'')+'MRR is configured active plan revenue, not cash collected. Excludes unentered costs, tax and unmeasured usage.';
  const actuals=['actualDb','actualWeb','actualCf'].map(amount);
  if(!actuals.every(Number.isFinite))$('actualComparison').textContent='Enter all three provider amounts (including zero where applicable).';
  else if(model.total===null||model.excluded.length)$('actualComparison').textContent='Actual total '+money(actuals.reduce((a,b)=>a+b,0))+'; comparison unavailable until the projection is complete.';
  else{
   const actual=actuals.reduce((a,b)=>a+b,0),diff=actual-model.total;
   $('actualComparison').textContent='Actual '+money(actual)+' · projection '+money(model.total)+' · '+money(Math.abs(diff))+(diff>0?' above projection':diff<0?' below projection':' difference');
  }
 }
 function draw(){
  const s=read(),model=resourceSummary(data,s),{meters,schools,total,projected,fixed,excluded}=model,u=data.usage;
  const tileFor=({name,value,limit,unit,pct,level})=>{
   const tile=node('div','','tile'),track=node('div','','track'),fill=node('div','','fill');
   tile.dataset.level=level;
   const display=n=>unit==='₱'?money(n):unit==='GB'?mb(n*1000):number(n)+' '+unit;
   fill.style.width=Math.min(pct||0,100)+'%';track.append(fill);
   tile.append(node('small',name),node('strong',value==null?(unit==='₱'?(fixed==null?'Enter costs':'Pending'):'Unavailable'):display(value)),track,
    node('small',limit?(pct==null?'Limit':Math.floor(pct*10)/10+'% of')+' '+display(limit):'No allowance set'));
   return tile;
  };
  $('meters').replaceChildren(...(meters.length===7?[meters[0],meters[4],meters[6],meters[5]]:meters).map(tileFor));
  const edge=node('div','','tile');edge.id='edge';
  $('capacity').replaceChildren(...meters.slice(1,4).map(tileFor),edge);edgeTile();
  const month=new Date(data.at).toLocaleDateString('en-PH',{month:'long',year:'numeric',timeZone:'UTC'});
  $('period').textContent=month+' · '+schools.length+' active school'+(schools.length===1?'':'s')+' · '+(dirty?'Unsaved preview':data.starter||!data.revision?'Starter estimates':'Saved rates');
  const alerts=meters.filter(m=>m.level).sort((a,b)=>b.level-a.level).map(m=>{
   const item=node('div',m.name+' · '+Math.floor(m.pct)+'% used'+(m.pct>=100?' · Limit reached':' · '+m.level+'% alert'));
   item.dataset.level=m.level;return item;
  });
  if($('alerts').textContent!==alerts.map(a=>a.textContent).join(''))$('alerts').replaceChildren(...alerts);
  $('pace').textContent=projected==null?'Traffic forecast needs one hour of readings':mb(projected*1000)+' projected by month end';
  $('balance').textContent=!s.budget?'Set a monthly budget':total==null?'Estimate pending':money(Math.abs(s.budget-total))+(total>s.budget?' over budget':' left in budget');
  $('balance').className=total>s.budget&&s.budget?'loss':'';
  $('bill').textContent='Base fees '+money(fixed)+' + estimated usage '+money(model.renderExtra+model.dbExtra+model.r2Extra)+' · '+(model.fx?'US$1 = '+money(model.fx)+(s.fx?' (manual)':' · '+data.exchangeRate.date):'Exchange rate unavailable');
  $('uncertainty').textContent=(data.starter||!data.revision?'Check the starter fees and rates. ':'')+(excluded.length?'Pending readings for '+excluded.join(', ')+'. ':'')+'Planning estimate before provider credits and taxes.';
  const points=trafficSeries(data.history,+new Date(data.at),days);
  chart('web',points);chart('db',points);
  $('coverage').textContent=u?'This month · Production '+mb(u.production)+' · Staging '+mb(u.staging)+' · Preview '+mb(u.preview)+'. '+(u.reportedThrough?'Latest Render hour ends '+time(u.reportedThrough)+'. ':'No Render report yet. ')+u.localHours+' hours use app readings. Missing hours are excluded.':'Traffic history unavailable. Refresh to retry.';
  const c=data.connections;
  $('connections').textContent='Database pool · '+c.busy+' of '+c.limit+' busy · '+c.waiting+' waiting';
  $('sources').textContent='Database '+(data.db?time(data.db.at):'unavailable')+' · R2 '+(data.r2.at?time(data.r2.at):data.r2.status)+' · RAM is one app process.';
  $('basis').textContent='Production tracked from '+time(u?.observedFrom)+'. Database transfer tracked from '+time(u?.dbFrom)+'. '+(model.expectedDb!=null?'Estimated database transfer this month '+mb(model.expectedDb)+'. ':'')+'Estimated extra charges · Render '+money(model.renderExtra)+' · Database '+money(model.dbExtra)+' · R2 '+money(model.r2Extra)+'.';
  $('setup').textContent='For Cloudflare totals, configure a read-only analytics token, zone ID, account ID and R2 bucket on the server. The public sample measures individual cache hits only. Provider settings and billing are unchanged.';
  $('split').textContent='Shared costs follow active learner counts (minimum one). Production overages follow measured school traffic when available. Margin uses the active monthly plan price before other expenses.';
  const rows=schools.filter(r=>r.name.toLowerCase().includes($('filter').value.toLowerCase()));
  $('schools').replaceChildren(...rows.map(r=>{
   const box=node('div','','school'),row=node('div','','row');
   row.append(node('b',r.name),node('b',r.cost==null?'Estimate pending':money(r.cost)+' / month'));
   const track=node('div','','track'),fill=node('div','','fill');
   fill.style.width=(total?100*r.cost/total:0)+'%';track.append(fill);
   const footer=node('div','','row');
   footer.append(node('small',number(r.learners)+' learners · '+(r.bytes==null?'Usage unknown':mb(r.bytes/1e6)+' sent')+' · '+(r.price==null?'No active plan':'Plan '+money(r.price))),
    node('span',r.margin==null?'Margin unavailable':money(r.margin)+' margin',r.margin<0?'loss':'gain'));
    if(r.costPerStudent!=null)footer.append(node('small',money(r.costPerStudent)+' per learner / month'));
   box.append(row,track,footer);return box;
  }));
  if(!rows.length)$('schools').textContent='No matching active schools.';
  drawIntelligence(model,s);
   $('stamp').textContent='Sampled '+time(data.at)+' · Manila time · '+(data.changed_at?'Settings saved '+time(data.changed_at):'No settings saved');
 }
 for(const button of root.querySelectorAll('[data-days]'))button.onclick=()=>{
  days=Number(button.dataset.days);
  for(const other of root.querySelectorAll('[data-days]'))other.setAttribute('aria-pressed',String(button===other));
  draw();
 };
 $('configure').onclick=()=>{$('edit').open=true;$('budget').focus();};
 function restore(){
  for(const key in labels)$(key).value=data.settings[key]??'';
  $('slider').value=data.settings.budget??1500;
  revision=data.revision;dirty=false;draw();
 }
 form.oninput=e=>{
  if(e.target===$('slider'))$('budget').value=e.target.value;
  if(e.target===$('budget'))$('slider').value=e.target.value;
  dirty=true;$('saved').textContent='Unsaved';draw();
 };
 $('filter').oninput=draw;
  for(const id of ['newLearners','newPrice','extraOverhead','actualDb','actualWeb','actualCf'])$(id).addEventListener('input',()=>{if(data)drawIntelligence(resourceSummary(data,read()),read());});
 $('reset').onclick=()=>{restore();$('saved').textContent='';};
 $('interval').oninput=()=>{
  const seconds=Number($('interval').value);$('seconds').value=seconds+' s';
  $('traffic').replaceChildren(...[500,1000,3000,6000].map(n=>{
   const tile=node('div','','tile');
   tile.append(node('b',number(n)+' users'),node('p',number(n/seconds)+' requests/s'));
   return tile;
  }));
 };
 $('interval').oninput();
 function badge(label){
  const nav=document.getElementById('platformReliabilityNav');
  if(!nav)return;
  let flag=nav.querySelector('[data-budget]');
  if(!flag){flag=node('span','');flag.dataset.budget='';flag.setAttribute('role','status');nav.append(flag);}
  if(flag.textContent!==label)flag.textContent=label;
  flag.hidden=!label;
 }
 async function refresh(){
  clearTimeout(timer);
  if(document.hidden||pending||saving)return;
  const full=visible();
  pending=true;
  try{
   const res=await fetch(endpoint+(full?'':'?summary=1'),{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!res.ok){if([401,403].includes(res.status)){$('body').hidden=true;data=null;dirty=false;$('schools').replaceChildren();}throw Error();}
   const next=await res.json();
   const meters=resourceSummary(next,next.settings).meters;
   const peak=Math.max(...meters.map(m=>m.level));
   badge(peak?' · '+peak+'% alert':'');
   if(full){
    data=next;$('body').hidden=false;$('error').textContent='';
    if(!dirty)restore();else draw();
    void checkEdge();
   }
   delay=peak>=75||next.connections.waiting?30000:Math.min(delay*2,60000);
  }catch{
   $('error').textContent='Refresh failed. Any previous sample is stale.';
   badge(' · Usage unavailable');delay=Math.min(delay*2,300000);
  }finally{
   pending=false;
   timer=setTimeout(refresh,full!==visible()?0:visible()?delay:300000);
  }
 }
 form.onsubmit=async e=>{
  e.preventDefault();if(saving||pending){$('saved').textContent='Refresh in progress. Try again shortly.';return;}
  saving=true;
  const body=JSON.stringify({revision,settings:read()});
  for(const input of form.elements)input.disabled=true;
  try{
   const res=await fetch(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(12000)});
   if(!res.ok)throw Error(res.status===409?'Settings changed. Discard edits to load the latest values.':'Save unconfirmed. Refresh to verify.');
   revision=(await res.json()).revision;data={...data,revision,starter:false,settings:JSON.parse(body).settings};dirty=false;$('saved').textContent='Saved';
  }catch(error){$('saved').textContent=error.message;}
  finally{saving=false;for(const input of form.elements)input.disabled=false;refresh();}
 };
 $('refresh').onclick=()=>refresh();
 document.getElementById('platformReliabilityRefresh')?.addEventListener('click',()=>refresh());
 new MutationObserver(()=>refresh()).observe(panel,{attributes:true,attributeFilter:['hidden']});
 document.addEventListener('visibilitychange',()=>refresh());
 refresh();
});
