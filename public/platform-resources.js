'use strict';
function resourceSummary(data,s){
 const costs=[s.dbCost,s.webCost,s.r2Cost];
 const total=costs.every(Number.isFinite)?costs.reduce((a,b)=>a+b,0):null;
 const meters=[
  ['Monthly estimate',total,s.budget,'₱'],
  [data.provider+' · database',data.db?.gb,s.dbLimit,'GB'],
  [data.web.host+' · process RAM',data.web.mb,s.webLimit,'MiB'],
  ['Cloudflare · R2',data.r2.gb,s.r2Limit,'GB']
 ].map(([name,value,limit,unit])=>{
  const pct=Number.isFinite(value)&&limit?100*value/limit:null;
  return {name,value,limit,unit,pct,level:[90,75,50].find(n=>pct>=n)||0};
 });
 const schools=data.schools||[];
 const weight=schools.reduce((a,b)=>a+Math.max(1,b.learners),0);
 return {meters,total,schools:schools.map(row=>{
  const cost=total===null?null:total*Math.max(1,row.learners)/weight;
  return {...row,cost,margin:cost===null||row.price==null?null:row.price-cost};
 })};
}
if(typeof module!=='undefined')module.exports={resourceSummary};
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
  --rh-red:#ff9d9d;--rh-track:#2a3b50;--rh-control:#132235;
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
 </style>
 <article>
 <header><div><h3>Cost &amp; resources</h3><p>Monthly estimates in pesos · All active schools</p></div><button id="refresh" type="button" aria-label="Refresh costs and resources">Refresh</button></header>
 <div id="error" role="alert"></div>
 <div id="body" hidden>
 <div class="grid" id="meters"></div>
 <div id="alerts" role="status"></div>
 <p id="connections"></p><small id="sources"></small>
 <details id="edit"><summary>Set budget &amp; allowances</summary>
 <form><p>Enter expected monthly bills, including fixed fees. Use 0 for free plans. A blank allowance turns off that alert.</p>
 <div class="grid" id="fields"></div>
 <label>Adjust monthly budget · ₱100 to ₱50,000<input id="slider" type="range" min="100" max="50000" step="100"></label>
 <p>Alerts appear here and beside System Health at 50%, 75% and 90%. Limits only control alerts.</p>
 <div class="row"><button class="primary">Save settings</button><button type="button" id="reset">Discard edits</button><span id="saved" role="status"></span></div></form></details>
 <details><summary>School costs &amp; break-even prices</summary>
 <p>Monthly costs are split by active learner count, with a minimum weight of one per school. Margin uses the current active plan price before other expenses. Billing and payments stay unchanged.</p>
 <input type="search" id="filter" placeholder="Find a school" aria-label="Find a school">
 <div id="schools"></div></details>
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
 const labels={budget:'Monthly budget · ₱',dbCost:'Supabase · ₱',webCost:'Render · ₱',r2Cost:'Cloudflare · ₱',dbLimit:'Database · GB',webLimit:'Process RAM · MiB',r2Limit:'R2 bucket · GB'};
 for(const [key,label] of Object.entries(labels)){
  const l=node('label',label),input=node('input','');
  Object.assign(input,{id:key,type:'number',min:key.endsWith('Cost')?'0':'0.001',max:'1000000000',step:'any',placeholder:'Unset'});
  l.append(input);$('fields').append(l);
 }
 let data,revision,dirty=false,saving=false,pending=false,timer,delay=30000;
 const read=()=>Object.fromEntries(Object.keys(labels).map(key=>[key,$(key).value===''?null:Number($(key).value)]));
 const visible=()=>!panel.hidden&&panel.getClientRects().length>0;
 const endpoint='/api/platform/resources';
 function draw(){
  const {meters,schools}=resourceSummary(data,read());
  $('meters').replaceChildren(...meters.map(({name,value,limit,unit,pct,level})=>{
   const tile=node('div','','tile'),track=node('div','','track'),fill=node('div','','fill');
   tile.dataset.level=level;
   const display=n=>unit==='₱'?money(n):number(n)+' '+unit;
   fill.style.width=Math.min(pct||0,100)+'%';track.append(fill);
   tile.append(node('small',name),node('div',''),node('strong',value==null?(unit==='₱'?'Enter costs':'Unavailable'):display(value)),track,
     node('small',limit?(pct==null?'Limit':Math.floor(pct*10)/10+'% of')+' '+display(limit):'No allowance set'));
   return tile;
  }));
  const alerts=meters.filter(m=>m.level).map(m=>m.name+' reached '+m.level+'%');
  const message=(dirty?'Unsaved preview · ':'')+alerts.join('  •  ');
  if($('alerts').textContent!==message)$('alerts').textContent=message;
  const c=data.connections;
  $('connections').textContent='Database pool · '+c.busy+' of '+c.limit+' busy · '+c.waiting+' waiting';
  $('sources').textContent='Database '+(data.db?time(data.db.at):'unavailable')+' · R2 '+(data.r2.at?data.r2.bucketName+' · '+time(data.r2.at):data.r2.status)+' · RAM is one app process.';
  const rows=schools.filter(r=>r.name.toLowerCase().includes($('filter').value.toLowerCase()));
  $('schools').replaceChildren(...rows.map(r=>{
   const box=node('div','','school'),row=node('div','','row');
   row.append(node('b',r.name),node('span',r.margin==null?'Margin unavailable':money(r.margin)+' margin',r.margin<0?'loss':'gain'));
   box.append(row,node('small',number(r.learners)+' learners · '+(r.price==null?'No active plan':'Plan '+money(r.price))+' · Break-even '+money(r.cost)));
   return box;
  }));
  if(!rows.length)$('schools').textContent='No matching active schools.';
  $('stamp').textContent='Sampled '+time(data.at)+' · Manila time · '+(data.changed_at?'Settings saved '+time(data.changed_at):'No settings saved');
 }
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
   if(!res.ok){if([401,403].includes(res.status)){$('body').hidden=true;data=null;dirty=false;}throw Error();}
   const next=await res.json();
   const meters=resourceSummary(next,next.settings).meters;
   const peak=Math.max(...meters.map(m=>m.level));
   badge(peak?' · '+peak+'% alert':'');
   if(full){
    data=next;$('body').hidden=false;$('error').textContent='';
    if(!dirty)restore();else draw();
    if(!revision&&!dirty&&!$('edit').open&&!$('edit').dataset.shown){$('edit').open=true;$('edit').dataset.shown='1';}
   }
   delay=peak>=75||next.connections.waiting?30000:Math.min(delay*2,180000);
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
   revision=(await res.json()).revision;dirty=false;$('saved').textContent='Saved';
  }catch(error){$('saved').textContent=error.message;}
  finally{saving=false;for(const input of form.elements)input.disabled=false;refresh();}
 };
 $('refresh').onclick=()=>refresh();
 document.getElementById('platformReliabilityRefresh').addEventListener('click',()=>refresh());
 new MutationObserver(()=>refresh()).observe(panel,{attributes:true,attributeFilter:['hidden']});
 document.addEventListener('visibilitychange',()=>refresh());
 refresh();
});
