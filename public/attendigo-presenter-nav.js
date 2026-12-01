/* Attendigo lunch duty navigation: display only the server-confirmed presenter duty.
   This script does not grant QR privileges and does not touch attendance or DTR. */
(() => {
 'use strict';
 const link=document.getElementById('teacherLunchQrNav');
 const group=document.getElementById('assignedDutiesNavGroup');
 if(!link||!group)return;
 let sequence=0;
 function display(assigned){
   const visible=assigned===true;
   const wasHidden=group.hidden;
   link.dataset.presenterAuthorized=String(visible);
   link.hidden=!visible;
   group.hidden=!visible;
   // Expand when a newly verified duty first appears, but preserve manual
   // section collapse on subsequent background or page visibility checks.
   if(visible&&wasHidden){
     const toggle=group.querySelector('.nav-group-toggle');
     const submenu=group.querySelector('.nav-submenu');
     if(toggle)toggle.setAttribute('aria-expanded','true');
     if(submenu)submenu.hidden=false;
   }
 }
 async function assignedForSlot(slot){
   const response=await fetch('/api/staff-attendance/lunch/presenter?slot='+encodeURIComponent(slot),{
     method:'GET',credentials:'same-origin',cache:'no-store'
   });
   if(!response.ok)throw Error('Presenter assignment unavailable');
   const result=await response.json();
   return result?.isCurrentPresenter===true;
 }
 async function assignedFromOfflineSnapshot(){
   try{
     const ctx=window.AttendigoInlineOffline?.getContext?.();
     let lunch=ctx?.snapshot?.data?.lunchQr||null;
     if(!lunch&&window.AttendigoOfflineAuthorizationStore?.authorize&&window.AttendigoOfflineSnapshots?.read){
       const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
       if(claims&&claims.role==='TEACHER'){
         const snap=await window.AttendigoOfflineSnapshots.read(claims);
         lunch=snap?.data?.lunchQr||null;
       }
     }
     if(!lunch||lunch.enabled===false)return false;
     const assignments=lunch.presenterAssignments||{};
     const grants=lunch.offlineGrants||{};
     return Boolean(assignments.AM_OUT||assignments.PM_IN||grants.AM_OUT?.payload||grants.PM_IN?.payload);
   }catch{return false;}
 }
 let initialized=false;
 function init(user){
   if(user?.role!=='TEACHER'||initialized)return;
   initialized=true;
   display(false);
   async function refresh(){
     const current=++sequence;
     if(document.hidden)return;
     const offlineMode=(typeof navigator!=='undefined'&&navigator.onLine===false)||window.AttendigoInlineOffline?.isOfflineMode?.()===true;
     if(!offlineMode){
       // The two lunch slots are independently assigned. An assigned teacher
       // must remain able to open their duty even if only one slot is assigned.
       const results=await Promise.allSettled([
         assignedForSlot('AM_OUT'),assignedForSlot('PM_IN')
       ]);
       if(current!==sequence)return;
       if(results.some(r=>r.status==='fulfilled')){
         display(results.some(result=>result.status==='fulfilled'&&result.value===true));
         return;
       }
     }
     const offlineAssigned=await assignedFromOfflineSnapshot();
     if(current!==sequence)return;
     display(offlineAssigned);
   }
   void refresh();
   window.addEventListener('pageshow',()=>{void refresh();});
   document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
   document.addEventListener('attendigo:requests-changed',()=>{void refresh();});
   window.addEventListener('attendigo:native-offline-ready',()=>{void refresh();});
   window.addEventListener('attendigo:offline-snapshot-updated',()=>{void refresh();});
   window.addEventListener('attendigo:connectivity-change',()=>{void refresh();});
 }
 window.attendigoStaffIdentity?.then(init).catch(()=>{});
 window.addEventListener('attendigo:native-offline-ready',ev=>{
   if(ev?.detail?.user)init(ev.detail.user);
 });
})();
