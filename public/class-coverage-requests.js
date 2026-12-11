(()=>{'use strict';
 const allowed=['TEACHER','DEPARTMENT_HEAD'];let host,eyebrow,headingTitle,list,feedback,loading=false,readFailed=false,expanded=false,lastSignature='';
 const make=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
 const labels={
  PENDING:'Awaiting teacher response',
  PROVISIONAL_ACCEPTED:'Accepted — awaiting official approval',
  ACCEPTED:'Confirmed coverage',
  DECLINED:'Declined — replacement needed',
  EXPIRED:'Expired',
  CANCELLED:'Cancelled',
  UNAVAILABLE:'Unavailable — replacement needed'
 };
 const clock=value=>{const [h,m]=String(value).split(':').map(Number);if(!Number.isFinite(h)||!Number.isFinite(m))return String(value||'');return (h%12||12)+':'+String(m).padStart(2,'0')+(h>=12?' PM':' AM');};
 async function request(url,options={}){const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Coverage requests are unavailable.');return d;}
 function button(text,cls,action){const b=make('button',text,cls);b.type='button';b.addEventListener('click',action);return b;}
 function setFeedback(msg,tone=''){
  if(!feedback)return;
  feedback.textContent=msg||'';
  feedback.className='class-cover-feedback'+(tone?' is-'+tone:'');
 }
 function build(){
  if(host)return true;
  const anchor=document.querySelector('#schoolWorkspace .view-heading');if(!anchor)return false;
  host=make('section',null,'surface-card class-coverage-requests');host.id='classCoverageRequests';host.hidden=true;host.setAttribute('aria-label','Class coverage requests');
  const heading=make('div',null,'class-cover-heading');
  const copy=make('div');
  eyebrow=make('span','Action required','class-cover-eyebrow');eyebrow.hidden=true;
  headingTitle=make('h3','Class coverage requests');headingTitle.tabIndex=-1;
  copy.append(eyebrow,headingTitle,make('p','Respond before the class starts. Accepted requests activate on your teaching schedule automatically once official approval is recorded.'));
  heading.append(copy,button('Refresh','outline-button',()=>void refresh(true)));
  list=make('div',null,'class-cover-list');feedback=make('p',null,'class-cover-feedback');feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
  host.append(heading,feedback,list);anchor.after(host);return true;
 }
 async function refresh(force=false){
  if(loading||!build())return;loading=true;
  try{
   const user=window.__attendigoVerifiedSession?.user;
   if(!user||!allowed.includes(user.role)){host.hidden=true;return;}
   const data=await request('/api/class-coverage/requests');
   if(!Array.isArray(data?.offers))throw new Error('Invalid coverage response.');
   if(readFailed){setFeedback('');readFailed=false;}
   const offers=data.offers;
   const actionablePending=offers.filter(o=>o.canRespond&&o.status==='PENDING');
   const pending=offers.filter(o=>o.status==='PENDING');
   const show=expanded?offers:offers.filter(o=>o.status==='PENDING'||o.status==='PROVISIONAL_ACCEPTED'||(o.canManage&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(o.status)));
   host.hidden=!show.length&&!expanded;
   const needsAttention=actionablePending.length>0||offers.some(o=>o.canManage&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(o.status));
   host.classList.toggle('has-pending',needsAttention);
   eyebrow.hidden=!needsAttention;
   eyebrow.textContent=actionablePending.length
    ?actionablePending.length+' coverage request'+(actionablePending.length===1?'':'s')+' awaiting your response'
    :'Coverage follow-up required';
   const signature=JSON.stringify([show,expanded,needsAttention]);if(signature===lastSignature&&!force)return;lastSignature=signature;
   list.replaceChildren();
   if(!show.length)list.append(make('p','No coverage requests to respond to.'));
   for(const o of show){
    const row=make('article',null,'class-cover-row'+(o.status==='PENDING'?' is-pending':o.status==='PROVISIONAL_ACCEPTED'?' is-provisional':'')),copy=make('div',null,'class-cover-copy');
    const sourceLabel=o.source==='OB'?'Official Business':'Leave';
    copy.append(
     make('strong',[o.gradeLevel,o.section,o.periodName].filter(Boolean).join(' · ')||'Scheduled class'),
     make('span',o.classDate+' · '+clock(o.startTime)+'–'+clock(o.endTime)),
     make('span',o.canRespond?'Cover for '+o.originalName+' · Requested by '+o.headName:'Requested teacher: '+o.substituteName+' · Covering '+o.originalName)
    );
    if(o.status==='PENDING'&&o.parentStatus&&o.parentStatus!=='APPROVED'){
     copy.append(make('span','Official approval pending — accepting reserves this class provisionally until approved.','class-cover-hint'));
    }else if(o.status==='PROVISIONAL_ACCEPTED'){
     copy.append(make('span','Provisional acceptance recorded. Timetable updates automatically after official approval.','class-cover-hint'));
    }
    const metaRow=make('div',null,'class-cover-meta-row');
    metaRow.append(make('span',sourceLabel,'class-cover-source'));
    const status=make('span',labels[o.status]||o.status,'class-cover-status');status.dataset.status=o.status;
    metaRow.append(status);
    copy.append(metaRow);
    row.append(copy);
    if(o.canRespond&&o.status==='PENDING'){
     const actions=make('div',null,'class-cover-actions');
     const respond=async decision=>{
      for(const b of actions.querySelectorAll('button'))b.disabled=true;
      try{
       const d=await request('/api/class-coverage/requests/'+encodeURIComponent(o.offerId)+'/respond',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})});
       setFeedback(
        d.status==='ACCEPTED'
         ?'Confirmed coverage. Your teaching schedule has been updated for this class.'
         :d.status==='PROVISIONAL_ACCEPTED'
          ?'Accepted — awaiting official approval. Your teaching schedule will update automatically once official approval is recorded.'
          :d.status==='DECLINED'
           ?'Coverage declined. Your Department Head has been notified to assign another teacher.'
           :(labels[d.status]||'Response recorded.'),
        d.status==='ACCEPTED'||d.status==='PROVISIONAL_ACCEPTED'?'success':d.status==='UNAVAILABLE'||d.status==='EXPIRED'?'error':''
       );
       expanded=true;document.dispatchEvent(new Event('attendigo:requests-changed'));await refresh(true);
      }catch(e){setFeedback(e.message,'error');for(const b of actions.querySelectorAll('button'))b.disabled=false;}
     };
     actions.append(button('Accept Coverage','primary-button',()=>void respond('ACCEPT')),button('Decline','outline-button',()=>void respond('DECLINE')));row.append(actions);
    }else if(o.canManage&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(o.status)){
     const actions=make('div',null,'class-cover-actions');
     actions.append(button('Review coverage','outline-button',()=>{
      if(o.source==='OB'){
       const nav=document.getElementById('obDepartmentReviewNav')||document.querySelector('.nav-item[data-view="officialBusiness"]');
       nav?.click();
       if(o.requestId)document.dispatchEvent(new CustomEvent('official-business:focus',{detail:{scope:'department',filter:'all',requestId:o.requestId}}));
      }else if(window.AttendigoStaffLeave?.openRequest&&o.requestId){
       window.AttendigoStaffLeave.openRequest(o.requestId,true);
      }else{
       if(o.requestId)window.AttendigoLeaveInbox?.focusRequest?.(o.requestId);
       document.getElementById('staffLeaveReviewNav')?.click();
      }
     }));row.append(actions);
    }
    list.append(row);
   }
   if(pending.length)headingTitle.textContent='Class coverage requests ('+pending.length+' pending)';
   else headingTitle.textContent='Class coverage requests';
   if(!expanded&&offers.length>show.length)list.append(button('View recent responses','outline-button',()=>{expanded=true;void refresh(true);}));
  }catch(error){
   readFailed=true;
   lastSignature='';
   list.replaceChildren();
   host.classList.remove('has-pending');
   eyebrow.hidden=true;
   headingTitle.textContent='Class coverage requests';
   host.hidden=false;
   setFeedback('Coverage requests could not load. Use Refresh to try again.','error');
  }
  finally{loading=false;}
 }
 function openPanel(){
  expanded=true;
  if(build()){
   host.hidden=false;
   host.scrollIntoView({block:'start',behavior:'smooth'});
   try{headingTitle?.focus({preventScroll:true});}catch{}
   void refresh(true);
  }
 }
 window.AttendigoCoverageRequests={open:openPanel,refresh:()=>void refresh(true)};
 const tick=()=>{if(!document.hidden&&navigator.onLine!==false)void refresh();};
 const checkHash=()=>{if(location.hash==='#classCoverageRequests')openPanel();};
 setInterval(tick,30000);
 document.addEventListener('visibilitychange',tick);
 window.addEventListener('online',tick);
 window.addEventListener('hashchange',checkHash);
 document.addEventListener('attendigo:requests-changed',()=>void refresh(true));
 document.addEventListener('attendigo:notifications-updated',tick);
 window.addEventListener('attendigo:session-verified',()=>{tick();checkHash();});
 window.attendigoStaffIdentity?.then(()=>{tick();checkHash();}).catch(()=>{});
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{tick();checkHash();});
 else{tick();checkHash();}
 setTimeout(tick,1500);setTimeout(tick,5000);
})();