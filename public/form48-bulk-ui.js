'use strict';
// School Admin-only bulk controls for Form 48. No test employee records are created here.
(() => {
 const $=id=>document.getElementById(id);
 const api=async(url,options={})=>{
  const response=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
  const json=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(json.error||'Unable to complete this action.');
  return json;
 };
 const init=user=>{
  if(user?.role!=='SCHOOL_ADMIN'||!$('form48BatchPanel'))return;
  const roster=$('form48Employee'),search=$('form48EmployeeSearch');
  const panel=$('form48BatchPanel'),host=$('form48BatchStaff');
  const filter=$('form48BatchSearch'),badge=$('form48BatchCount');
  const feedback=$('form48BatchStatus'),toggle=$('form48BatchToggle');
  const saveDefaults=$('form48SaveSchoolDefaults');
  const saveSignatories=$('form48SaveSignatories'),schoolSigners=$('form48SchoolSignatories');
  const signatoryStatus=$('form48SchoolSignatoriesStatus'),saveHead=$('schoolHeadSaveSignatory'),headStatus=$('schoolHeadSignatoryStatus');
  const signatoryKeys=['verifiedBy','verifiedPosition','approvedBy','approvedPosition'];
  const signatoryFields={
   verifiedBy:$('form48VerifiedBy'),verifiedPosition:$('form48VerifiedPosition'),
   approvedBy:$('form48ApprovedBy'),approvedPosition:$('form48ApprovedPosition')
  };
  const saySignatories=(message,error=false)=>{
   if(signatoryStatus){
    signatoryStatus.textContent=message;
    signatoryStatus.classList.toggle('is-error',error);
   }
  };
  const selected=new Set();
  let staff=[],defaults=null,busy=false;
  const card=$('form48ReportCard'),nav=$('form48WorkspaceNav');
  const output=$('form48PrintArea'),printButton=$('form48Print'),prepared=$('form48BatchPrintPrepared');
  const entry=$('form48BatchEntry'),leaveToggle=$('form48LeaveEntryToggle'),rosterSummary=$('form48RosterSummary');
  const toolbar=$('form48PreviewToolbar'),pageControls=$('form48PreviewPages'),previous=$('form48PreviewPrevious'),next=$('form48PreviewNext');
  let previewIndex=0,readiness=new Map();
  const batchPages=()=>Array.from(output.querySelectorAll('.form48-batch-sheet'));
  function showPreviewPage(index){
   const pages=batchPages();
   previewIndex=Math.max(0,Math.min(index,pages.length-1));
   if(pageControls)pageControls.hidden=output.hidden||pages.length<2;
   if(output.hidden){delete output.dataset.form48Paged;if(toolbar)toolbar.hidden=true;return;}
   output.dataset.form48Paged=String(pages.length>1);
   pages.forEach((page,i)=>page.dataset.form48Visible=String(i===previewIndex));
   if(pages.length&&pageControls){
    const name=pages[previewIndex].querySelector('.form48-employee')?.textContent||'Employee';
    $('form48PreviewPosition').textContent=(previewIndex+1)+' / '+pages.length+' · '+name;
    previous.disabled=previewIndex===0;next.disabled=previewIndex===pages.length-1;
   }
  }
  const refreshPreparedPrint=()=>{if(prepared)prepared.disabled=printButton.disabled||output.hidden||!output.querySelector('.form48-batch-sheet');};
  function updateCount(){
   badge.textContent=selected.size+' selected';
   if(rosterSummary&&card.dataset.form48Tab==='reports')rosterSummary.textContent=staff.length+' personnel · '+selected.size+' selected'+(readiness.size?' · '+readiness.size+' checked':'');
  }
  function clearReadiness(){
   readiness.clear();
   host.querySelectorAll('.form48-person-status').forEach(status=>{status.dataset.status='unchecked';status.textContent='Not checked';});
   updateCount();
  }
  function invalidateBatch(){
   if(!batchPages().length)return;
   printButton.disabled=true;output.hidden=true;output.replaceChildren();
   if(toolbar)toolbar.hidden=true;
   clearReadiness();refreshPreparedPrint();
  }
  function setLeaveEntry(open){
   if(entry)entry.hidden=!open;
   if(leaveToggle){leaveToggle.setAttribute('aria-expanded',String(open));leaveToggle.textContent=open?'Close form':'+ Record leave';}
  }
  const say=(message,error=false)=>{feedback.textContent=message;feedback.classList.toggle('is-error',error);};
  async function refreshLeaves(){
   const month=$('form48Month').value,records=$('form48LeaveRecords');
   if(!/^\d{4}-\d{2}$/.test(month))return;
   records.textContent='Loading approved leave records…';
   try{
    const {leaves}=await api('/api/staff-attendance/admin/form48/leaves?'+new URLSearchParams({month}));
    records.replaceChildren();
    if(!leaves?.length){records.textContent='No approved leave records found for this month.';return;}
    for(const leave of leaves){
     const row=document.createElement('div'),text=document.createElement('span'),button=document.createElement('button');
     row.className='form48-leave-record';
     text.textContent=leave.displayName+' · '+leave.leaveType.replaceAll('_',' ')+
      ' · '+leave.startDate+' to '+leave.endDate+' · Ref: '+leave.approvalReference;
     button.className='outline-button';button.type='button';button.textContent='Correct / revoke';
     button.addEventListener('click',async()=>{
      if(busy)return;
      const reason=await window.AppDialog.prompt('Reason for correcting this approved leave record (required):','',{title:'Correct recorded leave',label:'Correction reason',required:true,inputType:'textarea',validate:value=>value.trim().length>=5||'Enter at least five characters.',confirmText:'Continue'});
      if(reason===null)return;
      if(reason.trim().length<5){say('Enter a correction reason of at least five characters.',true);return;}
      if(!await window.AppDialog.confirm('Revoke this recorded leave range? Verified DTR punches will remain unchanged.',{title:'Revoke recorded leave',confirmText:'Revoke',variant:'danger'}))return;
      if(busy)return;
      busy=true;button.disabled=true;
      try{
       await api('/api/staff-attendance/admin/form48/leaves/'+encodeURIComponent(leave.leaveId)+'/revoke',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason:reason.trim()})
       });
       say('Leave record revoked with audit trail. Generate a new DTR preview to see the correction.');
       $('form48Print').disabled=true;$('form48PrintArea').hidden=true;
       await refreshLeaves();
      }catch(err){say(err.message,true);}
      finally{busy=false;button.disabled=false;}
     });
     row.append(text,button);records.append(row);
    }
   }catch(err){records.textContent='Unable to load approved leave records: '+err.message;}
  }
  $('form48RefreshLeaves').addEventListener('click',refreshLeaves);
  $('form48Month').addEventListener('change',()=>{clearReadiness();invalidateBatch();draw();if(!panel.hidden&&(!nav||card.dataset.form48Tab==='leave'))refreshLeaves();});
  const visible=()=>staff.filter(s=>String(s.displayName+' '+s.role).toLowerCase().includes(filter.value.trim().toLowerCase()));
  const draw=()=>{
   const rows=visible();
   host.replaceChildren();
   const chunk=document.createDocumentFragment();
   for(const employee of rows){
    const label=document.createElement('label'),check=document.createElement('input'),name=document.createElement('span');
    check.type='checkbox';check.value=employee.userId;check.checked=selected.has(employee.userId);
    check.addEventListener('change',()=>{
     if(check.checked)selected.add(employee.userId);else selected.delete(employee.userId);
     invalidateBatch();updateCount();
    });
    const title=document.createElement('strong'),role=document.createElement('small');
    title.textContent=employee.displayName;role.textContent=employee.role.replaceAll('_',' ');
    name.className='form48-person-label';name.append(title,role);
    label.append(check,name);
    if(card.dataset.form48Tab==='reports'){
     const status=document.createElement('small'),value=readiness.get(employee.userId);
     status.className='form48-person-status';status.dataset.status=value||'unchecked';
     status.textContent=value==='review'?'Review':value==='ready'?'Ready':'Not checked';label.append(status);
    }
    chunk.append(label);
   }
   host.append(chunk);updateCount();
  };
  function filterEmployeeOptions(){
   const q=search.value.trim().toLowerCase(),old=roster.value;
   roster.replaceChildren(new Option('Select a staff member',''));
   const matches=staff.filter(s=>String(s.displayName+' '+s.role).toLowerCase().includes(q));
   const chosen=staff.find(s=>s.userId===old);
   if(chosen&&!matches.some(s=>s.userId===chosen.userId))matches.unshift(chosen);
   for(const s of matches)roster.add(new Option(s.displayName+' · '+s.role.replaceAll('_',' '),s.userId));
   roster.value=old||'';
  }
  function onStaff(rows){
   staff=rows.filter(s=>s.userId&&s.displayName);
   filterEmployeeOptions();draw();
  }
  document.addEventListener('attendigo:form48-staff-loaded',e=>onStaff(e.detail.staff||[]));
  if(Array.isArray(window.attendigoForm48Staff))onStaff(window.attendigoForm48Staff);
  search.addEventListener('input',()=>{filterEmployeeOptions();if(card.dataset.form48Tab==='reports'){filter.value=search.value;draw();}});
  filter.addEventListener('input',draw);
  const setBatchOpen=open=>{
   panel.hidden=!open;
   toggle.setAttribute('aria-expanded',String(open));
   toggle.textContent=open?'Hide bulk selection':'Bulk DTR reports';
  };
  toggle.addEventListener('click',()=>{
   setBatchOpen(panel.hidden);
   if(!panel.hidden)search.focus();
  });
  // Presentation only: retain the original forms, API calls and authorization.
  let selectionMode='';
  const settingsNav=$('form48SettingsNav'),settingsHint=$('form48SettingsHint');
  const settingsCopy={
   school:'School-wide schedule. Set approved hours once; personnel inherit these defaults.',
   employee:'Choose an employee only when their authorized work schedule differs from the school defaults. Changes apply across months.',
   verifier:'Set the DTR verifying officer once. The school head is managed in School Identity.'
  };
  const switchSettings=section=>{
   if(!settingsNav||!Object.hasOwn(settingsCopy,section))return;
   card.dataset.form48Setting=section;
   settingsNav.querySelectorAll('[data-form48-setting]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.form48Setting===section)));
   if(settingsHint)settingsHint.textContent=settingsCopy[section];
   if(section==='school'){$('form48DailyInsights').open=true;$('smartAttendanceHours').open=true;}
   if(section==='employee'){$('form48AdvancedSettings').open=true;$('form48ScheduleDetails').open=true;}
   if(section==='verifier'&&schoolSigners)schoolSigners.open=true;
  };
  const switchTab=tab=>{
   if(!nav||busy||!['reports','review','leave','config'].includes(tab))return;
   if(tab==='reports'||tab==='leave'){
    if(selectionMode&&selectionMode!==tab){
     selected.clear();$('form48LeaveCertified').checked=false;invalidateBatch();
    }
    selectionMode=tab;
    setBatchOpen(true);
    panel.querySelector('.form48-batch-heading h4').textContent=tab==='leave'?'Approved leave register':'Bulk DTR reports';
    if(leaveToggle)leaveToggle.hidden=tab!=='leave';
    setLeaveEntry(tab!=='leave');
    if(tab==='reports')filter.value=search.value;else {filter.value='';if(rosterSummary)rosterSummary.textContent='Previously authorized leave only.';}
    panel.setAttribute('aria-label',tab==='leave'?'Approved leave documentation':'Bulk DTR reports');
   }
   card.dataset.form48Tab=tab;
   if(settingsNav)settingsNav.hidden=tab!=='config';
   if(settingsHint)settingsHint.hidden=tab!=='config';
   if(tab==='config')switchSettings('school');
   $('form48FilterForm').querySelector('button[type=submit]').textContent=tab==='review'?'Load monthly review':'Preview individual';
   if(tab==='reports'||tab==='leave')draw();
   nav.querySelectorAll('[data-form48-tab]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.form48Tab===tab)));
   if(tab==='leave'){say('');refreshLeaves();}
   else if(tab==='reports'){say(output.hidden?'Select up to 25 personnel per batch.':'Preview ready. Review draft reports before printing.');}
   else {
    const advanced=$('form48AdvancedSettings'),daily=$('form48DailyInsights'),schoolHours=$('smartAttendanceHours');
    advanced.open=tab==='review';daily.open=true;
    if(schoolHours)schoolHours.open=tab==='config';
    $('form48AdvancedTitle').textContent=tab==='config'?'Employee work schedule':'Monthly attendance review';
    $('form48AdvancedHint').textContent=tab==='config'?'Individual exception to school defaults':'Select employee and month; preview to load review items';
    say('');
   }
  };
  if(nav){
   nav.hidden=false;
   nav.addEventListener('click',event=>{const button=event.target.closest('button[data-form48-tab]');if(button)switchTab(button.dataset.form48Tab);});
   settingsNav?.addEventListener('click',event=>{const button=event.target.closest('button[data-form48-setting]');if(button&&!busy)switchSettings(button.dataset.form48Setting);});
   $('form48OpenHours')?.addEventListener('click',()=>{switchTab('config');switchSettings('school');},true);
   $('form48ReviewOpen')?.addEventListener('click',()=>switchTab('review'),true);
   prepared?.addEventListener('click',()=>{refreshPreparedPrint();if(!prepared.disabled)printButton.click();});
   leaveToggle?.addEventListener('click',()=>{setLeaveEntry(entry.hidden);if(!entry.hidden)filter.focus();});
   previous?.addEventListener('click',()=>showPreviewPage(previewIndex-1));
   next?.addEventListener('click',()=>showPreviewPage(previewIndex+1));
   const printObserver=new MutationObserver(records=>{refreshPreparedPrint();showPreviewPage(records.some(record=>record.type==='childList')?0:previewIndex);if(output.hidden||!batchPages().length)clearReadiness();printButton.textContent=batchPages().length?'Print batch / PDF':'Print / Save PDF';});
   printObserver.observe(output,{childList:true,attributes:true,attributeFilter:['hidden']});
   printObserver.observe(printButton,{attributes:true,attributeFilter:['disabled']});
   switchTab('reports');
   refreshPreparedPrint();
  }
  $('form48BatchSelectVisible').addEventListener('click',()=>{
   const rows=visible();
   if(rows.length+selected.size>50){say('Filter the directory to select up to 50 employees per leave batch.',true);return;}
   for(const s of rows)selected.add(s.userId);
   invalidateBatch();draw();
  });
  $('form48BatchClear').addEventListener('click',()=>{selected.clear();invalidateBatch();draw();});
  async function fetchDefaults(){
   try{
    const result=await api('/api/staff-attendance/admin/form48/defaults');
    defaults=result.defaults;saveDefaults.disabled=false;
    for(const key of signatoryKeys)signatoryFields[key].value=defaults[key]||'';
    if(saveSignatories)saveSignatories.disabled=false;
    if(saveHead)saveHead.disabled=false;
    if(headStatus)headStatus.textContent=defaults.approvedBy&&defaults.approvedPosition?'School head configured.':'Enter the school head name and designation.';
    saySignatories(defaults.verifiedBy&&defaults.verifiedPosition?'DTR verifier configured.':'Enter the DTR verifier name and designation.');
   }catch(err){
    if(saveSignatories)saveSignatories.disabled=true;
    if(saveHead)saveHead.disabled=true;
    if(headStatus)headStatus.textContent=err.message;
    saySignatories('Unable to load school signatories: '+err.message,true);
    say('School defaults unavailable: '+err.message,true);
   }
  }
  fetchDefaults();
  document.addEventListener('attendigo:form48-defaults-saved',()=>{if(!busy)void fetchDefaults();});
  schoolSigners?.addEventListener('input',event=>{
   if(Object.values(signatoryFields).includes(event.target))
    saySignatories('Unsaved changes. Save to apply to all staff and months.');
  });
  async function savePair(kind){
   if(busy||!defaults)return;
   const isHead=kind==='head',keys=isHead?['approvedBy','approvedPosition']:['verifiedBy','verifiedPosition'];
   const control=isHead?saveHead:saveSignatories;
   const sayPair=(message,error=false)=>{if(isHead&&headStatus){headStatus.textContent=message;headStatus.classList.toggle('is-error',error);}else saySignatories(message,error);};
   const payload={revision:defaults.revision};
   for(const key of keys)payload[key]=signatoryFields[key].value.trim();
   if(keys.some(key=>!payload[key]||payload[key].length>120)){sayPair('Enter the name and designation.',true);return;}
   busy=true;control.disabled=true;
   try{
    const result=await api('/api/staff-attendance/admin/form48/signatories/'+kind,{
     method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
    });
    defaults={...defaults,...payload,revision:result.revision};
    sayPair(isHead?'School head saved.':'DTR verifier saved.');
    document.dispatchEvent(new CustomEvent('attendigo:form48-signatories-saved'));
   }catch(err){sayPair('Nothing saved: '+err.message+'. Reload if settings changed elsewhere.',true);}
   finally{busy=false;control.disabled=false;}
  }
  $('schoolHeadSignatoryCard')?.addEventListener('input',()=>{if(headStatus)headStatus.textContent='Unsaved school head changes.';});
  saveSignatories?.addEventListener('click',()=>void savePair('verifier'));
  saveHead?.addEventListener('click',()=>void savePair('head'));
  const hoursFor=group=>Object.fromEntries([...document.querySelectorAll('[data-form48-hour="'+group+'"]')]
   .map(input=>[input.dataset.slot,input.value]));
  saveDefaults.addEventListener('click',async()=>{
   if(busy||!defaults)return;
   const settings=$('form48ReportSettings');
   if(!roster.value||settings?.hidden){say('Select an employee and load work hours before setting school defaults.',true);return;}
   const details={
    revision:defaults.revision,workdays:[...settings.querySelectorAll('[data-form48-day]:checked')].map(x=>Number(x.value)),
    regularHours:hoursFor('regular'),saturdayHours:hoursFor('saturday'),
    verifiedBy:defaults.verifiedBy||'',verifiedPosition:defaults.verifiedPosition||'',
    approvedBy:defaults.approvedBy||'',approvedPosition:defaults.approvedPosition||''
   };
   if(!await window.AppDialog.confirm('Apply these prescribed work hours as SCHOOL DEFAULTS? Employee work schedules and school-wide signatories remain unchanged.',{title:'Save school default hours',confirmText:'Save defaults'}))return;
   if(busy)return;
   busy=true;saveDefaults.disabled=true;
   try{
    const result=await api('/api/staff-attendance/admin/form48/defaults',{
     method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(details)
    });
    defaults={...details,revision:result.revision};
    say('School working hours saved as defaults. Employee-specific schedules remain unchanged.');
   }catch(err){say(err.message,true);await fetchDefaults();}
   finally{busy=false;saveDefaults.disabled=false;}
  });
  $('form48BatchRecordLeave').addEventListener('click',async()=>{
   if(busy)return;
   const ids=[...selected];
   const type=$('form48LeaveType').value,start=$('form48LeaveStart').value,
    end=$('form48LeaveEnd').value,ref=$('form48LeaveReference').value.trim();
   if(ids.length<1||ids.length>50){say('Choose between 1 and 50 employees.',true);return;}
   if(!start||!end||start>end||ref.length<3){say('Enter valid approved start/end dates and a documented approval reference.',true);return;}
   if(!$('form48LeaveCertified').checked){say('Confirm these dates are already approved and documented.',true);return;}
   const entries=ids.map(staffUserId=>({staffUserId,leaveType:type,startDate:start,endDate:end,approvalReference:ref}));
   if(!await window.AppDialog.confirm('Record '+ids.length+' already-approved '+type.toLowerCase()+' leave period(s)? This is an audited record update, not a new approval.',{title:'Record approved leave periods',confirmText:'Record leave'}))return;
   if(busy)return;
   busy=true;$('form48BatchRecordLeave').disabled=true;
   try{
    const result=await api('/api/staff-attendance/admin/form48/leaves/batch',{
     method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({entries})
    });
    say(result.recorded+' approved leave period(s) recorded. The date ranges automatically cover overlapping report months.');
    $('form48LeaveCertified').checked=false;
    await refreshLeaves();
    $('form48Print').disabled=true;
    $('form48PrintArea').hidden=true;
   }catch(err){say(err.message,true);}
   finally{busy=false;$('form48BatchRecordLeave').disabled=false;}
  });
  let building=false,recheck=false;
  function refreshBatch({detail}){
   if(detail&&(!selected.has(detail.staffId)||detail.date?.slice(0,7)!==$('form48Month').value))return;
   if(building){recheck=true;return;}
   if(output.hidden||!batchPages().length)return;
   invalidateBatch();
   if(busy){say('Gate evidence changed. Preview the selected DTRs again before printing.');return;}
   $('form48BatchPrint').click();
  }
  document.addEventListener('attendigo:gate-review-saved',refreshBatch);
  document.addEventListener('attendigo:form48-check-pending',refreshBatch);
  $('form48BatchPrint').addEventListener('click',async()=>{
   if(busy)return;
   const ids=[...selected],month=$('form48Month').value;
   if(!month||ids.length<1||ids.length>25){say('Select a report month and 1 to 25 employees for each batch preview.',true);return;}
   const renderer=window.attendigoForm48RenderCopy;
   if(typeof renderer!=='function'){say('Report renderer not available; reload this page.',true);return;}
   busy=true;building=true;recheck=false;$('form48BatchPrint').disabled=true;
   invalidateBatch();
   const pages=[],problems=[],checked=new Map();
   try{
    for(const [index,id] of ids.entries()){
     say('Generating '+(index+1)+' of '+ids.length+' reports…');
     const query=new URLSearchParams({staffUserId:id,month});
     const [data,analysis]=await Promise.all([
      api('/api/staff-attendance/admin/form48?'+query),
      api('/api/staff-attendance/admin/form48/analysis?'+query)
     ]);
     const needsReview=analysis.summary?.hasUnreviewed||!analysis.summary?.configured||analysis.summary?.tardyMinutes===null;
     if(needsReview)problems.push(data.displayName);
     checked.set(id,needsReview?'review':'ready');
     pages.push('<div class="form48-batch-sheet"><div class="form48-sheets">'+
      renderer(data,analysis,"Office's")+renderer(data,analysis,"Employee's")+'</div></div>');
    }
    if(month!==$('form48Month').value||ids.length!==selected.size||ids.some(id=>!selected.has(id))){say('Selection changed. Generate a fresh batch preview.');return;}
    if(recheck)return;
    readiness=checked;draw();
    const area=$('form48PrintArea');
    area.innerHTML=pages.join('')+'<p class="form48-preview-note">Batch prepared from verified DTR punches. Draft reports require verification and authorized signatures.</p>';
    area.dataset.copyView='both';
    $('form48SummaryStrip').hidden=true;
    const toolbar=$('form48PreviewToolbar');
    if(toolbar){toolbar.hidden=false;toolbar.querySelectorAll('button[data-form48-copy]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.form48Copy==='both')));}
    area.hidden=false;$('form48Print').disabled=false;showPreviewPage(0);refreshPreparedPrint();
    say('Prepared '+pages.length+' employee DTRs (office + employee copies). '+
     problems.length+' need schedule or attendance review. Use Print batch / Save PDF after reviewing.');
   }catch(err){say('Batch preview not completed: '+err.message,true);}
   finally{
    busy=false;building=false;$('form48BatchPrint').disabled=false;
    if(recheck&&month===$('form48Month').value&&ids.length===selected.size&&ids.every(id=>selected.has(id)))
     $('form48BatchPrint').click();
   }
  });
 };
 window.attendigoStaffIdentity?.then(init).catch(()=>{});
})();
