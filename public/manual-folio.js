window.attendigoStaffIdentity.then(user => {
 'use strict';
 const host=document.getElementById('manualFolio');
 if(!host)return;

 if(user.role!=='TEACHER')return;
 const scope=[user.schoolId||'school',user.userId||user.id||'teacher'].join(':');
 const el=id=>document.getElementById(id);
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const dateToday=(now=Date.now())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
 const normalizeGrade=v=>String(v??'').trim().toLowerCase().replace(/^grade\s*/i,'');
 const normalizeSection=v=>String(v??'').trim().toLowerCase().replace(/[\s._-]+/g,'');
 const isOnlineNow=()=>window.AttendigoConnectivity?window.AttendigoConnectivity.isOnline():navigator.onLine!==false;
 const state={periods:[],students:[],period:null,date:dateToday(),marks:{},synced:{},notes:'',tab:'sheet',rosterView:'grouped',selected:new Set(),busy:false,finalized:false,noteItems:[],editingNoteId:null,historyPage:0,historyTotal:0,historyRows:[],notesLoadedFor:null,qrMarks:{},snapshot:null,offlineClaims:null,offlineClockOffsetMs:null};
 try { if(localStorage.getItem('attendigo.attendance.roster.view')==='alphabetical')state.rosterView='alphabetical'; } catch {}
 const layoutPicker=el('mfLayout');
 const layoutKey='attendigo.attendance.layout.v1:'+scope;
 try {
   const saved=localStorage.getItem(layoutKey);
   if([...layoutPicker.options].some(option=>option.value===saved))layoutPicker.value=saved;
 } catch {}
 host.dataset.layout=layoutPicker.value;
 layoutPicker.addEventListener('change',()=>{
   host.dataset.layout=layoutPicker.value;
   try { localStorage.setItem(layoutKey,layoutPicker.value); } catch {}
   renderRows();
 });
 const statuses=['PRESENT','LATE','ABSENT','EXCUSED'],symbols={PRESENT:'✓',LATE:'◷',ABSENT:'✕',EXCUSED:'!'},names={PRESENT:'Present',LATE:'Late',ABSENT:'Absent',EXCUSED:'Excused'};
 async function api(path,options={}) {
   const r=await fetch(path,{...options,headers:{...(options.body?{'Content-Type':'application/json'}:{})},cache:'no-store'});
   if(!r.ok){const v=await r.json().catch(()=>({}));throw Error(v.error||'Request failed ('+r.status+')');}
   return r.json();
 }
 const key=()=>['attendigo.manual.v1',scope,state.period?.periodId||'none',state.date].join(':');
 try{for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k&&(k.startsWith('attendigo.manual.roster.v1:')||k.startsWith('attendigo.manual.v1:')))localStorage.removeItem(k);}}catch{}
 const draftStore=()=>window.sessionStorage;
 function draftSave(){if(!state.period)return;try{draftStore().setItem(key(),JSON.stringify({marks:state.marks,notes:state.notes,updatedAt:new Date().toISOString()}));setSyncPill('local','Saved on device','A local draft exists. Choose Save Attendance to confirm it in school records.');}catch{setSyncPill('review','Save unavailable','This browser could not retain the attendance draft. Check device storage.');}}
 function draftLoad(){let raw={};try{raw=JSON.parse(draftStore().getItem(key())||'{}')}catch{}state.marks=raw.marks||{};state.notes=raw.notes||'';}
 function periodRosterEntry(){
   if(!state.period)return {found:false,learners:[],meta:null};
   const teacher=state.snapshot?.data?.teacher;
   if(teacher&&window.AttendigoOfflineLifecycle?.findRosterEntry){
     const entry=window.AttendigoOfflineLifecycle.findRosterEntry(teacher,state.period.gradeLevel,state.period.section);
     if(entry.found)return entry;
   }
   const pGrade=normalizeGrade(state.period.gradeLevel);
   const pSec=normalizeSection(state.period.section);
   const matched=state.students.filter(s=>s.active!==false&&normalizeGrade(s.gradeLevel)===pGrade&&(!pSec||normalizeSection(s.section)===pSec));
   return {found:state.students.length>0||isOnlineNow(),learners:matched,meta:null};
 }
 const roster=()=>{
   if(!state.period)return [];
   const pGrade=normalizeGrade(state.period.gradeLevel);
   const pSec=normalizeSection(state.period.section);
   const fromState=state.students.filter(s=>s.active!==false&&normalizeGrade(s.gradeLevel)===pGrade&&(!pSec||normalizeSection(s.section)===pSec));
   const list=fromState.length?fromState:periodRosterEntry().learners;
   return window.AttendigoRoster.sortLearners(list,state.rosterView==='grouped');
 };
 // Accepted QR presence fills unmarked cells only, preserving manual corrections.
 const effectiveMark=id=>state.marks[id]?.status||state.qrMarks[id]?.status||null;
 const counts=()=>{const out={TOTAL:roster().length,PRESENT:0,LATE:0,ABSENT:0,EXCUSED:0,UNMARKED:0};roster().forEach(s=>{const st=effectiveMark(s.studentId);if(out[st]!==undefined)out[st]++;else out.UNMARKED++});return out};
 const selected=(id)=>state.selected.has(id);
 function notice(message,error=false){
   el('mfFeedback').textContent=message;
   el('mfFeedback').dataset.error=String(error);
 }
 function setSyncPill(tone,label,description){
   const pill=el('mfSyncPill'),detail=el('mfSyncExplanation');
   if(pill){pill.dataset.state=tone;pill.textContent=label;}
   if(detail)detail.textContent=description;
 }
 function renderStats(){
   const c=counts();
   el('mfSummaryCoverage').textContent=c.TOTAL
     ? (c.TOTAL-c.UNMARKED)+' of '+c.TOTAL+' learners marked'
     : 'No learners to summarize';
   el('mfStats').innerHTML=c.TOTAL ? [...statuses,'UNMARKED'].map(status=>`<li data-mark="${status}">
     <span>${names[status]||'Unmarked'}</span><span class="register-chart-track" aria-hidden="true"><span style="width:${c[status]/c.TOTAL*100}%"></span></span>
     <strong>${c[status]}</strong></li>`).join('') : '';
   const sex=window.AttendigoRoster.counts(roster());
   if(el('mfSexSummary'))el('mfSexSummary').textContent='Male '+sex.MALE+' · Female '+sex.FEMALE+(sex.UNSPECIFIED?' · Not set '+sex.UNSPECIFIED:'')+' · Total '+sex.TOTAL;
 }
 function visibleLearners(){
   const query=el('mfLearnerSearch').value.trim().toLocaleLowerCase('en-PH');
   const filter=el('mfMarkFilter').value;
   return roster().filter(learner=>{
     const status=effectiveMark(learner.studentId)||'UNMARKED';
     return (!filter||filter===status)&&
       (!query||String(learner.fullName??'').toLocaleLowerCase('en-PH').includes(query)||String(learner.studentId).toLocaleLowerCase('en-PH').includes(query));
   });
 }
 function renderRows(){
   const ordered=window.AttendigoRoster.numberLearners(roster(),state.rosterView==='grouped');
   const visibleIds=new Set(visibleLearners().map(learner=>learner.studentId));
   const shown=ordered.filter(({learner})=>visibleIds.has(learner.studentId));
   el('mfSelectAll').checked=shown.length>0&&shown.every(({learner})=>selected(learner.studentId));
   el('mfSelectAll').indeterminate=shown.some(({learner})=>selected(learner.studentId))&&!el('mfSelectAll').checked;
   el('mfSelectAll').disabled=state.finalized||shown.length===0;
   el('mfSelectedCount').textContent=state.selected.size+' selected in this class';
   let previousSex=null;
   const entryInfo=ordered.length?null:periodRosterEntry();
   const emptyCopy=ordered.length ? 'No learners match these filters.'
     : !state.period ? 'Select an assigned class to view enrolled learners.'
     : entryInfo?.meta?.genuinelyEmpty===true ? 'No learners are currently enrolled in this class section.'
     : !isOnlineNow()&&(!entryInfo?.found||(state.snapshot?.data?.teacher?.rosterMeta&&entryInfo?.meta?.provisioned!==true))
       ? 'Class roster has not finished caching for offline use. Reconnect to download the class roster.'
       : 'No students in this selected class.';
   const locked=state.finalized?'disabled':'';
   el('mfRows').innerHTML=shown.length?shown.map(({learner,number,sex})=>{
     const id=learner.studentId;
     const heading=state.rosterView==='grouped'&&sex!==previousSex
       ? '<h4 class="register-group-heading">'+esc(window.AttendigoRoster.sexLabels[sex])+'</h4>' : '';
     previousSex=sex;
     const status=effectiveMark(id)||'';
     const qrDefault=state.qrMarks[id]?.status;
     const unmarked=qrDefault ? 'Use accepted QR mark' : 'Unmarked';
     const options=[['',unmarked],...statuses.map(key=>[key,names[key]])];
     const rollControls=host.dataset.layout==='roll' ? `<div class="roll-marks" role="group" aria-label="Attendance for ${esc(learner.fullName)}">${options.map(([value,label])=>{
       const pressed=status===value;
       return `<button type="button" data-roll-mark="${value}" aria-pressed="${pressed}" ${locked}>${esc(label)}</button>`;
     }).join('')}</div>` : '';
     return heading+`<article class="register-learner" data-mark="${esc(status)}">
       <div class="register-learner-head">
        <input type="checkbox" data-select="${esc(id)}" ${selected(id)?'checked':''} ${locked} aria-label="Select ${esc(learner.fullName)}">
        <div class="register-learner-name"><strong>${number}. ${esc(learner.fullName)}</strong><small>${esc(id)}</small></div>
        <button class="manual-note-btn" type="button" data-note="${esc(id)}" data-has-note="${Boolean(state.marks[id]?.note)}" ${locked} aria-label="Note for ${esc(learner.fullName)}" title="Student note"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4Z"/></svg></button>
       </div>
       <select data-mark-learner="${esc(id)}" aria-label="Attendance for ${esc(learner.fullName)}" ${locked}>${options.map(([value,label])=>`<option value="${value}"${value===status?' selected':''}>${label}</option>`).join('')}</select>${rollControls}
     </article>`;
   }).join(''):'<p class="manual-empty">'+esc(emptyCopy)+'</p>';
 }
 function renderDetails(){
   const c=counts(),marked=c.TOTAL-c.UNMARKED;
   const fill=c.TOTAL?Math.round(marked/c.TOTAL*100):0;
   el('mfDetails').innerHTML=`<div class="manual-detail-grid">
   <div class="manual-detail-card"><h4>Daily summary</h4><p><strong>${c.TOTAL}</strong> learners · ${fill}% marked</p>
   <div class="manual-bar" role="img" aria-label="Attendance summary">
   <span style="width:${c.PRESENT/Math.max(1,c.TOTAL)*100}%;background:#22ba70"></span>
   <span style="width:${c.LATE/Math.max(1,c.TOTAL)*100}%;background:#ffad3d"></span>
   <span style="width:${c.ABSENT/Math.max(1,c.TOTAL)*100}%;background:#f34c5e"></span>
   <span style="width:${c.EXCUSED/Math.max(1,c.TOTAL)*100}%;background:#8557e9"></span></div>
   <p>✓ Present: ${c.PRESENT} · ◷ Late: ${c.LATE}</p><p>✕ Absent: ${c.ABSENT} · ! Excused: ${c.EXCUSED}</p><p>Unmarked: ${c.UNMARKED}</p></div>
   <div class="manual-detail-card"><h4>Attendance totals</h4><p><strong>${c.PRESENT+c.LATE}</strong> present / on time or late</p><p><strong>${c.TOTAL?Math.round((c.PRESENT+c.LATE)/c.TOTAL*100):0}%</strong> participation</p><p>Accepted QR time-ins fill unmarked learners; manual corrections remain separate.</p></div>
   <div class="manual-detail-card"><h4>Class details</h4><p>${esc(state.period?.gradeLevel||'—')} · ${esc(state.period?.section||'—')}</p><p>${esc(state.period?.subjectName||'Class attendance')}</p><p>${esc(state.period?.startTime||'')}–${esc(state.period?.endTime||'')}</p></div>
   <div class="manual-detail-card"><h4>Legend</h4><p>✓ Present — attended on time</p><p>◷ Late — arrived after start</p><p>✕ Absent — did not attend</p><p>! Excused — officially excused</p></div>
   </div>`;
   if(document.activeElement!==el('mfTeacherNotes'))el('mfTeacherNotes').value=state.notes;
 }
 function renderTab(){
   document.querySelectorAll('[data-mf-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.mfTab===state.tab)));
   const isHistory=state.tab==='history';
   const isRecord=state.tab==='record';
   const isNotes=state.tab==='notes';
   const isSheet=state.tab==='sheet';
   el('mfBook').hidden=isHistory;
   el('mfBook').classList.toggle('summary-mode',!isSheet&&!isRecord);
   el('mfHistoryPanel').hidden=!isHistory;
   el('mfSheet').hidden=!isSheet;
   el('mfRight').hidden=isRecord||isSheet;
   el('mfRecord').hidden=!isRecord;
   el('mfTeacherNotesWrap').hidden=!isNotes;
   el('mfNotesList').hidden=!isNotes;
   el('mfShowArchived').closest('.manual-notes-filter').hidden=!isNotes;
   el('mfDetails').hidden=isNotes;
   if(isRecord)renderRecord();
   if(isNotes)renderNotes();
   if(isHistory&&state.period&&state.historyLoadedFor!==state.period.periodId)loadHistory(0);
 }

 function renderNotes(){
   const showArchived=el('mfShowArchived').checked;
   const list=state.noteItems.filter(n=>showArchived||!n.archivedAt);
   el('mfSaveNote').textContent=state.editingNoteId?'Update note':'Save dated note';
   el('mfNotesList').innerHTML=list.length?list.map(n=>`<article class="manual-notes-item ${n.archivedAt?'is-archived':''}">
     <div class="manual-notes-meta"><strong>${esc(n.date)}</strong><span>${n.archivedAt?'Archived':'Saved'} · updated ${esc(new Date(n.updatedAt).toLocaleDateString('en-PH'))}</span></div>
     <p>${esc(n.body)}</p><div class="manual-quick">
     <button type="button" class="manual-btn" data-edit-note="${esc(n.noteId)}">Edit</button>
     <button type="button" class="manual-btn" data-archive-note="${esc(n.noteId)}">${n.archivedAt?'Restore':'Archive'}</button>
     <button type="button" class="manual-btn" data-delete-note="${esc(n.noteId)}">Delete</button>
     </div></article>`).join(''):'<p class="manual-empty">No saved notes yet. Save a dated note to retain it across visits.</p>';
 }
 async function loadNotes(){
   if(!state.period||!navigator.onLine)return;
   const periodId=state.period.periodId,date=state.date;
   try{
     const data=await api('/api/manual-attendance/notes?'+new URLSearchParams({periodId,date}));
     if(state.period?.periodId!==periodId)return;
     state.noteItems=data.notes||[];
     renderNotes();
   }catch(error){notice('Notes could not load: '+error.message,true);}
 }
 async function importOlderDeviceNotes(){
   if(!state.period)return notice('Select a class before importing notes.',true);
   if(!navigator.onLine)return notice('Connect to the internet before importing older device notes.',true);
   const prefix=['attendigo.manual.v1',scope,state.period.periodId].join(':')+':';
   const drafts=[];
   try{
     for(let i=0;i<sessionStorage.length;i++){
       const k=sessionStorage.key(i);
       if(!k||!k.startsWith(prefix))continue;
       const date=k.slice(prefix.length);
       if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
       const doc=JSON.parse(sessionStorage.getItem(k)||'{}');
       if(typeof doc.notes==='string'&&doc.notes.trim())drafts.push({date,body:doc.notes.trim()});
     }
   }catch(e){return notice('Could not read previous device notes: '+e.message,true)}
   const missing=drafts.filter(d=>!state.noteItems.some(n=>n.date===d.date&&n.body===d.body));
   if(!missing.length)return notice('No unsaved older notes found on this device.');
   if(!await window.AppDialog.confirm('Import '+missing.length+' older device note(s) to school records?',{title:'Import device notes',confirmText:'Import'}))return;
   el('mfImportNotes').disabled=true;
   let saved=0;let failure='';
   try{
     for(const d of missing){
       try{await api('/api/manual-attendance/notes',{method:'POST',body:JSON.stringify({periodId:state.period.periodId,date:d.date,body:d.body})});saved++}
       catch(e){failure=e.message;break}
     }
     await loadNotes();
     notice('Imported '+saved+' older device note(s).'+(failure?' Remaining notes were not imported: '+failure:''));
   }finally{el('mfImportNotes').disabled=false}
 }
 async function saveNote(){
   if(!state.period)return notice('Select a class before saving a note.',true);
   if(!state.notes.trim())return notice('Write a note before saving.',true);
   if(!navigator.onLine){draftSave();return notice('Offline note stored locally; save it to the server when connected.',true)}
   const editing=state.editingNoteId,oldText=state.notes,oldDate=state.date;
   el('mfSaveNote').disabled=true;
   try{
     if(editing)await api('/api/manual-attendance/notes/'+encodeURIComponent(editing),{method:'PATCH',body:JSON.stringify({action:'edit',body:oldText})});
     else await api('/api/manual-attendance/notes',{method:'POST',body:JSON.stringify({periodId:state.period.periodId,date:state.date,body:oldText})});
     state.editingNoteId=null;state.notes='';draftSave();el('mfTeacherNotes').value='';
     await loadNotes();notice('Dated note saved to school records.');
   }catch(error){notice('Note was not saved: '+error.message,true)}
   finally{el('mfSaveNote').disabled=false}
 }
 async function noteAction(id,action){
   const entry=state.noteItems.find(n=>n.noteId===id);
   if(!entry)return;
   if(action==='edit'){state.editingNoteId=id;state.notes=entry.body;el('mfTeacherNotes').value=entry.body;el('mfTeacherNotes').focus();renderNotes();notice('Editing note from '+entry.date+'. Select Update note to save changes.');return}
   if(action==='delete'&&!await window.AppDialog.confirm('Permanently delete the note dated '+entry.date+'? This cannot be undone.',{title:'Delete attendance note',confirmText:'Delete',variant:'danger'}))return;
   try{
     await api('/api/manual-attendance/notes/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({action})});
     await loadNotes();notice('Note '+(action==='delete'?'deleted':action==='archive'?'archived':'restored')+'.');
   }catch(error){notice('Could not update note: '+error.message,true)}
 }
 function renderHistory(){
   const totalPages=Math.max(1,Math.ceil(state.historyTotal/10));
   el('mfHistoryPages').textContent='Page '+(state.historyPage+1)+' of '+totalPages;
   el('mfHistoryPrev').disabled=state.historyPage<=0;
   el('mfHistoryNext').disabled=state.historyPage>=totalPages-1;
   el('mfManualHistoryRows').innerHTML=state.historyRows.length?state.historyRows.map((m,i)=>`<article class="manual-history-entry">
     <div><strong>${esc(m.fullName)}</strong><small>${esc(m.studentId)} · ${esc(m.date)}</small></div>
     <span class="manual-status" data-active="true" data-status="${esc(m.status)}" aria-label="${esc(names[m.status]||m.status)}">${esc(names[m.status]||m.status)}</span>
     ${m.note?'<p>'+esc(m.note)+'</p>':''}
   </article>`).join(''):'<p class="manual-empty">No synced manual attendance history for this class yet.</p>';
 }
 async function loadHistory(page){
   if(!state.period||!navigator.onLine)return;
   const pid=state.period.periodId,day=state.date;
   state.historyLoadedFor=pid;
   try{
     const data=await api('/api/manual-attendance/history?'+new URLSearchParams({periodId:pid,date:day,page}));
     if(state.period?.periodId!==pid)return;
     state.historyPage=data.page;state.historyRows=data.records||[];state.historyTotal=data.total||0;renderHistory();
   }catch(error){state.historyLoadedFor=null;notice('History could not load: '+error.message,true)}
 }
 let historyFlipBusy=false;
 async function historyFlip(direction){
   const pages=Math.max(1,Math.ceil(state.historyTotal/10));
   const target=state.historyPage+direction;
   if(historyFlipBusy||target<0||target>=pages)return;
   const pane=el('mfManualHistoryRows');
   historyFlipBusy=true;
   const leaf=document.createElement('div');
   leaf.className='manual-turn-leaf '+(direction>0?'forward':'backward');
   leaf.setAttribute('aria-hidden','true');
   leaf.innerHTML=pane.innerHTML;
   leaf.querySelectorAll('button,input').forEach(node=>{node.disabled=true;node.tabIndex=-1});
   pane.appendChild(leaf);
   el('mfHistoryPrev').disabled=true;el('mfHistoryNext').disabled=true;
   const duration=window.matchMedia('(prefers-reduced-motion: reduce)').matches?10:260;
   try{
     await new Promise(resolve=>setTimeout(resolve,Math.round(duration*.52)));
     await loadHistory(target);
     await new Promise(resolve=>setTimeout(resolve,Math.round(duration*.48)+30));
   }finally{leaf.remove();historyFlipBusy=false;renderHistory()}
 }

 function renderRecord(){
   const out=Object.entries(state.synced);
   el('mfRecord').innerHTML='<h3>Saved class record</h3><p>Server-confirmed manual entries for the selected date.</p>'+(out.length?'<div class="manual-detail-card">'+out.map(([id,m])=>{const s=state.students.find(v=>v.studentId===id);return '<p>'+esc(s?.fullName||id)+' — '+esc(names[m.status]||m.status)+'</p>'}).join('')+'</div>':'<p class="manual-empty">No server-confirmed entries for this date. Mark your sheet and choose Save Attendance.</p>');
 }
 async function refreshOfflineCaptureNow(){
   state.offlineClockOffsetMs=null;
   try{
     const capturedAt=await window.AttendigoOfflineAuthorizationStore?.captureTimestamp?.('TEACHER');
     const now=Date.parse(capturedAt),claims=state.offlineClaims;
     if(!claims||!Number.isSafeInteger(now)||now<Number(claims.issuedAt)||now>=Number(claims.expiresAt))return null;
     // Keep the signed lease untouched. This offset is for schedule display;
     // every new QR issuance independently revalidates the capture clock.
     state.offlineClockOffsetMs=now-Date.now();
     return now;
   }catch{return null;}
 }
 function getOfflinePolicyForCurrentPeriod(now=state.offlineClockOffsetMs==null?null:Date.now()+state.offlineClockOffsetMs){
   if(!state.period||!state.snapshot?.data||!window.AttendigoOfflineValidation?.evaluatePeriodPolicy)return null;
   if(!Number.isSafeInteger(now))return {eligible:false,code:'OFFLINE_AUTHORIZATION_UNAVAILABLE',reason:'Offline authorization is unavailable or expired. Reconnect before generating a class QR.'};
   const finalizedSet=new Set((state.snapshot.data.teacher?.finalizations||[]).filter(f=>f.finalized).map(f=>String(f.periodId)));
   return window.AttendigoOfflineValidation.evaluatePeriodPolicy(state.period,state.snapshot.data,finalizedSet,state.offlineClaims,now);
 }
 function ensureOfflineQrCard(){
   let box=el('mfOfflineQrBox');
   if(box)return box;
   box=document.createElement('section');
   box.id='mfOfflineQrBox';
   box.className='manual-detail-card';
   box.hidden=true;
   box.style.marginTop='12px';
   box.setAttribute('aria-label','Offline Class QR');
   const sheet=el('mfSheet')||host;
   sheet.append(box);
   return box;
 }
 function renderOfflineQrPanel(){
   const box=ensureOfflineQrCard();
   const teacher=state.snapshot?.data?.teacher;
   const period=state.period;
   if(!period||!teacher||isOnlineNow()){
     box.hidden=true;
     return;
   }
   box.hidden=false;
   box.replaceChildren();
   const heading=document.createElement('h4');
   heading.textContent='Offline Class QR';
   box.append(heading);
   const policy=getOfflinePolicyForCurrentPeriod();
   const grant=teacher.offlineQrGrants?.[period.periodId];
   const grantStatus=teacher.offlineQrGrantStatus?.[period.periodId];
   const qrClaims=state.offlineClaims;
   if(policy&&!policy.eligible){
     const p=document.createElement('p');
     p.textContent=policy.reason||'Offline class QR is unavailable for this class.';
     box.append(p);
     return;
   }
   if(grant?.payload&&grant?.signature&&window.AttendigoOfflineQrClient){
     const note=document.createElement('p');
     note.textContent='Preauthorized offline class QR grant ready for today’s scheduled window.';
     const btn=document.createElement('button');
     btn.id='mfOfflineQrBtn';
     btn.type='button';
     btn.className='manual-btn primary';
     btn.textContent='Generate signed offline class QR';
     const qrGraphic=document.createElement('div');
     qrGraphic.id='mfOfflineQrGraphic';
     qrGraphic.style.cssText='margin-top:10px;display:flex;justify-content:center';
     const out=document.createElement('textarea');
     out.id='mfOfflineQrPayload';
     out.readOnly=true;
     out.rows=2;
     out.setAttribute('aria-label','Signed offline class QR payload');
     out.style.cssText='width:100%;margin-top:8px;font-family:monospace;font-size:12px;padding:8px;border-radius:8px;border:1px solid var(--ui-line,#cbd5e1)';
     const fb=document.createElement('p');
     fb.setAttribute('role','status');
     fb.style.marginTop='6px';
     btn.addEventListener('click',async()=>{
       if(btn.disabled)return;
       btn.disabled=true;
       out.value='';
       qrGraphic.replaceChildren();
       try{
         const now=await refreshOfflineCaptureNow();
         if(now==null){fb.textContent='Offline authorization is unavailable or expired. Reconnect before generating a class QR.';return;}
         const livePolicy=getOfflinePolicyForCurrentPeriod(now);
         if(livePolicy&&!livePolicy.eligible){fb.textContent=livePolicy.reason;return;}
         const startsAt=Date.parse(grant.startsAt),closesAt=Date.parse(grant.closesAt);
         if(Number.isFinite(startsAt)&&now<startsAt){fb.textContent='The scheduled class QR window has not opened yet.';return;}
         if(Number.isFinite(closesAt)&&now>=closesAt){fb.textContent='The scheduled class QR window has ended. Reconnect to refresh your class schedule.';return;}
         const signed=await window.AttendigoOfflineQrClient.signOfflineClassQrToken({
           grantPayload:grant.payload,
           grantSignature:grant.signature,
           now,
           signBytes:bytes=>window.AttendigoOfflineAuthorizationStore.signWithDeviceKey('TEACHER',bytes,qrClaims)
         });
         out.value=signed.raw;
         try{window.AttendigoOfflineQrRender?.renderToContainer(qrGraphic,signed.raw,{size:264,label:'Signed offline class QR code'});}catch{}
         fb.textContent='Signed offline class QR generated. Students can scan the QR code or paste the fallback code in their Student Portal.';
       }catch(err){fb.textContent=err.message||'Unable to sign offline class QR.';}
       finally{btn.disabled=false;}
     });
     box.append(note,btn,qrGraphic,out,fb);
   }else{
     const p=document.createElement('p');
     p.textContent=grantStatus?.message||'No active offline QR grant cached for this period today. Reconnect before or during the scheduled class window.';
     box.append(p);
   }
 }
 async function loadEncryptedTeacherSnapshot(){
   const ctx=window.AttendigoInlineOffline?.getContext?.();
   if(ctx?.claims?.role==='TEACHER'&&ctx?.snapshot?.data?.teacher){
     state.offlineClaims=ctx.claims;
     state.snapshot=ctx.snapshot;
     await refreshOfflineCaptureNow();
     return ctx.snapshot;
   }
   try{
     const claims=await window.AttendigoOfflineAuthorizationStore?.authorize?.('TEACHER');
     if(!claims||claims.role!=='TEACHER')return null;
     state.offlineClaims=claims;
     const snap=await window.AttendigoOfflineSnapshots?.read?.(claims);
     if(snap?.data?.teacher){state.snapshot=snap;await refreshOfflineCaptureNow();return snap;}
   }catch{}
   return null;
 }
 async function hydratePeriodFromSnapshot(){
   const teacher=state.snapshot?.data?.teacher;
   if(!state.period||!teacher)return false;
   const pid=String(state.period.periodId);
   const snapDate=state.snapshot.serverDate||state.snapshot.data?.serverDate||dateToday();
   if(state.date===snapDate){
     state.synced=Object.fromEntries((teacher.todayMarks||[]).filter(m=>String(m.periodId)===pid).map(m=>[m.studentId,m]));
     state.qrMarks=Object.fromEntries((teacher.todayQrMarks||[]).filter(q=>String(q.periodId)===pid).map(q=>[q.studentId,q]));
     state.finalized=Boolean((teacher.finalizations||[]).find(f=>String(f.periodId)===pid&&f.finalized));
     for(const [id,m] of Object.entries(state.synced)){if(!state.marks[id])state.marks[id]={status:m.status,note:m.note||''};}
   }
   if(state.offlineClaims&&window.AttendigoOffline?.listForVerifiedClaims){
     try{
       const pending=await window.AttendigoOffline.listForVerifiedClaims(state.offlineClaims);
       const queuedMarks=pending?.marksByPeriod?.[`${pid}|${state.date}`]||{};
       for(const [id,m] of Object.entries(queuedMarks)){
         if(!state.marks[id]?.status)state.marks[id]={status:m.status,note:m.note||''};
       }
     }catch{}
   }
   render();
   return true;
 }
 function render(){
  renderStats();renderRows();renderDetails();renderTab();renderOfflineQrPanel();
  if(el('mfRosterView'))el('mfRosterView').value=state.rosterView;
  host.classList.toggle('is-finalized',Boolean(state.finalized));
  if(el('mfFinalize')){el('mfFinalize').disabled=!state.period;el('mfFinalize').textContent=state.finalized?'↺ Reopen register':'✓ Finalize Day';}
  if(el('mfFinalizationState'))el('mfFinalizationState').textContent=state.finalized?'Finalized · editing locked':'Not finalized';
  if(el('mfSync'))el('mfSync').disabled=Boolean(state.finalized);
 }
 function changeClass(){
   state.period=state.periods.find(p=>p.periodId===el('mfPeriod').value)||null;state.selected.clear();state.editingNoteId=null;draftLoad();state.synced={};state.qrMarks={};state.finalized=false;state.noteItems=[];state.historyPage=0;state.historyLoadedFor=null;render();
   setSyncPill('local','Saved on device','Check this class draft against the school server before finalizing.');
   if(state.period){
     if(isOnlineNow()){loadRemote();loadNotes();}
     else void hydratePeriodFromSnapshot();
   }
 }
 async function loadRemote(){
   try{
     if(!state.period)return false;
     if(!isOnlineNow()){await hydratePeriodFromSnapshot();return false;}
     const requestPeriod=state.period.periodId,requestDate=state.date;
     const d=await api('/api/manual-attendance?'+new URLSearchParams({periodId:requestPeriod,date:requestDate}));
     if(state.period?.periodId!==requestPeriod||state.date!==requestDate)return false;
     state.synced=Object.fromEntries((d.marks||[]).map(m=>[m.studentId,m]));
      state.qrMarks=Object.fromEntries((d.qrMarks||[]).map(m=>[m.studentId,m]));
      state.finalized=Boolean(d.finalization?.finalized);
     for(const [id,m] of Object.entries(state.synced)){if(!state.marks[id])state.marks[id]={status:m.status,note:m.note||''}}
     render();notice('Saved records loaded. Local unsynced marks are retained.');
     const draftedMarks=Object.entries(state.marks).filter(([,mark])=>statuses.includes(mark.status));
     const draftMatchesServer=draftedMarks.length>0&&draftedMarks.every(([id,mark])=>{
       const remote=state.synced[id];
       return remote&&remote.status===mark.status&&(remote.note||'')===(mark.note||'');
     });
     setSyncPill(draftMatchesServer?'synced':'local',
       draftMatchesServer?'Verified in school records':'Saved on device',
       draftMatchesServer?'Current marked entries match school records. Cloud delivery is separate.'
         :'This device has entries that may not match school records. Open Sync Center to review.');
     return true;
   }catch(e){
     await hydratePeriodFromSnapshot();
     notice('Offline mode — local attendance sheet is ready. Saved marks will sync when reconnected.');
     return false;
   }
 }
 function setMark(control){
   const id=control.dataset.markLearner;
   if(state.finalized||!state.period||!roster().some(learner=>String(learner.studentId)===id))return;
   const status=control.value;
   if(status&&!statuses.includes(status))return;
   state.marks[id]={...state.marks[id],status:status||null};
   draftSave();
   if(!visibleLearners().some(learner=>String(learner.studentId)===id)){
     state.selected.delete(id);
     renderRows();
     el('mfMarkFilter').focus();
   }else{
     const mark=effectiveMark(id)||'';
     control.value=mark;
     const row=control.closest('.register-learner');
     row.dataset.mark=mark;
     for(const button of row.querySelectorAll('[data-roll-mark]')){
       const value=button.dataset.rollMark;
       button.setAttribute('aria-pressed',String(value===mark));
     }
   }
   renderStats();
   renderDetails();
 }
 async function sync(){
   if(state.finalized){notice('Reopen this finalized register before changing marks.',true);return false;}
   if(!state.period){notice('Choose a class first.',true);return false;}
   if(!isOnlineNow()){
     const policy=getOfflinePolicyForCurrentPeriod();
     if(policy&&!policy.eligible){notice(policy.reason||'Attendance cannot be recorded for this class today.',true);return false;}
   }
   const allowed=new Set(roster().map(s=>s.studentId));
   const marks=Object.entries(state.marks).filter(([id,m])=>allowed.has(id)&&statuses.includes(m.status))
     .map(([studentId,m])=>({studentId,status:m.status,note:m.note||'',expectedRevision:Number(state.synced[studentId]?.revision||0)}));
   if(!marks.length){notice('No manually marked learners to synchronize.');return true;}
   if(!window.AttendigoOffline?.enqueueOperation) {
     notice('Device synchronization is unavailable; reload Attendigo without clearing device storage.',true);return false;
   }
   el('mfSync').disabled=true;
   try{
     const operationId=crypto.randomUUID();
     const queued=await window.AttendigoOffline.enqueueOperation({
       type:'MANUAL_MARKS',operationId,payload:{periodId:state.period.periodId,date:state.date,marks}
     });
     setSyncPill('waiting','Waiting to sync','Marks queued securely; the school server has not yet confirmed them.');
     if(isOnlineNow())await window.AttendigoOffline.sync();
     const remaining=(await window.AttendigoOffline.pending()).find(item=>item.id===queued.operationId);
     if(remaining?.status==='REVIEW')throw Error(remaining.reason||'Attendance requires conflict review.');
     if(remaining){notice('Saved encrypted attendance on this device. Waiting to sync automatically when reconnected.');return false;}
     if(!await loadRemote())throw Error('Server accepted the sheet, but the readback failed. Check the device queue before retrying.');
     if(!marks.every(m=>state.synced[m.studentId]?.status===m.status &&
        (state.synced[m.studentId]?.note||'')===(m.note||''))){
       throw Error('Server verification differs from your device; review before retrying.');
     }
     state.historyLoadedFor=null;
     render();setSyncPill('synced','Verified in school records','The school server accepted '+marks.length+' marks. Cloud delivery is separate.');
     notice('Verified '+marks.length+' attendance marks in school records.');
     return true;
   }catch(e){setSyncPill('review','Needs review','The device retains your marks. Open Sync Center before retrying.');notice('Attendance remains on this device. '+e.message,true);return false}
   finally{el('mfSync').disabled=Boolean(state.finalized)}
 }
 async function initialize(){
   host.hidden=false;
   el('mfDate').value=state.date;
   await loadEncryptedTeacherSnapshot();
   let loadedOnline=false;
   if(isOnlineNow()){
     try{
       const [ps,ss]=await Promise.all([api('/api/periods'),api('/api/students')]);
       state.periods=(ps.periods||[]).filter(p=>p.periodId&&p.gradeLevel&&(p.assignedTeacherUserId===user.userId||p.isAssignedTeacher===true));
       // Authorization is always rechecked server-side.
       state.students=ss.students||[];
       loadedOnline=true;
     }catch(e){
       window.AttendigoConnectivity?.reportTransportFailure?.('MANUAL_FOLIO_INIT');
     }
   }
   if(!loadedOnline){
     const teacherSnap=state.snapshot?.data?.teacher;
     if(teacherSnap&&Array.isArray(teacherSnap.periods)){
       if(state.offlineClockOffsetMs!=null){state.date=dateToday(Date.now()+state.offlineClockOffsetMs);el('mfDate').value=state.date;}
       state.periods=teacherSnap.periods.filter(p=>p.periodId&&p.gradeLevel&&(p.isAssignedTeacher!==false||p.authorizedToday===true));
       const seen=new Map();
       for(const list of Object.values(teacherSnap.rosters||{})){
         if(!Array.isArray(list))continue;
         for(const st of list)if(st?.studentId&&!seen.has(st.studentId))seen.set(st.studentId,st);
       }
       state.students=[...seen.values()];
       notice('Offline mode — loaded your cached class schedules and enrolled learner rosters.');
     }else{
       try{
         const cached=JSON.parse(localStorage.getItem(rosterKey())||'{}');
         state.periods=cached.periods||[];
         state.students=cached.students||[];
         notice('Offline mode — loaded local roster cache. Reconnect to refresh latest schedules.');
       }catch{notice('Offline mode — reconnect once to cache your assigned classes and learner rosters.',true);}
     }
   }
   // Default to the currently running period, while keeping every class today selectable.
   const weekday=new Date(state.date+'T12:00:00+08:00').getUTCDay();
   const minutes=t=>{const m=/^(\d{1,2}):(\d{2})/.exec(String(t||''));return m?Number(m[1])*60+Number(m[2]):null;};
   const scheduleNow=!loadedOnline&&state.offlineClockOffsetMs!=null?Date.now()+state.offlineClockOffsetMs:Date.now();
   const today=state.date===dateToday(scheduleNow);
   const now=minutes(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(scheduleNow)));
   const daily=state.periods.filter(p=>(!Array.isArray(p.weekdays)||!p.weekdays.length||p.weekdays.map(Number).includes(weekday))&&(!p.effectiveFrom||state.date>=p.effectiveFrom)&&(!p.effectiveTo||state.date<=p.effectiveTo))
     .sort((a,b)=>(minutes(a.startTime)??1440)-(minutes(b.startTime)??1440));
   const visible=daily.length?daily:state.periods;
   const current=today?daily.find(p=>minutes(p.startTime)!==null&&minutes(p.endTime)!==null&&minutes(p.startTime)<=now&&now<minutes(p.endTime)):null;
   const upcoming=today?daily.find(p=>minutes(p.startTime)>now):null;
   state.period=current||upcoming||visible[0]||null;
   el('mfPeriod').innerHTML=visible.length?visible.map(p=>`<option value="${esc(p.periodId)}">${esc(p.startTime||'')} · ${esc(p.gradeLevel)} – ${esc(p.section||'All sections')} · ${esc(p.subjectName||p.periodName||'Advisory')}${current?.periodId===p.periodId?' (Current)':''}</option>`).join(''):'<option value="">No assigned classes available</option>';
   if(state.period)el('mfPeriod').value=state.period.periodId;
   draftLoad();render();
   if(state.period){
     if(loadedOnline) { loadRemote(); loadNotes(); }
     else await hydratePeriodFromSnapshot();
   }
 }
 host.addEventListener('click',async event=>{
   const b=event.target.closest('button');if(!b)return;
   if(state.finalized&&(b.dataset.batch||b.dataset.note)){
    notice('This register is finalized. Reopen it before editing.',true);return;
   }
   if(b.hasAttribute('data-roll-mark')){
     const control=b.closest('.register-learner').querySelector('[data-mark-learner]');
     control.value=b.dataset.rollMark;
     setMark(control);
     return;
   }
   if(b.dataset.editNote!==undefined)return noteAction(b.dataset.editNote,'edit');
   if(b.dataset.archiveNote!==undefined){const entry=state.noteItems.find(n=>n.noteId===b.dataset.archiveNote);return noteAction(b.dataset.archiveNote,entry?.archivedAt?'restore':'archive')}
   if(b.dataset.deleteNote!==undefined)return noteAction(b.dataset.deleteNote,'delete');
   if(b.dataset.note){const id=b.dataset.note;const current=state.marks[id]||{};const periodId=state.period?.periodId,date=state.date;const text=await window.AppDialog.prompt('Learner attendance note (max 500 characters)',current.note||'',{title:'Learner attendance note',label:'Note',inputType:'textarea',maxLength:500,confirmText:'Save note'});if(text!==null&&!state.finalized&&state.period?.periodId===periodId&&state.date===date){state.marks[id]={...state.marks[id],note:text.slice(0,500)};draftSave();render()}return}
   if(b.dataset.mfTab){state.tab=b.dataset.mfTab;renderTab();return}
   if(b.dataset.batch){
     const allowed=new Set(roster().map(s=>s.studentId));
     const ids=[...state.selected].filter(id=>allowed.has(id));
     if(!ids.length){notice('Select learners first. No class-wide batch marking occurs without selection.',true);return;}
     const status=b.dataset.batch,periodId=state.period?.periodId,date=state.date;
     const apply=()=>{
       if(state.finalized||state.period?.periodId!==periodId||state.date!==date)
         return notice('The class or date changed. Select the learners again.',true);
       ids.forEach(id=>state.marks[id]={...state.marks[id],status});
       draftSave();render();notice('Marked '+ids.length+' selected learners '+names[status]+'. Saved on this device.');
     };
     const message='Mark '+ids.length+' selected learners '+names[status]+' for '+date+'?';
     if(window.AppDialog?.confirm)window.AppDialog.confirm(message,{title:'Confirm batch attendance',confirmText:'Mark selected'}).then(ok=>{if(ok)apply()}).catch(error=>notice(error.message,true));
     else notice('The confirmation dialog could not load. Refresh Attendigo and try again.',true);
     return;
   }
 });
 host.addEventListener('change',event=>{
   if(event.target.id==='mfPeriod')changeClass();
   if(event.target.id==='mfDate'){state.date=event.target.value;initialize()}
   if(event.target.id==='mfSelectAll'){visibleLearners().forEach(s=>event.target.checked?state.selected.add(s.studentId):state.selected.delete(s.studentId));renderRows()}
   if(event.target.dataset.markLearner)setMark(event.target);
   if(event.target.id==='mfMarkFilter'){state.selected.clear();renderRows()}
   if(event.target.id==='mfRosterView'){
     state.rosterView=event.target.value==='alphabetical'?'alphabetical':'grouped';
     try{localStorage.setItem('attendigo.attendance.roster.view',state.rosterView)}catch{}
     renderRows();notice('Roster view changed. Existing attendance marks are preserved.');
   }
   if(event.target.dataset.select){event.target.checked?state.selected.add(event.target.dataset.select):state.selected.delete(event.target.dataset.select);renderRows()}
 });
 el('mfLearnerSearch').addEventListener('input',()=>{state.selected.clear();renderRows()});
 el('mfTeacherNotes').addEventListener('input',e=>{state.notes=e.target.value.slice(0,2000);draftSave()});
 el('mfSaveNote').addEventListener('click',saveNote);
 el('mfImportNotes').addEventListener('click',importOlderDeviceNotes);
 el('mfShowArchived').addEventListener('change',renderNotes);

 let conflictPage=0,conflictCount=0,conflictRecords=[];
 async function refreshConflicts(page=0){
   if(!state.period)return;
   const periodId=state.period.periodId;
   el('mfConflictRows').textContent='Checking accepted QR scans against manual marks…';
   try{
     const result=await api('/api/manual-attendance/conflicts?'+new URLSearchParams({periodId,date:state.date,page}));
     if(state.period?.periodId!==periodId)return;
     conflictPage=result.page;conflictCount=result.total;conflictRecords=result.records||[];
     const pages=Math.max(1,Math.ceil(conflictCount/10));
     const nav='<div class="manual-history-toolbar"><strong>'+conflictCount+' verified conflict(s)</strong><div class="manual-page-nav"><button type="button" class="manual-btn" data-conflict-page="-1" '+(!conflictPage?'disabled':'')+'>‹</button><span>Page '+(conflictPage+1)+' of '+pages+'</span><button type="button" class="manual-btn" data-conflict-page="1" '+(conflictPage>=pages-1?'disabled':'')+'>›</button></div></div>';
     const cards=conflictRecords.map(m=>'<article class="manual-conflict-card"><strong>'+esc(m.fullName)+'</strong><small>'+esc(m.studentId)+' · '+esc(m.date)+'</small><div class="manual-conflict-evidence"><span>Manual: <b>'+esc(m.manualStatus)+'</b></span><span>Accepted QR: <b>'+esc(new Date(m.qrTime).toLocaleString('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}))+(m.qrLate?' · Late':'')+'</b></span></div><p class="manual-sync-note">Check the paper register and QR time. If the QR is incorrect, ask the School Admin to review it; QR data cannot be removed from here.</p><div class="manual-quick"><button type="button" class="manual-btn primary" data-conflict-student="'+esc(m.studentId)+'" data-conflict-date="'+esc(m.date)+'" data-conflict-status="PRESENT">Correct to Present</button><button type="button" class="manual-btn" data-conflict-student="'+esc(m.studentId)+'" data-conflict-date="'+esc(m.date)+'" data-conflict-status="LATE">Correct to Late</button></div></article>').join('');
     el('mfConflictRows').innerHTML=nav+(cards||'<p>No confirmed same-period conflicts for this class.</p>');
   }catch(error){el('mfConflictRows').textContent='Conflict check failed: '+error.message;notice(error.message,true);}
 }
 el('mfConflictRows').addEventListener('click',async event=>{
   const nav=event.target.closest('[data-conflict-page]');
   if(nav){refreshConflicts(Math.max(0,conflictPage+Number(nav.dataset.conflictPage)));return;}
   const button=event.target.closest('[data-conflict-student]');
   if(!button)return;
   const {conflictStudent:studentId,conflictDate:date,conflictStatus:status}=button.dataset;
   const mark=conflictRecords.find(m=>m.studentId===studentId&&m.date===date);
   if(!mark||!state.period)return;
   const periodId=state.period.periodId;
   if(!await window.AppDialog.confirm('Correct '+mark.fullName+' to '+names[status]+' after verifying the paper register and QR event? This change will be audited.',{title:'Resolve attendance conflict',confirmText:'Apply correction'}))return;
   if(state.period?.periodId!==periodId)return;
   button.disabled=true;
   try{
     await api('/api/manual-attendance/conflicts/resolve',{method:'POST',body:JSON.stringify({periodId:state.period.periodId,studentId,date,status})});
     // Keep the on-device draft from reverting the server correction.
     const draftKey=['attendigo.manual.v1',scope,state.period.periodId,date].join(':');
     try{const draft=JSON.parse(sessionStorage.getItem(draftKey)||'{}');if(draft.marks?.[studentId]){draft.marks[studentId].status=status;sessionStorage.setItem(draftKey,JSON.stringify(draft));}}catch{}
     if(date===state.date){state.marks[studentId]={...state.marks[studentId],status};state.synced[studentId]={...state.synced[studentId],status};draftSave();render();}
     state.historyLoadedFor=null;
     await refreshConflicts(conflictPage);
     notice('Correction saved with audit trail. Refresh SF2 to verify.');
   }catch(error){notice('Could not correct conflict: '+error.message,true);}
   finally{button.disabled=false;}
 });
 let historySource='manual';
 function selectHistorySource(source){
   historySource=source;
   document.querySelectorAll('[data-mf-history]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.mfHistory===source)));
   el('mfManualHistoryPanel').hidden=source!=='manual';
   el('mfQrHistoryDetails').hidden=source!=='qr';
   el('mfConflictPanel').hidden=source!=='conflicts';
   if(source==='conflicts')refreshConflicts(0); }
 document.querySelectorAll('[data-mf-history]').forEach(button=>button.addEventListener('click',()=>selectHistorySource(button.dataset.mfHistory)));
 el('mfHistoryPrev').addEventListener('click',()=>historyFlip(-1));
 el('mfHistoryNext').addEventListener('click',()=>historyFlip(1));
 el('mfSync').addEventListener('click',sync);
 el('mfFinalize')?.addEventListener('click',async()=>{
   if(!state.period)return notice('Select a class first.',true);
   if(!window.AttendigoOffline?.enqueueOperation)return notice('Device queue is not ready. Reload before signing off.',true);
   const action=state.finalized?'REOPEN':'FINALIZE';
   const prompt=action==='FINALIZE'
     ? 'Finalize the class register for '+state.date+'? All learners must have a synced manual mark or verified class QR check-in. You may reopen for corrections.'
     : 'Reopen the finalized class register for '+state.date+'? The action will be audited.';
   const accepted=await window.AppDialog.confirm(prompt,{title:action==='FINALIZE'?'Finalize class attendance':'Reopen class attendance',confirmText:action==='FINALIZE'?'Finalize':'Reopen'});
   if(!accepted)return;
   el('mfFinalize').disabled=true;
   try{
     if(action==='FINALIZE' && Object.values(state.marks).some(m=>statuses.includes(m.status))){
       await sync(); // Enqueue unsent marks before the sign-off in device order.
       const unsent=(await window.AttendigoOffline.pending()).filter(r=>
         r.type==='MANUAL_MARKS' && r.status==='REVIEW');
       if(unsent.length)throw Error('Resolve manual mark conflicts before finalizing attendance.');
     }
     const opId=crypto.randomUUID();
     await window.AttendigoOffline.enqueueOperation({
       type:'REGISTER_SIGNOFF',operationId:opId,
       payload:{periodId:state.period.periodId,date:state.date,action}
     });
     setSyncPill('waiting','Sign-off queued','Finalization/reopening is pending server acceptance. Do not treat it as finalized yet.');
     await window.AttendigoOffline.sync();
     const queued=(await window.AttendigoOffline.pending()).find(r=>r.id===opId);
     if(queued?.status==='REVIEW')throw Error(queued.reason||'Register needs review.');
     if(queued){notice('Sign-off saved on this device, pending server acceptance. The register is not finalized yet.');return;}
     if(!await loadRemote()){
       setSyncPill('waiting','Server readback unavailable','The sign-off request was accepted, but the register status could not be reloaded. Check the Sync Center and refresh this class.');
       notice('School accepted this sign-off, but the register could not be reloaded. Refresh to verify.',true);
       return;
     }
     setSyncPill('synced','Sign-off confirmed','The school server accepted this register action; cloud delivery is separate.');
     notice(action==='FINALIZE'?'Attendance finalized and audited. Editing is locked.':'Attendance reopened. You can correct and re-sync marks.');
   }catch(error){setSyncPill('review','Needs review','The server has not confirmed this sign-off. Open Sync Center.');notice('Sign-off retained for review if queued. '+error.message,true);}
   finally{render();}
 });
 window.addEventListener('attendigo-offline-status',event=>{
   const summary=event.detail||{};
   if(summary.needsReview>0&&el('mfSyncPill')?.dataset.state==='waiting')
     setSyncPill('review','Needs review','At least one queued device operation requires review in Sync Center.');
 });
 window.addEventListener('attendigo:connectivity-change',()=>{
   void loadEncryptedTeacherSnapshot().then(()=>renderOfflineQrPanel());
 });
 window.addEventListener('attendigo:offline-snapshot-updated',()=>{
   void loadEncryptedTeacherSnapshot().then(()=>renderOfflineQrPanel());
 });
 window.addEventListener('attendigo:connectivity-restored',()=>{
   notice('Connection restored. Synchronizing saved attendance…');
   void window.AttendigoOffline?.sync?.().then(()=>{ if(state.period) return loadRemote(); }).catch(()=>{});
 });
 window.addEventListener('online',()=>notice('Connection restored. Sync your saved attendance when ready.'));
 // Read-only refresh for newly accepted QR check-ins; do not overwrite local manual drafts.
 async function refreshAcceptedQr(){
   if(!state.period||!isOnlineNow()||document.visibilityState==='hidden')return;
   const id=state.period.periodId,date=state.date;
   try{
     const result=await api('/api/manual-attendance?'+new URLSearchParams({periodId:id,date}));
     if(state.period?.periodId!==id||state.date!==date)return;
     const next=Object.fromEntries((result.qrMarks||[]).map(m=>[m.studentId,m]));
     if(JSON.stringify(next)!==JSON.stringify(state.qrMarks)){
       state.qrMarks=next;renderStats();renderRows();renderDetails();
     }
   }catch{/* Keep the local register usable when the connection is interrupted. */}
 }
 window.setInterval(refreshAcceptedQr,20000);
 window.addEventListener('focus',refreshAcceptedQr);
 initialize();
});
