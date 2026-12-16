'use strict';
(() => {
 const $=id=>document.getElementById(id);
 const themePicker=$('themePreference');
 if(themePicker){
  themePicker.value=document.documentElement.dataset.theme||'light';
  themePicker.addEventListener('change',()=>{
   const selected=themePicker.value;
   if(!['light','dark','system'].includes(selected))return;
   document.documentElement.dataset.theme=selected;
   try{localStorage.setItem('attendigo.principal.theme',selected);}catch(_){}
  });
 }
 const MAX_AGE_DAYS=365;
 const fmt=v=>Number.isFinite(Number(v))?new Intl.NumberFormat('en-PH').format(Number(v)):'—';
 const toDay=when=>{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(when);
  const p=Object.fromEntries(parts.map(t=>[t.type,t.value]));
  return p.year+'-'+p.month+'-'+p.day;
 };
 const today=toDay(new Date());
 const minDate=new Date(Date.parse(today+'T00:00:00Z')-MAX_AGE_DAYS*86400000).toISOString().slice(0,10);
 let latest=null,classImpact=null,abort=null,sequence=0,activeSection='overview',currentRole=null,currentUserId=null;
 let badgeUser=null,badgeOnline=false;
 async function revokeAndRedirectToLogin(){
  window.__attendigoVerifiedSession=null;
  window.AttendigoOfflineAccount?.clear?.();
  try{await window.AttendigoOfflineLifecycle?.revokeAll?.();}catch{}
  for(const key of ['schoolAttendance.accessToken','schoolAttendance.user','schoolAttendance.expiresAt']){
   try{sessionStorage.removeItem(key);}catch{}
  }
  window.location.replace('/portal-login.html');
 }
 const sidebar=$('principalSidebar'),menuToggle=$('principalMenuToggle');
 const mobileMenu=window.matchMedia('(max-width: 860px)');
 const buttons=[...$('principalNavigation').querySelectorAll('button[data-section]')];
 const sectionMap={overview:'overviewPanel',departments:'departmentsPanel',
  staff:'staffPanel',priorities:'prioritiesPanel',definitions:'definitionsPanel',badge:'badgePanel',personal:'personalPanel',students:'studentsPanel',calendar:'calendarPanel',security:'securityPanel',reports:'reportsPanel',notifications:'notificationsPanel',assistant:'assistantPanel'};
 function syncMenuLayout(){
  const active=document.activeElement;
  sidebar.open=!mobileMenu.matches;
  if(mobileMenu.matches&&sidebar.contains(active))menuToggle.focus({preventScroll:true});
  if(!mobileMenu.matches&&active===menuToggle)sidebar.querySelector('[aria-current="page"]')?.focus();
 }
 syncMenuLayout();
 mobileMenu.addEventListener('change',syncMenuLayout);
 sidebar.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!mobileMenu.matches||!sidebar.open)return;
  event.preventDefault();
  sidebar.open=false;
  menuToggle.focus({preventScroll:true});
 });
 function status(message,state='info'){
  const el=$('feedback');
  el.textContent=message;el.dataset.state=state;
 }
 function selectReviewQueue(id){
  for(const button of document.querySelectorAll('.principal-review-shortcuts [aria-controls]')){
   const panel=$(button.getAttribute('aria-controls'));
   const selected=panel.id===id;
   panel.hidden=!selected;
   button.setAttribute('aria-pressed',String(selected));
   if(selected && panel instanceof HTMLDetailsElement)panel.open=true;
  }
 }
 function switchSection(name){
  if(!sectionMap[name])return;
  activeSection=name;
  for(const button of buttons){
   const selected=button.dataset.section===name;
   button.classList.toggle('is-active',selected);
   button.setAttribute('aria-pressed',String(selected));
   if(selected){
    button.setAttribute('aria-current','page');
    $('principalCurrentSection').textContent=button.querySelector('.nav-label').textContent;
   }else button.removeAttribute('aria-current');
  }
  for(const [key,id] of Object.entries(sectionMap))$(id).hidden=key!==name;
  window.AttendigoModuleLayout?.principal(name,$(sectionMap[name]));
  if(name==='priorities')selectReviewQueue('principalObCenter');
  if(name==='personal')$('principalPersonalRequests').open=false;
  if(name==='staff'&&latest)$('staffSearch').focus({preventScroll:true});
  if(name==='personal'){void loadPersonal();void loadSdoRequests();}
  if(name==='badge')updateBadgeAccess();
  if(name==='notifications')document.dispatchEvent(new Event('attendigo:principal-inbox-open'));
  if(name==='priorities'&&currentRole==='PRINCIPAL'){void loadObApprovals();void loadLeaveApprovals();}
  if(name==='calendar'&&currentRole==='PRINCIPAL')void loadMemoAdmin();
  if(['personal','calendar','security'].includes(name))void loadWorkspace();
 }
 function csvSafe(value){
  const raw=String(value??'').replace(/\r|\n/g,' ');
  return '"'+(/^[\s]*[=+\-@]/.test(raw)?"'"+raw:raw).replace(/"/g,'""')+'"';
 }
 function errorText(error){
  return error?.message||'Data could not be loaded.';
 }
 function make(tag,cls,textContent){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(textContent!==undefined)el.textContent=String(textContent);
  return el;
 }
 function numeric(v){return Math.max(0,Number(v)||0);}
 function countLabel(value,label){
  return fmt(value)+' '+label;
 }
 async function getSession(){
  const response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
  if([401,403,428].includes(response.status)){await revokeAndRedirectToLogin();return null;}
  if(!response.ok)throw Error('Could not verify your staff session ('+response.status+').');
  const data=await response.json();
  if(data.user?.mustChangePassword){
   window.location.replace('/force-password-change.html');return null;
  }
  if(data.user?.role!=='PRINCIPAL'){
   if(data.user?.role==='SCHOOL_ADMIN'){window.location.replace('/portal.html');return null;}
   throw Error('This school leadership dashboard requires a Principal account.');
  }
  $('roleBadge').textContent='Principal · School oversight';
  return data.user;
 }
 function applyDepartmentOptions(data){
  const select=$('departmentFilter'),previous=select.value;
  const known=new Set((data.departments||[]).map(d=>d.departmentId));
  if(select.options.length===1){
   select.replaceChildren(new Option('All departments',''));
   for(const dep of data.departments||[])select.add(new Option(dep.name,dep.departmentId));
  }
  if(previous&&known.has(previous))select.value=previous;
 }
 function applyMetrics(data){
  window.AttendigoPalette?.apply(data.school?.brandColor);
  const m=data.metrics||{},en=data.enrollment||{};
  $('schoolTitle').textContent=data.school?.schoolName||'School leadership dashboard';
  $('schoolCode').textContent='School '+(data.school?.schoolCode||'');
  const d=new Date(data.generatedAt);
  $('generatedAt').textContent='Updated '+(Number.isFinite(d.getTime())?
   new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(d):'time unavailable');
  $('heroPending').textContent='—';
  $('principalReportVerified').textContent=fmt(m.verifiedDtrSlots);
  $('principalReportPending').textContent=fmt(m.pendingDtrSlots);
  $('principalReportClassQr').textContent=fmt(m.acceptedClassCheckins);
  $('principalReportWorkflows').textContent=fmt(data.approvals?.totalPending);
  $('principalReportingScope').textContent='School date '+data.schoolDate+' · Last '+data.trendDays+' days in the DTR trend chart';
  $('principalSchoolAlerts').textContent=fmt(m.pendingDtrSlots)+' DTR slots pending verification; instructional coverage exceptions are checked separately. Use Approvals to review actionable OB requests; other workflow counts are informational.';
  $('studentSummaryActive').textContent=fmt(data.enrollment?.activeStudentRecords);
  $('studentSummaryCheckins').textContent=fmt(m.acceptedClassCheckins);
  $('actionInboxSummary').textContent=fmt(data.approvals?.totalPending)+' pending leave/OB requests across review stages · '+fmt(m.pendingDtrSlots)+' pending DTR slots.';
  $('withVerifiedPunch').textContent=fmt(m.withVerifiedPunch);
  $('staffTrackedDescription').textContent='Of '+fmt(m.trackedStaff)+' tracked active staff';
  $('pendingDtrSlots').textContent=fmt(m.pendingDtrSlots);
  $('activeStudentRecords').textContent=fmt(en.activeStudentRecords);
  $('acceptedClassCheckins').textContent=fmt(m.acceptedClassCheckins);
 }
 function renderTrend(data){
  const host=$('trendChart');
  const rows=Array.isArray(data.trends)?data.trends:[];
  const signature=JSON.stringify([$('reportDate').value,rows]);
  if(host.dataset.signature===signature && host.childElementCount)return;
  host.dataset.signature=signature;
  host.replaceChildren();
  const peak=Math.max(1,...rows.flatMap(r=>[numeric(r.verified),numeric(r.pending)]));
  for(const day of rows){
   const btn=make('button','trend-day');
   btn.type='button';
   const selected=day.date===$('reportDate').value;
   btn.classList.toggle('is-selected',selected);
   btn.setAttribute('aria-pressed',String(selected));
   btn.title=day.date+' · '+countLabel(day.verified,'verified DTR slots')+' · '+countLabel(day.pending,'pending DTR slots');
   const count=make('span','trend-count',numeric(day.verified)+numeric(day.pending));
   const bars=make('span','trend-bars');
   const verified=make('i','verified'),pending=make('i','pending');
   verified.style.height=(numeric(day.verified)/peak*100)+'%';
   pending.style.height=(numeric(day.pending)/peak*100)+'%';
   bars.append(verified,pending);
   const date=make('span','trend-date',day.date.slice(5));
   btn.append(count,bars,date);
   btn.setAttribute('aria-description',btn.title);
   btn.addEventListener('click',()=>{
    $('reportDate').value=day.date;
    void load();
   });
   host.append(btn);
  }
  if(!rows.length)host.textContent='No trend data is available for this period.';
 }

 // Locally rendered SVG icons; no external font or icon service required.
 const principalIconPaths=Object.freeze({"staff":"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M16 4a4 4 0 0 1 0 7 M22 21v-2a4 4 0 0 0-3-3.87","clock":"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20 M12 6v6l4 2","learners":"M2 10l10-5 10 5-10 5-10-5Z M6 12v6l6 3 6-3v-6 M22 10v6","check":"M22 12a10 10 0 1 1-5.8-9.1 M8 12l3 3L22 4","qr":"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h3v3h-3z M21 14v3 M14 21h3 M21 21h.01 M19 19h2v2","inbox":"M4 4h16v16H4z M4 14h4l2 3h4l2-3h4 M8 8h8","calendar":"M3 5h18v16H3z M7 3v4 M17 3v4 M3 10h18 M8 15h3 M14 15h2","workflow":"M8 4H4v17h16V4h-4 M8 2h8v5H8z M8 12h8 M8 16h6","pin":"M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6","alert":"M10.3 3.5 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.5a2 2 0 0 0-3.4 0Z M12 9v4 M12 17h.01","sun":"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5","award":"M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12 M8 14l-2 8 6-3 6 3-2-8","empty":"M4 4h16v16H4z M8 12h8","refresh":"M20 7v5h-5 M4 17v-5h5 M5 9a8 8 0 0 1 13-4l2 3 M4 16l2 3a8 8 0 0 0 13-4","exit":"M10 17l5-5-5-5 M15 12H3 M14 4h6v16h-6"});
 function principalIcon(className,key){
  const holder=make('span',className);
  holder.setAttribute('aria-hidden','true');
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  for(const [name,value] of Object.entries({viewBox:'0 0 24 24',width:'20',height:'20',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round',focusable:'false','aria-hidden':'true'}))svg.setAttribute(name,value);
  svg.setAttribute('class','principal-action-icon');
  const path=document.createElementNS(ns,'path');path.setAttribute('d',principalIconPaths[key]||principalIconPaths.alert);
  svg.append(path);holder.append(svg);return holder;
 }
 function addAttention(host,title,details,count,target,icon,focus){
  const item=make('div','attention-item');
  const mark=principalIcon('mark',({'!':'alert','⌖':'pin','▤':'calendar','◷':'clock'})[icon]||'alert');
  const label=make('span');
  label.append(make('strong',null,title),make('small',null,details));
  item.append(mark,label,make('b',null,count==null?'Open':fmt(count)));
  host.append(item);
  if(target){
   item.tabIndex=0;item.setAttribute('role','button');
   const open=()=>{switchSection(target);focus?.();};
   item.addEventListener('click',open);
   item.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open();}});
  }
 }
 function renderAttention(data){
  const host=$('attentionList');host.replaceChildren();
  const m=data.metrics||{};
  addAttention(host,'DTR slots awaiting verification','Selected report date and department filter',m.pendingDtrSlots,'staff','!',()=>{
   $('staffStatus').value='pending';$('staffSearch').value='';renderStaff();
  });
  addAttention(host,'Official Business decisions','Open the school-wide Principal authorization queue',
   null,'priorities','▤',()=>{
    selectObApprovalScope('pending_authorization');$('principalObCenter')?.scrollIntoView({block:'start'});
   });
  // Never escalate routine leave or OB workflow stages as Principal alerts.
  if(classImpact&&(classImpact.limited||numeric(classImpact.unresolvedCount)>0))
   addAttention(host,'Classes without recorded coverage',
    'Approved leave/OB · substitute or schedule adjustment not yet documented',
    classImpact.limited?(classImpact.atLeast||classImpact.cases?.length||0):classImpact.unresolvedCount,
    'priorities','!',()=>selectReviewQueue('principalCoverageQueue'));
 }
 function departmentCard(dep){
  const btn=make('button','dept-card');btn.type='button';
  btn.append(make('strong',null,dep.name),make('span','sub',countLabel(dep.trackedStaff,'tracked active staff')));
  const bar=make('div','progress');const progress=make('span');
  // A proportion of staff with any verified punch, not attendance rate.
  progress.style.width=(numeric(dep.trackedStaff)>0?Math.min(100,100*numeric(dep.withVerifiedPunch)/numeric(dep.trackedStaff)):0)+'%';
  bar.append(progress);btn.append(bar);
  const nums=make('div','nums');
  nums.append(make('span',null,fmt(dep.withVerifiedPunch)+' with verified punch'),
   make('span',null,fmt(dep.withPendingPunch)+' with pending punch'));
  btn.append(nums);
  btn.addEventListener('click',()=>{
   $('departmentFilter').value=dep.departmentId;
   switchSection('overview');
   void load();
  });
  return btn;
 }
 function renderDepartments(data){
  const preview=$('departmentPreview'),list=$('departmentsList');
  const note=$('departmentLunchLocationNote');
  const pending=data.locationSetup?.pending;
  note.hidden=!(Number.isInteger(pending) && pending>0);
  note.textContent=note.hidden?'':fmt(pending)+(pending===1?' department has':' departments have')+
   ' a lunch QR location saved under the former approval process. Each affected Department Head can replace it by capturing fresh GPS coordinates in the department location setup.';
  preview.replaceChildren();list.replaceChildren();
  const rows=data.departmentRows||[];
  for(const dep of rows){list.append(departmentCard(dep));if(preview.children.length<6)preview.append(departmentCard(dep));}
  if(!rows.length){preview.textContent='No active school departments are configured.';list.textContent=preview.textContent;}
 }
 function statusOf(row){
  if(numeric(row.pendingSlots)>0)return {label:'Pending review',cls:'pending'};
  if(numeric(row.verifiedSlots)>0)return {label:'Verified punch',cls:''};
  if(row.approvedLeave)return {label:'Approved leave',cls:'leave'};
  return {label:'No verified punch',cls:'missing'};
 }
 function filteredStaff(){
  if(!latest)return [];
  const text=$('staffSearch').value.trim().toLocaleLowerCase(),filter=$('staffStatus').value;
  return (latest.staffRows||[]).filter(r=>{
   if(text&&![r.name,r.department,r.role].join(' ').toLocaleLowerCase().includes(text))return false;
   if(filter==='pending'&&numeric(r.pendingSlots)===0)return false;
   if(filter==='verified'&&numeric(r.verifiedSlots)===0)return false;
   if(filter==='no-punch'&&numeric(r.verifiedSlots)!==0)return false;
   if(filter==='leave'&&!r.approvedLeave)return false;
   return true;
  });
 }
 function renderStaff(){
  const body=$('staffTable');body.replaceChildren();
  if(!latest)return;
  const rows=filteredStaff();
  $('staffCount').textContent='Showing '+fmt(rows.length)+' matching employees'+
    (latest.staffRowsLimited?' · First 200 staff records returned; use department filtering to narrow.':'')+
    ' · '+latest.schoolDate+' · Not a punctuality or absence determination.';
  for(const r of rows){
   const tr=document.createElement('tr');
   const name=document.createElement('td');
   name.append(make('strong',null,r.name),make('small',null,String(r.role||'').replaceAll('_',' ')));
   tr.append(name,make('td',null,r.department||'Unassigned'),
    make('td',null,fmt(r.verifiedSlots)+'/4'),
    make('td',null,fmt(r.pendingSlots)));
   const last=document.createElement('td');const st=statusOf(r);
   last.append(make('span','status '+st.cls,st.label));tr.append(last);
   body.append(tr);
  }
  if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=5;
   td.textContent='No staff match the current filters. This is not evidence of absence.';tr.append(td);body.append(tr);}
 }
 let obApprovalScope='pending',obApprovalOffset=0,obApprovalSequence=0,obDecisionBusy=false,obSearchQuery='',obFocusRequestId=null,obLastBanner=null;
 const obApprovalDate=value=>{
  if(!value)return 'Not recorded';
  const d=new Date(value);
  return Number.isNaN(d.getTime())?'Date unavailable':new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short',hour12:true}).format(d);
 };
 const obManilaParts=value=>{
  const d=value?new Date(value):new Date();
  if(Number.isNaN(d.getTime()))return {date:'',time:''};
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(x=>[x.type,x.value]));
  return {date:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute};
 };
 const obRangeText=(start,end)=>{
  const sp=obManilaParts(start),ep=obManilaParts(end);
  if(sp.date&&sp.date===ep.date){
   const day=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(new Date(start));
   const t=v=>new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(v));
   return day+' · '+t(start)+' – '+t(end);
  }
  return obApprovalDate(start)+' – '+obApprovalDate(end);
 };
 const obClock=value=>{
  const m=/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value??''));
  if(!m)return '—';const h=Number(m[1]);return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');
 };
 const obShortDate=value=>{
  const iso=String(value??'').slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso)?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(new Date(iso+'T12:00:00+08:00')):String(value??'—');
 };
 const obPrimaryTone=code=>({
  NEEDS_RESOLUTION:'conflict',COMPLETION_CORRECTION_NEEDED:'conflict',
  COVERAGE_REQUIRED:'coverage',
  PENDING_COMPLETION_VERIFICATION:'comp',PENDING_COMPLETION_RECOMMENDATION:'comp',
  PENDING_AUTHORIZATION:'auth',PENDING_RECOMMENDATION:'rec',
  COMPLETED:'done',DISAPPROVED:'closed',CANCELLED:'closed'
 }[code]||'auth');
 const obParseReturn=reason=>{
  const raw=String(reason||'').trim();
  if(!raw)return {disposition:'Not supplied',remarks:''};
  const m=/^After OB:\s*([^|]+?)(?:\s*\|\s*(.*))?$/i.exec(raw);
  return m?{disposition:m[1].trim(),remarks:(m[2]||'').trim()}:{disposition:'Not specified',remarks:raw};
 };
 const obParseEvidence=ref=>{
  const raw=String(ref||'').trim();
  if(!raw)return {status:'Not supplied',reference:''};
  const m=/^Evidence reported:\s*([^|]+?)(?:\s*\|\s*Document reference:\s*(.*))?$/i.exec(raw);
  return m?{status:m[1].trim(),reference:(m[2]||'').trim()}:{status:'Reference provided',reference:raw};
 };
 const obGateSummary=movements=>{
  if(!Array.isArray(movements)||!movements.length)return 'No verified gate scans on OB date(s)';
  return movements.map(g=>(g.eventType==='TIME_OUT'?'Gate Out':'Gate In')+' '+obApprovalDate(g.occurredAt)).join(' · ');
 };
 const obCoverageMeta=cat=>({
  UPCOMING_NEEDS_COVERAGE:['Unassigned','A substitute is needed before this class starts.'],
  UNASSIGNED:['Unassigned','No substitute selected yet. Incomplete coverage does not block legitimate OB authorization.'],
  SUBSTITUTE_ASSIGNED:['Confirmed coverage','Official authorization and teacher acceptance confirmed. Teaching schedule is active.'],
  PROVISIONAL_ACCEPTED:['Accepted — awaiting official approval','Substitute accepted provisionally. Activates automatically upon Principal authorization.'],
  AWAITING_ACKNOWLEDGMENT:['Awaiting teacher response','Coverage request sent. Timetable remains unchanged until accepted and authorized.'],
  DECLINED:['Declined — replacement needed','Requested substitute declined. Department Head has been notified to select another teacher.'],
  UNAVAILABLE:['Unavailable — replacement needed','Substitute or class slot is unavailable. Department Head has been notified.'],
  EXPIRED:['Expired','Class start time passed without active substitute coverage.'],
  LEGACY_ASSIGNED:['Assigned · response not recorded','Existing assignment; no teacher acknowledgment was recorded.'],
  ELAPSED_REQUIRES_DOCUMENTATION:['Expired','This class has ended. Record what actually happened; do not assign a substitute retroactively.'],
  ELAPSED_DOCUMENTED:['Past class · Recorded','The class outcome has been recorded.'],
  NO_COVERAGE_REQUIRED:['No coverage needed','No substitute was needed.'],
  RESCHEDULED:['Rescheduled','Class period was rescheduled.'],
  CANCELLED:['Cancelled','Coverage requirement cancelled.']
 }[cat]||[String(cat||'Coverage').replaceAll('_',' '),'']);
 function syncObSummaryButtons(summary){
  const map={
   pending_authorization:['principalObCountAuth',summary?.pendingAuthorization],
   pending_recommendation:['principalObCountRec',summary?.pendingRecommendation],
   pending_completion:['principalObCountComp',summary?.pendingCompletion],
   coverage_required:['principalObCountCoverage',summary?.coverageRequired],
   needs_resolution:['principalObCountConflict',summary?.needsResolution],
   completed:['principalObCountDone',summary?.completed]
  };
  for(const [key,[countId,val]] of Object.entries(map)){
   const el=$(countId);
   if(el&&val!==undefined)el.textContent=fmt(val);
   const btn=document.querySelector('#principalObSummaryGrid [data-ob-filter="'+key+'"]');
   if(btn){
    const active=obApprovalScope===key&&!obFocusRequestId;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-pressed',String(active));
    if(val!==undefined)btn.classList.toggle('has-items',Number(val)>0);
   }
  }
  $('principalObPending')?.setAttribute('aria-pressed',String(obApprovalScope==='pending'&&!obFocusRequestId));
  $('principalObHistory')?.setAttribute('aria-pressed',String(obApprovalScope==='history'&&!obFocusRequestId));
 }
 function selectObApprovalScope(scope,{focusRequestId=null}={}){
  obApprovalScope=scope;obApprovalOffset=0;obFocusRequestId=focusRequestId;
  syncObSummaryButtons();
  void loadObApprovals();
 }
 function openObRecordInCenter(requestId,{filter='coverage_required'}={}){
  switchSection('priorities');
  selectObApprovalScope(filter,{focusRequestId:requestId});
  $('principalObCenter')?.scrollIntoView({behavior:'smooth',block:'start'});
 }
 async function loadLeaveApprovals(){
  const message=$('principalLeaveReviewStatus');
  const body=$('principalLeaveInbox');
  async function request(path,options){
   const res=await fetch('/api/staff-leave'+path,{credentials:'same-origin',cache:'no-store',...options});
   const data=await res.json();
   if(!res.ok)throw Error(data.error||'Unable to complete leave request.');
   return data;
  }
  const context={user:{role:currentRole,userId:currentUserId},body,message,
   call:(path,method='GET',data)=>request(path,{method,headers:{'Content-Type':'application/json'},body:data!==undefined?JSON.stringify(data):undefined}),
   upload:(path,file,kind)=>request(path,{method:'POST',headers:{'Content-Type':file.type,'x-document-kind':kind,'x-filename':encodeURIComponent(file.name)},body:file}),
   async action(label,save){
    if(body.inert)return;
    body.inert=true;message.textContent=label+'…';
    try{await save();message.textContent='Leave decision recorded.';await loadLeaveApprovals();}
    catch(error){message.textContent=errorText(error);}
    finally{body.inert=false;}
   }
  };
  try{await window.AttendigoLeaveInbox.render(context);}
  catch(error){message.textContent=errorText(error);}
 }
 function buildObVerificationSummary(request){
  const ret=obParseReturn(request.completionReason);
  const ev=obParseEvidence(request.completionReference);
  const items=[
   {label:'Employee',value:(request.staffName||'Staff')+' ('+String(request.staffRole||'').replaceAll('_',' ')+(request.departmentName?' · '+request.departmentName:'')+')'},
   {label:'Destination',value:request.destination||'Not supplied'},
   {label:'Purpose',value:request.purpose||'Official Business',fullWidth:true},
   {label:'Authorized OB period',value:obRangeText(request.startsAt,request.endsAt),fullWidth:true},
   {label:'Reported OB end time',value:obApprovalDate(request.completionAt),tone:(request.conflicts||request.completionConflicts||[]).length?'warn':undefined},
   {label:'Completion submitted',value:obApprovalDate(request.completionSubmittedAt)},
   {label:'Return status',value:ret.disposition+(ret.remarks?' — '+ret.remarks:'')},
   {label:'Evidence reference',value:ev.status+(ev.reference?' · Ref: '+ev.reference:'')}
  ];
  if(request.completionHeadDecidedAt)items.push({label:'Dept. Head completion review',value:obApprovalDate(request.completionHeadDecidedAt)+(request.completionHeadNote?' · '+request.completionHeadNote:''),fullWidth:true});
  items.push({label:'Recorded gate scans (read-only)',value:obGateSummary(request.gateMovements),fullWidth:true});
  return items;
 }
 function buildObConflictBanner(conflicts){
  if(!Array.isArray(conflicts)||!conflicts.length)return null;
  return {
   title:'Approved schedules overlap',
   items:conflicts.map(c=>(c.kind==='OB'?'Approved OB: ':'Approved leave: ')+(c.label||'Authorization')+' ('+obRangeText(c.startsAt,c.endsAt)+') overlaps by '+(c.durationText||Math.round(c.overlapMinutes||0)+'m')+'. '+(c.reason||'')),
   note:'Who can resolve this: '+(conflicts[0].responsibleOfficer||'Principal')+'. Original timestamps and gate scans are preserved in audit history.'
  };
 }
 async function loadObApprovals(){
  if(currentRole!=='PRINCIPAL'||obDecisionBusy)return;
  const seq=++obApprovalSequence,host=$('principalObApprovalList'),label=$('principalObApprovalStatus');
  const hadExistingRows=host.querySelectorAll('.ob-row').length>0;
  label.textContent='Refreshing Official Business records…';
  $('principalObPrevious').disabled=true;$('principalObNext').disabled=true;
  try{
   const qs=new URLSearchParams({scope:obApprovalScope,filter:obApprovalScope,offset:String(obApprovalOffset)});
   if(obSearchQuery)qs.set('q',obSearchQuery);
   const dept=$('departmentFilter')?.value;
   if(dept)qs.set('departmentId',dept);
   if(obFocusRequestId)qs.set('requestId',obFocusRequestId);
   const response=await fetch('/api/principal/ob-approvals?'+qs.toString(),{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(seq!==obApprovalSequence)return;
   if(!response.ok)throw Error(data.error||'Official Business approvals could not be loaded ('+response.status+').');
   if(data.summary)syncObSummaryButtons(data.summary);
   const requests=data.requests||[];
   if(!requests.length&&obApprovalOffset>0){obApprovalOffset=Math.max(0,obApprovalOffset-20);return void loadObApprovals();}
   host.replaceChildren();
   if(obLastBanner){
    const banner=make('div','ob-row-feedback '+(obLastBanner.tone==='error'?'is-error':'is-success'));
    banner.setAttribute('role','status');
    banner.append(make('span',null,obLastBanner.text));
    const dismiss=make('button','quiet-button','Dismiss');dismiss.type='button';dismiss.style.minHeight='32px';
    dismiss.addEventListener('click',()=>{obLastBanner=null;banner.remove();});
    banner.append(dismiss);host.append(banner);obLastBanner=null;
   }
   if(obFocusRequestId){
    const clearFocus=make('div','ob-row-feedback');
    clearFocus.append(make('span',null,'Showing the selected Official Business record.'));
    const showAll=make('button','quiet-button','Show full queue');showAll.type='button';showAll.style.minHeight='32px';
    showAll.addEventListener('click',()=>selectObApprovalScope(obApprovalScope,{focusRequestId:null}));
    clearFocus.append(showAll);host.append(clearFocus);
   }
   const scopeLabels={
    pending:'action queue',pending_authorization:'pending authorization',pending_recommendation:'pending recommendation',
    pending_completion:'completion reports to review',coverage_required:'classes to record or cover',
    needs_resolution:'schedule conflicts',completed:'completed requests',history:'decision history'
   };
   const scopeText=scopeLabels[obApprovalScope]||'Official Business view';
   label.textContent=requests.length
    ?'Showing '+(obApprovalOffset+1)+'–'+(obApprovalOffset+requests.length)+' in '+scopeText+(obSearchQuery?' matching "'+obSearchQuery+'"':'')+'.'
    :'No Official Business requests in '+scopeText+(obSearchQuery?' matching "'+obSearchQuery+'"':'')+'.';
   $('principalObPrevious').disabled=obApprovalOffset===0;$('principalObNext').disabled=!data.hasMore;
   if(!requests.length){
    return;
   }
   for(const request of requests){
    const conflicts=Array.isArray(request.conflicts)&&request.conflicts.length?request.conflicts:(Array.isArray(request.completionConflicts)?request.completionConflicts:[]);
    const cov=request.coverageSummary||{total:0,upcomingUncovered:0,elapsedUncovered:0,assigned:0,documented:0,noCoverageRequired:0,unresolvedCount:0,status:'NOT_APPLICABLE'};
    const item=make('details','ob-row'+(conflicts.length?' has-conflict':'')+(obFocusRequestId===request.requestId?' is-highlighted':''));
    item.dataset.obRequestId=request.requestId;
    const primaryLabel=request.primaryStatus||(request.status==='APPROVED'&&request.completionStatus==='PENDING_PRINCIPAL'?'Pending completion verification':String(request.status||'').replaceAll('_',' '));
    const primaryTone=obPrimaryTone(request.primaryStatusCode||(conflicts.length?'NEEDS_RESOLUTION':''));
    const completionReview=request.status==='APPROVED'&&request.completionStatus==='PENDING_PRINCIPAL';
    const authReview=request.status==='PENDING_ADMIN'||(request.status==='PENDING_HEAD'&&request.staffRole==='DEPARTMENT_HEAD');
    const summaryEl=make('summary','ob-row-summary');
    const mainCol=make('div','ob-row-main');
    const titleEl=make('span','ob-row-title',(request.staffName||'Staff member')+' · '+(request.purpose||'Official Business'));
    titleEl.title=(request.staffName||'')+' — '+(request.purpose||'');
    const subParts=[String(request.staffRole||'').replaceAll('_',' '),request.departmentName,request.destination].filter(Boolean);
    mainCol.append(titleEl,make('span','ob-row-sub',subParts.join(' · ')));
    const whenCol=make('span','ob-row-when',obRangeText(request.startsAt,request.endsAt));
    const badgesCol=make('span','ob-row-badges');
    const primaryPill=make('span','ob-status-pill',primaryLabel);primaryPill.dataset.tone=primaryTone;
    badgesCol.append(primaryPill);
    if(cov.unresolvedCount>0&&request.primaryStatusCode!=='COVERAGE_REQUIRED'){
     const covPill=make('span','ob-status-pill',cov.unresolvedCount+' class'+(cov.unresolvedCount===1?'':'es')+' uncovered');
     covPill.dataset.tone='coverage';badgesCol.append(covPill);
    }
    const chev=make('span','ob-row-chevron');chev.setAttribute('aria-hidden','true');
    summaryEl.append(mainCol,whenCol,badgesCol,chev);
    item.append(summaryEl);
    const body=make('div','ob-row-body');
    const rowFeedback=make('div');rowFeedback.hidden=true;
    const setRowFeedback=(text,tone='info',retryHandler=null)=>{
     rowFeedback.hidden=false;rowFeedback.className='ob-row-feedback'+(tone==='error'?' is-error':tone==='success'?' is-success':'');
     rowFeedback.setAttribute('role','status');rowFeedback.replaceChildren(make('span',null,text));
     if(retryHandler){const r=make('button','quiet-button','Retry');r.type='button';r.style.minHeight='32px';r.addEventListener('click',retryHandler);rowFeedback.append(r);}
    };
    body.append(rowFeedback);
    // 3-stage breakdown separating authorization, class coverage, and completion cleanly
    const stages=make('div','ob-stage-strip');
    const authChip=make('span','ob-stage-chip'+(request.status==='APPROVED'?' is-done':request.status==='REJECTED'||request.status==='CANCELLED'?' is-danger':''));
    authChip.append(make('strong',null,'Authorization: '),document.createTextNode(request.status==='APPROVED'?'Approved':request.status==='PENDING_ADMIN'||(request.status==='PENDING_HEAD'&&request.staffRole==='DEPARTMENT_HEAD')?'Awaiting Principal':request.status==='PENDING_HEAD'?'Awaiting Dept. Head':String(request.status||'').replaceAll('_',' ')));
    const provSum=request.provisionalCoverageSummary||null;
    const covChip=make('span','ob-stage-chip'+((request.status==='APPROVED'?cov.unresolvedCount>0:(provSum&&provSum.uncovered>0))?' is-warn':(request.status==='APPROVED'||(provSum&&provSum.total>0&&provSum.accepted===provSum.total))?' is-done':''));
    const covLabel=request.status==='APPROVED'
     ?(!cov.total?'No scheduled classes affected':cov.unresolvedCount>0?(cov.upcomingUncovered>0?cov.upcomingUncovered+' upcoming classes need coverage':'')+(cov.upcomingUncovered>0&&cov.elapsedUncovered>0?' · ':'')+(cov.elapsedUncovered>0?cov.elapsedUncovered+' past classes to record':''):cov.assigned>0?cov.assigned+' confirmed coverage':cov.documented>0?'Past classes recorded':'Resolved')
     :(provSum?(!provSum.total?'No scheduled classes affected':provSum.total+' affected · '+provSum.accepted+' accepted · '+provSum.pending+' pending · '+provSum.uncovered+' uncovered'):request.status==='PENDING_HEAD'?'Pending Dept. Head review':'Not applicable');
    covChip.append(make('strong',null,'Class coverage: '),document.createTextNode(covLabel));
    const compChip=make('span','ob-stage-chip'+(request.completionStatus==='VERIFIED'?' is-done':conflicts.length||request.completionStatus==='REJECTED'?' is-danger':request.completionStatus?' is-warn':''));
    const compLabel=request.status!=='APPROVED'?'After authorization':request.completionStatus==='VERIFIED'?'Verified':request.completionStatus==='PENDING_PRINCIPAL'?'Awaiting Principal verification':request.completionStatus==='PENDING_HEAD'?'Awaiting Dept. Head review':request.completionStatus==='REJECTED'?'Returned for correction':'Not yet reported';
    compChip.append(make('strong',null,'Completion: '),document.createTextNode(compLabel));
    stages.append(authChip,covChip,compChip);
    body.append(stages);

    // Explicit 6-timestamp metadata grid + read-only gate evidence
    const meta=make('dl','ob-meta-grid');
    const addMeta=(labelText,valueText,wide=false)=>{
     const cell=make('div','ob-meta-cell'+(wide?' is-wide':''));
     cell.append(make('dt',null,labelText),make('dd',null,valueText||'—'));
     meta.append(cell);
    };
    addMeta('Authorized start & end',obApprovalDate(request.startsAt)+' – '+obApprovalDate(request.endsAt),true);
    addMeta('Destination',request.destination||'Not supplied');
    addMeta('Submitted',obApprovalDate(request.submittedAt));
    if(request.headDecidedAt)addMeta('Dept. Head recommendation',obApprovalDate(request.headDecidedAt));
    if(request.decidedAt)addMeta('Principal authorization',obApprovalDate(request.decidedAt));
    if(request.completionStatus){
     const ret=obParseReturn(request.completionReason),ev=obParseEvidence(request.completionReference);
     addMeta('Reported OB end time',obApprovalDate(request.completionAt));
     addMeta('Completion submitted',obApprovalDate(request.completionSubmittedAt));
     if(request.completionHeadDecidedAt)addMeta('Dept. Head completion review',obApprovalDate(request.completionHeadDecidedAt));
     if(request.completionDecidedAt)addMeta('Principal verification',obApprovalDate(request.completionDecidedAt));
     addMeta('Return to school',ret.disposition+(ret.remarks?' · '+ret.remarks:''),true);
     addMeta('Evidence provided',ev.status+(ev.reference?' · Ref: '+ev.reference:''),true);
    }
    addMeta('Recorded gate scans (read-only)',obGateSummary(request.gateMovements),true);
    if(request.decisionNote)addMeta('Authorization note',request.decisionNote,true);
    if(request.completionHeadNote)addMeta('Department Head completion note',request.completionHeadNote,true);
    if(request.completionDecisionNote)addMeta('Principal completion note',request.completionDecisionNote,true);
    body.append(meta);

    if((request.status==='PENDING_ADMIN'||(request.status==='PENDING_HEAD'&&request.staffRole==='DEPARTMENT_HEAD'))&&(Array.isArray(request.provisionalCoverage)||Array.isArray(request.coveragePlan))){
     const items=Array.isArray(request.provisionalCoverage)
      ?request.provisionalCoverage
      :(request.coveragePlan||[]).map(entry=>({...entry,coverageCategory:'AWAITING_ACKNOWLEDGMENT',coverageStatusLabel:'Awaiting teacher response'}));
     const summary=provSum||{total:items.length,accepted:0,pending:items.length,uncovered:0};
     const planBox=make('div','ob-coverage-box');
     const head=make('div','ob-coverage-head');
     head.append(make('strong',null,'Class coverage · '+summary.total+' affected class'+(summary.total===1?'':'es')+' · '+summary.accepted+' accepted substitute'+(summary.accepted===1?'':'s')+' · '+summary.pending+' pending response'+(summary.pending===1?'':'s')+' · '+summary.uncovered+' uncovered'));
     planBox.append(head);
     if(!items.length){
      planBox.append(make('p','source-note','No scheduled classes overlap this Official Business request.'));
     }else{
      planBox.append(make('p','source-note','Provisionally accepted coverage activates automatically upon Principal authorization. Incomplete coverage does not block legitimate OB approval.'));
      for(const entry of items){
       const line=make('div','ob-coverage-item');
       const info=make('div','ob-coverage-item-info');
       const [fallbackLabel,helpText]=obCoverageMeta(entry.coverageCategory);
       const badge=make('span','ob-coverage-badge',entry.coverageStatusLabel||fallbackLabel);
       badge.dataset.cat=entry.coverageCategory||'UNASSIGNED';
       info.append(
        make('strong',null,obShortDate(entry.classDate)+' · '+(entry.gradeLevel||'')+' '+(entry.section||'')+' · '+(entry.periodName||'Class')+' ('+obClock(entry.startTime)+'–'+obClock(entry.endTime)+')'),
        badge
       );
       if(entry.substituteName)info.append(make('span','source-note','Substitute: '+entry.substituteName));
       if(helpText)info.append(make('span','source-note',helpText));
       line.append(info);
       planBox.append(line);
      }
     }
     body.append(planBox);
    }

    // Actionable Conflict Resolution Card
    if(conflicts.length){
     const card=make('div','ob-conflict-card');card.setAttribute('role','status');
     card.append(make('h4',null,'Schedule conflict: '+conflicts.length+' overlapping record'+(conflicts.length===1?'':'s')));
     for(const c of conflicts){
      const row=make('div','ob-conflict-item');
      row.append(
       make('strong',null,(c.kind==='OB'?'Conflicting Approved OB: ':'Conflicting Approved Leave: ')+(c.label||'Authorization')+(c.destination?' · '+c.destination:'')),
       make('span',null,'This OB period: '+obRangeText(c.affectedStartsAt||request.startsAt,c.affectedEndsAt||request.completionAt||request.endsAt)),
       make('span',null,'Other approved period: '+obRangeText(c.startsAt,c.endsAt)),
       make('span',null,'Exact overlap: '+(c.durationText||Math.round(c.overlapMinutes||0)+'m')+' ('+Number(c.overlapMinutes||0).toLocaleString('en-PH',{maximumFractionDigits:2})+' min)'+(c.overlapStartsAt&&c.overlapEndsAt?' · '+obRangeText(c.overlapStartsAt,c.overlapEndsAt):'')),
       make('span','ob-conflict-meta','Why this needs review: '+(c.reason||'Intervals overlap.')),
       make('span','ob-conflict-meta','Who can resolve this: '+(c.responsibleOfficer||'Principal'))
      );
      card.append(row);
     }
     const conflictActions=make('div','ob-conflict-actions');
     if(completionReview){
      const fixComp=make('button','ob-btn-primary','Correct completion time');fixComp.type='button';
      fixComp.addEventListener('click',()=>void decideObApproval(request,'APPROVE',{correct:true,setRowFeedback}));
      const retComp=make('button','quiet-button','Ask employee to correct');retComp.type='button';
      retComp.addEventListener('click',()=>void decideObApproval(request,'REJECT',{setRowFeedback}));
      conflictActions.append(fixComp,retComp);
     }
     if(['PENDING_HEAD','PENDING_ADMIN','APPROVED'].includes(request.status)){
      const amendBtn=make('button','quiet-button','Change approved OB schedule');amendBtn.type='button';
      amendBtn.addEventListener('click',()=>void amendObAuthorization(request,setRowFeedback));
      const cancelBtn=make('button','ob-btn-danger','Cancel OB authorization');cancelBtn.type='button';
      cancelBtn.addEventListener('click',()=>void cancelObAuthorization(request,setRowFeedback));
      conflictActions.append(amendBtn,cancelBtn);
     }
     card.append(conflictActions);
     body.append(card);
    }else if(request.completionConflictCheckUnavailable||request.conflictCheckUnavailable){
     body.append(make('p','source-note','Conflict preview could not be loaded. Refresh to retry; the server enforces full overlap validation before approval.'));
    }

    // Inline Class Coverage Panel for approved OBs
    const covPanel=make('div','ob-coverage-box');covPanel.hidden=true;
    let covLoaded=false,covLoading=false;
    async function loadPrincipalObCoverage(force=false){
     if(covLoading)return;
     if(!force&&covLoaded&&!covPanel.hidden){covPanel.hidden=true;return;}
     covPanel.hidden=false;covLoading=true;covPanel.textContent='Loading affected classes…';
     try{
      const r=await fetch('/api/staff-attendance/official-business/'+encodeURIComponent(request.requestId)+'/coverage',{credentials:'same-origin',cache:'no-store'});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw Error(d.error||'Unable to load affected classes.');
      const rows=Array.isArray(d.coverage)?d.coverage:[];
      covPanel.replaceChildren();covLoaded=true;
      const head=make('div','ob-coverage-head');
      const acceptedCount=rows.filter(x=>x.coverageCategory==='SUBSTITUTE_ASSIGNED'||x.coverageCategory==='LEGACY_ASSIGNED'||x.coverageCategory==='PROVISIONAL_ACCEPTED').length;
      const pendingCount=rows.filter(x=>x.coverageCategory==='AWAITING_ACKNOWLEDGMENT').length;
      const uncoveredCount=rows.filter(x=>x.status==='NEEDS_COVERAGE'&&x.coverageCategory!=='AWAITING_ACKNOWLEDGMENT'&&x.coverageCategory!=='PROVISIONAL_ACCEPTED').length;
      head.append(make('strong',null,'Class coverage · '+rows.length+' affected · '+acceptedCount+' accepted · '+pendingCount+' pending · '+uncoveredCount+' uncovered'));
      const refCov=make('button','quiet-button','Refresh classes');refCov.type='button';refCov.style.minHeight='32px';
      refCov.addEventListener('click',()=>void loadPrincipalObCoverage(true));
      head.append(refCov);covPanel.append(head);
      if(!rows.length){
       covPanel.append(make('p','source-note','No scheduled classes overlap this authorized OB period.'));
       return;
      }
      for(const c of rows){
       const line=make('div','ob-coverage-item');
       const info=make('div','ob-coverage-item-info');
       const [badgeText,helpText]=obCoverageMeta(c.coverageCategory);
       const badge=make('span','ob-coverage-badge',c.coverageStatusLabel||badgeText);badge.dataset.cat=c.coverageCategory||'';
       info.append(
        make('strong',null,obShortDate(c.classDate)+' · '+c.gradeLevel+' '+c.section+' · '+(c.periodName||'Class')+' ('+obClock(c.startTime)+'–'+obClock(c.endTime)+')'),
        badge
       );
       if(c.substituteName)info.append(make('span','source-note',(c.status==='ELAPSED_DOCUMENTED'?'Documented cover: ':'Assigned substitute: ')+c.substituteName));
       if(c.offeredSubstituteName&&['PENDING','PROVISIONAL_ACCEPTED'].includes(c.offerStatus))info.append(make('span','source-note','Proposed substitute: '+c.offeredSubstituteName));
       else if(c.offeredSubstituteName&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(c.offerStatus))info.append(make('span','source-note','Previous request to '+c.offeredSubstituteName+' was '+(c.offerStatus==='DECLINED'?'declined':c.offerStatus==='EXPIRED'?'expired without response':'unavailable')));
       if(c.documentationNote)info.append(make('span','source-note','Documentation: '+c.documentationNote+(c.documentedByName?' — '+c.documentedByName:'')));
       else if(helpText)info.append(make('span','source-note',helpText));
       line.append(info);
       if(c.status==='NEEDS_COVERAGE'){
        const cActions=make('div','ob-coverage-item-actions');
        const docBtn=make('button','quiet-button','Record class outcome');
        docBtn.type='button';docBtn.style.minHeight='34px';
        docBtn.addEventListener('click',()=>void documentPrincipalCoverage(request,c,async()=>{covLoaded=false;await loadPrincipalObCoverage(true);void load();},setRowFeedback));
        cActions.append(docBtn);line.append(cActions);
       }
       covPanel.append(line);
      }
     }catch(err){
      covPanel.replaceChildren();
      const box=make('div','ob-row-feedback is-error');
      box.append(make('span',null,'Class coverage lookup failed: '+errorText(err)));
      const retry=make('button','quiet-button','Retry');retry.type='button';retry.style.minHeight='32px';
      retry.addEventListener('click',()=>void loadPrincipalObCoverage(true));
      box.append(retry);covPanel.append(box);
     }finally{covLoading=false;}
    }

    // Contextual action bar
    const actions=make('div','ob-action-bar');
    if(completionReview&&!conflicts.length){
     if(!conflicts.length){
      const verify=make('button','ob-btn-primary','Verify OB completion');verify.type='button';
      verify.addEventListener('click',()=>void decideObApproval(request,'APPROVE',{setRowFeedback}));
      actions.append(verify);
     }
     const correct=make('button',conflicts.length?'ob-btn-primary':'quiet-button',conflicts.length?'Resolve schedule conflict':'Correct completion time');correct.type='button';
     correct.addEventListener('click',()=>void decideObApproval(request,'APPROVE',{correct:true,setRowFeedback}));
     const ret=make('button','quiet-button','Ask employee to correct');ret.type='button';
     ret.addEventListener('click',()=>void decideObApproval(request,'REJECT',{setRowFeedback}));
     actions.append(correct,ret);
    }else if(authReview){
     if(!conflicts.length){
      const approve=make('button','ob-btn-primary','Confirm signed authorization');approve.type='button';
      approve.addEventListener('click',()=>void decideObApproval(request,'APPROVE',{setRowFeedback}));
      actions.append(approve);
     }
     const amend=make('button','quiet-button','Amend schedule');amend.type='button';
     amend.addEventListener('click',()=>void amendObAuthorization(request,setRowFeedback));
     const reject=make('button','ob-btn-danger','Disapprove');reject.type='button';
     reject.addEventListener('click',()=>void decideObApproval(request,'REJECT',{setRowFeedback}));
     actions.append(amend,reject);
    }else if(request.status==='APPROVED'&&request.completionStatus!=='VERIFIED'&&!conflicts.length){
     const amend=make('button','quiet-button','Amend schedule');amend.type='button';
     amend.addEventListener('click',()=>void amendObAuthorization(request,setRowFeedback));
     const cancel=make('button','ob-btn-danger','Cancel OB');cancel.type='button';
     cancel.addEventListener('click',()=>void cancelObAuthorization(request,setRowFeedback));
     actions.append(amend,cancel);
    }
    if(request.status==='APPROVED'){
     const covToggle=make('button','quiet-button',cov.unresolvedCount>0?'Class coverage ('+cov.unresolvedCount+' to review)':'Affected classes ('+cov.total+')');
     covToggle.type='button';
     covToggle.addEventListener('click',()=>void loadPrincipalObCoverage());
     actions.append(covToggle);
    }
    if(authReview||request.status==='APPROVED'){
     if(window.AttendigoLocatorSlip)window.AttendigoLocatorSlip.attach(actions,request.requestId,{label:'Locator Slip',buttonClass:'quiet-button'});
    }
    if(actions.childNodes.length)body.append(actions);
    body.append(covPanel);
    item.append(body);
    const shouldAutoOpen=Boolean(conflicts.length||obFocusRequestId===request.requestId||(obApprovalScope==='coverage_required'&&cov.unresolvedCount>0&&requests.length<=5));
    item.open=shouldAutoOpen;
    if(shouldAutoOpen&&request.status==='APPROVED'&&(obApprovalScope==='coverage_required'||obFocusRequestId===request.requestId)){
     void loadPrincipalObCoverage(true);
    }
    item.addEventListener('toggle',()=>{
     if(!item.open)return;
     for(const other of host.querySelectorAll('details.ob-row[open]'))if(other!==item)other.open=false;
     if(request.status==='APPROVED'&&!covLoaded&&!covLoading)void loadPrincipalObCoverage(true);
    });
    host.append(item);
   }
  }catch(error){
   if(seq===obApprovalSequence){
    label.textContent=hadExistingRows
     ?'Could not refresh OB records ('+errorText(error)+'). Previously loaded records remain visible below.'
     :'Official Business records could not be loaded: '+errorText(error);
    const alertBox=make('div','ob-row-feedback is-error');alertBox.setAttribute('role','status');
    alertBox.append(make('span',null,label.textContent));
    const retry=make('button','quiet-button','Retry loading');retry.type='button';retry.style.minHeight='32px';
    retry.addEventListener('click',()=>void loadObApprovals());
    alertBox.append(retry);
    host.prepend(alertBox);
   }
  }
 }
 async function documentPrincipalCoverage(request,coverage,onSaved,setRowFeedback){
  if(obDecisionBusy||!window.AppDialog)return;
  obDecisionBusy=true;
  let saved=false;
  try{
   const outcomes=coverage.isElapsed
    ?[{value:'ELAPSED_DOCUMENTED',label:'Class was covered'},{value:'NO_COVERAGE_REQUIRED',label:'No coverage was needed'},{value:'RESCHEDULED',label:'Class was rescheduled'}]
    :[{value:'NO_COVERAGE_REQUIRED',label:'No coverage needed'},{value:'RESCHEDULED',label:'Class was rescheduled'}];
   const form=await window.AppDialog.form('Select what happened and add a short explanation. This records what happened without changing the past class schedule.',[
    {name:'outcome',label:'What happened to the class?',fullWidth:true,required:true,selectOptions:outcomes,defaultValue:outcomes[0].value,validate:v=>outcomes.some(o=>o.value===v)||'Select a valid outcome.'},
    {name:'note',label:'What happened? (required)',placeholder:'Example: Students completed a module, or another teacher covered the class.',helpText:'Name the teacher or activity, or explain why coverage was not needed.',inputType:'textarea',fullWidth:true,required:true,rows:3,maxLength:500,validate:v=>(v.trim().length>=3&&v.trim().length<=500)||'Enter 3–500 characters.'}
   ],{
    title:coverage.isElapsed?'Record what happened in class':'Document class coverage',
    eyebrow:'CLASS COVERAGE',layout:'ob-completion',
    summaryItems:[
     {label:'Employee',value:request.staffName||'Staff'},
     {label:'Class',value:coverage.gradeLevel+' '+coverage.section+' · '+(coverage.periodName||'Class')},
     {label:'Date & time',value:obShortDate(coverage.classDate)+' · '+obClock(coverage.startTime)+'–'+obClock(coverage.endTime),fullWidth:true}
    ],
    confirmText:'Save class record'
   });
   if(!form)return;
   const res=await fetch('/api/staff-attendance/official-business/'+encodeURIComponent(request.requestId)+'/coverage/'+encodeURIComponent(coverage.coverageId)+'/document',{
    method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({outcome:form.outcome,note:form.note.trim()})
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(data.error||'Could not save class coverage documentation.');
   saved=true;
   setRowFeedback?.('Class coverage recorded.','success');
   document.dispatchEvent(new Event('attendigo:requests-changed'));
  }catch(err){setRowFeedback?.(errorText(err),'error');}
  finally{obDecisionBusy=false;}
  if(saved){await onSaved?.();await loadObApprovals();}
 }
 async function amendObAuthorization(request,setRowFeedback){
  if(obDecisionBusy||!window.AppDialog)return;
  obDecisionBusy=true;let saved=false;
  try{
   const sp=obManilaParts(request.startsAt),ep=obManilaParts(request.endsAt);
   const conflicts=Array.isArray(request.conflicts)&&request.conflicts.length?request.conflicts:(request.completionConflicts||[]);
   const form=await window.AppDialog.form('Change the approved OB dates and times using verified travel documents. The original schedule stays on record.',[
    {name:'startDate',label:'Authorized start date (Philippine time)',inputType:'date',defaultValue:sp.date,required:true},
    {name:'startTime',label:'Authorized start time',inputType:'time',defaultValue:sp.time,required:true},
    {name:'endDate',label:'Authorized end date (Philippine time)',inputType:'date',defaultValue:ep.date,required:true},
    {name:'endTime',label:'Authorized end time',inputType:'time',defaultValue:ep.time,required:true,validate:(_v,vals)=>{
     const s=Date.parse(vals.startDate+'T'+vals.startTime+':00+08:00'),e=Date.parse(vals.endDate+'T'+vals.endTime+':00+08:00');
     return (Number.isFinite(s)&&Number.isFinite(e)&&e>s&&e-s<=14*86400000)||'End date/time must be after start date/time (max 14 days).';
    }},
    {name:'reason',label:'Reason for changing the schedule (10–1000 characters)',inputType:'textarea',fullWidth:true,required:true,rows:3,maxLength:1000,validate:v=>(v.trim().length>=10&&v.trim().length<=1000)||'Provide a documented reason (10–1000 characters).'},
    {name:'confirmed',inputType:'checkbox',fullWidth:true,required:true,checkboxLabel:'I confirm this schedule amendment is supported by verified authorization records.',requiredMessage:'Confirm the amendment before saving.'}
   ],{
    title:'Amend authorized OB schedule',eyebrow:'AUTHORIZATION AMENDMENT',layout:'ob-completion',
    summaryItems:[
     {label:'Employee',value:request.staffName||'Staff'},
     {label:'Purpose',value:request.purpose||'Official Business'},
     {label:'Current authorized window',value:obRangeText(request.startsAt,request.endsAt),fullWidth:true}
    ],
    conflictBanner:buildObConflictBanner(conflicts),
    confirmText:'Save schedule change'
   });
   if(!form)return;
   const startsAt=form.startDate+'T'+form.startTime+':00+08:00',endsAt=form.endDate+'T'+form.endTime+':00+08:00';
   const res=await fetch('/api/staff-attendance/official-business/'+encodeURIComponent(request.requestId)+'/amend',{
    method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({startsAt,endsAt,expectedStartsAt:new Date(request.startsAt).toISOString(),expectedEndsAt:new Date(request.endsAt).toISOString(),amendmentReason:form.reason.trim(),confirmAmendment:true})
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(data.error||'Could not amend Official Business authorization.');
   saved=true;obLastBanner={tone:'success',text:'Authorized OB schedule amended and audited for '+(request.staffName||'employee')+'.'};
   document.dispatchEvent(new Event('attendigo:requests-changed'));
  }catch(err){setRowFeedback?.(errorText(err),'error');}
  finally{obDecisionBusy=false;}
  if(saved){await loadObApprovals();void load();}
 }
 async function cancelObAuthorization(request,setRowFeedback){
  if(obDecisionBusy||!window.AppDialog)return;
  obDecisionBusy=true;let saved=false;
  try{
   const form=await window.AppDialog.form('Cancel this Official Business authorization. Future uncovered substitute assignments will be cleared without altering historical gate or DTR entries.',[
    {name:'reason',label:'Reason for cancellation (10–1000 characters)',inputType:'textarea',fullWidth:true,required:true,rows:3,maxLength:1000,validate:v=>(v.trim().length>=10&&v.trim().length<=1000)||'Provide a cancellation reason (10–1000 characters).'},
    {name:'confirmed',inputType:'checkbox',fullWidth:true,required:true,checkboxLabel:'I confirm cancellation of this Official Business authorization.',requiredMessage:'Confirm cancellation before proceeding.'}
   ],{
    title:'Cancel Official Business authorization',eyebrow:'AUTHORIZATION CANCELLATION',layout:'ob-completion',variant:'danger',
    summaryItems:[
     {label:'Employee',value:request.staffName||'Staff'},
     {label:'Purpose',value:request.purpose||'Official Business'},
     {label:'Authorized window',value:obRangeText(request.startsAt,request.endsAt),fullWidth:true}
    ],
    confirmText:'Cancel authorization'
   });
   if(!form)return;
   const res=await fetch('/api/staff-attendance/official-business/'+encodeURIComponent(request.requestId)+'/cancel',{
    method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({reason:form.reason.trim(),confirmCancel:true})
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(data.error||'Could not cancel Official Business authorization.');
   saved=true;obLastBanner={tone:'success',text:'Official Business authorization cancelled and audited.'};
   document.dispatchEvent(new Event('attendigo:requests-changed'));
  }catch(err){setRowFeedback?.(errorText(err),'error');}
  finally{obDecisionBusy=false;}
  if(saved){await loadObApprovals();void load();}
 }
 async function decideObApproval(request,decision,options={}){
  const opts=typeof options==='boolean'?{correct:options}:(options||{});
  const correct=Boolean(opts.correct),setRowFeedback=opts.setRowFeedback;
  if(obDecisionBusy||!window.AppDialog)return;
  obDecisionBusy=true;
  const label=$('principalObApprovalStatus'),controls=[...$('principalObApprovalList').querySelectorAll('button'),$('principalObPending'),$('principalObHistory'),$('principalObRefresh'),$('principalObPrevious'),$('principalObNext'),...document.querySelectorAll('#principalObSummaryGrid button')];
  controls.forEach(b=>b.disabled=true);
  let saved=false,shouldReload=false;
  try{
   const approving=decision==='APPROVE';
   const completion=request.status==='APPROVED'&&request.completionStatus==='PENDING_PRINCIPAL';
   const conflicts=Array.isArray(request.conflicts)&&request.conflicts.length?request.conflicts:(Array.isArray(request.completionConflicts)?request.completionConflicts:[]);
   let note='',correction={};
   if(completion&&correct&&approving){
    const authEndParts=obManilaParts(request.endsAt);
    const form=await window.AppDialog.form('Enter the date and time the OB actually ended, based on verified physical or certified evidence. The original submission stays on record.',[
     {name:'date',label:'Actual end date (Philippine time)',inputType:'date',defaultValue:authEndParts.date,required:true},
     {name:'time',label:'Actual end time',inputType:'time',defaultValue:authEndParts.time,required:true,helpText:'The approved end time is shown. Change it only if the verified evidence shows a different time.',validate:(v,vals)=>{
      const stamp=vals.date+'T'+v+':00+08:00',ms=Date.parse(stamp),start=Date.parse(request.startsAt);
      if(!Number.isFinite(ms)||ms<start||ms>Date.now()||ms>start+14*86400000)return 'Select a valid time between OB start and now (max 14 days).';
      if(ms===Date.parse(request.completionAt))return 'Enter a different time than the currently recorded completion.';
      return true;
     }},
     {name:'reason',label:'Why are you correcting the end time? (required)',placeholder:'Explain what the verified evidence shows.',inputType:'textarea',fullWidth:true,required:true,rows:2,maxLength:1000,validate:v=>!!v.trim()||'Explain the verified evidence supporting this correction.'},
     {name:'evidenceVerified',inputType:'checkbox',fullWidth:true,required:true,checkboxLabel:'I checked the physical or certified evidence and confirm this is the actual OB end time.',requiredMessage:'Confirm evidence verification before approving.'}
    ],{
     title:'Correct OB completion',eyebrow:'OB COMPLETION REVIEW',layout:'ob-completion',
     summaryItems:buildObVerificationSummary(request),
     conflictBanner:buildObConflictBanner(conflicts),
     confirmText:'Verify and save'
    });
    if(!form)return;
    correction={correctedCompletedAt:form.date+'T'+form.time+':00+08:00',expectedCompletionAt:new Date(request.completionAt).toISOString(),correctionReason:form.reason.trim()};
   }else if(completion&&approving){
    const form=await window.AppDialog.form('Check the reported end time and supporting evidence before confirming. Existing gate scans will not be changed.',[
     {name:'evidenceVerified',inputType:'checkbox',fullWidth:true,required:true,checkboxLabel:'I have verified the supporting OB completion evidence and actual completion date/time.',requiredMessage:'Confirm evidence verification before approving.'},
     {name:'note',label:'Notes (optional)',inputType:'textarea',fullWidth:true,rows:2,maxLength:1000,placeholder:'Optional note for the audit trail'}
    ],{
     title:'Verify OB completion',eyebrow:'OB COMPLETION VERIFICATION',layout:'ob-completion',
     summaryItems:buildObVerificationSummary(request),
     conflictBanner:buildObConflictBanner(conflicts),
     confirmText:'Verify OB completion'
    });
    if(!form)return;
    note=String(form.note||'').trim();
   }else if(completion&&!approving){
    const form=await window.AppDialog.form('Return this completion submission to the employee with clear correction instructions. The approved OB authorization remains unchanged.',[
     {name:'note',label:'Correction instructions for employee (required)',inputType:'textarea',fullWidth:true,required:true,rows:3,maxLength:1000,validate:v=>(!!v.trim()&&v.length<=1000)||'Provide clear correction instructions (max 1000 characters).'}
    ],{
     title:'Return OB completion for correction',eyebrow:'OB COMPLETION REVIEW',layout:'ob-completion',variant:'danger',
     summaryItems:buildObVerificationSummary(request),
     conflictBanner:buildObConflictBanner(conflicts),
     confirmText:'Ask employee to correct'
    });
    if(!form)return;
    note=String(form.note||'').trim();
   }else{
    const form=await window.AppDialog.form(approving?'Confirm authorization only after personally signing the required physical travel authorization.':'Provide a clear reason for disapproving this Official Business request.',[
     ...(approving?[{name:'signedAuthorization',inputType:'checkbox',fullWidth:true,required:true,checkboxLabel:'I have personally signed the physical travel authorization / Locator Slip for this Official Business.',requiredMessage:'Confirm your physical signature before authorizing.'}]:[]),
     {name:'note',label:approving?'Authorization remarks (optional)':'Reason for disapproval (required)',inputType:'textarea',fullWidth:true,required:!approving,rows:2,maxLength:1000,validate:v=>v.length<=1000&&(approving||!!v.trim())||'Enter a valid note (max 1000 characters).'}
    ],{
     title:approving?'Authorize Official Business':'Disapprove Official Business',
     eyebrow:'OB AUTHORIZATION',layout:'ob-completion',variant:approving?undefined:'danger',
     summaryItems:[
      {label:'Employee',value:(request.staffName||'Staff')+(request.departmentName?' · '+request.departmentName:'')},
      {label:'Destination',value:request.destination||'Not supplied'},
      {label:'Purpose',value:request.purpose||'Official Business',fullWidth:true},
      {label:'Requested OB window',value:obRangeText(request.startsAt,request.endsAt),fullWidth:true}
     ],
     conflictBanner:buildObConflictBanner(conflicts),
     confirmText:approving?'Authorize Official Business':'Disapprove'
    });
    if(!form)return;
    note=String(form.note||'').trim();
   }
   const response=await fetch('/api/staff-attendance/official-business/'+encodeURIComponent(request.requestId)+(completion?'/completion-decide':'/decide'),{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(completion?{decision,note,evidenceVerified:approving,...correction}:{decision,note,signedAuthorization:approving})});
   const data=await response.json().catch(()=>({}));
   if(!response.ok){
    if((data.code==='OB_COMPLETION_CONFLICT'||data.code==='OB_AUTHORIZATION_CONFLICT')&&Array.isArray(data.conflicts)){
     shouldReload=true;
     setRowFeedback?.((data.error||'Authorization conflict detected.')+' Use the conflict resolution actions above.','error');
     await window.AppDialog.alert(data.error||'Authorization conflict detected.',{
      title:'OB conflict requires resolution',eyebrow:'RECONCILIATION REQUIRED',
      conflictBanner:buildObConflictBanner(data.conflicts)
     });
     return;
    }
    throw Error(data.error||'Decision could not be saved.');
   }
   saved=true;
   obLastBanner={
    tone:'success',
    text:completion
     ?(approving?'OB completion verified for '+(request.staffName||'employee')+'. Request moved to Completed history and DTR reconciliation updated.':'OB completion returned to '+(request.staffName||'employee')+' for correction.')
     :(approving?'Official Business authorized for '+(request.staffName||'employee')+'. Affected classes have been checked for coverage.':'Official Business request disapproved.')
   };
   document.dispatchEvent(new Event('attendigo:requests-changed'));
  }catch(error){
   if(setRowFeedback)setRowFeedback(errorText(error),'error');
   else label.textContent=errorText(error);
  }
  finally{obDecisionBusy=false;controls.forEach(b=>b.disabled=false);$('principalObPrevious').disabled=obApprovalOffset===0;}
  if(saved||shouldReload){await loadObApprovals();void load();}
 }
 function renderPriorities(data){
  const root=$('priorityBreakdown');root.replaceChildren();
  const leave=data.approvals?.leave||{},ob=data.approvals?.ob||{},m=data.metrics||{};
  const departmentRows=Array.isArray(data.approvalDepartments)?data.approvalDepartments:[];
  const knownDepartments=new Set((data.departments||[]).map(d=>d.departmentId));
  const entries=[
   ['Leave: Department recommendation',leave.PENDING_HEAD||0,'Awaiting the Department Head review','LEAVE','PENDING_HEAD'],
   ['Leave: School review',leave.PENDING_ADMIN||0,'Waiting for authorized school-level review','LEAVE','PENDING_ADMIN'],
   ['Leave: Official decision',leave.PENDING_EXTERNAL||0,'Requires documented decision by the authorized official','LEAVE','PENDING_EXTERNAL'],
   ['OB: Department review',ob.PENDING_HEAD||0,'Waiting for Department Head recommendation','OB','PENDING_HEAD'],
   ['OB: School review',ob.PENDING_ADMIN||0,'Awaiting school authorization or external SDO coordination','OB','PENDING_ADMIN'],
   ['DTR: Unverified slots',m.pendingDtrSlots||0,'Selected school date · not certified',null,null]
  ];
  function addDepartmentButton(parent,row){
   const department=row.departmentName||'Unassigned / unavailable department';
   const navigable=Boolean(row.departmentId&&knownDepartments.has(row.departmentId));
   const item=make(navigable?'button':'div','priority-department-row');
   if(navigable){
    item.type='button';
    item.title='Filter this read-only dashboard to '+department;
    item.setAttribute('aria-label','Show '+department+' pending school actions ('+fmt(row.total)+')');
    item.addEventListener('click',()=>{
     $('departmentFilter').value=row.departmentId;
     void load();
    });
   }
   item.append(make('span','priority-department-name',department),
    make('span','priority-department-count',fmt(row.total)));
   parent.append(item);
  }
  for(const [label,value,explain,kind,stage] of entries){
   const card=make('div','priority-card');
   card.append(make('h3',null,label),make('strong',null,fmt(value)),make('p',null,explain));
   if(kind&&numeric(value)>0){
    const departmentEntries=departmentRows.filter(r=>r.kind===kind&&r.status===stage&&numeric(r.total)>0);
    if(departmentEntries.length){
     const group=make('div','priority-department-group');
     group.append(make('span','priority-department-heading','Originating department'));
     for(const item of departmentEntries)addDepartmentButton(group,item);
     card.append(group);
    }else card.append(make('p','priority-department-unavailable','Department breakdown unavailable; verify the source record with School Admin.'));
   }
   root.append(card);
  }
  const host=$('actionInboxDepartmentSummary');
  if(!host)return;
  host.replaceChildren();
  const total=numeric(data.approvals?.totalPending);
  const departments=new Map();
  for(const item of departmentRows){
   if(!['LEAVE','OB'].includes(item.kind)||numeric(item.total)===0)continue;
   const key=item.departmentId||'unassigned';
   const existing=departments.get(key);
   if(existing)existing.total+=numeric(item.total);
   else departments.set(key,{departmentId:item.departmentId,
    departmentName:item.departmentName,total:numeric(item.total)});
  }
  if(total===0)host.append(make('span',null,'No pending leave or OB requests by department.'));
  else if(departments.size){
   host.append(make('span','priority-summary-label','Pending requests from:'));
   const names=[...departments.values()].sort((a,b)=>a.departmentName.localeCompare(b.departmentName));
   for(const row of names)addDepartmentButton(host,row);
  }else host.append(make('span',null,'Department source details are currently unavailable.'));
  if(data.departmentId){
   const reset=make('button','priority-reset','Show all departments');
   reset.type='button';
   reset.addEventListener('click',()=>{$('departmentFilter').value='';void load();});
   host.append(reset);
  }
 }
 function renderDefinitions(data){
  const host=$('definitionList');host.replaceChildren();
  const definitions={
   'Staff with verified punch':data.definitions?.withVerifiedPunch,
   'Verified DTR slots':data.definitions?.verifiedDtrSlots,
   'Accepted classroom check-ins':data.definitions?.acceptedClassCheckins,
   'Pending school requests':data.definitions?.pendingApprovals,
   'No activity recorded':data.definitions?.noData,
   'Student enrollment':'Active student records count uses active learner roster; active school year enrollment is separately derived from ENROLLED students only.'
  };
  for(const [name,meaning] of Object.entries(definitions)){
   const card=make('div','definition-item');
   card.append(make('strong',null,name),make('p',null,meaning||'No definition was returned by the server.'));
   host.append(card);
  }
 }

 // Only missing documented classroom coverage is raised to the Principal.
 // Routine leave/OB review states are kept under the collapsed reference list.
 function renderClassImpact(data,errorMessage=''){
  const detail=$('principalClassImpactList'),scope=$('principalClassImpactStatus'),
   total=$('principalClassImpactTotal'),overview=$('principalClassOverviewStatus');
  if(!detail||!scope||!total||!overview)return;
  detail.replaceChildren();
  if(!data){
   const message=errorMessage||'Checking recorded class coverage for the next seven days…';
   scope.textContent=message;
   overview.textContent=message;
   total.textContent='Not verified';
   $('heroPending').textContent='—';
   if(errorMessage)detail.append(make('p','source-note',
    'Coverage cannot currently be verified. Do not interpret this as zero uncovered classes.'));
   return;
  }
  const cases=Array.isArray(data.cases)?data.cases:[];
  const number=data.limited?fmt(data.atLeast||cases.length)+'+':fmt(data.unresolvedCount);
  const hasAlerts=data.limited||numeric(data.unresolvedCount)>0;
  $('heroPending').textContent=number;
  total.textContent=number+' period'+(!data.limited&&numeric(data.unresolvedCount)===1?'':'s');
  if(!hasAlerts){
   const message='No approved leave/OB class periods without recorded coverage from '+
    data.fromDate+' through '+data.throughDate+'.';
   scope.textContent=message;
   overview.textContent='No uncovered class periods from '+data.fromDate+' through '+data.throughDate+'.';
   detail.append(make('div','principal-class-covered','No unresolved class coverage was found. Department-managed requests do not generate a Principal alert.'));
  }else{
   scope.textContent='Only approved leave/OB periods without recorded substitutes or valid timetable adjustments are shown. '+
    (data.limited?'Additional records exist; filter by department to review more.':'');
   overview.textContent=number+' class period'+(!data.limited&&numeric(data.unresolvedCount)===1?'':'s')+
    ' still need'+(!data.limited&&numeric(data.unresolvedCount)===1?'s':'')+
    ' coverage documented by the department. Select Review class coverage.';
   for(const row of cases.slice(0,60)){
    const card=make('article','principal-class-impact-row');
    const head=make('div','principal-class-impact-row-head');
    const gradeLabel=row.gradeLevel?(/^grade\b/i.test(String(row.gradeLevel).trim())?String(row.gradeLevel).trim():'Grade '+row.gradeLevel):'';
    const title=make('strong',null,[
     gradeLabel,
     row.section||'Section not recorded'
    ].filter(Boolean).join(' · '));
    const when=make('span',null,row.date+' · '+(row.startTime||'—')+'–'+(row.endTime||'—'));
    head.append(title,when);
    const line=make('p',null,
      (row.periodName||'Scheduled class')+' · '+(row.kind==='OB'?'Approved OB':'Approved leave')+
      ' · No recorded substitute');
    const footer=make('div','principal-class-impact-row-footer');
    footer.append(make('span','principal-class-impact-department',row.departmentName||'Department unavailable'));
    const valid=Boolean(row.departmentId&&(latest?.departments||[]).some(d=>d.departmentId===row.departmentId));
    if(row.kind==='OB'&&row.requestId){
     const openOb=make('button','quiet-button','Review OB & coverage ↗');
     openOb.type='button';
     openOb.addEventListener('click',()=>openObRecordInCenter(row.requestId,{filter:'coverage_required'}));
     footer.append(openOb);
    }
    if(valid){
     const button=make('button','quiet-button','Filter department');
     button.type='button';
     button.addEventListener('click',()=>{$('departmentFilter').value=row.departmentId;void load();});
     footer.append(button);
    }
    card.append(head,line,footer);detail.append(card);
   }
   if(cases.length>60)detail.append(make('p','source-note',
     'Showing the first 60 of '+number+' returned period(s). Use the department filter for a focused view.'));
  }
  if(latest){
   const m=latest.metrics||{};
   $('principalSchoolAlerts').textContent=fmt(m.pendingDtrSlots)+' DTR slots pending verification; '+
    (hasAlerts?number+' approved leave/OB class period(s) without recorded coverage.':
      'No approved leave/OB class coverage exceptions found in the next seven days.')+
    ' Other leave/OB workflow stages are informational only.';
  }
 }
 function renderBriefing(data){
  const host=$('briefingActions'),summary=$('briefingSummary'),scope=$('briefingScope');
  if(!host||!summary||!scope)return;
  host.replaceChildren();
  const m=data.metrics||{},a=data.approvals||{},loc=data.locationSetup||{};
  const pendingDtr=numeric(m.pendingDtrSlots);
  const openRequests=numeric(a.totalPending);
  const totalDepartments=numeric(loc.total),approvedDepartments=numeric(loc.approved);
  const unapprovedDepartments=Math.max(0,totalDepartments-approvedDepartments);
  const dept=data.departmentId?($('departmentFilter').selectedOptions?.[0]?.textContent||'Selected department'):'All departments';
  scope.textContent=dept+' · '+data.schoolDate;
  summary.textContent='For '+data.schoolDate+', '+fmt(m.verifiedDtrSlots)+
   ' verified staff DTR slot entries and '+fmt(m.pendingDtrSlots)+
   ' pending DTR slot entries were recorded in this scope. No employee absence or punctuality is inferred.';
  const impactCount=classImpact
   ?(classImpact.limited?fmt(classImpact.atLeast||classImpact.cases?.length||0)+'+':fmt(classImpact.unresolvedCount))
   :'—';
  const impacted=Boolean(classImpact&&(classImpact.limited||numeric(classImpact.unresolvedCount)>0));
  const items=[
   {
    icon:'calendar',name:'Class coverage exceptions',value:impactCount+' periods',
    text:!classImpact?'Checking seven-day approved leave and OB coverage.':
     impacted?'Department has not yet recorded substitute coverage for the flagged classes.':
      'No unresolved class coverage is recorded. Resolved departmental actions stay off the Principal alert list.',
    action:'Inspect class coverage',kind:!classImpact?'neutral':impacted?'attention':'stable',
    click:()=>{switchSection('priorities');selectReviewQueue('principalCoverageQueue');}
   },
   {
    icon:'clock',name:'Attendance evidence',value:fmt(pendingDtr)+' pending',
    text:pendingDtr? 'Review the original evidence before accepting DTR slots.':
      'No unverified DTR slots are recorded for this date. This does not establish full attendance.',
    action:'Inspect DTR',kind:pendingDtr?'attention':'stable',
    click:()=>{$('staffStatus').value=pendingDtr?'pending':'all';switchSection('staff');renderStaff();}
   },
   {
    icon:'workflow',name:'Administrative workflow reference',value:fmt(openRequests)+' in review',
    text:'Department-managed leave and OB review counts are not instructional coverage alerts.',
    action:'View stage counts',kind:'neutral',click:()=>{switchSection('priorities');selectReviewQueue('principalWorkflowDetails');}
   },
   {
    icon:'pin',name:'Department QR readiness',value:fmt(approvedDepartments)+' / '+fmt(totalDepartments),
    text:totalDepartments===0?'No active department locations are available for comparison.':
     unapprovedDepartments?
      fmt(unapprovedDepartments)+' department location(s) lack an approved QR check-in point.':
      'All returned department locations have approved QR check-in points.',
    action:'Explore departments',kind:unapprovedDepartments?'attention':'stable',
    click:()=>switchSection('departments')
   },
   {
    icon:'check',name:'Learner scan activity',value:fmt(m.acceptedClassCheckins)+' learners',
    text:'Unique learners with an accepted classroom QR Time-In on the selected school date. This is not the official SF2 attendance count.',
    action:'Understand measure',kind:'neutral',click:()=>switchSection('definitions')
   }
  ];
  for(const item of items){
   const button=make('button','briefing-item briefing-'+item.kind);
   button.type='button';
   const heading=make('span','briefing-item-head');
   heading.append(principalIcon('briefing-item-icon',item.icon),
    make('strong',null,item.name));
   const count=make('span','briefing-item-value',item.value);
   const description=make('span','briefing-item-description',item.text);
   const action=make('span','briefing-item-link',item.action);
   const arrow=make('span',null,' ↗');
   arrow.setAttribute('aria-hidden','true');
   action.append(arrow);
   button.append(heading,count,description,action);
   button.addEventListener('click',item.click);
   host.append(button);
  }
 }
 function recognitionEmpty(icon,title,description){
  const element=make('div','recognition-empty');
  const symbol=principalIcon('recognition-empty-icon',({'–':'empty','☀':'sun','✦':'award'})[icon]||'empty');
  symbol.setAttribute('aria-hidden','true');
  const body=make('div');
  body.append(make('strong',null,title),make('p',null,description));
  element.append(symbol,body);
  return element;
 }
 function renderEarlyArrivals(data){
  const host=$('earlyArrivalsList'),count=$('earlyArrivalsCount');
  host.replaceChildren();
  const entries=data.earlyArrivals?.entries;
  const date=data.schoolDate||'selected date';
  $('earlyArrivalsSubtitle').textContent='Photo-verified gate entry before 7:00 AM · '+date+' · Asia/Manila';
  if(!Array.isArray(entries)){
   count.textContent='Data unavailable';
   count.dataset.state='empty';
   host.append(recognitionEmpty('–','Arrival data unavailable',
    'Verified gate entry records could not be checked. No attendance conclusion can be made.'));
   return;
  }
  count.textContent=entries.length+' verified '+(entries.length===1?'arrival':'arrivals');
  count.dataset.state=entries.length?'active':'empty';
  if(!entries.length){
   host.append(recognitionEmpty('☀','No verified early arrivals on this date',
    'No photo-verified entries before 7:00 AM for this date. This does not mean teachers were absent or late.'));
   return;
  }
  for(const person of entries){
   const item=make('div','principal-early-person');
   const avatar=make('span','principal-early-avatar','★');
   avatar.setAttribute('aria-hidden','true');
   const detail=make('div','principal-early-person-detail');
   detail.append(make('strong',null,person.name||'Teacher'),make('span',null,person.department||'Department not assigned'));
   const time=make('span','principal-early-time',String(person.arrivalTime||'—').slice(0,5));
   time.setAttribute('aria-label','Verified entry at '+time.textContent+' Philippine time');
   item.append(avatar,detail,time);host.append(item);
  }
 }
 function renderWatchNominees(data){
  const host=$('principalWatchNomineeList'),count=$('principalWatchCount'),
    period=$('principalWatchPeriod'),award=data.watchNominees;
  host.replaceChildren();
  if(!award||!Array.isArray(award.entries)){
   count.textContent='Data unavailable';
   count.dataset.state='empty';
   period.textContent='Recognition evidence could not be verified.';
   host.append(recognitionEmpty('–','Nomination data unavailable',
    'The evidence source could not be verified. No award decisions can be made from this display.'));
   return;
  }
  period.textContent='Rolling 30-day window · '+award.periodStart+' to '+award.periodEnd+
   ' · Asia/Manila · '+(data.departmentId?'selected department':'all departments');
  count.textContent=award.entries.length+' '+(award.entries.length===1?'candidate':'candidates');
  count.dataset.state=award.entries.length?'active':'empty';
  if(!award.entries.length){
   host.append(recognitionEmpty('✦','No candidates in this period',
    'No teacher meets all Watch Recognition thresholds yet. This is not an absence or performance finding.'));
   return;
  }
  for(const [i,person] of award.entries.entries()){
   const card=make('div','principal-watch-person');
   const numeral=make('span','principal-watch-rank',String(i+1));numeral.setAttribute('aria-label','Shortlist position '+(i+1));
   const identity=make('div','principal-watch-person-detail');
   identity.append(make('strong',null,person.name||'Teacher'),
    make('span',null,person.department||'Department not assigned'));
   const metrics=make('div','principal-watch-metrics');
   metrics.append(make('strong',null,String(person.earlyDays||0)+' early-entry days'),
    make('span',null,String(person.activeWeeks||0)+' different weeks'));
   card.append(numeral,identity,metrics);
   host.append(card);
  }
 }
 function render(data){
  latest=data;applyDepartmentOptions(data);applyMetrics(data);renderTrend(data);
  renderAttention(data);renderDepartments(data);renderStaff();renderPriorities(data);renderDefinitions(data);renderBriefing(data);renderEarlyArrivals(data);renderWatchNominees(data);
  const scope=data.departmentId?($('departmentFilter').selectedOptions?.[0]?.textContent||'Selected department'):'All departments';
  status('Live report · '+scope+' · '+data.schoolDate+' · verified source records only','success');
 }
 async function loadInsights(query,current,signal){
  const host=$('schoolInsights');
  if(!host)return;
  try{
   const response=await fetch('/api/principal/insights?'+query.toString(),{credentials:'same-origin',cache:'no-store',signal});
   if(response.status===401){await revokeAndRedirectToLogin();return;}
   if(!response.ok)throw Error('Report unavailable');
   const report=await response.json();
   if(sequence!==current)return;
   window.renderPrincipalInsights(host,report,date=>{$('reportDate').value=date;void load();},
     id=>{$('departmentFilter').value=id;void load();});
  }catch(error){
   if(sequence===current&&error.name!=='AbortError')host.textContent='Attendance and learning data is unavailable. Refresh to check again.';
  }
 }
 async function load(){
  if($('schoolInsights'))$('schoolInsights').textContent='Checking attendance and learning records…';
  if(abort)abort.abort();abort=new AbortController();const current=++sequence;
  classImpact=null;
  renderClassImpact(null);
  $('refreshDashboard').disabled=true;
  status('Checking live school records. DTR summaries are read-only…');
  try{
   const query=new URLSearchParams({date:$('reportDate').value,days:$('periodFilter').value});
   if($('departmentFilter').value)query.set('departmentId',$('departmentFilter').value);
   const response=await fetch('/api/principal/overview?'+query.toString(),
    {credentials:'same-origin',cache:'no-store',signal:abort.signal});
   if(response.status===401){await revokeAndRedirectToLogin();return;}
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(data.error||'Report request failed ('+response.status+').');
   if(current!==sequence)return;
   render(data);
   void loadInsights(query,current,abort.signal);
   if(['personal','calendar','security'].includes(activeSection))void loadWorkspace();
   // Isolated optional read: an unavailable coverage source does not hide DTR
   // metrics or turn unknown instructional coverage into a false zero.
   try{
    const coverageQuery=new URLSearchParams();
    if($('departmentFilter').value)coverageQuery.set('departmentId',$('departmentFilter').value);
    const coverageResponse=await fetch('/api/principal/class-impact?'+coverageQuery,
     {credentials:'same-origin',cache:'no-store',signal:abort.signal});
    if(coverageResponse.status===401){await revokeAndRedirectToLogin();return;}
    const info=await coverageResponse.json().catch(()=>({}));
    if(!coverageResponse.ok)throw Error(info.error||'Class coverage request failed ('+coverageResponse.status+').');
    if(current!==sequence)return;
    classImpact=info;
    renderClassImpact(classImpact);
    if(latest){renderBriefing(latest);renderAttention(latest);}
   }catch(error){
    if(error.name==='AbortError'||current!==sequence)return;
    classImpact=null;
    renderClassImpact(null,'Could not verify class coverage. '+errorText(error));
    if(latest){renderBriefing(latest);renderAttention(latest);}
   }
  }catch(error){
   if(error.name==='AbortError'||current!==sequence)return;
   latest=null;
   if($('schoolInsights'))$('schoolInsights').textContent='Check your connection and refresh the report.';
   $('departmentLunchLocationNote').hidden=true;
   $('attentionList').replaceChildren(make('p','source-note','Current review counts are unavailable.'));
   $('briefingActions').replaceChildren();
   $('briefingSummary').textContent='School records could not be verified.';
   $('earlyArrivalsList').replaceChildren(make('p','source-note','Early-arrival records are currently unavailable; no recognition can be verified.'));
   $('earlyArrivalsCount').textContent='Unavailable';
   $('principalWatchNomineeList').replaceChildren(make('p','source-note','Watch nomination records are unavailable; no candidate can be verified.'));
   $('principalWatchCount').textContent='Unavailable';
   for(const id of ['withVerifiedPunch','pendingDtrSlots','activeStudentRecords','acceptedClassCheckins','heroPending'])$(id).textContent='—';
   status('Unable to verify school records: '+errorText(error)+'. Retry; no estimated figures are displayed.','error');
  }finally{if(current===sequence)$('refreshDashboard').disabled=false;}
 }
 function downloadCsv(){
  if(!latest)return;
  const columns=['Name','Role','Department','Verified slots','Pending slots','Approved leave on date','Status'];
  const data=filteredStaff().map(r=>[r.name,r.role,r.department||'Unassigned',
   r.verifiedSlots,r.pendingSlots,r.approvedLeave?'Yes':'No',statusOf(r).label]);
  const csv=[columns,...data].map(row=>row.map(csvSafe).join(',')).join('\r\n');
  const blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob),anchor=document.createElement('a');
  anchor.href=url;anchor.download='attendigo-principal-staff-'+latest.schoolDate+'.csv';
  document.body.append(anchor);anchor.click();anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),0);
 }

 const ownSlotLabels={AM_IN:'AM time-in',AM_OUT:'AM time-out',PM_IN:'PM time-in',PM_OUT:'PM time-out'};
 const manilaTime=value=>value?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(value)):'Not recorded';
 let personalRevision=0;
 async function loadPersonal(){
  if(activeSection!=='personal')return;
  const request=++personalRevision,date=$('personalDate').value;
  const message=$('personalFeedback');
  message.textContent='Reading your verified attendance…';
  try{
   const opts={credentials:'same-origin',cache:'no-store'};
   const [d,g]=await Promise.all([
    fetch('/api/staff-attendance/my/dtr?date='+encodeURIComponent(date),opts),
    fetch('/api/teacher/my-gate-attendance?from='+encodeURIComponent(date)+'&to='+encodeURIComponent(date),opts)
   ]);
   if(d.status===401||g.status===401){await revokeAndRedirectToLogin();return;}
   const dtr=await d.json().catch(()=>({})),gate=await g.json().catch(()=>({}));
   if(!d.ok||!g.ok)throw Error(dtr.error||gate.error||'Could not verify your attendance.');
   if(request!==personalRevision)return;
   const slots=$('personalSlots');slots.replaceChildren();
   for(const item of dtr.slots||[]){
    const card=make('div','personal-slot');
    card.append(make('span',null,ownSlotLabels[item.slot]||item.slot),
      make('strong',null,item.status==='VERIFIED'&&item.occurredAt?manilaTime(item.occurredAt):'No verified punch'));
    card.title=item.status==='VERIFIED'?'Verified official DTR slot':'No verified official DTR slot in this source for the selected date; this does not establish absence.';
    slots.append(card);
   }
   const host=$('personalGate');host.replaceChildren();
   for(const event of gate.events||[]){
    const item=make('div','attention-item');
    item.append(make('strong',null,event.eventType==='TIME_IN'?'Gate entry':'Gate exit'),
     make('span',null,manilaTime(event.occurredAt)));
    host.append(item);
   }
   if(!gate.events?.length)host.append(make('p','source-note','No verified gate movements for this date.'));
   message.textContent='Loaded verified source records for '+date+'. Unverified entries, leave and OB are not included in these DTR slots.';
  }catch(error){
   if(request!==personalRevision)return;
   message.textContent='Attendance source unavailable — times cannot be determined. '+errorText(error);
   $('personalSlots').replaceChildren();$('personalGate').replaceChildren();
  }
 }
 function updateBadgeAccess(){
  const available=Boolean(badgeUser&&badgeOnline);
  $('principalBadgePhoto').hidden=!available;
  $('principalBadgeOffline').hidden=available;
  $('showPrincipalBadge').hidden=!available;
  if(available&&activeSection==='badge'){
   window.ProfilePhotos?.mountSelf({role:badgeUser.role,container:'#principalBadgePhoto',displayName:badgeUser.displayName||badgeUser.username});
  }
 }
 async function showBadge(){
  if(!badgeUser||!badgeOnline)return;
  const button=$('showPrincipalBadge');button.disabled=true;
  $('badgeNotice').textContent='Checking your staff identity…';
  try{
   const response=await fetch('/api/staff-attendance/my/badge',{method:'POST',credentials:'same-origin',cache:'no-store'});
   if(response.status===401){await revokeAndRedirectToLogin();return;}
   const data=await response.json().catch(()=>({}));
   if(response.status===409){
    $('badgeNotice').textContent='An approved photo is required. Submit your profile photo for School Admin approval, then try again.';
    return;
   }
   if(!response.ok)throw Error(data.error||'Your badge is unavailable.');
   if(!badgeOnline||document.hidden)return;
   $('principalBadgeImage').src=data.qrCode;
   $('badgeEmployeeName').textContent=data.displayName||'School Principal';
   $('badgeImageWrap').hidden=false;$('hidePrincipalBadge').hidden=false;
   $('badgeNotice').textContent='Show your private QR only to an authorized Gatekeeper.';
  }catch(error){$('badgeNotice').textContent=errorText(error);}
  finally{button.disabled=false;}
 }
 function hideBadge(){
  $('principalBadgeImage').removeAttribute('src');
  $('badgeImageWrap').hidden=true;$('hidePrincipalBadge').hidden=true;
  $('badgeNotice').textContent='Your badge is hidden. Viewing a badge never records attendance.';
 }


 const showList=(id,rows,render,empty)=>{
  const host=$(id);if(!host)return;host.replaceChildren();
  if(!Array.isArray(rows)){host.append(make('p','source-note','Source unavailable.'));return;}
  if(!rows.length){host.append(make('p','source-note',empty||'No records found.'));return;}
  for(const row of rows.slice(0,30)){
   const item=make('div','principal-record-item');
   const lines=render(row);
   item.append(make('strong',null,lines[0]),make('small',null,lines[1]||''));
   host.append(item);
  }
 };
 const sectionRows=(data,key)=>data?.sections?.[key]?.available?data.sections[key].rows:null;
 let workspaceLoading=null;
 async function loadWorkspace(){
  if(workspaceLoading)return workspaceLoading;
  workspaceLoading=(async()=>{
   try{
    const response=await fetch('/api/principal/workspace?date='+encodeURIComponent($('reportDate').value),{credentials:'same-origin',cache:'no-store'});
    if(response.status===401){await revokeAndRedirectToLogin();return;}
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.error||'Leadership details unavailable.');
    const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    showList('principalOperatingDays',sectionRows(data,'operatingDays'),x=>[
     weekdays[Number(x.dayOfWeek)]||'Day '+x.dayOfWeek,x.operating?'Scheduled operating day':'Not scheduled'],'Operating days have not been configured.');
    showList('principalCalendarEvents',sectionRows(data,'calendar'),x=>[
     (x.date||'School date')+(x.title?' · '+x.title:''),
     String(x.type||'Recorded exception').replaceAll('_',' ')+
      (x.suspensionTime?' (from '+String(x.suspensionTime).slice(0,5)+')':x.dismissalTime?' (dismissal '+String(x.dismissalTime).slice(0,5)+')':'')
    ],'No calendar exceptions recorded in the next 45 days.');
    $('principalCalendarStatus').textContent='School-scoped calendar sources · '+data.date;
    const keeper=sectionRows(data,'gatekeeperAccounts')?.[0];
    const movements=sectionRows(data,'gateActivity')?.[0];
    const pending=sectionRows(data,'gatePending')?.[0];
    $('principalKeeperTotal').textContent=keeper?fmt(keeper.total):'—';
    $('principalKeeperActive').textContent=keeper?fmt(keeper.active)+' active accounts':'Source unavailable';
    $('principalGateVerified').textContent=movements?fmt(movements.verifiedMovements):'—';
    $('principalGateScanned').textContent=movements?fmt(movements.staffScanned):'—';
    $('principalGatePending').textContent=pending?fmt(pending.pendingEvents):'—';
    $('principalSecurityStatus').textContent='Selected school date '+data.date+' · verified source data only';
   }catch(err){
    for(const id of ['principalOperatingDays','principalCalendarEvents']){
     const el=$(id);if(el)el.textContent='Source currently unavailable. '+errorText(err);
    }
    $('principalCalendarStatus').textContent='School calendar unavailable.';
    $('principalSecurityStatus').textContent='Gate overview unavailable.';
   }
  })();
  try{await workspaceLoading;}finally{workspaceLoading=null;}
 }
 function exportLeadershipSummary(){
  if(!latest){status('Load a verified dashboard first.','error');return;}
  const source=latest;
  const rows=[
   ['School',source.school?.schoolName||''],['School date',source.schoolDate],
   ['Verified staff',source.metrics?.withVerifiedPunch],['Verified DTR slots',source.metrics?.verifiedDtrSlots],
   ['Pending DTR slots',source.metrics?.pendingDtrSlots],
   ['Active students',source.enrollment?.activeStudentRecords],
   ['Accepted class check-ins',source.metrics?.acceptedClassCheckins],
   ['Pending leave/OB requests',source.approvals?.totalPending],
   ['Department lunch QR locations pending under the former approval process',source.locationSetup?.pending]
  ];
  const csv=[['Metric','Source value'],...rows].map(line=>line.map(csvSafe).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='attendigo-principal-summary-'+source.schoolDate+'.csv';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
 }
 function sdoPhase(x){
  if(x.status==='APPROVED')return 'Approved · external decision verified';
  if(x.status==='REJECTED')return 'Disapproved · decision recorded';
  if(x.status==='CANCELLED')return 'Cancelled';
  if(x.sdoSubmittedAt)return 'Submitted to SDO · awaiting official decision';
  return 'Filed · awaiting school handoff to SDO';
 }
 async function loadSdoRequests(){
  if(!currentRole)return;
  try{
   const response=await fetch('/api/principal/sdo-requests',{credentials:'same-origin',cache:'no-store'});
   if(response.status===401){await revokeAndRedirectToLogin();return;}
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(data.error||'Unable to load SDO applications.');
   const list=$('principalSdoRequestList');
   list.replaceChildren();
   const requests=Array.isArray(data.requests)?data.requests:[];
   const mine=requests.filter(r=>currentRole==='PRINCIPAL');
   for(const r of mine){
    const item=make('div','principal-record-item');
    item.append(make('strong',null,(r.kind==='LEAVE'?'Leave: ':'Official business: ')+(r.title||'Request')),
      make('small',null,sdoPhase(r)+' · '+String(r.startDate||'').slice(0,10)),
      make('small',null,r.handoffReference?'SDO reference: '+r.handoffReference:'School Admin will record the SDO submission'));
    if(r.kind==='LEAVE'){
     const form=make('button','quiet-button','Print prefilled CSC Form 6');
     form.type='button';form.addEventListener('click',()=>void showForm6(r.requestId));item.append(form);
    }
    if(r.kind==='OB'&&r.signedFilename){
     const link=make('a','text-link','Download signed OB decision');
     link.href='/api/principal/sdo-requests/ob/'+encodeURIComponent(r.requestId)+'/document';
     item.append(link);
    }
    list.append(item);
   }
   if(currentRole==='PRINCIPAL'&&!mine.length)
    list.append(make('p','source-note','No requests filed yet.'));
  }catch(error){
   $('principalSdoRequestList').textContent='Requests unavailable: '+errorText(error);
  }
 }
 async function showForm6(id){
  window.open('/leave-form6.html?requestId='+encodeURIComponent(id),'_blank','noopener');
 }
 async function submitPrincipalLeave(){
  const form=$('principalLeaveForm'),status=$('principalLeaveFormStatus');
  const button=form.querySelector('[type="submit"]');
  if(button.disabled||!form.reportValidity())return;
  const data=new FormData(form);
  button.disabled=true;status.textContent='Submitting leave application…';
  try{
   const payload={leaveType:data.get('leaveType'),creditAccount:'NONE',
    startDate:data.get('startDate'),endDate:data.get('endDate'),
    reason:data.get('reason'),details:'',commutation:'NOT_REQUESTED'};
   const response=await fetch('/api/staff-leave/requests',{method:'POST',credentials:'same-origin',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(result.error||'Leave filing failed.');
   status.textContent='Filed. Awaiting School Admin handoff to SDO. This is NOT approved leave.';
   form.reset();void loadSdoRequests();void loadWorkspace();
  }catch(error){status.textContent=errorText(error);}
  finally{button.disabled=false;}
 }
 async function submitPrincipalOb(){
  const form=$('principalObForm'),status=$('principalObFormStatus');
  const button=form.querySelector('[type="submit"]');
  if(button.disabled||!form.reportValidity())return;
  const data=new FormData(form);
  button.disabled=true;status.textContent='Submitting official business…';
  try{
   const start=new Date(String(data.get('startsAt'))),end=new Date(String(data.get('endsAt')));
   if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime()))throw Error('Select valid dates and times.');
   const response=await fetch('/api/principal/ob',{method:'POST',credentials:'same-origin',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({
     purpose:data.get('purpose'),destination:data.get('destination'),
     startsAt:start.toISOString(),endsAt:end.toISOString()})});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(result.error||'OB filing failed.');
   status.textContent='OB filed. School Admin must coordinate SDO authorization; DTR remains unchanged.';
   form.reset();void loadSdoRequests();void loadWorkspace();
  }catch(error){status.textContent=errorText(error);}
  finally{button.disabled=false;}
 }
 // Keep the hidden native select as the canonical form value. Only Confirm
 // selection commits edits, so canceling never changes personnel exemptions.
 const essentialPickers=new WeakMap();
 function essentialPicker(select){
  if(essentialPickers.has(select))return essentialPickers.get(select);
  const label=select.parentElement,caption=label.textContent.trim();
  const wrap=make('div','essential-picker-field');wrap.hidden=label.hidden;
  const title=make('span','essential-picker-title',caption);
  const trigger=make('button','quiet-button essential-picker-trigger','Select essential personnel');trigger.type='button';trigger.setAttribute('aria-expanded','false');
  const summary=make('p','source-note essential-picker-summary');summary.setAttribute('aria-live','polite');
  const panel=make('div','essential-picker-panel');panel.hidden=true;
  const search=make('input');search.type='search';search.placeholder='Search personnel';search.setAttribute('aria-label','Search essential personnel');
  const list=make('div','essential-picker-list');list.setAttribute('role','group');list.setAttribute('aria-label','Essential personnel options');
  const count=make('p','source-note');count.setAttribute('aria-live','polite');
  const footer=make('div','essential-picker-footer');
  const clear=make('button','quiet-button','Clear all'),cancel=make('button','quiet-button','Cancel'),confirm=make('button','refresh-button','Confirm selection');
  for(const button of [clear,cancel,confirm])button.type='button';
  footer.append(clear,cancel,confirm);panel.append(search,list,count,footer);
  label.replaceWith(wrap);select.hidden=true;select.tabIndex=-1;select.setAttribute('aria-hidden','true');wrap.append(title,select,trigger,summary,panel);
  let draft=new Set(),ready=false;
  const committed=()=>Array.from(select.selectedOptions);
  function refresh(){
   const picked=committed();
   trigger.textContent=picked.length?picked.length+' selected · Change selection':'Select essential personnel';
   summary.textContent=picked.length?picked.map(o=>o.textContent).join(', '):ready?'No essential personnel selected.':'Loading personnel…';
   trigger.disabled=!ready;
  }
  function draw(){
   const term=search.value.trim().toLowerCase();list.replaceChildren();
   for(const option of select.options){
    if(term&&!option.textContent.toLowerCase().includes(term))continue;
    const row=make('label','essential-picker-option'),box=make('input');
    box.type='checkbox';box.checked=draft.has(option.value);
    box.addEventListener('change',()=>{if(box.checked)draft.add(option.value);else draft.delete(option.value);count.textContent=draft.size+' selected';});
    row.append(box,make('span',null,option.textContent));list.append(row);
   }
   if(!list.children.length)list.append(make('p','source-note','No matching personnel.'));
   count.textContent=draft.size+' selected';
  }
  function close(focus=true){panel.hidden=true;trigger.setAttribute('aria-expanded','false');if(focus&&!wrap.hidden)trigger.focus();refresh();}
  trigger.addEventListener('click',()=>{if(!panel.hidden){close();return;}draft=new Set(committed().map(o=>o.value));search.value='';draw();panel.hidden=false;trigger.setAttribute('aria-expanded','true');});
  search.addEventListener('input',draw);
  search.addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
  clear.addEventListener('click',()=>{draft.clear();draw();});
  cancel.addEventListener('click',()=>close());
  confirm.addEventListener('click',()=>{for(const option of select.options)option.selected=draft.has(option.value);close();select.dispatchEvent(new Event('change',{bubbles:true}));});
  select.addEventListener('change',refresh);
  select.form?.addEventListener('reset',()=>{close(false);queueMicrotask(refresh);});
  const picker={refresh,ready(){ready=true;refresh();},isReady:()=>ready,isOpen:()=>!panel.hidden,close:()=>close(false),focus:()=>trigger.focus()};
  essentialPickers.set(select,picker);refresh();return picker;
 }
 function appendCorrectionAction(actions,memo){
  if(memo.archivedAt||memo.resumedOn||memo.category!=='CLASS_SUSPENSION')return;
  const panel=make('details','principal-record-item'),heading=make('summary',null,'Correct published suspension');
  const form=make('form','principal-sdo-form');
  const hint=make('p','source-note','Correct a mistake in this published directive, including earlier dates. Do not use this to announce a new suspension or resumption. Original memorandum, receipts, actual scans and approval history stay intact.');
  const field=(label,control)=>{const wrap=make('label',null,label);wrap.append(control);form.append(wrap);return control;};
  const select=(options,value)=>{const el=make('select');for(const [id,label] of options)el.add(new Option(label,id));el.value=value;return el;};
  const input=(type,value)=>{const el=make('input');el.type=type;el.value=value||'';return el;};
  form.append(hint);
  const scope=field('Who was officially affected?',select([['','Choose the correct scope'],['LEARNERS','Learners only'],['PERSONNEL','Personnel work only'],['COMBINED','Learners and personnel']],memo.suspensionScope||''));
  scope.required=true;
  const start=field('Effective start date',input('date',memo.effectiveDate));start.required=true;
  const indefinite=input('checkbox','');indefinite.checked=Boolean(memo.suspensionScope&&!memo.endDate);
  field('Until lifted (no end date)',indefinite);
  const end=field('Effective end date (inclusive)',input('date',memo.endDate));
  const cutoff=field('Start time (blank for full-day suspension)',input('time',memo.policyStart||memo.suspensionTime));
  const arrangement=field('Personnel work arrangement',select([['SUSPENDED','Work suspended'],['REMOTE','Remote work — on-site attendance waived']],memo.workArrangement||'SUSPENDED'));
  const essential=field('Essential personnel still reporting on-site',make('select'));essential.multiple=true;essential.size=5;
  const picker=essentialPicker(essential);
  const reason=field('Official reason for correction',make('textarea'));reason.required=true;reason.maxLength=500;reason.rows=3;
  const feedback=make('p','source-note');feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
  const save=make('button','refresh-button','Review and save correction');save.type='submit';
  let loaded=false,loading=false;
  function sync(){
   const personnel=scope.value==='PERSONNEL'||scope.value==='COMBINED';
   arrangement.parentElement.hidden=!personnel;essential.parentElement.hidden=!personnel;if(!personnel)picker.close();
   end.disabled=indefinite.checked;end.required=!indefinite.checked;end.min=start.value;
   save.disabled=personnel&&!loaded;
  }
  async function loadEssential(){
   if(loaded||loading)return;
   loading=true;feedback.textContent='Loading eligible personnel…';
   try{
    const r=await fetch('/api/suspension-personnel',{credentials:'same-origin',cache:'no-store'});
    const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||'Unable to load personnel.');
    essential.replaceChildren();
    for(const person of data.personnel||[]){const option=new Option(person.name,person.id);option.selected=(memo.essentialIds||[]).includes(person.id);essential.add(option);}
    loaded=true;picker.ready();feedback.textContent='Choose and confirm any essential personnel who must still report.';
   }catch(e){feedback.textContent=errorText(e)+' Close and reopen this panel to retry.';}
   finally{loading=false;sync();}
  }
  panel.addEventListener('toggle',()=>{if(panel.open&&scope.value!=='LEARNERS')void loadEssential();});
  scope.addEventListener('change',()=>{sync();if(scope.value!=='LEARNERS')void loadEssential();});
  start.addEventListener('change',sync);indefinite.addEventListener('change',sync);
  form.append(save,feedback);panel.append(heading,form);actions.append(panel);sync();
  form.addEventListener('submit',async event=>{
   event.preventDefault();if(save.disabled||!form.reportValidity())return;
   const staffAffected=scope.value!=='LEARNERS';
   if(staffAffected&&picker.isOpen()){feedback.textContent='Confirm or cancel the personnel selection first.';picker.focus();return;}
   const payload={scope:scope.value,date:start.value,endDate:indefinite.checked?null:end.value,cutoff:cutoff.value||null,
    arrangement:staffAffected?arrangement.value:'SUSPENDED',essential:staffAffected?Array.from(essential.selectedOptions,o=>o.value):[],
    reason:reason.value.trim(),expectedRevision:memo.correctionRevision||null,confirmed:true};
   if(!payload.reason){feedback.textContent='Enter the official reason for the correction.';return;}
   const label=scope.selectedOptions[0].textContent;
   const message='Correct this same published memorandum to '+label+' for '+payload.date+(payload.endDate?' through '+payload.endDate:' until lifted')+
    (payload.cutoff?' starting '+payload.cutoff:' (full day)')+(staffAffected?' · '+arrangement.selectedOptions[0].textContent+' · '+payload.essential.length+' essential personnel':' · Normal personnel DTR requirements')+
    '? This can change historical attendance requirements. Confirm only if the original official directive supports these details. Actual punches and approved requests will not be altered.';
   if(!await window.AppDialog.confirm(message,{title:'Confirm suspension correction',confirmText:'Save authorized correction'}))return;
   save.disabled=true;feedback.textContent='Saving correction…';
   try{
    const r=await fetch('/api/school-memos/'+encodeURIComponent(memo.memoId)+'/correct-suspension',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||'Correction failed.');
    feedback.textContent=data.notice;status(data.notice);await loadMemoAdmin();void loadWorkspace();void window.AttendigoSchoolMemos?.refresh?.();
   }catch(e){feedback.textContent=errorText(e);sync();}
  });
 }
 function appendSuspensionActions(actions,memo,openComposer){
     appendCorrectionAction(actions,memo);
     if(!memo.suspensionScope||memo.resumedOn)return;
     const amend=make('button','quiet-button','Extend or amend');
     amend.type='button';amend.onclick=async()=>{
      openComposer?.();
      const form=$('principalMemoForm'),f=form.elements;
      form.reset();form.dataset.replaces=memo.memoId;f.category.value='CLASS_SUSPENSION';f.scope.value=memo.suspensionScope;
      f.duration.value=memo.endDate?'MULTIPLE':'INDEFINITE';f.arrangement.value=memo.workArrangement||'SUSPENDED';
      f.title.value=memo.title;f.summary.value=memo.summary;f.endDate.value=memo.endDate||'';
      f.policyTime.value=memo.policyStart||'';await syncPrincipalMemoOptions();
      for(const option of f.essential.options)option.selected=(memo.essentialIds||[]).includes(option.value);
      essentialPicker(f.essential).refresh();
      $('revisionNotice').textContent='Choose when the revised directive takes effect. Earlier dates keep their original terms.';
      form.scrollIntoView();f.effectiveDate.focus();
     };
     const lift=make('details'),label=make('summary',null,'Lift suspension');
     const date=document.createElement('input');date.type='date';date.setAttribute('aria-label','First resumed date');
     const time=document.createElement('input');time.type='time';time.setAttribute('aria-label','Optional resumption time');
     const reason=document.createElement('input');reason.placeholder='Reason for resumption';reason.maxLength=500;
     const save=make('button','quiet-button','Confirm resumption');save.type='button';
     save.onclick=async()=>{
      if(!date.value||!reason.value.trim()){status('Choose the first resumed date and give a reason.','error');return;}
      if(!await window.AppDialog.confirm('Restore eligible schedules beginning '+date.value+(time.value?' at '+time.value:'')+' and notify recipients?',{title:'Lift suspension',confirmText:'Lift and notify'}))return;
      save.disabled=true;
      try{const r=await fetch('/api/school-memos/'+encodeURIComponent(memo.memoId)+'/resume',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({date:date.value,time:time.value,reason:reason.value})});
       const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||'Unable to lift suspension.');await loadMemoAdmin();void loadWorkspace();void window.AttendigoSchoolMemos?.refresh?.();}
      catch(e){status(errorText(e),'error');}finally{save.disabled=false;}
     };lift.append(label,date,time,reason,save);actions.append(amend,lift);
 }
 window.AttendigoPrincipalSuspension={appendActions:appendSuspensionActions};
 async function loadMemoAdmin(){
  if(currentRole!=='PRINCIPAL')return;
  const host=$('principalMemoPublishedList');host.replaceChildren();
  host.append(make('p','source-note','Loading published memoranda…'));
  try{
   const response=await fetch('/api/school-memos?limit=30',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(data.error||'Unable to load school memoranda.');
   host.replaceChildren();
   const list=Array.isArray(data.memoranda)?data.memoranda:[];
   if(!list.length){host.append(make('p','source-note','No school memoranda have been published yet.'));return;}
   for(const memo of list){
    const item=make('div','principal-record-item');
    item.append(make('strong',null,memo.title),
      make('span',null,String(memo.category||'GENERAL').replaceAll('_',' ')+' · '+
       (memo.audience==='ALL_USERS'?'All school users':'School personnel only')));
    const windowText=memo.effectiveDate?(memo.effectiveDate+(memo.endDate?' through '+memo.endDate:' · end not specified')):'No defined effective period';
    const effectBadge=memo.suspensionScope?' · '+memo.suspensionScope.toLowerCase()+' suspension'+(memo.resumedOn?' · Resumes '+memo.resumedOn+(memo.resumedTime?' '+memo.resumedTime:''):''):memo.dtrHours
     ?' · Temporary prescribed DTR hours'
     :memo.classPeriodMinutes
      ?' · Shortened teaching periods'
      :memo.suspensionTime
       ?' · Class suspension from '+String(memo.suspensionTime).slice(0,5)+' (personnel DTR unchanged)'
       :' · Announcement only';
    item.append(make('span',null,windowText+effectBadge));
    const actions=make('div','principal-memo-links');
    const link=make('button','text-link','View memorandum in dashboard');
    link.type='button';
    link.addEventListener('click',()=>window.AttendigoSchoolMemos?.open?.(memo.memoId));
    actions.append(link);
    const count=make('button','quiet-button','Check acknowledgments');
    count.type='button';count.addEventListener('click',async()=>{
     count.disabled=true;
     try{
      const response=await fetch('/api/school-memos/'+encodeURIComponent(memo.memoId)+'/receipts',
       {credentials:'same-origin',cache:'no-store'});
      const detail=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(detail.error||'Receipts unavailable');
      count.textContent=fmt(detail.acknowledgedAccounts)+' acknowledged · '+
       fmt(detail.notifiedAccounts)+' inboxes notified';
     }catch(e){count.textContent=errorText(e);}
     finally{count.disabled=false;}
    });
    actions.append(count);
    const revoke=make('button','quiet-button','Revoke / Archive');
    revoke.type='button';revoke.addEventListener('click',async()=>{
     const msg='Revoke and archive "'+memo.title+'"? Future unrecorded schedule/calendar directives linked to this memo will be reverted without altering historical attendance records.';
     const ok=await window.AppDialog.confirm(msg,{title:'Revoke memorandum',confirmText:'Revoke and archive',variant:'danger'});
     if(!ok)return;
     revoke.disabled=true;
     try{
      const r=await fetch('/api/school-memos/'+encodeURIComponent(memo.memoId)+'/revoke',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason:'Revoked by Principal'})});
      const detail=await r.json().catch(()=>({}));
      if(!r.ok)throw Error(detail.error||'Unable to revoke memorandum.');
      void loadMemoAdmin();void loadWorkspace();void window.AttendigoSchoolMemos?.refresh?.({published:true});
     }catch(e){status(errorText(e),'error');revoke.disabled=false;}
    });
    if(memo.correctionReason)item.append(make('p','source-note','Corrected directive: '+memo.correctionReason));
    if(memo.category==='CLASS_SUSPENSION'&&!memo.resumedOn&&!memo.archivedAt){
     appendSuspensionActions(actions,memo);
    }else if(!memo.suspensionScope)actions.append(revoke);
    item.append(actions);host.append(item);
   }
  }catch(e){host.replaceChildren(make('p','source-note','Memoranda unavailable: '+errorText(e)));}
 }
 let personnelOptions;
 async function syncPrincipalMemoOptions(){
  const form=$('principalMemoForm');if(!form)return;
  const kind=form.elements.namedItem('category').value;
  const teaching=kind==='SHORTENED_PERIODS',dismissal=kind==='EARLY_DISMISSAL',dtr=kind==='TEMPORARY_DTR';
  const dated=['SCHEDULE_NOTICE','CLASS_SUSPENSION','SHORTENED_PERIODS','EARLY_DISMISSAL','TEMPORARY_DTR'].includes(kind);
  const from=form.elements.namedItem('effectiveDate'),to=form.elements.namedItem('endDate');
  const apply=$('principalMemoApplyDtr'),short=$('principalShortenedClass');
  short.checked=teaching;apply.checked=dtr;
  $('principalMemoDateFields').hidden=!dated;
  $('principalShortenedFields').hidden=!teaching;
  $('principalDismissalFields').hidden=!dismissal;
  $('principalMemoDtrFields').hidden=!dtr;
  function syncField(input,enabled,reset=''){
   input.disabled=!enabled;input.required=enabled;
   if(!enabled)input.value=reset;
  }
  syncField(from,dated);syncField(to,dated);
  const f=form.elements,policy=kind==='CLASS_SUSPENSION',personnel=policy&&f.scope.value!=='LEARNERS';
  $('suspensionFields').hidden=!policy;
  if(!policy){delete form.dataset.replaces;$('revisionNotice').textContent='';}
  if(policy){to.required=f.duration.value==='MULTIPLE';to.disabled=!to.required;to.parentElement.hidden=to.disabled;}
  else to.parentElement.hidden=false;
  f.policyTime.parentElement.hidden=!policy||f.duration.value==='FULL';f.policyTime.required=policy&&f.duration.value==='PARTIAL';
  const picker=essentialPicker(f.essential);
  f.arrangement.parentElement.hidden=f.essential.parentElement.hidden=!personnel;if(!personnel)picker.close();
  to.min=from.value||'';
  for(const [name,initial] of [['originalMinutes','55'],['adjustedMinutes','45']])
   syncField(form.elements.namedItem(name),teaching,initial);
  syncField(form.elements.namedItem('dismissalTime'),dismissal);
  $('principalMemoDtrFields').querySelectorAll('input[type="time"]').forEach(input=>syncField(input,dtr));
  form.elements.namedItem('document').required=false;
  const audienceControl=form.elements.namedItem('audience');
  const allUsers=kind==='CLASS_SUSPENSION'||teaching||dismissal;
  if(personnel&&f.scope.value==='PERSONNEL')audienceControl.value='SCHOOL_STAFF';
  else if(allUsers)audienceControl.value='ALL_USERS';
  audienceControl.querySelector('option[value="SCHOOL_STAFF"]').disabled=allUsers&&!(personnel&&f.scope.value==='PERSONNEL');
  if(personnel&&!picker.isReady()){
   try{personnelOptions||=fetch('/api/suspension-personnel',{credentials:'same-origin',cache:'no-store'}).then(async r=>{const payload=await r.json().catch(()=>({}));if(!r.ok)throw Error(payload.error||'Unable to load personnel');return payload.personnel||[];});
    const list=await personnelOptions;if(!f.essential.options.length)for(const person of list)f.essential.add(new Option(person.name,person.id));picker.ready();
   }catch(e){personnelOptions=null;status(errorText(e),'error');}
  }

 }
 async function publishPrincipalMemo(){
  if(currentRole!=='PRINCIPAL')return;
  const form=$('principalMemoForm'),feedback=$('principalMemoPublishStatus'),
    button=$('principalMemoPublish');
  if(button.disabled)return;
  if(!form.reportValidity())return;
  const data=new FormData(form),file=data.get('document'),
    kind=String(data.get('category')),category=['SHORTENED_PERIODS','TEMPORARY_DTR'].includes(kind)?'SCHEDULE_NOTICE':kind==='EARLY_DISMISSAL'?'CLASS_SUSPENSION':kind,audience=String(data.get('audience')),
    effectiveDate=String(data.get('effectiveDate')||''),
    endDate=kind==='CLASS_SUSPENSION'&&['FULL','PARTIAL'].includes(data.get('duration'))?effectiveDate:String(data.get('endDate')||''),
    teaching=kind==='SHORTENED_PERIODS',dismissal=kind==='EARLY_DISMISSAL',dismissalTime=String(data.get('dismissalTime')||''),original=Number(data.get('originalMinutes')),adjusted=Number(data.get('adjustedMinutes')),
    applyDtr=kind==='TEMPORARY_DTR',
    dtrHours={
     AM_IN:String(data.get('dtrAmIn')||''),AM_OUT:String(data.get('dtrAmOut')||''),
     PM_IN:String(data.get('dtrPmIn')||''),PM_OUT:String(data.get('dtrPmOut')||'')
    };
  if(kind==='CLASS_SUSPENSION'&&data.get('scope')!=='LEARNERS'){
   const picker=essentialPicker(form.elements.essential);
   if(!picker.isReady()||picker.isOpen()){feedback.textContent=picker.isOpen()?'Confirm or cancel the personnel selection first.':'Personnel list is unavailable. Refresh before publishing.';picker.focus();return;}
  }
  const hasFile=file instanceof File&&file.size>0;
  if(hasFile&&(file.size>4194304||!['application/pdf','image/jpeg','image/png'].includes(file.type))){
    feedback.textContent='Attach a PDF, JPG or PNG document up to 4 MB.';return;
  }
  if((endDate&&(!effectiveDate||endDate<effectiveDate))||
     (['CLASS_SUSPENSION','SCHEDULE_NOTICE'].includes(category)&&(!effectiveDate||(!endDate&&!(kind==='CLASS_SUSPENSION'&&data.get('duration')==='INDEFINITE'))))){
   feedback.textContent='Choose a valid start and inclusive end date for the temporary memorandum.';return;
  }
  if(dismissal&&(!/^([01]\d|2[0-3]):[0-5]\d$/.test(dismissalTime)||!String(data.get('summary')||'').trim())){
   feedback.textContent='Enter a valid class dismissal time and reason.';return;
  }
  if(applyDtr){
   const validTime=s=>/^([01]\d|2[0-3]):[0-5]\d$/.test(s);
   const min=s=>Number(s.slice(0,2))*60+Number(s.slice(3));
   const diff=Math.round((Date.parse(endDate+'T12:00:00Z')-Date.parse(effectiveDate+'T12:00:00Z'))/86400000);
   if(category!=='SCHEDULE_NOTICE'||!effectiveDate||!endDate||
      diff<0||diff>30||!Object.values(dtrHours).every(validTime)||
      !(min(dtrHours.AM_IN)<min(dtrHours.AM_OUT)&&
        min(dtrHours.AM_OUT)<=min(dtrHours.PM_IN)&&
        min(dtrHours.PM_IN)<min(dtrHours.PM_OUT))){
    feedback.textContent='DTR adjustment requires a temporary schedule notice, 31 days maximum, and four chronological prescribed times.';return;
   }
  }
  if(teaching&&(!Number.isInteger(original)||!Number.isInteger(adjusted)||adjusted<10||original>180||adjusted>=original)){
   feedback.textContent='Enter a valid shorter class duration.';return;
  }
  const notice=audience==='ALL_USERS'
   ?'all active school accounts including registered students and parents'
   :'school personnel accounts only';
  let publishMessage='Publish this memorandum to '+notice+
    (effectiveDate?' from '+effectiveDate+(endDate?' through '+endDate:''):'')+
    '? In-app notifications will be created. '+
    (dismissal?'Classes are suspended from '+dismissalTime+'; personnel DTR remains unchanged.':teaching?'Teaching periods only; personnel DTR hours are unchanged.':applyDtr?'The entered prescribed DTR hours will apply during this period; actual punches, leave, OB, and class suspension remain unchanged.':
     'Announcement only: no DTR or timetable rules will change.');
  button.disabled=true;
  try{
   const headers={...(hasFile?{'Content-Type':file.type,'x-filename':encodeURIComponent(file.name)}:{}),
      'x-memo-title':encodeURIComponent(String(data.get('title'))),'x-memo-summary':encodeURIComponent(String(data.get('summary')||'')),
      'x-memo-category':category,'x-memo-audience':audience,'x-memo-effective-date':effectiveDate,
      'x-memo-end-date':endDate,'x-memo-apply-dtr':String(applyDtr),
      ...(applyDtr?{'x-memo-dtr-hours':encodeURIComponent(JSON.stringify(dtrHours))}:{}),
      ...(dismissal?{'x-memo-dismissal-time':dismissalTime}:{}),
      ...(teaching?{'x-memo-shortened-class':'true','x-memo-original-minutes':String(original),'x-memo-adjusted-minutes':String(adjusted)}:{})};
   if(kind==='CLASS_SUSPENSION'){
    const scope=data.get('scope'),time=data.get('duration')==='FULL'?'':data.get('policyTime');
    Object.assign(headers,{'x-suspension-scope':scope,'x-suspension-indefinite':String(data.get('duration')==='INDEFINITE'),
     'x-memo-dismissal-time':time||'','x-work-arrangement':scope==='LEARNERS'?'SUSPENDED':data.get('arrangement'),
     'x-essential-personnel':scope==='LEARNERS'?'':data.getAll('essential').join(',')});
    if(form.dataset.replaces)headers['x-replaces-memo']=form.dataset.replaces;
    const response=await fetch('/api/school-memos',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{...headers,'x-memo-preview':'true'},body:hasFile?file:undefined});
    const impact=await response.json().catch(()=>({}));if(!response.ok)throw Error(impact.error||'Unable to preview suspension impact.');
    publishMessage=(form.dataset.replaces?'Publish revised suspension':'Publish suspension')+' for '+scope.toLowerCase()+' from '+effectiveDate+
     (endDate?' through '+endDate:' until lifted')+(time?' starting at '+time+' each day':' (full days)')+
     '? '+impact.periods+' distinct scheduled classes affected'+(endDate?' during this period. ':' in the first seven days. ')+impact.personnel+' personnel covered after exemptions. '+
     (scope!=='LEARNERS'?'On-site attendance waived. Work arrangement: '+data.get('arrangement')+'. ':'')+'Notify '+notice+'.';
   }
   if(teaching){
    feedback.textContent='Validating shortened timetable…';
    const check=await fetch('/api/school-memos',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{...headers,'x-memo-preview':'true'}});
    const plan=await check.json().catch(()=>({}));
    if(!check.ok)throw Error(plan.error||'Unable to preview timetable.');
    publishMessage+=' '+plan.changedPeriods+' class/period changes across '+plan.dates.length+' date(s). Examples: '+plan.sample.map(p=>p.date+' '+p.gradeLevel+' '+p.section+' '+p.startTime+'–'+p.endTime).join('; ')+'.';
   }
   if(!await window.AppDialog.confirm(publishMessage,{title:'Publish memorandum',confirmText:'Publish'}))return;
   feedback.textContent='Publishing memorandum and creating school notifications…';
   const response=await fetch('/api/school-memos',{method:'POST',credentials:'same-origin',cache:'no-store',headers,body:hasFile?file:undefined});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(result.error||'Could not publish memorandum.');
   feedback.textContent='Published successfully. '+fmt(result.notifiedAccounts)+
    ' in-app inbox records created. Recipients must open and explicitly acknowledge the memo.';
   delete form.dataset.replaces;form.reset();syncPrincipalMemoOptions();
   void loadMemoAdmin();void window.AttendigoSchoolMemos?.refresh?.({published:true});
  }catch(e){feedback.textContent='Not published: '+errorText(e);}
  finally{button.disabled=false;}
 }

 async function init(){
  $('principalMemoForm').addEventListener('submit',e=>{e.preventDefault();void publishPrincipalMemo();});
  for(const name of ['category','audience','effectiveDate','endDate','scope','duration']){
   $('principalMemoForm').elements.namedItem(name).addEventListener('change',syncPrincipalMemoOptions);
  }
  $('principalMemoForm').elements.namedItem('effectiveDate').addEventListener('input',syncPrincipalMemoOptions);
  $('principalMemoApplyDtr').addEventListener('change',syncPrincipalMemoOptions);
  $('principalShortenedClass').addEventListener('change',syncPrincipalMemoOptions);
  syncPrincipalMemoOptions();
  $('principalMemoRefresh').addEventListener('click',()=>void loadMemoAdmin());
  $('principalExportSummary').addEventListener('click',exportLeadershipSummary);
  $('principalExportStaff').addEventListener('click',downloadCsv);
  $('principalPrint').addEventListener('click',()=>window.print());
  $('principalLeaveForm').addEventListener('submit',e=>{e.preventDefault();void submitPrincipalLeave();});
  $('principalObForm').addEventListener('submit',e=>{e.preventDefault();void submitPrincipalOb();});
  $('principalRefreshSdo').addEventListener('click',()=>void loadSdoRequests());
  $('personalDate').value=today;$('personalDate').max=today;$('personalDate').min=minDate;
  $('showPrincipalBadge').addEventListener('click',()=>void showBadge());
  $('hidePrincipalBadge').addEventListener('click',hideBadge);
  updateBadgeAccess();
  window.addEventListener('attendigo:connectivity-change',event=>{
   badgeOnline=Boolean(event?.detail?.online);
   if(!badgeOnline)hideBadge();
   updateBadgeAccess();
  });
  $('refreshPersonal').addEventListener('click',()=>void loadPersonal());
  $('personalDate').addEventListener('change',()=>void loadPersonal());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hideBadge();});
  $('reportDate').value=today;$('reportDate').max=today;$('reportDate').min=minDate;
  document.querySelectorAll('[data-jump], [data-principal-focus]').forEach(b=>b.addEventListener('click',()=>{
   if(b.dataset.jump)switchSection(b.dataset.jump);
   if(b.dataset.principalStaffFilter){
    $('staffStatus').value=b.dataset.principalStaffFilter;
    $('staffSearch').value='';renderStaff();
   }
   if(b.dataset.principalFocus && b.hasAttribute('aria-controls'))selectReviewQueue(b.getAttribute('aria-controls'));
   const target=$(b.dataset.principalFocus);
   if(target instanceof HTMLDetailsElement){
    target.open=true;
    target.querySelector('summary')?.focus({preventScroll:true});
   }else if(target?.hasAttribute('tabindex'))target.focus({preventScroll:true});
   if(!b.closest('.principal-review-shortcuts'))target?.scrollIntoView({block:target.id==='principalHelpTitle'?'nearest':'start',behavior:'instant'});
  }));
  for(const button of buttons)button.addEventListener('click',()=>{
   switchSection(button.dataset.section);
   window.scrollTo({top:0,behavior:'instant'});
   if(!mobileMenu.matches||!sidebar.open)return;
   const focusInMenu=sidebar.contains(document.activeElement);
   sidebar.open=false;
   if(focusInMenu)menuToggle.focus({preventScroll:true});
  });
  $('principalRequestsShortcut').addEventListener('click',()=>{
   const details=$('principalPersonalRequests');details.open=true;
   details.scrollIntoView({behavior:'smooth',block:'nearest'});
  });
  $('openPriorities').addEventListener('click',()=>{switchSection('priorities');selectReviewQueue('principalCoverageQueue');});
  $('principalObPending').addEventListener('click',()=>selectObApprovalScope('pending'));
  $('principalObHistory').addEventListener('click',()=>selectObApprovalScope('history'));
  for(const btn of document.querySelectorAll('#principalObSummaryGrid [data-ob-filter]')){
   btn.addEventListener('click',()=>selectObApprovalScope(btn.dataset.obFilter));
  }
  let obSearchTimer=null;
  $('principalObSearch')?.addEventListener('input',event=>{
   obSearchQuery=String(event.target.value||'').trim();
   obApprovalOffset=0;obFocusRequestId=null;
   clearTimeout(obSearchTimer);
   obSearchTimer=setTimeout(()=>void loadObApprovals(),220);
  });
  $('principalObRefresh').addEventListener('click',()=>void loadObApprovals());
  $('principalObPrevious').addEventListener('click',()=>{obApprovalOffset=Math.max(0,obApprovalOffset-20);void loadObApprovals();});
  $('principalObNext').addEventListener('click',()=>{obApprovalOffset+=20;void loadObApprovals();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&activeSection==='priorities')void loadObApprovals();});
  const presentation=$('presentationToggle');
  function setPresentation(enabled){
   document.body.classList.toggle('principal-presentation',enabled);
   if(presentation){
    presentation.setAttribute('aria-pressed',String(enabled));
    presentation.textContent=enabled?'Exit':'Present';
    presentation.setAttribute('aria-label',enabled?'Exit presentation mode':'Present dashboard');
    presentation.title=enabled?'Exit presentation mode':'Enter larger-text presentation mode';
   }
  }
  if(presentation)presentation.addEventListener('click',()=>setPresentation(
   !document.body.classList.contains('principal-presentation')));
  document.addEventListener('keydown',event=>{
   if(event.key==='Escape'&&document.body.classList.contains('principal-presentation'))
    setPresentation(false);
  });
  $('refreshDashboard').addEventListener('click',()=>{document.dispatchEvent(new Event('attendigo:requests-changed'));void load();if(activeSection==='personal')void loadPersonal();if(activeSection==='priorities'){void loadObApprovals();void loadLeaveApprovals();}});
  for(const id of ['reportDate','departmentFilter','periodFilter'])$(id).addEventListener('change',()=>{void load();if(id==='departmentFilter'&&activeSection==='priorities')void loadObApprovals();});
  for(const id of ['staffSearch','staffStatus'])$(id).addEventListener(id==='staffSearch'?'input':'change',renderStaff);
  $('downloadStaff').addEventListener('click',downloadCsv);
  $('signOut').addEventListener('click',async()=>{
   const button=$('signOut');button.disabled=true;
   try{
    try{await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store'});}catch{}
    try{await window.AttendigoOfflineLifecycle?.signOut?.();}catch{}
    await revokeAndRedirectToLogin();
   }catch(error){status(error.message,'error');button.disabled=false;}
  });
  function hydrateFromOfflineContext(ctx){
   const school=ctx?.snapshot?.data?.school||{};
   const pr=ctx?.snapshot?.data?.principal||{};
   currentRole='PRINCIPAL';
   currentUserId=ctx?.claims?.accountId||null;
   if($('roleBadge'))$('roleBadge').textContent='Principal · School oversight';
   window.AttendigoPalette?.apply(school.brandColor);
   if($('schoolTitle'))$('schoolTitle').textContent=school.schoolName||'School leadership dashboard';
   if($('schoolCode'))$('schoolCode').textContent='School '+(school.schoolCode||'');
   const syncedAt=ctx?.snapshot?.syncedAt?new Date(ctx.snapshot.syncedAt):null;
   if($('generatedAt'))$('generatedAt').textContent=syncedAt&&Number.isFinite(syncedAt.getTime())
     ?'Cached snapshot · '+new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(syncedAt)
     :'Offline snapshot';
   if($('activeStudentRecords'))$('activeStudentRecords').textContent=fmt(pr.activeStudents);
   if($('studentSummaryActive'))$('studentSummaryActive').textContent=fmt(pr.activeStudents);
   if($('acceptedClassCheckins'))$('acceptedClassCheckins').textContent=fmt(pr.learnersSeenToday);
   if($('studentSummaryCheckins'))$('studentSummaryCheckins').textContent=fmt(pr.learnersSeenToday);
   if($('staffTrackedDescription'))$('staffTrackedDescription').textContent='Of '+fmt(pr.activeStaff)+' tracked active staff';
   if($('principalSchoolAlerts'))$('principalSchoolAlerts').textContent='Offline mode — displaying cached school snapshot. Live approvals, DTR verification, and reporting require an internet connection.';
   if(Array.isArray(pr.departments)&&pr.departments.length){
    applyDepartmentOptions({departments:pr.departments.map(d=>({departmentId:d.departmentId,name:d.departmentName}))});
   }
   for(const id of ['principalMemoForm','principalLeaveForm','principalObForm']){
    const form=$(id);
    if(form)form.querySelectorAll('button[type="submit"]').forEach(b=>{b.disabled=true;});
   }
   status('Offline mode — showing your latest verified school snapshot. Online-only approvals and live reports unlock automatically when reconnected.','info');
  }

  let me=null;
  try{
   me=await getSession();
  }catch(error){
   if(window.AttendigoInlineOffline?.hydrateNative){
    const ctx=await window.AttendigoInlineOffline.hydrateNative();
    if(ctx&&ctx.claims?.role==='PRINCIPAL'){
     hydrateFromOfflineContext(ctx);
     window.addEventListener('attendigo:connectivity-restored',async()=>{
      if(!badgeUser){
       badgeUser=await getSession().catch(()=>null);
       if(badgeUser)updateBadgeAccess();
      }
      for(const id of ['principalMemoForm','principalLeaveForm','principalObForm']){
       const form=$(id);
       if(form)form.querySelectorAll('button[type="submit"]').forEach(b=>{b.disabled=false;});
      }
      void load().catch(()=>{});
     });
     return;
    }
   }
   throw error;
  }
  if(!me)return;
  badgeUser=me;
  badgeOnline=true;
  updateBadgeAccess();
  window.__attendigoVerifiedSession={user:me};
  try{window.dispatchEvent(new CustomEvent('attendigo:session-verified',{detail:{user:me}}));}catch{}
  currentRole=me.role;
  currentUserId=me.userId||null;
  const openLeaveLink=()=>{
   if(location.hash!=='#leaveApprovals')return;
   switchSection('priorities');
   selectReviewQueue('leaveApprovals');
   $('leaveApprovals').scrollIntoView({block:'start',behavior:'instant'});
  };
  window.addEventListener('hashchange',openLeaveLink);openLeaveLink();
  $('principalMemoPublishPanel').hidden=currentRole!=='PRINCIPAL';
  if(currentRole==='PRINCIPAL')void loadMemoAdmin();
  $('principalLeaveForm').hidden=currentRole!=='PRINCIPAL';
  $('principalObForm').hidden=currentRole!=='PRINCIPAL';
  window.addEventListener('attendigo:connectivity-restored',()=>{
   for(const id of ['principalMemoForm','principalLeaveForm','principalObForm']){
    const form=$(id);
    if(form)form.querySelectorAll('button[type="submit"]').forEach(b=>{b.disabled=false;});
   }
   void load().catch(()=>{});
  });
  window.addEventListener('attendigo:connectivity-change',event=>{
   const online=Boolean(event?.detail?.online);
   for(const id of ['principalMemoForm','principalLeaveForm','principalObForm']){
    const form=$(id);
    if(form)form.querySelectorAll('button[type="submit"]').forEach(b=>{b.disabled=!online;});
   }
  });
  window.AttendigoInsights?.watch('trendChart', () => {
   if (!$('refreshDashboard').disabled && !document.activeElement?.closest('.trend-day')) return load();
  });
  await load();
 }
 void init().catch(error=>{
  status('Unable to open Principal dashboard: '+errorText(error),'error');
 });
})();
