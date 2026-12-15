'use strict';
// Compact School Admin daily review. No attendance/OB edits and no biometric claims.
(() => {
 const $=id=>document.getElementById(id);
 const api=async(url,options={})=>{
  const response=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(result.error||'Unable to load attendance.');
  return result;
 };
 function todayManila(){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
   timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'
  }).formatToParts(new Date()).map(part=>[part.type,part.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
 }
 const reasonCopy={
  GATE_HISTORY_AMBIGUOUS:['Gate sequence needs verification','Check the original entry and exit sequence; never invent a missing scan.'],
  OB_INTERVAL_AMBIGUOUS:['Approved OB interval needs time review','Check the approved start and end dates with the authorizing officer. Crossing midnight alone is not an error.'],
  OB_RETURN_AFTER_APPROVED_END_REVIEW:['Return after the approved OB end','Check the actual return and the approved OB schedule; no overtime is inferred.'],
  POST_OB_RETURN_MOVEMENT_REVIEW:['Movements after a late OB return','Review the later scans against the authorized work schedule.'],
  DUPLICATE_SLOT_CANDIDATES:['More than one scan matches a DTR slot','Review the original scans before verifying a time.'],
  AMBIGUOUS_SCHEDULE_SLOT:['AM/PM slot is ambiguous','Check the prescribed hours and scan evidence.'],
  OUTSIDE_SCHEDULE_WINDOW:['Scan outside the normal schedule window','Compare the gate time with the employee’s authorized schedule.'],
  CALENDAR_EXCEPTION_REQUIRES_REVIEW:['School calendar exception','Check the authorized duty schedule.'],
  CONFLICTING_DTR_MEMORANDA:['Conflicting staff schedules','School Admin should verify which principal memorandum applies on this date.'],
  SCHEDULE_UNAVAILABLE:['Working hours not configured','Open Configuration → School defaults or Employee overrides.'],
  NOT_SCHEDULED_WORKDAY:['Outside regular workdays','Check special-duty authorization if applicable.'],
  OB_BOUNDARY_GATE_MOVEMENT:['Gate scan overlaps approved OB','Keep OB movements separate from ordinary DTR punches.'],
  OB_COVERAGE_REQUIRES_REVIEW:['Approved OB is not a DTR punch','Verify duty completion separately when required.']
 };
 function init(user){
  if(user?.role!=='SCHOOL_ADMIN'||!$('smartAttendanceOverview'))return;
  const date=$('smartAttendanceDate'),refresh=$('smartAttendanceRefresh');
  const status=$('smartAttendanceStatus'),items=$('smartAttendanceItems');
  const other=$('smartAttendanceOther'),otherItems=$('smartAttendanceOtherItems');
  const hoursDetails=$('smartAttendanceHours'),hoursLabel=$('smartAttendanceHoursSummary');
  const hoursFeedback=$('smartHoursFeedback'),save=$('smartHoursSave');
  const preset=$('smartHoursPreset'),insights=$('form48DailyInsights');
  const workdaysControl=$('smartHoursWorkdays'),workdaysLabel=$('smartHoursWorkdaysLabel');
  const fields=['smartHoursAmIn','smartHoursAmOut','smartHoursPmIn','smartHoursPmOut'].map($);
  const satFields=['smartHoursSatAmIn','smartHoursSatAmOut','smartHoursSatPmIn','smartHoursSatPmOut'].map($);
  const customDays=[0,1,2,3,4,5,6].map(value=>({value,control:$('smartHoursDay'+value)}));
  const customDaysPanel=$('smartHoursCustomDays'),saturdayPanel=$('smartHoursSaturday');
  const reviewJump=$('smartAttendanceReviewJump');
  const filter=$('smartAttendanceStatusFilter');
  let latest, pendingRead;
  const presets={'6-3':['06:00','11:00','12:00','15:00'],
   '7-4':['07:00','12:00','13:00','16:00'],
   '8-5':['08:00','12:00','13:00','17:00']};
  $('form48OpenHours')?.addEventListener('click',()=>{
   if(insights)insights.open=true;
   if(hoursDetails)hoursDetails.open=true;
   hoursDetails?.scrollIntoView?.({behavior:'smooth',block:'start'});
  });
  let revision=0,defaults=null,busy=false,customSchedule=false;
  const say=(message,error=false)=>{
   status.textContent=message;status.classList.toggle('is-error',error);
  };
  const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&
   Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
   new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  date.value=todayManila();date.max=todayManila();
  const completionSteps={
   PENDING_HEAD:['Awaiting Department Head recommendation','Department Head → OB Reviews → recommend or return the submitted completion.'],
   PENDING_PRINCIPAL:['Awaiting Principal verification','Principal → OB approvals → verify or return the submitted completion.'],
   VERIFIED:['Completion verified','No further OB completion approval is needed.'],
   REJECTED:['Completion returned / rejected','Employee → Official Business → correct and resubmit the completion with supporting evidence.']
  };
  const obStep=status=>completionSteps[status]||['Completion not submitted','Employee → Official Business → submit actual completion when the authorized duty has ended.'];
  function row(item,selectedDate){
   const el=document.createElement('div'),main=document.createElement('div');
   const name=document.createElement('strong'),description=document.createElement('p');
   const side=document.createElement('div'),count=document.createElement('small');
   el.className='smart-attendance-person';
   el.setAttribute?.('data-review-status',item.status);
   el.tabIndex=-1;
   name.textContent=item.name;
   description.textContent=item.message;
   count.textContent=String(item.gateCount)+' gate scans · '+String(item.dtrCount)+'/4 official times'+(item.documentedCount?' · '+item.documentedCount+' documented':'');
   main.append(name,description);side.append(count);
   for(const observation of item.offlineObservations||[]){
    const link=document.createElement('a');
    link.href='/portal.html?view=offlineScanReviews&observation='+encodeURIComponent(observation.eventId);
    link.className='outline-button';link.textContent='Review offline capture';
    const reason=document.createElement('p');reason.textContent=observation.reason;
    main.append(reason,link);
   }
   const informational=new Set(['SLOT_ALREADY_VERIFIED','OB_BOUNDARY_GATE_MOVEMENT','OB_COVERAGE_REQUIRES_REVIEW']);
   const reasons=Array.isArray(item.review)?item.review.filter(code=>!informational.has(code)):[];
   if(reasons.length){
    const detail=document.createElement('div');detail.className='smart-attendance-reasons';
    for(const code of reasons){
     const copy=reasonCopy[code]||['Attendance evidence needs review','Open scan evidence for the selected date.'];
     const heading=document.createElement('strong'),help=document.createElement('p');
     heading.textContent=copy[0];help.textContent=copy[1];
     detail.append(heading);
     if(code==='OB_INTERVAL_AMBIGUOUS'){
      for(const interval of item.crossDayObIntervals||[]){
       const period=document.createElement('p');period.className='smart-attendance-period';
       period.textContent=interval.startLocal&&interval.endLocal
        ?'Approved OB: '+interval.startLocal+' → '+interval.endLocal
        :'Approved OB portion on '+selectedDate+': '+(interval.start||'—')+' – '+(interval.end||'—');
       detail.append(period);
      }
     }
     detail.append(help);
    }
    main.append(detail);
   }
   const followUps=Array.isArray(item.obFollowUp)?item.obFollowUp:[];
   if(followUps.length){
    const panel=document.createElement('details'),summary=document.createElement('summary');
    panel.className='smart-ob-followup';
    summary.textContent='OB follow-up ('+followUps.length+') · Review completion status';
    panel.append(summary);
    for(const ob of followUps){
     const entry=document.createElement('div'),period=document.createElement('strong'),state=document.createElement('p'),next=document.createElement('p');
     entry.className='smart-ob-followup-item';
     period.textContent=(ob.startLocal||'Approved start')+' → '+(ob.endLocal||'Approved end');
     const step=obStep(ob.completionStatus);
     state.textContent=step[0]+(ob.crossDay?' · Cross-date authorization':'');
     next.textContent=step[1];
     entry.append(period,state,next);
     panel.append(entry);
    }
    const note=document.createElement('p');
    note.textContent='Valid overnight coverage is not a gate conflict. Completion decisions remain with the authorized reviewer.';
    panel.append(note);
    if(String(item.staffUserId)===String(user.userId)){
     const own=document.createElement('button');own.type='button';own.className='outline-button';own.textContent='Open my OB requests';
     own.addEventListener('click',()=>{$('myGateAttendanceNav')?.click();document.querySelector?.('.staff-ob-panel')?.scrollIntoView?.({block:'start'});});
     panel.append(own);
    }else if(followUps.some(x=>x.completionStatus!=='VERIFIED')){
     const referral=document.createElement('button');referral.type='button';referral.className='outline-button';referral.textContent='Copy OB review referral';
     const text=document.createElement('textarea');text.readOnly=true;text.hidden=true;
     text.setAttribute?.('aria-label','OB review referral');
     text.value='OB follow-up: '+item.name+' · '+selectedDate+'\n'+followUps.filter(x=>x.completionStatus!=='VERIFIED').map(x=>(x.startLocal||'')+' → '+(x.endLocal||'')+'\n'+obStep(x.completionStatus).join(' — ')).join('\n\n');
     referral.addEventListener('click',async()=>{
      try{if(!navigator.clipboard?.writeText)throw Error('Clipboard unavailable');await navigator.clipboard.writeText(text.value);referral.textContent='Referral copied';}
      catch{ text.hidden=false;text.focus?.();text.select?.();referral.textContent='Select and copy referral';}
     });
     panel.append(referral,text);
    }
    const recheck=document.createElement('button');recheck.type='button';recheck.className='outline-button';recheck.textContent='Recheck after review';
    recheck.addEventListener('click',()=>{if(selectedDate===date.value)void load();else say('Select the original date and refresh.');});
    panel.append(recheck);main.append(panel);
   }
   if(item.status==='review'||item.status==='pending'){
    const open=document.createElement('button');
    open.type='button';open.className='outline-button';open.textContent=item.status==='review'?'Review scan evidence':'View DTR verification options';
    open.addEventListener('click',()=>{
     if(selectedDate!==date.value){say('The selected date changed. Refresh the attendance overview first.',true);return;}
     const person=$('form48Employee'),month=$('form48Month'),search=$('form48EmployeeSearch');
     if(search?.value){search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));}
     if(!person||!month||![...person.options].some(option=>option.value===item.staffUserId)){
      say('Employee list is loading. Choose the employee below to review the DTR.',true);return;
     }
     month.value=selectedDate.slice(0,7);
     person.value=item.staffUserId;
     month.dispatchEvent(new Event('change',{bubbles:true}));
     person.dispatchEvent(new Event('change',{bubbles:true}));
     const gateDetails=$('form48GateIntelligence'),day=$('form48GateReviewDate');
     if(gateDetails)gateDetails.open=true;
     if(day){day.value=selectedDate;day.dispatchEvent(new Event('change',{bubbles:true}));}
     $('form48GateReviewButton')?.click();
     gateDetails?.scrollIntoView?.({behavior:'smooth',block:'start'});
    });
    side.append(open);
    for(const scan of item.openReviews||[]){
     const review=document.createElement('button');
     review.type='button';review.className='primary-button';review.textContent='Review '+scan.time+' movement';
     review.addEventListener('click',()=>window.AttendigoGateReviews?.open(scan.id));
     side.append(review);
    }
   }
   el.append(main,side);return el;
  }
  function display(data){
   if(data.safeToApply!==false)throw Error('Unexpected data: attendance review stopped.');
   $('smartAttendanceScans').textContent=String(data.verifiedGateEvents||0);
   $('smartAttendanceReviewCount').textContent=String(data.reviewCount||0);
   if(reviewJump)reviewJump.disabled=!data.reviewCount;
   $('smartAttendancePendingCount').textContent=String(data.pendingCount||0);
   items.replaceChildren();otherItems.replaceChildren();
   const rows=Array.isArray(data.items)?data.items:[];
   const pendingOnly=filter?.value==='PENDING';
   const urgent=pendingOnly ? rows.filter(x=>x.status==='pending')
    : rows.filter(x=>x.status==='review').concat(rows.filter(x=>x.status==='pending'));
   const notes=pendingOnly ? [] : rows.filter(x=>x.status==='info');
   if(urgent.length){
    let shown=0;
    const more=document.createElement('button');
    more.type='button';more.className='outline-button';
    function showNext(){
     if(more.parentNode)more.remove();
     const batch=urgent.slice(shown,shown+50);
     batch.forEach(x=>items.append(row(x,data.date)));
     shown+=batch.length;
     if(shown<urgent.length){
      more.textContent='Show '+Math.min(50,urgent.length-shown)+' more records';
      items.append(more);
     }
    }
    more.addEventListener('click',showNext);
    showNext();
   }else{
    const empty=document.createElement('p');
    empty.className='smart-attendance-all-clear';
    empty.textContent=pendingOnly ? 'No personnel records with missing times for this date.' : 'No urgent scan exceptions found in the recorded evidence for this date.';
    items.append(empty);
   }
   other.hidden=!notes.length;
   notes.forEach(x=>otherItems.append(row(x,data.date)));
   if(!data.schoolHoursConfigured){
    say('Checked '+data.date+'. School default schedule is incomplete; staff-specific schedules still apply.');
   }else{
    say('Checked '+data.date+'. Review only the outstanding items.');
   }
  }
  function live() {
   const state=window.AttendigoConnectivity?.getState?.();
   return navigator.onLine && !window.__attendigoVerifiedSession?.offline && (state?.lastCheckedAt==null || state.online);
  }
  function readOverview(selected) {
   if(pendingRead?.date===selected)return pendingRead.request;
   const flight={date:selected};
   flight.request=api('/api/staff-attendance/admin/smart-overview?'+new URLSearchParams({date:selected}))
    .finally(()=>{if(pendingRead===flight)pendingRead=null;});
   pendingRead=flight;
   return flight.request;
  }
  async function load(){
   if(!live())return;
   if(!validDate(date.value)||date.value>todayManila()){
    say('Choose a valid school date up to today.',true);return;
   }
   const token=++revision,selected=date.value;
   refresh.disabled=true;say('Checking verified attendance scans and existing DTR records…');
   try{
    const data=await readOverview(selected);
    if(token!==revision||selected!==date.value)return;
    latest=data;
    display(data);
    const dashboardDtr = $('adminDtrPendingCount');
    if (live() && data.date === todayManila() && dashboardDtr) {
     if (!Number.isSafeInteger(data.pendingCount) || !Number.isSafeInteger(data.scannedStaff)) {
      dashboardDtr.textContent = 'Unavailable';
     } else if (!data.scannedStaff) {
      dashboardDtr.textContent = 'No staff scans';
     } else {
      dashboardDtr.textContent = String(data.pendingCount);
     }
    }
   }catch(err){
    if(token!==revision)return;
    items.replaceChildren();other.hidden=true;latest=null;
    if (live() && selected===todayManila() && $('adminDtrPendingCount')) $('adminDtrPendingCount').textContent='Unavailable';
    say(err.message||'Unable to load attendance overview.',true);
   }finally{if(token===revision)refresh.disabled=false;}
  }
  const keys=['AM_IN','AM_OUT','PM_IN','PM_OUT'];
  function readHours(group=fields,fallback={}){
   return Object.fromEntries(keys.map((key,i)=>[key,group[i]?.value??fallback[key]??'']));
  }
  const mins=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value||'')
   ?Number(value.slice(0,2))*60+Number(value.slice(3)):null;
  function completeHours(group=fields,fallback={}){
   const values=Object.values(readHours(group,fallback)).map(mins);
   return values.every(Number.isInteger)&&values[0]<values[1]&&
    values[1]<=values[2]&&values[2]<values[3];
  }
  const savedDays=()=>Array.isArray(defaults?.workdays)?defaults.workdays:[];
  const selectedDays=()=>{
   if(!workdaysControl)return savedDays();
   if(workdaysControl.value==='weekdays')return [1,2,3,4,5];
   if(workdaysControl.value==='custom')return customDays.every(x=>x.control)?customDays.filter(x=>x.control.checked).map(x=>x.value):savedDays();
   return [];
  };
  const isWeekdays=days=>days.length===5&&[1,2,3,4,5].every(day=>days.includes(day));
  const selectedSaturday=()=>selectedDays().includes(6);
  const regularRequired=()=>selectedDays().some(day=>day!==6);
  function scheduleLabel(){
   if(!savedDays().length)return completeHours()?'Hours saved · choose workdays':'Choose workdays & hours';
   if(!completeHours())return 'Regular hours needed';
   if(savedDays().includes(6)){const h=defaults?.saturdayHours||{},v=['AM_IN','AM_OUT','PM_IN','PM_OUT'].map(k=>mins(h[k]));if(!v.every(Number.isInteger)||!(v[0]<v[1]&&v[1]<=v[2]&&v[2]<v[3]))return 'Saturday hours needed';}
   return customSchedule?'Custom days · hours set':'Set for Monday–Friday';
  }
  function updateSave(){
   const locked=busy||!defaults;
   fields.forEach(field=>{field.disabled=locked;});
   satFields.forEach(field=>{if(field)field.disabled=locked||!selectedSaturday();});
   if(preset)preset.disabled=locked;
   if(workdaysControl)workdaysControl.disabled=locked;
   customDays.forEach(({control})=>{if(control)control.disabled=locked;});
   if(customDaysPanel)customDaysPanel.hidden=workdaysControl?.value!=='custom';
   if(saturdayPanel)saturdayPanel.hidden=!selectedSaturday();
   save.disabled=locked||!selectedDays().length||(regularRequired()&&!completeHours())||
    (selectedSaturday()&&!completeHours(satFields,defaults?.saturdayHours||{}));
  }
  async function loadDefaults(){
   defaults=null;updateSave();
   hoursFeedback.textContent='Loading existing school hours…';
   try{
    const result=await api('/api/staff-attendance/admin/form48/defaults');
    defaults=result.defaults;
    const workdays=Array.isArray(defaults.workdays)?defaults.workdays:[];
    customSchedule=workdays.length!==5||![1,2,3,4,5].every(day=>workdays.includes(day));
    const r=defaults.regularHours||{};
    ['AM_IN','AM_OUT','PM_IN','PM_OUT'].forEach((slot,i)=>{
     fields[i].value=r[slot]||'';
    });
    if(preset){
     preset.value=Object.entries(presets).find(([,times])=>times.every((t,i)=>fields[i].value===t))?.[0]||
       (completeHours()?'custom':'');
    }
    if(workdaysLabel)workdaysLabel.hidden=false;
    if(workdaysControl)workdaysControl.value=workdays.length?(isWeekdays(workdays)?'weekdays':'custom'):'';
    customDays.forEach(({value,control})=>{if(control)control.checked=workdays.includes(value);});
    keys.forEach((key,i)=>{if(satFields[i])satFields[i].value=defaults.saturdayHours?.[key]||'';});
    hoursLabel.textContent=scheduleLabel();
    hoursFeedback.textContent=customSchedule
     ?(completeHours()
       ?'Custom working days are saved. Edit them here only if the approved school schedule changes.'
       :'Your school uses custom working days. Complete the authorized hours here.')
     :completeHours()
      ?'These hours apply by default to staff without a separate saved schedule.'
      :'Enter the four official Monday–Friday times, then save once for the school.';
    if(!workdays.length)hoursFeedback.textContent='Regular hours may already be saved, but no school workdays are configured. Select the approved workdays before saving.';
    else if(hoursLabel.textContent==='Saturday hours needed')hoursFeedback.textContent='Regular hours are saved. Complete Saturday hours below.';
    updateSave();
   }catch(err){
    defaults=null;save.disabled=true;
    hoursFeedback.textContent='Could not load school settings: '+err.message;
   }
  }
  save.addEventListener('click',async()=>{
   if(busy||!defaults||!selectedDays().length||(regularRequired()&&!completeHours())||
      (selectedSaturday()&&!completeHours(satFields,defaults.saturdayHours||{})))return;
   busy=true;updateSave();
   if(!await window.AppDialog.confirm('Save the selected approved school workdays and hours? Employee-specific schedules and recorded DTR punches will remain unchanged.',{title:'Save school working hours',confirmText:'Save hours'})){busy=false;updateSave();return;}hoursFeedback.textContent='Saving school working hours…';
   try{
    const current=defaults,submittedDays=selectedDays(),submittedHours=regularRequired()?readHours():current.regularHours||{};
    const submittedSaturday=selectedSaturday()?readHours(satFields,current.saturdayHours||{}):current.saturdayHours||{};
    const result=await api('/api/staff-attendance/admin/form48/defaults',{
     method:'PUT',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({...current,revision:current.revision,
      regularHours:submittedHours,saturdayHours:submittedSaturday,workdays:submittedDays})
    });
    defaults={...current,regularHours:submittedHours,saturdayHours:submittedSaturday,workdays:submittedDays,revision:result.revision};
    customSchedule=submittedDays.length!==5||![1,2,3,4,5].every(day=>submittedDays.includes(day));
    if(workdaysLabel)workdaysLabel.hidden=false;
    hoursLabel.textContent=scheduleLabel();
    hoursFeedback.textContent='Approved working days and Saturday hours saved. Employee-specific schedules and attendance punches were preserved.';
    if(typeof CustomEvent!=='undefined')document.dispatchEvent?.(new CustomEvent('attendigo:form48-defaults-saved'));
    await load();
   }catch(err){
    hoursFeedback.textContent='Nothing was saved: '+err.message;
    await loadDefaults();
   }finally{busy=false;updateSave();}
  });
  preset?.addEventListener('change',()=>{
   const hours=presets[preset.value];
   if(hours)hours.forEach((time,i)=>{fields[i].value=time;});
   updateSave();
   hoursFeedback.textContent=hours
    ?'Preset selected. Check all four times, then Save to confirm your school policy.'
    :'Enter the school-approved hours before saving.';
  });
  fields.forEach(field=>{
   const changed=()=>{
    if(preset)
     preset.value=Object.entries(presets).find(([,times])=>times.every((t,i)=>fields[i].value===t))?.[0]||'custom';
    updateSave();
   };
   field.addEventListener('input',changed);field.addEventListener('change',changed);
  });
  document.addEventListener('attendigo:dashboard-refresh',event=>{if(!$('dashboardView')?.hidden)event.detail.tasks.push(load());});
  workdaysControl?.addEventListener('change',updateSave);
  customDays.forEach(({control})=>control?.addEventListener('change',updateSave));
  satFields.forEach(field=>{field?.addEventListener('input',updateSave);field?.addEventListener('change',updateSave);});
  reviewJump?.addEventListener('click',()=>{
   const row=items.querySelector?.('[data-review-status="review"]');
   if(row){row.focus?.({preventScroll:true});row.scrollIntoView?.({behavior:'smooth',block:'nearest'});}
  });
  document.addEventListener('attendigo:form48-signatories-saved',()=>{if(!busy)void loadDefaults();});
  document.addEventListener('attendigo:dtr-verified',load);
  document.addEventListener('attendigo:requests-changed',()=>{if(insights?.open)void load();});
  insights?.addEventListener('toggle',()=>{if(insights.open)void load();});
  function readDeepLink(){
   if (!filter) return;
   const pending = new URLSearchParams(location.search).get('dtr')==='PENDING';
   filter.value=pending?'PENDING':'';
   if (pending && insights) {
    insights.open=true;
    date.value=todayManila();
    if (latest?.date===date.value) display(latest);
    else void load();
   }
  }
  filter?.addEventListener('change',()=>{if(latest?.date===date.value)display(latest);});
  document.addEventListener('attendigo:dtr-overview-open',readDeepLink);
  document.addEventListener('attendigo:dashboard-refresh',event=>{
   if (!$('dashboardView')?.hidden && date.value===todayManila()) event.detail?.tasks?.push(load());
  });
  window.addEventListener('attendigo:connectivity-restored',()=>{if(date.value===todayManila())void load();});
  refresh.addEventListener('click',load);
  date.addEventListener('change',load);
  readDeepLink();
  loadDefaults();load();
 }
 window.attendigoStaffIdentity?.then(init).catch(()=>{});
})();
