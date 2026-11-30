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
 function card(title,description){const section=el('section',null,'surface-card section-card');section.append(el('h3',title));if(description)section.append(el('p',description,'muted'));holder.append(section);return section;}
 function table(section,head,rows){const wrap=el('div',null,'table-scroll'),table=el('table'),thead=el('thead'),tr=el('tr'),body=el('tbody');for(const h of head)tr.append(el('th',h));thead.append(tr);for(const row of rows){const tr=el('tr');for(const value of row){const td=el('td');if(value instanceof Node)td.append(value);else td.textContent=fmt(value);tr.append(td);}body.append(tr);}if(!rows.length){const tr=el('tr'),td=el('td','No matching observed records.');td.colSpan=head.length;tr.append(td);body.append(tr);}table.append(thead,body);wrap.append(table);section.append(wrap);}
 function metrics(section,rows){table(section,['Indicator','Observed value'],rows);}
 async function api(url,opts={}){const res=await fetch(url,{cache:'no-store',...opts,headers:{'Content-Type':'application/json',...(opts.headers||{})}});if(!res.ok)throw Error('Diagnostics unavailable (HTTP '+res.status+').');return res.json();}
 function action(incident){const box=el('div');for(const [status,label] of [['ACKNOWLEDGED','Acknowledge'],['INVESTIGATING','Investigate']]){if(incident.status===status||incident.status==='RESOLVED')continue;const b=el('button',label,'outline-button compact-button');b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await api('/api/platform/reliability/incidents/'+encodeURIComponent(incident.incident_key),{method:'PATCH',body:JSON.stringify({status})});await load(true);}catch(error){feedback.textContent=error.message;b.disabled=false;}});box.append(b);}return box;}
 function render(data){
  holder.replaceChildren();
  const schools=$('platformReliability_schoolId'),schoolId=schools.value;
  schools.replaceChildren(new Option('All schools',''));
  for(const school of data.schools||[])schools.add(new Option(school.school_name+' · '+school.school_code,school.school_id));
  if([...schools.options].some(x=>x.value===schoolId))schools.value=schoolId;
  const schoolNames=new Map((data.schools||[]).map(x=>[x.school_id,x.school_name]));
  const count=severity=>(data.incidentCounts||[]).find(x=>x.severity===severity)?.n??0;
  const s=data.snapshot?.report,a=s?.application,release=data.release||{},backup=release.backup||{},sync=s?.sync;
  const summary=card('Operational overview',data.stale?'Unavailable or stale — no healthy status inferred.':'Recent server observation. Infrastructure and offline devices may not be fully observable.');
  metrics(summary,[['Last successful sample',date(data.snapshot?.checked_at)],['Open critical incidents',data.stale?null:count('CRITICAL')],['Open high-priority incidents',data.stale?null:count('HIGH')],['Database connectivity',data.stale?'Not currently verified':a?.dbAvailable?'Connected':'Unavailable'],['Database probe (ms)',a?.dbLatencyMs],['API requests in sample',a?.requests],['API 5xx responses',a?.errors],['API responses over 2s',a?.slow],['Average API latency (ms)',a?.averageApiMs],['Session denials (not necessarily errors)',a?.authDenied],['Process memory (MiB)',a?Math.round(a.processRssBytes/1048576):null],['Pool waiting',a?.poolWaiting],['Production release',release.release],['Commit',release.commit],['Provider',release.provider],['Last worker attempt',date(data.lastAttempt)],['Render infrastructure health','Not verified in this module']]);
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
 async function load(force=false){if(busy||panel.hidden||(!force&&Date.now()-loadedAt<60000))return;busy=true;$('platformReliabilityRefresh').disabled=true;feedback.textContent='Checking operational evidence…';try{const qs=new URLSearchParams();for(const id of ['severity','category','status','schoolId','from','to']){const value=$('platformReliability_'+id)?.value;if(value)qs.set(id,value);}render(await api('/api/platform/reliability?'+qs));loadedAt=Date.now();feedback.textContent='Latest available evidence loaded.';}catch(error){holder.replaceChildren();feedback.textContent=error.message;}finally{busy=false;$('platformReliabilityRefresh').disabled=false;}}
 $('platformReliabilityRefresh').addEventListener('click',()=>load(true));
 $('platformReliabilityFilters').addEventListener('submit',event=>{event.preventDefault();void load(true);});
 new MutationObserver(()=>{if(!panel.hidden)void load();}).observe(panel,{attributes:true,attributeFilter:['hidden']});
 if(!panel.hidden)void load();
}).catch(()=>{});
