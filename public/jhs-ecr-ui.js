'use strict';
// iPadOS can shrink the visual viewport without resizing the layout viewport.
function installEcrKeyboardSupport(root){
 const viewport=window.visualViewport,body=document.body;
 const pane=root.closest('.main-area');
 let baseline=viewport?.height||window.innerHeight,width=viewport?.width||window.innerWidth;
 let frame=0,revealFrame=0;
 function activeInput(){
  const input=document.activeElement;
  return root.getClientRects().length&&root.contains(input)&&input.matches('input[type=text],input[type=number],textarea')&&!input.readOnly?input:null;
 }
 function reveal(input){
  if(input!==activeInput())return;
  const scroll=input.closest('.ecr-score-scroll');
  if(scroll){
   let bounds=scroll.getBoundingClientRect(),rect=input.getBoundingClientRect();
   const row=input.closest('tr'),learner=row?.querySelector('th[scope=row]');
   const grade=row?.cells[1];
   const pinned=(learner?.getBoundingClientRect().width||0)+(grade&&getComputedStyle(grade).position==='sticky'?grade.getBoundingClientRect().width:0);
   if(rect.left<bounds.left+pinned+6)scroll.scrollLeft+=rect.left-bounds.left-pinned-6;
   else if(rect.right>bounds.right-6)scroll.scrollLeft+=rect.right-bounds.right+6;
   const header=scroll.querySelector('thead')?.getBoundingClientRect().height||0;
   rect=input.getBoundingClientRect();bounds=scroll.getBoundingClientRect();
   if(rect.top<bounds.top+header+6)scroll.scrollTop+=rect.top-bounds.top-header-6;
   else if(rect.bottom>bounds.bottom-6)scroll.scrollTop+=rect.bottom-bounds.bottom+6;
  }
  const rect=input.getBoundingClientRect();
  const visibleTop=viewport?.offsetTop||0;
  const visibleBottom=visibleTop+(viewport?.height||window.innerHeight);
  const paneBounds=pane?.getBoundingClientRect();
  const topbar=pane?.querySelector(':scope > .topbar');
  const top=Math.max(visibleTop,paneBounds?.top||0,topbar?.getBoundingClientRect().bottom||0)+10;
  const bottom=Math.min(visibleBottom,paneBounds?.bottom||visibleBottom)-10;
  const delta=rect.bottom>bottom?rect.bottom-bottom:rect.top<top?rect.top-top:0;
  if(delta){
   if(pane&&pane.scrollHeight>pane.clientHeight+1)pane.scrollTop+=delta;
   else window.scrollBy(0,delta);
  }
 }
 function sync(){
  frame=0;
  const input=activeInput();
  const height=viewport?.height||window.innerHeight,currentWidth=viewport?.width||window.innerWidth;
  const normalScale=!viewport||Math.abs(viewport.scale-1)<.05;
  if(normalScale){
   if(Math.abs(currentWidth-width)>80){baseline=height;width=currentWidth;}
   if(!input)baseline=Math.max(baseline,height);
  }
  const keyboard=Boolean(input&&normalScale&&Math.max(baseline,document.documentElement.clientHeight)-height>100);
  body.classList.toggle('ecr-keyboard-open',keyboard);
  if(keyboard){
   body.style.setProperty('--ecr-visible-height',Math.round(height)+'px');
   body.style.setProperty('--ecr-visible-bottom',Math.round(height+(viewport?.offsetTop||0))+'px');
  }else{
   body.style.removeProperty('--ecr-visible-height');
   body.style.removeProperty('--ecr-visible-bottom');
  }
  cancelAnimationFrame(revealFrame);
  if(input)revealFrame=requestAnimationFrame(()=>reveal(input));
 }
 function schedule(){if(!frame)frame=requestAnimationFrame(sync);}
 root.addEventListener('focusin',schedule);
 root.addEventListener('focusout',schedule);
 viewport?.addEventListener('resize',schedule);
 window.addEventListener('resize',schedule);
 new MutationObserver(schedule).observe(root,{attributes:true,attributeFilter:['hidden','aria-hidden']});
 root.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
   const saveBtn=root.querySelector('.ecr-editor-actions button[data-ecr-save="true"]:not(:disabled)');
   if(saveBtn){event.preventDefault();saveBtn.click();}
   return;
  }
  if(!event.target.matches('.ecr-score-input'))return;
  if(event.key==='Enter'||event.key==='ArrowDown'||event.key==='ArrowUp'){
   event.preventDefault();
   const inputs=[...event.target.closest('.ecr-score-scroll').querySelectorAll('.ecr-score-input:not(:disabled)')].filter(el=>el.offsetParent!==null);
   const step=(event.key==='ArrowUp'||(event.key==='Enter'&&event.shiftKey))?-1:1;
   const next=inputs[inputs.indexOf(event.target)+step];
   if(next)next.focus({preventScroll:true});
   else if(event.key==='Enter'&&!event.shiftKey)event.target.blur();
  }
 });
}
async function mountEcr(reportOnly=false){
 const prefix=reportOnly?'sf9':'ecr';
 const controls=document.getElementById(prefix+'Controls'),work=document.getElementById(prefix+'Work'),msg=document.getElementById(prefix+'Message');
 controls.replaceChildren();work.replaceChildren();work.hidden=true;
 if(!document.querySelector('link[data-academic-register]')){
  const style=document.createElement('link');style.dataset.academicRegister='true';
  style.rel='stylesheet';style.href='/jhs-ecr-register.css?v=16';document.head.append(style);
 }
 if(!reportOnly&&!ecrKeyboardInstalled){installEcrKeyboardSupport(document.querySelector('#ecrView'));ecrKeyboardInstalled=true;}
 const policy=window.AttendigoJhsGradePolicy;
 if(!policy){msg.textContent='Refresh the dashboard to load the current grading calculator.';return false;}
 const {breakdown}=policy;
 const staff=await window.attendigoStaffIdentity;
 if(!staff?.schoolId||!staff?.userId){msg.textContent='Refresh the dashboard to open this workspace.';return false;}
 if(reportOnly&&staff.role!=='TEACHER'){msg.textContent='SF9 is available only to assigned class advisers.';return false;}
 const owner=String(staff.schoolId)+':'+String(staff.userId);
 async function staffRequest(url,options={}){
  const headers=new Headers(options.headers);
  headers.set('X-Attendigo-Queue-Owner',owner);
  try{return await fetch(url,{...options,headers,credentials:'same-origin',cache:'no-store'});}
  catch{
   const err=Error(options.method==='POST'
    ?'Could not reach the school server to confirm this change.'
    :'Could not reach AttendiGo. Connect to the internet and retry.');
   err.networkFailure=true;
   throw err;
  }
 }
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
 function field(parent,title,node){const label=el('label',title);label.append(node);parent.append(label);return node;}
 function select(parent,title,options){const s=el('select');for(const [i,t] of options.entries()){const o=el('option',t);o.value=i;s.append(o);}return field(parent,title,s);}
 function button(parent,title,fn){const b=el('button',title);b.className='outline-button';parent.append(b);b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){msg.textContent=e.message;}finally{b.disabled=false;}};return b;}
 async function api(path,body){
  const r=await staffRequest('/api/jhs-ecr/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  let j;try{j=await r.json();}catch{const err=Error(body?'The save could not be confirmed. Reopen the record before retrying.':'Academic records are temporarily unavailable. Reconnect and retry.');err.status=r.status;throw err;}
  if(!r.ok){const err=Error(j?.error||'Unable to open this record.');err.status=r.status;err.code=j?.code||null;throw err;}
  return j;
 }
 function input(type,value){const n=el('input');n.type=type;n.value=value??'';return n;}
 function table(labels){
  const t=el('table'),row=t.createTHead().insertRow();
  for(const label of labels){const th=el('th',label);th.scope='col';row.append(th);}
  return t.createTBody();
 }
 // Keep the official name untouched; use the existing explicit surname parser for display only.
 function readableNamePart(value){
  if(value!==value.toLocaleUpperCase('en-PH'))return value;
  return value.toLocaleLowerCase('en-PH').replace(/(^|[\s'’\-])(\p{L})/gu,(_,separator,letter)=>separator+letter.toLocaleUpperCase('en-PH'))
   .replace(/\b(?:Ii|Iii|Iv|Vi|Vii|Viii|Ix)\b/g,suffix=>suffix.toUpperCase());
 }
 function learnerRow(body,learner){
  const row=body.insertRow(),name=el('th');
  name.scope='row';name.title=learner.name;name.setAttribute('aria-label',learner.name);
  Object.assign(name.style,{textAlign:'start',verticalAlign:'middle',whiteSpace:'normal',overflowWrap:'break-word',wordBreak:'normal',lineHeight:'1.35',padding:'.55rem .65rem',fontSize:'1rem',fontWeight:'600'});
  const parts=window.AttendigoStudentName?.parse(learner.name);
  if(parts?.verified){
   const surname=el('span',readableNamePart(parts.surname)+', ');
   surname.style.display='block';
   const given=el('span',readableNamePart(parts.givenNames));
   Object.assign(given.style,{display:'block',fontWeight:'500',color:'var(--ui-muted)'});
   name.append(surname,given);
  }else name.textContent=readableNamePart(String(learner.name??''));
  row.append(name);return row;
 }
 try{
 const {classes,year,components,head,learningAreas=[]}=await api('classes');
 if(!year||!classes.length){msg.textContent='No active school year or assigned Junior High School classes.';return false;}
 if(reportOnly&&(head||!classes.some(c=>c.advises))){msg.textContent='No assigned advisory classes are available for SF9.';return false;}
 controls.append(el('strong',year.label));
 const modes=reportOnly?['SF9 Reports']:head?['JHS grading rules']:[...(classes.some(c=>c.teaches)?['Class records']:[]),...(classes.some(c=>c.advises)?['My Advisory Class']:[])];
 if(!modes.length){msg.textContent='No assigned class records are available.';return false;}
 const mode=select(controls,'Workspace',modes),area=el('span');area.className='ecr-class-field';controls.append(area);
 if(reportOnly)mode.parentElement.hidden=true;
 const term=select(controls,'Grading period',['Term 1','Term 2','Term 3']);
 let sequence=0,dirty=false,grouped=false;
 const setDirty=value=>{dirty=Boolean(value);ecrDirtyFlags[prefix]=dirty;};
 function discard(){return !dirty||window.AppDialog.confirm('Discard unsaved assessment changes?');}
 function guard(control,action){
  let previous=control.value;
  control.onchange=async()=>{if(!await discard()){control.value=previous;return;}setDirty(false);previous=control.value;action();};
 }

 async function renderSf9(rows,key,seq){
  const record=await api('record?'+new URLSearchParams({...key(rows[0]),term:1,rosterOnly:'1'}));
  if(seq!==sequence)return;
  const roster=record.roster||[];
  let progress=null,signatories=null;
  let submittedMonths=[];
  work.hidden=false;msg.textContent='';
  const header=el('header');header.className='ecr-subject';
  const identity=el('div');identity.append(el('p',rows[0].grade+' · '+rows[0].section+' · '+year.label),el('h2','SF9 Reports'));
  const status=el('strong','Draft preview');status.className='ecr-state';
  header.append(identity,status);work.append(header);
  const shell=el('section');shell.style.minWidth='0';work.append(shell);
  shell.append(el('p','Review submitted term grades and reconciled daily attendance for the Learner’s Progress Report Card. Drafts are for school verification, not official issuance.'));
  if(!roster.length){shell.append(el('p','No enrolled learners. Check School Years & Enrollment.'));return;}
  const tools=el('div');tools.className='sf9-toolbar';shell.append(tools);
  const pick=select(tools,'Learner',roster.map(s=>s.name+' · '+s.id));
  const actions=el('div');actions.className='sf9-actions';tools.append(actions);
  const attendance=new Map();let loading=false;
  const dateParts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  const today=dateParts.year+'-'+dateParts.month+'-'+dateParts.day;
  const months=Array.from({length:11},(_,i)=>{const d=new Date(Date.UTC(year.start,5+i,1));return {id:d.toISOString().slice(0,7),name:d.toLocaleDateString('en-PH',{month:'short',year:'numeric',timeZone:'UTC'})};}).filter(m=>m.id<=today.slice(0,7));
  const card=el('article');card.className='sf9-preview';card.style.border='1px solid var(--ui-line)';card.style.borderRadius='12px';card.style.padding='clamp(.75rem,2vw,1.4rem)';card.style.marginTop='1rem';card.style.background='var(--ui-panel)';
  const notice=el('p');notice.setAttribute('role','status');shell.append(notice,card);
  function appendTable(parent,labels,values){
   const sc=el('div');sc.style.overflowX='auto';sc.tabIndex=0;
   const t=el('table');const h=t.createTHead().insertRow();
   for(const label of labels)h.append(el('th',label));
   const body=t.createTBody();
   for(const v of values){const tr=body.insertRow();for(const cell of v)tr.insertCell().textContent=cell??'—';}
   sc.append(t);parent.append(sc);
  }
  const preparation=el('section');shell.append(preparation);
  function render(){
   preparation.replaceChildren();
   const learner=roster[Number(pick.value)];
   if(!learner)return;
   card.replaceChildren();
   let user={};try{user=JSON.parse(sessionStorage.getItem('schoolAttendance.user')||'{}')||{};}catch{}
   const masthead=el('header');
   masthead.className='sf9-masthead';
   masthead.append(el('p',user.schoolName||'School workspace'),el('h2','Learner’s Progress Report Card'),el('small','SF9 · Draft for school verification only'));
   const details=el('dl');
   details.className='sf9-details';
   for(const [label,value] of [['Learner',learner.name],['Student ID',learner.id],['Grade and section',rows[0].grade+' · '+rows[0].section],['School year',year.label]]){
    const item=el('div');item.append(el('dt',label),el('dd',value));details.append(item);
   }
   card.append(masthead,details);
   if(!progress){card.append(el('p','Loading submitted grades…'));return;}
   card.append(el('h3','Report on learning progress and achievement'));
   appendTable(card,['Learning area','Term 1','Term 2','Term 3','Final grade','Remarks'],
    progress.areas.map(({label,terms,final})=>[label,...terms,final,final==null?'Pending':final>=75?'Passed':'Failed']));
   card.append(el('p','General average: '+(progress.average??'Pending final verification')));
   // The print window copies only card; keep curriculum checks in the adviser workspace.
   if(progress.notice||progress.review.length){
    preparation.append(el('h3','Adviser-only curriculum review'));
    if(progress.notice)preparation.append(el('p',progress.notice));
    if(progress.review.length)appendTable(preparation,['Subject','Term 1','Term 2','Term 3'],progress.review.map(entry=>[entry.subject,...entry.terms]));
   }
   card.append(el('p','This report reflects the learner’s current academic performance and is subject to final verification.'));
   card.append(el('p','A blank grade is awaiting submission or review. Final grades require all three terms.'));
   card.append(el('h3','Attendance from submitted SF2 records'));
   if(submittedMonths.length){
    appendTable(card,['Month','School days','Present','Absent','SF2 submission'],
     submittedMonths.map(m=>[m.period,m.days,m.present,m.absent,(m.status==='COLLECTED'?'Collected':'Submitted')+' · Revision '+m.revision]));
   }else card.append(el('p','No submitted monthly attendance totals are available for this learner.'));
   if(attendance.size)preparation.append(el('h3','SF2 preparation for adviser review'));
   const result=[];
   for(const m of months){
    const data=attendance.get(m.id);
    const s=data?.students?.find(x=>String(x.id)===String(learner.id));
    if(!s||data.mode!=='OFFICIAL'){result.push([m.name,'—','—','—',data?'Unavailable':'Not loaded']);continue;}
    const days=data.dates.map((d,i)=>({date:d,state:s.days[i]})).filter(x=>x.date<today&&x.date>=year.start+'-06-08');
    const present=days.filter(x=>['PRESENT','LATE'].includes(x.state)).length;
    const absent=days.filter(x=>x.state==='ABSENT').length;
    result.push([m.name,days.length,present,absent,days.length-present-absent]);
   }
   if(attendance.size)appendTable(preparation,['Month','Elapsed report days','Confirmed present','Confirmed absent','Unresolved'],result);
   if(attendance.size)preparation.append(el('p','Attendance is a preparation summary, not a certified SF2. Future and current-day attendance are excluded. Unresolved attendance is never counted as absent. Verify the actual school calendar, enrollment dates and approved SF2 before issuance.'));
   card.append(el('h3','Teacher’s comments / remarks'));
   for(let t=1;t<=3;t++){
    const comment=saved.get(JSON.stringify([learner.id,t]))?.remark;
    if(comment)card.append(el('p','Term '+t+' · '+comment));
   }
   const signatures=el('dl');signatures.className='sf9-details sf9-signatories';
   for(const [label,value] of [['Class adviser',signatories?.adviser||'Not available'],['School head',signatories?.schoolHead||'Not available'],['Parent / guardian','____________________']]){
    const item=el('div');item.append(el('dt',label),el('dd',value));
    if(label==='School head'&&signatories?.schoolHeadPosition)item.append(el('dt',signatories.schoolHeadPosition));
    signatures.append(item);
   }
   card.append(signatures);
   if(signatories?.schoolHeadStatus==='missing')card.append(el('p','School head not configured. Ask the School Admin to verify the active Principal account.'));
   if(signatories?.schoolHeadStatus==='ambiguous')card.append(el('p','More than one active Principal account. Ask the School Admin to verify the school head.'));
   if(signatories?.schoolHeadStatus==='missing_identity'||signatories?.schoolHeadStatus==='missing_position')card.append(el('p','Ask the School Admin to complete the school head’s name and official position in the existing Form 48 school signatory settings.'));
   if(signatories?.schoolHeadStatus==='conflict')card.append(el('p','The Principal account and school head signatory settings do not match. Ask the School Admin to verify both records.'));
  }
  const desk=el('div');desk.className='sf9-desk';tools.after(desk);
  const editor=el('div');editor.className='sf9-editor';desk.append(editor);editor.append(el('h3','Adviser comment'));
  const commentTerm=select(editor,'Grading period',['Term 1','Term 2','Term 3']);
  const remark=field(editor,'Comment',el('textarea'));remark.maxLength=400;remark.rows=3;
  const sharing=el('section');sharing.className='sf9-editor sf9-sharing';editor.after(sharing);
  sharing.append(el('h3','Parent grade review'));
  const receipt=el('p');receipt.setAttribute('role','status');sharing.append(receipt);
  let reports=[];
  function showReceipt(){
   const term=Number(commentTerm.value)+1;
   const report=reports.find(r=>r.term===term);
   const acknowledged=loaded&&report&&report.parents.length>0;
   sharing.dataset.state=acknowledged?'acknowledged':loaded&&report?'pending':'idle';
   receipt.replaceChildren(el('small','Term '+term),el('strong',!loaded?'Loading…':acknowledged?'Acknowledged':report?'Awaiting acknowledgement':'Not shared'));
   if(acknowledged)receipt.append(el('span',report.parents.join(', ')));
  }
  button(sharing,'Share term with parents',async()=>{
   if(!loaded||dirty)throw Error('Finish loading and save any comment before sharing.');
   const student=learnerId(),term=Number(commentTerm.value)+1;
   if(!await window.AppDialog.confirm('Share submitted grades and the saved comment for Term '+term+' with the approved parents of '+roster[Number(pick.value)].name+'?'))return;
   const result=await api('sf9/share',{year:year.id,student,term});
   if(seq===sequence&&learnerId()===student){reports=result.reports;showReceipt();}
  });
  const saved=new Map();let loaded=false;
  const learnerId=()=>roster[Number(pick.value)].id;
  const commentKey=()=>JSON.stringify([learnerId(),Number(commentTerm.value)+1]);
  function showRemark(){remark.value=saved.get(commentKey())?.remark||'';setDirty(false);showReceipt();}
  async function loadRemarks(){
   progress=null;signatories=null;submittedMonths=[];render();loaded=false;reports=[];showReceipt();remark.disabled=true;const student=learnerId();
   try{
    const data=await api('sf9/comments?'+new URLSearchParams({year:year.id,student}));
    if(seq!==sequence||student!==learnerId())return;
    for(let t=1;t<=3;t++)saved.delete(JSON.stringify([student,t]));
    for(const c of data.comments)saved.set(JSON.stringify([student,c.term]),c);
    progress=data.progress;signatories=data.signatories||null;submittedMonths=data.months||[];reports=data.reports||[];loaded=true;remark.disabled=false;showRemark();render();
   }catch(e){if(seq===sequence&&student===learnerId())notice.textContent=e.message;}
  }
  remark.oninput=()=>{setDirty(true);};
  guard(commentTerm,showRemark);guard(pick,loadRemarks);
  button(editor,'Save comment',async()=>{
   if(!loaded)throw Error('Wait for the learner’s comments to load.');
   const student=learnerId(),term=Number(commentTerm.value)+1,id=commentKey(),text=remark.value;
   const data=await api('sf9/comments',{year:year.id,student,term,revision:saved.get(id)?.revision||0,remark:text});
   if(seq!==sequence||student!==learnerId())return;
   for(const c of data.comments)saved.set(JSON.stringify([student,c.term]),c);
   if(id===commentKey()&&remark.value===text)setDirty(false);
   signatories=data.signatories||signatories;
   notice.textContent='Comment saved for Term '+term+'.';render();
  });
  button(actions,'Download SF9 Excel',async()=>{
   if(dirty)throw Error('Save your comment before generating the SF9.');
   const student=learnerId();
   const response=await staffRequest('/api/jhs-ecr/sf9/export?'+new URLSearchParams({year:year.id,student}));
   if(!response.ok)throw Error('Could not generate the SF9. Check your adviser session.');
   const url=URL.createObjectURL(await response.blob());
   const link=el('a');link.href=url;link.download='SF9-'+student.replace(/[^a-zA-Z0-9_-]/g,'_')+'.xlsx';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  });
  loadRemarks();
  const loadAttendance=button(actions,'Review attendance preparation',async()=>{
   if(loading)return;loading=true;notice.textContent='Loading reconciled attendance…';
   try{
    let failed=0;
    for(const m of months){
     if(seq!==sequence)return;
     try{
      const q=new URLSearchParams({month:m.id,gradeLevel:rows[0].grade,section:rows[0].section,mode:'OFFICIAL'});
      const r=await staffRequest('/api/sf2/preview?'+q);
      if(!r.ok)throw Error('Attendance unavailable');
      const data=await r.json();
      if(data.mode!=='OFFICIAL'||!Array.isArray(data.dates)||!Array.isArray(data.students))throw Error('Attendance unavailable');
      attendance.set(m.id,data);
     }catch{attendance.delete(m.id);failed++;}
     if(seq===sequence)render();
    }
    if(seq===sequence)notice.textContent=failed?failed+' month(s) could not be loaded. Retry or review SF2.':'Attendance preparation loaded. Check unresolved records.';
   }finally{loading=false;}
  });
  loadAttendance.type='button';
  const print=button(actions,'Print / Save PDF',()=>{
   if(!progress)throw Error('Wait for the submitted grades before printing.');
   const popup=window.open('','_blank');
   if(!popup)throw Error('Allow pop-ups to open the print preview.');
   popup.opener=null;
   const doc=popup.document;
   doc.title='SF9 draft – AttendiGo';
   const style=doc.createElement('style');
   style.textContent="@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{font:11px/1.45 Arial,sans-serif;color:#172536;background:#edf1f5;margin:0;padding:24px}article.sf9-preview{max-width:186mm;margin:0 auto!important;border:0!important;border-radius:0!important;padding:12mm!important;background:#fff!important;box-shadow:0 2px 16px #0002}.sf9-masthead{text-align:center;border-bottom:2px solid #233c59;padding-bottom:10px;margin-bottom:14px}.sf9-masthead p{font-weight:700;font-size:12px}.sf9-masthead small{color:#526171}h2{font-size:20px;margin:4px 0}h3{font-size:12px;border-bottom:1px solid #aab6c3;padding-bottom:4px;margin:14px 0 6px;break-after:avoid}p{margin:5px 0;overflow-wrap:anywhere}.sf9-details{display:grid;grid-template-columns:1fr 1fr;gap:8px 18px;margin:12px 0}.sf9-details dt{font-size:10px;color:#526171}.sf9-details dd{font-weight:700;margin:0;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;font-size:10px;table-layout:auto}th,td{border:1px solid #aab6c3;padding:5px 6px;text-align:center}th{background:#e8edf3;font-weight:700}th:first-child,td:first-child{text-align:left}tbody tr:nth-child(even){background:#f6f8fa}tr{break-inside:avoid}thead{display:table-header-group}.sf9-signatories{margin-top:24px;text-align:center;break-inside:avoid;gap:20px}.sf9-signatories>div{border-top:1px solid #526171;padding-top:5px;display:flex;flex-direction:column}.sf9-signatories dd{order:-1;text-transform:uppercase}.sf9-signatories>div:last-child{grid-column:1/-1;width:50%;justify-self:center}.sf9-signatories>div:last-child dd{visibility:hidden}button{display:block;margin:0 auto 16px;padding:10px 18px;border:0;border-radius:6px;background:#233c59;color:white;font-weight:700;cursor:pointer}@media print{button{display:none}body{margin:0;padding:0;background:#fff}article.sf9-preview{max-width:none;padding:0!important;box-shadow:none}article>div{overflow:visible!important}th{background:#eee!important}}";
   doc.head.append(style);
   const action=doc.createElement('button');action.textContent='Print / Save as PDF';action.onclick=()=>popup.print();
   doc.body.append(action,doc.importNode(card,true));popup.focus();
  });print.type='button';
  render();
 }

 function choose(){
  area.replaceChildren();
  const sf9=reportOnly;
  const advisory=sf9||modes[mode.value]==='My Advisory Class';
  term.parentElement.hidden=sf9;
  const list=classes.filter(c=>head||(advisory?c.advises:c.teaches));
  const classLabel=c=>[c.grade,c.section].join(' · ');
  const choices=advisory?[...new Set(list.map(classLabel))].map(label=>({label,rows:list.filter(c=>classLabel(c)===label)})):
   list.map(c=>{
    const label=classLabel(c)+' · '+c.subject;
    const duplicate=list.filter(other=>classLabel(other)===classLabel(c)&&other.subject===c.subject).length>1;
    return {label:duplicate?label+' · '+(c.departmentName||'Assigned department'):label,rows:[c]};
   });
  const pick=select(area,advisory?'Advisory section':'Assigned subject',choices.map(choice=>choice.label));
  async function load(){
   const seq=++sequence;work.hidden=true;work.replaceChildren();msg.textContent='Loading…';
   const rows=choices[Number(pick.value)]?.rows||[];
   if(!rows.length){msg.textContent='Select an assigned class.';return;}
   const key=c=>({year:year.id,grade:c.grade,section:c.section,subject:c.subject,dept:c.dept,...(c.subjectId?{subjectId:c.subjectId}:{}),term:Number(term.value)+1});
   try{
   if(sf9){await renderSf9(rows,key,seq);return;}
   const records=await Promise.all(rows.map(c=>api('record?'+new URLSearchParams(key(c)))));
   if(seq!==sequence)return;
   work.hidden=false;msg.textContent='';
   const r=records[0],base=key(rows[0]);
   const layouts=[];
   function addRosterControl(){
    const toolbar=el('div');toolbar.className='ecr-roster-toolbar';
    const view=el('div');view.className='ecr-learner-view';
    view.setAttribute('role','group');view.setAttribute('aria-label','Learner view');
    const choices=['Whole class','Group by sex'].map((label,index)=>{
     const choice=el('button',label);choice.type='button';
     choice.setAttribute('aria-pressed',String(grouped===Boolean(index)));
     choice.onclick=()=>{
      if(grouped===Boolean(index))return;
      grouped=Boolean(index);
      choices.forEach((item,i)=>item.setAttribute('aria-pressed',String(i===index)));
      for(const render of layouts)render();
     };
     view.append(choice);return choice;
    });
    const count=r.roster.length;
    const total=el('span',count+' '+(count===1?'learner':'learners'));
    total.className='ecr-roster-total';
    toolbar.append(total,view);work.append(toolbar);
   }
   function bindRoster(createGroup,appendLearner,reset,getLearners=()=>r.roster){
    const {normalizeSex,sexLabels,counts}=window.AttendigoRoster;
    function render(){
     const learners=getLearners();
     reset();
     if(!grouped||!learners.length){
      const container=createGroup();
      for(const learner of learners)appendLearner(container,learner);
      return;
     }
     const totals=counts(learners);
     const groups=new Map();
     for(const [sex,label] of Object.entries(sexLabels)){
      if(totals[sex])groups.set(sex,createGroup(label,totals[sex]));
     }
     for(const learner of learners)appendLearner(groups.get(normalizeSex(learner.sex)),learner);
    }
    layouts.push(render);render();return render;
   }
   function groupLabel(target,label,count){
    const text=el('span');text.className='ecr-group-label';
    const badge=el('span',count);badge.className='ecr-group-count';
    badge.setAttribute('aria-label',count+' '+(count===1?'learner':'learners'));
    text.append(el('strong',label),badge);target.append(text);
   }
   function groupTable(body,getLearners){
    const grid=body.parentElement;
    const rows=new Map(r.roster.map((learner,i)=>[learner.id,body.rows[i]]));
    const render=bindRoster((label,count)=>{
     const section=grid.createTBody();
     if(label){
      const header=el('th');groupLabel(header,label,count);
      header.scope='rowgroup';header.colSpan=grid.tHead.rows[0].cells.length;
      const row=section.insertRow();row.className='ecr-group-row';
      row.append(header);
     }
     return section;
    },(section,learner)=>section.append(rows.get(learner.id)),()=>{
     for(const section of [...grid.tBodies])section.remove();
    },getLearners);
    return {grid,render};
   }
   if(advisory){
    work.append(el('h2','Subject submissions'));
    addRosterControl();
    for(const [i,c] of rows.entries())work.append(el('p',c.subject+' · '+(records[i].submitted?'Submitted':'Awaiting grades')));
    const body=table(['Learner',...rows.map(c=>c.subject)]);
    for(const s of r.roster){const tr=learnerRow(body,s);for(const record of records)tr.insertCell().textContent=record.submitted?.[s.id]??'—';}
    attachScoreTable(work,groupTable(body).grid,'Submitted subject grades');
    return;
   }
   const heading=el('header');heading.className='ecr-subject';
   const identity=el('div');identity.append(el('p',base.grade+' · '+base.section+' · Term '+base.term),el('h2',base.subject));
   heading.append(identity);
   const recordState=el(!r.submitted&&!head?'button':'strong',r.submitted?'✓ Submitted · Official':'Draft · Confirmed by the server');
   if(recordState.tagName==='BUTTON'){recordState.type='button';recordState.style.fontWeight='700';}
   recordState.className='ecr-state';
   recordState.dataset.status=r.submitted?'submitted':'saved';
   heading.append(recordState);
   work.append(heading);
   const setRecordState=(label,state)=>{recordState.textContent=label;recordState.dataset.status=state;};
   if(r.weights){
    const distribution=el('div');distribution.className='ecr-weights';
    ['Written / oral work','Performance tasks','Examinations'].forEach((name,i)=>{
     const item=el('div');item.append(el('span',name),el('strong',r.weights[i]+'%'));distribution.append(item);
    });work.append(distribution);
   }else work.append(el('p','The Department Head must select the grading rule for this subject. Scores can be saved now.'));
   const labels=['Written or oral works','Product or performance tasks','Examinations'];
   if(head){
    if(r.weights){work.append(el('p',[r.ruleName,r.guideline].filter(Boolean).join(' · ')));return;}
    if(year.start!==2026)return;
    const options=['Choose a rule',...learningAreas.map(area=>area.name),'Program guideline'];
    const choice=select(work,'Which grading rule applies to '+rows[0].subject+'?',options);
    const info=el('p'),custom=el('div');work.append(info,custom);
    const reference=field(custom,'Program guideline or memorandum',input('text',''));reference.maxLength=250;
    const fields=labels.map(l=>field(custom,l+' (%)',input('number','')));
    const save=button(work,'Apply grading rule',async()=>{
     const ruleName=options[choice.value];
     const payload=ruleName==='Program guideline'?{guideline:reference.value,weights:fields.map(f=>Number(f.value))}:{};
     await api('record',{...base,ruleName,...payload});await load();
    });
    function preview(){
     const area=learningAreas[Number(choice.value)-1];
     custom.hidden=options[choice.value]!=='Program guideline';save.disabled=choice.value==='0';
     info.textContent=area?'Written / oral work '+area.weights[0]+'% · Performance tasks '+area.weights[1]+'% · Examinations '+area.weights[2]+'% · DepEd Order No. 015, s. 2026':
      custom.hidden?'Choose the learning area used for this subject across the department’s sections for this grade and school year.':'Use the documented program weights for subjects with the same ST1, ST2 and term exam split (30%, 30%, 40%).';
    }
    choice.onchange=preview;preview();return;
   }
   addRosterControl();
   function attachScoreTable(container,grid,title,{editor=false,termJump=false}={}){
    const scroll=el('div');scroll.className=editor?'ecr-table-scroll ecr-score-scroll':'ecr-table-scroll';
    // Reserve enough space for whole name words without sacrificing horizontal score scrolling.
    scroll.style.setProperty('--ecr-learner-width','clamp(9.75rem,38vw,15rem)');
    scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label',title);
    scroll.append(grid);
    const controls=el('nav');controls.className='ecr-column-controls';
    controls.setAttribute('aria-label','Scroll table columns');
    const toolbar=el('div');toolbar.className='ecr-table-toolbar';
    if(termJump)toolbar.append(el('h3','Scores and grades'));
    for(const [icon,label,direction] of [['←','Previous columns',-1],['→','Next columns',1]]){
     const step=button(controls,icon,()=>scroll.scrollBy({left:direction*Math.max(96,scroll.clientWidth/2)}));
     step.classList.add('ecr-column-step');
     step.setAttribute('aria-label',label);step.title=label;
    }
    if(termJump)button(controls,'Jump to term grade',()=>{scroll.scrollLeft=scroll.scrollWidth;}).classList.add('ecr-grade-jump');
    toolbar.append(controls);
    container.append(toolbar,scroll);
   }
   function classSheet(container){
    const panel=el('section');panel.className='grade-sheet';
    const bands=[
     {label:'Highest honors range · 98–100',key:'highest',min:98,max:100},
     {label:'High honors range · 95–97',key:'high',min:95,max:97},
     {label:'Honors range · 90–94',key:'honors',min:90,max:94},
     {label:'Passing · 75–89',key:'passing',min:75,max:89},
     {label:'Below passing · Under 75',key:'below',min:0,max:74},
     {label:'Incomplete',key:'incomplete'}
    ];
    const bandFor=grade=>Number.isFinite(grade)?bands.find(band=>grade>=band.min&&grade<=band.max):bands.at(-1);
    const grades=new Map(r.roster.map(({id})=>[id,r.submitted?r.submitted[id]:r.details?.[id]?.grade]));
    // Class performance summary strip (this subject only).
    const summaryStrip=el('div');summaryStrip.className='ecr-summary-strip';
    const honorsCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g>=90;}).length;
    const passingCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g>=75&&g<90;}).length;
    const belowCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g<75;}).length;
    const incompleteCount=r.roster.filter(({id})=>!Number.isFinite(grades.get(id))).length;
    for(const [label,count,tone] of [['Honors (90–100)',honorsCount,'honors'],['Passing (75–89)',passingCount,'passing'],['Below 75',belowCount,'below'],['Incomplete',incompleteCount,'incomplete']]){
     const stat=el('div');stat.className='ecr-summary-stat';stat.dataset.band=tone;
     stat.append(el('span',label),el('strong',String(count)));
     summaryStrip.append(stat);
    }
    panel.append(summaryStrip);
    const filters=el('div');filters.className='ecr-grade-filters';
    const search=field(filters,'Find learner',input('search',''));
    search.placeholder='Search name or ID…';
    search.className='ecr-learner-search';
    const filter=select(filters,'Filter by term grade',['All learners',...bands.map(band=>band.label)]);
    filter.setAttribute('aria-label','Filter by term grade');
    const note=el('p','This subject only. Official honors use grades across subjects.');
    filter.setAttribute('aria-describedby','ecrGradeFilterNote');note.id='ecrGradeFilterNote';
    const status=el('p');status.setAttribute('role','status');status.className='ecr-grade-filter-status';
    filters.append(note,status);panel.append(filters);
    function filteredLearners(){
     const band=bands[Number(filter.value)-1];
     const termQuery=search.value.trim().toLowerCase();
     let learners=r.roster;
     if(termQuery)learners=learners.filter(l=>l.name.toLowerCase().includes(termQuery)||String(l.id).toLowerCase().includes(termQuery));
     if(band){
      learners=learners.filter(({id})=>bandFor(grades.get(id))===band);
      const direction=band.key==='below'?1:-1;
      if(band.key!=='incomplete')learners=learners.slice().sort((a,b)=>direction*(grades.get(a.id)-grades.get(b.id)));
     }
     status.textContent=(band||termQuery)
      ?(learners.length?learners.length+' of '+r.roster.length+' learners':'No learners match the current filter.')
      :'';
     return learners;
    }
    const activities=r.activities.slice().sort((a,b)=>a.kind-b.kind);
    const body=table(['Learner',...activities.map(a=>a.title),'Written total','Performance total','Written points','Performance points','Exam points','Initial grade','Term grade']);
    const headers=body.parentElement.tHead.rows[0].cells;
    activities.forEach((activity,index)=>{
     const header=headers[index+1];header.classList.add('ecr-assessment-column');
     const points=el('small','Out of '+activity.max);header.append(points);
     if(!r.submitted)button(header,'Edit',()=>edit(activity.kind,activity)).setAttribute('aria-label','Edit scores for '+activity.title);
    });
    for(const learner of r.roster){
     const tr=learnerRow(body,learner),d=r.details?.[learner.id];
     const totals=[0,1].map(kind=>{
      const items=activities.filter(a=>a.kind===kind);
      if(!items.length||items.some(a=>!Object.hasOwn(a.scores,learner.id)))return 'Pending';
      return items.reduce((n,a)=>n+a.scores[learner.id],0)+' / '+items.reduce((n,a)=>n+a.max,0);
     });
     const values=[...activities.map(a=>a.scores[learner.id]??'Pending'),...totals,...[0,1,2].map(i=>d?d.points[i].toFixed(2):'—'),d?d.initialGrade.toFixed(2):'—'];
     for(const v of values)tr.insertCell().textContent=v;
     const grade=grades.get(learner.id),band=bandFor(grade);
     const cell=tr.insertCell();
     const score=el('span',grade??'Incomplete');score.className='ecr-grade-badge';
     if(band){
      score.dataset.band=band.key;
      cell.setAttribute('aria-label',grade==null?'Incomplete':grade+' · '+band.label);
     }
     cell.append(score);
    }
    const {grid,render}=groupTable(body,filteredLearners);
    attachScoreTable(panel,grid,'Whole-class grade sheet',{termJump:true});
    const onFilterChange=()=>{render();grid.parentElement.scrollTop=0;};
    filter.onchange=onFilterChange;
    search.oninput=onFilterChange;
    container.append(panel);
   }
   if(r.submitted){
    const results=el('section');results.className='ecr-results';
    results.append(el('h3','Submitted grades'));
    const rosterResults=el('div');results.append(rosterResults);
    const entries=new Map();
    for(const learner of r.roster){
     const detail=el('details'),line=el('summary');
     const grade=r.submitted[learner.id];
     line.append(el('strong',learner.name),el('b',grade??'—'));
     const affordance=el('span','⌄');affordance.setAttribute('aria-hidden','true');line.append(affordance);
     detail.append(line);
     const body=table(['Assessment','Score']);
     detail.append(body.parentElement);
     for(const a of r.activities){const tr=body.insertRow();tr.insertCell().textContent=a.title;tr.insertCell().textContent=(a.scores[learner.id]??'—')+' / '+a.max;}
     entries.set(learner.id,detail);
    }
    bindRoster((label,count)=>{
     const section=el('div');
     if(label){const heading=el('h4');heading.className='ecr-group-heading';groupLabel(heading,label,count);section.append(heading);}
     rosterResults.append(section);return section;
    },(section,learner)=>section.append(entries.get(learner.id)),()=>rosterResults.replaceChildren());
    work.append(results);
    const all=el('details');all.className='ecr-comparison';all.append(el('summary','Compare assessments across the class'));work.append(all);
    classSheet(all);return;
   }
   const form=el('div');
   const summary=el('div');
   gradePlanner(work);
   work.append(form,summary);
   const missing=components.filter((_,i)=>!r.activities.some(a=>a.kind===i));
   const gaps=r.activities.filter(a=>r.roster.some(s=>!Object.hasOwn(a.scores,s.id)));
   // Explain the existing submission blockers without changing enrollment or grading rules.
   const issues=[];
   if(!r.roster.length)issues.push({
    title:'No learners found in this class record',
    detail:'Ask the School Admin to verify enrollment and section assignment for '+base.grade+' – '+base.section+', then reload this record.',
    action:'Reload record',reload:true
   });
   if(missing.length)issues.push({
    title:'Required assessments missing',
    detail:'Add: '+missing.join(', ')+'.',
    action:'Open assessments',view:0
   });
   if(gaps.length)issues.push({
    title:'Learner scores missing',
    detail:gaps.map(a=>{
     const count=r.roster.filter(s=>!Object.hasOwn(a.scores,s.id)).length;
     return a.title+' ('+count+' missing '+(count===1?'score':'scores')+')';
    }).join('; ')+'.',
    action:gaps.length===1?'Enter missing scores':'Review assessments',view:0,
    activity:gaps.length===1?gaps[0]:null
   });
   if(!r.weights)issues.push({
    title:'Grading rule not confirmed',
    detail:'Ask the Department Head to apply the grading rule for this subject, then reload this record.',
    action:'Reload record',reload:true
   });
   // The existing grade-null guard also needs an explanation when all other checks pass.
   const ungraded=r.roster.filter(s=>r.grades[s.id]==null);
   if(!issues.length&&ungraded.length)issues.push({
    title:'Some term grades are not available',
    detail:ungraded.length+' '+(ungraded.length===1?'learner has':'learners have')+' no calculated term grade. Review saved scores or ask the School Admin for assistance.',
    action:'Open grade sheet',view:1
   });
   if(issues.length)setRecordState('Draft · Review requirements','incomplete');
   function gradePlanner(container){
    if(!r.roster.length)return;
    const panel=el('details');panel.className='assessment-section ecr-grade-planner';
    const toggle=el('summary','Check a target grade');toggle.className='assessment-heading';
    const body=el('div');body.className='ecr-planner-fields';
    body.append(el('p','Uses saved scores.'));
    panel.append(toggle,body);container.append(panel);
    const learner=select(body,'Learner',r.roster.map(s=>s.name));
    learner.setAttribute('aria-label','Learner');
    const target=field(body,'Target term grade',input('number',85));target.min=60;target.max=100;target.step=1;
    const projection=field(body,'What-if only: ST2 will not be conducted',input('checkbox'));projection.disabled=r.activities.some(a=>a.kind===3);
    const result=el('div');result.setAttribute('aria-live','polite');body.append(result);
    function update(){
     const id=r.roster[Number(learner.value)].id,goal=target.valueAsNumber;
     const omitST2=projection.checked&&!projection.disabled;
     const current=breakdown(r.activities,id,r.weights,{omitST2});
     result.replaceChildren(el('strong',(omitST2?'Projection only · ':'Current draft grade · ')+(current?.grade??'Incomplete')));
     if(omitST2)result.append(el('p','Simulation only. ST1 and the term examination retain their relative 30:40 proportions. Official grading weights, scores and submission requirements do not change.'));
     if(!Number.isInteger(goal)||goal<60||goal>100){result.append(el('p','Enter a whole target grade from 60 to 100.'));return;}
     if(!r.weights){result.append(el('p','Grading weights must be confirmed first.'));return;}
     const missingKinds=components.filter((_,i)=>!(omitST2&&i===3)&&!r.activities.some(a=>a.kind===i));
     const pending=r.activities.filter(a=>!Object.hasOwn(a.scores,id));
     if(missingKinds.length)result.append(el('p','Missing assessments: '+missingKinds.join(', ')));
     if(pending.length)result.append(el('p','Awaiting scores: '+pending.map(a=>a.title).join(', ')));
     if(missingKinds.length||pending.length>1){
      if(pending.length>1)result.append(el('p','Enter remaining pending scores until at most one assessment is missing to calculate a single-assessment target.'));
      return;
     }
     if(current&&current.grade>=goal){result.append(el('p','Target reached.'));return;}
     const options=[];
     for(const a of (pending.length?pending:r.activities)){
      const scenario={...a,scores:{[id]:a.max}};
      const records=r.activities.map(item=>item===a?scenario:item);
      function gradeAt(score){scenario.scores[id]=score;return breakdown(records,id,r.weights,{omitST2})?.grade;}
      if(!(gradeAt(a.max)>=goal))continue;
      let lo=0,hi=Math.ceil(a.max);
      while(lo<hi){const mid=Math.floor((lo+hi)/2);if(gradeAt(mid)>=goal)hi=mid;else lo=mid+1;}
      const needed=Math.min(lo,a.max);
      options.push({a,needed,grade:gradeAt(needed)});
     }
     if(!options.length){result.append(el('p','No single assessment can reach this target with the other scores held fixed.'));return;}
     result.append(el('p','Each example changes one assessment. Estimates use whole points or the assessment maximum.'));
     const list=el('ul');result.append(list);
     for(const {a,needed,grade} of options){
      const before=a.scores[id]??'Pending';
      list.append(el('li',a.title+' · '+before+' → '+needed+' / '+a.max+' · projected grade '+grade));
     }
    }
    learner.onchange=update;target.oninput=update;projection.onchange=update;panel.ontoggle=()=>{if(panel.open)update();};
   }
   let activeView=r.activities.length?1:0;
   function overview(){
    layouts.length=0;
    form.replaceChildren();form.oninput=null;summary.replaceChildren();setDirty(false);
    setRecordState(issues.length?'Draft · Review requirements':navigator.onLine===false?'Draft · Connect to submit':'Draft · Ready to submit',issues.length?'incomplete':navigator.onLine===false?'offline':'saved');
    recordState.disabled=false;
    const nav=el('nav');nav.className='record-nav';nav.setAttribute('aria-label','Class record views');
    const assessmentPane=el('div'),sheetPane=el('div'),termPane=el('div');
    assessmentPane.className='assessment-grid';termPane.className='term-pane';
    const panes=[assessmentPane,sheetPane,termPane];
    const views=['Assessments','Grade sheet','Term grades'];
    const switches=views.map((label,index)=>{
     const b=el('button',label);b.type='button';
     b.onclick=()=>{
      activeView=index;
      panes.forEach((pane,i)=>{pane.hidden=i!==index;switches[i].setAttribute('aria-pressed',String(i===index));});
     };
     nav.append(b);return b;
    });
    function openView(index){
     switches[index].click();
     switches[index].focus({preventScroll:true});
     nav.scrollIntoView({block:'nearest'});
    }
    let checklist=null;
    function reviewRequirements(){
     if(!checklist){openView(2);return;}
     checklist.focus({preventScroll:true});
     checklist.scrollIntoView({block:'nearest'});
    }
    if(issues.length){
     checklist=el('section');checklist.className='assessment-section';
     checklist.id='ecr-submission-requirements';checklist.tabIndex=-1;
     checklist.setAttribute('aria-labelledby','ecr-submission-heading');
     checklist.style.marginBottom='1rem';
     const checklistHeading=el('div');checklistHeading.className='assessment-heading';
     const title=el('h3','Before submitting term grades');title.id='ecr-submission-heading';
     checklistHeading.append(title);checklist.append(checklistHeading);
     for(const issue of issues){
      const row=el('div');row.className='assessment-entry';row.style.flexWrap='wrap';
      const info=el('div');info.style.flex='1 1 15rem';info.style.minWidth='0';
      const description=el('small',issue.detail);description.style.overflowWrap='anywhere';
      info.append(el('strong',issue.title),description);row.append(info);
      const action=button(row,issue.action,async()=>{
       if(issue.reload){await load();return;}
       if(issue.activity){activeView=0;edit(issue.activity.kind,issue.activity);return;}
       openView(issue.view);
      });
      action.type='button';action.setAttribute('aria-label',issue.action+' – '+issue.title);
      action.style.whiteSpace='normal';action.style.maxWidth='100%';
      checklist.append(row);
     }
     summary.append(checklist);recordState.setAttribute('aria-controls',checklist.id);
    }else recordState.removeAttribute('aria-controls');
    recordState.onclick=reviewRequirements;
    summary.append(nav,...panes);classSheet(sheetPane);switches[activeView].click();
    const groups=['Written or oral work','Performance tasks','Examinations'].map((name,i)=>{
     const group=el('section');group.className='assessment-section';
     const heading=el('div');heading.className='assessment-heading';
     heading.append(el('h3',name));
     if(i<2)button(heading,i===0?'＋ Add written work':'＋ Add task',()=>edit(i));
     group.append(heading);assessmentPane.append(group);return group;
    });
    components.forEach((name,kind)=>{
     const group=groups[Math.min(kind,2)];
     const saved=r.activities.filter(a=>a.kind===kind);
     if(!saved.length){
      if(kind<2){group.append(el('p','No assessments yet.'));return;}
      const row=el('div');row.className='assessment-entry';row.append(el('strong',name));
      button(row,'＋ Add',()=>edit(kind)).setAttribute('aria-label','Add '+name);
      group.append(row);return;
     }
     for(const a of saved){
      const pending=r.roster.filter(s=>!Object.hasOwn(a.scores,s.id));
      const row=el('div');row.className='assessment-entry';
      const info=el('div');info.append(el('strong',a.title));
      const count=pending.length;
      info.append(el('small',(kind>=2?name+' · ':'')+a.max+' points · '+(count?count+' missing '+(count===1?'score':'scores'):'Scores saved')));
      for(const learner of pending){
       const note=a.followUp?.[learner.id];
       if(note)info.append(el('p',learner.name+' · '+(note.status==='makeup'?'Make-up scheduled · '+note.date:'Awaiting submission')));
      }
      row.append(info);button(row,'Edit',()=>edit(kind,a)).setAttribute('aria-label','Edit '+a.title);
      group.append(row);
     }
    });
    termPane.append(el('h3','Term grades'));
    if(issues.length){
     termPane.append(el('p','Grade submission is unavailable until the requirements above are resolved.'));
     button(termPane,'Review submission requirements',reviewRequirements).type='button';
    }else termPane.append(el('p','All required assessments and scores are present. Submit when ready; an online connection is required.'));
    const t=table(['Learner','Saved term grade']);termPane.append(t.parentElement);
    for(const s of r.roster){const tr=learnerRow(t,s);tr.insertCell().textContent=r.grades[s.id]??'Incomplete';}
    groupTable(t);
    const submit=button(termPane,'Submit term grades',async()=>{
     if(navigator.onLine===false)throw Error('Official grade submission requires an online connection and server confirmation. Offline drafts are never submitted automatically.');
     if(!await window.AppDialog.confirm('Submit saved term grades to the class adviser and close this record for editing?'))return;
     await api('record',{...base,revision:r.revision,submit:true});await load();
    });
    submit.disabled=!!issues.length||r.roster.some(s=>r.grades[s.id]==null);
    if(submit.disabled){submit.style.opacity='.48';submit.style.cursor='default';}
   }
   function edit(kind,a){
    layouts.length=0;
    summary.replaceChildren();form.replaceChildren();msg.textContent='';
    recordState.disabled=true;recordState.onclick=null;recordState.removeAttribute('aria-controls');
    setRecordState('Draft · Editing assessment',issues.length?'incomplete':'saved');
    const editor=el('header');editor.className='ecr-editor-heading';
    editor.append(el('h3',a?'Edit '+a.title:'New assessment'));
    const back=button(editor,'Back to class record',async()=>{
     if(await discard()){overview();summary.querySelector('[aria-pressed="true"]').focus();}
    });
    back.type='button';
    const fields=el('div');fields.className='ecr-editor-fields';
    const editorFilterBar=el('div');editorFilterBar.className='ecr-grade-filters ecr-editor-search-bar';
    const editorSearch=field(editorFilterBar,'Find learner',input('search',''));
    editorSearch.placeholder='Filter by name or ID…';
    const missingOnly=field(editorFilterBar,'Missing scores only',input('checkbox'));
    form.append(editor,fields,editorFilterBar);
    const title=field(fields,'Assessment name',input('text',a?.title));title.placeholder=kind===0?'Example: Quiz 2 – Identifying Bias':'Enter a title';
    const category=select(fields,'Component',components);category.value=kind;
    for(const o of category.options)o.disabled=Number(o.value)>=2&&r.activities.some(x=>x.kind===Number(o.value)&&x.id!==a?.id);
    const max=field(fields,'Highest possible score',input('number',a?.max));max.inputMode='decimal';max.step='any';
    const others=r.activities.filter(item=>item.id!==a?.id).sort((x,y)=>x.kind-y.kind);
    const t=table(['Learner','Draft term grade',a?.title||'New score',...others.map(item=>item.title+' / '+item.max)]);
    const previews=new Map();
    const scores=new Map();
    const followUps=new Map();
    const rowByLearner=new Map();
    for(const s of r.roster){
     const tr=learnerRow(t,s);
     rowByLearner.set(s.id,tr);
     previews.set(s.id,tr.insertCell());
     const cell=tr.insertCell();
     const n=input('number',a?.scores[s.id]);n.min=0;n.step='any';n.inputMode='decimal';n.enterKeyHint='next';n.className='ecr-score-input';n.setAttribute('aria-label',s.name+' score');cell.append(n);scores.set(s.id,n);
     for(const item of others)tr.insertCell().textContent=item.scores[s.id]??'Pending';
     const note=a?.followUp?.[s.id];
     const box=el('div');cell.append(box);
     const status=select(box,'Follow-up',['Choose if needed','Awaiting submission','Make-up scheduled']);
     status.value=note?.status==='makeup'?2:note?.status==='awaiting'?1:0;
     const date=field(box,'Make-up date',input('date',note?.date));
     function update(){
      box.hidden=n.value!=='';
      date.parentElement.style.display=status.value==='2'?'inline-grid':'none';
     }
     n.oninput=()=>{update();refreshGrade(s.id,n);};status.onchange=update;update();
     followUps.set(s.id,{status,date});
    }
    const {grid}=groupTable(t);
    attachScoreTable(form,grid,'Learner scores and draft term grades',{editor:true});
    function applyEditorFilter(){
     const q=editorSearch.value.trim().toLowerCase();
     const onlyMissing=missingOnly.checked;
     for(const s of r.roster){
      const tr=rowByLearner.get(s.id);
      if(!tr)continue;
      const matchesText=!q||s.name.toLowerCase().includes(q)||String(s.id).toLowerCase().includes(q);
      const matchesMissing=!onlyMissing||scores.get(s.id)?.value==='';
      tr.hidden=!(matchesText&&matchesMissing);
     }
    }
    editorSearch.oninput=applyEditorFilter;
    missingOnly.onchange=applyEditorFilter;
    function refreshGrade(id,score){
      const possible=Number(max.value);
      const value=Number(score.value);
      const valid=score.value!==''&&possible>0&&value>=0&&value<=possible;
      const outOfRange=score.value!==''&&possible>0&&!valid;
      score.setAttribute('aria-invalid',outOfRange?'true':'false');
      const draft={kind:Number(category.value),max:possible,scores:{[id]:value}};
      const detail=valid&&breakdown([...others,draft],id,r.weights);
      const saved=r.grades?.[id];
      let display=detail?String(detail.grade):'Incomplete';
      if(outOfRange)display='Enter 0–'+possible;
      else if(detail&&saved!=null&&saved!==detail.grade)display=detail.grade+' (was '+saved+')';
      previews.get(id).textContent=display;
    }
    function refreshGrades(){for(const [id,score] of scores)refreshGrade(id,score);}
    refreshGrades();
    form.oninput=event=>{
     if(event.target===editorSearch||event.target===missingOnly)return;
     setDirty(true);
     setRecordState('Unsaved changes','unsaved');
     if(event.target===max||event.target===category)refreshGrades();
    };
    const id=a?.id||crypto.randomUUID();
    const inlineStatus=el('p');inlineStatus.className='ecr-inline-status';inlineStatus.setAttribute('role','status');
    const actions=el('div');actions.className='ecr-editor-actions';form.append(inlineStatus,actions);
    const reloadConflictBtn=button(actions,'Reload latest record',async()=>{setDirty(false);await load();});
    reloadConflictBtn.hidden=true;
    const saveBtn=button(actions,a?'Save changes':'Save new assessment',async()=>{
     inlineStatus.textContent='';reloadConflictBtn.hidden=true;
     const possible=Number(max.value);
     for(const [learner,n] of scores){
      if(n.value!==''){
       const val=Number(n.value);
       if(!Number.isFinite(possible)||possible<=0||!Number.isFinite(val)||val<0||val>possible){
        n.focus();inlineStatus.textContent='Check highlighted scores (must be between 0 and '+max.value+').';return;
       }
      }
     }
     const followUp=Object.create(null);
     for(const [learner,{status,date}] of followUps){
      if(scores.get(learner).value!==''||status.value==='0')continue;
      if(status.value==='2'&&!date.value){date.focus();inlineStatus.textContent='Choose the make-up date before saving.';return;}
      followUp[learner]=status.value==='2'?{status:'makeup',date:date.value}:{status:'awaiting'};
     }
     const activityPayload={id,followUp,title:title.value,kind:Number(category.value),max:Number(max.value),scores:Object.fromEntries([...scores].filter(([,n])=>n.value!=='').map(([lid,n])=>[lid,Number(n.value)]))};
     const draftPayload={...base,revision:r.revision,policyVersion:r.policyVersion??null,activity:activityPayload};
     try{
      if(navigator.onLine===false)throw Object.assign(Error('Device is offline.'),{networkFailure:true});
      await api('record',draftPayload);
      setDirty(false);await load();
      if(!msg.textContent)msg.textContent='Confirmed by the server · Saved '+title.value+'.';
     }catch(err){
      if(err?.networkFailure&&window.AttendigoOffline?.enqueueOperation){
       try{
        await window.AttendigoOffline.enqueueOperation({
         type:'JHS_ECR_ACTIVITY',
         operationId:crypto.randomUUID(),
         payload:draftPayload
        });
        setDirty(false);
        setRecordState('Saved on this device · Waiting to synchronize (draft only)','offline');
        inlineStatus.textContent='Saved on this device · Waiting to synchronize. Drafts never become official submitted grades automatically.';
        msg.textContent='Saved on this device · Waiting to synchronize ('+title.value+' draft).';
        return;
       }catch(queueErr){
        setRecordState('Unable to save','error');
        inlineStatus.textContent='Unable to save on this device: '+(queueErr?.message||'Reconnect and retry.');
        return;
       }
      }
      if(err?.status===409){
       setRecordState('Needs authorized review · Record changed','conflict');
       inlineStatus.textContent=err.message;
       reloadConflictBtn.hidden=false;
       return;
      }
      setRecordState('Unable to save','error');
      inlineStatus.textContent=err?.message||'Unable to save this assessment.';
     }
    });
    saveBtn.dataset.ecrSave='true';
    // Opening an editor must not summon the large iPad keyboard before a field is tapped.
    if(!navigator.maxTouchPoints&&!window.matchMedia('(pointer: coarse)').matches)title.focus();
   }
   overview();
   }catch(e){if(seq===sequence)msg.textContent=e.message;}
  }
  guard(pick,load);guard(term,load);if(reportOnly)sf9Refresh=()=>{if(!dirty)load();};load();
 }
 guard(mode,choose);choose();return true;
 }catch(e){msg.textContent=e.message;return false;}
}
let ecrMounted=false,sf9Mounted=false,sf9Refresh=null,ecrKeyboardInstalled=false;
const ecrDirtyFlags={ecr:false,sf9:false};
window.addEventListener('beforeunload',e=>{if(ecrDirtyFlags.ecr||ecrDirtyFlags.sf9){e.preventDefault();e.returnValue='';}});
window.AttendigoEcrHasUnsavedChanges=()=>Boolean(ecrDirtyFlags.ecr||ecrDirtyFlags.sf9);
function openEcr(){
 if(ecrMounted)return;
 ecrMounted=true;
 document.querySelector('#ecrMessage').textContent='Loading class records…';
 mountEcr().then(ok=>{if(!ok)ecrMounted=false;});
}
function openSf9(){
 if(sf9Mounted){sf9Refresh?.();return;}
 sf9Mounted=true;
 document.getElementById('sf9Message').textContent='Loading SF9 reports…';
 mountEcr(true).then(ok=>{if(!ok)sf9Mounted=false;});
}
document.addEventListener('attendigo:open-ecr',openEcr);
document.addEventListener('attendigo:open-sf9',openSf9);
if(document.getElementById('ecrView')?.hidden===false)openEcr();
if(document.getElementById('sf9View')?.hidden===false)openSf9();
