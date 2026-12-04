/* Quiz Battle for AttendiGo staging: ready-made packs, teacher review, and animated battle board. */
(function(){
'use strict';
if(window.AttendigoQuizBattleStaging)return;
const stylesheet=document.createElement('link');stylesheet.rel='stylesheet';stylesheet.href='/quickplay-quiz-battle-staging.css?v=17';document.head.append(stylesheet);
const BASE='/api/teacher/quickplay/quiz';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const choices=['A','B','C','D'];
const icons={book:'<path d="M4 19V5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1 0-4h13"/>',spark:'<path d="m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6L12 2Z"/>',file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',check:'<path d="m5 12 4 4L19 6"/>',lock:'<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',play:'<path d="m8 5 12 7-12 7V5Z"/>',image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="2"/><path d="m3 17 5-5 4 4 4-6 5 7"/>'};
const icon=n=>'<svg class="qb-line-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(icons[n]||icons.file)+'</svg>';
function scrollToReview(selector){requestAnimationFrame(()=>{const el=document.querySelector('dialog.qp-dialog[open] '+selector);if(el)el.scrollIntoView({block:'nearest',behavior:'auto'});});}
const state={
 packs:[],loaded:false,loading:false,generating:false,error:'',mode:'packs',selected:'',
 count:3,durationSeconds:20,topic:'',questions:[],aiEnabled:false,visualEnabled:false,
 pdfFile:null,pdfName:'',pdfConsent:false,maxPdfBytes:25*1024*1024,
 pdfLoading:false,pdfDocument:null,pdfPageCount:0,pdfCurrentPage:1,pdfPagePreview:null,pdfSelectedPages:[],pdfStep:1,pdfGalleryStart:1,pdfThumbs:{},pdfPreviewOpen:false,
 approved:true,aiDraft:false,review:false,reviewedOnce:false,editing:-1,cropping:-1,cropBusy:false,enhancingCount:0,clearConfirm:false,pdfBatchCursor:0,pdfGenerationMode:'auto',difficulty:'mixed',pdfAnalysisSummary:'',libraryOpen:false,libraryItems:[],libraryBusy:false,libraryTitle:'',libraryReplace:'',libraryDelete:'',notice:'',generationPhase:'',retryUntil:0
};
const clone=x=>JSON.parse(JSON.stringify(x));
const initialPrivateState=clone(state);
let privateEpoch=0,visualEpoch=0;
let draftSources=[],topicPrompts=[],generationJob=null;
const visualQueue=[];
let visualWorkers=0;
const visualIdleWaiters=[];
function clearDraft(){window.AttendigoVisualPdfStaging?.clearSmartCropCache?.();visualEpoch++;visualQueue.length=0;state.enhancingCount=0;state.clearConfirm=false;state.notice='';state.questions=[];draftSources=[];topicPrompts=[];state.approved=false;state.reviewedOnce=false;state.editing=-1;state.cropping=-1;flushVisualWaiters();}
const batchSize=max=>Math.min(max,Math.max(0,state.count-state.questions.length));
const key=q=>q.prompt.trim().toLowerCase().replace(/\s+/g,' ');
function appendDraft(questions,sources=[]){
 const seen=new Set(state.questions.map(key));let added=0;
 for(let i=0;i<questions.length&&state.questions.length<state.count;i++){
  const q=questions[i];if(!q?.prompt||seen.has(key(q)))continue;
  seen.add(key(q));state.questions.push(q);draftSources.push(sources[i]||null);added++;
 }
 state.aiDraft=true;state.approved=false;state.reviewedOnce=false;state.editing=-1;state.cropping=-1;
 if(added<questions.length)state.notice='Duplicate questions skipped automatically.';
 if(added)state.notice=added+' question'+(added===1?'':'s')+' added. '+(state.questions.length===state.count?'Your draft is ready to review.':'');
 return added;
}
function makeVisual(dataUrl,alt){return {mime:'image/jpeg',dataUrl,alt};}
function sameCrop(a,b){return !!a&&!!b&&['left','top','right','bottom'].every(k=>a[k]===b[k]);}
function flushVisualWaiters(){
 if(visualWorkers===0&&visualQueue.length===0){
  while(visualIdleWaiters.length)visualIdleWaiters.shift()();
 }
}
function waitForVisualQueue(maxMs=350){
 if(visualWorkers===0&&visualQueue.length===0)return Promise.resolve();
 return new Promise(resolve=>{
  let settled=false;
  const finish=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve();};
  const timer=setTimeout(finish,maxMs);
  visualIdleWaiters.push(finish);
 });
}
function redrawKeepingScroll(renderFn=redraw){
 const page=document.querySelector('dialog.qp-dialog[open] .qp-page');
 const top=page?page.scrollTop:null;
 renderFn();
 if(top!==null){
  const next=document.querySelector('dialog.qp-dialog[open] .qp-page');
  if(next)next.scrollTop=top;
 }
}
async function prepareSourceIllustration(src,region,doc){
 const engine=window.AttendigoVisualPdfStaging;
 // Multi-tier safe preparation: high-res local PDF render + Tier 1 cleanup &
 // AttendiGo classroom card framing, always retaining the untouched original
 // source and falling back safely to raster crop if high-res render fails.
 if(doc?.getEnhancedFigure||engine?.enhanceSourceVisual){
  try{
   const result=doc?.getEnhancedFigure
    ?await doc.getEnhancedFigure(src.pageNumber,region,{imageData:src.imageData,visualRole:src.visualRole,figureTitle:src.figureTitle})
    :await engine.enhanceSourceVisual({doc,imageData:src.imageData,pageNumber:src.pageNumber,region,visualRole:src.visualRole,figureTitle:src.figureTitle});
   if(result?.enhanced&&safeVisual(result.enhanced)){
    const rawOriginal=result.original&&safeVisual(result.original)?result.original:result.enhanced;
    return {visual:result.enhanced,rawOriginal,highResolution:!!result.highResolution,tier:result.tier||1,status:result.status||'auto-enhanced',fallbackReason:result.fallbackReason||'',improvements:result.improvements||[]};
   }
  }catch{}
 }
 if(doc?.getFigure){
  try{
   const image=await doc.getFigure(src.pageNumber,region);
   const visual=makeVisual(image,'Enhanced source illustration');
   if(safeVisual(visual))return {visual,rawOriginal:visual,highResolution:true,tier:3,status:'cleaned-original',fallbackReason:'direct-figure',improvements:['high-res-pdf']};
  }catch{}
 }
 const image=await engine.cropImage(src.imageData,region);
 const visual=makeVisual(image,'Original lesson illustration');
 if(!safeVisual(visual))throw Error('The selected figure exceeds the protected image limit.');
 return {visual,rawOriginal:visual,highResolution:false,tier:3,status:'cleaned-original',fallbackReason:'raster-fallback',improvements:['source-crop']};
}
async function prepareVisualDraft(data,pages,doc=state.pdfDocument){
 const engine=window.AttendigoVisualPdfStaging,byPage=new Map(pages.map(p=>[p.pageNumber,p]));
 const questions=[],sources=[],pendingVisuals=[];
 for(const raw of data.questions){
  const page=byPage.get(raw.sourcePage);if(!page)throw Error('Question source page is invalid.');
  const {crop,design,sourcePage,visual,visualKind,visualRole,figureTitle,...q}=raw;
  const src={pageNumber:sourcePage,generatedPrompt:q.prompt,visualRequired:visualKind==='diagram'||engine.requiresSourceVisual(q.prompt),visualHelpful:visualKind==='helpful',visualVerified:false,visualRole:visualRole==='decorative'&&!engine.requiresSourceVisual(q.prompt)?'decorative':'essential',figureTitle:typeof figureTitle==='string'?figureTitle.trim().slice(0,56):''};
  if(src.visualRequired)src.visualHelpful=false;
  if(src.visualRequired||src.visualHelpful){
   Object.assign(src,{imageData:page.imageData||null,crop:src.visualRequired?engine.normalizeCrop(crop):null,design:src.visualHelpful?engine.normalizeDesign(design):null,original:null,rawOriginal:null,redesign:null,prepared:null,preparedHighResolution:false,enhancementTier:3,visualStatus:src.visualRequired?'needs-review':'auto-enhanced',selectedVariant:'enhanced',fallbackReason:''});
   if(src.visualHelpful&&src.design)try{const rendered=engine.renderDesign(src.design);if(rendered){src.redesign=makeVisual(rendered,'Branded learning illustration');src.enhancementTier=2;src.visualStatus='auto-enhanced';}}catch{}
   if(src.visualHelpful&&src.redesign)q.visual=src.redesign;
   if(src.visualHelpful&&!src.redesign){src.visualHelpful=false;src.visualStatus='';}
   // Queue AI-identified figures for fast progressive background preparation;
   // keep them teacher-private until explicit source verification.
   if(src.visualRequired&&src.crop&&src.imageData){
    src.visualStatus='enhancing';
    pendingVisuals.push({src,doc});
   }
  }
  questions.push(q);sources.push(src);
 }
 return {questions,sources,pendingVisuals};
}
function applyVisualStatusDom(src){
 const idx=draftSources.indexOf(src);
 if(idx<0)return;
 if(state.review||state.cropping===idx){redrawKeepingScroll();return;}
 const card=document.querySelector('dialog.qp-dialog[open] #qb-question-'+idx);
 if(!card)return;
 const meta=visualStatusMeta(src);
 const badge=card.querySelector('.qb-visual-badge');
 if(badge&&meta){badge.dataset.tone=meta.tone;badge.textContent=meta.label;}
 const statusEl=card.querySelector('.qb-crop-pending');
 if(statusEl&&meta){statusEl.textContent=meta.cardLine;}
}
function enqueueVisualPreparation(items){
 if(!Array.isArray(items)||!items.length)return;
 const epoch=visualEpoch;
 for(const item of items){
  if(!item?.src?.crop||!item.src.imageData)continue;
  const rev=(item.src._rev||0)+1;item.src._rev=rev;
  visualQueue.push({src:item.src,doc:item.doc,epoch,rev});
  state.enhancingCount++;
 }
 pumpVisualQueue();
}
function pumpVisualQueue(){
 const CONCURRENCY=2;
 while(visualWorkers<CONCURRENCY&&visualQueue.length){
  const task=visualQueue.shift();
  if(task.epoch!==visualEpoch||!draftSources.includes(task.src)||(task.src._rev||0)!==task.rev){
   state.enhancingCount=Math.max(0,state.enhancingCount-1);
   continue;
  }
  visualWorkers++;
  (async()=>{
   const {src,doc,epoch,rev}=task;
   try{
    const advice=await window.AttendigoVisualPdfStaging.suggestFigureCrops?.(src.imageData,src.crop);
    if(epoch!==visualEpoch||!draftSources.includes(src)||(src._rev||0)!==rev)return;
    const region=advice?.recommended||src.crop;
    const prepared=await prepareSourceIllustration(src,region,doc);
    if(epoch!==visualEpoch||!draftSources.includes(src)||(src._rev||0)!==rev)return;
    src.crop=region;src.cropOptions=advice?.options||[];src.cropAdjusted=!!advice?.adjusted;src.cropUncertain=!!advice?.uncertain;
    src.prepared=prepared.visual;
    src.rawOriginal=prepared.rawOriginal||prepared.visual;
    src.preparedHighResolution=prepared.highResolution;
    src.enhancementTier=prepared.tier;
    src.visualStatus=prepared.status;
    src.fallbackReason=prepared.fallbackReason||'';
   }catch{
    if(epoch!==visualEpoch||!draftSources.includes(src)||(src._rev||0)!==rev)return;
    src.prepared=null;src.rawOriginal=null;src.preparedHighResolution=false;
    src.enhancementTier=3;src.visualStatus='needs-review';src.fallbackReason='enhancement-failed';
   }finally{
    visualWorkers--;
    if(epoch===visualEpoch){
     state.enhancingCount=Math.max(0,state.enhancingCount-1);
     if((src._rev||0)===rev)applyVisualStatusDom(src);
    }
    pumpVisualQueue();
    flushVisualWaiters();
   }
  })();
 }
 flushVisualWaiters();
}

const math=v=>window.AttendigoQuizMath?.format?.(v)||esc(v);
const safeVisual=v=>v?.mime==='image/jpeg'&&typeof v.dataUrl==='string'&&
 /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v.dataUrl)&&v.dataUrl.length<230000;
