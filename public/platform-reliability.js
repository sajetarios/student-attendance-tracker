/* Super Admin-only, on-demand operational diagnostics. No school portal UI changes. */
window.attendigoStaffIdentity.then(user=>{
 'use strict';
 if(user?.role!=='SUPER_ADMIN')return;
 const panel=document.querySelector('[data-platform-tab="reliability"]');
 if(!panel)return;
 const $=id=>document.getElementById(id);
 const holder=$('platformReliabilityResults'),feedback=$('platformReliabilityFeedback');
 let busy=false,loadedAt=0;
 const fmt=v=>v==null?'Not verified':String(v);
 const date=v=>v?new Date(v).toLocaleString('en-PH',{timeZone:'Asia/Manila'}):'Not verified';
 const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=String(text);if(cls)node.className=cls;return node;};

 // The dashboard presents observed values only. Session history is not persisted.
 panel.classList.add('reliability-console');
 const style=el('style');
 style.textContent = [
 '.reliability-console{--rh-bg:#101927;--rh-card:#172435;--rh-border:#344458;--rh-text:#edf4ff;--rh-muted:#b3c2d5;--rh-blue:#80b9ff;--rh-green:#68d4b2;--rh-amber:#ffd18a;--rh-red:#ff9d9d;color:var(--rh-text);background:var(--rh-bg);border-radius:18px;padding:clamp(12px,2vw,24px);min-width:0;color-scheme:dark}',
 '.reliability-console :is(h2,h3,h4,strong,label){color:var(--rh-text)}.reliability-console :is(.muted,p,small){color:var(--rh-muted)}',
 '.reliability-console .surface-card,.reliability-console .section-card{background:var(--rh-card);color:var(--rh-text);border:1px solid var(--rh-border);box-shadow:none;border-radius:16px;min-width:0;padding:clamp(12px,1.8vw,20px)}',
 '.reliability-console .section-toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:center}.reliability-console .section-toolbar>div{min-width:0}',
 '.reliability-console #platformReliabilityFilters{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:12px;margin-top:16px;min-width:0}',
 '.reliability-console :is(input:not([type=checkbox]),select,button){box-sizing:border-box;max-width:100%;min-width:0;color:var(--rh-text);background:#111d2c;border:1px solid var(--rh-border);border-radius:9px;min-height:40px}',
 '.reliability-console button{padding:7px 12px;font-weight:650;cursor:pointer}.reliability-console button:disabled{opacity:.55;cursor:wait}.reliability-console button:focus-visible,.reliability-console select:focus-visible,.reliability-console input:focus-visible{outline:2px solid var(--rh-blue);outline-offset:3px}',
 '.reliability-console #platformReliabilityResults{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}.reliability-console #platformReliabilityFeedback{margin:10px 0;overflow-wrap:anywhere}',
 '.rh-status{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:14px;border:1px solid var(--rh-border);background:#121e2d;border-radius:13px;margin:12px 0}.rh-status-copy{display:grid;gap:4px;min-width:0}.rh-status-line{display:flex;gap:9px;align-items:center;font-weight:750}.rh-dot{width:10px;height:10px;flex:0 0 10px;border-radius:50%;background:var(--rh-amber)}.rh-dot[data-state=observed]{background:var(--rh-green)}.rh-dot[data-state=observed][data-auto=true]{animation:rh-pulse 2.4s ease-out infinite}.rh-dot[data-state=error]{background:var(--rh-red)}.rh-auto{display:flex;align-items:center;gap:8px;font-size:14px;min-height:40px}.rh-auto input{accent-color:var(--rh-blue);width:18px;height:18px}',
 '.rh-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr));gap:12px}.rh-kpi{background:var(--rh-card);border:1px solid var(--rh-border);border-radius:15px;padding:16px;min-width:0;display:grid;align-content:start;gap:8px}.rh-kpi-label{font-size:14px;color:var(--rh-muted);font-weight:650}.rh-kpi-value{font-size:clamp(22px,3vw,34px);line-height:1.2;font-weight:780;letter-spacing:-.025em;overflow-wrap:anywhere;color:var(--rh-blue);font-variant-numeric:tabular-nums}.rh-kpi[data-tone=warning] .rh-kpi-value{color:var(--rh-amber)}.rh-kpi[data-tone=critical] .rh-kpi-value{color:var(--rh-red)}.rh-kpi[data-tone=good] .rh-kpi-value{color:var(--rh-green)}.rh-kpi small{font-size:13px;line-height:1.4}',
 '.rh-charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:12px;min-width:0}.rh-chart{background:var(--rh-card);border:1px solid var(--rh-border);padding:16px;border-radius:15px;min-width:0}.rh-chart h3{font-size:17px;margin:0 0 5px}.rh-chart p{font-size:13px;margin:6px 0;line-height:1.5}.rh-chart-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0}.rh-chart-controls select{flex:1 1 160px;width:auto}.rh-chart-svg{width:100%;height:auto;display:block;overflow:visible}.rh-chart-svg text{fill:var(--rh-muted);font-size:11px}.rh-chart-svg .rh-grid{stroke:var(--rh-border);stroke-width:1}.rh-chart-svg .rh-line{fill:none;stroke:var(--rh-blue);stroke-width:3;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}.rh-chart-svg .rh-point{fill:var(--rh-blue);stroke:var(--rh-card);stroke-width:2}.rh-chart-svg .rh-line.rh-enter{stroke-dasharray:1;stroke-dashoffset:1;animation:rh-draw .8s ease-out forwards}.rh-chart-value{font-size:24px;font-weight:750;color:var(--rh-blue);font-variant-numeric:tabular-nums}.rh-bars{display:grid;gap:12px;margin-top:14px}.rh-bar-label{display:flex;justify-content:space-between;gap:12px;overflow-wrap:anywhere;font-size:14px;color:var(--rh-text)}.rh-bar-track{background:#0d1826;border-radius:7px;height:9px;margin-top:6px;overflow:hidden}.rh-bar-fill{height:100%;background:var(--rh-blue);border-radius:7px;transform-origin:left}.rh-bar-fill.rh-enter{animation:rh-grow .7s ease-out}.rh-chart-empty{padding:18px 0;color:var(--rh-muted);font-size:14px}',
 '.reliability-console .table-scroll{overflow:auto;max-width:100%;border:1px solid var(--rh-border);border-radius:10px}.reliability-console table{width:100%;border-collapse:collapse;color:var(--rh-text);background:var(--rh-card);font-size:14px}.reliability-console :is(th,td){background:transparent!important;color:var(--rh-text)!important;border-color:var(--rh-border)!important;padding:10px 12px;vertical-align:top}.reliability-console th{background:#111d2c!important;text-align:left}.reliability-console td{overflow-wrap:anywhere}.reliability-console tr:hover td{background:#1d2e42!important}.reliability-console td button{margin:3px}.reliability-console .rh-detail>summary{cursor:pointer;font-weight:700;color:var(--rh-blue);padding:8px 0}.reliability-console .rh-detail>summary:focus-visible{outline:2px solid var(--rh-blue)}',
 '@keyframes rh-pulse{0%{box-shadow:0 0 0 0 rgba(104,212,178,.45)}75%,100%{box-shadow:0 0 0 8px rgba(104,212,178,0)}}@keyframes rh-draw{to{stroke-dashoffset:0}}@keyframes rh-grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}',
 '@media(prefers-reduced-motion:reduce){.reliability-console *{animation:none!important;transition:none!important}.rh-chart-svg .rh-line.rh-enter{stroke-dashoffset:0}}'
 ].join('\n')+'\n.rh-disclosure>summary{cursor:pointer;font-size:16px;font-weight:700;color:var(--rh-text);padding:4px 0;line-height:1.5}.rh-disclosure>summary::marker{color:var(--rh-blue)}.rh-disclosure[open]>summary{margin-bottom:12px}.rh-evidence-heading{font-size:17px;margin:18px 0 0}.rh-visual-section{display:grid;gap:10px}.rh-visual-section h3{margin:0;font-size:17px}.rh-ring-wrap{display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin:14px 0}.rh-ring{width:116px;height:116px;flex:0 0 116px;transform:rotate(-90deg)}.rh-ring circle{fill:none;stroke-width:12}.rh-ring-track{stroke:var(--rh-border)}.rh-ring-progress{stroke:var(--rh-green);stroke-linecap:round}.rh-ring-progress.rh-enter{animation:rh-ring-in .8s ease-out}@keyframes rh-ring-in{from{stroke-dasharray:0 100}}.rh-ring-value{font-size:28px;font-weight:750;line-height:1.2;color:var(--rh-green)}.rh-visual-label{font-size:14px;color:var(--rh-muted)}.rh-events{display:grid;gap:9px;margin-top:10px}.rh-event{display:grid;gap:5px;padding:12px;border:1px solid var(--rh-border);border-left:4px solid var(--rh-blue);border-radius:9px;overflow-wrap:anywhere}.rh-event[data-severity=CRITICAL]{border-left-color:var(--rh-red)}.rh-event[data-severity=HIGH]{border-left-color:var(--rh-amber)}.rh-event small{line-height:1.4}.rh-event button{margin:3px}.rh-chart-controls select{min-height:44px}';
 panel.prepend(style);
 const status=el('div',null,'rh-status'),statusCopy=el('div',null,'rh-status-copy'),statusLine=el('div',null,'rh-status-line'),dot=el('span',null,'rh-dot'),statusText=el('span','Waiting for evidence'),statusTime=el('small','No sample loaded');
 dot.setAttribute('aria-hidden','true');statusLine.append(dot,statusText);statusCopy.append(statusLine,statusTime);
 const autoLabel=el('label',null,'rh-auto'),auto=el('input');auto.type='checkbox';auto.checked=true;autoLabel.append(auto,el('span','Auto-refresh every 60 seconds'));status.append(statusCopy,autoLabel);holder.before(status);
 let samples=[],sampleScope='',metric='averageApiMs',lastSampleTime=null;
 const metricOptions=[['averageApiMs','Average API latency','ms'],['dbLatencyMs','Database probe','ms'],['requests','API requests',''],['errors','API 5xx responses',''],['slow','Slow API responses','']];
 const number=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
 const displayNumber=v=>number(v)===null?'Not verified':new Intl.NumberFormat('en-PH',{maximumFractionDigits:1}).format(v);
 const visible=()=>!panel.hidden&&panel.getClientRects().length>0&&!document.hidden;
 function setState(state,label,stamp){dot.dataset.state=state;dot.dataset.auto=String(auto.checked&&visible());statusText.textContent=label;statusTime.textContent=stamp;}
 function kpi(parent,label,value,note,tone){const item=el('div',null,'rh-kpi');if(tone)item.dataset.tone=tone;item.append(el('span',label,'rh-kpi-label'),el('strong',value,'rh-kpi-value'),el('small',note));parent.append(item);}
 function svgEl(tag,attrs={}){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;}
 function showTrend(host,animate){
  host.replaceChildren();
  const [key,label,unit]=metricOptions.find(x=>x[0]===metric)||metricOptions[0];
  const points=samples.map(s=>({t:s.t,v:s.values[key]})).filter(x=>number(x.v)!==null);
  if(!points.length){host.append(el('p','No verified samples available for this metric.','rh-chart-empty'));return;}
  const latest=points[points.length-1];
  host.append(el('div',displayNumber(latest.v)+(unit?' '+unit:''),'rh-chart-value'),el('p',date(latest.t)+' · '+points.length+' observed sample'+(points.length===1?'':'s')));
  if(points.length===1){host.append(el('p','First observed sample; the trend will extend when another distinct sample arrives.','rh-chart-empty'));}
  const w=340,h=150,left=42,right=12,top=12,bottom=25,max=Math.max(1,...points.map(p=>p.v)),t0=points[0].t,t1=latest.t;
  const x=p=>points.length===1?(left+w-right)/2:left+(p.t-t0)/Math.max(1,t1-t0)*(w-left-right),y=p=>top+(1-p.v/max)*(h-top-bottom);
  const svg=svgEl('svg',{viewBox:'0 0 '+w+' '+h,class:'rh-chart-svg',role:'img','aria-label':label+' across '+points.length+' observed server samples'});
  for(let i=0;i<=3;i++){const value=max*(1-i/3),yy=top+i*(h-top-bottom)/3;svg.append(svgEl('line',{x1:left,x2:w-right,y1:yy,y2:yy,class:'rh-grid'}));const text=svgEl('text',{x:left-5,y:yy+4,'text-anchor':'end'});text.textContent=displayNumber(value);svg.append(text);}
  const line=svgEl('polyline',{points:points.map(p=>x(p)+','+y(p)).join(' '),class:'rh-line'+(animate?' rh-enter':''),pathLength:1});if(points.length>1)svg.append(line);
  for(const p of points){const point=svgEl('circle',{cx:x(p),cy:y(p),r:points.length===1?6:3.5,class:'rh-point'}),title=svgEl('title');title.textContent=date(p.t)+': '+displayNumber(p.v)+(unit?' '+unit:'');point.append(title);svg.append(point);}
  host.append(svg);
  const detail=el('details',null,'rh-detail');detail.append(el('summary','View chart values'));table(detail,['Observed at','Value'+(unit?' ('+unit+')':'')],points.map(p=>[date(p.t),displayNumber(p.v)]));host.append(detail);
 }
 function dashboard(data,s,a,sync,count){
  const current=!data.stale&&!!data.snapshot&&!!a,ts=Date.parse(data.snapshot?.checked_at),scope=$('platformReliability_schoolId').value;
  if(scope!==sampleScope){samples=[];sampleScope=scope;lastSampleTime=null;}
  const fresh=current&&Number.isFinite(ts)&&ts!==lastSampleTime;
  if(fresh){const values={};for(const [key] of metricOptions)values[key]=number(a[key]);samples=[...samples.filter(p=>p.t!==ts),{t:ts,values}].sort((x,y)=>x.t-y.t).slice(-30);lastSampleTime=ts;}
  setState(current?'observed':'stale',current?'Recent diagnostic sample':'Evidence unavailable or stale','Last server sample: '+date(data.snapshot?.checked_at));
  const cards=el('div',null,'rh-kpis');
  kpi(cards,'Database',current?(a.dbAvailable===true?'Connected':a.dbAvailable===false?'Unavailable':'Not verified'):'Not verified','Latest database probe',current&&a.dbAvailable===true?'good':current&&a.dbAvailable===false?'critical':'warning');
  kpi(cards,'API latency',current&&number(a.averageApiMs)!==null?displayNumber(a.averageApiMs)+' ms':'Not verified','Sample average');
  kpi(cards,'API 5xx',current?displayNumber(a.errors):'Not verified','Responses in sample',current&&number(a.errors)>0?'critical':'');
  kpi(cards,'Critical incidents',current?displayNumber(count('CRITICAL')):'Not verified','Reported open incidents',current&&number(count('CRITICAL'))>0?'critical':'');
  kpi(cards,'High-priority incidents',current?displayNumber(count('HIGH')):'Not verified','Reported open incidents',current&&number(count('HIGH'))>0?'warning':'');
  kpi(cards,'Cloud queue',current?displayNumber(sync?.cloud?.queued):'Not verified','Server-observed sync queue');
  holder.append(cards);
  const charts=el('div',null,'rh-charts'),trend=el('section',null,'rh-chart'),receipt=el('section',null,'rh-chart');
  trend.append(el('h3','Application monitoring'),el('p','Actual distinct server samples collected in this open session (up to 30). No simulated history.'));
  const controls=el('div',null,'rh-chart-controls'),select=el('select');select.setAttribute('aria-label','Select monitoring metric');
  for(const [key,label] of metricOptions)select.add(new Option(label,key));select.value=metric;controls.append(select);trend.append(controls);const chart=el('div');trend.append(chart);showTrend(chart,fresh);select.addEventListener('change',()=>{metric=select.value;showTrend(chart,false);});
  if(!current)trend.append(el('p','Historical session samples only; current evidence is not verified.'));
  receipt.append(el('h3','Attendance synchronization'),el('p','Server receipt outcomes over 24 hours. Counts are not a device success rate.'));
  const rows=current?(sync?.receipts||[]).filter(r=>number(Number(r.n))!==null&&r.n!=null):[];
  if(!rows.length)receipt.append(el('p',current?'No receipt counts available.':'No current verified receipt counts.','rh-chart-empty'));
  else{const bars=el('div',null,'rh-bars'),max=Math.max(1,...rows.map(r=>Number(r.n)));for(const r of rows){const row=el('div'),label=el('div',null,'rh-bar-label'),track=el('div',null,'rh-bar-track'),fill=el('div',null,'rh-bar-fill'+(fresh?' rh-enter':''));label.append(el('span',r.outcome),el('strong',displayNumber(Number(r.n))));fill.style.width=(100*Number(r.n)/max)+'%';track.setAttribute('aria-hidden','true');track.append(fill);row.append(label,track);bars.append(row);}receipt.append(bars);}
  charts.append(trend,receipt);holder.append(charts);

  const secondary=el('div',null,'rh-charts');
  const ready=el('section',null,'rh-chart'),ciVisual=el('section',null,'rh-chart');
  ready.append(el('h3','Offline readiness'),el('p','Connected reports only · current and previous clock hour.'));
  const readyRows=current?(sync?.readiness||[]).filter(x=>number(x.reports)!==null):[];
  const grouped=new Map();
  for(const row of readyRows){const key=String(row.status||'Unknown');grouped.set(key,(grouped.get(key)||0)+Number(row.reports));}
  function drawBars(target,entries){if(!entries.length){target.append(el('p','No current observations available.','rh-chart-empty'));return;}const max=Math.max(1,...entries.map(x=>x[1]));const bars=el('div',null,'rh-bars');for(const [label,value] of entries){const row=el('div'),heading=el('div',null,'rh-bar-label'),track=el('div',null,'rh-bar-track'),fill=el('div',null,'rh-bar-fill'+(fresh?' rh-enter':''));heading.append(el('span',label),el('strong',displayNumber(value)));fill.style.width=(100*value/max)+'%';track.setAttribute('aria-hidden','true');track.append(fill);row.append(heading,track);bars.append(row);}target.append(bars);}
  drawBars(ready,[...grouped]);
  ciVisual.append(el('h3','Release verification'),el('p','Observed CI workflow conclusions; not an uptime or reliability score.'));
  const workflows=Array.isArray(data.ci?.workflows)?data.ci.workflows:[],completed=workflows.filter(w=>String(w.status).toLowerCase()==='completed'),passed=completed.filter(w=>String(w.conclusion).toLowerCase()==='success').length;
  if(completed.length){const wrap=el('div',null,'rh-ring-wrap'),ring=svgEl('svg',{viewBox:'0 0 120 120',class:'rh-ring',role:'img','aria-label':passed+' of '+completed.length+' completed workflows succeeded'});ring.append(svgEl('circle',{cx:60,cy:60,r:47,class:'rh-ring-track'}),svgEl('circle',{cx:60,cy:60,r:47,pathLength:100,'stroke-dasharray':(100*passed/completed.length)+' 100',class:'rh-ring-progress'+(fresh?' rh-enter':'')}));const words=el('div');words.append(el('div',passed+' / '+completed.length,'rh-ring-value'),el('p','Completed workflows passed'),el('small',workflows.length+' reported workflows · '+fmt(data.ci?.status)));wrap.append(ring,words);ciVisual.append(wrap);}else ciVisual.append(el('p','No completed workflow results verified.','rh-chart-empty'));
  secondary.append(ready,ciVisual);holder.append(secondary);
  const overview=el('div',null,'rh-charts'),integrityCard=el('section',null,'rh-chart'),incidentCard=el('section',null,'rh-chart');
  integrityCard.append(el('h3','Attendance integrity'),el('p','Read-only diagnostic findings. Zero findings is not proof of perfect accuracy.'));
  const integrityRows=current?Object.entries(scope?(s?.integrityBySchool?.[scope]||{}):(s?.integrity||{})).filter(([,v])=>number(v)!==null).map(([key,value])=>[key.replace(/([A-Z])/g,' $1'),Number(value)]):[];
  drawBars(integrityCard,integrityRows);
  incidentCard.append(el('h3','Incident activity'),el('p','Latest matching incidents · open detailed evidence for the full audit records.'));
  const incidents=(data.incidents||[]).slice(0,4);
  if(incidents.length){const events=el('div',null,'rh-events');for(const item of incidents){const event=el('article',null,'rh-event');event.dataset.severity=item.severity;event.append(el('strong',item.severity+' · '+item.status),el('span',item.description),el('small',date(item.last_seen)),action(item));events.append(event);}incidentCard.append(events);}else incidentCard.append(el('p',data.stale?'Current evidence unavailable.':'No matching incident records.','rh-chart-empty'));
  overview.append(integrityCard,incidentCard);holder.append(overview);

 }

 function card(title,description){const section=el('details',null,'surface-card section-card rh-disclosure');section.open=openDetails.has(title);section.dataset.detailKey=title;section.append(el('summary',title));if(description)section.append(el('p',description,'muted'));holder.append(section);return section;}
 function table(section,head,rows){const wrap=el('div',null,'table-scroll'),table=el('table'),thead=el('thead'),tr=el('tr'),body=el('tbody');for(const h of head)tr.append(el('th',h));thead.append(tr);for(const row of rows){const tr=el('tr');for(const value of row){const td=el('td');if(value instanceof Node)td.append(value);else td.textContent=fmt(value);tr.append(td);}body.append(tr);}if(!rows.length){const tr=el('tr'),td=el('td','No matching observed records.');td.colSpan=head.length;tr.append(td);body.append(tr);}table.append(thead,body);wrap.append(table);section.append(wrap);}
 function metrics(section,rows){table(section,['Indicator','Observed value'],rows);}
 async function api(url,opts={}){const res=await fetch(url,{cache:'no-store',...opts,headers:{'Content-Type':'application/json',...(opts.headers||{})}});if(!res.ok)throw Error('Diagnostics unavailable (HTTP '+res.status+').');return res.json();}
 function action(incident){const box=el('div');for(const [status,label] of [['ACKNOWLEDGED','Acknowledge'],['INVESTIGATING','Investigate']]){if(incident.status===status||incident.status==='RESOLVED')continue;const b=el('button',label,'outline-button compact-button');b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await api('/api/platform/reliability/incidents/'+encodeURIComponent(incident.incident_key),{method:'PATCH',body:JSON.stringify({status})});await load(true);}catch(error){feedback.textContent=error.message;b.disabled=false;}});box.append(b);}return box;}
 let openDetails=new Set();
 function render(data){
  openDetails=new Set([...holder.querySelectorAll('details[data-detail-key][open]')].map(n=>n.dataset.detailKey));
  holder.replaceChildren();
  const schools=$('platformReliability_schoolId'),schoolId=schools.value;
  schools.replaceChildren(new Option('All schools',''));
  for(const school of data.schools||[])schools.add(new Option(school.school_name+' · '+school.school_code,school.school_id));
  if([...schools.options].some(x=>x.value===schoolId))schools.value=schoolId;
  const schoolNames=new Map((data.schools||[]).map(x=>[x.school_id,x.school_name]));
  const count=severity=>(data.incidentCounts||[]).find(x=>x.severity===severity)?.n??0;
  const s=data.snapshot?.report,a=s?.application,release=data.release||{},backup=release.backup||{},sync=s?.sync;
  dashboard(data,s,a,sync,count);
  const evidence=el('h3','Detailed evidence & audit records','rh-evidence-heading');holder.append(evidence);
  const summary=card('Operational overview',data.stale?'Unavailable or stale — no healthy status inferred.':'Recent server observation. Infrastructure and offline devices may not be fully observable.');
  metrics(summary,[['Last successful sample',date(data.snapshot?.checked_at)],['Open critical incidents',data.stale?null:count('CRITICAL')],['Open high-priority incidents',data.stale?null:count('HIGH')],['Database connectivity',data.stale||a?.dbAvailable==null?'Not currently verified':a.dbAvailable?'Connected':'Unavailable'],['Database probe (ms)',a?.dbLatencyMs],['API requests in sample',a?.requests],['API 5xx responses',a?.errors],['API responses over 2s',a?.slow],['Average API latency (ms)',a?.averageApiMs],['Session denials (not necessarily errors)',a?.authDenied],['Process memory (MiB)',a?Math.round(a.processRssBytes/1048576):null],['Pool waiting',a?.poolWaiting],['Production release',release.release],['Commit',release.commit],['Provider',release.provider],['Last worker attempt',date(data.lastAttempt)],['Render infrastructure health','Not verified in this module']]);
  const inc=card('Operational incidents','Latest 100 matching incidents. Acknowledgment is not resolution. Condition-cleared events are verified observations, not claimed repair actions.');
  table(inc,['Reference','School','Severity','Category','Finding','Status','Last observed','Observations','Action'],(data.incidents||[]).map(x=>[x.incident_key,x.school_id?(schoolNames.get(x.school_id)||'Previously registered school'):'Platform-wide',x.severity,x.category,x.description,x.status,date(x.last_seen),x.observations,action(x)]));
  const history=card('Incident and recovery history','Most recent journal entries per incident (maximum 50).');
  table(history,['Reference','Action','Timestamp'],(data.incidents||[]).flatMap(x=>(x.history||[]).slice(-3).map(h=>[x.incident_key,h.action,date(h.at)])));
  const syncCard=card('Attendance synchronization','Server receipts over 24 hours. Disconnected device queues cannot be observed. Receipt outcomes are not a per-device success rate.');
  const receiptRows=(sync?.receipts||[]).map(x=>[x.outcome,x.n,date(x.latest)]);
  table(syncCard,['Receipt outcome','Count','Latest'],receiptRows);
  metrics(syncCard,[['Server cloud queue',sync?.cloud?.queued],['Old repeated server retries',sync?.cloud?.old_retry],['Disconnected devices','Unknown until connected']]);
  const provision=card('Offline provisioning','Aggregated connected readiness reports for the current and previous clock hour, not unique devices.');
  table(provision,['Role','Status','Reports','Latest bucket'],(sync?.readiness||[]).map(x=>[x.role,x.status,x.reports,date(x.latest)]));
  const integrity=card('Read-only attendance integrity',s?.scope||'No diagnostic sample available.');
  metrics(integrity,Object.entries(s?.integrity||{}).map(([k,v])=>[k.replace(/([A-Z])/g,' $1'),schoolId?(s?.integrityBySchool?.[schoolId]?.[k]??0):v]));
  const rec=card('Controlled recovery','Existing native synchronization and provisioning recovery remain unchanged. Diagnostic sampling is single-flight with bounded backoff.');
  metrics(rec,[['Prior diagnostic failures before successful sample',s?.recovery?.previousDiagnosticFailures],['Current diagnostic state',data.lastError|| (data.stale?'Not verified':'Recent sample')],['Attendance data mutation','None']]);
  const backups=card('Database backup & recovery',backup.note);
  metrics(backups,[['Provider',release.provider],['Encrypted backup tooling',backup.encryptedBackupTool?'Present':'Not verified'],['Independent destination configured',backup.independentDestinationConfigured?'Configured; upload not verified':'Not verified'],['Last successful backup',date(backup.lastSuccessfulBackup)],['Retention',backup.retention],['Last restore test',date(backup.lastRestoreTest)],['RPO',backup.rpo],['RTO',backup.rto]]);
  const ci=card('Regression and release verification',data.ci?.note||'Exact production commit workflow results when available.');
  metrics(ci,[['Verification status',data.ci?.status],['Last checked',date(data.ci?.checkedAt)],['Individual test counts','Not verified by this endpoint'],['Render deployment','Verify in Render dashboard']]);
  table(ci,['Workflow','Status','Conclusion'],(data.ci?.workflows||[]).map(x=>[x.name,x.status,x.conclusion]));
 }
 async function load(force=false){if(busy||panel.hidden||(!force&&Date.now()-loadedAt<60000))return;busy=true;$('platformReliabilityRefresh').disabled=true;feedback.textContent='Checking operational evidence…';try{const qs=new URLSearchParams();for(const id of ['severity','category','status','schoolId','from','to']){const value=$('platformReliability_'+id)?.value;if(value)qs.set(id,value);}render(await api('/api/platform/reliability?'+qs));loadedAt=Date.now();feedback.textContent='Latest available evidence loaded.';}catch(error){holder.replaceChildren();setState('error','Diagnostics unavailable','Current system status is not verified');feedback.textContent=error.message;}finally{busy=false;$('platformReliabilityRefresh').disabled=false;}}
 $('platformReliabilityRefresh').addEventListener('click',()=>load(true));
 $('platformReliabilityFilters').addEventListener('submit',event=>{event.preventDefault();void load(true);});
 new MutationObserver(()=>{if(!panel.hidden)void load();}).observe(panel,{attributes:true,attributeFilter:['hidden']});
 auto.addEventListener('change',()=>{dot.dataset.auto=String(auto.checked&&visible());if(auto.checked&&visible())void load();});
 document.addEventListener('visibilitychange',()=>{dot.dataset.auto=String(auto.checked&&visible());if(auto.checked&&visible())void load();});
 setInterval(()=>{dot.dataset.auto=String(auto.checked&&visible());if(auto.checked&&visible()&&!holder.contains(document.activeElement)&&!$('platformReliabilityFilters').contains(document.activeElement))void load();},60000);
 if(!panel.hidden)void load();
}).catch(()=>{});
