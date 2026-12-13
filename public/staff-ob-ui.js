'use strict';
(() => {
 const $=id=>document.getElementById(id);
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const date=s=>s?new Date(s).toLocaleString('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short',hour12:true}):'—';
 const displayClock=value=>{const m=/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value??''));if(!m)return '—';const h=Number(m[1]);return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');};
 const parseClock=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value??''))?String(value):null;
 const completionTimestamp=(day,time)=>{
  const clock=parseClock(time),d=String(day??'');
  if(!clock||!/^\d{4}-\d{2}-\d{2}$/.test(d))return null;
  const date=new Date(d+'T00:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==d)return null;
  return d+'T'+clock+':00+08:00';
 };
 const completionChanged=(stamp,approvedEnd)=>Math.floor(Date.parse(stamp)/60000)!==Math.floor(Date.parse(approvedEnd)/60000);
 const returnOptions={HOME:'Returned directly home',SCHOOL:'Returned to school',OTHER:'Other arrangement'};
 const evidenceOptions={AVAILABLE:'Physical document available for verification',SUBMITTED:'Already submitted to the office',PENDING:'To be submitted'};
 const completionOptions=options=>Object.entries(options).map(([value,label])=>({value,label}));
 const validOption=(options,value)=>Object.prototype.hasOwnProperty.call(options,value);
 const completionPayload=form=>({
  completedAt:completionTimestamp(form.date,form.time),
  reason:String(form.reason||'').trim(),reference:String(form.reference||'').trim(),
  returnDisposition:form.returnDisposition,evidenceStatus:form.evidenceStatus
 });
 const call=async(path,method='GET',body)=>{
  const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',
   headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  const json=await response.json().catch(()=>({}));
  if(!response.ok){
   const err=Error(json.error||('Request failed ('+response.status+')'));
   err.status=response.status;err.code=json.code||null;err.conflicts=Array.isArray(json.conflicts)?json.conflicts:null;
   throw err;
  }
  return json;
 };
 const api='/api/staff-attendance/official-business';
 const OB_PAGE_SIZE=12;
 const dateKey=value=>{const d=new Date(value);if(!value||!Number.isFinite(d.getTime()))return '';
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);};
 const shortDate=value=>{const d=new Date(value);return value&&Number.isFinite(d.getTime())?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(d):'—';};
 const localClock=value=>{const d=new Date(value);return value&&Number.isFinite(d.getTime())?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',hour12:true}).format(d):'—';};
 const dateRange=(start,end)=>dateKey(start)&&dateKey(start)===dateKey(end)?shortDate(start)+' · '+localClock(start)+' – '+localClock(end):date(start)+' – '+date(end);
 const classDate=value=>{const iso=String(value??'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(iso)?shortDate(iso+'T12:00:00+08:00'):String(value??'');};
 const matchesOb=(ob,filter,query)=>{
  const completed=ob.status==='APPROVED'&&ob.completionStatus==='VERIFIED';
  const pending=['PENDING_HEAD','PENDING_ADMIN'].includes(ob.status)||['PENDING_HEAD','PENDING_PRINCIPAL'].includes(ob.completionStatus);
  const pendingAuth=ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD');
  const pendingRec=(ob.status==='PENDING_HEAD'&&ob.staffRole!=='DEPARTMENT_HEAD')||(ob.status==='APPROVED'&&ob.completionStatus==='PENDING_HEAD');
  const pendingComp=ob.status==='APPROVED'&&ob.completionStatus==='PENDING_PRINCIPAL';
  const coverageReq=ob.status==='APPROVED'&&(ob.coverageSummary?.unresolvedCount||0)>0;
  const needsRes=Boolean(ob.hasConflict||(Array.isArray(ob.conflicts)&&ob.conflicts.length))||(ob.status==='APPROVED'&&ob.completionStatus==='REJECTED');
  if(filter==='pending'&&!pending||filter==='approved'&&ob.status!=='APPROVED'||filter==='completed'&&!completed||
   filter==='closed'&&!['REJECTED','CANCELLED'].includes(ob.status)||
   filter==='pending_authorization'&&!pendingAuth||filter==='pending_recommendation'&&!pendingRec||
   filter==='pending_completion'&&!pendingComp||filter==='coverage_required'&&!coverageReq||
   filter==='needs_resolution'&&!needsRes)return false;
  const words=String(query||'').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack=[ob.requestId,ob.staffName,ob.departmentName,ob.purpose,ob.destination,ob.status,ob.primaryStatus,shortDate(ob.startsAt),shortDate(ob.endsAt),dateKey(ob.startsAt),dateKey(ob.endsAt)].join(' ').toLowerCase();
  return words.every(word=>haystack.includes(word));
 };
 const pageSlice=(entries,page)=>{const pageCount=Math.max(1,Math.ceil(entries.length/OB_PAGE_SIZE));
  const current=Math.min(pageCount-1,Math.max(0,page));const start=current*OB_PAGE_SIZE;
  return {current,pageCount,start,rows:entries.slice(start,start+OB_PAGE_SIZE)};};
 const primaryTone=code=>({
  NEEDS_RESOLUTION:'conflict',COMPLETION_CORRECTION_NEEDED:'conflict',
  COVERAGE_REQUIRED:'coverage',
  PENDING_COMPLETION_VERIFICATION:'comp',PENDING_COMPLETION_RECOMMENDATION:'comp',
  PENDING_AUTHORIZATION:'auth',PENDING_RECOMMENDATION:'rec',
  COMPLETED:'done',DISAPPROVED:'closed',CANCELLED:'closed'
 }[code]||'auth');
 const parseReturn=reason=>{
  const raw=String(reason||'').trim();
  if(!raw)return {disposition:'Not supplied',remarks:''};
  const m=/^After OB:\s*([^|]+?)(?:\s*\|\s*(.*))?$/i.exec(raw);
  return m?{disposition:m[1].trim(),remarks:(m[2]||'').trim()}:{disposition:'Not specified',remarks:raw};
 };
 const parseEvidence=ref=>{
  const raw=String(ref||'').trim();
  if(!raw)return {status:'Not supplied',reference:''};
  const m=/^Evidence reported:\s*([^|]+?)(?:\s*\|\s*Document reference:\s*(.*))?$/i.exec(raw);
  return m?{status:m[1].trim(),reference:(m[2]||'').trim()}:{status:'Reference provided',reference:raw};
 };
 const gateSummary=(movements,unavailable=false)=>unavailable?'Gate evidence could not be verified.':
  Array.isArray(movements)&&movements.length
   ?movements.map(g=>(g.eventType==='TIME_OUT'?'Gate Out':'Gate In')+' '+date(g.occurredAt)).join(' · ')
   :'No verified gate scans recorded on the OB dates';
 const coverageCategoryCopy=cat=>({
  UPCOMING_NEEDS_COVERAGE:['Unassigned','Assign an eligible department substitute before class starts.'],
  UNASSIGNED:['Unassigned','No substitute selected yet. Assign an eligible department substitute before class starts.'],
  SUBSTITUTE_ASSIGNED:['Confirmed coverage','Official authorization and teacher acceptance confirmed. Teaching schedule is active.'],
  PROVISIONAL_ACCEPTED:['Accepted — awaiting official approval','Substitute accepted provisionally. Activates automatically upon Principal authorization.'],
  AWAITING_ACKNOWLEDGMENT:['Awaiting teacher response','Coverage request sent. Timetable remains unchanged until accepted and authorized.'],
  DECLINED:['Declined — replacement needed','Requested substitute declined. Select another eligible substitute without restarting OB approval.'],
  UNAVAILABLE:['Unavailable — replacement needed','Substitute or class slot is unavailable. Select another eligible substitute.'],
  EXPIRED:['Expired','Class start time passed without active substitute coverage.'],
  LEGACY_ASSIGNED:['Assigned · response not recorded','Existing assignment; no teacher acknowledgment was recorded.'],
  ELAPSED_REQUIRES_DOCUMENTATION:['Expired','Class period already elapsed — document actual coverage without creating a retroactive substitute assignment.'],
  ELAPSED_DOCUMENTED:['Elapsed · Documented','Actual coverage for this elapsed class period is documented.'],
  NO_COVERAGE_REQUIRED:['No coverage needed','Documented as requiring no class substitute.'],
  RESCHEDULED:['Rescheduled','Class period was rescheduled.'],
  CANCELLED:['Cancelled','Coverage requirement cancelled.']
 }[cat]||[String(cat||'Coverage').replaceAll('_',' '),'']);
 async function init(user){
  if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(user?.role))return;
  const personalAdmin=user.role==='SCHOOL_ADMIN';
  const canReadCoverage=window.AttendigoWorkspacePolicy.rolesForOperation('officialBusiness.coverageRead').includes(user.role);
  const dash=$(personalAdmin?'myGateAttendanceView':'officialBusinessView');if(!dash)return;
  const root=document.createElement('section');
  root.className='staff-lunch-panel staff-ob-panel';
  root.setAttribute('aria-label',personalAdmin?'My Official Business':'Official Business requests');
  root.innerHTML=`<div class="section-toolbar"><div><h3>${personalAdmin?'My Official Business':'Official Business requests'}</h3>
    <p>${personalAdmin?'Track your own requests, Principal decisions and completion reports.':'Review requests and reported completions in the selected scope.'}</p></div>
    <button type="button" class="outline-button" id="obRefresh">Refresh</button></div>
    <div id="obScopeTabs" class="coverage-tabs" role="tablist" aria-label="Official Business request scope" hidden>
      <button type="button" class="coverage-tab" id="obMineTab" role="tab" aria-selected="false" aria-controls="obList">My OB Requests</button>
      <button type="button" class="coverage-tab is-active" id="obDepartmentTab" role="tab" aria-selected="true" aria-controls="obList">Department OB Requests</button>
    </div>
    <div id="obSummaryGrid" class="ob-summary-grid" role="group" hidden aria-label="Official Business status indicators">
      <button type="button" class="ob-summary-card" data-ob-filter="pending_authorization" data-tone="auth" aria-pressed="false"><span>Awaiting Principal authorization</span><strong id="obCountAuth">—</strong></button>
      <button type="button" class="ob-summary-card" data-ob-filter="pending_recommendation" data-tone="rec" aria-pressed="false"><span>Awaiting Department Head review</span><strong id="obCountRec">—</strong></button>
      <button type="button" class="ob-summary-card" data-ob-filter="pending_completion" data-tone="comp" aria-pressed="false"><span>Awaiting Principal completion verification</span><strong id="obCountComp">—</strong></button>
${canReadCoverage?`      <button type="button" class="ob-summary-card" data-ob-filter="coverage_required" data-tone="coverage" aria-pressed="false"><span>Requests with unresolved class coverage</span><strong id="obCountCoverage">—</strong></button>`:''}
      <button type="button" class="ob-summary-card" data-ob-filter="needs_resolution" data-tone="conflict" aria-pressed="false"><span>Conflicts or returned completions</span><strong id="obCountConflict">—</strong></button>
      <button type="button" class="ob-summary-card" data-ob-filter="completed" data-tone="done" aria-pressed="false"><span>Verified completions</span><strong id="obCountDone">—</strong></button>
    </div>
    <details id="obNew"><summary>Submit My Official Business request</summary>
      <form id="obForm" class="staff-ob-form">
       <label>Purpose<textarea name="purpose" maxlength="1000" required minlength="3" rows="2"></textarea></label>
       <label>Destination<input name="destination" maxlength="300" required minlength="2"></label>
       <label>Start date (Philippine time)<input name="startsAt" type="date" required></label>
       <label>Start time (Philippine time)<input name="startClock" type="time" step="60" required></label>
       <label>End date (Philippine time)<input name="endsAt" type="date" required></label>
       <label>End time (Philippine time)<input name="endClock" type="time" step="60" required></label>
       <button class="primary-button" type="submit">Submit OB request</button>
      </form>
    </details>
    <div class="staff-ob-filters">
      <label>Search requests<input id="obSearch" type="search" placeholder="Name, purpose, destination or date" autocomplete="off"></label>
      <label>Status<select id="obFilter"><option value="all">All requests</option><option value="pending">All pending</option><option value="pending_recommendation">Pending recommendation</option><option value="pending_authorization">Pending authorization</option><option value="pending_completion">Pending completion verification</option>${canReadCoverage?'<option value="coverage_required">Unresolved class coverage</option>':''}<option value="needs_resolution">Conflicts or returned completions</option><option value="approved">Approved</option><option value="completed">Completed</option><option value="closed">Disapproved / cancelled</option></select></label>
    </div>
    <p id="obStatus" role="status" aria-live="polite" class="staff-lunch-status">Loading requests…</p>
    <div id="obBannerHost"></div>
    <div class="staff-ob-list" id="obList"></div>
    <div class="staff-ob-pager" id="obPager" hidden><span id="obPageInfo" aria-live="polite"></span><div><button type="button" class="outline-button" id="obPrev">Previous</button><button type="button" class="outline-button" id="obNext">Next</button></div></div>`;
  dash.append(root);
  const status=$('obStatus'),list=$('obList'),bannerHost=$('obBannerHost');
  const say=(s,error=false)=>{status.textContent=s;status.classList.toggle('is-error',error);};
  let busy=false;
  let refreshSequence=0;
  let entries=[],page=0;
  let pendingAutoExpandFilter=null;
  const search=$('obSearch'),filter=$('obFilter'),pager=$('obPager');
  let verifiedSummary=null;
  function syncSummaryCards(){
   const counts=verifiedSummary||{};
   $('obSummaryGrid').hidden=!verifiedSummary||entries.length===0;
   const map={
    pending_authorization:['obCountAuth',counts.pendingAuthorization],
    pending_recommendation:['obCountRec',counts.pendingRecommendation],
    pending_completion:['obCountComp',counts.pendingCompletion],
    coverage_required:['obCountCoverage',counts.coverageRequired],
    needs_resolution:['obCountConflict',counts.needsResolution],
    completed:['obCountDone',counts.completed]
   };
   for(const [key,[id,val]] of Object.entries(map)){
    const el=$(id);if(el)el.textContent=Number.isSafeInteger(val)?String(val):'Unavailable';
    const btn=root.querySelector('#obSummaryGrid [data-ob-filter="'+key+'"]');
    if(btn){
     const active=filter.value===key;
     btn.classList.toggle('is-active',active);
     btn.setAttribute('aria-pressed',String(active));
     btn.disabled=!Number.isSafeInteger(val)||val===0;
     btn.classList.toggle('has-items',val>0);
    }
   }
  }
  function renderPage(){
   const matched=entries.filter(({ob})=>matchesOb(ob,filter.value,search.value));
   const result=pageSlice(matched,page);page=result.current;
   const visible=new Set(result.rows.map(e=>e.item));
   for(const {item} of entries){item.hidden=!visible.has(item);if(item.hidden)item.open=false;}
   $('obPageInfo').textContent=matched.length?'Showing '+(result.start+1)+'–'+(result.start+result.rows.length)+' of '+matched.length+' loaded requests':'No matching requests';
   pager.hidden=entries.length===0;
   $('obPrev').disabled=page===0;
   $('obNext').disabled=page>=result.pageCount-1;
   syncSummaryCards();
   if(pendingAutoExpandFilter&&result.rows.length){
    const target=result.rows[0].item;
    target.open=true;
    target.scrollIntoView?.({behavior:'smooth',block:'nearest'});
    pendingAutoExpandFilter=null;
   }
  }
  search.addEventListener('input',()=>{page=0;renderPage();});
  filter.addEventListener('change',()=>{page=0;renderPage();});
  for(const btn of root.querySelectorAll('#obSummaryGrid [data-ob-filter]')){
   btn.addEventListener('click',()=>{
    const key=btn.dataset.obFilter;
    filter.value=filter.value===key?'all':key;
    search.value='';
    page=0;
    pendingAutoExpandFilter=filter.value==='coverage_required'||filter.value==='needs_resolution'?filter.value:null;
    renderPage();
   });
  }
  $('obPrev').addEventListener('click',()=>{if(page>0){page--;renderPage();}});
  $('obNext').addEventListener('click',()=>{page++;renderPage();});
  let selectedScope=user.role==='DEPARTMENT_HEAD'?'department':personalAdmin?'mine':null;
  const scopeTabs=$('obScopeTabs');
  if(scopeTabs)scopeTabs.hidden=user.role!=='DEPARTMENT_HEAD';
  const setScope=(scope,nextFilter='all')=>{
   if(busy)return;
   selectedScope=scope;page=0;search.value='';filter.value=nextFilter;
   for(const [id,active] of [['obMineTab',scope==='mine'],['obDepartmentTab',scope==='department']]){
    const tab=$(id);if(!tab)continue;
    tab.classList.toggle('is-active',active);tab.setAttribute('aria-selected',String(active));
   }
   refresh().catch(()=>{});
  };
  $('obMineTab')?.addEventListener('click',()=>setScope('mine'));
  $('obDepartmentTab')?.addEventListener('click',()=>setScope('department'));
  // Department Heads keep personal OB under My Attendance while the review
  // shortcut opens the EXISTING department-scoped view (no new authority).
  if(user.role==='DEPARTMENT_HEAD'){
   const approvals=document.querySelector('[data-submenu="operations"]');
   if(approvals&&!$('obDepartmentReviewNav')){
    const review=document.createElement('button');
    review.id='obDepartmentReviewNav';
    review.type='button';
    review.className='nav-item';
    review.title='Open department Official Business reviews';
    review.innerHTML='<span class="nav-icon" data-ui-icon="briefcase-review" aria-hidden="true"></span><span class="nav-label">Official Business Reviews</span>';
    review.addEventListener('click',()=>{
     $('officialBusinessNav')?.click();
     setScope('department');
    });
    approvals.append(review);
    approvals.closest('.nav-group')?.removeAttribute('hidden');
   }
  }
  const online=()=>navigator.onLine&&!window.__attendigoVerifiedSession?.offline&&window.AttendigoConnectivity?.getState?.()?.online!==false;
  function clearRecords(){
   verifiedSummary=null;entries=[];list.replaceChildren();renderPage();
  }
  async function refresh(){
   if(busy)return;
   const sequence=++refreshSequence;
   clearRecords();
   bannerHost.replaceChildren();
   if(!online()){
    say('Offline. Reconnect to view or submit Official Business requests.');
    return;
   }
   say('Loading Official Business requests…');
   try{
    const scopeQuery=selectedScope?'?scope='+encodeURIComponent(selectedScope):'';
    const result=await call(api+scopeQuery);
    if(sequence!==refreshSequence||!online())return;
    if(!Array.isArray(result.requests)||!result.summary)throw Error('The request list could not be verified.');
    const requests=result.requests;
    verifiedSummary=result.summary;
    if(!requests.length){
     page=0;renderPage();
     say('No Official Business requests in '+(selectedScope==='mine'?'your personal OB history':selectedScope==='department'?'your department queue':'your authorized view')+'.');
     return;
    }
    const scopeName=selectedScope==='department'?'Department requests':'My requests';
    const count=requests.length;
    const scopeLimit=count===result.historyLimit?'Most recent '+count:count;
    say(scopeName+' · '+scopeLimit+' loaded · Philippine time');
    requests.forEach(ob=>{
     const conflicts=Array.isArray(ob.conflicts)&&ob.conflicts.length?ob.conflicts:(Array.isArray(ob.completionConflicts)?ob.completionConflicts:[]);
     const cov=ob.coverageSummary||{total:0,upcomingUncovered:0,elapsedUncovered:0,assigned:0,documented:0,noCoverageRequired:0,unresolvedCount:0,status:'NOT_APPLICABLE'};
     const item=document.createElement('details');item.className='staff-ob-item'+(conflicts.length?' has-conflict':'');
     const statusLabel=ob.primaryStatus||(ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD')?'Pending Principal authorization':ob.status==='PENDING_HEAD'?'Pending Department Head':ob.status==='APPROVED'&&ob.completionStatus==='VERIFIED'?'Completed':ob.status==='APPROVED'&&ob.completionStatus==='REJECTED'?'Completion correction needed':String(ob.status||'').replaceAll('_',' '));
     const own=ob.staffUserId===user.userId;
     const tone=primaryTone(ob.primaryStatusCode||(conflicts.length?'NEEDS_RESOLUTION':ob.status==='APPROVED'&&ob.completionStatus==='VERIFIED'?'COMPLETED':ob.status==='APPROVED'&&['PENDING_HEAD','PENDING_PRINCIPAL'].includes(ob.completionStatus)?'PENDING_COMPLETION_VERIFICATION':''));
     item.innerHTML=`<summary class="staff-ob-summary">
       <span class="staff-ob-primary"><strong title="${esc(ob.purpose)}">${esc(ob.purpose||'Official Business')}</strong>
       <span class="staff-ob-subtitle">${own?'':esc(ob.staffName||'Staff')+' · '}${esc(ob.destination||'—')}</span></span>
       <span class="staff-ob-when">${esc(dateRange(ob.startsAt,ob.endsAt))}</span>
       <span class="ob-status-pill" data-tone="${esc(tone)}" title="${esc(ob.stageExplanation||statusLabel)}">${esc(statusLabel)}</span>
       <span class="staff-ob-chevron" aria-hidden="true"></span>
      </summary>
      <div class="staff-ob-body">
       <div class="ob-row-feedback" data-row-feedback hidden></div>
       <div class="ob-stage-strip" data-stages></div>
       <dl class="ob-meta-grid" data-meta></dl>
       <div data-conflict-host></div>
       <div class="section-toolbar"><div></div><div class="staff-lunch-controls ob-action-bar" data-actions></div></div>
       <div class="staff-ob-coverage ob-coverage-box" hidden></div>
      </div>`;
     const feedbackBox=item.querySelector('[data-row-feedback]');
     const setRowFeedback=(text,isError=false,retryFn=null)=>{
      feedbackBox.hidden=false;feedbackBox.className='ob-row-feedback '+(isError?'is-error':'is-success');
      feedbackBox.setAttribute('role','status');feedbackBox.replaceChildren();
      const span=document.createElement('span');span.textContent=text;feedbackBox.append(span);
      if(retryFn){const b=document.createElement('button');b.type='button';b.className='outline-button';b.textContent='Retry';b.addEventListener('click',retryFn);feedbackBox.append(b);}
     };
     const stageHost=item.querySelector('[data-stages]');
     const addChip=(title,text,cls='')=>{
      const chip=document.createElement('span');chip.className='ob-stage-chip'+(cls?' '+cls:'');
      const strong=document.createElement('strong');strong.textContent=title+': ';
      chip.append(strong,document.createTextNode(text));stageHost.append(chip);
     };
     const provSum=ob.provisionalCoverageSummary||null;
     addChip('Authorization',ob.status==='APPROVED'?'Approved':ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD')?'Awaiting Principal':ob.status==='PENDING_HEAD'?'Awaiting Dept. Head':String(ob.status||'').replaceAll('_',' '),ob.status==='APPROVED'?'is-done':ob.status==='REJECTED'||ob.status==='CANCELLED'?'is-danger':'');
     if(canReadCoverage) addChip('Class coverage',ob.status==='APPROVED'
      ?(!cov.total?'No scheduled classes affected':cov.unresolvedCount>0?(cov.upcomingUncovered?cov.upcomingUncovered+' upcoming classes need coverage':'')+(cov.upcomingUncovered&&cov.elapsedUncovered?' · ':'')+(cov.elapsedUncovered?cov.elapsedUncovered+' past classes to record':''):cov.assigned?'Confirmed coverage':cov.documented?'Past classes recorded':'Resolved')
      :(provSum?(!provSum.total?'No scheduled classes affected':provSum.total+' affected · '+provSum.accepted+' accepted · '+provSum.pending+' pending · '+provSum.uncovered+' uncovered'):ob.status==='PENDING_HEAD'?'Select on recommendation':'Not applicable'),
      (ob.status==='APPROVED'?cov.unresolvedCount>0:(provSum&&provSum.uncovered>0))?'is-warn':(ob.status==='APPROVED'||(provSum&&provSum.total>0&&provSum.accepted===provSum.total))?'is-done':'');
     addChip('Completion',ob.status!=='APPROVED'?'After authorization':ob.completionStatus==='VERIFIED'?'Verified':ob.completionStatus==='PENDING_PRINCIPAL'?'Awaiting Principal verification':ob.completionStatus==='PENDING_HEAD'?'Awaiting Dept. Head review':ob.completionStatus==='REJECTED'?'Returned for correction':'Not yet reported',ob.completionStatus==='VERIFIED'?'is-done':conflicts.length||ob.completionStatus==='REJECTED'?'is-danger':ob.completionStatus?'is-warn':'');

     const metaHost=item.querySelector('[data-meta]');
     const addMeta=(label,val,wide=false)=>{
      const cell=document.createElement('div');cell.className='ob-meta-cell'+(wide?' is-wide':'');
      const dt=document.createElement('dt');dt.textContent=label;
      const dd=document.createElement('dd');dd.textContent=val||'—';
      cell.append(dt,dd);metaHost.append(cell);
     };
     addMeta('Employee',(ob.staffName||'Staff')+(ob.departmentName?' · '+ob.departmentName:''));
     addMeta('Destination',ob.destination||'—');
     addMeta('Authorized start & end',date(ob.startsAt)+' – '+date(ob.endsAt),true);
     if(ob.headDecidedAt)addMeta('Dept. Head recommendation',date(ob.headDecidedAt));
     if(ob.decidedAt||ob.adminDecidedAt)addMeta('Principal authorization',date(ob.decidedAt||ob.adminDecidedAt));
     if(ob.completionStatus){
      const ret=parseReturn(ob.completionReason),ev=parseEvidence(ob.completionReference);
      addMeta('Actual OB completion',date(ob.completionAt));
      addMeta('Completion submitted',date(ob.completionSubmittedAt));
      if(ob.completionHeadDecidedAt)addMeta('Dept. Head completion review',date(ob.completionHeadDecidedAt));
      if(ob.completionDecidedAt)addMeta('Principal verification',date(ob.completionDecidedAt));
      addMeta('Return arrangement',ret.disposition+(ret.remarks?' · '+ret.remarks:''),true);
      addMeta('Supporting evidence',ev.status+(ev.reference?' · Ref: '+ev.reference:''),true);
     }
     addMeta('Actual gate attendance (read-only)',gateSummary(ob.gateMovements,ob.gateContextUnavailable),true);
     if(ob.decisionNote)addMeta('Decision note',ob.decisionNote,true);
     if(ob.completionHeadNote)addMeta('Department Head completion note',ob.completionHeadNote,true);
     if(ob.completionDecisionNote)addMeta('Principal completion note',ob.completionDecisionNote,true);

     if(conflicts.length){
      const host=item.querySelector('[data-conflict-host]');
      const card=document.createElement('div');card.className='ob-conflict-card';card.setAttribute('role','status');
      const h4=document.createElement('h4');h4.textContent='Authorization Conflict — Review and Resolve';card.append(h4);
      conflicts.forEach(c=>{
       const box=document.createElement('div');box.className='ob-conflict-item';
       const strong=document.createElement('strong');strong.textContent=(c.kind==='OB'?'Conflicting Approved OB: ':'Conflicting Approved Leave: ')+(c.label||'Authorization')+(c.destination?' · '+c.destination:'');
       const l1=document.createElement('span');l1.textContent='Affected OB interval: '+dateRange(c.affectedStartsAt||ob.startsAt,c.affectedEndsAt||ob.completionAt||ob.endsAt);
       const l2=document.createElement('span');l2.textContent='Conflicting record: '+dateRange(c.startsAt,c.endsAt)+' · Overlap: '+(c.durationText||Math.round(c.overlapMinutes||0)+'m');
       const l3=document.createElement('span');l3.className='ob-conflict-meta';l3.textContent=(c.reason||'')+' Responsible officer: '+(c.responsibleOfficer||'Principal');
       box.append(strong,l1,l2,l3);card.append(box);
      });
      host.append(card);
     }

     const actions=item.querySelector('[data-actions]');
     const previewMode=user.role==='DEPARTMENT_HEAD'&&ob.status==='PENDING_HEAD'&&ob.staffUserId!==user.userId&&['TEACHER','SCHOOL_ADMIN'].includes(ob.staffRole);
     const provisionalManageMode=user.role==='DEPARTMENT_HEAD'&&ob.status==='PENDING_ADMIN'&&ob.staffUserId!==user.userId;
     let previewReady=false,previewLoading=false,previewRows=[],coverageLoaded=false,coverageLoading=false;
     let openCoverage=()=>{};
     const selected=new Map();
     const panel=item.querySelector('.staff-ob-coverage');
     async function previewCoverage(){
      if(previewLoading)return;
      previewLoading=true;previewReady=false;panel.hidden=false;panel.textContent='Checking affected classes and available teachers…';
      try{
       const data=await call(api+'/'+encodeURIComponent(ob.requestId)+'/coverage-preview');
       previewRows=Array.isArray(data.coverage)?data.coverage:[];
       selected.clear();panel.replaceChildren();
       const summary=document.createElement('p');summary.setAttribute('role','status');summary.style.fontWeight='650';
       const update=()=>{summary.textContent=previewRows.length+' affected class(es) · '+selected.size+' proposed substitute(s) · '+(previewRows.length-selected.size)+' uncovered';};
       update();panel.append(summary);
       if(!previewRows.length){const p=document.createElement('p');p.textContent='No scheduled classes affected.';panel.append(p);}
       else {
        const info=document.createElement('p');info.textContent='Select substitutes before recommending. Coverage requests are sent to selected teachers immediately upon recommendation. Accepted assignments remain provisional until Principal authorization.';panel.append(info);
        previewRows.forEach(period=>{
         const line=document.createElement('div');line.className='staff-ob-coverage-row';
         const description=document.createElement('span');description.textContent=classDate(period.classDate)+' · '+period.gradeLevel+' '+period.section+' · '+(period.periodName||'Class')+' ('+displayClock(period.startTime)+'–'+displayClock(period.endTime)+')';
         const select=document.createElement('select');select.setAttribute('aria-label','Proposed substitute for '+description.textContent);
         select.style.cssText='max-width:100%;min-width:0;min-height:40px;';
         const candidates=Array.isArray(period.substitutes)?period.substitutes:[];
         const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent=candidates.length?candidates.length+' available · Select substitute':'No available substitute';select.append(placeholder);
         candidates.forEach(t=>{const option=document.createElement('option');option.value=t.userId;option.textContent=t.displayName||'Teacher';select.append(option);});
         select.disabled=!candidates.length;
         const key=period.periodId+':'+period.classDate;
         select.addEventListener('change',()=>{
          const value=select.value;
          if(value&&[...selected.values()].some(p=>p.key!==key&&p.substituteUserId===value&&p.classDate===period.classDate&&p.startTime<period.endTime&&p.endTime>period.startTime)){
           select.value=selected.get(key)?.substituteUserId||'';setRowFeedback('This teacher already has overlapping proposed coverage.',true);return;
          }
          if(value)selected.set(key,{key,periodId:period.periodId,classDate:period.classDate,startTime:period.startTime,endTime:period.endTime,substituteUserId:value});
          else selected.delete(key);update();
         });
         line.append(description,select);panel.append(line);
        });
       }
       previewReady=true;
      }catch(e){
       panel.replaceChildren();
       const err=document.createElement('div');err.className='ob-row-feedback is-error';
       const msg=document.createElement('span');msg.textContent='Class assessment unavailable: '+e.message;
       const retry=document.createElement('button');retry.type='button';retry.className='outline-button';retry.textContent='Retry';retry.addEventListener('click',()=>void previewCoverage());
       err.append(msg,retry);panel.append(err);
      }
      finally{previewLoading=false;}
     }
     async function showProvisionalCoverage(force=false){
      if(!force&&!panel.hidden&&coverageLoaded){panel.hidden=true;return;}
      panel.hidden=false;
      if(coverageLoading)return;
      coverageLoading=true;coverageLoaded=false;panel.textContent='Loading provisional class coverage…';
      try{
       const data=await call(api+'/'+encodeURIComponent(ob.requestId)+'/coverage-preview');
       const rows=Array.isArray(data.coverage)?data.coverage:[];
       const s=data.summary||{total:rows.length,accepted:0,pending:0,uncovered:rows.length};
       panel.replaceChildren();coverageLoaded=true;
       const head=document.createElement('div');head.className='ob-coverage-head';
       const sumEl=document.createElement('strong');
       sumEl.textContent='Provisional class coverage · '+s.total+' affected · '+s.accepted+' accepted · '+s.pending+' pending · '+s.uncovered+' uncovered';
       const refBtn=document.createElement('button');refBtn.type='button';refBtn.className='outline-button';refBtn.textContent='Refresh';
       refBtn.addEventListener('click',()=>void showProvisionalCoverage(true));
       head.append(sumEl,refBtn);panel.append(head);
       if(!rows.length){const empty=document.createElement('p');empty.textContent='No scheduled classes affected.';panel.append(empty);return;}
       const noteEl=document.createElement('p');noteEl.className='staff-ob-subtitle';
       noteEl.textContent='Coverage requests are sent immediately. Accepted assignments activate automatically once the Principal records official authorization.';
       panel.append(noteEl);
       rows.forEach(period=>{
        const line=document.createElement('div');line.className='staff-ob-coverage-row ob-coverage-item';
        const info=document.createElement('div');info.className='ob-coverage-item-info';
        const [fallbackLabel,badgeHelp]=coverageCategoryCopy(period.coverageCategory);
        const titleEl=document.createElement('span');const titleStrong=document.createElement('strong');
        titleStrong.textContent=classDate(period.classDate)+' · '+period.gradeLevel+' '+period.section+' · '+(period.periodName||'Class')+' ('+displayClock(period.startTime)+'–'+displayClock(period.endTime)+')';
        titleEl.append(titleStrong);
        const badge=document.createElement('span');badge.className='ob-coverage-badge';badge.dataset.cat=period.coverageCategory||'UNASSIGNED';
        badge.textContent=period.coverageStatusLabel||fallbackLabel;
        const subLine=document.createElement('span');subLine.className='staff-ob-subtitle';
        subLine.textContent=period.substituteName
         ?((['DECLINED','UNAVAILABLE','EXPIRED'].includes(period.offerStatus)?'Previous request: ':'Substitute: ')+period.substituteName+' · '+badgeHelp)
         :badgeHelp;
        info.append(titleEl,badge,subLine);
        line.append(info);
        if(period.canAssign){
         const candidates=Array.isArray(period.substitutes)?period.substitutes:[];
         const picker=document.createElement('div');picker.className='staff-ob-picker';
         if(!candidates.length){
          const none=document.createElement('span');none.className='staff-ob-subtitle';none.textContent='No eligible department substitute available.';picker.append(none);
         }else{
          const select=document.createElement('select');select.setAttribute('aria-label','Select substitute for '+(period.periodName||'Class'));
          const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select replacement substitute';select.append(placeholder);
          candidates.forEach(person=>{const opt=document.createElement('option');opt.value=person.userId;opt.textContent=person.displayName||'Teacher';select.append(opt);});
          const sendBtn=document.createElement('button');sendBtn.type='button';sendBtn.className='primary-button';
          sendBtn.textContent='Send coverage request';sendBtn.disabled=true;
          select.addEventListener('change',()=>{sendBtn.disabled=!select.value;});
          sendBtn.addEventListener('click',async()=>{
           if(!select.value)return;
           sendBtn.disabled=true;select.disabled=true;
           try{
            await call(api+'/'+encodeURIComponent(ob.requestId)+'/provisional-coverage','POST',{periodId:period.periodId,classDate:period.classDate,substituteUserId:select.value});
            setRowFeedback('Coverage request sent. Awaiting teacher response (provisional until Principal authorization).',false);
            document.dispatchEvent(new Event('attendigo:requests-changed'));coverageLoaded=false;await showProvisionalCoverage(true);
           }catch(e){setRowFeedback(e.message,true);sendBtn.disabled=false;select.disabled=false;}
          });
          picker.append(select,sendBtn);
         }
         line.append(picker);
        }
        panel.append(line);
       });
      }catch(e){
       panel.replaceChildren();
       const err=document.createElement('div');err.className='ob-row-feedback is-error';
       const span=document.createElement('span');span.textContent='Could not load provisional coverage: '+e.message;
       const retry=document.createElement('button');retry.type='button';retry.className='outline-button';retry.textContent='Retry';retry.addEventListener('click',()=>void showProvisionalCoverage(true));
       err.append(span,retry);panel.append(err);
      }finally{coverageLoading=false;}
     }
     function action(label,handler,primary=false){
      const b=document.createElement('button');b.type='button';b.className=primary?'ob-btn-primary':'outline-button';
      b.textContent=label;b.addEventListener('click',handler);actions.append(b);
     }
     async function decide(kind,decision){
      if(busy)return;
      if(previewMode&&kind==='recommend'&&decision==='RECOMMEND'&&!previewReady){say('Review affected classes before recommending.',true);void previewCoverage();return;}
      if(!window.AppDialog){say('The review dialog could not load. Refresh Attendigo before recording a decision.',true);return;}
      busy=true;
      const controls=[...actions.querySelectorAll('button')];
      controls.forEach(button=>button.disabled=true);
      const label=decision==='RECOMMEND'?'Recommend':decision==='APPROVE'?'Approve':'Reject';
      let saved=false;
      try{
       const completion=kind==='completion-recommend';
       const needsCoverageNote=previewMode&&kind==='recommend'&&decision==='RECOMMEND'&&selected.size<previewRows.length;
       const coverageSummary=previewMode&&decision==='RECOMMEND'?' '+selected.size+' of '+previewRows.length+' affected class(es) have proposed substitutes.'+(needsCoverageNote?' Explain the alternative arrangement for uncovered classes.':''):'';
       const note=await window.AppDialog.prompt(label+' this '+(completion?'OB completion':'Official Business request')+' for '+(ob.staffName||'this staff member')+'?'+coverageSummary+' '+(completion&&decision==='REJECT'?'Provide a rejection reason.':'Add an optional decision note (maximum 1000 characters).'),'',{
        title:label+' Official Business request',label:needsCoverageNote?'Uncovered-class arrangement (required)':'Decision note (optional)',inputType:'textarea',maxLength:1000,
        validate:value=>value.length<=1000&&(!(needsCoverageNote||(completion&&decision==='REJECT'))||value.trim().length>0)||'Enter a valid note (maximum 1000 characters).',confirmText:label,variant:decision==='REJECT'?'danger':undefined
       });
       if(note===null)return;
       say('Saving decision…');
       const payload={decision,note};
       if(previewMode&&kind==='recommend'&&decision==='RECOMMEND')payload.coveragePlan=[...selected.values()].map(({periodId,classDate,substituteUserId})=>({periodId,classDate,substituteUserId}));
       await call(api+'/'+encodeURIComponent(ob.requestId)+'/'+kind,'POST',payload);
       saved=true;say('Decision recorded.');document.dispatchEvent(new Event('attendigo:requests-changed'));
      }catch(e){say(e.message,true);}
      finally{busy=false;controls.forEach(button=>button.disabled=false);}
      if(saved)await refresh();
     }
     if(user.role==='DEPARTMENT_HEAD'&&ob.status==='PENDING_HEAD'&&ob.staffUserId!==user.userId&&['TEACHER','SCHOOL_ADMIN'].includes(ob.staffRole)){
      action('Review affected classes',()=>{panel.hidden=false;if(!previewReady&&!previewLoading)void previewCoverage();});
      action('Refresh class availability',()=>previewCoverage());
      action('Recommend',()=>decide('recommend','RECOMMEND'),true);
      action('Reject',()=>decide('recommend','REJECT'));
     }
     if(own&&['PENDING_HEAD','PENDING_ADMIN'].includes(ob.status)){
      action('Withdraw request',async()=>{
       if(busy||!window.AppDialog)return;
       const ok=await window.AppDialog.confirm('Withdraw this pending Official Business request? You can submit a revised request afterward.',{title:'Withdraw OB request',confirmText:'Withdraw request',variant:'danger'});
       if(!ok)return;
       busy=true;let saved=false;
       try{
        await call(api+'/'+encodeURIComponent(ob.requestId)+'/cancel','POST',{reason:'Withdrawn by applicant'});
        saved=true;say('Official Business request withdrawn.');document.dispatchEvent(new Event('attendigo:requests-changed'));
       }catch(e){setRowFeedback(e.message,true);}
       finally{busy=false;}
       if(saved)await refresh();
      });
     }
     if(personalAdmin&&(ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD'))){
      actions.append(document.createTextNode('Awaiting Principal authorization'));
     }
     if(ob.staffUserId===user.userId&&(ob.status==='PENDING_ADMIN'||ob.status==='APPROVED'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD'))){
      if(window.AttendigoLocatorSlip)window.AttendigoLocatorSlip.attach(actions,ob.requestId);
      else actions.append(document.createTextNode('Refresh Attendigo to prepare the Locator Slip.'));
     }
     if(ob.status==='APPROVED'){
      if(ob.staffUserId===user.userId&&(!ob.completionStatus||ob.completionStatus==='REJECTED')&&Date.parse(ob.startsAt)<=Date.now()){
       action(ob.completionStatus==='REJECTED'?'Correct and resubmit completion':'Complete Official Business',async()=>{
        if(busy||!window.AppDialog)return;
        busy=true;let saved=false;
        try{
         const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(Math.min(Date.now(),Date.parse(ob.endsAt)))).map(p=>[p.type,p.value]));
         const otherApproved=entries.map(e=>e.ob).filter(o=>o.requestId!==ob.requestId&&o.staffUserId===user.userId&&o.status==='APPROVED');
         const form=await window.AppDialog.form('Report when your official business actually ended, NOT the current submission time or gate logout. Supporting evidence must still be verified before approval.',[
          {name:'date',label:'Actual completion date',inputType:'date',defaultValue:parts.year+'-'+parts.month+'-'+parts.day,required:true},
          {name:'time',label:'Actual completion time',inputType:'time',required:true,helpText:'Select the actual end time in Philippine time (authorized end: '+localClock(ob.endsAt)+').',validate:(v,values)=>{
           const stamp=completionTimestamp(values.date,v),ms=Date.parse(stamp),start=Date.parse(ob.startsAt);
           if(!stamp||ms<start||ms>Date.now()||ms>start+14*86400000)return 'Select a valid completion time between the OB start and now (maximum 14 days).';
           const effEnd=Math.max(Date.parse(ob.endsAt),ms);
           const hit=otherApproved.find(o=>{
            const oStart=Date.parse(o.startsAt),oEnd=o.completionStatus==='VERIFIED'?Math.max(Date.parse(o.endsAt),Date.parse(o.completionAt||o.endsAt)):Date.parse(o.endsAt);
            return oStart<effEnd&&oEnd>start;
           });
           if(hit)return 'Selected completion time extends into your approved OB "'+hit.purpose+'" ('+dateRange(hit.startsAt,hit.endsAt)+'). Verify you entered the actual end time, not the current submission time.';
           return true;
          }},
          {name:'returnDisposition',label:'After completing official business',fullWidth:true,required:true,selectOptions:completionOptions(returnOptions),placeholder:'Choose what happened next',validate:v=>validOption(returnOptions,v)||'Choose an option.'},
          {name:'evidenceStatus',label:'Supporting document',fullWidth:true,required:true,selectOptions:completionOptions(evidenceOptions),placeholder:'Choose document status',helpText:'The Department Head and Principal still need to verify the original evidence.',validate:v=>validOption(evidenceOptions,v)||'Choose the document status.'},
          {name:'reference',label:'Document reference (optional)',fullWidth:true,maxLength:200,placeholder:'Reference number, if available'},
          {name:'reason',label:'Reason or additional remarks',fullWidth:true,inputType:'textarea',rows:2,maxLength:900,helpText:'Required if actual completion differs from the approved end.',validate:(v,values)=>!completionChanged(completionTimestamp(values.date,values.time),ob.endsAt)||!!v.trim()||'Explain why completion differs from the approved end.'}
         ],{
          title:ob.completionStatus==='REJECTED'?'Correct and resubmit OB completion':'Complete Official Business',
          eyebrow:'OB COMPLETION',layout:'ob-completion',
          summaryItems:[
           {label:'Purpose',value:ob.purpose||'Official Business',fullWidth:true},
           {label:'Authorized period',value:dateRange(ob.startsAt,ob.endsAt),fullWidth:true},
           ...(ob.completionStatus==='REJECTED'?[{label:'Previous submitted completion',value:date(ob.completionAt),tone:'warn'},{label:'Correction instructions',value:ob.completionDecisionNote||ob.completionHeadNote||'Verify the actual end time',fullWidth:true}]:[]),
           {label:'Actual gate scans (read-only)',value:gateSummary(ob.gateMovements,ob.gateContextUnavailable),fullWidth:true}
          ],
          confirmText:'Submit for verification'
         });
         if(!form)return;
         await call(api+'/'+encodeURIComponent(ob.requestId)+'/complete','POST',completionPayload(form));
         saved=true;say('Completion submitted for verification. No gate or DTR record was changed.');document.dispatchEvent(new Event('attendigo:requests-changed'));
        }catch(e){setRowFeedback(e.message,true);}finally{busy=false;}
        if(saved)await refresh();
       },true);
      }
      if(user.role==='DEPARTMENT_HEAD'&&ob.staffUserId!==user.userId&&ob.completionStatus==='PENDING_HEAD'&&['TEACHER','SCHOOL_ADMIN'].includes(ob.staffRole)){
       action('Recommend OB completion',()=>decide('completion-recommend','RECOMMEND'),!conflicts.length);
       action('Return OB completion',()=>decide('completion-recommend','REJECT'));
      }
      async function showApprovedCoverage(force=false){
       const target=item.querySelector('.staff-ob-coverage');
       if(!force&&!target.hidden){target.hidden=true;return;}
       target.hidden=false;
       if(coverageLoading)return;
       coverageLoading=true;coverageLoaded=false;target.textContent='Loading affected classes…';
       try{
        const data=await call(api+'/'+encodeURIComponent(ob.requestId)+'/coverage');
        target.replaceChildren();
        coverageLoaded=true;
        const rows=Array.isArray(data.coverage)?data.coverage:[];
        if(!rows.length){target.textContent='No scheduled classes affected.';return;}
        const head=document.createElement('div');head.className='ob-coverage-head';
        const summary=document.createElement('strong');
        const confirmed=rows.filter(c=>c.status==='SUBSTITUTE_ASSIGNED').length;
        const pending=rows.filter(c=>c.status==='NEEDS_COVERAGE'&&c.coverageCategory==='AWAITING_ACKNOWLEDGMENT').length;
        const uncovered=rows.filter(c=>c.status==='NEEDS_COVERAGE'&&c.coverageCategory!=='AWAITING_ACKNOWLEDGMENT').length;
        summary.textContent=rows.length+' affected · '+confirmed+' accepted · '+pending+' pending · '+uncovered+' uncovered';
        head.append(summary);target.append(head);
        rows.forEach(coverage=>{
         const line=document.createElement('div');line.className='staff-ob-coverage-row ob-coverage-item';
         const info=document.createElement('div');info.className='ob-coverage-item-info';
         const [fallbackLabel,badgeHelp]=coverage.coverageAckStatus==='PENDING'&&coverage.coverageCategory!=='AWAITING_ACKNOWLEDGMENT'
          ?['Awaiting teacher response','Waiting for the selected substitute teacher to accept or decline.']
          :coverageCategoryCopy(coverage.coverageCategory);
         const badgeLabel=coverage.coverageStatusLabel||fallbackLabel;
         const priorOffer=coverage.offeredSubstituteName&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(coverage.offerStatus)
          ?'Previous request to '+coverage.offeredSubstituteName+' was '+(coverage.offerStatus==='DECLINED'?'declined':coverage.offerStatus==='EXPIRED'?'expired without response':'unavailable')+' · '+badgeHelp:null;
         info.innerHTML=`<span><strong>${esc(classDate(coverage.classDate))} · ${esc(coverage.gradeLevel)} ${esc(coverage.section)} · ${esc(coverage.periodName||'Class')} (${esc(displayClock(coverage.startTime))}–${esc(displayClock(coverage.endTime))})</strong></span>
          <span class="ob-coverage-badge" data-cat="${esc(coverage.coverageCategory||'')}">${esc(badgeLabel)}</span>
          <span class="staff-ob-subtitle">${esc(coverage.substituteName?(coverage.status==='ELAPSED_DOCUMENTED'?'Documented cover: ':'Assigned substitute: ')+coverage.substituteName:coverage.documentationNote?'Documented: '+coverage.documentationNote:coverage.offeredSubstituteName&&['PENDING','PROVISIONAL_ACCEPTED'].includes(coverage.offerStatus)?'Requested teacher: '+coverage.offeredSubstituteName+' · '+badgeHelp:priorOffer||badgeHelp)}</span>`;
         line.append(info);
         if(user.role==='DEPARTMENT_HEAD'&&coverage.status==='NEEDS_COVERAGE'){
          const btnGroup=document.createElement('div');btnGroup.className='ob-coverage-item-actions';
          const basePath=api+'/'+encodeURIComponent(ob.requestId)+'/coverage/'+encodeURIComponent(coverage.coverageId);
          if(!coverage.isElapsed&&coverage.coverageCategory!=='AWAITING_ACKNOWLEDGMENT'){
           const button=document.createElement('button');button.type='button';button.className='outline-button';
           button.textContent='Assign substitute';
           button.addEventListener('click',async()=>{
            button.disabled=true;
            try{
             const data=await call(basePath+'/substitutes');
             const candidates=Array.isArray(data.substitutes)?data.substitutes:[];
             if(!candidates.length){line.querySelector('.staff-ob-local-error')?.remove();const msg=document.createElement('p');msg.className='staff-ob-local-error';msg.textContent='No eligible department teachers available for this class. Document an alternative arrangement if no substitute is required.';line.append(msg);return;}
             line.querySelector('.staff-ob-picker')?.remove();
             const picker=document.createElement('div');picker.className='staff-ob-picker';
             const select=document.createElement('select');select.setAttribute('aria-label','Select substitute teacher');
             const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select a department teacher';select.append(placeholder);
             candidates.forEach(person=>{
              const option=document.createElement('option');option.value=person.userId;option.textContent=person.displayName||'Teacher';
              select.append(option);
             });
             const confirm=document.createElement('button');confirm.type='button';confirm.className='primary-button';
             confirm.textContent='Send coverage request';confirm.disabled=true;
             select.addEventListener('change',()=>{confirm.disabled=!select.value;});
             confirm.addEventListener('click',async()=>{
              if(!select.value)return;
              confirm.disabled=true;select.disabled=true;
              try{
               await call(basePath+'/substitute','POST',{substituteUserId:select.value});
               setRowFeedback('Coverage request sent. Awaiting teacher response.',false);document.dispatchEvent(new Event('attendigo:requests-changed'));coverageLoaded=false;await showApprovedCoverage(true);
              }catch(e){setRowFeedback(e.message,true);confirm.disabled=false;select.disabled=false;}
             });
             picker.append(select,confirm);line.append(picker);
            }catch(e){line.querySelector('.staff-ob-local-error')?.remove();const msg=document.createElement('p');msg.className='staff-ob-local-error';msg.setAttribute('role','status');msg.textContent='Class coverage lookup failed: '+e.message+' Select the action again to retry.';line.append(msg);}finally{button.disabled=false;}
           });
           btnGroup.append(button);
          }
          const docBtn=document.createElement('button');docBtn.type='button';docBtn.className=coverage.isElapsed?'ob-btn-primary':'outline-button';
          docBtn.textContent=coverage.isElapsed?'Record class outcome':'No coverage needed';
          docBtn.addEventListener('click',async()=>{
           if(busy||!window.AppDialog)return;
           busy=true;let saved=false;
           try{
            const outcomes=coverage.isElapsed
             ?[{value:'ELAPSED_DOCUMENTED',label:'Class was covered'},{value:'NO_COVERAGE_REQUIRED',label:'No coverage was needed'},{value:'RESCHEDULED',label:'Class was rescheduled'}]
             :[{value:'NO_COVERAGE_REQUIRED',label:'No coverage needed'},{value:'RESCHEDULED',label:'Class was rescheduled'}];
            const form=await window.AppDialog.form('Select what happened and add a short explanation. This records what happened without changing the past class schedule.',[
             {name:'outcome',label:'What happened to the class?',fullWidth:true,required:true,selectOptions:outcomes,defaultValue:outcomes[0].value,validate:v=>outcomes.some(o=>o.value===v)||'Choose an outcome.'},
             {name:'note',label:'What happened? (required)',placeholder:'Example: Students completed a module, or another teacher covered the class.',helpText:'Name the teacher or activity, or explain why coverage was not needed.',inputType:'textarea',fullWidth:true,required:true,rows:3,maxLength:500,validate:v=>(v.trim().length>=3&&v.trim().length<=500)||'Enter 3–500 characters.'}
            ],{
             title:coverage.isElapsed?'Record what happened in class':'Document class coverage',
             eyebrow:'CLASS COVERAGE',layout:'ob-completion',
             summaryItems:[
              {label:'Teacher',value:ob.staffName||'Staff'},
              {label:'Class',value:coverage.gradeLevel+' '+coverage.section+' · '+(coverage.periodName||'Class')},
              {label:'Schedule',value:classDate(coverage.classDate)+' · '+displayClock(coverage.startTime)+'–'+displayClock(coverage.endTime),fullWidth:true}
             ],
             confirmText:'Save class record'
            });
            if(!form)return;
            await call(basePath+'/document','POST',{outcome:form.outcome,note:form.note.trim()});
            saved=true;setRowFeedback('Class coverage recorded.',false);document.dispatchEvent(new Event('attendigo:requests-changed'));
           }catch(e){setRowFeedback(e.message,true);}
           finally{busy=false;}
           if(saved){coverageLoaded=false;await showApprovedCoverage(true);await refresh();}
          });
          btnGroup.append(docBtn);
          line.append(btnGroup);
         }
         target.append(line);
        });
       }catch(e){
        target.replaceChildren();
        const err=document.createElement('div');err.className='ob-row-feedback is-error';
        const span=document.createElement('span');span.textContent='Could not load affected classes: '+e.message;
        const retry=document.createElement('button');retry.type='button';retry.className='outline-button';retry.textContent='Retry';retry.addEventListener('click',()=>void showApprovedCoverage(true));
        err.append(span,retry);target.append(err);
       }
       finally{coverageLoading=false;}
      }
      if(canReadCoverage)action(cov.unresolvedCount>0?'Affected classes ('+cov.unresolvedCount+' unresolved)':'Affected classes',()=>showApprovedCoverage());
      if(canReadCoverage)openCoverage=()=>{if(!coverageLoaded&&!coverageLoading)void showApprovedCoverage(true);};
     }else if(provisionalManageMode){
      action(provSum&&provSum.uncovered>0?'Provisional coverage ('+provSum.uncovered+' uncovered)':'Provisional coverage',()=>showProvisionalCoverage());
      openCoverage=()=>{if(!coverageLoaded&&!coverageLoading)void showProvisionalCoverage(true);};
     }else if(canReadCoverage&&ob.status==='PENDING_ADMIN'&&Array.isArray(ob.provisionalCoverage)&&ob.provisionalCoverage.length){
      const renderReadOnlyProvisional=()=>{
       panel.hidden=false;panel.replaceChildren();
       const s=provSum||{total:ob.provisionalCoverage.length,accepted:0,pending:0,uncovered:ob.provisionalCoverage.length};
       const head=document.createElement('div');head.className='ob-coverage-head';
       const strong=document.createElement('strong');
       strong.textContent='Provisional class coverage · '+s.total+' affected · '+s.accepted+' accepted · '+s.pending+' pending · '+s.uncovered+' uncovered';
       head.append(strong);panel.append(head);
       ob.provisionalCoverage.forEach(period=>{
        const line=document.createElement('div');line.className='staff-ob-coverage-row ob-coverage-item';
        const info=document.createElement('div');info.className='ob-coverage-item-info';
        const [fallbackLabel,badgeHelp]=coverageCategoryCopy(period.coverageCategory);
        const titleEl=document.createElement('span');const titleStrong=document.createElement('strong');
        titleStrong.textContent=classDate(period.classDate)+' · '+period.gradeLevel+' '+period.section+' · '+(period.periodName||'Class')+' ('+displayClock(period.startTime)+'–'+displayClock(period.endTime)+')';
        titleEl.append(titleStrong);
        const badge=document.createElement('span');badge.className='ob-coverage-badge';badge.dataset.cat=period.coverageCategory||'UNASSIGNED';
        badge.textContent=period.coverageStatusLabel||fallbackLabel;
        const subLine=document.createElement('span');subLine.className='staff-ob-subtitle';
        subLine.textContent=period.substituteName?'Substitute: '+period.substituteName+' · '+badgeHelp:badgeHelp;
        info.append(titleEl,badge,subLine);line.append(info);panel.append(line);
       });
       coverageLoaded=true;
      };
      action('Provisional coverage ('+ob.provisionalCoverage.length+')',()=>{if(!panel.hidden&&coverageLoaded){panel.hidden=true;return;}renderReadOnlyProvisional();});
      openCoverage=()=>{if(!coverageLoaded)renderReadOnlyProvisional();};
     }
     // Native keyboard-accessible accordion. Only the expanded request loads coverage.
     item.addEventListener('toggle',()=>{
      if(!item.open||item.hidden)return;
      for(const other of list.querySelectorAll('details.staff-ob-item[open]'))if(other!==item)other.open=false;
      if(previewMode){if(!previewReady&&!previewLoading)void previewCoverage();}
      else if(ob.status==='APPROVED'||provisionalManageMode||(ob.status==='PENDING_ADMIN'&&Array.isArray(ob.provisionalCoverage)&&ob.provisionalCoverage.length))openCoverage();
     });
     list.append(item);entries.push({ob,item});
    });
    renderPage();
   }catch(e){
    if(sequence===refreshSequence){
     clearRecords();
     const msg='Could not load Official Business requests: '+e.message;
     say(msg,true);
     bannerHost.replaceChildren();
     const alert=document.createElement('div');alert.className='ob-row-feedback is-error';alert.setAttribute('role','status');
     const span=document.createElement('span');span.textContent=msg;
     const retry=document.createElement('button');retry.type='button';retry.className='outline-button';retry.textContent='Retry';retry.addEventListener('click',()=>void refresh());
     alert.append(span,retry);bannerHost.append(alert);
    }
   }
  }
  // Refresh the OB list when users navigate to this standalone view, or deep-link from dashboard cards.
  dash.addEventListener('official-business:open',()=>refresh().catch(()=>{}));
  document.addEventListener('official-business:focus',event=>{
   const detail=event?.detail||{};
   if(user.role==='DEPARTMENT_HEAD'&&detail.scope)selectedScope=detail.scope;
   if(detail.filter){filter.value=detail.filter;pendingAutoExpandFilter=detail.filter;}
   if(detail.requestId){search.value=String(detail.requestId);pendingAutoExpandFilter='all';}
   for(const [id,active] of [['obMineTab',selectedScope==='mine'],['obDepartmentTab',selectedScope==='department']]){
    const tab=$(id);if(!tab)continue;
    tab.classList.toggle('is-active',active);tab.setAttribute('aria-selected',String(active));
   }
   page=0;
   refresh().catch(()=>{});
  });
  window.addEventListener('offline',()=>{++refreshSequence;clearRecords();say('Offline. Reconnect to view or submit Official Business requests.');});
  window.addEventListener('attendigo:connectivity-restored',()=>{if(!dash.hidden)void refresh();});
  $('obRefresh').addEventListener('click',refresh);
  $('obForm').addEventListener('submit',async(event)=>{
   event.preventDefault();
   if(!online()){say('Reconnect to submit your request.',true);return;}
   const form=event.currentTarget;
   if(!form.reportValidity())return;
   const values=new FormData(form);
   const toManilaIso=s=>{const value=new Date(s+':00+08:00');if(!Number.isFinite(value.getTime()))throw Error('Invalid date');return value.toISOString();};
   const readTime=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value??''))?String(value):null;
   const startClock=readTime(values.get('startClock')),endClock=readTime(values.get('endClock'));
   if(!startClock||!endClock){say('Select valid start and end times.',true);return;}
   let body;
   try{body={purpose:String(values.get('purpose')).trim(),destination:String(values.get('destination')).trim(),
    startsAt:toManilaIso(String(values.get('startsAt'))+'T'+startClock),endsAt:toManilaIso(String(values.get('endsAt'))+'T'+endClock)};}
   catch{say('Enter valid Philippine dates and times.',true);return;}
   busy=true;say('Submitting OB request…');
   try{await call(api,'POST',body);document.dispatchEvent(new Event('attendigo:requests-changed'));form.reset();$('obNew').open=false;busy=false;if(user.role==='DEPARTMENT_HEAD'){selectedScope='mine';for(const [id,active] of [['obMineTab',true],['obDepartmentTab',false]]){$(id)?.classList.toggle('is-active',active);$(id)?.setAttribute('aria-selected',String(active));}}await refresh();}
   catch(e){
    busy=false;say(e.message,true);
    if(e.code==='OB_AUTHORIZATION_CONFLICT'&&Array.isArray(e.conflicts)&&window.AppDialog){
     await window.AppDialog.alert(e.message,{
      title:'Official Business schedule conflict',eyebrow:'OVERLAP DETECTED',
      conflictBanner:{
       title:'Conflicting authorization found',
       items:e.conflicts.map(c=>(c.kind==='OB'?'Official Business: ':'Approved leave: ')+(c.label||'Authorization')+' ('+dateRange(c.startsAt,c.endsAt)+') overlaps by '+(c.durationText||Math.round(c.overlapMinutes||0)+'m')+'.'),
       note:'Adjust your requested start/end time or reconcile the conflicting authorization first.'
      }
     });
    }
   }
  });
  if(!dash.hidden)await refresh();
 }
 window.attendigoStaffIdentity?.then(init).catch(()=>{});
})();