function visualStatusMeta(src){
 if(!src)return null;
 if(src.visualHelpful&&src.redesign)return {tone:'enhanced',label:'Auto-enhanced',cardLine:'Branded learning illustration (optional).'};
 if(!src.visualRequired)return null;
 if(src.visualVerified){
  const usingOriginal=src.selectedVariant==='original';
  return {tone:'verified',label:usingOriginal?'Using original · ✓ Verified':src.visualStatus==='cleaned-original'?'Using cleaned original · ✓ Verified':'Auto-enhanced · ✓ Verified',cardLine:usingOriginal?'✓ Original source illustration verified':'✓ Classroom-ready illustration verified'};
 }
 if(src.visualStatus==='enhancing')return {tone:'busy',label:'Enhancing illustration…',cardLine:'Preparing classroom-ready illustration in the background…'};
 if(src.visualStatus==='auto-enhanced'&&src.prepared)return {tone:'enhanced',label:'Auto-enhanced',cardLine:'Auto-enhanced · Open Review privately to compare and accept.'};
 if(src.visualStatus==='cleaned-original'&&src.prepared)return {tone:'cleaned',label:'Using cleaned original',cardLine:'Using cleaned original · Open Review privately to confirm.'};
 return {tone:'manual',label:'Needs manual review',cardLine:'Needs manual review · Select the source figure in Review privately.'};
}
function visualImage(v,student=false){
 if(!safeVisual(v))return '';
 return '<figure class="qb-question-visual'+(student?' qb-student-visual':'')+'">'+
  '<img loading="lazy" decoding="async" alt="'+esc(v.alt||'Source lesson illustration')+'" src="'+esc(v.dataUrl)+'">'+
  '<figcaption><span>'+esc(v.alt||'Lesson illustration')+'</span>'+
  '<button type="button" data-qp-zoom="'+(student?'student':'teacher')+'" aria-label="Expand or reduce lesson illustration">⤢ Enlarge</button></figcaption></figure>';
}
function compareFigure(v,label,enhanced=false){
 if(!safeVisual(v))return '';
 return '<figure class="qb-compare-figure'+(enhanced?' qb-compare-enhanced':'')+'">'+
  '<img loading="lazy" decoding="async" alt="'+esc(v.alt||label)+'" src="'+esc(v.dataUrl)+'">'+
  '<figcaption><span>'+esc(label)+'</span>'+
  '<button type="button" data-qp-zoom="teacher" aria-label="Expand or reduce '+esc(label)+'">⤢ Enlarge</button></figcaption></figure>';
}
function clearPdfDocument(){
 window.AttendigoVisualPdfStaging?.clearSmartCropCache?.();
 const old=state.pdfDocument;
 state.pdfDocument=null;state.pdfPageCount=0;state.pdfCurrentPage=1;
 state.pdfPagePreview=null;state.pdfSelectedPages=[];state.pdfLoading=false;state.pdfGalleryStart=1;state.pdfThumbs={};state.pdfPreviewOpen=false;state.pdfBatchCursor=0;state.pdfAnalysisSummary='';
 if(old)Promise.resolve(old.destroy()).catch(()=>{});
}
let pdfSequence=0;
async function preparePdf(file,render){
 const n=++pdfSequence;
 clearPdfDocument();
 state.pdfLoading=true;state.error='';render();
 let doc=null;
 try{
  if(!window.AttendigoVisualPdfStaging?.load)throw Error('The PDF preview library is not available. Reload the page.');
  doc=await window.AttendigoVisualPdfStaging.load(file);
  if(n!==pdfSequence||state.pdfFile!==file){await doc.destroy();return;}
  state.pdfDocument=doc;state.pdfPageCount=doc.pageCount;state.pdfSelectedPages=[];state.pdfStep=2;
  await loadGallery(1,render,n);
  if(n!==pdfSequence||state.pdfFile!==file)return;
 }catch(e){
  if(n!==pdfSequence)return;
  state.error=e.message||'Could not preview this lesson PDF.';
  state.pdfSelectedPages=[];
 }finally{if(n===pdfSequence){state.pdfLoading=false;render();}}
}
async function loadGallery(start,render,sequence=pdfSequence){
 const doc=state.pdfDocument;if(!doc||start<1||start>state.pdfPageCount)return;
 state.pdfGalleryStart=start;state.pdfThumbs={};state.pdfLoading=true;state.pdfPreviewOpen=false;render();
 try{
  const end=Math.min(start+6,state.pdfPageCount+1);
  // Two small local thumbnails at a time, with bounded iPad memory.
  for(let n=start;n<end;n+=2){
   const nums=Array.from({length:Math.min(2,end-n)},(_,i)=>n+i);
   const thumbs=await Promise.all(nums.map(p=>doc.getThumbnail(p).catch(()=>null)));
   if(sequence!==pdfSequence||doc!==state.pdfDocument)return;
   nums.forEach((p,i)=>{
    const data=thumbs[i]?.imageData||null;state.pdfThumbs[p]=data;
    const button=document.querySelector('dialog.qp-dialog[open] [data-qp="quiz-pdf-toggle"][data-value="'+p+'"]');
    const placeholder=button?.querySelector('.qb-thumb-empty');
    if(data&&placeholder){
     const img=document.createElement('img');img.alt='Thumbnail of page '+p;img.decoding='async';img.src=data;placeholder.replaceWith(img);
    }
   });
  }
 }finally{if(sequence===pdfSequence&&doc===state.pdfDocument){state.pdfLoading=false;render();}}
}
function updatePdfSelection(render){
 // Keep the existing gallery, thumbnails and focused control mounted while selecting pages.
 const gallery=document.querySelector('dialog.qp-dialog[open] .qb-gallery');
 if(!gallery){render();return;}
 const selected=state.pdfSelectedPages.slice().sort((a,b)=>a-b);
 const selectedSet=new Set(selected);
 const count=gallery.querySelector('.qb-gallery-count');
 const summary=gallery.querySelector('[data-qb-selected-pages]');
 const clear=gallery.querySelector('[data-qp="quiz-pdf-none"]');
 const next=gallery.querySelector('[data-qp="quiz-pdf-configure"]');
 if(!count||!summary||!clear||!next){render();return;}
 count.textContent=selected.length+' selected';
 summary.textContent='Selected: '+(selected.join(', ')||'none');
 clear.disabled=state.pdfLoading||!selected.length;
 next.disabled=state.pdfLoading||!selected.length;
 gallery.querySelectorAll('[data-qp="quiz-pdf-toggle"]').forEach(button=>{
  const checked=selectedSet.has(Number(button.dataset.value));
  button.setAttribute('aria-pressed',String(checked));
  const badge=button.querySelector('span:last-child b');
  if(badge)badge.textContent=checked?'✓ Selected':'＋ Select';
 });
 const workspace=gallery.closest('.qb-studio-workspace');
 workspace?.querySelector('.qb-error[role="alert"]')?.remove();
 const clearDraftConfirm=gallery.closest('.qb-studio-layout')?.querySelector('[data-qp="quiz-clear-confirm"]');
 if(clearDraftConfirm)render();
}
async function selectPdfPage(n,render){
 if(state.pdfLoading||!state.pdfDocument||n<1||n>state.pdfPageCount)return;
 const seq=pdfSequence,doc=state.pdfDocument;state.pdfLoading=true;state.error='';render();
 try{const page=await doc.getPage(n);if(seq!==pdfSequence)return;state.pdfPagePreview=page;state.pdfCurrentPage=n;state.pdfPreviewOpen=true;}
 catch(e){if(seq===pdfSequence)state.error=e.message||'Could not display this PDF page.';}
 finally{if(seq===pdfSequence){state.pdfLoading=false;render();}}
}
function warmSelectedAnalysis(doc,selectedPages,seq){
 if(!doc||state.pdfGenerationMode!=='auto'||!Array.isArray(selectedPages)||!selectedPages.length)return;
 const pages=selectedPages.slice().sort((a,b)=>a-b);
 (async()=>{
  for(let i=0;i<pages.length;i+=2){
   if(seq!==pdfSequence||doc!==state.pdfDocument||state.pdfStep!==3||state.generating)return;
   await Promise.all(pages.slice(i,i+2).map(n=>doc.getAnalysis(n).catch(()=>null)));
  }
 })();
}
function visualBatchPlan(groups){
 const cursor=state.pdfBatchCursor%groups.length,group=groups[cursor];
 const remaining=Math.max(0,state.count-state.questions.length);
 return {pages:group.pages,kind:group.kind,count:Math.min(group.kind==='text'?10:5,Math.ceil(remaining/(groups.length-cursor))),cursor,groups:groups.length};
}
function activeGeneration(job){return generationJob===job&&!job.signal.aborted;}
function cancelGeneration(){
 if(!generationJob)return;
 generationJob.abort();generationJob=null;state.generating=false;state.retryUntil=0;state.generationPhase='';state.notice='Generation stopped. Completed questions are retained.';
}
function waitForQuota(ms,job){
 return new Promise((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(new Error('Generation stopped.'));};
  const timer=setTimeout(()=>{job.signal.removeEventListener('abort',abort);resolve();},ms);
  if(job.signal.aborted)abort();else job.signal.addEventListener('abort',abort,{once:true});
 });
}
async function requestDraft(path,body,job){
 const response=await fetch(BASE+path,{method:'POST',credentials:'same-origin',cache:'no-store',signal:job.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Object.assign(Error(data.error||'Cloudflare generation was unavailable.'),{status:response.status,requiresVisual:data.requiresVisual===true,retryAfterMs:response.status===429&&data.limitType==='local-rate'&&Number.isFinite(data.retryAfterMs)?Math.max(1000,Math.min(60000,data.retryAfterMs)):0});
 return data;
}
async function autoGenerate(mode,nextBatch){
 if(state.generating||state.cropBusy||state.questions.length>=state.count)return;
 const job=new AbortController();generationJob=job;state.generating=true;state.approved=false;state.reviewedOnce=false;state.editing=-1;state.cropping=-1;state.error='';state.notice='';
 let empty=0,calls=0,retries=0;
 try{
  while(activeGeneration(job)&&state.questions.length<state.count){
   if(calls>=25)throw Error('This run reached its safe request limit. Resume with your completed draft when ready.');
   const wasWaiting=!!state.retryUntil;state.retryUntil=0;
    if(calls===0||wasWaiting){state.generationPhase='Generating questions and checking the result';redraw();}
    else setGenerationPhase('Generating questions and checking the result');
   let added;
   try{added=await nextBatch(job);}
   catch(e){
    if(!activeGeneration(job))return;
    if(e.retryAfterMs&&retries<8){retries++;state.generationPhase='Brief request-rate pause';state.retryUntil=Date.now()+e.retryAfterMs+250;redraw();await waitForQuota(e.retryAfterMs+250,job);continue;}
    throw e;
   }
   if(!activeGeneration(job))return;
   if(added==='skipped'){calls++;redraw();continue;}
   calls++;empty=added?0:empty+1;
   if(empty>=2)throw Error('The lesson is producing repeated questions. Review the draft or choose additional lesson pages.');
   if(mode==='pdf')state.pdfStep=state.questions.length>=state.count?4:3;
   redraw();
  }
  if(activeGeneration(job)&&state.enhancingCount>0)await waitForVisualQueue(400);
  if(activeGeneration(job)&&state.questions.length===state.count){state.notice='All '+state.count+' questions are ready. Review and approve before launching.';state.error='';}
 }catch(e){if(activeGeneration(job))state.error=(e.message||'Cloudflare generation was unavailable.')+(state.questions.length?' Completed questions retained. Use Resume to continue when available.':'');}
 finally{if(generationJob===job){generationJob=null;state.generating=false;state.retryUntil=0;state.generationPhase='';redraw();}}
}
async function generateVisualPdf(){
 if(!state.visualEnabled){state.error='Cloudflare visual generation is unavailable. Contact your school administrator.';redraw();return;}
 if(state.generating||state.pdfLoading||state.cropBusy||batchSize(5)===0)return;
 if(!state.pdfDocument||!state.pdfSelectedPages.length){state.error='Select at least one lesson page.';redraw();return;}
 if(!state.pdfConsent){state.error='Confirm your selected pages contain no confidential or student information.';redraw();return;}
 const doc=state.pdfDocument,mode=state.pdfGenerationMode,engine=window.AttendigoVisualPdfStaging;
 const selected=state.pdfSelectedPages.slice().sort((a,b)=>a-b);
 let groups=null,imported=null;
 const skippedGroups=new Set();
 await autoGenerate('pdf',async job=>{
  if(!groups){
   setGenerationPhase('Understanding selected lesson pages');
   const analysis=[];
   if(mode==='auto'){
    for(let i=0;i<selected.length;i+=4){
     analysis.push(...await Promise.all(selected.slice(i,i+4).map(n=>doc.getAnalysis(n))));
     if(!activeGeneration(job))return 0;
    }
   }else{
    // Explicit modes do not require automatic classification up front.
    analysis.push(...selected.map(pageNumber=>({pageNumber,kind:mode})));
   }
   if(mode==='auto'&&state.difficulty==='mixed'&&(!state.questions.length||draftSources.every(src=>src?.imported))){
    imported=engine.importKeyedQuiz(analysis);
    if(imported.length>=state.count){
     state.pdfAnalysisSummary='Existing questionnaire and explicit answer key detected · no AI request';
     const draft=await prepareVisualDraft({questions:imported.slice(0,state.count)},analysis);
     draft.sources.forEach(src=>{src.imported=true;});
     return appendDraft(draft.questions,draft.sources);
    }
   }
   groups=engine.smartGroups(analysis,mode);
   if(!groups.length)throw Error('Choose at least one readable lesson page.');
   if(!state.questions.length&&groups.length>state.count)throw Error('Increase the question count or choose fewer pages so every selected lesson group is covered.');
   const n=analysis.filter(p=>p.kind==='visual').length;
   state.pdfAnalysisSummary=mode==='auto'?(n?n+' visual/scanned page'+(n===1?'':'s')+' · '+(analysis.length-n)+' text page'+(analysis.length-n===1?'':'s'):'Text-based lesson · diagrams added only when educationally helpful'):mode==='visual'?'Illustration-rich processing · all selected pages analyzed visually':'Fast text processing · no page images sent';
  }
  const plan=visualBatchPlan(groups),fast=plan.kind==='text';
  setGenerationPhase((fast?'Reading lesson text from pages ':'Analyzing illustrations on pages ')+plan.pages.join(', '));
  const pages=await Promise.all(plan.pages.map(n=>fast?doc.getText(n):doc.getPage(n)));
  if(!activeGeneration(job))return 0;
  setGenerationPhase(fast?'Creating questions':'Creating questions and identifying original source figures');
  let data;
  try{
   const pending=requestDraft(fast?'/text-from-pdf':'/visual-from-pdf',{pages,count:plan.count,teacherConsent:true,style:mode==='visual'?'rich':mode,difficulty:state.difficulty,...(!fast?{cropVersion:2}:{}),priorPrompts:draftSources.filter(src=>src?.generatedPrompt).map(src=>src.generatedPrompt)},job);
   // Prepare at most the next group locally while the active model runs.
   // Do not increase concurrent AI requests or bypass quota/consent.
   if(state.count-state.questions.length>plan.count&&groups.length>1&&activeGeneration(job)){
    const next=groups[(plan.cursor+1)%groups.length];
    if(next.kind==='visual')for(const n of next.pages)void doc.getPage(n).catch(()=>{});
    else for(const n of next.pages)void doc.getText(n).catch(()=>{});
   }
   data=await pending;
  }catch(e){
   if(!activeGeneration(job))return 0;
   if(mode==='auto'&&fast&&e.requiresVisual){
    const replacements=engine.smartGroups(plan.pages.map(pageNumber=>({pageNumber,kind:'visual'})),'visual');
    if(replacements.length>state.count-state.questions.length)throw Error('The lesson needs more illustrated questions to cover the remaining pages. Increase the question count.');
    groups.splice(plan.cursor,1,...replacements);
    state.pdfAnalysisSummary='Visual interpretation detected · automatically switched the relevant pages to diagrams';
    setGenerationPhase('Preparing essential illustrations');
    return 'skipped';
   }
   if(e.status===422&&groups.length>1&&skippedGroups.size<groups.length-1){
    skippedGroups.add(plan.cursor);
    state.pdfBatchCursor=(plan.cursor+1)%groups.length;
    state.notice='Skipped pages '+plan.pages.join(', ')+' (insufficient legible content). Continuing with remaining pages.';
    return 'skipped';
   }
   throw e;
  }
  if(!activeGeneration(job))return 0;
  if(data.source!==(fast?'cloudflare-text-pdf':'cloudflare-visual-pdf')||!Array.isArray(data.questions))throw Error('Invalid question draft. Nothing was launched.');
  const draft=await prepareVisualDraft(data,pages,doc);
  if(!activeGeneration(job))return 0;
  const added=appendDraft(draft.questions,draft.sources);
  // Enhance source figures progressively in the background so questions appear
  // immediately and the next batch does not wait on local PDF re-rendering.
  enqueueVisualPreparation(draft.pendingVisuals);
  state.pdfBatchCursor=(plan.cursor+1)%groups.length;return added;
 });
}

let redraw=()=>{};
// Phase-only updates keep completed question cards mounted.
function setGenerationPhase(phase){
 state.generationPhase=phase;
 const heading=document.querySelector('dialog.qp-dialog[open] .qb-generation-heading strong');
 if(heading)heading.textContent=phase;else redraw();
}
async function getPacks(){
 if(state.loaded||state.loading)return;
 const epoch=privateEpoch;
 state.loading=true;state.error='';redraw();
 try{
  const res=await fetch(BASE+'/packs',{credentials:'same-origin',cache:'no-store'});
  const data=await res.json().catch(()=>({}));
  if(epoch!==privateEpoch)return;
  if(!res.ok)throw Error(data.error||'Could not load starter questions.');
  state.packs=Array.isArray(data.packs)?data.packs:[];
  state.aiEnabled=!!data.aiEnabled;
  state.visualEnabled=!!data.visualEnabled;
  if(Number.isSafeInteger(data.maxPdfBytes)&&data.maxPdfBytes>0)state.maxPdfBytes=data.maxPdfBytes;
  state.loaded=true;
  if(state.packs.length&&!state.selected){state.selected=state.packs[0].id;if(state.mode==='packs')choosePack(state.selected,false);}
 }catch(e){if(epoch===privateEpoch)state.error=e.message;}
 finally{if(epoch===privateEpoch){state.loading=false;redraw();}}
}
function choosePack(id,notify=true){
 const pack=state.packs.find(x=>x.id===id);
 if(!pack)return;
 draftSources=[];state.cropping=-1;
 state.count=Math.min(state.count,pack.questions.length);
 state.selected=id;state.mode='packs';state.aiDraft=false;
 state.questions=clone(pack.questions).slice(0,state.count);
 state.approved=true;state.review=false;state.reviewedOnce=false;state.editing=-1;state.error='';
 if(notify)redraw();
}
function validQuestions(){
 if(!Array.isArray(state.questions)||state.questions.length!==state.count||state.questions.length<1)return false;
 if(state.questions.reduce((n,q)=>n+(q.visual?.dataUrl?.length||0),0)>7000000)return false;
 if(state.questions.some((q,i)=>{const src=draftSources[i];return (src?.visualRequired&&(!src.visualVerified||!safeVisual(q.visual)||q.visual!==src.original))||(src?.requiresRewrite&&q.prompt===src.generatedPrompt)||(!safeVisual(q.visual)&&window.AttendigoVisualPdfStaging?.requiresSourceVisual(q.prompt));}))return false;
 return state.questions.every(q=>q.prompt?.trim().length>=12&&q.prompt.length<=240&&
  Array.isArray(q.choices)&&q.choices.length===4&&q.choices.every(c=>c?.trim().length>0&&c.length<=110)&&
  new Set(q.choices.map(x=>x.trim().toLowerCase())).size===4&&
  Number.isInteger(q.correctIndex)&&q.correctIndex>=0&&q.correctIndex<4);
}
function payload(){
 if(state.generating||state.cropBusy||state.cropping>=0||state.editing>=0||!state.approved||!validQuestions())throw Error('Finish the draft and review all questions and illustrations first.');
 return {questions:clone(state.questions),durationSeconds:state.durationSeconds};
}
async function generate(){
 if(state.generating||batchSize(10)===0)return;
 const topic=state.topic.trim();
 if(!state.aiEnabled){state.error='Cloudflare quiz generation is unavailable. Contact your school administrator.';redraw();return;}
 if(topic.length<3||topic.length>100){state.error='Enter a lesson topic of 3–100 characters.';redraw();return;}
 await autoGenerate('topic',async job=>{
  const data=await requestDraft('/generate',{topic,count:batchSize(10),difficulty:state.difficulty,priorPrompts:topicPrompts},job);
  if(!activeGeneration(job))return 0;
  if(data.source!=='topic'||!Array.isArray(data.questions)||!data.questions.length)throw Error('Invalid Cloudflare question draft.');
  const added=appendDraft(clone(data.questions));topicPrompts.push(...data.questions.map(q=>q.prompt));return added;
 });
}
async function generatePdf(){return generateVisualPdf();}
function change(event,render){
 redraw=render;
 const el=event.target;
 if(el.matches('[data-qb-count]')){setCount(Number(el.value),render);return;}
 if(el.matches('[data-qb-pdf-generation-mode]')){if(!state.generating){state.pdfGenerationMode=['auto','text','visual'].includes(el.value)?el.value:'auto';state.pdfBatchCursor=0;state.pdfAnalysisSummary='';state.error='';state.pdfConsent=false;render();}return;}
 if(el.matches('[data-qb-difficulty]')){if(!state.generating){state.difficulty=['mixed','recall','application','analysis'].includes(el.value)?el.value:'mixed';render();}return;}
 if(el.matches('[data-qb-duration]')){if(!state.generating&&[15,20,30,45,60,90,120].includes(Number(el.value))){state.durationSeconds=Number(el.value);render();}return;}
 if(el.matches('[data-qb-pdf-file]')){
  if(state.generating||state.cropBusy)return;
  const file=el.files?.[0]||null;
  state.pdfFile=null;state.pdfName='';state.pdfConsent=false;state.error='';state.pdfStep=1;
  if(file){
   if(file.size>state.maxPdfBytes||file.size<90||!file.name.toLowerCase().endsWith('.pdf')){
    state.error='Choose a .pdf file up to '+Math.floor(state.maxPdfBytes/1048576)+' MB.';
   }else{
    state.pdfFile=file;state.pdfName=file.name;state.pdfStep=2;state.approved=false;
   }
  }
  if(state.pdfFile)void preparePdf(state.pdfFile,render);
  else{++pdfSequence;clearPdfDocument();render();}
 }
 if(el.matches('[data-qb-pdf-consent]')){state.pdfConsent=el.checked;render();}
}
function resetPrivateFile(){
 cancelGeneration();visualEpoch++;visualQueue.length=0;state.enhancingCount=0;flushVisualWaiters();++pdfSequence;clearPdfDocument();
 state.pdfFile=null;state.pdfName='';state.pdfConsent=false;state.pdfStep=1;
}

function resetPrivate(){
 privateEpoch++;resetPrivateFile();clearDraft();Object.assign(state,clone(initialPrivateState));redraw=()=>{};
}
async function libraryRequest(suffix='',method='GET',body){
 const epoch=privateEpoch;
 const res=await fetch(BASE+'/library'+suffix,{method,credentials:'same-origin',cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const data=await res.json().catch(()=>({}));if(epoch!==privateEpoch)throw Error('Session changed.');if(!res.ok)throw Error(data.error||'Could not access your private quiz library.');return data;
}
async function refreshLibrary(render){
 const epoch=privateEpoch;
 state.libraryBusy=true;state.error='';render();
 try{const data=await libraryRequest();state.libraryItems=Array.isArray(data.quizzes)?data.quizzes:[];}
 catch(e){if(epoch===privateEpoch)state.error=e.message;}finally{if(epoch===privateEpoch){state.libraryBusy=false;render();}}
}
async function saveLibrary(render){
 const epoch=privateEpoch;
 if(state.libraryBusy||!state.approved||!validQuestions())return;
 const title=state.libraryTitle.trim();if(!title){state.error='Enter a title for the saved quiz.';render();return;}
 state.libraryBusy=true;state.error='';render();
 try{
  const data=await libraryRequest('','POST',{title,reviewed:true,...payload()});
  state.libraryTitle='';state.libraryOpen=true;state.notice='Saved to your private quiz library: '+data.title;
  const list=await libraryRequest();state.libraryItems=Array.isArray(list.quizzes)?list.quizzes:[];
 }catch(e){if(epoch===privateEpoch)state.error=e.message;}finally{if(epoch===privateEpoch){state.libraryBusy=false;render();}}
}
async function openLibrary(id,render){
 const epoch=privateEpoch;
 state.libraryBusy=true;state.error='';render();
 try{
  const data=await libraryRequest('/'+encodeURIComponent(id));
  if(!Array.isArray(data.questions)||!data.questions.length)throw Error('Saved quiz is invalid.');
  resetPrivateFile();clearDraft();state.questions=clone(data.questions);state.count=data.questions.length;state.durationSeconds=data.durationSeconds;state.mode='saved';state.aiDraft=true;state.review=false;state.libraryReplace='';state.libraryOpen=false;
  draftSources=state.questions.map(()=>null);state.notice='Opened '+data.title+'. Review before launching.';
 }catch(e){if(epoch===privateEpoch)state.error=e.message;}finally{if(epoch===privateEpoch){state.libraryBusy=false;render();}}
}
async function deleteLibrary(id,render){
 const epoch=privateEpoch;
 state.libraryBusy=true;state.error='';render();
 try{await libraryRequest('/'+encodeURIComponent(id),'DELETE');state.libraryItems=state.libraryItems.filter(q=>q.id!==id);state.libraryDelete='';state.notice='Saved quiz deleted.';}
 catch(e){if(epoch===privateEpoch)state.error=e.message;}finally{if(epoch===privateEpoch){state.libraryBusy=false;render();}}
}
function libraryBoard(){
 const busy=state.libraryBusy?' disabled':'';
 return '<section class="qb-saved-library"><div class="qb-saved-heading"><div><strong>My quiz library</strong><small>Private to your teacher account. Reuse reviewed assessments without another AI request.</small></div><button type="button" class="qp-btn" data-qp="quiz-library-toggle"'+busy+'>'+(state.libraryOpen?'Hide library':'My saved quizzes')+'</button></div>'+
 (state.libraryOpen?(state.libraryBusy?'<p role="status">Loading library…</p>':state.libraryItems.length?'<div class="qb-saved-list">'+state.libraryItems.map(q=>'<div class="qb-saved-item"><div><strong>'+esc(q.title)+'</strong><small>'+esc(q.count)+' questions</small></div><div class="qp-actions">'+
 (state.libraryReplace===q.id?'<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-library-open-confirm" data-value="'+esc(q.id)+'">Replace current draft</button>':'<button type="button" class="qp-btn" data-qp="quiz-library-open" data-value="'+esc(q.id)+'">Open</button>')+
 (state.libraryDelete===q.id?'<button type="button" class="qp-btn" data-qp="quiz-library-delete-confirm" data-value="'+esc(q.id)+'">Confirm delete</button>':'<button type="button" class="qp-btn" data-qp="quiz-library-delete" data-value="'+esc(q.id)+'">Delete</button>')+'</div></div>').join('')+'</div>':'<p class="qp-small">No saved quizzes yet.</p>'):'')+
 (state.approved&&validQuestions()&&!state.generating?'<div class="qb-library-save"><input type="text" class="qp-input" data-qb-library-title maxlength="120" placeholder="Name this assessment" aria-label="Saved assessment title" value="'+esc(state.libraryTitle)+'"'+busy+'><button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-library-save"'+busy+'>Save reviewed quiz</button></div>':'')+'</section>';
}
function starterBoard(){
 const packs=state.packs;
 const menu='<div class="qb-mode-switch qb-three-ways" role="group" aria-label="Choose how to create quiz questions">'+[
  ['packs','book','Ready Questions','Choose a starter set'],
  ['ai','spark','AI by Topic','Start with a lesson topic'],
  ['pdf','file','AI from PDF','Build from a lesson file']
 ].map(([id,img,label,sub])=>'<button type="button" data-qp="quiz-mode" data-value="'+id+'" aria-pressed="'+(state.mode===id)+'"'+(state.generating?' disabled':'')+'><span class="qb-source-icon">'+icon(img)+'</span><span class="qb-source-copy"><strong>'+label+'</strong><small>'+sub+'</small></span></button>').join('')+'</div>';
 const aiConfig=state.aiEnabled?'':'<p class="qb-ai-unavailable" role="status"><strong>Cloudflare AI unavailable</strong> · Contact your school administrator. Ready questions remain available.</p>';
 const settings='<div class="qb-setup-options qb-compact-settings"><div class="qb-setting-card"><span class="qb-setting-label">Number of questions</span>'+
  (state.mode!=='packs'?'<div class="qb-count-field"><input class="qp-input" aria-label="Number of questions" type="number" min="1" max="100" step="1" value="'+state.count+'" data-qb-count '+(state.generating?'disabled':'')+'><span>1–100 items</span></div>':
  '<div class="qb-segments">'+[1,3,5].map(n=>'<button type="button" data-qp="quiz-count" data-value="'+n+'" aria-pressed="'+(state.count===n)+'">'+n+'</button>').join('')+'</div>')+'</div>'+
  '<div class="qb-setting-card"><label class="qb-setting-label" for="qb-time-select">Time / question</label><select id="qb-time-select" class="qp-input" data-qb-duration '+(state.generating?'disabled':'')+'>'+[15,20,30,45,60,90,120].map(n=>'<option value="'+n+'" '+(state.durationSeconds===n?'selected':'')+'>'+n+' seconds</option>').join('')+'</select></div></div>';
 const difficultyPicker='<label class="qb-pdf-generation-choice" for="qb-difficulty"><span><strong>Question difficulty</strong></span><select id="qb-difficulty" data-qb-difficulty class="qp-input" '+(state.generating?'disabled':'')+'>'+[['mixed','Balanced / source level'],['recall','Remember and understand'],['application','Apply and solve'],['analysis','Analyze and interpret']].map(([id,label])=>'<option value="'+id+'" '+(state.difficulty===id?'selected':'')+'>'+label+'</option>').join('')+'</select></label>';
 const generationProgress=state.generating?'<div class="qb-generation-panel" role="status"><div class="qb-generation-heading"><span class="qb-generation-spinner" aria-hidden="true"></span><div><strong>'+esc(state.generationPhase||'Preparing your quiz')+'</strong><small>'+state.questions.length+' of '+state.count+' questions completed</small></div><b>'+Math.floor(state.questions.length*100/state.count)+'%</b></div><progress value="'+state.questions.length+'" max="'+state.count+'"></progress>'+(state.retryUntil?'<p class="qb-retry-clock">Resuming automatically in <strong data-qb-retry-until="'+state.retryUntil+'">'+Math.ceil(Math.max(0,state.retryUntil-Date.now())/1000)+'s</strong>. Keep this screen open.</p>':'<p>Review completed questions below while the next batch runs. Keep this screen open.</p>')+'<button type="button" class="qp-btn" data-qp="quiz-stop-generation">Stop and keep draft</button></div>':'';
 const library='<div class="qb-pack-grid">'+packs.map(p=>
  '<button type="button" class="qb-pack" data-qp="quiz-pack" data-value="'+esc(p.id)+'" aria-pressed="'+(state.selected===p.id&&state.mode==='packs')+'">'+
   '<span>📘 '+esc(p.subject)+'</span><strong>'+esc(p.title)+'</strong><small>5 ready-to-play questions</small></button>').join('')+'</div>';
 const ai='<div class="qb-topic-box"><div class="qb-create-heading"><span>'+icon('spark')+'</span><div><strong>AI Question Maker</strong><small>Type only the lesson topic. AttendiGo drafts the questions.</small></div></div>'+
  '<label for="qb-topic-input">Lesson topic</label>'+
  '<input id="qb-topic-input" class="qp-input" maxlength="100" autocomplete="off" data-qb-topic value="'+esc(state.topic)+'" placeholder="e.g. Grade 7 — Photosynthesis" '+(state.generating?'disabled':'')+'>'+settings+difficultyPicker+
  aiConfig+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-generate"'+(!state.aiEnabled||state.generating||!batchSize(10)?' disabled':'')+'>'+
  (state.generating?'Generating…':state.questions.length?'Resume generation · '+(state.count-state.questions.length)+' remaining':'Generate '+state.count+' questions')+'</button>'+generationProgress+
  '<p class="qp-small">Preview, edit, and approve the questions before students can see them. No student details should be included.</p></div>';
 const visualConfig=state.visualEnabled?
  '<p class="qb-visual-status" role="status">'+icon('lock')+'<span><strong>Privacy-first Cloudflare generation</strong><small>Only selected lesson material is processed. No paid fallback.</small></span></p>':
  aiConfig;
 const step=state.pdfStep;
 const steps='<ol class="qb-studio-steps" aria-label="Quiz creation steps">'+['Upload','Select pages','Configure','Review'].map((x,i)=>'<li aria-current="'+(step===i+1?'step':'false')+'" class="'+(step===i+1?'qb-step-active':step>i+1?'qb-step-done':'')+'"><b>'+(step>i+1?icon('check'):i+1)+'</b><span>'+x+'</span></li>').join('')+'</ol>';
 const selected=state.pdfSelectedPages.slice().sort((a,b)=>a-b);
 const fileInfo=state.pdfName?'<div class="qb-pdf-selected"><span>✓ '+esc(state.pdfName)+(state.visualEnabled?' · '+state.pdfPageCount+' pages':'')+'</span><button type="button" class="qp-btn qb-pdf-change" data-qp="quiz-pdf-clear" '+(state.generating?'disabled':'')+'>Change PDF</button></div>':'';
 const pagePicker='<div class="qb-gallery"><div class="qb-gallery-head"><div><strong>Select lesson pages</strong><p class="qp-small">Choose any lesson pages. AttendiGo processes them in small batches.</p></div><span class="qb-gallery-count">'+selected.length+' selected</span></div><div class="qb-gallery-actions"><button type="button" class="qp-btn" data-qp="quiz-pdf-all" '+(state.pdfLoading?'disabled':'')+'>Select all '+state.pdfPageCount+' pages</button><button type="button" class="qp-btn" data-qp="quiz-pdf-none" '+(state.pdfLoading||!selected.length?'disabled':'')+'>Clear selection</button></div>'+
  (state.pdfLoading?'<p class="qb-loading" role="status">Preparing local thumbnails…</p>':'')+
  '<div class="qb-gallery-grid">'+Array.from({length:Math.max(0,Math.min(6,state.pdfPageCount-state.pdfGalleryStart+1))},(_,i)=>state.pdfGalleryStart+i).map(n=>{
   const checked=selected.includes(n),thumb=state.pdfThumbs[n];
   return '<div class="qb-gallery-card"><button type="button" class="qb-gallery-thumb" data-qp="quiz-pdf-toggle" data-value="'+n+'" aria-pressed="'+checked+'" '+(state.pdfLoading||!thumb?'disabled':'')+'>'+
    (thumb?'<img src="'+esc(thumb)+'" alt="Thumbnail of page '+n+'">':'<span class="qb-thumb-empty">Page '+n+' · preview unavailable</span>')+
    '<span>Page '+n+' <b>'+(checked?'✓ Selected':'＋ Select')+'</b></span></button><button type="button" class="qp-btn qb-gallery-preview" data-qp="quiz-pdf-focus" data-value="'+n+'" '+(state.pdfLoading||!thumb?'disabled':'')+'>Preview page '+n+'</button></div>';
  }).join('')+'</div>'+
  '<div class="qb-visual-nav"><button type="button" class="qp-btn" data-qp="quiz-gallery-prev" '+(state.pdfGalleryStart<=1||state.pdfLoading?'disabled':'')+'>← Previous pages</button><strong>'+Math.min(state.pdfGalleryStart,state.pdfPageCount)+'–'+Math.min(state.pdfGalleryStart+5,state.pdfPageCount)+' of '+state.pdfPageCount+'</strong><button type="button" class="qp-btn" data-qp="quiz-gallery-next" '+(state.pdfGalleryStart+6>state.pdfPageCount||state.pdfLoading?'disabled':'')+'>Next pages →</button></div>'+
  '<p class="qp-small" data-qb-selected-pages>Selected: '+(selected.join(', ')||'none')+'</p>'+
  (state.pdfPreviewOpen&&state.pdfPagePreview?'<div class="qb-visual-selected-preview"><button type="button" class="qp-btn" data-qp="quiz-pdf-close-preview">Close preview</button><img src="'+esc(state.pdfPagePreview.imageData)+'" alt="Full preview of page '+state.pdfCurrentPage+'"></div>':'')+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-pdf-configure" '+(!selected.length||state.pdfLoading?'disabled':'')+'>Continue to configuration →</button></div>';
 const upload='<div class="qb-upload-zone"><span class="qb-upload-icon">'+icon('upload')+'</span><strong>Upload your lesson</strong><p class="qp-small">PDF document · up to '+Math.floor(state.maxPdfBytes/1048576)+' MB</p><label class="qb-upload-label" for="qb-pdf-file">Choose PDF</label><input id="qb-pdf-file" class="qb-pdf-file" type="file" accept=".pdf,application/pdf" data-qb-pdf-file aria-label="Upload a lesson PDF"></div><p class="qb-pdf-hint">'+'Your PDF stays on this device. Smart balanced sends selected text and only necessary page images; Illustration-rich analyzes all selected pages visually.'+'</p>';
 const configure=
  '<label class="qb-pdf-generation-choice" for="qb-pdf-generation-mode"><span><strong>Generation style</strong><small>Smart mode keeps essential visuals and adds useful illustrations.</small></span><select id="qb-pdf-generation-mode" data-qb-pdf-generation-mode class="qp-input" '+(state.generating?'disabled':'')+'><option value="auto" '+(state.pdfGenerationMode==='auto'?'selected':'')+'>Smart balanced (recommended)</option><option value="visual" '+(state.pdfGenerationMode==='visual'?'selected':'')+'>Illustration-rich · all selected pages</option><option value="text" '+(state.pdfGenerationMode==='text'?'selected':'')+'>Fast text only</option></select><small>'+(state.pdfGenerationMode==='auto'?'Recognizes existing keyed questionnaires, text lessons, charts and scanned pages. Preserves necessary diagrams.':state.pdfGenerationMode==='text'?'Up to 10 questions per request. Choose only when illustrations are not needed.':'Preserve essential source figures and add optional, supported learning illustrations.')+'</small></label>'+difficultyPicker+
  (state.pdfAnalysisSummary?'<p class="qb-analysis-summary" role="status">'+esc(state.pdfAnalysisSummary)+'</p>':'')+
  '<div class="qb-batch-summary"><strong>Automatic generation</strong><span>'+state.count+' questions · '+selected.length+' selected pages</span><small>AttendiGo processes all selected pages in bounded batches, with no routine five-minute pause. Real provider limits can still stop generation.</small></div>'+
  (state.visualEnabled?'<button type="button" class="qp-btn" data-qp="quiz-pdf-back" '+(state.generating?'disabled':'')+'>← Change selected pages ('+selected.join(', ')+')</button>':'')+
  '<label class="qb-pdf-consent"><input type="checkbox" data-qb-pdf-consent '+(state.pdfConsent?'checked':'')+' '+(state.generating?'disabled':'')+'><span>I confirm this lesson contains no student names, grades, LRNs, identifiable photos or confidential information. '+'Cloudflare processes only selected pages.'+'</span></label>'+
  visualConfig+'<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-generate-pdf" '+(!state.visualEnabled||!state.pdfFile||!state.pdfConsent||state.generating||!batchSize(5)||state.pdfLoading||!selected.length?'disabled':'')+'>'+(state.generating?'Generating…':state.questions.length?'Resume generation · '+(state.count-state.questions.length)+' remaining':'Generate '+state.count+' questions')+'</button>'+generationProgress+'<p class="qp-small">Review the source values, illustrations and answer keys privately before launch.</p>';
 const pdf='<div class="qb-topic-box qb-pdf-maker qb-studio"><div class="qb-create-heading"><span>'+icon('file')+'</span><div><strong>Lesson to quiz</strong><small>Choose 1–100 questions, select your lesson pages, then generate once.</small></div></div>'+steps+(step<4?settings:'')+
  (step===4?'<p class="qp-small">Your questions are ready. Review privately before projecting.</p><div class="qp-actions"><button type="button" class="qp-btn" data-qp="quiz-pdf-more">Configure more questions</button><button type="button" class="qp-btn" data-qp="quiz-pdf-clear">Change lesson PDF</button></div>':fileInfo+(step===1?upload:step===2?pagePicker:configure))+'</div>';
 const draftStatus=state.mode==='packs'?'':'<div class="qb-draft-status"><div class="qb-progress-title"><strong>Question bank</strong><span>'+state.questions.length+' of '+state.count+'</span></div><progress value="'+state.questions.length+'" max="'+state.count+'"></progress>'+
  '<div class="qp-actions"><button type="button" class="qp-btn" data-qp="quiz-manual-add"'+(state.questions.length>=state.count||state.generating?' disabled':'')+'>＋ Add question manually</button>'+
  (state.questions.length&&state.questions.length!==state.count?'<button type="button" class="qp-btn" data-qp="quiz-use-draft">Use current count</button>':'')+
  (state.questions.length?(state.clearConfirm?'<span role="status">Clear all drafted questions?</span><button type="button" class="qp-btn" data-qp="quiz-clear-confirm">Yes, clear</button><button type="button" class="qp-btn" data-qp="quiz-clear-cancel">Keep draft</button>':'<button type="button" class="qp-btn" data-qp="quiz-clear-draft">Clear draft</button>'):'')+'</div></div>';
 const reviews=state.questions.length?
  '<div class="qb-review"><div class="qb-review-head"><div><span class="qb-section-kicker">ASSESSMENT WORKSPACE</span><h3>Question review</h3><small>'+state.questions.length+' drafted · '+(state.review?'Private answer view':'Answers hidden')+(state.enhancingCount>0?' · Polishing '+state.enhancingCount+' illustration'+(state.enhancingCount===1?'':'s')+'…':'')+'</small></div>'+
  '<button type="button" class="qp-btn" data-qp="quiz-review">'+(state.review?'Hide answer review':icon('lock')+' Review privately')+'</button></div>'+
  '<div class="qb-preview-list">'+state.questions.map((q,i)=>{
   const src=draftSources[i],vmeta=visualStatusMeta(src);
   const hasQuickCompare=!!(state.review&&state.cropping!==i&&src?.visualRequired&&!src.visualVerified&&(src.prepared||src.rawOriginal));
   const canSwapVariant=!!(state.review&&src?.visualRequired&&src.visualVerified&&src.prepared&&src.rawOriginal&&src.prepared.dataUrl!==src.rawOriginal.dataUrl);
   const roleLabel=src?.visualRequired?(src.visualRole==='decorative'?'Supporting visual':'Essential visual'):src?.visualHelpful?'Learning illustration':'Multiple choice';
   return '<article class="qb-preview-item" id="qb-question-'+i+'"><div class="qb-preview-main"><span class="qb-index">'+String(i+1).padStart(2,'0')+'</span><div class="qb-preview-content"><div class="qb-question-meta"><span>'+roleLabel+'</span>'+(src?'<span>Lesson page '+src.pageNumber+'</span>':'')+(vmeta?'<span class="qb-visual-badge" data-tone="'+vmeta.tone+'">'+esc(vmeta.label)+'</span>':'')+'</div><strong class="qb-preview-prompt">'+math(q.prompt||'New question')+'</strong>'+visualImage(q.visual)+
   (state.review&&state.cropping!==i&&src?.visualRequired&&!src.visualVerified&&src.visualStatus==='enhancing'?'<div class="qb-prepared-preview qb-visual-enhancing" role="status"><span class="qb-generation-spinner" aria-hidden="true"></span><span>Preparing classroom-ready illustration…</span></div>':'')+
   (hasQuickCompare?'<div class="qb-prepared-preview qb-visual-compare-card"><div class="qb-visual-compare-pair">'+compareFigure(src.rawOriginal||src.prepared,'Original source',false)+compareFigure(src.prepared||src.rawOriginal,src.visualStatus==='auto-enhanced'?'Enhanced classroom-ready':'Cleaned original',true)+'</div><div class="qb-visual-quick-actions">'+(src.prepared?'<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-visual-accept-enhanced" data-value="'+i+'">✓ Accept enhanced version</button>':'')+(src.rawOriginal?'<button type="button" class="qp-btn" data-qp="quiz-visual-use-original" data-value="'+i+'">Use original version</button>':'')+'<button type="button" class="qp-btn" data-qp="quiz-crop" data-value="'+i+'">Adjust crop</button></div><p class="qp-small">Private comparison · Confirm labels, values, units and answer accuracy before accepting.</p></div>':'')+
   (src?.visualRequired&&vmeta?'<p class="qb-crop-pending" data-tone="'+vmeta.tone+'" role="status">'+esc(vmeta.cardLine)+'</p>':'')+
   '<div class="'+(state.review?'qb-private-choices':'qb-option-preview')+'">'+q.choices.map((choice,j)=>'<div class="'+(state.review?'qb-private-option':'qb-neutral-option')+'"'+(state.review?' data-correct="'+(j===q.correctIndex)+'"':'')+'><b>'+choices[j]+'</b><span>'+math(choice||'Enter answer choice')+'</span>'+(state.review&&j===q.correctIndex?icon('check'):'')+'</div>').join('')+'</div>'+
   (state.review?'<div class="qb-answer-detail"><p class="qb-answer-private">'+icon('check')+' Answer: '+choices[q.correctIndex]+' · '+math(q.choices[q.correctIndex])+'</p>'+(q.explanation?'<p class="qb-rationale">'+math(q.explanation)+'</p>':'')+'</div>':'')+'</div></div>'+
   (state.review?'<div class="qb-review-tools"><button type="button" class="qp-btn" data-qp="quiz-edit" data-value="'+i+'">Edit</button>'+
    (canSwapVariant?(src.selectedVariant==='original'?'<button type="button" class="qp-btn" data-qp="quiz-visual-accept-enhanced" data-value="'+i+'">Use enhanced version</button>':'<button type="button" class="qp-btn" data-qp="quiz-visual-use-original" data-value="'+i+'">Use original version</button>'):'')+
    (src?.visualRequired&&!hasQuickCompare?'<button type="button" class="qp-btn" data-qp="quiz-crop" data-value="'+i+'">'+(src.visualVerified?'Adjust crop':src.prepared?'Review enhanced figure':'Select original figure')+'</button>':src?.visualHelpful?'<button type="button" class="qp-btn" data-qp="quiz-optional-visual-remove" data-value="'+i+'">Remove optional illustration</button>':'')+
    (state.mode!=='packs'?'<button type="button" class="qp-btn" data-qp="quiz-remove" data-value="'+i+'">Remove</button>'+
    (i>0?'<button type="button" class="qp-btn" data-qp="quiz-move-up" data-value="'+i+'">Move up</button>':''):'')+'</div>':'')+
   (state.editing===i&&state.review?editForm(i):'')+(state.cropping===i&&state.review?cropForm(i):'')+'</article>';
  }).join('')+'</div>'+
  (state.aiDraft?'<p class="qb-ai-review">AI draft — review the wording, answers, explanations and any required illustration before approving.</p>'+
   '<button type="button" class="qp-btn qp-btn-accent" data-qp="quiz-approve" '+(validQuestions()&&state.reviewedOnce&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0?'':'disabled')+'>'+
   (state.approved?'✓ Approved':'✓ Approve reviewed questions')+'</button>':'')+'</div>':'';
 const classReady=!!window.AttendigoClassroomToolkit?.getSelectedClass?.();
 const canLaunch=classReady&&state.approved&&validQuestions()&&!state.libraryBusy&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0;
 const classPicker=window.AttendigoQuickPlayLiveStaging?.classSelector({game:'quiz'})||
   '<p class="qb-error">Class selection is currently unavailable.</p>';
 const status=state.generating?'Generating questions':state.approved&&validQuestions()?'Ready to launch':state.questions.length===state.count&&state.count>0?'Review required':'Draft in progress';
 return '<div class="qb-studio-shell"><header class="qb-studio-hero"><div><span class="qb-section-kicker">ATTENDIGO / SMART QUIZ</span><h2>Quiz Studio</h2><p>Smart lesson recognition, automatically enhanced classroom illustrations and private accuracy review.</p></div><span class="qb-hero-tag">'+icon('spark')+' Cloudflare · One-click generation</span></header>'+
  menu+libraryBoard()+'<div class="qb-studio-layout"><section class="qb-studio-workspace" aria-label="Create questions">'+(state.mode==='packs'?settings:'')+(state.loading?'<p class="qb-loading">Loading questions…</p>':state.mode==='packs'?library:state.mode==='ai'?ai:state.mode==='saved'?'<div class="qb-topic-box"><strong>Saved assessment</strong><p class="qp-small">Review the questions below before launching. You can edit or save a new copy.</p>'+settings+'</div>':pdf)+
  (state.error?'<p class="qb-error" role="alert">'+esc(state.error)+'</p>':'')+(state.notice?'<p class="qb-notice" role="status">'+icon('check')+esc(state.notice)+'</p>':'')+'</section>'+
  '<aside class="qb-studio-overview"><span class="qb-section-kicker">QUIZ SUMMARY</span><h3>'+status+'</h3><div class="qb-summary-metrics"><div><strong>'+state.questions.length+'<small>/'+state.count+'</small></strong><span>Questions</span></div><div><strong>'+state.durationSeconds+'<small>s</small></strong><span>Per question</span></div></div>'+
  '<div class="qb-class-step">'+classPicker+'</div>'+draftStatus+
  '<div class="qp-actions qb-launch"><button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-launch"'+(!canLaunch?' disabled':'')+'>'+icon('play')+(classReady?'Launch live Quiz Battle':'Choose a class to launch')+'</button></div><p class="qb-summary-note">'+icon('lock')+' Answer keys stay private until revealed.</p></aside>'+
  '<section class="qb-studio-review" aria-label="Review questions">'+reviews+'</section></div></div>';
}
function cropForm(i){
 const src=draftSources[i];if(!src?.visualRequired||!src.imageData)return '';
 const r=src.crop||{left:100,top:100,right:900,bottom:900};
 const prepared=src.prepared,rawOriginal=src.rawOriginal,vmeta=visualStatusMeta(src);
 const hasDistinctOriginal=!!(rawOriginal&&prepared&&rawOriginal.dataUrl!==prepared.dataUrl);
 const alternatives=Array.isArray(src.cropOptions)?src.cropOptions:[];
 return '<div class="qb-edit-form qb-crop-form"><div class="qb-crop-head"><h4>Private illustration review · Question '+(i+1)+'</h4>'+(vmeta?'<span class="qb-visual-badge" data-tone="'+vmeta.tone+'">'+esc(vmeta.label)+'</span>':'')+'</div>'+
  '<p class="qp-small">'+(prepared?(src.visualStatus==='auto-enhanced'?'Auto-enhanced from the original PDF with safe cleanup and AttendiGo classroom framing.':'Prepared using the cleaned original PDF image.'):src.visualStatus==='enhancing'?'Preparing classroom-ready illustration in the background…':'No reliable automatic figure region was found. Select the complete figure in the original page, then prepare a preview.')+' Confirm the original values, labels, units, legends and answer. Adjust only if necessary.</p>'+
  '<div class="qb-compare-grid"><div><strong>Original source page (private)</strong><div class="qb-crop-source" data-qb-crop-source><img draggable="false" alt="Private PDF page" src="'+esc(src.imageData)+'"><div class="qb-crop-outline" style="left:'+r.left/10+'%;top:'+r.top/10+'%;width:'+(r.right-r.left)/10+'%;height:'+(r.bottom-r.top)/10+'%"></div></div></div>'+
  '<div><strong>'+(prepared&&src.visualStatus==='auto-enhanced'?'Enhanced classroom-ready illustration':'Source illustration preview')+'</strong>'+(prepared?'<div class="qb-auto-preview">'+visualImage(prepared)+'</div>'+(hasDistinctOriginal?'<div class="qb-crop-original-ref"><small>Untouched original source crop</small>'+compareFigure(rawOriginal,'Original source',false)+'</div>':''):'<p class="qp-small">Prepare the selected region to see the exact figure before confirming.</p>')+'<p class="qp-small">Correct answer: '+math(state.questions[i].choices[state.questions[i].correctIndex])+'</p><p class="qp-small">Explanation: '+math(state.questions[i].explanation||'No explanation supplied; verify the answer against the source.')+'</p></div></div>'+
  (src.cropAdjusted?'<p class="qp-small">Smart crop expanded the figure to nearby clear boundaries. Confirm that the complete figure and no unrelated content are included.</p>':'')+
  (src.cropUncertain?'<p class="qp-small">Some figure boundaries are uncertain. Choose a suggested region or adjust the source page if necessary.</p>':'')+
  (alternatives.length?'<div class="qp-actions"><span class="qp-small">Suggested regions:</span>'+alternatives.map((option,j)=>'<button type="button" class="qp-btn" data-qp="quiz-crop-suggestion" data-value="'+j+'"'+(state.cropBusy?' disabled':'')+'>'+esc(option.label)+'</button>').join('')+'</div>':'')+
  '<details class="qb-crop-adjust"'+(!prepared?' open':'')+'><summary>Adjust crop (optional)</summary><p class="qp-small">Draw around the complete figure to refresh its preview automatically, or edit the edges. Keep labels, legends and units; exclude printed questions and answer keys.</p>'+
  '<div class="qb-crop-fields">'+['left','top','right','bottom'].map(edge=>'<label class="qb-label">'+edge+' (%)<input class="qp-input" type="number" min="0" max="100" step="0.1" data-qb-crop-edge="'+edge+'" value="'+r[edge]/10+'"></label>').join('')+'</div>'+
  '<button type="button" class="qp-btn" data-qp="quiz-crop-preview"'+(state.cropBusy?' disabled':'')+'>Prepare updated preview</button></details>'+
  '<label class="qb-crop-verification"><input type="checkbox" data-qb-crop-confirm'+(!prepared||state.cropBusy?' disabled':'')+'> <span>I verified the complete figure, all labels, values, scales, units, legends and panels; the question, answer and explanation agree with it; and the region contains no printed question, answer choices, answer key or confidential information.</span></label>'+
  '<div class="qp-actions">'+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-crop-save"'+(!prepared||state.cropBusy?' disabled':'')+'>Accept enhanced version</button>'+
  (rawOriginal?'<button type="button" class="qp-btn" data-qp="quiz-crop-save-original"'+(!prepared||state.cropBusy?' disabled':'')+'>Use original version</button>':'')+
  '<button type="button" class="qp-btn" data-qp="quiz-visual-remove">Use text only</button><button type="button" class="qp-btn" data-qp="quiz-crop-cancel">Cancel</button></div></div>';
}
function readCrop(form){
 const region={};
 for(const edge of ['left','top','right','bottom']){
  const el=form.querySelector('[data-qb-crop-edge="'+edge+'"]');
  if(!el||el.value.trim()===''||!el.validity.valid)return null;
  region[edge]=Math.round(Number(el.value)*10);
 }
 return window.AttendigoVisualPdfStaging.normalizeCrop(region);
}
function updateOutline(form){
 const outline=form?.querySelector('.qb-crop-outline');if(!outline)return;
 const crop=readCrop(form);outline.hidden=!crop;
 if(crop){outline.style.left=crop.left/10+'%';outline.style.top=crop.top/10+'%';outline.style.width=(crop.right-crop.left)/10+'%';outline.style.height=(crop.bottom-crop.top)/10+'%';}
 const src=draftSources[state.cropping],ready=!!src?.prepared&&sameCrop(crop,src.crop)&&!state.cropBusy;
 const confirm=form.querySelector('[data-qb-crop-confirm]'),save=form.querySelector('[data-qp="quiz-crop-save"]'),saveOrig=form.querySelector('[data-qp="quiz-crop-save-original"]');
 if(confirm){confirm.checked=false;confirm.disabled=!ready;}if(save)save.disabled=!ready;if(saveOrig)saveOrig.disabled=!ready;
 const preview=form.querySelector('.qb-auto-preview');if(preview)preview.hidden=!ready;
 const origRef=form.querySelector('.qb-crop-original-ref');if(origRef)origRef.hidden=!ready;
 if(!ready){const adjust=form.querySelector('.qb-crop-adjust');if(adjust)adjust.open=true;}
}
let drag=null;
function point(el,e){
 const r=el.getBoundingClientRect();
 return {x:Math.round(1000*Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))),y:Math.round(1000*Math.max(0,Math.min(1,(e.clientY-r.top)/r.height)))};
}
document.addEventListener('pointerdown',e=>{
 const el=e.target.closest?.('[data-qb-crop-source]');if(!el||state.cropBusy||e.button!==0)return;
 e.preventDefault();drag={el,id:e.pointerId,start:point(el,e)};el.setPointerCapture(e.pointerId);
});
document.addEventListener('pointermove',e=>{
 if(!drag||drag.id!==e.pointerId)return;
 const {el,start}=drag,p=point(el,e),form=el.closest('.qb-crop-form');if(!form)return;
 const region={left:Math.min(start.x,p.x),top:Math.min(start.y,p.y),right:Math.max(start.x,p.x),bottom:Math.max(start.y,p.y)};
 for(const edge of Object.keys(region))form.querySelector('[data-qb-crop-edge="'+edge+'"]').value=region[edge]/10;
 updateOutline(form);
});
document.addEventListener('pointerup',e=>{
 if(drag?.id!==e.pointerId)return;
 const form=drag.el.closest('.qb-crop-form'),start=drag.start,end=point(drag.el,e);drag=null;
 if(form&&state.review&&!state.cropBusy&&state.cropping>=0&&Math.abs(end.x-start.x)>=30&&Math.abs(end.y-start.y)>=30&&readCrop(form))void prepareCropPreview(form,state.cropping,redraw);
});
document.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId)drag=null;});
document.addEventListener('input',e=>{if(e.target.matches?.('[data-qb-crop-edge]'))updateOutline(e.target.closest('.qb-crop-form'));});
async function prepareCropPreview(form,i,render){
 const src=draftSources[i],q=state.questions[i],region=readCrop(form);
 if(!src?.visualRequired||!q||!region){state.error='Choose a valid illustration region, not the entire PDF page.';render();return;}
 const rev=(src._rev||0)+1;src._rev=rev;
 state.cropBusy=true;state.approved=false;state.error='';render();
 try{
  const prepared=await prepareSourceIllustration(src,region,state.pdfDocument);
  if(draftSources[i]!==src||state.questions[i]!==q||(src._rev||0)!==rev)return;
  src.prepared=prepared.visual;src.rawOriginal=prepared.rawOriginal||prepared.visual;
  src.preparedHighResolution=prepared.highResolution;src.enhancementTier=prepared.tier;
  src.visualStatus=prepared.status;src.fallbackReason=prepared.fallbackReason||'';
  src.crop=region;src.cropAdjusted=false;src.cropUncertain=false;src.visualVerified=false;src.original=null;delete q.visual;
 }catch(e){state.error=e.message||'Unable to prepare the illustration.';}
 finally{state.cropBusy=false;render();scrollToReview('.qb-crop-form');}
}
function saveCrop(form,i,render,variant='enhanced'){
 const src=draftSources[i],q=state.questions[i],region=readCrop(form);
 const chosen=variant==='original'?(src?.rawOriginal||src?.prepared):src?.prepared;
 if(!src?.visualRequired||!q||!chosen||!sameCrop(region,src.crop)||!safeVisual(chosen)){state.error='Prepare and review the selected illustration first.';render();return;}
 if(!form.querySelector('[data-qb-crop-confirm]')?.checked){state.error='Confirm the complete figure and answer agree with the source and contain no confidential information.';render();scrollToReview('.qb-crop-form');return;}
 if(variant==='original'){q.visual=src.original=src.rawOriginal;src.selectedVariant='original';}
 else {q.visual=src.original=src.prepared;src.visualVerified=true;src.selectedVariant='enhanced';}
 src.visualVerified=true;state.cropping=-1;state.reviewedOnce=true;state.approved=false;state.error='';redrawKeepingScroll(render);
}
function acceptReviewedVisual(i,variant,render){
 const src=draftSources[i],q=state.questions[i];
 if(!state.review||!src?.visualRequired||!q)return;
 const chosen=variant==='original'?(src.rawOriginal||src.prepared):src.prepared;
 if(!safeVisual(chosen)){state.error='Prepare and review the selected illustration first.';render();return;}
 q.visual=src.original=chosen;src.visualVerified=true;src.selectedVariant=variant==='original'?'original':'enhanced';
 state.cropping=-1;state.reviewedOnce=true;state.approved=false;state.error='';redrawKeepingScroll(render);
}
function setCount(n,render){
 if(state.generating||state.cropBusy)return;
 if(!Number.isInteger(n)||n<1||n>100){state.error='Choose a whole number from 1 to 100.';render();return;}
 if(state.mode==='packs'){state.count=Math.min(n,5);choosePack(state.selected,false);}
 else if(n<state.questions.length){state.error='Remove questions first, or keep the existing draft count.';render();return;}
 else {state.count=n;state.approved=false;state.error='';if(state.mode==='pdf'&&state.pdfStep===4&&state.questions.length<n)state.pdfStep=state.pdfFile?3:1;}
 render();
}
function editForm(index){
 const q=state.questions[index];
 if(!q)return '';
 return '<div class="qb-edit-form"><h4>Review question '+(index+1)+'</h4>'+
  '<label class="qb-label">Question<input class="qp-input" data-qb-edit="prompt" maxlength="240" value="'+esc(q.prompt)+'"></label>'+
  q.choices.map((choice,i)=>'<label class="qb-label">Option '+choices[i]+
   '<input class="qp-input" data-qb-edit="choice'+i+'" maxlength="110" value="'+esc(choice)+'"></label>').join('')+
  '<label class="qb-label">Correct answer<select class="qp-input" data-qb-edit="correctIndex">'+q.choices.map((x,i)=>
  '<option value="'+i+'"'+(i===q.correctIndex?' selected':'')+'>'+choices[i]+' · '+esc(x)+'</option>').join('')+'</select></label>'+
  '<label class="qb-label">Explanation<input class="qp-input" data-qb-edit="explanation" maxlength="250" value="'+esc(q.explanation||'')+'"></label>'+
  '<div class="qp-actions"><button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-edit-save">Save changes</button>'+
  '<button type="button" class="qp-btn" data-qp="quiz-edit-cancel">Cancel</button></div></div>';
}
function liveQuiz(){
 const session=window.AttendigoQuickPlayLiveStaging?.session();
 return session?.kind==='quiz'?session.quiz:null;
}
function scoreMarkup(scores){
 const a=Number(scores?.[0]||0),b=Number(scores?.[1]||0),total=Math.max(1,a+b);
 return '<div class="qb-battle-scores"><div class="qb-team qb-blue"><span>🔵 TEAM OCEAN</span><strong>'+a+'</strong>'+
  '<div class="qb-score-track"><i style="width:'+(a/total*100)+'%"></i></div></div>'+
  '<div class="qb-versus">VS</div>'+
  '<div class="qb-team qb-orange"><span>🟠 TEAM SUNSET</span><strong>'+b+'</strong>'+
  '<div class="qb-score-track"><i style="width:'+(b/total*100)+'%"></i></div></div></div>';
}
function leaderboardMarkup(live){
 const players=Array.isArray(live.leaderboard)?live.leaderboard:[];
 if(!live.revealed&&!live.finished)return '';
 const max=Math.max(1,...players.map(p=>Number(p.points)||0));
 return '<section class="qb-leaderboard" aria-label="Live individual leaderboard"><div class="qb-leader-head"><strong>🏆 '+(live.finished?'Final leaderboard':'Live leaderboard')+'</strong><small>Correct answers · anonymous player names</small></div>'+
 (players.length?players.map(p=>'<div class="qb-leader-row" data-rank="'+Number(p.rank)+'"><b class="qb-rank">'+Number(p.rank)+'</b><div><strong>'+esc(p.label)+'</strong><div class="qb-leader-track"><i style="width:'+Math.max(0,Math.min(100,100*Number(p.points)/max))+'%"></i></div></div><b>'+Number(p.points)+' pts</b></div>').join(''):'<p>No correct answers yet. Every round is a fresh chance!</p>')+'</section>';
}
function battleBoard(){
 const live=liveQuiz();
 if(!live)return starterBoard();
 const counts=live.counts||{};
 const current=live.question;
 const questionNum=live.index+1;
 const header='<span class="qp-playtitle">🏆 LIVE QUIZ BATTLE · '+(live.finished?'FINAL SCORE':
    'QUESTION '+questionNum+' OF '+live.total)+'</span>';
 if(live.finished){
  const score=live.scores||[0,0],winner=score[0]===score[1]?'🤝 It’s a draw!':score[0]>score[1]?
    '🏅 Team Ocean wins!':'🏅 Team Sunset wins!';
  return header+'<div class="qb-finale"><div class="qb-trophy"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 21h8m-4-4v4M7 4h10v7a5 5 0 0 1-10 0V4ZM7 6H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4"/></svg></div><h2>Battle Complete!</h2>'+
    '<p>'+winner+'</p></div>'+leaderboardMarkup(live)+scoreMarkup(score)+
    '<p class="qb-helper">Celebrate learning. Scores count correct answers, not student attendance.</p>'+
    '<div class="qp-actions"><button type="button" class="qp-btn qp-btn-primary" data-qp="live-end">End game & close student activity</button></div>';
 }
 if(!live.startedAt){
  return header+'<div class="qb-lobby"><span class="qb-trophy"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 21h8m-4-4v4M7 4h10v7a5 5 0 0 1-10 0V4ZM7 6H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4"/></svg></span><h2>Players, get ready!</h2>'+
    '<p>The live game is open in Student Portal. Give students a moment to join.</p>'+
    '<span class="qb-joined">📱 Students can now join from Student Portal</span>' +
    '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-start">▶ Start question 1</button></div>';
 }
 const remaining=Math.max(0,Math.ceil((new Date(live.deadlineAt).getTime()-Date.now())/1000));
 const q=live.question;
 const correct=Number(q?.correctIndex);
 const revealed=!!live.revealed;
 const expire=!!live.expired||remaining===0;
 const answers=q?.choices?.map((label,i)=>{
   const isCorrect=revealed&&i===correct,wrong=revealed&&i!==correct;
   const total=Object.values(counts).reduce((n,v)=>n+Number(v),0);
   const pct=total?Math.round(100*Number(counts[String(i)]||0)/total):0;
   return '<div class="qb-answer-card'+(isCorrect?' qb-correct':'')+(wrong?' qb-muted':'')+'" data-choice="'+i+'">'+
      '<span class="qb-letter">'+choices[i]+'</span><span class="qb-choice-text">'+math(label)+'</span>'+
      (revealed?'<span class="qb-choice-bar" style="width:'+pct+'%"></span><b class="qb-count">'+
      Number(counts[String(i)]||0)+'</b>':'')+
      (isCorrect?'<span class="qb-check">✓</span>':'')+'</div>';
 }).join('')||'';
 const actions= !revealed?'<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-reveal">'+
  (expire?'✨ Reveal answer':'Reveal answer now')+'</button>':
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="'+
    (live.index>=live.total-1?'quiz-finish':'quiz-next')+'">'+
    (live.index>=live.total-1?'🏆 Show final results':'Next question →')+'</button>';
 return header+'<div class="qb-round-head"><span class="qb-round-progress">ROUND '+questionNum+'/'+live.total+
  '</span><span class="qb-round-clock" data-qb-deadline="'+esc(live.deadlineAt||'')+'" data-expired="'+expire+'">'+
  '⏱ <strong>'+remaining+'s</strong></span></div>'+
  '<h2 class="qb-question">'+math(q?.prompt||'')+'</h2>'+visualImage(q?.visual)+
  '<div class="qb-answers">'+answers+'</div>'+
  (revealed?'<div class="qb-reveal-note">✨ Correct answer: '+choices[correct]+
    (q?.explanation?' · '+math(q.explanation):'')+'</div>':'')+
  '<div class="qb-answers-footer"><span>📱 '+Number(window.AttendigoQuickPlayLiveStaging?.session()?.responded||0)+
   ' students answered'+(expire&&!revealed?' · Time is up':'')+'</span>'+actions+'</div>'+
  leaderboardMarkup(live)+scoreMarkup(live.scores);
}
function board(){
 if(liveQuiz()){if(state.pdfFile||draftSources.length){draftSources=[];state.cropping=-1;resetPrivateFile();}return battleBoard();}return starterBoard();
}
function input(event){
 const el=event.target;
 if(el.matches('[data-qb-topic]'))state.topic=el.value.slice(0,100);
 if(el.matches('[data-qb-library-title]'))state.libraryTitle=el.value.slice(0,120);
}
function handle(action,event,stage,render){
 redraw=render;
 const val=event.target.closest('[data-qp]')?.dataset.value;
 if(action==='quiz-stop-generation'){cancelGeneration();render();return;}
 if(action==='quiz-review'&&state.generating){state.review=!state.review;render();return;}
 if(state.generating||state.cropBusy||state.libraryBusy)return;
 if(action==='quiz-library-toggle'){state.libraryOpen=!state.libraryOpen;state.libraryReplace='';state.libraryDelete='';if(state.libraryOpen)void refreshLibrary(render);else render();return;}
 if(action==='quiz-library-save'){void saveLibrary(render);return;}
 if(action==='quiz-library-open'){if(state.questions.length){state.libraryReplace=val;render();}else void openLibrary(val,render);return;}
 if(action==='quiz-library-open-confirm'){if(state.libraryReplace===val)void openLibrary(val,render);return;}
 if(action==='quiz-library-delete'){state.libraryDelete=val;render();return;}
 if(action==='quiz-library-delete-confirm'){if(state.libraryDelete===val)void deleteLibrary(val,render);return;}
 if(!['quiz-clear-draft','quiz-clear-confirm','quiz-clear-cancel'].includes(action))state.clearConfirm=false;
 if(action==='quiz-pack'){choosePack(val);return;}
 if(action==='quiz-mode'){
   if(state.generating)return;
   const next=['packs','ai','pdf'].includes(val)?val:'packs';
   if(state.mode===next)return;
   clearDraft();state.mode=next;state.review=false;state.error='';
   if(next!=='packs'){state.questions=[];state.aiDraft=false;state.approved=false;state.reviewedOnce=false;}
   if(next==='packs'&&state.selected){state.count=Math.min(state.count,5);choosePack(state.selected,false);}
   if(next!=='pdf')resetPrivateFile();
   render();return;
 }
 if(action==='quiz-count'){setCount(Number(val),render);return;}
 if(action==='quiz-duration'){state.durationSeconds=[15,20,30,45,60,90,120].includes(Number(val))?Number(val):20;render();return;}
 if(action==='quiz-generate'){void generate();return;}
 if(action==='quiz-generate-pdf'){void generatePdf();return;}
 if(action==='quiz-pdf-clear'){if(state.generating)return;resetPrivateFile();state.review=false;state.editing=-1;state.cropping=-1;state.error='';render();return;}
 if(action==='quiz-gallery-prev'||action==='quiz-gallery-next'){if(!state.pdfLoading)void loadGallery(state.pdfGalleryStart+(action==='quiz-gallery-prev'?-6:6),render);return;}
 if(action==='quiz-pdf-focus'){void selectPdfPage(Number(val),render);return;}
 if(action==='quiz-pdf-close-preview'){state.pdfPreviewOpen=false;render();return;}
 if(action==='quiz-pdf-all'||action==='quiz-pdf-none'){
  if(state.pdfLoading)return;state.pdfSelectedPages=action==='quiz-pdf-all'?Array.from({length:state.pdfPageCount},(_,i)=>i+1):[];state.pdfBatchCursor=0;state.pdfAnalysisSummary='';state.pdfConsent=false;state.error='';updatePdfSelection(render);return;
 }
 if(action==='quiz-pdf-toggle'){
  const n=Number(val);if(state.pdfLoading||!Number.isInteger(n)||!state.pdfThumbs[n])return;
  if(state.pdfSelectedPages.includes(n))state.pdfSelectedPages=state.pdfSelectedPages.filter(p=>p!==n);
  else state.pdfSelectedPages.push(n);
  state.pdfBatchCursor=0;state.pdfAnalysisSummary='';state.pdfConsent=false;state.error='';updatePdfSelection(render);return;
 }
 if(action==='quiz-pdf-more'){state.pdfStep=state.pdfFile?(state.visualEnabled&&!state.pdfSelectedPages.length?2:3):1;state.error='';render();return;}
 if(action==='quiz-pdf-configure'){if(state.pdfSelectedPages.length&&!state.pdfLoading){state.pdfStep=3;state.error='';render();warmSelectedAnalysis(state.pdfDocument,state.pdfSelectedPages,pdfSequence);}return;}
 if(action==='quiz-pdf-back'){if(!state.generating){state.pdfStep=2;state.pdfConsent=false;render();}return;}
 if(action==='quiz-review'){state.review=!state.review;if(state.review)state.reviewedOnce=true;state.editing=-1;state.cropping=-1;render();return;}
 if(action==='quiz-visual-accept-enhanced'){acceptReviewedVisual(Number(val),'enhanced',render);return;}
 if(action==='quiz-visual-use-original'){acceptReviewedVisual(Number(val),'original',render);return;}
 if(action==='quiz-crop'){
  const i=Number(val);if(!state.review||!draftSources[i]?.visualRequired)return;
  state.cropping=i;state.editing=-1;state.approved=false;state.error='';render();scrollToReview('.qb-crop-form');return;
 }
 if(action==='quiz-crop-suggestion'){
  const form=event.target.closest('.qb-crop-form'),src=draftSources[state.cropping],option=src?.cropOptions?.[Number(val)];
  if(form&&state.review&&state.cropping>=0&&!state.cropBusy&&option?.region){
   for(const edge of ['left','top','right','bottom'])form.querySelector('[data-qb-crop-edge="'+edge+'"]').value=option.region[edge]/10;
   updateOutline(form);void prepareCropPreview(form,state.cropping,render);
  }return;
 }
 if(action==='quiz-crop-preview'){
  const form=event.target.closest('.qb-crop-form');if(form&&state.review&&state.cropping>=0&&!state.cropBusy)void prepareCropPreview(form,state.cropping,render);return;
 }
 if(action==='quiz-crop-save'){
  const form=event.target.closest('.qb-crop-form');if(form&&state.review&&state.cropping>=0)void saveCrop(form,state.cropping,render,'enhanced');return;
 }
 if(action==='quiz-crop-save-original'){
  const form=event.target.closest('.qb-crop-form');if(form&&state.review&&state.cropping>=0)void saveCrop(form,state.cropping,render,'original');return;
 }
 if(action==='quiz-optional-visual-remove'){
  const i=Number(val);if(!state.review||!draftSources[i]?.visualHelpful||!state.questions[i])return;
  delete state.questions[i].visual;draftSources[i].visualHelpful=false;draftSources[i].redesign=null;draftSources[i].design=null;state.approved=false;render();return;
 }
 if(action==='quiz-visual-remove'){
  const i=state.cropping,src=draftSources[i],q=state.questions[i];
  if(!state.review||!src?.visualRequired||!q)return;
  delete q.visual;draftSources[i]={pageNumber:src.pageNumber,generatedPrompt:q.prompt,visualRequired:false,requiresRewrite:true};
  state.cropping=-1;state.approved=false;state.reviewedOnce=false;state.editing=i;state.error='';state.notice='Illustration removed. Make the question self-contained before approving.';render();scrollToReview('.qb-edit-form');return;
 }
 if(action==='quiz-crop-cancel'){state.cropping=-1;state.error='';render();return;}
 if(action==='quiz-use-draft'){if(state.questions.length)setCount(state.questions.length,render);return;}
 if(action==='quiz-clear-draft'){state.clearConfirm=true;render();return;}
 if(action==='quiz-clear-cancel'){state.clearConfirm=false;render();return;}
 if(action==='quiz-clear-confirm'){if(state.clearConfirm){clearDraft();state.error='';render();}return;}
 if(action==='quiz-manual-add'){
  if(state.questions.length>=state.count)return;
  state.questions.push({prompt:'',choices:['','','',''],correctIndex:0,explanation:''});draftSources.push(null);
  state.review=true;state.reviewedOnce=false;state.approved=false;state.aiDraft=true;state.cropping=-1;state.editing=state.questions.length-1;render();scrollToReview('.qb-edit-form');return;
 }
 if(action==='quiz-remove'||action==='quiz-move-up'){
  const i=Number(val);if(!state.review||state.mode==='packs'||!Number.isInteger(i)||i<0||i>=state.questions.length)return;
  if(action==='quiz-remove'){state.questions.splice(i,1);draftSources.splice(i,1);}
  else if(i>0){[state.questions[i-1],state.questions[i]]=[state.questions[i],state.questions[i-1]];[draftSources[i-1],draftSources[i]]=[draftSources[i],draftSources[i-1]];}
  state.editing=-1;state.cropping=-1;state.approved=false;state.reviewedOnce=false;render();return;
 }
 if(action==='quiz-edit'){state.cropping=-1;state.review=true;state.editing=Number(val);render();scrollToReview('.qb-edit-form');return;}
 if(action==='quiz-edit-cancel'){state.editing=-1;render();return;}
 if(action==='quiz-edit-save'){
   const form=event.target.closest('.qb-edit-form');
   const q=state.questions[state.editing];
   if(!q||!form)return;
   const entry=key=>form.querySelector('[data-qb-edit="'+key+'"]')?.value||'';
   const prompt=entry('prompt').trim(),options=[0,1,2,3].map(i=>entry('choice'+i).trim());
   if(prompt.length<12||options.some(x=>!x)||new Set(options.map(x=>x.toLowerCase())).size<4){
     state.error='Enter a clear question and four distinct answers.';render();return;
   }
   const src=draftSources[state.editing];
    if(src?.visualRequired&&(q.prompt!==prompt||JSON.stringify(q.choices)!==JSON.stringify(options)||q.correctIndex!==Number(entry('correctIndex'))||q.explanation!==entry('explanation').trim()))src.visualVerified=false;
    q.prompt=prompt;q.choices=options;q.correctIndex=Number(entry('correctIndex'));q.explanation=entry('explanation').trim();
   state.editing=-1;state.approved=false;state.aiDraft=true;state.reviewedOnce=true;state.error='';
   render();return;
 }
 if(action==='quiz-approve'){state.approved=state.reviewedOnce&&validQuestions()&&state.cropping<0&&state.editing<0&&!state.cropBusy;state.error=state.approved?'':'Review and correct the questions before approving.';render();return;}
 if(action==='quiz-launch'){
   try{payload();state.error='';window.AttendigoQuickPlayLiveStaging?.handle('live-start',stage,render);}
   catch(e){state.error=e.message;render();}
   return;
 }
 if(['quiz-start','quiz-reveal','quiz-next','quiz-finish'].includes(action)){
   const cmd={'quiz-start':'start','quiz-reveal':'reveal','quiz-next':'next','quiz-finish':'finish'}[action];
   void window.AttendigoQuickPlayLiveStaging?.control(cmd,stage,render);
 }
}
function enter(render){redraw=render;void getPacks();}
window.setInterval(()=>{
 const retry=document.querySelector('dialog.qp-dialog[open] [data-qb-retry-until]');if(retry)retry.textContent=Math.max(0,Math.ceil((Number(retry.dataset.qbRetryUntil)-Date.now())/1000))+'s';
 const clock=document.querySelector('dialog.qp-dialog[open] [data-qb-deadline] strong');
 const target=clock?.closest('[data-qb-deadline]');
 if(!target)return;
 const secs=Math.max(0,Math.ceil((new Date(target.dataset.qbDeadline).getTime()-Date.now())/1000));
 clock.textContent=secs+'s';
 target.dataset.expired=String(secs===0);
},350);
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-qp-zoom="teacher"]');
 if(!button)return;
 const figure=button.closest('.qb-question-visual,.qb-compare-figure');
 if(figure){figure.classList.toggle('qb-visual-expanded');
  button.textContent=figure.classList.contains('qb-visual-expanded')?'⤡ Reduce':'⤢ Enlarge';}
});
window.AttendigoQuizBattleStaging={enter,board,input,change,handle,payload,resetPrivateFile,resetPrivate,ready:()=>state.approved&&validQuestions()&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0,getPrep:()=>state,cancelGeneration};
})();
