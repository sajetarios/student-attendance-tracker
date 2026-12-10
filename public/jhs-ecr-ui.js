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

const ECR_ICONS=Object.freeze({
 bookOpen:[['path',{d:'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z'}],['path',{d:'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'}]],
 pen:[['path',{d:'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z'}]],
 layers:[['path',{d:'m12 2 9 5-9 5-9-5 9-5Z'}],['path',{d:'m3 12 9 5 9-5'}],['path',{d:'m3 17 9 5 9-5'}]],
 clipboardCheck:[['rect',{x:'8',y:'2',width:'8',height:'4',rx:'1'}],['path',{d:'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'}],['path',{d:'m9 14 2 2 4-4'}]],
 users:[['path',{d:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],['circle',{cx:'9',cy:'7',r:'4'}],['path',{d:'M22 21v-2a4 4 0 0 0-3-3.87'}],['path',{d:'M16 3.13a4 4 0 0 1 0 7.75'}]],
 calendar:[['rect',{x:'3',y:'4',width:'18',height:'18',rx:'2'}],['path',{d:'M16 2v4M8 2v4M3 10h18'}]],
 checkCircle:[['circle',{cx:'12',cy:'12',r:'10'}],['path',{d:'m9 12 2 2 4-4'}]],
 alertCircle:[['circle',{cx:'12',cy:'12',r:'10'}],['path',{d:'M12 8v4M12 16h.01'}]],
 alertTriangle:[['path',{d:'m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'}],['path',{d:'M12 9v4M12 17h.01'}]],
 minusCircle:[['circle',{cx:'12',cy:'12',r:'10'}],['path',{d:'M8 12h8'}]],
 clock:[['circle',{cx:'12',cy:'12',r:'10'}],['path',{d:'M12 6v6l4 2'}]],
 cloudCheck:[['path',{d:'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z'}],['path',{d:'m9 14 2 2 4-4'}]],
 cloudOff:[['path',{d:'m2 2 20 20'}],['path',{d:'M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193'}],['path',{d:'M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07'}]],
 refresh:[['path',{d:'M3 12a9 9 0 0 1 15.36-6.36L21 8'}],['path',{d:'M21 3v5h-5'}],['path',{d:'M21 12a9 9 0 0 1-15.36 6.36L3 16'}],['path',{d:'M8 16H3v5'}]],
 clipboardList:[['rect',{x:'8',y:'2',width:'8',height:'4',rx:'1'}],['path',{d:'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'}],['path',{d:'M12 11h4M12 16h4M8 11h.01M8 16h.01'}]],
 table:[['rect',{x:'3',y:'3',width:'18',height:'18',rx:'2'}],['path',{d:'M3 9h18M3 15h18M9 3v18'}]],
 graduationCap:[['path',{d:'M22 10v6M2 10l10-5 10 5-10 5Z'}],['path',{d:'M6 12v5c3 3 9 3 12 0v-5'}]],
 plus:[['path',{d:'M12 5v14M5 12h14'}]],
 edit:[['path',{d:'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z'}]],
 chevronDown:[['path',{d:'m6 9 6 6 6-6'}]],
 arrowLeft:[['path',{d:'m12 19-7-7 7-7'}],['path',{d:'M19 12H5'}]],
 arrowRight:[['path',{d:'M5 12h14'}],['path',{d:'m12 5 7 7-7 7'}]],
 target:[['circle',{cx:'12',cy:'12',r:'10'}],['circle',{cx:'12',cy:'12',r:'6'}],['circle',{cx:'12',cy:'12',r:'2'}]],
 lock:[['rect',{x:'3',y:'11',width:'18',height:'11',rx:'2'}],['path',{d:'M7 11V7a5 5 0 0 1 10 0v4'}]],
 send:[['path',{d:'m22 2-7 20-4-9-9-4Z'}],['path',{d:'M22 2 11 13'}]],
 save:[['path',{d:'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z'}],['path',{d:'M17 21v-8H7v8M7 3v5h8'}]],
 shieldAlert:[['path',{d:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'}],['path',{d:'M12 8v4M12 16h.01'}]]
});

function ecrIcon(name,extraClass=''){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');
 svg.setAttribute('aria-hidden','true');
 svg.setAttribute('focusable','false');
 svg.classList.add('ecr-ico');
 if(extraClass)svg.classList.add(extraClass);
 for(const [tag,attrs] of (ECR_ICONS[name]||[])){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);
  svg.append(node);
 }
 return svg;
}

async function mountEcr(reportOnly=false){
 const prefix=reportOnly?'sf9':'ecr';
 const controls=document.getElementById(prefix+'Controls'),work=document.getElementById(prefix+'Work'),msg=document.getElementById(prefix+'Message');
 controls.replaceChildren();work.replaceChildren();work.hidden=true;
 if(!document.querySelector('link[data-academic-register]')){
  const style=document.createElement('link');style.dataset.academicRegister='true';
  style.rel='stylesheet';style.href='/jhs-ecr-register.css?v=20';document.head.append(style);
 }
 if(!reportOnly&&!ecrKeyboardInstalled){installEcrKeyboardSupport(document.querySelector('#ecrView'));ecrKeyboardInstalled=true;}
 const policy=window.AttendigoJhsGradePolicy;
 if(!policy){msg.textContent='Refresh the dashboard to load the current grading calculator.';return false;}
 const {breakdown,evaluateSubmissionReadiness}=policy;
 const classificationApi=window.AttendigoSubjectClassification||null;
 function resolveClassCategory(cls){
  if(classificationApi?.resolveEffectiveCategory){
   return classificationApi.resolveEffectiveCategory({
    subjectCategory:cls?.subjectCategory||null,
    subjectName:cls?.subject||'',
    hasAuthoritativeCatalog:Boolean(cls?.subjectCategory)
   });
  }
  const cat=String(cls?.subjectCategory||'').toUpperCase();
  if(cat==='LEARNING_INTERVENTION'||cat==='GUIDANCE_PROGRAM')return cat;
  return 'ACADEMIC_SUBJECT';
 }
 const isAcademicClass=cls=>resolveClassCategory(cls)==='ACADEMIC_SUBJECT';
 function makeCategoryBadge(category){
  const badge=document.createElement('span');
  badge.className='ecr-cat-badge';
  badge.dataset.category=category;
  badge.textContent=category==='LEARNING_INTERVENTION'?'Learning Intervention':category==='GUIDANCE_PROGRAM'?'Guidance Program':'Academic Subject';
  return badge;
 }
 const staff=await window.attendigoStaffIdentity;
 if(!staff?.schoolId||!staff?.userId){msg.textContent='Refresh the dashboard to open this workspace.';return false;}
 if(reportOnly&&staff.role!=='TEACHER'){msg.textContent='SF9 is available only to assigned class advisers.';return false;}
 const owner=String(staff.schoolId)+':'+String(staff.userId);
 const viewStorageKey='attendigo.ecr.learnerView:'+owner;
 if(ecrSessionCache.owner!==owner){
  ecrSessionCache.owner=owner;
  ecrSessionCache.classesPayload=null;
  ecrSessionCache.records.clear();
 }
 function isOfflineNow(){
  if(navigator.onLine===false)return true;
  const conn=window.AttendigoConnectivity?.getState?.();
  if(conn&&!conn.online)return true;
  if(window.AttendigoInlineOffline?.active?.())return true;
  return false;
 }
 function offlineNetworkError(isWrite=false){
  const err=Error(isWrite
   ?'Could not reach the school server to confirm this change.'
   :'Could not reach AttendiGo. Connect to the internet and retry.');
  err.networkFailure=true;
  return err;
 }
 async function staffRequest(url,options={}){
  const headers=new Headers(options.headers);
  headers.set('X-Attendigo-Queue-Owner',owner);
  const isGet=!options.method||options.method==='GET';
  const controller=isGet&&!options.signal&&typeof AbortController==='function'?new AbortController():null;
  const timer=controller?setTimeout(()=>controller.abort(),12000):null;
  try{return await fetch(url,{...options,headers,credentials:'same-origin',cache:'no-store',...(controller?{signal:controller.signal}:{})});}
  catch{
   throw offlineNetworkError(options.method==='POST');
  }finally{if(timer!==null)clearTimeout(timer);}
 }
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
 function setMessage(text,tone=''){
  msg.textContent=text||'';
  if(tone&&text)msg.dataset.tone=tone;
  else delete msg.dataset.tone;
 }
 function field(parent,title,node){const label=el('label',title);label.append(node);parent.append(label);return node;}
 function select(parent,title,options){const s=el('select');for(const [i,t] of options.entries()){const o=el('option',t);o.value=i;s.append(o);}return field(parent,title,s);}
 function button(parent,title,fn,iconName=null){
  const b=el('button');b.className='outline-button';
  if(iconName)b.append(ecrIcon(iconName,'ecr-ico-sm'));
  if(title)b.append(el('span',title));
  parent.append(b);
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){setMessage(e.message,'error');}finally{b.disabled=false;}};
  return b;
 }
 async function api(path,body){
  const r=await staffRequest('/api/jhs-ecr/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  let j;try{j=await r.json();}catch{const err=Error(body?'The save could not be confirmed. Reopen the record before retrying.':'Academic records are temporarily unavailable. Reconnect and retry.');err.status=r.status;throw err;}
  if(!r.ok){const err=Error(j?.error||'Unable to open this record.');err.status=r.status;err.code=j?.code||null;throw err;}
  return j;
 }
 async function jsonApi(url,body){
  const r=await staffRequest(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  let j;try{j=await r.json();}catch{const err=Error(body?'The save could not be confirmed. Retry while online.':'Records are temporarily unavailable. Reconnect and retry.');err.status=r.status;throw err;}
  if(!r.ok){const err=Error(j?.error||'Unable to load or save this record.');err.status=r.status;err.code=j?.code||null;throw err;}
  return j;
 }
 function clonePlain(value){
  return value==null?value:JSON.parse(JSON.stringify(value));
 }
 function ecrRecordCacheKey(yearId,c,termNum,useSubjectName=false){
  return `${yearId}|${c.grade}|${c.section}|${c.dept}|${useSubjectName?c.subject:(c.subjectId||c.subject)}|${termNum}`;
 }
 function claimsMatchStaff(claims){
  return Boolean(claims&&claims.role===staff.role&&String(claims.schoolId)===String(staff.schoolId)&&String(claims.accountId)===String(staff.userId));
 }
 async function resolveOfflineBundle(){
  const ctx=window.AttendigoInlineOffline?.getContext?.();
  if(claimsMatchStaff(ctx?.claims)){
   if(ctx.snapshot?.data)return {claims:ctx.claims,snapshot:ctx.snapshot};
   try{
    const freshSnap=await window.AttendigoOfflineSnapshots?.read?.(ctx.claims);
    if(freshSnap?.data)return {claims:ctx.claims,snapshot:freshSnap};
   }catch{}
   return {claims:ctx.claims,snapshot:ctx.snapshot||null};
  }
  try{
   const claims=await window.AttendigoOfflineAuthorizationStore?.authorize?.(staff.role);
   if(!claimsMatchStaff(claims))return null;
   const snapshot=await window.AttendigoOfflineSnapshots?.read?.(claims);
   return {claims,snapshot:snapshot||null};
  }catch{return null;}
 }
 function extractJhsEcr(snapshot){
  if(!snapshot?.data)return null;
  if(staff.role==='TEACHER')return snapshot.data.teacher?.jhsEcr||null;
  if(staff.role==='DEPARTMENT_HEAD')return snapshot.data.departmentHead?.jhsEcr||null;
  return null;
 }
 function draftMatchesBase(payload,base){
  if(!payload||!base)return false;
  if(String(payload.year)!==String(base.year))return false;
  if(payload.grade!==base.grade||payload.section!==base.section||String(payload.dept)!==String(base.dept))return false;
  if(Number(payload.term)!==Number(base.term))return false;
  if(base.subjectId&&payload.subjectId)return String(payload.subjectId)===String(base.subjectId);
  return payload.subject===base.subject;
 }
 async function loadPendingEcrDrafts(claims=null){
  try{
   if(claims&&window.AttendigoOffline?.listForVerifiedClaims){
    const res=await window.AttendigoOffline.listForVerifiedClaims(claims);
    return Array.isArray(res?.ecrDrafts)?res.ecrDrafts:[];
   }
   if(window.AttendigoOffline?.listEcrDrafts){
    const list=await window.AttendigoOffline.listEcrDrafts();
    return Array.isArray(list)?list:[];
   }
  }catch{}
  return [];
 }
 function recomputeRecordDerived(record,teaches,isHead=false){
  if(isHead)return record;
  const roster=Array.isArray(record.roster)?record.roster:[];
  const activities=teaches&&Array.isArray(record.activities)?record.activities:[];
  const weights=record.weights||null;
  const submitted=record.submitted||null;
  const details=teaches?Object.fromEntries(roster.map(s=>[s.id,breakdown(activities,s.id,weights)])):{};
  const grades=Object.fromEntries(Object.entries(details).map(([id,d])=>[id,d?.grade??null]));
  const readiness=teaches?evaluateSubmissionReadiness({roster,activities,weights,submitted}):null;
  return {...record,roster,activities,weights,submitted,details,grades,readiness};
 }
 function applyActivityUpdateToRecord(record,activityPayload,teaches,isHead=false,nextRevision=null){
  const activities=clonePlain(Array.isArray(record.activities)?record.activities:[]);
  const previous=activities.find(x=>x.id===activityPayload.id);
  const rosterIds=new Set((record.roster||[]).map(s=>s.id));
  const retained=Object.fromEntries(Object.entries(previous?.scores||{}).filter(([id])=>!rosterIds.has(id)));
  const mergedActivity={
   id:activityPayload.id,
   title:String(activityPayload.title||'').trim(),
   kind:Number(activityPayload.kind),
   max:Number(activityPayload.max),
   followUp:clonePlain(activityPayload.followUp||{}),
   scores:{...retained,...clonePlain(activityPayload.scores||{})}
  };
  const updatedActivities=activities.filter(x=>x.id!==mergedActivity.id).concat(mergedActivity);
  const revision=nextRevision!=null?nextRevision:(Number(record.revision||0)+1);
  return recomputeRecordDerived({...record,activities:updatedActivities,revision},teaches,isHead);
 }
 function overlayPendingDrafts(record,base,teaches,isHead,drafts){
  if(isHead||!teaches||record.submitted)return {...recomputeRecordDerived(record,teaches,isHead),localDraftCount:0};
  const matching=(drafts||[])
   .filter(d=>d&&d.status==='PENDING'&&d.payload?.activity&&draftMatchesBase(d.payload,base))
   .sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
  let current=recomputeRecordDerived(clonePlain(record),teaches,isHead);
  for(const draft of matching){
   const expectedNext=Math.max(Number(current.revision||0)+1,Number(draft.payload.revision||0)+1);
   current=applyActivityUpdateToRecord(current,draft.payload.activity,teaches,isHead,expectedNext);
  }
  return {...current,localDraftCount:matching.length};
 }
 function persistOnlineCache({classesPayload=null,recordEntry=null}){
  if(ecrSessionCache.owner!==owner){
   ecrSessionCache.owner=owner;
   ecrSessionCache.classesPayload=null;
   ecrSessionCache.records.clear();
  }
  if(classesPayload){
   ecrSessionCache.classesPayload=clonePlain(classesPayload);
  }
  if(recordEntry){
   const keyPrimary=ecrRecordCacheKey(recordEntry.base.year,recordEntry.c,recordEntry.base.term);
   ecrSessionCache.records.set(keyPrimary,clonePlain(recordEntry.record));
  }
  if(!window.AttendigoOfflineSnapshots?.read||!window.AttendigoOfflineSnapshots?.save)return;
  void (async()=>{
   try{
    const bundle=await resolveOfflineBundle();
    if(!bundle?.claims||!bundle?.snapshot?.data)return;
    const roleKey=staff.role==='DEPARTMENT_HEAD'?'departmentHead':'teacher';
    const roleData=bundle.snapshot.data[roleKey];
    if(!roleData)return;
    const prevEcr=roleData.jhsEcr&&typeof roleData.jhsEcr==='object'?clonePlain(roleData.jhsEcr):{year:null,policyVersion:null,components:[...policy.components],classes:[],rosters:{},records:{}};
    if(classesPayload){
     prevEcr.year=clonePlain(classesPayload.year||prevEcr.year);
     prevEcr.classes=clonePlain(classesPayload.classes||[]);
     prevEcr.components=clonePlain(classesPayload.components||prevEcr.components||[...policy.components]);
     if(classesPayload.head)prevEcr.head=true;
     if(Array.isArray(classesPayload.learningAreas))prevEcr.learningAreas=clonePlain(classesPayload.learningAreas);
    }
    if(recordEntry){
     if(!prevEcr.rosters||typeof prevEcr.rosters!=='object')prevEcr.rosters={};
     if(!prevEcr.records||typeof prevEcr.records!=='object')prevEcr.records={};
     const {c,base,record}=recordEntry;
     if(!staff.role||staff.role==='TEACHER'){
      if(Array.isArray(record.roster))prevEcr.rosters[`${c.grade}||${c.section}`]=clonePlain(record.roster);
     }
     const recKey=ecrRecordCacheKey(base.year,c,base.term);
     prevEcr.records[recKey]=staff.role==='DEPARTMENT_HEAD'
      ?{weights:record.weights??null,ruleName:record.ruleName??null,guideline:record.guideline??null}
      :{
        revision:Number(record.revision||0),
        activities:c.teaches?clonePlain(record.activities||[]):[],
        submitted:record.submitted?clonePlain(record.submitted):null,
        weights:record.weights??null,
        catalogSubjectId:record.catalogSubjectId??c.subjectId??null,
        canonicalSubjectName:record.canonicalSubjectName??c.subject,
        policyVersion:record.policyVersion??prevEcr.policyVersion??null
       };
    }
    const updatedData={...bundle.snapshot.data,[roleKey]:{...roleData,jhsEcr:prevEcr}};
    await window.AttendigoOfflineSnapshots.save(bundle.claims,{
     etag:bundle.snapshot.etag,
     generatedAt:bundle.snapshot.generatedAt,
     serverDate:bundle.snapshot.serverDate,
     data:updatedData
    });
    if(window.__attendigoOfflineContext?.snapshot?.data&&claimsMatchStaff(window.__attendigoOfflineContext.claims)){
     window.__attendigoOfflineContext.snapshot.data=updatedData;
    }
   }catch{}
  })();
 }
 async function loadClassesWithOfflineFallback(){
  const tryCached=async(fallbackErr)=>{
   const bundle=await resolveOfflineBundle();
   const cachedEcr=extractJhsEcr(bundle?.snapshot);
   const sessionData=ecrSessionCache.owner===owner?ecrSessionCache.classesPayload:null;
   const source=cachedEcr||sessionData;
   if(source&&source.year&&Array.isArray(source.classes)){
    return {
     year:clonePlain(source.year),
     classes:clonePlain(source.classes),
     components:clonePlain(source.components||[...policy.components]),
     head:staff.role==='DEPARTMENT_HEAD',
     learningAreas:clonePlain(source.learningAreas||[]),
     fromOfflineCache:true,
     offlineClaims:bundle?.claims||null
    };
   }
   throw fallbackErr||offlineNetworkError(false);
  };
  if(isOfflineNow())return await tryCached(offlineNetworkError(false));
  try{
   const data=await api('classes');
   persistOnlineCache({classesPayload:data});
   return {...data,fromOfflineCache:false,offlineClaims:null};
  }catch(e){
   if(e?.networkFailure||!e?.status||e.status>=500)return await tryCached(e);
   throw e;
  }
 }
 async function loadRecordWithOfflineFallback(c,base,isHead){
  const teaches=Boolean(c.teaches);
  const tryCached=async(fallbackErr)=>{
   const bundle=await resolveOfflineBundle();
   const claims=bundle?.claims||null;
   const cachedEcr=extractJhsEcr(bundle?.snapshot);
   const primaryKey=ecrRecordCacheKey(base.year,c,base.term);
   const fallbackKey=ecrRecordCacheKey(base.year,c,base.term,true);
   let rawRecord=null;
   if(ecrSessionCache.owner===owner&&ecrSessionCache.records.has(primaryKey)){
    rawRecord=clonePlain(ecrSessionCache.records.get(primaryKey));
   }else if(cachedEcr?.records){
    const entry=cachedEcr.records[primaryKey]||cachedEcr.records[fallbackKey]||null;
    if(entry){
     if(isHead){
      rawRecord={weights:entry.weights??null,ruleName:entry.ruleName??null,guideline:entry.guideline??null};
     }else{
      const secKey=`${c.grade}||${c.section}`;
      const roster=Array.isArray(cachedEcr.rosters?.[secKey])?clonePlain(cachedEcr.rosters[secKey]):null;
      if(roster){
       rawRecord={
        roster,
        weights:entry.weights??c.weights??null,
        revision:Number(entry.revision||0),
        activities:teaches?clonePlain(entry.activities||[]):[],
        submitted:entry.submitted?clonePlain(entry.submitted):null,
        catalogSubjectId:entry.catalogSubjectId??c.catalogSubjectId??c.subjectId??null,
        canonicalSubjectName:entry.canonicalSubjectName??c.canonicalSubjectName??c.subject,
        policyVersion:entry.policyVersion??cachedEcr.policyVersion??null
       };
      }
     }
    }
   }
   if(!rawRecord)throw fallbackErr||offlineNetworkError(false);
   const drafts=await loadPendingEcrDrafts(claims);
   const overlaid=overlayPendingDrafts(rawRecord,base,teaches,isHead,drafts);
   return {record:overlaid,fromOfflineCache:true,drafts};
  };
  if(isOfflineNow())return await tryCached(offlineNetworkError(false));
  try{
   const raw=await api('record?'+new URLSearchParams(base));
   persistOnlineCache({recordEntry:{c,base,record:raw}});
   const drafts=await loadPendingEcrDrafts(null);
   const overlaid=overlayPendingDrafts(raw,base,teaches,isHead,drafts);
   return {record:overlaid,fromOfflineCache:false,drafts};
  }catch(e){
   if(e?.networkFailure||!e?.status||e.status>=500)return await tryCached(e);
   throw e;
  }
 }
 function input(type,value){const n=el('input');n.type=type;n.value=value??'';return n;}
 function table(labels){
  const t=el('table'),row=t.createTHead().insertRow();
  for(const label of labels){const th=el('th',label);th.scope='col';row.append(th);}
  return t.createTBody();
 }
 function renderSkeleton(container){
  container.replaceChildren();
  const wrap=el('div');wrap.className='ecr-skeleton';wrap.setAttribute('aria-busy','true');wrap.setAttribute('aria-label','Loading class record');
  const top=el('div');top.className='ecr-skel-bar';top.style.width='38%';top.style.height='20px';
  const sub=el('div');sub.className='ecr-skel-bar';sub.style.width='24%';sub.style.height='12px';
  const cards=el('div');cards.className='ecr-skel-row';
  for(let i=0;i<3;i++){const c=el('div');c.className='ecr-skel-card';cards.append(c);}
  const bar=el('div');bar.className='ecr-skel-bar';bar.style.width='100%';bar.style.height='42px';
  const body=el('div');body.className='ecr-skel-bar';body.style.width='100%';body.style.height='150px';
  wrap.append(sub,top,cards,bar,body);
  container.append(wrap);
 }
 function classifyError(error){
  if(error?.networkFailure||navigator.onLine===false)return {
   kind:'connectivity',icon:'cloudOff',
   title:'Connection unavailable — class record not loaded',
   note:'Enrolled learners and saved scores could not be verified while offline. This does not mean the class roster is empty.'
  };
  if(error?.status===401||error?.status===403)return {
   kind:'permission',icon:'shieldAlert',
   title:'Access restricted for this class record',
   note:'Your current session or teacher period assignment does not grant access to this class record. Ask the School Admin or Department Head to verify your assignment.'
  };
  if(error?.status===409)return {
   kind:'sync',icon:'alertTriangle',
   title:'Synchronization conflict detected',
   note:'This class record or subject catalog changed on the server. Reload to inspect the latest server state.'
  };
  return {
   kind:'server',icon:'alertCircle',
   title:'Unable to load this class record',
   note:'Enrolled learners and saved scores could not be verified because of a server error. This does not mean the class roster is empty.'
  };
 }
 function renderLoadError(container,error,retryFn){
  container.replaceChildren();
  const info=classifyError(error);
  const box=el('section');box.className='ecr-error-state';box.dataset.kind=info.kind;box.setAttribute('role','alert');
  const body=el('div');body.className='ecr-error-body';
  const ico=el('span');ico.className='ecr-error-icon';ico.append(ecrIcon(info.icon,'ecr-ico-lg'));
  const text=el('div');
  text.append(
   el('h3',info.title),
   el('p',error?.message||'Academic records are temporarily unavailable. Reconnect and retry.'),
   el('small',info.note)
  );
  body.append(ico,text);
  box.append(body);
  const retry=button(box,'Retry loading',retryFn,'refresh');
  retry.type='button';
  container.append(box);
 }
 // Keep the official name untouched; use the existing explicit surname parser for display only.
 function readableNamePart(value){
  if(value!==value.toLocaleUpperCase('en-PH'))return value;
  return value.toLocaleLowerCase('en-PH').replace(/(^|[\s'’\-])(\p{L})/gu,(_,separator,letter)=>separator+letter.toLocaleUpperCase('en-PH'))
   .replace(/\b(?:Ii|Iii|Iv|Vi|Vii|Viii|Ix)\b/g,suffix=>suffix.toUpperCase());
 }
 function learnerInitials(name,parts){
  const pickLetter=str=>(String(str||'').match(/\p{L}/u)||[''])[0];
  if(parts?.verified){
   const first=pickLetter(parts.givenNames),last=pickLetter(parts.surname);
   const pair=(first+last).toLocaleUpperCase('en-PH');
   if(pair)return pair;
  }
  const tokens=String(name||'').trim().split(/[\s,]+/).filter(Boolean);
  if(tokens.length>=2){
   const pair=(pickLetter(tokens[0])+pickLetter(tokens.at(-1))).toLocaleUpperCase('en-PH');
   if(pair)return pair;
  }
  return (pickLetter(tokens[0])||'?').toLocaleUpperCase('en-PH');
 }
 function learnerSexTone(sex){
  const norm=window.AttendigoRoster?.normalizeSex?.(sex)||String(sex||'').trim().toUpperCase();
  return norm==='FEMALE'?'f':norm==='MALE'?'m':'n';
 }
 function buildLearnerIdentity(learner){
  const wrap=el('div');wrap.className='ecr-learner-cell';
  const num=el('span','');num.className='ecr-learner-num';num.setAttribute('aria-hidden','true');
  const parts=window.AttendigoStudentName?.parse(learner.name);
  const avatar=el('span',learnerInitials(learner.name,parts));
  avatar.className='ecr-learner-avatar';
  avatar.dataset.tone=learnerSexTone(learner.sex);
  avatar.setAttribute('aria-hidden','true');
  const nameWrap=el('div');nameWrap.className='ecr-learner-name-wrap';
  if(parts?.verified){
   const surname=el('span',readableNamePart(parts.surname));
   surname.className='ecr-learner-surname';
   const given=el('span',readableNamePart(parts.givenNames));
   given.className='ecr-learner-given';
   nameWrap.append(surname,given);
  }else{
   const full=el('span',readableNamePart(String(learner.name??'')));
   full.className='ecr-learner-surname';
   nameWrap.append(full);
  }
  wrap.append(num,avatar,nameWrap);
  return wrap;
 }
 function learnerRow(body,learner){
  const row=body.insertRow(),name=el('th');
  name.scope='row';name.className='ecr-learner-th';
  name.title=learner.name;name.setAttribute('aria-label',learner.name);
  name.append(buildLearnerIdentity(learner));
  row.append(name);return row;
 }

 // Track live offline/sync state distinguishing: Saved locally, Pending synchronization, Synchronized, Synchronization failed.
 const syncState={
  online:!isOfflineNow(),
  pendingEcr:0,
  needsReview:0,
  syncing:false,
  storageUnavailable:false,
  localSavedCount:0,
  syncFailed:false
 };
 const syncListeners=new Set();
 function hasUnconfirmedLocalState(){
  return !syncState.online||syncState.pendingEcr>0||syncState.needsReview>0||syncState.syncFailed||syncState.storageUnavailable||syncState.localSavedCount>0;
 }
 function notifySyncChips(){for(const fn of syncListeners)fn();}
 let autoRefreshTrigger=null;
 if(!reportOnly){
  const applyDetail=detail=>{
   if(!detail)return;
   const prevPending=syncState.pendingEcr;
   syncState.online=detail.online!==undefined?(Boolean(detail.online)&&!isOfflineNow()):!isOfflineNow();
   syncState.syncing=Boolean(detail.syncing);
   syncState.storageUnavailable=Boolean(detail.storageUnavailable);
   syncState.pendingEcr=Number(detail.byType?.JHS_ECR_ACTIVITY)||0;
   syncState.needsReview=Number(detail.needsReview)||0;
   syncState.syncFailed=syncState.needsReview>0||syncState.storageUnavailable;
   if(syncState.pendingEcr===0&&!syncState.syncFailed)syncState.localSavedCount=0;
   notifySyncChips();
   if(prevPending>0&&syncState.pendingEcr===0&&syncState.online)autoRefreshTrigger?.('synced');
  };
  activeEcrSyncObserver={
   onStatus:applyDetail,
   onOnline:()=>{
    syncState.online=!isOfflineNow();
    notifySyncChips();
    autoRefreshTrigger?.('online');
   },
   onOffline:()=>{
    syncState.online=false;
    notifySyncChips();
   },
   onVisible:()=>{
    autoRefreshTrigger?.('visible');
   },
   onSnapshotUpdated:()=>{
    autoRefreshTrigger?.('snapshot');
   }
  };
  ensureEcrSyncListeners();
  if(window.AttendigoOffline?.snapshot){
   window.AttendigoOffline.snapshot().then(applyDetail).catch(()=>{});
  }
 }
 try{
 const {classes,year,components,head,learningAreas=[],fromOfflineCache:classesFromOfflineCache=false}=await loadClassesWithOfflineFallback();
 if(!year||!classes.length){setMessage('No active school year or assigned Junior High School classes.','warning');return false;}
 if(reportOnly&&(head||!classes.some(c=>c.advises))){setMessage('No assigned advisory classes are available for SF9.','warning');return false;}
 const yearPill=el('strong');yearPill.className='ecr-year-pill';
 yearPill.append(ecrIcon('calendar','ecr-ico-sm'),el('span',year.label));
 controls.append(yearPill);
 const modes=reportOnly?['SF9 Reports']:head?['JHS grading rules']:[...(classes.some(c=>c.teaches)?['Class records']:[]),...(classes.some(c=>c.advises)?['My Advisory Class']:[])];
 if(!modes.length){setMessage('No assigned class records are available.','warning');return false;}
 const mode=select(controls,'Workspace',modes),area=el('span');area.className='ecr-class-field';controls.append(area);
 if(reportOnly)mode.parentElement.hidden=true;
 const term=select(controls,'Grading period',['Term 1','Term 2','Term 3']);
 if(!reportOnly)term.id='ecrGuideTerm';
 let sequence=0,dirty=false;
 let grouped=false;
 try{grouped=sessionStorage.getItem(viewStorageKey)==='sex';}catch{}
 const rememberedViews=new Map();
 const readinessExpanded=new Map();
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
  work.hidden=false;setMessage('');
  work.replaceChildren();
  const header=el('header');header.className='ecr-subject';
  const lead=el('div');lead.className='ecr-subject-lead';
  const iconBox=el('span');iconBox.className='ecr-subject-icon';iconBox.append(ecrIcon('bookOpen','ecr-ico-lg'));
  const identity=el('div');identity.className='ecr-subject-identity';
  identity.append(el('p',rows[0].grade+' · '+rows[0].section+' · '+year.label),el('h2','SF9 Reports'));
  lead.append(iconBox,identity);
  const status=el('strong','Draft preview');status.className='ecr-state';status.dataset.status='draft';
  header.append(lead,status);work.append(header);
  const shell=el('section');shell.style.minWidth='0';work.append(shell);
  shell.append(el('p','Review submitted term grades and reconciled daily attendance for the Learner’s Progress Report Card. Drafts are for school verification, not official issuance.'));
  if(!roster.length){shell.append(el('p','No enrolled learners. Check School Years & Enrollment.'));return;}
  const tools=el('div');tools.className='sf9-toolbar';shell.append(tools);
  const pick=select(tools,'Learner',roster.map(s=>s.name+' · '+s.id));pick.id='sf9GuideLearner';
  const actions=el('div');actions.id='sf9GuideActions';actions.className='sf9-actions';tools.append(actions);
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
   card.append(el('p','General average: '+(progress.average??'Pending final verification')+(progress.honors?.eligible?' · Academic Excellence Award eligible':'')));
   // The print window copies only card; keep curriculum checks and non-academic summaries in the adviser workspace.
   if(progress.notice||progress.review.length){
    preparation.append(el('h3','Adviser-only curriculum review'));
    if(progress.notice)preparation.append(el('p',progress.notice));
    if(progress.review.length)appendTable(preparation,['Subject','Term 1','Term 2','Term 3'],progress.review.map(entry=>[entry.subject,...entry.terms]));
   }
   if(Array.isArray(progress.interventions)&&progress.interventions.length){
    preparation.append(el('h3','Learning Intervention Monitoring (ARAL · Separate from academic grades)'));
    const statusLabel=code=>classificationApi?.interventionStatusLabel?.(code)||code||'Continue intervention';
    const fmtScore=(s,m,lvl)=>s!=null&&m!=null?(s+' / '+m+(lvl?' ('+lvl+')':'')):(lvl||'Not recorded');
    const fmtDelta=sum=>sum?.percentPointDelta!=null?((sum.percentPointDelta>0?'+':'')+sum.percentPointDelta+' pp'):sum?.scoreDelta!=null?((sum.scoreDelta>0?'+':'')+sum.scoreDelta):'—';
    const fmtAtt=att=>att?.totalSessions?(att.attended+'/'+att.totalSessions+(att.participationRate!=null?' ('+att.participationRate+'%)':'')):'No sessions logged';
    appendTable(preparation,['Intervention','Baseline','Latest assessment','Improvement','Attendance','Status'],
     progress.interventions.map(item=>[
      item.subject,
      fmtScore(item.summary?.baselineScore,item.summary?.baselineMax,item.summary?.baselineLevel),
      fmtScore(item.summary?.latestScore,item.summary?.latestMax,item.summary?.latestLevel),
      fmtDelta(item.summary),
      fmtAtt(item.attendance),
      statusLabel(item.interventionStatus)
     ]));
    preparation.append(el('p','Learning interventions follow Republic Act No. 12028 and DepEd Order No. 018, s. 2025. They do not require regular academic grades and are excluded from General Average and SF9 academic exports.'));
   }
   if(Array.isArray(progress.guidancePrograms)&&progress.guidancePrograms.length){
    preparation.append(el('h3','Homeroom Guidance Program (Separate SF9 Attachment · Descriptive)'));
    const gLabel=code=>code?(code+' · '+(classificationApi?.guidanceRatingLabel?.(code)||code)):'—';
    appendTable(preparation,['Program','Term 1','Term 2','Term 3'],
     progress.guidancePrograms.map(item=>[item.subject,...(item.terms||[null,null,null]).map(gLabel)]));
    preparation.append(el('p','Homeroom Guidance uses non-numerical descriptive ratings (NO, NI, D, SD, DC) attached separately to SF9 per DM-OUCI-2021-346 and DepEd Advisory dated Nov. 18, 2021.'));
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
  const sharing=el('section');sharing.id='sf9GuideSharing';sharing.className='sf9-editor sf9-sharing';editor.after(sharing);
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
    const cat=resolveClassCategory(c);
    const catSuffix=cat==='LEARNING_INTERVENTION'?' · Learning Intervention':cat==='GUIDANCE_PROGRAM'?' · Guidance Program':'';
    const label=classLabel(c)+' · '+c.subject+catSuffix;
    const duplicate=list.filter(other=>classLabel(other)===classLabel(c)&&other.subject===c.subject).length>1;
    return {label:duplicate?label+' · '+(c.departmentName||'Assigned department'):label,rows:[c]};
   });
  const pick=select(area,advisory?'Advisory section':'Assigned subject',choices.map(choice=>choice.label));
  if(reportOnly)pick.id='sf9GuideClass';else pick.id='ecrGuideClass';
  let lastAutoRefreshAt=0,needsAutoRefresh=false;
  async function load(){
   const seq=++sequence;
   syncListeners.clear();
   needsAutoRefresh=false;
   work.hidden=false;
   renderSkeleton(work);
   setMessage('');
   const rows=choices[Number(pick.value)]?.rows||[];
   if(!rows.length){work.hidden=true;work.replaceChildren();setMessage('Select an assigned class.');return;}
   const key=c=>({year:year.id,grade:c.grade,section:c.section,subject:c.subject,dept:c.dept,...(c.subjectId?{subjectId:c.subjectId}:{}),term:Number(term.value)+1});
   try{
   if(sf9){await renderSf9(rows,key,seq);return;}

   // For non-academic single-subject views (Learning Intervention / Guidance Program),
   // render the integrated intervention or guidance workspace instead of academic ECR grading.
   if(!advisory){
    const singleCategory=resolveClassCategory(rows[0]);
    if(singleCategory!=='ACADEMIC_SUBJECT'){
     const cls=rows[0];
     const subjId=cls.subjectId||cls.catalogSubjectId||null;
     work.replaceChildren();work.hidden=false;
     const navHeader=el('header');navHeader.className='ecr-subject';
     const navLead=el('div');navLead.className='ecr-subject-lead';
     const navIco=el('span');navIco.className='ecr-subject-icon';navIco.append(ecrIcon('bookOpen','ecr-ico-lg'));
     const navId=el('div');navId.className='ecr-subject-identity';
     const navMeta=el('div');navMeta.className='ecr-subject-meta';
     navMeta.append(
      Object.assign(el('span',cls.grade+' · '+cls.section),{className:'ecr-meta-chip'}),
      Object.assign(el('span','·'),{className:'ecr-meta-sep'}),
      makeCategoryBadge(singleCategory)
     );
     navId.append(navMeta,el('h2',cls.subject));
     navLead.append(navIco,navId);
     const navActions=el('div');navActions.className='ecr-subject-actions';
     const relBtn=button(navActions,'Reload',async()=>{await load();},'refresh');
     relBtn.type='button';relBtn.className='ecr-icon-btn';
     navHeader.append(navLead,navActions);
     work.append(navHeader);
     const shell=el('div');shell.className='ecr-nonacademic-shell';
     work.append(shell);

     if(head){
      const strip=el('div');strip.className='ecr-policy-strip';
      strip.append(el('span',singleCategory==='LEARNING_INTERVENTION'
       ?'Learning Intervention (RA 12028 / DepEd Order No. 018, s. 2025) — No Written Work, Performance Task, or Summative Assessment grading rule is required. Scheduling, teacher workload, attendance, and intervention progress monitoring remain active.'
       :'Guidance Program (DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021) — Homeroom Guidance uses non-numerical descriptive ratings attached separately to SF9 and does not require WW/PT/SA academic weights.'));
      shell.append(strip);
      return;
     }

     if(singleCategory==='LEARNING_INTERVENTION'){
      if(!subjId){
       shell.append(el('p','This Learning Intervention schedule is missing a linked catalog subject ID. Ask the School Admin to link it in School Timetable before recording progress.'));
       return;
      }
      if(isOfflineNow()){
       const offStrip=el('div');offStrip.className='ecr-policy-strip';
       offStrip.append(el('span','Offline mode · Intervention progress assessments and notes require an online connection to verify and save. ARAL attendance remains available offline via Offline Attendance Sheet.'));
       shell.append(offStrip);
       return;
      }
      const data=await jsonApi('/api/interventions/progress?'+new URLSearchParams({year:year.id,grade:cls.grade,section:cls.section,subjectId:subjId}));
      if(seq!==sequence)return;
      const learners=data.learners||[];
      const canEdit=Boolean(data.canEdit);
      const countBadge=el('span');countBadge.className='ecr-meta-learners';
      countBadge.append(ecrIcon('users','ecr-ico-sm'),el('span',learners.length+' '+(learners.length===1?'learner':'learners')));
      navMeta.append(countBadge);
      const statusBadge=el('strong','Progress monitoring');statusBadge.className='ecr-state';statusBadge.dataset.status='ready';
      navActions.prepend(statusBadge);

      const policyBar=el('div');policyBar.className='ecr-policy-strip';
      policyBar.append(el('span','ARAL Learning Intervention (RA 12028 / DO 018, s. 2025) · Assessments stay separate from academic grades, General Average, and SF9 grade tables. Continuation or program exit requires authorized teacher review.'));
      shell.append(policyBar);

      const actionBar=el('div');actionBar.className='ecr-intervention-actions';
      const panelHost=el('div');
      let activePanel='progress';
      const statusLabel=code=>classificationApi?.interventionStatusLabel?.(code)||code||'Continue intervention';
      const fmtScore=(s,m,lvl)=>s!=null&&m!=null?(s+' / '+m+(lvl?' · '+lvl:'')):(lvl||'—');
      const fmtDelta=sum=>{
       if(sum?.percentPointDelta!=null)return {text:(sum.percentPointDelta>0?'+':'')+sum.percentPointDelta+' pp',dir:sum.percentPointDelta>0?'up':sum.percentPointDelta<0?'down':'flat'};
       if(sum?.scoreDelta!=null)return {text:(sum.scoreDelta>0?'+':'')+sum.scoreDelta,dir:sum.scoreDelta>0?'up':sum.scoreDelta<0?'down':'flat'};
       return {text:'—',dir:'flat'};
      };
      const fmtAtt=att=>att?.totalSessions?(att.attended+'/'+att.totalSessions+(att.participationRate!=null?' ('+att.participationRate+'%)':'')):'No sessions yet';

      const btnProgress=button(actionBar,'View Progress',()=>{activePanel='progress';renderPanel();},'table');
      btnProgress.type='button';
      const btnAssess=canEdit?button(actionBar,'Record Assessment',()=>{activePanel='assessment';renderPanel();},'clipboardCheck'):null;
      if(btnAssess)btnAssess.type='button';
      const btnAtt=button(actionBar,'Record Attendance',()=>{
       const nav=document.getElementById('classAttendanceNav');
       if(nav&&!nav.hidden){nav.click();}else{window.location.href='/portal.html?view=classAttendance';}
      },'calendar');
      btnAtt.type='button';
      const btnNotes=canEdit?button(actionBar,'Add Intervention Notes',()=>{activePanel='notes';renderPanel(learners[0]?.studentId||null);},'pen'):null;
      if(btnNotes)btnNotes.type='button';
      shell.append(actionBar,panelHost);

      function syncActionButtons(){
       btnProgress.dataset.active=String(activePanel==='progress');
       if(btnAssess)btnAssess.dataset.active=String(activePanel==='assessment');
       if(btnNotes)btnNotes.dataset.active=String(activePanel==='notes');
      }

      function renderPanel(focusStudentId=null){
       syncActionButtons();
       panelHost.replaceChildren();
       if(!learners.length){
        panelHost.append(el('p','No enrolled learners found for '+cls.grade+' · '+cls.section+'.'));
        return;
       }
       if(activePanel==='assessment'&&canEdit){
        const box=el('section');box.className='ecr-intervention-form';
        box.append(el('h3','Record Intervention Assessment'));
        const grid=el('div');grid.className='ecr-intervention-form-grid';
        const stages=classificationApi?.INTERVENTION_STAGES||[
         {code:'BASELINE',label:'Baseline / BOSY'},{code:'PERIODIC',label:'Periodic check-in'},
         {code:'MIDLINE',label:'Midline / MOSY'},{code:'EOSY',label:'End-of-year / EOSY'}
        ];
        const stageSel=select(grid,'Assessment stage',stages.map(s=>s.label));
        const labelIn=field(grid,'Assessment title',input('text',''));labelIn.placeholder='e.g. CRLA / Phil-IRI / RMA Check-in';labelIn.maxLength=120;
        const toolIn=field(grid,'Assessment tool',input('text',''));toolIn.placeholder='e.g. Phil-IRI, CRLA, RMA';toolIn.maxLength=120;
        const maxIn=field(grid,'Highest possible score (optional)',input('number',''));maxIn.min=1;maxIn.step='any';
        const todayStr=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date());
        const dateIn=field(grid,'Date assessed',input('date',todayStr));
        box.append(grid);
        const tBody=table(['Learner','Score','Proficiency / Level','Observation']);
        const inputs=[];
        for(const lr of learners){
         const tr=tBody.insertRow();
         const nameCell=el('th');nameCell.scope='row';nameCell.textContent=lr.name;tr.append(nameCell);
         const sIn=input('number','');sIn.min=0;sIn.step='any';sIn.placeholder='Score';sIn.setAttribute('aria-label',lr.name+' score');
         const lvlIn=input('text','');lvlIn.placeholder='e.g. Emerging / Developing';lvlIn.maxLength=80;
         const noteIn=input('text','');noteIn.placeholder='Optional note';noteIn.maxLength=250;
         tr.insertCell().append(sIn);tr.insertCell().append(lvlIn);tr.insertCell().append(noteIn);
         inputs.push({studentId:lr.studentId,sIn,lvlIn,noteIn});
        }
        const scroll=el('div');scroll.className='ecr-table-scroll';scroll.append(tBody.parentElement);
        box.append(scroll);
        const fb=el('p');fb.setAttribute('role','status');
        const saveA=button(box,'Save intervention assessment',async()=>{
         const entries=[];
         const maxScore=maxIn.value!==''?Number(maxIn.value):null;
         for(const item of inputs){
          const hasAny=item.sIn.value!==''||item.lvlIn.value.trim()||item.noteIn.value.trim();
          if(!hasAny)continue;
          entries.push({
           studentId:item.studentId,
           score:item.sIn.value!==''?Number(item.sIn.value):null,
           maxScore,
           proficiencyLevel:item.lvlIn.value.trim(),
           notes:item.noteIn.value.trim()
          });
         }
         if(!entries.length){fb.textContent='Enter at least one learner score, proficiency level, or note.';return;}
         await jsonApi('/api/interventions/progress',{
          action:'BATCH_ASSESSMENT',year:year.id,grade:cls.grade,section:cls.section,subjectId:subjId,
          stage:stages[Number(stageSel.value)].code,label:labelIn.value.trim(),tool:toolIn.value.trim(),
          maxScore,assessedDate:dateIn.value,entries
         });
         setMessage('Intervention assessment saved (separate from regular academic grades).','success');
         await load();
        },'save');
        saveA.type='button';
        box.append(fb);
        panelHost.append(box);
        return;
       }
       if(activePanel==='notes'&&canEdit){
        const box=el('section');box.className='ecr-intervention-form';
        box.append(el('h3','Intervention Notes, Competencies & Program Status'));
        const lPick=select(box,'Learner',learners.map(l=>l.name+' · '+l.studentId));
        const initIdx=focusStudentId?Math.max(0,learners.findIndex(l=>l.studentId===focusStudentId)):0;
        lPick.value=String(initIdx);
        const compIn=field(box,'Target learning competencies',el('textarea'));compIn.rows=2;compIn.maxLength=1000;compIn.placeholder='Essential reading, mathematics, or science competencies targeted for recovery…';
        const statusOpts=[
         {code:'CONTINUE_INTERVENTION',label:'Continue intervention'},
         {code:'EXTENDED_INTERVENTION',label:'Extended intervention / additional support'},
         {code:'ELIGIBLE_FOR_EXIT',label:'Eligible for program exit (authorized review)'},
         {code:'EXITED',label:'Completed / exited program'}
        ];
        const statusSel=select(box,'Intervention status (authorized teacher decision)',statusOpts.map(o=>o.label));
        const ratIn=field(box,'Decision basis / exit criteria verification',el('textarea'));ratIn.rows=2;ratIn.maxLength=600;ratIn.placeholder='Document approved assessment criteria and collaborative teacher/tutor decision…';
        const obsIn=field(box,'Teacher observation (optional new note)',el('textarea'));obsIn.rows=2;obsIn.maxLength=600;
        const recIn=field(box,'Recommendation / next steps (optional)',el('textarea'));recIn.rows=2;recIn.maxLength=600;
        const historyWrap=el('div');
        function populate(){
         const lr=learners[Number(lPick.value)];
         if(!lr)return;
         compIn.value=lr.targetCompetencies||'';
         const sIdx=Math.max(0,statusOpts.findIndex(o=>o.code===lr.interventionStatus));
         statusSel.value=String(sIdx);
         ratIn.value=lr.statusRationale||'';
         obsIn.value='';recIn.value='';
         historyWrap.replaceChildren();
         if(lr.teacherNotes?.length){
          historyWrap.append(el('h4','Previous notes ('+lr.teacherNotes.length+')'));
          const ul=el('ul');
          for(const n of lr.teacherNotes.slice(-5).reverse()){
           ul.append(el('li',[n.observation,n.recommendation?'Recommendation: '+n.recommendation:''].filter(Boolean).join(' · ')+' — '+(n.createdByName||'Teacher')));
          }
          historyWrap.append(ul);
         }
        }
        lPick.onchange=populate;populate();
        const saveN=button(box,'Save intervention update',async()=>{
         const lr=learners[Number(lPick.value)];
         await jsonApi('/api/interventions/progress',{
          action:'UPDATE_LEARNER',year:year.id,grade:cls.grade,section:cls.section,subjectId:subjId,
          studentId:lr.studentId,revision:lr.revision,
          targetCompetencies:compIn.value.trim(),
          interventionStatus:statusOpts[Number(statusSel.value)].code,
          statusRationale:ratIn.value.trim(),
          note:(obsIn.value.trim()||recIn.value.trim())?{observation:obsIn.value.trim(),recommendation:recIn.value.trim()}:null
         });
         setMessage('Saved intervention monitoring update for '+lr.name+'.','success');
         await load();
        },'save');
        saveN.type='button';
        box.append(historyWrap);
        panelHost.append(box);
        return;
       }
       // Default: View Progress table
       const tBody=table(['Learner','Baseline','Target competencies','Latest assessment','Improvement','Attendance','Status',...(canEdit?['Actions']:[])]);
       for(const lr of learners){
        const tr=learnerRow(tBody,{id:lr.studentId,name:lr.name,sex:lr.sex});
        tr.insertCell().textContent=fmtScore(lr.summary?.baselineScore,lr.summary?.baselineMax,lr.summary?.baselineLevel);
        tr.insertCell().textContent=lr.targetCompetencies||'—';
        tr.insertCell().textContent=fmtScore(lr.summary?.latestScore,lr.summary?.latestMax,lr.summary?.latestLevel);
        const delta=fmtDelta(lr.summary);
        const dCell=tr.insertCell();
        const dSpan=el('span',delta.text);dSpan.className='ecr-delta';dSpan.dataset.dir=delta.dir;dCell.append(dSpan);
        tr.insertCell().textContent=fmtAtt(lr.attendance);
        const stCell=tr.insertCell();
        const stPill=el('span',statusLabel(lr.interventionStatus));stPill.className='ecr-status-pill';stPill.dataset.status=lr.interventionStatus;
        stCell.append(stPill);
        if(canEdit){
         const actCell=tr.insertCell();
         const wrap=el('div');wrap.className='ecr-row-actions';
         const nBtn=button(wrap,'Notes & Status',()=>{activePanel='notes';renderPanel(lr.studentId);},'pen');nBtn.type='button';
         actCell.append(wrap);
        }
       }
       const scroll=el('div');scroll.className='ecr-table-scroll';scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label','Learning intervention progress table');
       scroll.append(tBody.parentElement);
       panelHost.append(scroll);
      }
      renderPanel();
      return;
     }

     if(singleCategory==='GUIDANCE_PROGRAM'){
      if(!subjId){
       shell.append(el('p','This Homeroom Guidance schedule is missing a linked catalog subject ID. Ask the School Admin to link it in School Timetable first.'));
       return;
      }
      if(isOfflineNow()){
       const offStrip=el('div');offStrip.className='ecr-policy-strip';
       offStrip.append(el('span','Offline mode · Homeroom Guidance descriptive assessments require an online connection to verify and save.'));
       shell.append(offStrip);
       return;
      }
      const selectedTerm=Number(term.value)+1;
      const data=await jsonApi('/api/guidance/assessments?'+new URLSearchParams({year:year.id,grade:cls.grade,section:cls.section,subjectId:subjId,term:selectedTerm}));
      if(seq!==sequence)return;
      const learners=data.learners||[];
      const canEdit=Boolean(data.canEdit);
      navMeta.append(Object.assign(el('span','Term '+selectedTerm),{className:'ecr-meta-term'}));
      const strip=el('div');strip.className='ecr-policy-strip';
      strip.append(el('span','Homeroom Guidance Program (DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021) · Descriptive assessment attached separately to SF9. Never computed into academic grades or General Average.'));
      shell.append(strip);
      const scaleBar=el('div');scaleBar.className='ecr-guidance-scale';
      for(const item of (classificationApi?.GUIDANCE_RATINGS||[
       {code:'NO',label:'No Chance to Observe'},{code:'NI',label:'Needs Improvement'},
       {code:'D',label:'Developing'},{code:'SD',label:'Sufficiently Developed'},{code:'DC',label:'Developed and Commendable'}
      ])){scaleBar.append(el('span',item.code+' · '+item.label));}
      shell.append(scaleBar);
      if(!learners.length){shell.append(el('p','No enrolled learners found for '+cls.grade+' · '+cls.section+'.'));return;}
      const ratingChoices=['','NO','NI','D','SD','DC'];
      const makeRatingSelect=val=>{
       const s=el('select');
       for(const code of ratingChoices){
        const o=el('option',code||'—');o.value=code;s.append(o);
       }
       s.value=val||'';s.disabled=!canEdit;return s;
      };
      const tBody=table(['Learner','Overall','Personal-Social','Academic','Career','Observations']);
      const rowsData=[];
      for(const lr of learners){
       const tr=learnerRow(tBody,{id:lr.studentId,name:lr.name,sex:lr.sex});
       const ov=makeRatingSelect(lr.overallRating);
       const ps=makeRatingSelect(lr.domainRatings?.personalSocial);
       const ac=makeRatingSelect(lr.domainRatings?.academic);
       const ca=makeRatingSelect(lr.domainRatings?.career);
       const obs=input('text',lr.observations||'');obs.maxLength=600;obs.disabled=!canEdit;obs.placeholder='Developmental observation…';
       tr.insertCell().append(ov);tr.insertCell().append(ps);tr.insertCell().append(ac);tr.insertCell().append(ca);tr.insertCell().append(obs);
       rowsData.push({studentId:lr.studentId,revision:Number(lr.revision)||0,ov,ps,ac,ca,obs});
      }
      const scroll=el('div');scroll.className='ecr-table-scroll';scroll.append(tBody.parentElement);
      shell.append(scroll);
      if(canEdit){
       const saveG=button(shell,'Save Homeroom Guidance assessments',async()=>{
        const entries=rowsData.map(x=>({
         studentId:x.studentId,
         revision:x.revision,
         overallRating:x.ov.value||null,
         domainRatings:{
          ...(x.ps.value?{personalSocial:x.ps.value}:{}),
          ...(x.ac.value?{academic:x.ac.value}:{}),
          ...(x.ca.value?{career:x.ca.value}:{})
         },
         observations:x.obs.value.trim()
        }));
        await jsonApi('/api/guidance/assessments',{year:year.id,grade:cls.grade,section:cls.section,subjectId:subjId,term:selectedTerm,entries});
        rowsData.forEach(x=>{x.revision+=1;});
        setMessage('Saved Homeroom Guidance descriptive assessments for Term '+selectedTerm+'.','success');
       },'save');
       saveG.type='button';
      }
      return;
     }
    }
   }

   const loadedItems=await Promise.all(rows.map(c=>loadRecordWithOfflineFallback(c,key(c),head)));
   if(seq!==sequence)return;
   const records=loadedItems.map(item=>item.record);
   const loadedFromOffline=loadedItems.some(item=>item.fromOfflineCache);
   const allDrafts=loadedItems[0]?.drafts||[];
   if(allDrafts.length){
    const pendingCount=allDrafts.filter(d=>d.status==='PENDING').length;
    const reviewCount=allDrafts.filter(d=>d.status==='REVIEW').length;
    syncState.pendingEcr=Math.max(syncState.pendingEcr,pendingCount);
    syncState.needsReview=Math.max(syncState.needsReview,reviewCount);
    if(reviewCount>0)syncState.syncFailed=true;
   }
   syncState.online=!loadedFromOffline&&!isOfflineNow();
   work.replaceChildren();work.hidden=false;
   if(loadedFromOffline){
    setMessage(advisory||head
     ?'Offline mode · Showing cached class record. Reconnect to refresh or submit changes.'
     :'Offline mode · Showing cached class record. Draft scores save on this device and synchronize when reconnected.',
     'warning');
   }else{
    setMessage('');
   }
   let r=records[0];
   const base=key(rows[0]);
   const recordKey=[base.grade,base.section,base.subject,base.dept,base.term].join('|');
   needsAutoRefresh=loadedFromOffline||classesFromOfflineCache||(!head&&!r.roster.length);
   const layouts=[];
   function makeLearnerViewToggle(){
    const view=el('div');view.className='ecr-learner-view';
    view.setAttribute('role','group');view.setAttribute('aria-label','Learner view');
    const toggleChoices=['Whole class','Group by sex'].map((label,index)=>{
     const choice=el('button',label);choice.type='button';
     choice.setAttribute('aria-pressed',String(grouped===Boolean(index)));
     choice.onclick=()=>{
      if(grouped===Boolean(index))return;
      grouped=Boolean(index);
      try{sessionStorage.setItem(viewStorageKey,grouped?'sex':'whole');}catch{}
      work.querySelectorAll('.ecr-learner-view').forEach(groupEl=>{
       [...groupEl.querySelectorAll('button')].forEach((item,i)=>item.setAttribute('aria-pressed',String(i===index)));
      });
      for(const render of layouts)render();
     };
     view.append(choice);return choice;
    });
    return view;
   }
   function addRosterControl(){
    const toolbar=el('div');toolbar.className='ecr-roster-toolbar';
    const count=r.roster.length;
    const total=el('span',count+' '+(count===1?'learner':'learners'));
    total.className='ecr-roster-total';
    toolbar.append(total,makeLearnerViewToggle());work.append(toolbar);
   }
   function bindRoster(createGroup,appendLearner,reset,getLearners=()=>r.roster){
    const {normalizeSex,sexLabels,counts,numberLearners}=window.AttendigoRoster;
    function render(){
     const learners=getLearners();
     reset();
     const numbered=numberLearners(learners,grouped);
     if(!grouped||!learners.length){
      const container=createGroup();
      for(const item of numbered)appendLearner(container,item.learner,item.number);
      return;
     }
     const totals=counts(learners);
     const groups=new Map();
     for(const [sex,label] of Object.entries(sexLabels)){
      if(totals[sex])groups.set(sex,createGroup(label,totals[sex]));
     }
     for(const item of numbered)appendLearner(groups.get(normalizeSex(item.learner.sex)),item.learner,item.number);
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
    const rowsMap=new Map(r.roster.map((learner,i)=>[learner.id,body.rows[i]]));
    const render=bindRoster((label,count)=>{
     const section=grid.createTBody();
     if(label){
      const header=el('th');groupLabel(header,label,count);
      header.scope='rowgroup';header.colSpan=grid.tHead.rows[0].cells.length;
      const row=section.insertRow();row.className='ecr-group-row';
      row.append(header);
     }
     return section;
    },(section,learner,number)=>{
     const tr=rowsMap.get(learner.id);
     const numEl=tr?.querySelector('.ecr-learner-num');
     if(numEl)numEl.textContent=String(number);
     section.append(tr);
    },()=>{
     for(const section of [...grid.tBodies])section.remove();
    },getLearners);
    return {grid,render};
   }
   function attachScoreTable(container,grid,title,{editor=false,termJump=false}={}){
    const scroll=el('div');scroll.className=editor?'ecr-table-scroll ecr-score-scroll':'ecr-table-scroll';
    scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label',title);
    scroll.append(grid);
    const navControls=el('nav');navControls.className='ecr-column-controls';
    navControls.setAttribute('aria-label','Scroll table columns');
    const toolbar=el('div');toolbar.className='ecr-table-toolbar';
    if(termJump)toolbar.append(el('h3','Scores and grades'));
    for(const [iconName,label,direction] of [['arrowLeft','Previous columns',-1],['arrowRight','Next columns',1]]){
     const step=button(navControls,'',()=>scroll.scrollBy({left:direction*Math.max(120,scroll.clientWidth/2),behavior:'smooth'}),iconName);
     step.type='button';
     step.classList.add('ecr-column-step');
     step.setAttribute('aria-label',label);step.title=label;
    }
    if(termJump){
     const jump=button(navControls,'Jump to term grade',()=>{scroll.scrollTo({left:scroll.scrollWidth,behavior:'smooth'});});
     jump.type='button';jump.classList.add('ecr-grade-jump');
    }
    toolbar.append(navControls);
    container.append(toolbar,scroll);
   }
   if(advisory){
    const pairs=rows.map((c,i)=>({c,rec:records[i],cat:resolveClassCategory(c)}));
    const academicPairs=pairs.filter(p=>p.cat==='ACADEMIC_SUBJECT');
    const nonAcademicPairs=pairs.filter(p=>p.cat!=='ACADEMIC_SUBJECT');
    const advHead=el('header');advHead.className='ecr-subject';
    const advLead=el('div');advLead.className='ecr-subject-lead';
    const advIco=el('span');advIco.className='ecr-subject-icon';advIco.append(ecrIcon('bookOpen','ecr-ico-lg'));
    const advIdentity=el('div');advIdentity.className='ecr-subject-identity';
    const advMeta=el('div');advMeta.className='ecr-subject-meta';
    const advCount=r.roster.length;
    const advLearnerBadge=el('span');advLearnerBadge.className='ecr-meta-learners';
    advLearnerBadge.append(ecrIcon('users','ecr-ico-sm'),el('span',advCount+' '+(advCount===1?'learner':'learners')));
    advMeta.append(
     el('span',rows[0].grade+' · '+rows[0].section),
     Object.assign(el('span','·'),{className:'ecr-meta-sep'}),
     Object.assign(el('span','Term '+base.term),{className:'ecr-meta-term'}),
     advLearnerBadge
    );
    advIdentity.append(advMeta,el('h2','Subject submissions'));
    advLead.append(advIco,advIdentity);
    const submittedCount=academicPairs.filter(p=>Boolean(p.rec.submitted)).length;
    const advStatus=el('strong');advStatus.className='ecr-state';
    advStatus.dataset.status=academicPairs.length&&submittedCount===academicPairs.length?'submitted':'draft';
    advStatus.append(Object.assign(el('span'),{className:'ecr-state-dot'}),el('span',submittedCount+' of '+academicPairs.length+' submitted'));
    advHead.append(advLead,advStatus);
    work.append(advHead);
    const advShell=el('div');
    const chips=el('div');chips.className='ecr-advisory-chips';
    for(const {c,rec} of academicPairs){
     const isSub=Boolean(rec.submitted);
     const chip=el('span');chip.className='ecr-advisory-chip';chip.dataset.submitted=String(isSub);
     chip.append(ecrIcon(isSub?'checkCircle':'clock','ecr-ico-sm'),el('span',c.subject+' · '+(isSub?'Submitted':'Awaiting grades')));
     chips.append(chip);
    }
    advShell.append(chips);
    work.append(advShell);
    if(nonAcademicPairs.length){
     const nonAcBox=el('section');nonAcBox.className='ecr-advisory-nonacademic';
     nonAcBox.append(el('h3','Intervention & Guidance Programs (No regular academic grades required)'));
     const nonAcChips=el('div');nonAcChips.className='ecr-advisory-chips';
     for(const {c,cat} of nonAcademicPairs){
      const chip=el('span');chip.className='ecr-advisory-chip';chip.dataset.submitted='true';
      chip.append(makeCategoryBadge(cat),el('span',c.subject+' · '+(cat==='LEARNING_INTERVENTION'?'Progress monitoring':'Descriptive assessment')));
      nonAcChips.append(chip);
     }
     nonAcBox.append(nonAcChips);
     work.append(nonAcBox);
    }
    addRosterControl();
    if(academicPairs.length){
     const body=table(['Learner',...academicPairs.map(p=>p.c.subject)]);
     for(const s of r.roster){const tr=learnerRow(body,s);for(const {rec} of academicPairs)tr.insertCell().textContent=rec.submitted?.[s.id]??'—';}
     attachScoreTable(work,groupTable(body).grid,'Submitted subject grades');
    }
    return;
   }

   // Use the authoritative readiness computed by the backend (shared with public/jhs-grade-policy.js).
   // Department Heads receive grading rules only; do not calculate learner readiness.
   let readiness=head?null:(r.readiness||evaluateSubmissionReadiness({roster:r.roster,activities:r.activities,weights:r.weights,submitted:r.submitted}));
   let serverReady=Boolean(readiness?.ready);

   // 1. Compact Academic Header
   const heading=el('header');heading.className='ecr-subject';
   const lead=el('div');lead.className='ecr-subject-lead';
   const iconTile=el('span');iconTile.className='ecr-subject-icon';iconTile.append(ecrIcon('bookOpen','ecr-ico-lg'));
   const identity=el('div');identity.className='ecr-subject-identity';
   const metaRow=el('div');metaRow.className='ecr-subject-meta';
   const sectionMeta=el('span',base.grade+' · '+base.section);sectionMeta.className='ecr-meta-chip';
   const termBadge=el('span','Term '+base.term);termBadge.className='ecr-meta-term';
   metaRow.append(sectionMeta,Object.assign(el('span','·'),{className:'ecr-meta-sep'}),termBadge);
   if(!head){
    const learnerCount=r.roster.length;
    const learnerBadge=el('span');learnerBadge.className='ecr-meta-learners';
    if(learnerCount===0)learnerBadge.dataset.empty='true';
    learnerBadge.append(ecrIcon('users','ecr-ico-sm'),el('span',learnerCount+' '+(learnerCount===1?'learner':'learners')));
    metaRow.append(learnerBadge);
   }
   identity.append(metaRow,el('h2',base.subject));
   lead.append(iconTile,identity);
   heading.append(lead);

   const headerActions=el('div');headerActions.className='ecr-subject-actions';
   const recordState=el(!r.submitted&&!head?'button':'strong');
   if(recordState.tagName==='BUTTON')recordState.type='button';
   recordState.className='ecr-state';
   const stateDot=el('span');stateDot.className='ecr-state-dot';stateDot.setAttribute('aria-hidden','true');
   const stateText=el('span','');
   recordState.append(stateDot,stateText);
   const setRecordState=(label,state)=>{stateText.textContent=label;recordState.dataset.status=state;};
   function syncHeaderStatus(){
    if(head){setRecordState(r.weights?'Grading rule set':'Select grading rule',r.weights?'ready':'draft');return;}
    if(r.submitted){setRecordState('Submitted','submitted');return;}
    if(dirty){setRecordState('Unsaved changes','unsaved');return;}
    if(serverReady&&!hasUnconfirmedLocalState()){
     setRecordState('Ready to submit','ready');
    }else{
     setRecordState('Draft','draft');
    }
   }
   syncHeaderStatus();

   // Live sync chip distinguishing: Saved locally, Pending synchronization, Synchronized, Synchronization failed
   const syncChip=el('button');syncChip.type='button';syncChip.className='ecr-sync-chip';
   function renderSyncChip(){
    syncChip.replaceChildren();
    if(syncState.syncFailed||syncState.needsReview>0||syncState.storageUnavailable){
     syncChip.dataset.sync='failed';
     syncChip.append(ecrIcon('alertTriangle','ecr-ico-sm'),el('span','Synchronization failed'));
     syncChip.title='One or more drafts failed to synchronize or need authorized review. Click to open sync queue.';
    }else if(syncState.syncing||syncState.pendingEcr>0){
     syncChip.dataset.sync='pending';
     const lbl=syncState.syncing?'Pending synchronization…':'Pending synchronization ('+syncState.pendingEcr+')';
     syncChip.append(ecrIcon('clock','ecr-ico-sm'),el('span',lbl));
     syncChip.title='Draft changes are queued on this device and waiting for server confirmation.';
    }else if(!syncState.online||syncState.localSavedCount>0){
     syncChip.dataset.sync='local';
     syncChip.append(ecrIcon('cloudOff','ecr-ico-sm'),el('span','Saved locally'));
     syncChip.title='Offline mode. Draft scores save locally on this device until reconnected.';
    }else{
     syncChip.dataset.sync='synced';
     syncChip.append(ecrIcon('cloudCheck','ecr-ico-sm'),el('span','Synchronized'));
     syncChip.title='Connected and synchronized with AttendiGo.';
    }
    syncHeaderStatus();
   }
   syncChip.onclick=()=>{
    if(window.AttendigoOffline?.showQueue)window.AttendigoOffline.showQueue();
    else if(window.AttendigoOffline?.sync&&syncState.online)window.AttendigoOffline.sync();
   };
   if(!head){renderSyncChip();syncListeners.add(renderSyncChip);}

   const reloadBtn=button(headerActions,'Reload',async()=>{if(await discard()){setDirty(false);await load();}},'refresh');
   reloadBtn.type='button';reloadBtn.className='ecr-icon-btn';reloadBtn.title='Reload latest class record from server';
   if(head)headerActions.prepend(recordState);
   else headerActions.prepend(recordState,syncChip);
   heading.append(headerActions);
   work.append(heading);

   // 2. Three Compact, Balanced Grading Component Summary Cards (percentages strictly from r.weights)
   let jumpToAssessmentGroup=null;
   let distributionEl=null;
   function renderWeightCards(){
    if(!r.weights||!distributionEl)return;
    distributionEl.replaceChildren();
    const cardSpecs=[
     {key:'written',name:'Written / oral work',icon:'pen',groupIndex:0,kinds:[0]},
     {key:'performance',name:'Performance tasks',icon:'layers',groupIndex:1,kinds:[1]},
     {key:'exams',name:'Examinations',icon:'clipboardCheck',groupIndex:2,kinds:[2,3,4]}
    ];
    cardSpecs.forEach((spec,i)=>{
     const interactive=!head&&!r.submitted;
     const card=el(interactive?'button':'div');
     if(interactive){
      card.type='button';
      card.onclick=()=>jumpToAssessmentGroup?.(spec.groupIndex);
      card.title='View '+spec.name+' assessments';
     }
     card.className='ecr-weight-card';
     card.dataset.component=spec.key;
     const row=el('div');row.className='ecr-weight-row';
     const labelWrap=el('div');labelWrap.className='ecr-weight-label';
     const icoWrap=el('span');icoWrap.className='ecr-weight-icon';icoWrap.append(ecrIcon(spec.icon,'ecr-ico-sm'));
     const copy=el('div');copy.className='ecr-weight-copy';
     const titleEl=el('span',spec.name);titleEl.className='ecr-weight-title';
     copy.append(titleEl);
     let pct=0,tone='default';
     if(!head){
      const items=r.activities.filter(a=>spec.kinds.includes(a.kind));
      const subEl=el('span');subEl.className='ecr-weight-sub';
      if(spec.key==='exams'){
       const present=items.length;
       let totalCells=0,filledCells=0;
       for(const act of items){
        const miss=r.roster.filter(s=>!Object.hasOwn(act.scores,s.id)).length;
        totalCells+=r.roster.length;
        filledCells+=(r.roster.length-miss);
       }
       if(present===3&&r.roster.length>0&&filledCells===totalCells){
        subEl.textContent='3 of 3 complete';tone='complete';pct=100;
       }else if(present===0){
        subEl.textContent='0 of 3 added';tone='warning';pct=0;
       }else{
        const missingCells=totalCells-filledCells;
        subEl.textContent=present<3?(present+' of 3 added'):(r.roster.length?missingCells+' missing':'3 of 3 added');
        tone='warning';
        pct=Math.round((present/3)*(totalCells>0?(filledCells/totalCells):0.5)*100);
       }
      }else{
       if(items.length===0){
        subEl.textContent='No assessments yet';tone='warning';pct=0;
       }else if(!r.roster.length){
        subEl.textContent=items.length+(items.length===1?' item':' items');tone='default';pct=0;
       }else{
        const totalCells=items.length*r.roster.length;
        let missingCells=0;
        for(const act of items)missingCells+=r.roster.filter(s=>!Object.hasOwn(act.scores,s.id)).length;
        pct=Math.round(((totalCells-missingCells)/totalCells)*100);
        subEl.textContent=missingCells===0?(items.length+(items.length===1?' item · Complete':' items · Complete')):(items.length+(items.length===1?' item · ':' items · ')+missingCells+' missing');
        tone=missingCells===0?'complete':'warning';
       }
      }
      subEl.dataset.tone=tone;
      copy.append(subEl);
     }
     labelWrap.append(icoWrap,copy);
     const pctWrap=el('div');pctWrap.className='ecr-weight-pct-wrap';
     const pctEl=el('strong',r.weights[i]+'%');pctEl.className='ecr-weight-pct';
     pctWrap.append(pctEl);
     row.append(labelWrap,pctWrap);
     card.append(row);
     if(!head){
      const track=el('div');track.className='ecr-progress-track';
      const fill=el('div');fill.className='ecr-progress-fill';
      fill.style.width=pct+'%';fill.dataset.tone=tone;
      track.append(fill);card.append(track);
     }
     distributionEl.append(card);
    });
   }
   if(r.weights){
    distributionEl=el('div');distributionEl.className='ecr-weights';
    renderWeightCards();
    work.append(distributionEl);
   }else{
    const ruleNotice=el('div');ruleNotice.className='ecr-rule-banner';
    ruleNotice.append(ecrIcon('lock','ecr-ico-sm'),el('span',head?'Select the applicable grading rule for this subject.':'The Department Head must select the grading rule for this subject. Scores can be saved now.'));
    work.append(ruleNotice);
   }

   const labels=['Written or oral works','Product or performance tasks','Examinations'];
   if(head){
    if(r.weights){work.append(el('p',[r.ruleName,r.guideline].filter(Boolean).join(' · ')));return;}
    if(year.start!==2026)return;
    if(loadedFromOffline||isOfflineNow()){
     work.append(el('p','Connect to the internet to apply a grading rule. Cached rules are read-only.'));return;
    }
    const ruleSection=el('section');ruleSection.className='assessment-section';ruleSection.style.padding='1rem';
    const options=['Choose a rule',...learningAreas.map(area=>area.name),'Program guideline'];
    const choice=select(ruleSection,'Which grading rule applies to '+rows[0].subject+'?',options);choice.id='ecrGuideRuleChoice';
    const info=el('p'),custom=el('div');ruleSection.append(info,custom);
    const reference=field(custom,'Program guideline or memorandum',input('text',''));reference.maxLength=250;
    const fields=labels.map(l=>field(custom,l+' (%)',input('number','')));
    const save=button(ruleSection,'Apply grading rule',async()=>{
     if(isOfflineNow())throw offlineNetworkError(true);
     const ruleName=options[choice.value];
     const payload=ruleName==='Program guideline'?{guideline:reference.value,weights:fields.map(f=>Number(f.value))}:{};
     await api('record',{...base,ruleName,...payload});await load();
    },'checkCircle');save.id='ecrGuideApplyRule';
    function preview(){
     const areaItem=learningAreas[Number(choice.value)-1];
     custom.hidden=options[choice.value]!=='Program guideline';save.disabled=choice.value==='0';
     info.textContent=areaItem?'Written / oral work '+areaItem.weights[0]+'% · Performance tasks '+areaItem.weights[1]+'% · Examinations '+areaItem.weights[2]+'% · DepEd Order No. 015, s. 2026':
      custom.hidden?'Choose the learning area used for this subject across the department’s sections for this grade and school year.':'Use the documented program weights for subjects with the same ST1, ST2 and term exam split (30%, 30%, 40%).';
    }
    choice.onchange=preview;preview();
    work.append(ruleSection);
    return;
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
    // Class performance summary strip (this subject only) — clickable quick filter.
    const summaryStrip=el('div');summaryStrip.className='ecr-summary-strip';
    const honorsCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g>=90;}).length;
    const passingCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g>=75&&g<90;}).length;
    const belowCount=r.roster.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g<75;}).length;
    const incompleteCount=r.roster.filter(({id})=>!Number.isFinite(grades.get(id))).length;
    const totalCount=r.roster.length;
    let quickBandKey=null;
    const statButtons=[];
    for(const [label,count,tone,filterIndex] of [
     ['Honors (90–100)',honorsCount,'honors','honors-all'],
     ['Passing (75–89)',passingCount,'passing',4],
     ['Below 75',belowCount,'below',5],
     ['Incomplete',incompleteCount,'incomplete',6]
    ]){
     const stat=el('button');stat.type='button';stat.className='ecr-summary-stat';stat.dataset.band=tone;
     stat.setAttribute('aria-pressed','false');
     const meta=el('div');meta.className='ecr-summary-stat-meta';
     const pctStr=totalCount?Math.round((count/totalCount)*100)+'% of class':'—';
     meta.append(el('span',label),el('small',pctStr));
     stat.append(meta,el('strong',String(count)));
     stat.onclick=()=>{
      if(filterIndex==='honors-all'){
       quickBandKey=quickBandKey==='honors-all'?null:'honors-all';
       filter.value='0';
      }else{
       quickBandKey=null;
       filter.value=Number(filter.value)===filterIndex?'0':String(filterIndex);
      }
      onFilterChange();
     };
     statButtons.push({stat,filterIndex});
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
    function syncStatPressed(){
     for(const {stat,filterIndex} of statButtons){
      const active=filterIndex==='honors-all'?quickBandKey==='honors-all':(quickBandKey===null&&Number(filter.value)===filterIndex);
      stat.setAttribute('aria-pressed',String(active));
     }
    }
    function filteredLearners(){
     const band=bands[Number(filter.value)-1];
     const termQuery=search.value.trim().toLowerCase();
     let learners=r.roster;
     if(termQuery)learners=learners.filter(l=>l.name.toLowerCase().includes(termQuery)||String(l.id).toLowerCase().includes(termQuery));
     if(quickBandKey==='honors-all'){
      learners=learners.filter(({id})=>{const g=grades.get(id);return Number.isFinite(g)&&g>=90;})
       .slice().sort((a,b)=>grades.get(b.id)-grades.get(a.id));
     }else if(band){
      learners=learners.filter(({id})=>bandFor(grades.get(id))===band);
      const direction=band.key==='below'?1:-1;
      if(band.key!=='incomplete')learners=learners.slice().sort((a,b)=>direction*(grades.get(a.id)-grades.get(b.id)));
     }
     status.textContent=(band||termQuery||quickBandKey)
      ?(learners.length?learners.length+' of '+r.roster.length+' learners':'No learners match the current filter.')
      :'';
     syncStatPressed();
     return learners;
    }
    if(!r.roster.length){
     const emptyBox=el('div');emptyBox.className='ecr-empty-state';
     const ico=el('span');ico.className='ecr-empty-icon';ico.append(ecrIcon('users'));
     const copy=el('div');copy.className='ecr-empty-copy';
     const diagNote=r.enrollmentDiagnostics?.nonEnrolledInSection
      ?' ('+r.enrollmentDiagnostics.nonEnrolledInSection+' inactive or non-enrolled record(s) found for this section).'
      :r.enrollmentDiagnostics?.enrolledOtherYear
      ?' ('+r.enrollmentDiagnostics.enrolledOtherYear+' learner(s) found in another school year).'
      :'.';
     copy.append(
      el('strong','No enrolled learners in this grade sheet'),
      el('span','Ask the School Admin to verify active enrollment and section assignment for '+base.grade+' – '+base.section+diagNote+' This view refreshes automatically when enrollment updates.')
     );
     emptyBox.append(ico,copy);
     panel.append(emptyBox);
     container.append(panel);
     return;
    }
    const activities=r.activities.slice().sort((a,b)=>a.kind-b.kind);
    const calcStartIndex=1+activities.length;
    const body=table(['Learner',...activities.map(a=>a.title),'Written total','Performance total','Written points','Performance points','Exam points','Initial grade','Term grade']);
    const headers=body.parentElement.tHead.rows[0].cells;
    activities.forEach((activity,index)=>{
     const header=headers[index+1];
     header.classList.add('ecr-assessment-column');
     header.dataset.comp=String(Math.min(activity.kind,2));
     const points=el('small','Max '+activity.max);header.append(points);
     if(!r.submitted){
      const editBtn=button(header,'Edit',()=>edit(activity.kind,activity),'edit');
      editBtn.type='button';
      editBtn.setAttribute('aria-label','Edit scores for '+activity.title);
     }
    });
    for(let c=calcStartIndex;c<headers.length;c++){
     headers[c].classList.add('ecr-col-calc');
     if(c===calcStartIndex)headers[c].classList.add('ecr-col-calc-start');
    }
    for(const learner of r.roster){
     const tr=learnerRow(body,learner),d=r.details?.[learner.id];
     const totals=[0,1].map(kind=>{
      const items=activities.filter(a=>a.kind===kind);
      if(!items.length||items.some(a=>!Object.hasOwn(a.scores,learner.id)))return 'Pending';
      return items.reduce((n,a)=>n+a.scores[learner.id],0)+' / '+items.reduce((n,a)=>n+a.max,0);
     });
     const rawScores=activities.map(a=>Object.hasOwn(a.scores,learner.id)?a.scores[learner.id]:'Pending');
     const calcValues=[...totals,...[0,1,2].map(i=>d?d.points[i].toFixed(2):'—'),d?d.initialGrade.toFixed(2):'—'];
     for(const v of rawScores){
      const td=tr.insertCell();td.textContent=String(v);
      if(v==='Pending')td.classList.add('ecr-cell-pending');
     }
     calcValues.forEach((v,idx)=>{
      const td=tr.insertCell();td.textContent=v;td.classList.add('ecr-col-calc');
      if(idx===0)td.classList.add('ecr-col-calc-start');
      if(v==='Pending')td.classList.add('ecr-cell-pending');
     });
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
    filter.onchange=()=>{quickBandKey=null;onFilterChange();};
    search.oninput=onFilterChange;
    container.append(panel);
   }

   if(r.submitted){
    addRosterControl();
    const results=el('section');results.className='ecr-results';
    results.append(el('h3','Submitted grades'));
    const rosterResults=el('div');results.append(rosterResults);
    const entries=new Map();
    for(const learner of r.roster){
     const detail=el('details'),line=el('summary');
     const grade=r.submitted[learner.id];
     line.title=learner.name;
     line.setAttribute('aria-label',learner.name+' · '+(grade??'Incomplete'));
     const badge=el('span',grade??'—');badge.className='ecr-grade-badge';
     badge.dataset.band=grade==null?'incomplete':grade>=98?'highest':grade>=95?'high':grade>=90?'honors':grade>=75?'passing':'below';
     const affordance=ecrIcon('chevronDown','ecr-ico-sm');
     affordance.classList.add('ecr-results-chevron');
     line.append(buildLearnerIdentity(learner),badge,affordance);
     detail.append(line);
     const body=table(['Assessment','Score']);
     detail.append(body.parentElement);
     for(const a of r.activities){const tr=body.insertRow();tr.insertCell().textContent=a.title;tr.insertCell().textContent=(Object.hasOwn(a.scores,learner.id)?a.scores[learner.id]:'—')+' / '+a.max;}
     entries.set(learner.id,detail);
    }
    bindRoster((label,count)=>{
     const section=el('div');
     if(label){const headingEl=el('h4');headingEl.className='ecr-group-heading';groupLabel(headingEl,label,count);section.append(headingEl);}
     rosterResults.append(section);return section;
    },(section,learner,number)=>{
     const detail=entries.get(learner.id);
     const numEl=detail?.querySelector('.ecr-learner-num');
     if(numEl)numEl.textContent=String(number);
     section.append(detail);
    },()=>rosterResults.replaceChildren());
    work.append(results);
    const all=el('details');all.className='ecr-comparison';all.append(el('summary','Compare assessments across the class'));work.append(all);
    classSheet(all);return;
   }

   const form=el('div');
   const summary=el('div');
   work.append(form,summary);
   // Place target-grade planner below the primary grade sheet so scores stay above the fold.
   gradePlanner(work);

   function gradePlanner(container){
    if(!r.roster.length)return;
    const panel=el('details');panel.className='assessment-section ecr-grade-planner';
    const toggle=el('summary');toggle.className='assessment-heading';
    const titleWrap=el('span');titleWrap.style.display='inline-flex';titleWrap.style.alignItems='center';titleWrap.style.gap='.42rem';
    titleWrap.append(ecrIcon('target','ecr-ico-sm'),el('span','Check a target grade'));
    toggle.append(titleWrap);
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
     const missingPlannerKinds=components.filter((_,i)=>!(omitST2&&i===3)&&!r.activities.some(a=>a.kind===i));
     const pending=r.activities.filter(a=>!Object.hasOwn(a.scores,id));
     if(missingPlannerKinds.length)result.append(el('p','Missing assessments: '+missingPlannerKinds.join(', ')));
     if(pending.length)result.append(el('p','Awaiting scores: '+pending.map(a=>a.title).join(', ')));
     if(missingPlannerKinds.length||pending.length>1){
      if(pending.length>1)result.append(el('p','Enter remaining pending scores until at most one assessment is missing to calculate a single-assessment target.'));
      return;
     }
     if(current&&current.grade>=goal){result.append(el('p','Target reached.'));return;}
     const options=[];
     for(const a of (pending.length?pending:r.activities)){
      const scenario={...a,scores:{[id]:a.max}};
      const scenarioRecords=r.activities.map(item=>item===a?scenario:item);
      function gradeAt(score){scenario.scores[id]=score;return breakdown(scenarioRecords,id,r.weights,{omitST2})?.grade;}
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
      const before=Object.hasOwn(a.scores,id)?a.scores[id]:'Pending';
      list.append(el('li',a.title+' · '+before+' → '+needed+' / '+a.max+' · projected grade '+grade));
     }
    }
    learner.onchange=update;target.oninput=update;projection.onchange=update;panel.ontoggle=()=>{if(panel.open)update();};
   }

   let activeView=rememberedViews.has(recordKey)?rememberedViews.get(recordKey):(r.activities.length?1:0);
   function overview(){
    layouts.length=0;
    form.replaceChildren();form.oninput=null;summary.replaceChildren();setDirty(false);
    recordState.disabled=false;
    syncHeaderStatus();

    const incompleteChecks=readiness.checks.filter(c=>c.status==='incomplete');
    const isConfirmedReady=serverReady&&!hasUnconfirmedLocalState();

    // 3. Compact, collapsible Submission readiness panel powered by shared validation.
    const readinessEl=el('section');readinessEl.className='ecr-readiness';
    readinessEl.id='ecr-submission-requirements';readinessEl.tabIndex=-1;
    readinessEl.setAttribute('aria-labelledby','ecr-submission-heading');
    readinessEl.dataset.ready=String(isConfirmedReady);
    readinessEl.dataset.hasBlocker=String(incompleteChecks.length>0);

    const rBar=el('div');rBar.className='ecr-readiness-bar';
    const rSummary=el('div');rSummary.className='ecr-readiness-summary';
    const rIcon=el('span');rIcon.className='ecr-readiness-icon';
    rIcon.append(ecrIcon(isConfirmedReady?'checkCircle':incompleteChecks.length?'alertTriangle':'clock','ecr-ico-sm'));

    const rTitleWrap=el('div');rTitleWrap.className='ecr-readiness-title';
    const rTitleRow=el('div');rTitleRow.className='ecr-readiness-title-row';
    const rTitle=el('h3','Submission readiness');rTitle.id='ecr-submission-heading';
    const rFrac=el('span',readiness.completedCount+' of '+readiness.applicableCount+' complete');
    rFrac.className='ecr-readiness-fraction';
    rTitleRow.append(rTitle,rFrac);

    const rSub=el('p');
    if(hasUnconfirmedLocalState()){
     rSub.textContent=syncState.syncFailed
      ?'Synchronization failed — resolve pending drafts before server readiness can be confirmed.'
      :'Local or offline changes pending synchronization — readiness is not yet server-confirmed.';
    }else if(isConfirmedReady){
     rSub.textContent='All policy requirements are complete. Ready to submit in Term grades.';
    }else{
     rSub.textContent='Remaining: '+incompleteChecks.map(c=>c.label).join(' · ');
    }
    rTitleWrap.append(rTitleRow,rSub);
    rSummary.append(rIcon,rTitleWrap);

    const rControls=el('div');rControls.className='ecr-readiness-controls';
    const meter=el('div');meter.className='ecr-readiness-meter';
    const meterTrack=el('div');meterTrack.className='ecr-readiness-meter-track';
    const meterFill=el('div');meterFill.className='ecr-readiness-meter-fill';
    meterFill.style.width=(hasUnconfirmedLocalState()?Math.min(readiness.progressPercent,95):readiness.progressPercent)+'%';
    meterTrack.append(meterFill);
    const meterPct=el('span',readiness.progressPercent+'%');meterPct.className='ecr-readiness-meter-pct';
    meter.append(meterTrack,meterPct);

    // Compact by default when learners exist so Grade Sheet stays primary above the fold.
    const defaultOpen=readinessExpanded.has(recordKey)?readinessExpanded.get(recordKey):(!r.roster.length&&incompleteChecks.length>0);
    const toggleBtn=el('button');toggleBtn.type='button';toggleBtn.className='ecr-readiness-toggle';
    const rBody=el('div');rBody.className='ecr-readiness-body';rBody.id='ecr-readiness-details';
    rBody.hidden=!defaultOpen;
    const toggleLabel=el('span',defaultOpen?'Hide':'Details');
    toggleBtn.setAttribute('aria-expanded',String(defaultOpen));
    toggleBtn.setAttribute('aria-controls',rBody.id);
    toggleBtn.append(toggleLabel,ecrIcon('chevronDown','ecr-ico-sm'));
    toggleBtn.onclick=()=>{
     const open=rBody.hidden;
     rBody.hidden=!open;
     readinessExpanded.set(recordKey,open);
     toggleBtn.setAttribute('aria-expanded',String(open));
     toggleLabel.textContent=open?'Hide':'Details';
    };
    rControls.append(meter,toggleBtn);
    rBar.append(rSummary,rControls);
    readinessEl.append(rBar);

    if(hasUnconfirmedLocalState()){
     const syncNote=el('div');syncNote.className='ecr-readiness-notice';
     syncNote.append(
      ecrIcon(syncState.syncFailed?'alertTriangle':'cloudOff','ecr-ico-sm'),
      el('span','Local draft changes are not yet server-confirmed. Synchronize online before submitting official term grades.')
     );
     rBody.append(syncNote);
    }

    function checkDetail(chk){
     if(chk.key==='enrollment'){
      if(chk.status==='complete')return chk.count+' enrolled '+(chk.count===1?'learner':'learners')+' linked to '+base.grade+' – '+base.section+'.';
      const extra=r.enrollmentDiagnostics?.nonEnrolledInSection
       ?' ('+r.enrollmentDiagnostics.nonEnrolledInSection+' non-enrolled or inactive record(s) found for this section).'
       :r.enrollmentDiagnostics?.enrolledOtherYear
       ?' ('+r.enrollmentDiagnostics.enrolledOtherYear+' learner(s) enrolled under another school year).'
       :'.';
      return 'No active enrolled learners found for '+base.grade+' – '+base.section+extra+' Ask the School Admin to verify enrollment and section assignment.';
     }
     if(chk.key==='grading_rule'){
      return chk.status==='complete'
       ?'Approved weights confirmed ('+r.weights.join('% / ')+'%).'
       :'Ask the Department Head to apply the approved grading rule for '+base.subject+'.';
     }
     if(chk.key==='assessments'){
      if(chk.status==='complete')return 'All required grading components have at least one assessment.';
      return 'Select a missing component to add it directly on this page:';
     }
     if(chk.key==='max_scores'){
      if(chk.status==='inapplicable')return 'Applies once assessments are added.';
      return chk.status==='complete'?'Every assessment has a valid highest possible score.':'Update assessments with missing or invalid maximum scores.';
     }
     if(chk.key==='learner_scores'){
      if(chk.status==='inapplicable')return !r.roster.length?'Applies once enrolled learners are linked.':'Applies once assessments are added.';
      if(chk.status==='complete')return 'All enrolled learner scores are recorded (zero scores are counted as valid entries).';
      return chk.gaps.map(g=>{
       const parts=[];
       if(g.missingCount)parts.push(g.missingCount+' missing');
       if(g.invalidCount)parts.push(g.invalidCount+' out of range');
       return g.title+' ('+parts.join(', ')+')';
      }).join('; ')+'.';
     }
     if(chk.key==='term_grades'){
      if(chk.status==='inapplicable')return 'Applies once required assessments and scores are complete.';
      return chk.status==='complete'?'Every enrolled learner has a calculated term grade.':chk.ungradedCount+' learner(s) still have no calculated term grade.';
     }
     return '';
    }

    for(const chk of readiness.checks){
     const row=el('div');row.className='ecr-readiness-item';
     row.dataset.state=chk.status;row.dataset.category=chk.category;
     const info=el('div');info.className='ecr-readiness-item-info';
     const bullet=el('span');bullet.className='ecr-readiness-bullet';
     const icoName=chk.status==='complete'?'checkCircle':chk.status==='inapplicable'?'minusCircle':(chk.category==='enrollment'?'alertCircle':'alertTriangle');
     bullet.append(ecrIcon(icoName,'ecr-ico-sm'));
     const text=el('div');text.className='ecr-readiness-item-text';
     const headRow=el('div');headRow.className='ecr-readiness-item-head';
     const stateBadge=el('span',chk.status==='complete'?'Completed':chk.status==='inapplicable'?'Not applicable':'Incomplete');
     stateBadge.className='ecr-req-badge';
     headRow.append(el('strong',chk.label),stateBadge);
     text.append(headRow,el('small',checkDetail(chk)));
     info.append(bullet,text);row.append(info);

     const itemActions=el('div');itemActions.className='ecr-readiness-item-actions';
     if(chk.status==='incomplete'){
      if(chk.key==='enrollment'||chk.key==='grading_rule'){
       const relBtn=button(itemActions,'Reload record',async()=>{await load();},'refresh');
       relBtn.type='button';
      }else if(chk.key==='assessments'&&chk.missingKinds?.length){
       // Direct in-page highlight/scroll to the integrated assessment category on this page.
       for(const mk of chk.missingKinds){
        const chip=el('button');chip.type='button';chip.className='ecr-req-chip-btn';
        chip.append(ecrIcon('plus','ecr-ico-sm'),el('span',mk.name));
        chip.onclick=()=>{
         jumpToAssessmentGroup?.(Math.min(mk.kind,2));
        };
        chip.setAttribute('aria-label','Jump to '+mk.name+' section');
        itemActions.append(chip);
       }
      }else if(chk.key==='learner_scores'&&chk.gaps?.length){
       for(const g of chk.gaps.slice(0,3)){
        const actObj=r.activities.find(a=>a.id===g.id);
        if(actObj){
         const btn=button(itemActions,'Enter: '+g.title,async()=>{activeView=0;rememberedViews.set(recordKey,0);edit(actObj.kind,actObj);},'edit');
         btn.type='button';btn.setAttribute('aria-label','Enter missing scores for '+g.title);
        }
       }
      }else if(chk.key==='term_grades'){
       const gsBtn=button(itemActions,'View grade sheet',()=>{openView(1);},'table');
       gsBtn.type='button';
      }
     }
     if(itemActions.childElementCount)row.append(itemActions);
     rBody.append(row);
    }
    readinessEl.append(rBody);
    summary.append(readinessEl);
    recordState.setAttribute('aria-controls',readinessEl.id);

    // 4. Navigation Tabs + Compact Segmented View Controls
    const navBar=el('div');navBar.className='ecr-nav-bar';
    const nav=el('nav');nav.className='record-nav';nav.setAttribute('aria-label','Class record views');
    const assessmentPane=el('div'),sheetPane=el('div'),termPane=el('div');
    assessmentPane.className='assessment-grid ecr-tab-panel';
    sheetPane.className='ecr-tab-panel';
    termPane.className='term-pane ecr-tab-panel';
    const panes=[assessmentPane,sheetPane,termPane];
    const tabSpecs=[
     {label:'Assessments',icon:'clipboardList',count:String(r.activities.length)},
     {label:'Grade sheet',icon:'table',count:String(r.roster.length)},
     {label:'Term grades',icon:'graduationCap',count:isConfirmedReady?'✓':String(incompleteChecks.length)}
    ];
    const switches=tabSpecs.map((tab,index)=>{
     const b=el('button');b.type='button';
     if(index===0)b.id='ecrGuideAssessmentTab';else if(index===1)b.id='ecrGuideGradeSheetTab';else b.id='ecrGuideTermGradesTab';
     const lbl=el('span',tab.label);lbl.className='ecr-tab-label';
     const countEl=el('span',tab.count);countEl.className='ecr-tab-count';
     b.append(ecrIcon(tab.icon,'ecr-ico-sm'),lbl,countEl);
     b.onclick=()=>{
      activeView=index;
      rememberedViews.set(recordKey,index);
      panes.forEach((pane,i)=>{pane.hidden=i!==index;switches[i].setAttribute('aria-pressed',String(i===index));});
     };
     b.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const target=e.key==='Home'?0:e.key==='End'?switches.length-1:(index+(e.key==='ArrowRight'?1:-1)+switches.length)%switches.length;
      switches[target].click();switches[target].focus();
     };
     nav.append(b);return b;
    });
    navBar.append(nav,makeLearnerViewToggle());
    summary.append(navBar,...panes);

    function openView(index){
     switches[index].click();
     switches[index].focus({preventScroll:true});
     nav.scrollIntoView({block:'nearest',behavior:'smooth'});
    }
    function reviewRequirements(){
     if(isConfirmedReady){openView(2);return;}
     if(rBody.hidden)toggleBtn.click();
     readinessEl.focus({preventScroll:true});
     readinessEl.scrollIntoView({block:'nearest',behavior:'smooth'});
    }
    recordState.onclick=reviewRequirements;

    // 5. Integrated Assessment Management
    const groupMeta=[
     {name:'Written or oral work',icon:'pen',weightIndex:0,addLabel:'Add written work',emptyCopy:'Add quizzes, seatwork, or oral recitations for this term.'},
     {name:'Performance tasks',icon:'layers',weightIndex:1,addLabel:'Add task',emptyCopy:'Add projects, lab work, demonstrations, or outputs.'},
     {name:'Examinations',icon:'clipboardCheck',weightIndex:2,addLabel:null,emptyCopy:null}
    ];
    const groups=groupMeta.map((meta,i)=>{
     const group=el('section');group.className='assessment-section';
     const headingBar=el('div');headingBar.className='assessment-heading';
     const titleArea=el('div');titleArea.className='assessment-heading-title';
     const titleMain=el('div');titleMain.className='assessment-heading-main';
     titleMain.append(ecrIcon(meta.icon,'ecr-ico-sm'),el('h3',meta.name));
     const metaRowEl=el('div');metaRowEl.className='assessment-heading-meta';
     const items=r.activities.filter(a=>i<2?a.kind===i:a.kind>=2);
     if(r.weights){
      metaRowEl.append(Object.assign(el('span',r.weights[meta.weightIndex]+'%'),{className:'assessment-meta-pill'}));
     }
     const totalPts=items.reduce((sum,a)=>sum+a.max,0);
     const countPill=el('span',i<2?(items.length+(items.length===1?' item':' items')+(totalPts?' · '+totalPts+' pts':'')):(items.length+' of 3'));
     countPill.className='assessment-meta-pill';
     metaRowEl.append(countPill);
     titleArea.append(titleMain,metaRowEl);
     headingBar.append(titleArea);
     if(i<2){
      const addBtn=button(headingBar,meta.addLabel,()=>edit(i),'plus');
      addBtn.type='button';if(i===0)addBtn.id='ecrGuideAddWritten';addBtn.className='ecr-add-btn';
     }
     group.append(headingBar);assessmentPane.append(group);return group;
    });
    const examGrid=el('div');examGrid.className='ecr-exam-grid';
    groups[2].append(examGrid);
    const examShares={2:'30% of exam',3:'30% of exam',4:'40% of exam'};

    jumpToAssessmentGroup=groupIdx=>{
     openView(0);
     const target=groups[groupIdx];
     if(!target)return;
     target.scrollIntoView({block:'nearest',behavior:'smooth'});
     target.classList.remove('ecr-highlight-pulse');
     void target.offsetWidth;
     target.classList.add('ecr-highlight-pulse');
     setTimeout(()=>target.classList.remove('ecr-highlight-pulse'),1100);
    };

    components.forEach((name,kind)=>{
     const group=kind<2?groups[kind]:examGrid;
     const saved=r.activities.filter(a=>a.kind===kind);
     if(!saved.length){
      if(kind<2){
       const empty=el('div');empty.className='ecr-empty-state';
       const ico=el('span');ico.className='ecr-empty-icon';ico.append(ecrIcon(groupMeta[kind].icon,'ecr-ico-sm'));
       const copy=el('div');copy.className='ecr-empty-copy';
       copy.append(el('strong','No assessments yet'),el('span',groupMeta[kind].emptyCopy));
       empty.append(ico,copy);
       group.append(empty);return;
      }
      const row=el('div');row.className='assessment-entry';
      const top=el('div');top.className='ecr-exam-card-head';
      top.append(el('strong',name),Object.assign(el('span',examShares[kind]),{className:'ecr-exam-share'}));
      const sub=el('small','Not added yet');
      const info=el('div');info.className='assessment-entry-info';info.append(top,sub);
      row.append(info);
      const addExam=button(row,'Add',()=>edit(kind),'plus');
      addExam.type='button';addExam.setAttribute('aria-label','Add '+name);
      group.append(row);return;
     }
     for(const a of saved){
      const pending=r.roster.filter(s=>!Object.hasOwn(a.scores,s.id));
      const scoredCount=r.roster.length-pending.length;
      const row=el('div');row.className='assessment-entry';
      const info=el('div');info.className='assessment-entry-info';
      if(kind>=2){
       const top=el('div');top.className='ecr-exam-card-head';
       top.append(el('strong',a.title),Object.assign(el('span',examShares[kind]),{className:'ecr-exam-share'}));
       info.append(top);
      }else{
       info.append(el('strong',a.title));
      }
      const metaLine=el('small');
      if(kind>=2)metaLine.append(el('span',name));
      metaLine.append(Object.assign(el('span',a.max+' pts'),{className:'ecr-score-badge'}));
      const compBadge=el('span');compBadge.className='ecr-completion-badge';
      if(!r.roster.length){
       compBadge.append(el('span','Awaiting roster'));
      }else if(pending.length){
       compBadge.dataset.state='missing';
       compBadge.append(ecrIcon('clock','ecr-ico-sm'),el('span',scoredCount+'/'+r.roster.length+' · '+pending.length+' missing'));
      }else{
       compBadge.dataset.state='complete';
       compBadge.append(ecrIcon('checkCircle','ecr-ico-sm'),el('span',scoredCount+'/'+r.roster.length+' saved'));
      }
      metaLine.append(compBadge);
      info.append(metaLine);
      const followChips=[];
      for(const learner of pending){
       const note=a.followUp?.[learner.id];
       if(note){
        const chip=el('span');chip.className='ecr-followup-chip';
        chip.append(ecrIcon('clock','ecr-ico-sm'),el('span',readableNamePart(learner.name)+' · '+(note.status==='makeup'?'Make-up '+note.date:'Awaiting')));
        followChips.push(chip);
       }
      }
      if(followChips.length){
       const listEl=el('div');listEl.className='ecr-followup-list';listEl.append(...followChips);
       info.append(listEl);
      }
      row.append(info);
      const editBtn=button(row,'Edit',()=>edit(kind,a),'edit');
      editBtn.type='button';editBtn.setAttribute('aria-label','Edit '+a.title);
      group.append(row);
     }
    });

    classSheet(sheetPane);

    // 6. Term Grades Pane
    const termHead=el('div');termHead.className='ecr-term-header';
    termHead.append(el('h3','Term grades'));
    termPane.append(termHead);
    if(!isConfirmedReady){
     termPane.append(el('p',hasUnconfirmedLocalState()
      ?'Synchronize pending local changes while online before submitting official term grades.'
      :'Grade submission is unavailable until all submission readiness requirements are complete.'));
    }else{
     termPane.append(el('p','All required assessments and scores are server-confirmed. Submit when ready; an online connection is required.'));
    }
    if(r.roster.length){
     const t=table(['Learner','Saved term grade']);
     for(const s of r.roster){
      const tr=learnerRow(t,s);
      const grade=r.grades[s.id];
      const td=tr.insertCell();
      const badge=el('span',grade??'Incomplete');badge.className='ecr-grade-badge';
      badge.dataset.band=grade==null?'incomplete':grade>=98?'highest':grade>=95?'high':grade>=90?'honors':grade>=75?'passing':'below';
      td.append(badge);
     }
     const termScroll=el('div');termScroll.className='ecr-table-scroll';
     termScroll.append(groupTable(t).grid);
     termPane.append(termScroll);
    }else{
     const empty=el('div');empty.className='ecr-empty-state';
     empty.append(Object.assign(el('span'),{className:'ecr-empty-icon'}),Object.assign(el('div'),{className:'ecr-empty-copy'}));
     empty.firstChild.append(ecrIcon('users'));
     empty.lastChild.append(el('strong','No enrolled learners to submit'),el('span','Verify enrollment with the School Admin before submitting term grades.'));
     termPane.append(empty);
    }
    const termActions=el('div');termActions.className='ecr-term-actions';
    if(!isConfirmedReady){
     const revBtn=button(termActions,'Review submission readiness',reviewRequirements,'alertTriangle');
     revBtn.type='button';
    }
    const submit=button(termActions,'Submit term grades',async()=>{
     if(navigator.onLine===false||hasUnconfirmedLocalState())throw Error('Official grade submission requires an online connection and server confirmation. Offline drafts are never submitted automatically.');
     if(!await window.AppDialog.confirm('Submit saved term grades to the class adviser and close this record for editing?'))return;
     setRecordState('Submitting…','saving');
     await api('record',{...base,revision:r.revision,submit:true});await load();
     setMessage('Term grades submitted and locked as official.','success');
    },'send');
    submit.type='button';submit.id='ecrGuideSubmit';submit.className='ecr-submit-btn';
    submit.disabled=!isConfirmedReady||r.roster.some(s=>r.grades[s.id]==null);
    if(submit.disabled){submit.style.opacity='.48';submit.style.cursor='default';}
    termPane.append(termActions);

    switches[activeView].click();
   }

   function edit(kind,a){
    layouts.length=0;
    summary.replaceChildren();form.replaceChildren();setMessage('');
    recordState.disabled=true;recordState.onclick=null;recordState.removeAttribute('aria-controls');
    setRecordState('Draft','draft');
    const editor=el('header');editor.className='ecr-editor-heading';
    editor.append(el('h3',a?'Edit '+a.title:'New assessment'));
    const back=button(editor,'Back to class record',async()=>{
     if(await discard()){overview();summary.querySelector('[aria-pressed="true"]')?.focus();}
    },'arrowLeft');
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
     const existingScore=a&&Object.hasOwn(a.scores,s.id)?a.scores[s.id]:'';
     const n=input('number',existingScore);n.min=0;n.step='any';n.inputMode='decimal';n.enterKeyHint='next';n.className='ecr-score-input';n.setAttribute('aria-label',s.name+' score');cell.append(n);scores.set(s.id,n);
     for(const item of others){
      const td=tr.insertCell();
      const hasScore=Object.hasOwn(item.scores,s.id);
      td.textContent=hasScore?String(item.scores[s.id]):'Pending';
      if(!hasScore)td.classList.add('ecr-cell-pending');
     }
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
    const reloadConflictBtn=button(actions,'Reload latest record',async()=>{setDirty(false);await load();},'refresh');
    reloadConflictBtn.type='button';reloadConflictBtn.hidden=true;
    const saveBtn=button(actions,a?'Save changes':'Save new assessment',async()=>{
     inlineStatus.textContent='';reloadConflictBtn.hidden=true;
     const trimmedTitle=String(title.value||'').trim();
     const possible=Number(max.value);
     if(!trimmedTitle||trimmedTitle.length>100||!Number.isFinite(possible)||possible<=0||possible>100000){
      (trimmedTitle?max:title).focus();
      inlineStatus.textContent='Enter the activity name, component and highest possible score.';
      return;
     }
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
     const activityPayload={id,followUp,title:trimmedTitle,kind:Number(category.value),max:possible,scores:Object.fromEntries([...scores].filter(([,n])=>n.value!=='').map(([lid,n])=>[lid,Number(n.value)]))};
     const draftPayload={...base,revision:r.revision,policyVersion:r.policyVersion??null,activity:activityPayload};
     setRecordState('Saving…','saving');
     try{
      if(isOfflineNow())throw offlineNetworkError(true);
      await api('record',draftPayload);
      syncState.syncFailed=false;
      setDirty(false);await load();
      if(!msg.textContent)setMessage('Synchronized · Saved '+trimmedTitle+'.','success');
     }catch(err){
      if(err?.networkFailure&&window.AttendigoOffline?.enqueueOperation){
       try{
        await window.AttendigoOffline.enqueueOperation({
         type:'JHS_ECR_ACTIVITY',
         operationId:crypto.randomUUID(),
         payload:draftPayload
        });
        r=applyActivityUpdateToRecord(r,activityPayload,Boolean(rows[0].teaches),head);
        readiness=r.readiness||evaluateSubmissionReadiness({roster:r.roster,activities:r.activities,weights:r.weights,submitted:r.submitted});
        serverReady=Boolean(readiness.ready);
        a=r.activities.find(x=>x.id===id)||a;
        renderWeightCards();
        syncState.localSavedCount++;
        syncState.syncFailed=false;
        setDirty(false);
        renderSyncChip();
        setRecordState('Draft','draft');
        inlineStatus.textContent='Saved on this device · Waiting to synchronize. Drafts never become official submitted grades automatically.';
        setMessage('Saved on this device · Waiting to synchronize ('+trimmedTitle+' draft).','warning');
        return;
       }catch(queueErr){
        syncState.syncFailed=true;
        renderSyncChip();
        setRecordState('Synchronization failed','error');
        inlineStatus.textContent='Unable to save on this device: '+(queueErr?.message||'Reconnect and retry.');
        return;
       }
      }
      if(err?.status===409){
       syncState.syncFailed=true;
       renderSyncChip();
       setRecordState('Synchronization failed','conflict');
       inlineStatus.textContent=err.message;
       reloadConflictBtn.hidden=false;
       return;
      }
      setRecordState('Draft','error');
      inlineStatus.textContent=err?.message||'Unable to save this assessment.';
     }
    },'save');
    saveBtn.type='button';saveBtn.id='ecrGuideSaveAssessment';
    saveBtn.dataset.ecrSave='true';
    // Opening an editor must not summon the large iPad keyboard before a field is tapped.
    if(!navigator.maxTouchPoints&&!window.matchMedia('(pointer: coarse)').matches)title.focus();
   }
   overview();
   }catch(e){
    if(seq===sequence){
     needsAutoRefresh=e?.networkFailure||!e?.status||e.status>=500;
     work.hidden=false;
     renderLoadError(work,e,load);
     setMessage('');
    }
   }
  }
  autoRefreshTrigger=reason=>{
   const now=Date.now();
   if(dirty||sf9)return;
   if(reason==='synced'){lastAutoRefreshAt=now;void load();return;}
   if(!needsAutoRefresh)return;
   if(reason==='online'||reason==='snapshot'){
    if(reason==='online'&&isOfflineNow())return;
    lastAutoRefreshAt=now;
    void load();
    return;
   }
   if(now-lastAutoRefreshAt<15000)return;
   lastAutoRefreshAt=now;
   void load();
  };
  guard(pick,load);guard(term,load);if(reportOnly)sf9Refresh=()=>{if(!dirty)load();};load();
 }
 guard(mode,choose);choose();return true;
 }catch(e){
  work.hidden=false;
  renderLoadError(work,e,()=>{if(reportOnly){sf9Mounted=false;openSf9();}else{ecrMounted=false;openEcr();}});
  setMessage('');
  if(!reportOnly){
   autoRefreshTrigger=reason=>{
    if(reason==='online'||reason==='snapshot'){
     if(document.getElementById('ecrView')?.hidden===false&&!ecrMounted)openEcr();
    }
   };
  }
  return false;
 }
}
let ecrMounted=false,sf9Mounted=false,sf9Refresh=null,ecrKeyboardInstalled=false,ecrSyncBound=false,activeEcrSyncObserver=null;
const ecrSessionCache={owner:null,classesPayload:null,records:new Map()};
const ecrDirtyFlags={ecr:false,sf9:false};
function ensureEcrSyncListeners(){
 if(ecrSyncBound)return;
 ecrSyncBound=true;
 window.addEventListener('attendigo-offline-status',e=>activeEcrSyncObserver?.onStatus?.(e.detail));
 window.addEventListener('online',()=>activeEcrSyncObserver?.onOnline?.());
 window.addEventListener('attendigo:connectivity-restored',()=>activeEcrSyncObserver?.onOnline?.());
 window.addEventListener('offline',()=>activeEcrSyncObserver?.onOffline?.());
 window.addEventListener('attendigo:offline-snapshot-updated',()=>activeEcrSyncObserver?.onSnapshotUpdated?.());
 window.addEventListener('attendigo:offline-authorization-expired',()=>{
  ecrSessionCache.owner=null;
  ecrSessionCache.classesPayload=null;
  ecrSessionCache.records.clear();
 });
 document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible')activeEcrSyncObserver?.onVisible?.();
 });
}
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
