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
  if(!response.ok)throw Error(json.error||('Request failed ('+response.status+')'));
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
  if(filter==='pending'&&!pending||filter==='approved'&&ob.status!=='APPROVED'||filter==='completed'&&!completed||
   filter==='closed'&&!['REJECTED','CANCELLED'].includes(ob.status))return false;
  const words=String(query||'').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack=[ob.staffName,ob.purpose,ob.destination,ob.status,shortDate(ob.startsAt),shortDate(ob.endsAt),dateKey(ob.startsAt),dateKey(ob.endsAt)].join(' ').toLowerCase();
  return words.every(word=>haystack.includes(word));
 };
 const pageSlice=(entries,page)=>{const pageCount=Math.max(1,Math.ceil(entries.length/OB_PAGE_SIZE));
  const current=Math.min(pageCount-1,Math.max(0,page));const start=current*OB_PAGE_SIZE;
  return {current,pageCount,start,rows:entries.slice(start,start+OB_PAGE_SIZE)};};
 async function init(user){
  if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(user?.role))return;
  const personalAdmin=user.role==='SCHOOL_ADMIN';
  const dash=$(personalAdmin?'myGateAttendanceView':'officialBusinessView');if(!dash)return;
  const root=document.createElement('section');
  root.className='staff-lunch-panel staff-ob-panel';
  root.setAttribute('aria-label','Official Business requests');
  root.innerHTML=`<div class="section-toolbar"><div><h3>${personalAdmin?'My Official Business requests':'Official Business requests'}</h3>
    <p>Department Heads recommend teacher requests; the Principal authorizes official business after signing the physical Locator Slip. Approved requests retain existing DTR and class coverage rules.</p></div>
    <button type="button" class="outline-button" id="obRefresh">Refresh</button></div>
    <div id="obScopeTabs" class="coverage-tabs" role="tablist" aria-label="Official Business request scope" hidden>
      <button type="button" class="coverage-tab" id="obMineTab" role="tab" aria-selected="false" aria-controls="obList">My OB Requests</button>
      <button type="button" class="coverage-tab is-active" id="obDepartmentTab" role="tab" aria-selected="true" aria-controls="obList">Department OB Requests</button>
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
      <label>Status<select id="obFilter"><option value="all">All statuses</option><option value="pending">Pending review</option><option value="approved">Approved</option><option value="completed">Completion verified</option><option value="closed">Rejected / cancelled</option></select></label>
    </div>
    <p id="obStatus" role="status" aria-live="polite" class="staff-lunch-status">Loading requests…</p>
    <div class="staff-ob-list" id="obList"></div>
    <div class="staff-ob-pager" id="obPager" hidden><span id="obPageInfo" aria-live="polite"></span><div><button type="button" class="outline-button" id="obPrev">Previous</button><button type="button" class="outline-button" id="obNext">Next</button></div></div>`;
  dash.append(root);
  const status=$('obStatus'),list=$('obList');
  const say=(s,error=false)=>{status.textContent=s;status.classList.toggle('is-error',error);};
  let busy=false;
  let refreshSequence=0;
  let entries=[],page=0;
  const search=$('obSearch'),filter=$('obFilter'),pager=$('obPager');
  function renderPage(){
   const matched=entries.filter(({ob})=>matchesOb(ob,filter.value,search.value));
   const result=pageSlice(matched,page);page=result.current;
   const visible=new Set(result.rows.map(e=>e.item));
   for(const {item} of entries){item.hidden=!visible.has(item);if(item.hidden)item.open=false;}
   $('obPageInfo').textContent=matched.length?'Showing '+(result.start+1)+'–'+(result.start+result.rows.length)+' of '+matched.length+' loaded requests':'No matching requests';
   pager.hidden=entries.length===0;
   $('obPrev').disabled=page===0;
   $('obNext').disabled=page>=result.pageCount-1;
  }
  search.addEventListener('input',()=>{page=0;renderPage();});
  filter.addEventListener('change',()=>{page=0;renderPage();});
  $('obPrev').addEventListener('click',()=>{if(page>0){page--;renderPage();}});
  $('obNext').addEventListener('click',()=>{page++;renderPage();});
  let selectedScope=user.role==='DEPARTMENT_HEAD'?'department':personalAdmin?'mine':null;
  const scopeTabs=$('obScopeTabs');
  if(scopeTabs)scopeTabs.hidden=user.role!=='DEPARTMENT_HEAD';
  const setScope=scope=>{
   if(busy)return;
   selectedScope=scope;page=0;search.value='';filter.value='all';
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
    review.innerHTML='<span class="nav-icon" aria-hidden="true">✓</span><span class="nav-label">OB Reviews</span>';
    review.addEventListener('click',()=>{
     $('officialBusinessNav')?.click();
     setScope('department');
    });
    approvals.append(review);
    approvals.closest('.nav-group')?.removeAttribute('hidden');
   }
  }
  async function refresh(){
   if(busy)return;
   const sequence=++refreshSequence;
   say('Loading Official Business requests…');
   try{
    const scopeQuery=selectedScope?'?scope='+encodeURIComponent(selectedScope):'';
    const result=await call(api+scopeQuery);
    if(sequence!==refreshSequence)return;
    list.replaceChildren();entries=[];
    const requests=result.requests||[];
    if(!requests.length){page=0;renderPage();say('No Official Business requests to display.');return;}
    say(requests.length+' request(s) in '+(selectedScope==='mine'?'your personal OB history':selectedScope==='department'?'your department queue':'your authorized view')+'.');
    requests.forEach(ob=>{
     const item=document.createElement('details');item.className='staff-ob-item';
     const statusLabel=ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD')?'Awaiting Principal authorization':ob.status==='PENDING_HEAD'?'Awaiting Department Head recommendation':String(ob.status||'').replaceAll('_',' ');
     const own=ob.staffUserId===user.userId;
     const compactStatus=ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD')?'Principal review':ob.status==='PENDING_HEAD'?'Head review':ob.status==='APPROVED'&&ob.completionStatus==='VERIFIED'?'Completed':ob.status==='APPROVED'&&ob.completionStatus==='REJECTED'?'Completion correction needed':statusLabel;
     const completionPending=ob.status==='APPROVED'&&['PENDING_HEAD','PENDING_PRINCIPAL'].includes(ob.completionStatus);
     item.innerHTML=`<summary class="staff-ob-summary">
       <span class="staff-ob-primary"><strong title="${esc(ob.purpose)}">${esc(ob.purpose||'Official Business')}</strong>
       <span class="staff-ob-subtitle">${esc(own?'':(ob.staffName||'Staff')+' · ')}${esc(ob.destination||'—')}</span></span>
       <span class="staff-ob-when">${esc(dateRange(ob.startsAt,ob.endsAt))}</span>
       <span class="staff-ob-state" data-state="${esc(ob.status||'')}" title="${esc(statusLabel)}">${esc(completionPending?'Completion review':compactStatus)}</span>
       <span class="staff-ob-chevron" aria-hidden="true"></span>
      </summary>
      <div class="staff-ob-body"><div class="section-toolbar"><div>
       <strong>${esc(ob.staffName||'Staff')} · ${esc(statusLabel)}</strong>
       <p>Purpose: ${esc(ob.purpose)} · Destination: ${esc(ob.destination)}</p>
       <p>Authorized period: ${esc(date(ob.startsAt))} – ${esc(date(ob.endsAt))}</p>
       ${ob.decisionNote?`<p>Decision note: ${esc(ob.decisionNote)}</p>`:''}
      </div><div class="staff-lunch-controls" data-actions></div></div>
      <div class="staff-ob-coverage" hidden></div></div>`;
     const actions=item.querySelector('[data-actions]');
     const previewMode=user.role==='DEPARTMENT_HEAD'&&ob.status==='PENDING_HEAD'&&ob.staffUserId!==user.userId&&['TEACHER','SCHOOL_ADMIN'].includes(ob.staffRole);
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
        const info=document.createElement('p');info.textContent='Select provisional substitutes before recommending. Assignments activate only after Principal authorization and availability revalidation.';panel.append(info);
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
           select.value=selected.get(key)?.substituteUserId||'';say('This teacher already has overlapping proposed coverage.',true);return;
          }
          if(value)selected.set(key,{key,periodId:period.periodId,classDate:period.classDate,startTime:period.startTime,endTime:period.endTime,substituteUserId:value});
          else selected.delete(key);update();
         });
         line.append(description,select);panel.append(line);
        });
       }
       previewReady=true;
      }catch(e){panel.textContent='Class assessment unavailable: '+e.message+' Use Review affected classes to retry.';}
      finally{previewLoading=false;}
     }
     if(ob.completionStatus){
      const detail=document.createElement('p');detail.textContent='Actual completion: '+date(ob.completionAt)+' · Completion submitted: '+date(ob.completionSubmittedAt)+' · '+String(ob.completionStatus).replaceAll('_',' ')+(ob.completionReference?' · Evidence: '+ob.completionReference:'')+(ob.completionReason?' · Reason: '+ob.completionReason:'')+(ob.completionHeadNote?' · Department note: '+ob.completionHeadNote:'')+(ob.completionDecisionNote?' · Decision: '+ob.completionDecisionNote:'');
      item.querySelector('.section-toolbar > div').append(detail);
     }
     function action(label,handler){
      const b=document.createElement('button');b.type='button';b.className='outline-button';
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
      action('Recommend',()=>decide('recommend','RECOMMEND'));
      action('Reject',()=>decide('recommend','REJECT'));
     }
     if(personalAdmin&&(ob.status==='PENDING_ADMIN'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD'))){
      actions.append(document.createTextNode('Awaiting Principal authorization'));
     }
     if(ob.staffUserId===user.userId&&(ob.status==='PENDING_ADMIN'||ob.status==='APPROVED'||(ob.status==='PENDING_HEAD'&&ob.staffRole==='DEPARTMENT_HEAD'))){
      if(window.AttendigoLocatorSlip)window.AttendigoLocatorSlip.attach(actions,ob.requestId);
      else actions.append(document.createTextNode('Refresh Attendigo to prepare the Locator Slip.'));
      actions.append(document.createTextNode('Attach supporting documents and secure handwritten signatures.'));
     }
     if(ob.status==='APPROVED'){
      if(ob.staffUserId===user.userId&&(!ob.completionStatus||ob.completionStatus==='REJECTED')&&Date.parse(ob.startsAt)<=Date.now()){
       action(ob.completionStatus==='REJECTED'?'Correct and resubmit completion':'Complete Official Business',async()=>{
        if(busy||!window.AppDialog)return;
        busy=true;let saved=false;
        try{
         const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(Math.min(Date.now(),Date.parse(ob.endsAt)))).map(p=>[p.type,p.value]));
         const form=await window.AppDialog.form('Authorized: '+dateRange(ob.startsAt,ob.endsAt)+'. '+(ob.completionStatus==='REJECTED'?'Previous actual completion: '+date(ob.completionAt)+'. Correction instructions: '+(ob.completionDecisionNote||ob.completionHeadNote||'Verify the actual end time')+'. ':'')+'Report the actual end of official business, NOT the current submission time or gate logout. Supporting evidence must still be verified before approval.',[
          {name:'date',label:'Actual completion date',inputType:'date',defaultValue:parts.year+'-'+parts.month+'-'+parts.day,required:true},
          {name:'time',label:'Actual completion time',inputType:'time',required:true,helpText:'Select the actual time in Philippine time.',validate:(v,values)=>{
           const stamp=completionTimestamp(values.date,v),ms=Date.parse(stamp),start=Date.parse(ob.startsAt);
           return (stamp&&ms>=start&&ms<=Date.now()&&ms<=start+14*86400000)||'Select a valid completion time between the OB start and now (maximum 14 days).';
          }},
          {name:'returnDisposition',label:'After completing official business',fullWidth:true,required:true,selectOptions:completionOptions(returnOptions),placeholder:'Choose what happened next',validate:v=>validOption(returnOptions,v)||'Choose an option.'},
          {name:'evidenceStatus',label:'Supporting document',fullWidth:true,required:true,selectOptions:completionOptions(evidenceOptions),placeholder:'Choose document status',helpText:'The Department Head and Principal still need to verify the original evidence.',validate:v=>validOption(evidenceOptions,v)||'Choose the document status.'},
          {name:'reference',label:'Document reference (optional)',fullWidth:true,maxLength:200,placeholder:'Reference number, if available'},
          {name:'reason',label:'Reason or additional remarks',fullWidth:true,inputType:'textarea',rows:2,maxLength:900,helpText:'Required if actual completion differs from the approved end.',validate:(v,values)=>!completionChanged(completionTimestamp(values.date,values.time),ob.endsAt)||!!v.trim()||'Explain why completion differs from the approved end.'}
         ],{title:'Complete Official Business',eyebrow:'OB COMPLETION',layout:'ob-completion',confirmText:'Submit for verification'});
         if(!form)return;
         await call(api+'/'+encodeURIComponent(ob.requestId)+'/complete','POST',completionPayload(form));
         saved=true;say('Completion submitted for verification. No gate or DTR record was changed.');document.dispatchEvent(new Event('attendigo:requests-changed'));
        }catch(e){say(e.message,true);}finally{busy=false;}
        if(saved)await refresh();
       });
      }
      if(user.role==='DEPARTMENT_HEAD'&&ob.staffUserId!==user.userId&&ob.completionStatus==='PENDING_HEAD'&&['TEACHER','SCHOOL_ADMIN'].includes(ob.staffRole)){
       action('Recommend OB completion',()=>decide('completion-recommend','RECOMMEND'));
       action('Reject OB completion',()=>decide('completion-recommend','REJECT'));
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
        if(!data.coverage?.length){target.textContent='No scheduled classes affected.';return;}
        const summary=document.createElement('strong');summary.textContent=data.coverage.length+' affected class(es) · '+data.coverage.filter(c=>c.status==='SUBSTITUTE_ASSIGNED').length+' substitute(s) confirmed';target.append(summary);
        data.coverage.forEach(coverage=>{
         const line=document.createElement('div');line.className='staff-ob-coverage-row';
         line.innerHTML=`<span>${esc(classDate(coverage.classDate))} · ${esc(coverage.gradeLevel)} ${esc(coverage.section)} ·
           ${esc(coverage.periodName||'Class')} (${esc(displayClock(coverage.startTime))}–${esc(displayClock(coverage.endTime))}) ·
           ${esc(coverage.status==='SUBSTITUTE_ASSIGNED'?'Assigned substitute: '+(coverage.substituteName||'Teacher'):String(coverage.status||'').replaceAll('_',' '))}</span>`;
         if(user.role==='DEPARTMENT_HEAD'&&coverage.status==='NEEDS_COVERAGE'){
          const button=document.createElement('button');button.type='button';button.className='outline-button';
          button.textContent='Assign substitute';
          button.addEventListener('click',async()=>{
           const basePath=api+'/'+encodeURIComponent(ob.requestId)+'/coverage/'+encodeURIComponent(coverage.coverageId);
           button.disabled=true;
           try{
            const data=await call(basePath+'/substitutes');
            const candidates=Array.isArray(data.substitutes)?data.substitutes:[];
            if(!candidates.length){line.querySelector('.staff-ob-local-error')?.remove();const msg=document.createElement('p');msg.className='staff-ob-local-error';msg.textContent='No eligible department teachers available for this class. Review the actual coverage arrangement.';line.append(msg);return;}
            line.querySelector('.staff-ob-picker')?.remove();
            const picker=document.createElement('div');picker.className='staff-ob-picker';
            const select=document.createElement('select');select.setAttribute('aria-label','Select substitute teacher');
            const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select a department teacher';select.append(placeholder);
            candidates.forEach(person=>{
             const option=document.createElement('option');option.value=person.userId;option.textContent=person.displayName||'Teacher';
             select.append(option);
            });
            const confirm=document.createElement('button');confirm.type='button';confirm.className='primary-button';
            confirm.textContent='Confirm substitute';confirm.disabled=true;
            select.addEventListener('change',()=>{confirm.disabled=!select.value;});
            confirm.addEventListener('click',async()=>{
             if(!select.value)return;
             confirm.disabled=true;select.disabled=true;
             try{
              await call(basePath+'/substitute','POST',{substituteUserId:select.value});
              say('Substitute assigned and audited.');document.dispatchEvent(new Event('attendigo:requests-changed'));coverageLoaded=false;await showApprovedCoverage(true);
             }catch(e){say(e.message,true);confirm.disabled=false;select.disabled=false;}
            });
            picker.append(select,confirm);line.append(picker);
           }catch(e){line.querySelector('.staff-ob-local-error')?.remove();const msg=document.createElement('p');msg.className='staff-ob-local-error';msg.setAttribute('role','status');msg.textContent='Class coverage lookup failed: '+e.message+' Select the action again to retry.';line.append(msg);}finally{button.disabled=false;}
          });
          line.append(button);
         }
         target.append(line);
        });
       }catch(e){target.textContent=e.message;}
       finally{coverageLoading=false;}
      }
      action('Affected classes',()=>showApprovedCoverage());
      openCoverage=()=>{if(!coverageLoaded&&!coverageLoading)void showApprovedCoverage(true);};
     }
     // Native keyboard-accessible accordion. Only the expanded request loads coverage.
     item.addEventListener('toggle',()=>{
      if(!item.open||item.hidden)return;
      for(const other of list.querySelectorAll('details.staff-ob-item[open]'))if(other!==item)other.open=false;
      if(previewMode){if(!previewReady&&!previewLoading)void previewCoverage();}
      else if(ob.status==='APPROVED')openCoverage();
     });
     list.append(item);entries.push({ob,item});
    });
    renderPage();
   }catch(e){if(sequence===refreshSequence)say(e.message,true);}
  }
  // Refresh the OB list when users navigate to this standalone view.
  dash.addEventListener('official-business:open',()=>refresh().catch(()=>{}));
  $('obRefresh').addEventListener('click',refresh);
  $('obForm').addEventListener('submit',async(event)=>{
   event.preventDefault();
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
   catch(e){busy=false;say(e.message,true);}
  });
  await refresh();
 }
 window.attendigoStaffIdentity?.then(init).catch(()=>{});
})();
