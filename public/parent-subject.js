(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const ui={select:$('parentChildSelect'),date:$('subjectDate'),refresh:$('subjectRefresh'),
   gate:$('subjectGate'),items:$('subjectItems'),feedback:$('subjectFeedback')};
 if(!ui.items)return;
 const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','"':'&quot;',"'":'&#39;'}[c]));
 const t=raw=>{const m=/^(\d{2}):(\d{2})/.exec(raw||'');if(!m)return 'Time not available';
    const h=Number(m[1]);return (h%12||12)+':'+m[2]+' '+(h>=12?'PM':'AM');};
 const stamp=v=>{if(!v)return null;const d=new Date(v);return Number.isNaN(d.getTime())?null:d.toLocaleTimeString('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'});};
 const labels={PRESENT:'Present',LATE:'Late',ABSENT:'Absent',EXCUSED:'Excused',
   REVIEW:'Needs reconciliation',PENDING:'Awaiting teacher',UPCOMING:'Upcoming',
   IN_PROGRESS:'Not yet finalized',CANCELLED:'Cancelled'};
 const descriptions={
   PRESENT:'Confirmed by the subject teacher.',LATE:'Confirmed late attendance for this subject.',
   ABSENT:'Subject absence confirmed by the teacher.',EXCUSED:'Excused status confirmed by the teacher.',
   REVIEW:'QR and manual attendance disagree. The subject teacher must reconcile this.',
   PENDING:'No finalized subject attendance yet. This does not mean absent.',
   IN_PROGRESS:'Class may still be in progress. Unfinalized records are not absences.',
   UPCOMING:'Scheduled for this date. Attendance has not yet been recorded.',
   CANCELLED:'Class was cancelled or the school day was closed.'
 };
 async function api(path){
   const r=await fetch(path,{credentials:'same-origin',cache:'no-store'});
   if(r.status===401){location.replace('/portal-login.html');throw Error('Parent session expired.');}
   const result=await r.json().catch(()=>({}));
   if(!r.ok)throw Error(result.error||'Could not load subject attendance.');
   return result;
 }
 let selected='',request=0;
 function render(data){
   const first=data.gate?.arrival,leave=data.gate?.departure;
   ui.gate.innerHTML='<strong>School gate (separate from subjects)</strong>'+
      '<span>Entry: '+esc(stamp(first)||'No verified scan')+'</span>'+
      '<span>Exit: '+esc(stamp(leave)||'No verified scan')+'</span>';
   const subjects=data.subjects||[];
   ui.items.innerHTML=subjects.length?subjects.map(s=>{
      const state=labels[s.status]?s.status:'PENDING';
      const confirmation=s.finalized?'Finalized subject register':s.source?'Attendance entered; awaiting finalization':'No finalized class record';
      const catBadge=s.subjectCategory==='LEARNING_INTERVENTION'
        ?' <span class="subject-category-pill" data-category="LEARNING_INTERVENTION">Learning Intervention</span>'
        :s.subjectCategory==='GUIDANCE_PROGRAM'
        ?' <span class="subject-category-pill" data-category="GUIDANCE_PROGRAM">Guidance Program</span>':'';
      return '<article class="parent-subject-item" role="listitem"><div>'+
        '<h3>'+esc(s.subjectName)+catBadge+'</h3><p>'+esc(t(s.startTime))+' – '+esc(t(s.endTime))+
        ' · '+esc(s.periodName)+'</p><p>'+esc(descriptions[state])+'</p>'+
        '<p>'+esc(confirmation)+'</p></div>'+
        '<span class="parent-subject-status" data-state="'+esc(state)+'">'+esc(labels[state])+'</span></article>';
     }).join(''):'<p class="parent-note">No subject schedules were found for this child on the selected date. Check the school timetable or enrollment if this seems incorrect.</p>';
   const absences=subjects.filter(s=>s.finalized&&s.status==='ABSENT').length;
   ui.feedback.textContent=subjects.length+' scheduled subjects · '+absences+
     ' confirmed absent. Only finalized subject attendance is counted.';
 }
 async function refresh(){
   if(navigator.onLine===false||window.AttendigoInlineOffline?.isOfflineMode?.()){
     ui.feedback.textContent='Offline mode — live subject schedules refresh automatically when reconnected.';
     return;
   }
   selected=ui.select.value;
   const id=selected,date=ui.date.value,seq=++request;
   if(!id){ui.gate.textContent='';ui.items.textContent='Select an approved linked child above.';ui.feedback.textContent='';ui.refresh.disabled=true;return;}
   ui.refresh.disabled=true;ui.feedback.textContent='Loading verified subject attendance…';ui.items.textContent='';ui.gate.textContent='';
   try{
     const data=await api('/api/parent/children/'+encodeURIComponent(id)+'/subjects?date='+encodeURIComponent(date));
     if(seq===request&&id===ui.select.value&&date===ui.date.value)render(data);
   }catch(error){if(seq===request){ui.feedback.textContent=error.message;ui.items.textContent='Subject attendance is temporarily unavailable.';}}
   finally{if(seq===request)ui.refresh.disabled=false;}
 }
 function init(){
   ui.date.value=today();
   const hash=String(location.hash||'');
   if(hash.startsWith('#subjectAttendance?')){
     const date=new URLSearchParams(hash.slice('#subjectAttendance?'.length)).get('date');
     if(date&&/^20\d{2}-\d{2}-\d{2}$/.test(date))ui.date.value=date;
     $('subjectAttendance')?.scrollIntoView({block:'start'});
   }
   refresh();
 }
 ui.select.addEventListener('change',refresh);
 ui.select.addEventListener('attendigo:parent-child-loaded',refresh);
 ui.date.addEventListener('change',()=>{if(ui.date.value)refresh();});
 ui.refresh.addEventListener('click',()=>refresh());
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&navigator.onLine!==false&&!window.AttendigoInlineOffline?.isOfflineMode?.()&&ui.date.value===today())refresh();});
 setInterval(()=>{if(!document.hidden&&navigator.onLine!==false&&!window.AttendigoInlineOffline?.isOfflineMode?.()&&ui.date.value===today())refresh();},60000);
 init();
})();