'use strict';
(() => {
 const $=id=>document.getElementById(id);
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
 const fmt=d=>d?new Intl.DateTimeFormat('en-PH',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}).format(new Date(d+'T12:00:00Z')):'—';
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const labels={PENDING_HEAD:'Pending Department Head',NEEDS_EVIDENCE:'Needs more evidence',
  HEAD_VERIFIED:'Previously verified · awaiting final reviewer',HEAD_REJECTED:'Rejected by Department Head',
  DOCUMENTED:'Approved · documented exception',DTR_CORRECTED:'Approved · official DTR correction',
  ADMIN_REJECTED:'Rejected by School Admin'};
 async function api(path,{method='GET',data,file}={}){
  const options={method,credentials:'same-origin',cache:'no-store',headers:{}};
  if(data){options.headers['Content-Type']='application/json';options.body=JSON.stringify(data);}
  if(file){options.headers['Content-Type']=file.type;options.body=file;}
  const response=await fetch('/api/missing-scans'+path,options);
  if(response.status===401){location.href='/portal-login.html';throw Error('Session expired.');}
  if(!response.ok){const out=await response.json().catch(()=>({}));throw Error(out.error||'Request failed ('+response.status+').');}
  return response.json();
 }
 function init(user){
  if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'].includes(user?.role))return;
  const isHead=user.role==='DEPARTMENT_HEAD',isAdmin=user.role==='SCHOOL_ADMIN',isPrincipal=user.role==='PRINCIPAL';
  const dialog=document.createElement('dialog');
  dialog.id='missingScanDialog';dialog.className='missing-scan-dialog';
  dialog.setAttribute('aria-label','Missing scan correction requests');
  dialog.innerHTML='<div class="ms-shell"><header class="ms-header"><div><small>ATTENDANCE MANAGEMENT</small>'+
   '<h2>Missing Scan Requests</h2><p>Document forgotten AM/PM scans without changing the original QR or gate history.</p></div>'+
   '<button type="button" class="ms-close" aria-label="Close">✕</button></header>'+
   (isHead?'<nav class="ms-tabs" aria-label="Missing scan request views">'+
   '<button type="button" data-ms-tab="mine">My requests</button>'+
   '<button type="button" data-ms-tab="inbox">Department review</button>'+
   '</nav>':'')+'<div class="ms-message" role="status" aria-live="polite"></div>'+
   '<div class="ms-policy" hidden></div><div class="ms-content"></div></div>';
  document.body.append(dialog);
  const message=dialog.querySelector('.ms-message');
  const content=dialog.querySelector('.ms-content');
  const policyArea=dialog.querySelector('.ms-policy');
  let tab=isPrincipal?'inbox':'mine',busy=false,mode='DOCUMENT_EXCEPTION',focusedId=null,loadRevision=0;
  const messageSet=(txt,err=false)=>{message.textContent=txt;message.classList.toggle('is-error',err);};
  function nav(id,label,target,view){
   const host=document.querySelector('[data-submenu="'+target+'"]');
   if(!host)return;
   const button=document.createElement('button');button.type='button';button.className='nav-item';button.id=id;
   button.innerHTML='<span class="nav-icon" data-ui-icon="'+(view==='policy'?'settings':'scan-alert')+'" aria-hidden="true"></span><span class="nav-label">'+esc(label)+'</span>';
   button.title=label;
   button.addEventListener('click',()=>{const backdrop=$('sidebarBackdrop');if(backdrop?.classList.contains('visible'))backdrop.click();void open(view);});
   host.append(button);host.closest('.nav-group')?.removeAttribute('hidden');
  }
  // Personal requests live inside My Attendance; department review remains in Requests & Approvals.
  if(isHead)nav('missingScanHeadNav','Missing Scan Reviews','operations','inbox');
  if(isAdmin){
   nav('missingScanPolicyNav','Attendance Settings','settings','policy');
   const auditLink=$('form48MissingScanAudit');
   if(auditLink){auditLink.hidden=false;auditLink.addEventListener('click',()=>open('inbox'));}
  }
  if(isPrincipal)$('principalMissingScanReview')?.addEventListener('click',()=>open('inbox'));
  // Discoverable from the existing personal DTR; no new dashboard page.
  const myDtr=$('myGateAttendanceView');
  if(myDtr){
   const action=document.createElement('button');action.type='button';
   action.className='outline-button ms-dtr-action';action.textContent='Missing scan requests';
   action.id='myAttendanceMissingScans';action.addEventListener('click',()=>open('mine'));
   const history=myDtr.querySelector('.my-gate-history-heading');
   const actions=document.createElement('div');actions.className='ms-attendance-entry';actions.append(action);
   if(history)history.before(actions);else myDtr.append(actions);
  }
  dialog.querySelector('.ms-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  dialog.querySelectorAll('[data-ms-tab]').forEach(button=>button.addEventListener('click',()=>{
   focusedId=null;tab=button.dataset.msTab;load().catch(e=>messageSet(e.message,true));
  }));
  async function open(view,requestId){
   if(busy)return false;
   focusedId=requestId?String(requestId):null;
   tab=isAdmin&&view==='policy'&&!focusedId?'policy':isPrincipal||(view==='inbox'&&(isAdmin||isHead))?'inbox':'mine';
   messageSet('');
   if(!dialog.open)dialog.showModal();
   try{await load();}catch(e){messageSet(e.message,true);content.textContent='Unable to open this request. Close and reopen the notification to retry.';}
   return true;
  }
  // Gate reviews share this authenticated portal and the logbook review dialog.
  const gate=document.createElement('dialog');
  gate.className='missing-scan-dialog';gate.id='gateReviewDialog';
  gate.setAttribute('aria-labelledby','gateReviewTitle');
  gate.innerHTML='<div class="ms-shell"><header class="ms-header"><div><small>SMART ATTENDANCE</small>'+
   '<h2 id="gateReviewTitle">Gate scan reviews</h2><p>Original gate times are preserved. Only approved corrections can add a DTR entry.</p></div>'+
   '<button class="ms-close" type="button" aria-label="Close">✕</button></header>'+
   '<div class="ms-message" role="status"></div><div class="ms-content"></div></div>';
  document.body.append(gate);
  gate.querySelector('.ms-close').onclick=()=>gate.close();
  const body=gate.querySelector('.ms-content'),notice=gate.querySelector('.ms-message');
  const titles={EXPLAIN:'Submit explanation',CORRECTION:'Request DTR correction',CLARIFY:'Request explanation',
   GATE_ONLY:'Confirm gate movement only',AUTHORIZED:'Confirm authorized movement',REJECTED:'Reject DTR credit',
   ESCALATE:'Escalate to school admin'};
  const stages={...labels,OPEN:'Needs review',EXPLAIN:'Explanation received',CLARIFY:'Explanation requested',
   GATE_ONLY:'Gate movement only',AUTHORIZED:'Authorized movement',REJECTED:'Rejected — No DTR credit',ESCALATE:'Escalated'};
  const stage=s=>esc(stages[s]||s);
  const entry=document.createElement('button');entry.type='button';entry.className='outline-button ms-dtr-action';
  entry.textContent='Gate scan reviews';entry.onclick=()=>showGate();
  const host=isAdmin?$('form48MissingScanAudit'):isPrincipal?$('principalMissingScanReview'):$('myAttendanceMissingScans');
  host?.after(entry);
  const gates='/gate-exceptions';
  let seq=0;
  async function count(){
   if(!navigator.onLine)return;
   try{
    const {rows}=await api(gates);
    entry.textContent='Gate scan reviews'+(rows.length?' ('+(rows.length>100?'100+':rows.length)+')':'');
   }catch{/* The bell and manual refresh remain available. */}
  }
  function summary(r){
   return '<div class="ms-row-heading"><strong>'+esc(r.name)+'</strong><span class="ms-status">'+stage(r.status)+'</span></div>'+
    '<p>'+esc(fmt(r.date))+' · '+esc(r.time)+(r.direction==='IN'?' entry':' exit')+'</p>';
  }
  async function showGate(id,message=''){
   const current=++seq;
   notice.textContent=message;notice.classList.remove('is-error');
   body.textContent='Loading gate evidence…';
   if(!gate.open)gate.showModal();
   try{
    const {rows}=await api(gates+(id?'?id='+encodeURIComponent(id):''));
    if(current!==seq)return true;
    if(!id){
     body.innerHTML='<button type="button" class="outline-button">Refresh pending reviews</button>'+
      (rows.length>100?'<p>Showing the latest 100 pending reviews.</p>':'')+
      (rows.length?rows.slice(0,100).map(r=>'<section class="ms-card">'+summary(r)+
       '<button class="outline-button" data-review="'+esc(r.id)+'">Review scan</button></section>').join(''):'<p>No gate scans need review.</p>');
     body.querySelector('button').onclick=()=>showGate();
     body.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>showGate(b.dataset.review));
     return true;
    }
    const r=rows[0];
    if(!r)throw Error('This review is no longer available to your account.');
    body.innerHTML='<button class="outline-button" data-back>Back to pending reviews</button><section class="ms-card">'+summary(r)+
     (r.reason==='OUTSIDE_SCHEDULE_WINDOW'?
      '<p>This scan was more than two hours from the nearest scheduled '+(r.direction==='IN'?'arrival':'departure')+'. It could not be matched automatically.</p>':
      '<p>Flagged because of '+esc(String(r.reason).toLowerCase().replaceAll('_',' '))+'.</p>')+
     (r.history||[]).map(h=>'<p><strong>'+esc(h.actor)+' · '+stage(h.details.status)+'</strong><br>'+
      esc(new Date(h.at).toLocaleString('en-PH',{timeZone:'Asia/Manila'}))+'<br>'+esc(h.details.note)+
      (h.details.reference?'<br>Reference · '+esc(h.details.reference):'')+'</p>').join('')+
     (r.requestId?'<button class="primary-button" data-request>Open logbook request</button>':'')+
     (r.actions.length?'<form><label>Next step<select name="action" required><option value="">Choose an action</option>'+
      r.actions.map(a=>'<option value="'+esc(a)+'">'+esc(titles[a])+'</option>').join('')+'</select></label>'+
      '<div data-correction hidden><p>For a late arrival, choose the actual arrival slot. The department reviewer must verify the logbook. School policy determines whether Form 48 changes.</p>'+
      '<label>Recorded time · '+esc(r.time)+'<select name="slot"><option value="">Choose a DTR slot</option>'+
      ['AM','PM'].map(p=>'<option value="'+p+'_'+esc(r.direction)+'">'+p+' Time-'+(r.direction==='IN'?'In':'Out')+'</option>').join('')+'</select></label></div>'+
      '<label>Explanation or decision reason<textarea name="note" required minlength="10" maxlength="1000" rows="3"></textarea></label>'+
      '<label>Evidence reference (required for authorized movement)<input name="reference" minlength="2" maxlength="180"></label>'+
      '<p data-hint></p><button class="primary-button" type="submit">Save review</button></form>':'')+'</section>';
    if(isAdmin&&!message&&r.closed)
     document.dispatchEvent(new CustomEvent('attendigo:gate-review-saved',{detail:{staffId:r.staffId,date:r.date}}));
    body.scrollTop=0;
    body.querySelector('[data-back]').onclick=()=>showGate();
    if(r.requestId)body.querySelector('[data-request]').onclick=()=>{gate.close();open(r.own?'mine':'inbox',r.requestId);};
    const form=body.querySelector('form');
    if(!form)return true;
    const controls=form.elements,choice=controls.namedItem('action');
    choice.onchange=()=>{
     const correction=choice.value==='CORRECTION';
     form.querySelector('[data-correction]').hidden=!correction;
     controls.namedItem('slot').required=correction;
     controls.namedItem('reference').required=choice.value==='AUTHORIZED';
     form.querySelector('[data-hint]').textContent=choice.value==='CLARIFY'?
      'Sends an in-app request to the employee and alerts the assigned reviewers. Official DTR times stay unchanged.':
      ['AUTHORIZED','GATE_ONLY','REJECTED'].includes(choice.value)?
      'This closes the review and leaves official DTR times unchanged.':'';
     form.querySelector('button').textContent=titles[choice.value]||'Save review';
    };
    form.onsubmit=async e=>{
     e.preventDefault();
     const submit=form.querySelector('button');if(submit.disabled)return;
     submit.disabled=true;
     try{
      const data={...Object.fromEntries(new FormData(form)),revision:r.revision};
      await api(gates+'/'+encodeURIComponent(r.id),{method:'POST',data});
      document.dispatchEvent(new Event('attendigo:requests-changed'));
      if(isAdmin){
       $('smartAttendanceRefresh')?.click();
       document.dispatchEvent(new CustomEvent('attendigo:gate-review-saved',{detail:{staffId:r.staffId,date:r.date}}));
      }
      void count();
      if(gate.open&&current===seq)await showGate(id,'Saved. The original scan is unchanged.');
     }catch(error){notice.classList.add('is-error');notice.textContent=error.message;submit.disabled=false;}
    };
   }catch(error){if(current===seq)body.textContent=error.message||'Reconnect to load reviews.';}
   return true;
  }
  window.AttendigoGateReviews={open:showGate};
  window.addEventListener('online',count);
  if(host)void count();
  window.AttendigoMissingScans={open};
  function renderForm(){
   return '<section class="ms-card ms-new"><h3>Report a forgotten scan</h3>'+
    '<p>Select a date to check your verified Form 48 entries. Attendigo will identify unrecorded slots, but only you can confirm which scan was missed and the time you actually arrived or departed. No QR or gate record will be changed.</p>'+
    '<form id="msCreateForm"><div class="ms-grid ms-create-grid">'+
    '<label>Attendance date<input type="date" name="date" max="'+esc(today())+'" required></label>'+
    '<label>Unrecorded DTR entry<select name="slot" required disabled><option value="">Checking DTR entries…</option></select></label>'+
    '<div class="ms-slot-status" role="status" aria-live="polite">Checking your verified DTR record…</div>'+
    '<label class="ms-full">Actual time claimed<input name="claimedTime" type="time" required></label></div>'+
    '<label>Explanation<textarea name="explanation" minlength="10" maxlength="1000" rows="3" required placeholder="Explain when and why the scan was missed."></textarea></label>'+
    '<div class="ms-actions"><button class="primary-button" type="submit" disabled>Send to Department Head</button></div></form></section>';
  }
  function inputText(name,label,value='',type='text'){
   return '<label>'+esc(label)+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" required></label>';
  }
  function renderRow(r){
   const own=tab==='mine';
   const canHead=(isHead||isPrincipal)&&!own&&['PENDING_HEAD','NEEDS_EVIDENCE','HEAD_VERIFIED'].includes(r.status);
   let html='<article class="ms-card ms-row" data-ms-id="'+esc(r.requestId)+'">'+
    '<div class="ms-row-heading"><div><strong>'+esc(r.staffName)+'</strong>'+
    '<p>'+esc(r.departmentName)+' · '+esc(fmt(r.date))+' · '+esc(r.slot.replace('_',' '))+'</p></div>'+
    '<span class="ms-status">'+esc(labels[r.status]||r.status)+'</span></div>'+
    '<dl class="ms-fields"><div><dt>Teacher claimed</dt><dd>'+esc(r.claimedTime||'—')+'</dd></div>'+
    '<div><dt>Head verified</dt><dd>'+esc(r.verifiedTime||'Not yet verified')+'</dd></div>'+
    '<div><dt>Logbook</dt><dd>'+esc(r.evidenceReference||'No reference yet')+'</dd></div></dl>'+
    '<p><strong>Teacher explanation:</strong> '+esc(r.explanation)+'</p>'+
    (r.headNote?'<p><strong>Department Head:</strong> '+esc(r.headNote)+'</p>':'')+
    (r.adminNote?'<p><strong>School Admin:</strong> '+esc(r.adminNote)+'</p>':'')+
    (r.hasEvidence?'<button type="button" class="outline-button" data-ms-action="evidence">View logbook evidence</button>':'<p class="ms-muted">No supporting file uploaded yet.</p>');
   if(own&&r.status==='NEEDS_EVIDENCE'){
    html+='<form data-ms-form="resubmit" class="ms-form">'+
     inputText('claimedTime','Corrected claimed time',r.claimedTime||'','time')+
     '<label>Clarification<textarea name="explanation" minlength="10" maxlength="1000" rows="2" required>'+esc(r.explanation)+'</textarea></label>'+
     '<button type="submit" class="primary-button">Resubmit to Department Head</button></form>';
   }
   if(r.status==='DOCUMENTED'){
    html+='<p class="ms-muted"><strong>Official DTR: not recorded.</strong> This verified logbook entry is documentation only under the policy used for the earlier decision.</p>';
    if(!own&&(isHead||isPrincipal)&&mode==='DTR_CORRECTION'&&String(r.headUserId)===String(user.userId||user.id)&&r.hasEvidence&&r.verifiedTime&&r.evidenceReference){
     html+='<div class="ms-review"><h4>Apply previously verified logbook time</h4><p>Reconsider this same evidence under the current correction policy. The earlier decision remains in the audit trail.</p>'+
      '<input type="hidden" name="verifiedTime" value="'+esc(r.verifiedTime)+'"><input type="hidden" name="reference" value="'+esc(r.evidenceReference)+'">'+
      '<label>New review reason<textarea name="comment" minlength="10" maxlength="1000" rows="2"></textarea></label>'+
      '<button type="button" data-ms-action="promote" class="primary-button">Apply '+esc(r.verifiedTime)+' to official DTR</button></div>';
    }
   }
   if(canHead){
    html+='<div class="ms-review"><h4>Authorized reviewer decision</h4>'+
     '<p>Compare the staff claim with the department logbook. Approval is final under the existing school DTR policy. Upload a clear excerpt showing this teacher and the logged time; crop or redact other staff entries.</p>'+
     '<label>Logbook evidence (JPG, PNG, PDF · 3 MB maximum)<input type="file" data-ms-file accept="image/jpeg,image/png,application/pdf"></label>'+
     '<button type="button" class="outline-button" data-ms-action="upload">Upload evidence</button>'+
     '<div class="ms-grid">'+
     inputText('verifiedTime','Time shown in logbook',r.verifiedTime||r.claimedTime||'','time')+
     inputText('reference','Logbook page / entry reference',r.evidenceReference||'')+'</div>'+
     '<label>Reviewer comment<textarea name="comment" minlength="10" maxlength="1000" rows="2" placeholder="Describe what the logbook confirms or why more evidence is needed."></textarea></label>'+
     '<div class="ms-actions"><button type="button" data-ms-action="verify" class="primary-button">Approve verified entry</button>'+
     '<button type="button" data-ms-action="more" class="outline-button">Request evidence</button>'+
     '<button type="button" data-ms-action="reject" class="outline-button">Reject</button></div></div>';
   }
   return html+'</article>';
  }
  async function load(){
   const revision=++loadRevision,id=focusedId;
   content.textContent='Loading missing-scan records…';policyArea.hidden=true;
   const policyOnly=isAdmin&&tab==='policy'&&!id;
   const [result,settings]=await Promise.all([policyOnly?Promise.resolve({}):api(id?'/requests/'+encodeURIComponent(id):'/requests?view='+tab),api('/policy')]);
   if(revision!==loadRevision)return;
   if(id){
    if(!result.request||String(result.request.requestId)!==id||!['mine','inbox'].includes(result.view))throw Error('The requested record could not be verified.');
    tab=result.view;
   }
   dialog.querySelectorAll('[data-ms-tab]').forEach(b=>b.classList.toggle('active',b.dataset.msTab===tab));
   mode=settings.mode||'DOCUMENT_EXCEPTION';
   const heading=dialog.querySelector('.ms-header h2');
   heading.textContent=policyOnly?'Attendance Settings':tab==='mine'?'My Missing Scan Requests':isAdmin?'Missing Scan Audit':'Missing Scan Reviews';
   if(policyOnly){
    policyArea.hidden=false;
    policyArea.innerHTML='<label><strong>School DTR policy</strong> (confirm applicable SDO procedure)'+
     '<select id="msPolicySelect"><option value="DOCUMENT_EXCEPTION">Documented exception · keep missing slot blank</option>'+
     '<option value="DTR_CORRECTION">Authorized DTR correction · verified logbook time</option></select></label>'+
     '<button type="button" class="outline-button" id="msSavePolicy">Save policy</button>'+
     '<p>Policy changes never rewrite past records automatically. An authorized reviewer can reconsider a documented exception under the current policy. Original QR scans remain unchanged.</p>';
    $('msPolicySelect').value=mode;
    $('msSavePolicy').addEventListener('click',async(event)=>{
     const save=event.currentTarget;
     if(save.disabled)return;
     save.disabled=true;
     const next=$('msPolicySelect').value;
     const message='Confirm that your SDO permits approved logbook-based Form 48 time corrections. This will never manufacture a QR scan.';
     if(next==='DTR_CORRECTION'&&!(window.AppDialog ? await window.AppDialog.confirm(message,{title:'Confirm correction policy',confirmText:'Confirm policy'}) : confirm(message))){save.disabled=false;return;}
     try{const saved=await api('/policy',{method:'POST',data:{mode:next}});mode=saved.mode;messageSet('School correction policy saved.');await load();}
     catch(e){messageSet(e.message,true);}finally{save.disabled=false;}
    });
    content.innerHTML='<p class="ms-muted">These settings control how authorized missing-scan reviews affect official Form 48 records. Working hours and signatories remain in Form 48.</p>';
    return;
   }
   const rows=id?[result.request]:(result.requests||[]);
   content.innerHTML=(id?'<div class="ms-actions"><button type="button" class="outline-button" id="msBackToList">Back to all requests</button></div>':tab==='mine'?renderForm():'')+
    '<section class="ms-records"><h3>'+esc(id?'Selected request':tab==='mine'?'My requests':(isAdmin?'Read-only audit history':'Review queue & history'))+'</h3>'+
    (!rows.length?'<p class="ms-muted">No missing-scan requests in this view.</p>':rows.map(renderRow).join(''))+'</section>';
   if(id){
    $('msBackToList').addEventListener('click',()=>open(tab));
    const row=content.querySelector('[data-ms-id]');
    if(row){row.tabIndex=-1;row.focus({preventScroll:true});row.scrollIntoView({block:'start'});}
   }
   const form=$('msCreateForm');
   if(form){
    form.elements.date.value=today();
    const slotSelect=form.elements.slot;
    const slotStatus=form.querySelector('.ms-slot-status');
    const submit=form.querySelector('[type=submit]');
    let checkRevision=0;
    async function refreshVerifiedSlots(){
     const revision=++checkRevision,date=form.elements.date.value;
     slotSelect.disabled=true;
     submit.disabled=true;
     slotSelect.innerHTML='<option value="">Checking verified DTR…</option>';
     slotStatus.textContent='Checking verified Form 48 entries for '+(fmt(date)||'the selected date')+'…';
     if(!date||date>today()){
      slotStatus.textContent='Choose a current or earlier attendance date.';
      return;
     }
     try{
      // Reuse the read-only, identity-scoped DTR endpoint. Never infer punches from gate movement.
      const response=await fetch('/api/staff-attendance/my/dtr?date='+encodeURIComponent(date),
       {credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw Error('Verified DTR unavailable. Change the date to retry.');
      const daily=await response.json();
      if(revision!==checkRevision||!form.isConnected)return;
      if(daily.schoolDate!==date||!Array.isArray(daily.slots))
       throw Error('Verified DTR response was incomplete. Please retry.');
      const names={AM_IN:'AM Time-In',AM_OUT:'AM Time-Out',PM_IN:'PM Time-In',PM_OUT:'PM Time-Out'};
      const order=['AM_IN','AM_OUT','PM_IN','PM_OUT'];
      const slotData=new Map(daily.slots.filter(item=>order.includes(item.slot)).map(item=>[item.slot,item]));
      const verified=new Set(order.filter(slot=>slotData.get(slot)?.status==='VERIFIED'));
      // Pending and completed requests must not be offered for a second filing.
      const blocked=new Set(rows.filter(r=>r.date===date &&
       !['HEAD_REJECTED','ADMIN_REJECTED'].includes(r.status)).map(r=>r.slot));
      const available=order.filter(slot=>!verified.has(slot)&&!blocked.has(slot));
      slotSelect.innerHTML='<option value="">Choose missing DTR entry</option>'+
       order.map(slot=>{
        const state=verified.has(slot)?' · Recorded':blocked.has(slot)?' · Request already filed':' · Not recorded';
        return '<option value="'+slot+'"'+(available.includes(slot)?'':' disabled')+'>'+
         names[slot]+state+'</option>';
       }).join('');
      const recorded=order.filter(slot=>verified.has(slot)).map(slot=>names[slot]);
      const pending=order.filter(slot=>blocked.has(slot)).map(slot=>names[slot]);
      slotStatus.textContent=(recorded.length?'Verified: '+recorded.join(', ')+'. ':'No verified DTR entries on this date. ')+
       (pending.length?'Already requested: '+pending.join(', ')+'. ':'')+
       (available.length?'Not recorded does not automatically mean a missed scan. ':'No unrecorded slots available for a new request. ');
      if(date===today())slotStatus.textContent+='Today’s later time-out may not be due yet. ';
      let suggestion='';
      if(available.includes('AM_OUT')&&verified.has('AM_IN')&&verified.has('PM_IN'))suggestion='AM_OUT';
      else if(available.includes('PM_OUT')&&verified.has('PM_IN'))suggestion='PM_OUT';
      else if(available.includes('PM_IN')&&verified.has('AM_OUT'))suggestion='PM_IN';
      else if(available.length===1&&verified.size)suggestion=available[0];
      slotSelect.value=suggestion;
      slotSelect.disabled=!available.length;
      submit.disabled=!available.length;
      if(suggestion)slotStatus.textContent+='Suggested: '+names[suggestion]+'. Confirm the correct slot before submitting.';
      else if(available.length)slotStatus.textContent+='Select the specific slot supported by your records.';
     }catch(error){
      if(revision!==checkRevision||!form.isConnected)return;
      slotStatus.textContent=error.message||'Unable to check verified DTR. Please retry.';
     }
    }
    form.elements.date.addEventListener('change',refreshVerifiedSlots);
    refreshVerifiedSlots();
    form.addEventListener('submit',async e=>{
     e.preventDefault();if(busy)return;
     const v=new FormData(form),data=Object.fromEntries(v.entries());
     busy=true;form.querySelector('[type=submit]').disabled=true;
     try{await api('/requests',{method:'POST',data});messageSet(isHead?'Request sent to the Principal. Your DTR has not been edited.':'Request sent to Department Head. Your DTR has not been edited.');document.dispatchEvent(new Event('attendigo:requests-changed'));await load();}
     catch(err){messageSet(err.message,true);}
     finally{busy=false;}
    });
   }
  }
  content.addEventListener('submit',async e=>{
   const form=e.target.closest('[data-ms-form="resubmit"]');
   if(!form)return;
   e.preventDefault();if(busy)return;busy=true;
   const row=form.closest('.ms-row');
   try{
    await api('/requests/'+encodeURIComponent(row.dataset.msId)+'/resubmit',{method:'POST',data:Object.fromEntries(new FormData(form).entries())});
    messageSet('Clarification resubmitted to the authorized reviewer.');document.dispatchEvent(new Event('attendigo:requests-changed'));await load();
   }catch(error){messageSet(error.message,true);}finally{busy=false;}
  });
  content.addEventListener('click',async event=>{
   const button=event.target.closest('button[data-ms-action]');
   if(!button||busy)return;
   const row=button.closest('.ms-row'),id=row?.dataset.msId,action=button.dataset.msAction;
   if(!id)return;
   busy=true;button.disabled=true;
   try{
    if(action==='evidence'){
     const r=await fetch('/api/missing-scans/requests/'+encodeURIComponent(id)+'/evidence',{credentials:'same-origin',cache:'no-store'});
     if(!r.ok){const j=await r.json().catch(()=>({}));throw Error(j.error||'Cannot open evidence.');}
     const blob=await r.blob(),url=URL.createObjectURL(blob),anchor=document.createElement('a');
     anchor.href=url;anchor.download='department-logbook.'+(blob.type==='application/pdf'?'pdf':blob.type==='image/png'?'png':'jpg');
     document.body.append(anchor);anchor.click();anchor.remove();
     setTimeout(()=>URL.revokeObjectURL(url),60000);return;
    }
    if(action==='upload'){
     const file=row.querySelector('[data-ms-file]')?.files?.[0];
     if(!file)throw Error('Choose a cropped JPG, PNG or PDF logbook excerpt.');
     if(!['image/jpeg','image/png','application/pdf'].includes(file.type)||file.size>3*1024*1024)
      throw Error('Choose a JPG, PNG or PDF no larger than 3 MB.');
     await api('/requests/'+encodeURIComponent(id)+'/evidence',{method:'POST',file});
     messageSet('Evidence uploaded and saved privately. Complete Department Head verification.');await load();return;
    }
    const comment=row.querySelector('textarea[name=comment]')?.value?.trim()||'';
    if(comment.length<10)throw Error('Please provide a meaningful reviewer comment (at least 10 characters).');
    if(['verify','more','reject','promote'].includes(action)){
     const request={
      decision:['verify','promote'].includes(action)?'VERIFY':action==='more'?'MORE_EVIDENCE':'REJECT',
      ...(action==='promote'?{promoteDocumented:true}:{}),
      comment,
      verifiedTime:row.querySelector('[name=verifiedTime]')?.value||'',
      reference:row.querySelector('[name=reference]')?.value?.trim()||''
     };
     const message=mode==='DTR_CORRECTION'?'Approve this exact logbook time as an official DTR correction? Original scan history is unchanged.':'Approve this documented exception? School policy leaves the official DTR slot blank.';
     if(['verify','promote'].includes(action)&&!(window.AppDialog ? await window.AppDialog.confirm(message,{title:'Confirm attendance review',confirmText:'Approve'}) : confirm(message)))return;
     const result=await api('/requests/'+encodeURIComponent(id)+'/head-decision',{method:'POST',data:request});
     document.dispatchEvent(new Event('attendigo:requests-changed'));
     messageSet(result.status==='DTR_CORRECTED'?'Approved correction recorded in DTR.':result.status==='DOCUMENTED'?'Approved documentation; DTR slot remains blank under school policy.':'Reviewer decision recorded with audit history.');
    }
    await load();
   }catch(error){messageSet(error.message,true);}finally{busy=false;button.disabled=false;}
  });
 }
 const identity=$('principalMissingScanReview')?fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(d=>d?.user?.role==='PRINCIPAL'&&!d.user.mustChangePassword?d.user:null):window.attendigoStaffIdentity;
 window.AttendigoMissingScansReady=Promise.resolve(identity).then(user=>{if(user)init(user);return window.AttendigoMissingScans||null;}).catch(()=>null);
})();
