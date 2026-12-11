/* Attendigo: School Admin approval inbox — on-page polling, no background push. */
(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const wrap=$('adminNotificationWrap'), bell=$('adminNotificationBell'),panel=$('adminNotificationPanel');
 if(!wrap||!bell||!panel)return;
 const isAdmin=()=>window.__attendigoVerifiedSession?.user?.role==='SCHOOL_ADMIN';
 const api=async path=>{

   const response=await fetch(path,{cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(data.error||'Unable to load school requests.');
   if(!Array.isArray(data.requests)||data.requests.some(row=>!row||typeof row!=='object'))throw Error('School requests could not be verified.');
   return data;
 };
 let pendingRefresh,photoLoadError=false,studentPending=0,guardianPending=0,photoPending=0,programPending=0,photoRequests=[];
 const categories=[
   ['student','adminStudentRequestCount','adminStudentRequestsShortcut'],
   ['guardian','adminGuardianRequestCount','adminGuardianRequestsShortcut'],
   ['photo','adminPhotoRequestCount','adminPhotoRequestsShortcut'],
   ['program','adminProgramRequestCount','adminProgramRequestsShortcut']
 ];
 const queueState=Object.fromEntries(categories.map(([key])=>[key,{status:'loading',rows:[]}]));
 const live=()=>isAdmin()&&!window.__attendigoVerifiedSession?.offline&&navigator.onLine!==false;
 const ageOf=rows=>{
   const times=rows.map(row=>row.createdAt?Date.parse(row.createdAt):NaN);
   if(times.some(time=>!Number.isFinite(time)||time>Date.now()))return 'Request age unavailable';
   const minutes=Math.floor((Date.now()-Math.min(...times))/60000);
   return 'Oldest shown: '+(minutes<1?'less than 1 min':minutes<60?minutes+' min':minutes<1440?Math.floor(minutes/60)+' hr':Math.floor(minutes/1440)+(minutes<2880?' day':' days'));
 };
 function markUnavailable(status){
   for(const state of Object.values(queueState))state.status=status;
   render();
 }
 function render(){
   const total=studentPending+guardianPending+photoPending+programPending;
   const states=Object.values(queueState).map(state=>state.status);
   const state=states.includes('offline')?'offline':states.includes('loading')?'loading':states.includes('error')?'error':'ready';
   const label=state==='offline'?'Offline':state==='loading'?'Loading…':'Unavailable';
   for(const [key,countId,shortcutId] of categories){
     const category=queueState[key],count=$(countId),note=$(shortcutId)?.querySelector('small');
     if(count)count.textContent=category.status==='ready'?String(category.rows.length):category.status==='offline'?'Offline':category.status==='loading'?'Loading…':'Unavailable';
     if(note)note.textContent='Reviewer: School Admin · '+(category.status==='ready'?(category.rows.length?ageOf(category.rows):'No pending requests shown'):category.status==='offline'?'Connect to check requests':category.status==='loading'?'Checking requests':'Refresh to retry');
   }
   for(const badge of [$('adminNotificationCount'),$('adminRequestsNavBadge')])if(badge){
     badge.hidden=state==='ready'&&total===0;
     badge.textContent=state==='ready'?String(total>99?'99+':total):'—';
     badge.setAttribute('aria-label',state==='ready'?total+' pending requests shown':label+' requests');
   }
   bell.setAttribute('aria-label',state==='ready'?total+' pending school approval requests shown':label+' school approval requests');
   bell.title=state==='ready'?total+' pending requests shown for School Admin review':label+' · Refresh the approval inbox';
   $('adminNotificationFoot').textContent=state==='ready'
     ?(total?total+' pending '+(total===1?'request':'requests')+' shown. Open a category to review.':'No pending requests in the loaded results.')+' Reviewer: School Admin.'
     :state==='offline'?'Offline. Connect to check pending requests; saved counts are not current.':state==='loading'?'Checking school approval requests…':'Some requests could not be verified. Refresh to retry; unavailable counts are withheld.';
   const metric=$('adminOverviewRequests');
   if(metric)metric.textContent=state==='ready'?String(total):label;
 }
 function refresh(){
   if(!isAdmin())return;
   if(!live()){markUnavailable('offline');return;}
   if(!pendingRefresh)pendingRefresh=loadRequests().finally(()=>{pendingRefresh=null;});
   return pendingRefresh;
 }
 async function loadRequests(){
   const trigger=$('adminNotificationRefresh');
   if(trigger)trigger.disabled=true;
   markUnavailable('loading');
   try{
     const [studentResult,guardianResult,photoResult,programResult]=await Promise.allSettled([
       api('/api/student-portal/requests'),api('/api/guardians/requests'),api('/api/photos/requests'),api('/api/special-programs/requests')
     ]);
     if(!isAdmin())return;
     if(!live()){markUnavailable('offline');return;}
     for(const [index,result] of [studentResult,guardianResult,photoResult,programResult].entries()){
       const key=categories[index][0];
       queueState[key].status=result.status==='fulfilled'?'ready':'error';
       queueState[key].rows=result.status==='fulfilled'?(key==='photo'?result.value.requests:result.value.requests.filter(r=>r.status==='PENDING')):[];
     }
     studentPending=queueState.student.rows.length;
     guardianPending=queueState.guardian.rows.length;
     programPending=queueState.program.rows.length;
     photoLoadError=photoResult.status==='rejected';
     photoRequests=queueState.photo.rows;
     photoPending=photoRequests.length;
     render();
   }finally{if(trigger)trigger.disabled=false;}
 }
 const close=()=>{panel.hidden=true;bell.setAttribute('aria-expanded','false');if(inboxHost)inboxHost.hidden=true;};
 bell.addEventListener('click',()=>{
   if(!isAdmin())return;
   panel.hidden=!panel.hidden;
   bell.setAttribute('aria-expanded',String(!panel.hidden));
   if(!panel.hidden)refresh();
 });
 $('adminNotificationRefresh')?.addEventListener('click',async()=>{
   await refresh();
   if(!reviewPanel.hidden)showPhotoList();
 });
 $('adminStudentRequestsShortcut')?.addEventListener('click',()=>{
   close();
   // Open the account tab inside the unified Students workspace.
   $('studentAccountsTab')?.click();
 });
 const reviewPanel=$('adminPhotoReview'),reviewList=$('adminPhotoReviewList');
 const escapeText=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
 const photoApi=async(path,options={},expectedStatus)=>{

   const response=await fetch(path,{...options,headers:{...(options.headers||{})},cache:'no-store'});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(result?.error||'Unable to review photo.');
   if(result?.ok!==true||result?.status!==expectedStatus)throw Error('Photo review response could not be verified. Refresh the inbox before trying again.');
   return result;
 };
 let previewUrl=null;
 const clearPreview=()=>{if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;}};
 const showPhotoList=()=>{
   clearPreview();
   reviewPanel.hidden=false;
   if(!live()||queueState.photo.status!=='ready'||photoLoadError){reviewList.textContent=!live()?'Offline. Connect to review photo requests.':'Could not verify photo requests. Refresh the inbox to try again.';return;}
   reviewList.innerHTML=photoRequests.length?photoRequests.map(request=>
     '<article class="admin-photo-request-row"><div><strong>'+escapeText(request.subjectName||request.subjectId)+'</strong><small>'+escapeText(request.subjectKind==='STAFF'?'Staff photo':'Student photo')+'</small></div>'+
     '<div class="admin-photo-actions"><button type="button" data-photo-preview="'+escapeText(request.requestId)+'">Preview</button><button type="button" data-photo-decision="APPROVED" data-photo-id="'+escapeText(request.requestId)+'">Approve</button><button type="button" data-photo-decision="REJECTED" data-photo-id="'+escapeText(request.requestId)+'">Reject</button></div></article>'
   ).join(''):'<p class="admin-notification-foot">No pending photo requests.</p>';
 };
 $('adminPhotoRequestsShortcut')?.addEventListener('click',async()=>{
   if(!isAdmin())return;
   openInbox();
   reviewPanel.hidden=false;
   reviewList.textContent='Loading photo requests…';
   reviewPanel.scrollIntoView({block:'nearest'});
   try{await refresh();if(!reviewPanel.hidden)showPhotoList();}catch(e){reviewList.textContent=e.message;reviewPanel.hidden=false;}
 });
 $('adminPhotoReviewClose')?.addEventListener('click',()=>{reviewPanel.hidden=true;clearPreview();});
 reviewList?.addEventListener('click',async event=>{
   const button=event.target.closest('button');if(!button||button.disabled)return;
   const id=button.dataset.photoPreview||button.dataset.photoId;
   if(!id||!photoRequests.some(r=>r.requestId===id))return;
   if(button.dataset.photoPreview){
     button.disabled=true;
     try{

       const response=await fetch('/api/photos/requests/'+encodeURIComponent(id)+'/preview',{cache:'no-store'});
       if(!response.ok)throw Error('Photo preview unavailable.');
       clearPreview();previewUrl=URL.createObjectURL(await response.blob());
       let img=reviewList.querySelector('.admin-photo-preview');
       if(!img){img=document.createElement('img');img.className='admin-photo-preview';img.alt='Submitted profile photo for review';button.closest('article').append(img);}
       img.src=previewUrl;
     }catch(e){await window.AppDialog.alert(e.message,{title:'Unable to preview photo'});}finally{button.disabled=false;}
     return;
   }
   const decision=button.dataset.photoDecision;
   if(!['APPROVED','REJECTED'].includes(decision))return;
   const actions=button.closest('article').querySelectorAll('button');if([...actions].some(b=>b.disabled))return;actions.forEach(b=>b.disabled=true);
   if(!await window.AppDialog.confirm((decision==='APPROVED'?'Approve':'Reject')+' this profile photo request?',{title:'Review profile photo',confirmText:decision==='APPROVED'?'Approve':'Reject',variant:decision==='REJECTED'?'danger':undefined})){actions.forEach(b=>b.disabled=false);return;}
   try{
     await photoApi('/api/photos/requests/'+encodeURIComponent(id)+'/review',{
       method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})
     },decision);
     photoRequests=photoRequests.filter(r=>r.requestId!==id);photoPending=photoRequests.length;queueState.photo.rows=photoRequests;
     render();showPhotoList();document.dispatchEvent(new CustomEvent('attendigo:requests-changed'));
   }catch(e){await window.AppDialog.alert(e.message,{title:'Unable to save photo review'});actions.forEach(b=>b.disabled=false);}
 });
 $('adminGuardianRequestsShortcut')?.addEventListener('click',()=>{
   close();
   if(window.AttendigoGuardian?.openApprovals)window.AttendigoGuardian.openApprovals();
   else $('guardianApprovalsNav')?.click();
 });
 document.addEventListener('pointerdown',event=>{
   if(!panel.hidden && !wrap.contains(event.target) && !(inboxHost && inboxHost.contains(event.target)))close();
 });
 document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!panel.hidden){close();bell.focus();}});
 document.addEventListener('attendigo:requests-changed',refresh);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
 window.addEventListener('attendigo:connectivity-restored',refresh);
 window.addEventListener('online',refresh);
 window.addEventListener('offline',()=>{if(isAdmin()){markUnavailable('offline');if(!reviewPanel.hidden)showPhotoList();}});
 const inboxHost=$('adminApprovalSidebarPanel');
 const closeInbox=()=>{
   panel.hidden=true;
   bell.setAttribute('aria-expanded','false');
   inboxHost?.setAttribute('hidden','');
 };
 const openInbox=()=>{
   if(!isAdmin()||!inboxHost||window.__attendigoVerifiedSession?.offline||!navigator.onLine)return;
   if(document.getElementById('dashboardView')?.hidden){
     document.querySelector('.nav-item[data-view="dashboard"]')?.click();
   }
   wrap.hidden=true; // keep the redundant header action hidden
   if(panel.parentNode!==inboxHost)inboxHost.append(panel);
   inboxHost.hidden=false;
   panel.hidden=false;
   bell.setAttribute('aria-expanded','true');
   refresh();
   inboxHost.scrollIntoView({block:'nearest',behavior:'smooth'});
 };
 document.addEventListener('attendigo:open-approval-inbox',openInbox);
 $('adminApprovalSidebarClose')?.addEventListener('click',closeInbox);
 const start=()=>{
   if(!isAdmin())return;
   // The approval inbox now belongs to the Requests & Approvals sidebar.
   // Keep the original secure review panel and polling, but do not display a second header icon.
   wrap.classList.add('admin-approval-sidebar-owned');
   wrap.hidden=true;
   if(inboxHost?.hidden!==false) {
     panel.hidden=true;
     bell.setAttribute('aria-expanded','false');
   }
   refresh();
   if(location.hash==='#photoApprovals')$('adminPhotoRequestsShortcut')?.click();
   window.setInterval(()=>{if(!document.hidden)refresh();},45000);
 };
 window.attendigoStaffIdentity.then(start);
})();
