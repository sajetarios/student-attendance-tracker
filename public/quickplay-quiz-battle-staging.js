/* Quiz Battle for AttendiGo staging: ready-made packs, teacher review, and animated battle board. */
(function(){
'use strict';
if(window.AttendigoQuizBattleStaging)return;
const stylesheet=document.createElement('link');stylesheet.rel='stylesheet';stylesheet.href='/quickplay-quiz-battle-staging.css?v=7';document.head.append(stylesheet);
const BASE='/api/teacher/quickplay/quiz';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const choices=['A','B','C','D'];
const state={
 packs:[],loaded:false,loading:false,generating:false,error:'',mode:'packs',selected:'',
 count:3,durationSeconds:20,topic:'',questions:[],aiEnabled:false,visualEnabled:false,
 pdfFile:null,pdfName:'',pdfConsent:false,maxPdfBytes:3*1024*1024,
 pdfLoading:false,pdfDocument:null,pdfPageCount:0,pdfCurrentPage:1,pdfPagePreview:null,pdfSelectedPages:[],
 approved:true,aiDraft:false,review:false,reviewedOnce:false,editing:-1,cropping:-1,cropBusy:false,clearConfirm:false
};
const clone=x=>JSON.parse(JSON.stringify(x));
let draftSources=[];
function clearDraft(){state.clearConfirm=false;state.questions=[];draftSources=[];state.approved=false;state.reviewedOnce=false;state.editing=-1;state.cropping=-1;}
const batchSize=max=>Math.min(max,Math.max(0,state.count-state.questions.length));
const key=q=>q.prompt.trim().toLowerCase().replace(/\s+/g,' ');
function appendDraft(questions,sources=[]){
 const seen=new Set(state.questions.map(key));let added=0;
 for(let i=0;i<questions.length&&state.questions.length<state.count;i++){
  const q=questions[i];if(!q?.prompt||seen.has(key(q)))continue;
  seen.add(key(q));state.questions.push(q);draftSources.push(sources[i]||null);added++;
 }
 state.aiDraft=true;state.approved=false;state.reviewedOnce=false;state.editing=-1;state.cropping=-1;
 if(added<questions.length)state.error='Duplicate questions skipped. Generate another batch or add questions manually.';
 if(state.questions.length<state.count&&!state.error)state.error='Draft saved: '+state.questions.length+' / '+state.count+'. Generate the next batch or add questions manually.';
}
function makeVisual(dataUrl,alt){return {mime:'image/jpeg',dataUrl,alt};}
async function prepareVisualDraft(data,pages){
 const engine=window.AttendigoVisualPdfStaging,byPage=new Map(pages.map(p=>[p.pageNumber,p.imageData]));
 const questions=[],sources=[];
 for(const raw of data.questions){
  const imageData=byPage.get(raw.sourcePage);if(!imageData)throw Error('Question source page is invalid.');
  const {crop,design,sourcePage,visual,...q}=raw;
  const src={pageNumber:sourcePage,imageData,generatedPrompt:q.prompt,crop:engine.normalizeCrop(crop),design:engine.normalizeDesign(design),original:null,redesign:null};
  if(src.crop)try{src.original=makeVisual(await engine.cropImage(imageData,src.crop),'Original lesson illustration');}catch{src.crop=null;}
  if(src.design)try{const rendered=engine.renderDesign(src.design);if(rendered)src.redesign=makeVisual(rendered,'AttendiGo redesigned lesson illustration');}catch{}
  if(src.redesign||src.original)q.visual=src.redesign||src.original;
  questions.push(q);sources.push(src);
 }
 return {questions,sources};
}


const math=v=>window.AttendigoQuizMath?.format?.(v)||esc(v);
const safeVisual=v=>v?.mime==='image/jpeg'&&typeof v.dataUrl==='string'&&
 /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v.dataUrl)&&v.dataUrl.length<230000;
function visualImage(v,student=false){
 if(!safeVisual(v))return '';
 return '<figure class="qb-question-visual'+(student?' qb-student-visual':'')+'">'+
  '<img loading="lazy" alt="'+esc(v.alt||'Source lesson illustration')+'" src="'+esc(v.dataUrl)+'">'+
  '<figcaption><span>'+esc(v.alt||'Lesson illustration')+'</span>'+
  '<button type="button" data-qp-zoom="'+(student?'student':'teacher')+'" aria-label="Expand or reduce lesson illustration">⤢ Enlarge</button></figcaption></figure>';
}
function clearPdfDocument(){
 const old=state.pdfDocument;
 state.pdfDocument=null;state.pdfPageCount=0;state.pdfCurrentPage=1;
 state.pdfPagePreview=null;state.pdfSelectedPages=[];state.pdfLoading=false;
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
  state.pdfDocument=doc;state.pdfPageCount=doc.pageCount;state.pdfSelectedPages=[1];
  state.pdfPagePreview=await doc.getPage(1);
  if(n!==pdfSequence||state.pdfFile!==file)return;
 }catch(e){
  if(n!==pdfSequence)return;
  state.error=e.message||'Could not preview this lesson PDF.';
  state.pdfSelectedPages=[];
 }finally{if(n===pdfSequence){state.pdfLoading=false;render();}}
}
async function selectPdfPage(n,render){
 if(state.pdfLoading||!state.pdfDocument||n<1||n>state.pdfPageCount)return;
 state.pdfLoading=true;state.error='';render();
 try{state.pdfPagePreview=await state.pdfDocument.getPage(n);state.pdfCurrentPage=n;}
 catch(e){state.error=e.message||'Could not display this PDF page.';}
 finally{state.pdfLoading=false;render();}
}
async function generateVisualPdf(){
 if(state.generating||state.pdfLoading||state.cropBusy||batchSize(5)===0)return;
 if(!state.pdfDocument||!state.pdfSelectedPages.length){state.error='Select at least one lesson page.';redraw();return;}
 if(!state.pdfConsent){state.error='Confirm your selected pages contain no confidential or student information.';redraw();return;}
 state.generating=true;state.error='';redraw();
 try{
  const pages=await Promise.all([...state.pdfSelectedPages].sort((a,b)=>a-b)
    .map(n=>state.pdfDocument.getPage(n)));
  const response=await fetch(BASE+'/visual-from-pdf',{
   method:'POST',credentials:'same-origin',cache:'no-store',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({pages,count:batchSize(5),teacherConsent:true,cropVersion:1,priorPrompts:draftSources.filter(src=>src?.generatedPrompt).map(src=>src.generatedPrompt)})
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||'Cloudflare visual quiz generation failed.');
  if(data.source!=='cloudflare-visual-pdf'||!Array.isArray(data.questions))throw Error('Invalid visual draft. Nothing was launched.');
  const draft=await prepareVisualDraft(data,pages);
  appendDraft(draft.questions,draft.sources);
 }catch(e){state.error=(e.message||'Visual question generation was unavailable.')+(state.questions.length?' Existing draft retained.':'');}
 finally{state.generating=false;redraw();}
}

let redraw=()=>{};
async function getPacks(){
 if(state.loaded||state.loading)return;
 state.loading=true;state.error='';redraw();
 try{
  const res=await fetch(BASE+'/packs',{credentials:'same-origin',cache:'no-store'});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw Error(data.error||'Could not load starter questions.');
  state.packs=Array.isArray(data.packs)?data.packs:[];
  state.aiEnabled=!!data.aiEnabled;
  state.visualEnabled=!!data.visualEnabled;
  if(Number.isSafeInteger(data.maxPdfBytes)&&data.maxPdfBytes>0)state.maxPdfBytes=data.maxPdfBytes;
  state.loaded=true;
  if(state.packs.length&&!state.selected)choosePack(state.packs[0].id,false);
 }catch(e){state.error=e.message;}
 finally{state.loading=false;redraw();}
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
 if(state.questions.some((q,i)=>draftSources[i]&&!safeVisual(q.visual)))return false;
 return state.questions.every(q=>q.prompt?.trim().length>=12&&q.prompt.length<=240&&
  Array.isArray(q.choices)&&q.choices.length===4&&q.choices.every(c=>c?.trim().length>0&&c.length<=110)&&
  new Set(q.choices.map(x=>x.trim().toLowerCase())).size===4&&
  Number.isInteger(q.correctIndex)&&q.correctIndex>=0&&q.correctIndex<4);
}
function payload(){
 if(state.generating||state.cropBusy||state.cropping>=0||state.editing>=0||!state.approved||!validQuestions())throw Error('Finish the draft and review all questions and illustrations first.');
 return {questions:clone(state.questions),durationSeconds:state.durationSeconds};
}
function installGenerated(data){
 if(!Array.isArray(data.questions)||!data.questions.length)throw Error('No questions returned.');
 appendDraft(clone(data.questions));
}
async function generate(){
 if(state.generating||batchSize(10)===0)return;
 const topic=state.topic.trim();
 if(!state.aiEnabled){state.error='AI generation needs the school administrator to configure the staging API key.';redraw();return;}
 if(topic.length<3||topic.length>100){state.error='Enter a lesson topic of 3–100 characters.';redraw();return;}
 state.error='';state.generating=true;redraw();
 try{
  const res=await fetch(BASE+'/generate',{method:'POST',credentials:'same-origin',cache:'no-store',
   headers:{'Content-Type':'application/json'},body:JSON.stringify({topic,count:batchSize(10)})});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw Error(data.error||'Generation was unavailable.');
  installGenerated(data);
 }catch(e){state.error=e.message+(state.questions.length?' Existing draft retained.':'');}
 finally{state.generating=false;redraw();}
}
async function generatePdf(){
 if(state.visualEnabled)return generateVisualPdf();
 if(state.generating||batchSize(10)===0)return;
 const file=state.pdfFile;
 if(!state.aiEnabled){state.error='The AI key must be configured on staging before generating from PDF.';redraw();return;}
 if(!file){state.error='Select a PDF file first.';redraw();return;}
 if(!state.pdfConsent){state.error='Confirm the PDF contains lesson material and no student personal records.';redraw();return;}
 if(file.size>state.maxPdfBytes||file.size<90||!file.name.toLowerCase().endsWith('.pdf')){
  state.error='Select a valid PDF smaller than 3 MB.';redraw();return;
 }
 state.error='';state.generating=true;redraw();
 try{
  const pdfBase64=await new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onerror=()=>reject(new Error('This PDF could not be read. Select the file again.'));
   reader.onload=()=>{
    const result=String(reader.result||'');
    const match=/^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(result);
    if(!match)reject(new Error('Please choose a valid PDF document.'));
    else resolve(match[1]);
   };
   reader.readAsDataURL(file);
  });
  const response=await fetch(BASE+'/from-pdf',{method:'POST',credentials:'same-origin',cache:'no-store',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({filename:file.name,pdfBase64,count:batchSize(10)})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||'PDF question generation was unavailable.');
  installGenerated(data);
 }catch(e){state.error=e.message+(state.questions.length?' Existing draft retained.':'');}
 finally{state.generating=false;redraw();}
}
function change(event,render){
 redraw=render;
 const el=event.target;
 if(el.matches('[data-qb-count]')){setCount(Number(el.value),render);return;}
 if(el.matches('[data-qb-pdf-file]')){
  if(state.generating||state.cropBusy)return;
  const file=el.files?.[0]||null;
  state.pdfFile=null;state.pdfName='';state.pdfConsent=false;state.error='';
  if(file){
   if(file.size>state.maxPdfBytes||file.size<90||!file.name.toLowerCase().endsWith('.pdf')){
    state.error='Choose a .pdf file smaller than 3 MB.';
   }else{
    state.pdfFile=file;state.pdfName=file.name;
   }
  }
  if(state.visualEnabled&&state.pdfFile)void preparePdf(state.pdfFile,render);
  else{++pdfSequence;clearPdfDocument();render();}
 }
 if(el.matches('[data-qb-pdf-consent]')){state.pdfConsent=el.checked;render();}
}
function resetPrivateFile(){
 ++pdfSequence;clearPdfDocument();
 state.pdfFile=null;state.pdfName='';state.pdfConsent=false;
}

function starterBoard(){
 const packs=state.packs;
 const menu='<div class="qb-mode-switch qb-three-ways" role="group" aria-label="Choose how to create quiz questions">'+
   '<button type="button" data-qp="quiz-mode" data-value="packs" aria-pressed="'+(state.mode==='packs')+'">📚 Ready Questions</button>'+
   '<button type="button" data-qp="quiz-mode" data-value="ai" aria-pressed="'+(state.mode==='ai')+'">✨ AI by Topic</button>'+
   '<button type="button" data-qp="quiz-mode" data-value="pdf" aria-pressed="'+(state.mode==='pdf')+'">📄 AI from PDF</button></div>';
 const aiConfig=state.aiEnabled?'':'<p class="qb-ai-unavailable" role="status"><strong>AI setup required</strong> · Topic AI needs OpenAI credits and may incur charges. Visual PDF uses Cloudflare separately.</p>';
 const settings='<div class="qb-setup-options"><div><span>Questions</span><div class="qb-segments">'+(state.mode==='packs'?[1,3,5]:[5,10,15,20,30,50,100]).map(n=>
  '<button type="button" data-qp="quiz-count" data-value="'+n+'" aria-pressed="'+(state.count===n)+'">'+n+'</button>').join('')+'</div>'+(state.mode!=='packs'?'<label class="qb-label">Custom count (1–100)<input class="qp-input" type="number" min="1" max="100" step="1" value="'+state.count+'" data-qb-count></label>':'')+'</div>'+
  '<div><span>Time / question</span><div class="qb-segments">'+[15,20,30,45,60,90,120].map(n=>
  '<button type="button" data-qp="quiz-duration" data-value="'+n+'" aria-pressed="'+(state.durationSeconds===n)+'">'+n+'s</button>').join('')+'</div></div></div>';
 const library='<div class="qb-pack-grid">'+packs.map(p=>
  '<button type="button" class="qb-pack" data-qp="quiz-pack" data-value="'+esc(p.id)+'" aria-pressed="'+(state.selected===p.id&&state.mode==='packs')+'">'+
   '<span>📘 '+esc(p.subject)+'</span><strong>'+esc(p.title)+'</strong><small>5 ready-to-play questions</small></button>').join('')+'</div>';
 const ai='<div class="qb-topic-box"><div class="qb-create-heading"><span>✨</span><div><strong>AI Question Maker</strong><small>Type only the lesson topic. AttendiGo drafts the questions.</small></div></div>'+
  '<label for="qb-topic-input">Lesson topic</label>'+
  '<input id="qb-topic-input" class="qp-input" maxlength="100" autocomplete="off" data-qb-topic value="'+esc(state.topic)+'" placeholder="e.g. Grade 7 — Photosynthesis">'+
  aiConfig+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-generate"'+(!state.aiEnabled||state.generating||!batchSize(10)?' disabled':'')+'>'+
  (state.generating?'Creating quiz…':'✨ '+(state.questions.length?'Add ':'Create ')+batchSize(10)+' questions')+'</button>'+
  '<p class="qp-small">Preview, edit, and approve the questions before students can see them. No student details should be included.</p></div>';
 const visualConfig=state.visualEnabled?
  '<p class="qb-visual-status" role="status"><strong>🌱 Cloudflare Visual PDF</strong> · Free-tier test mode. Only selected page images and brief lesson text are sent. No paid fallback. Check all answer keys.</p>':
  aiConfig;
 const pagePicker=state.visualEnabled&&state.pdfFile?
  '<div class="qb-visual-picker"><div class="qb-visual-picker-heading">'+
  '<strong>Choose pages containing graphs or diagrams</strong><small>Select up to two pages. Your original PDF stays in this browser.</small></div>'+
  (state.pdfLoading?'<p class="qb-loading" role="status">Preparing local lesson preview…</p>':'')+
  (state.pdfPageCount?
    '<div class="qb-visual-nav"><button type="button" class="qp-btn" data-qp="quiz-pdf-prev"'+(state.pdfLoading||state.pdfCurrentPage<=1?' disabled':'')+'>← Previous</button>'+
    '<strong>Page '+state.pdfCurrentPage+' / '+state.pdfPageCount+'</strong>'+
    '<button type="button" class="qp-btn" data-qp="quiz-pdf-next"'+(state.pdfLoading||state.pdfCurrentPage>=state.pdfPageCount?' disabled':'')+'>Next →</button></div>'+
    (state.pdfPagePreview?'<div class="qb-visual-selected-preview"><img src="'+esc(state.pdfPagePreview.imageData)+'" alt="PDF page '+state.pdfCurrentPage+' local preview"></div>':'')+
    '<button type="button" class="qp-btn qb-visual-select" data-qp="quiz-pdf-select"'+(state.pdfLoading?' disabled':'')+
    ' aria-pressed="'+state.pdfSelectedPages.includes(state.pdfCurrentPage)+'">'+
    (state.pdfSelectedPages.includes(state.pdfCurrentPage)?'✓ Selected (tap to remove)':'＋ Use this page')+'</button>'+
    '<p class="qp-small">Selected: '+(state.pdfSelectedPages.length?state.pdfSelectedPages.slice().sort((a,b)=>a-b).join(', '):'No page selected')+'</p>':
    '')+'</div>':'';
 const pdf='<div class="qb-topic-box qb-pdf-maker"><div class="qb-create-heading"><span>📄</span><div>'+
  '<strong>Visual PDF Question Maker</strong><small>Turn lesson pages, graphs and diagrams into a teacher-reviewed quiz.</small></div></div>'+
  (state.pdfName?'<div class="qb-pdf-selected"><span>✓ '+esc(state.pdfName)+' · '+(state.pdfLoading?'Preparing…':'Ready for page selection')+'</span>'+
    '<button type="button" class="qp-btn qb-pdf-change" data-qp="quiz-pdf-clear">Change PDF</button></div>':
    '<label for="qb-pdf-file">Choose lesson PDF <small>(maximum 3 MB)</small></label>'+
    '<input id="qb-pdf-file" class="qb-pdf-file" type="file" accept=".pdf,application/pdf" data-qb-pdf-file aria-label="Upload a lesson PDF">'+
    '<p class="qb-pdf-hint">The PDF is previewed locally. Only selected images and short extracted text are sent for AI drafting.</p>')+
  (state.visualEnabled?pagePicker:'')+
  '<label class="qb-pdf-consent"><input type="checkbox" data-qb-pdf-consent '+(state.pdfConsent?'checked':'')+'>'+
  '<span>I confirm these pages contain only non-confidential lesson material. No student names, grades, LRNs, identifiable photos or personal records. Cloudflare will process the chosen page images.</span></label>'+
  visualConfig+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-generate-pdf"'+
   (!(state.visualEnabled||state.aiEnabled)||!state.pdfFile||!state.pdfConsent||state.generating||!batchSize(state.visualEnabled?5:10)||
     (state.visualEnabled&&(state.pdfLoading||!state.pdfDocument||!state.pdfSelectedPages.length))?' disabled':'')+'>'+
  (state.generating?'Analyzing selected pages…':state.visualEnabled?'✨ '+(state.questions.length?'Add ':'Generate ')+batchSize(5)+' visual questions':'📄 Add '+batchSize(10)+' questions from PDF')+'</button>'+
  '<p class="qp-small">AI questions are drafts. AttendiGo recommends a branded redesign where possible. Only the selected illustration is shared; review all source values, crops, and answers privately. Generate additional batches as needed (existing usage limits apply).</p></div>';
 const draftStatus=state.mode==='packs'?'':'<div class="qb-draft-status"><strong>'+state.questions.length+' / '+state.count+' questions drafted</strong><progress value="'+state.questions.length+'" max="'+state.count+'"></progress>'+
  '<div class="qp-actions"><button type="button" class="qp-btn" data-qp="quiz-manual-add"'+(state.questions.length>=state.count||state.generating?' disabled':'')+'>＋ Add question manually</button>'+
  (state.questions.length&&state.questions.length!==state.count?'<button type="button" class="qp-btn" data-qp="quiz-use-draft">Use current count</button>':'')+
  (state.questions.length?(state.clearConfirm?'<span role="status">Clear all drafted questions?</span><button type="button" class="qp-btn" data-qp="quiz-clear-confirm">Yes, clear</button><button type="button" class="qp-btn" data-qp="quiz-clear-cancel">Keep draft</button>':'<button type="button" class="qp-btn" data-qp="quiz-clear-draft">Clear draft</button>'):'')+'</div></div>';
 const reviews=state.questions.length?
  '<div class="qb-review"><div class="qb-review-head"><h3>Question preview</h3>'+
  '<button type="button" class="qp-btn" data-qp="quiz-review">'+(state.review?'Hide answer review':'🔒 Review privately')+'</button></div>'+
  '<div class="qb-preview-list">'+state.questions.map((q,i)=>
  '<div class="qb-preview-item"><span class="qb-index">'+(i+1)+'</span><div><strong>'+math(q.prompt)+'</strong>'+visualImage(q.visual)+
  (draftSources[i]&&!safeVisual(q.visual)?'<p class="qb-crop-pending">Select the original graph or a redesigned illustration before approval.</p>':'')+
  (state.review?'<p class="qb-answer-private">Answer: '+choices[q.correctIndex]+
  ' · '+math(q.choices[q.correctIndex])+'</p>':'')+'</div>'+
  (state.review?'<div class="qb-review-tools"><button type="button" class="qp-btn" data-qp="quiz-edit" data-value="'+i+'">Edit</button>'+
   (draftSources[i]?'<button type="button" class="qp-btn" data-qp="quiz-crop" data-value="'+i+'">Compare / adjust visual</button>':'')+
   (state.mode!=='packs'?'<button type="button" class="qp-btn" data-qp="quiz-remove" data-value="'+i+'">Remove</button>'+
   (i>0?'<button type="button" class="qp-btn" data-qp="quiz-move-up" data-value="'+i+'">Move up</button>':''):'')+'</div>':'')+
  '</div>').join('')+'</div>'+
  (state.editing>=0&&state.review?editForm(state.editing):'')+
  (state.cropping>=0&&state.review?cropForm(state.cropping):'')+
  (state.aiDraft?'<p class="qb-ai-review">AI draft — check every answer key and explanation before approving.</p>'+
   '<button type="button" class="qp-btn qp-btn-accent" data-qp="quiz-approve" '+(validQuestions()&&state.reviewedOnce&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0?'':'disabled')+'>'+
   (state.approved?'✓ Approved':'✓ Approve reviewed questions')+'</button>':'')+'</div>':'';
 const classReady=!!window.AttendigoClassroomToolkit?.getSelectedClass?.();
 const canLaunch=classReady&&state.approved&&validQuestions()&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0;
 const classPicker=window.AttendigoQuickPlayLiveStaging?.classSelector({game:'quiz'})||
   '<p class="qb-error">Class selection is currently unavailable.</p>';
 return '<span class="qp-playtitle">READY IN UNDER A MINUTE</span>'+
  '<div class="qp-board-heading">🏆 Build your battle</div>'+
  '<p class="qp-small">Start with trusted questions—no questionnaire to prepare. Keep answer review private if you are projecting this screen.</p>'+
  '<div class="qb-class-step">'+classPicker+'</div>'+
  menu+settings+(state.loading?'<p class="qb-loading">Loading questions…</p>':state.mode==='packs'?library:state.mode==='ai'?ai:pdf)+
  draftStatus+reviews+(state.error?'<p class="qb-error" role="status">'+esc(state.error)+'</p>':'')+
  '<div class="qp-actions qb-launch">'+
  '<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-launch"'+(!canLaunch?' disabled':'')+
  '>'+(classReady?'🚀 Launch live Quiz Battle':'Choose a class to launch')+'</button></div>';
}
function cropForm(i){
 const src=draftSources[i];if(!src)return '';
 const r=src.crop||{left:100,top:100,right:900,bottom:900};
 return '<div class="qb-edit-form qb-crop-form"><h4>Private visual review · Question '+(i+1)+'</h4>'+
  '<p class="qp-small">Compare the suggested design with the source. Check every value, axis, label and shape. Drag to crop the original; shaded content is excluded. Only the chosen image reaches students.</p>'+
  '<div class="qb-compare-grid"><div><strong>Original source (private)</strong><div class="qb-crop-source" data-qb-crop-source><img draggable="false" alt="Private PDF page" src="'+esc(src.imageData)+'"><div class="qb-crop-outline" style="left:'+r.left/10+'%;top:'+r.top/10+'%;width:'+(r.right-r.left)/10+'%;height:'+(r.bottom-r.top)/10+'%"></div></div></div>'+
  '<div><strong>AttendiGo redesigned visual</strong>'+(src.redesign?visualImage(src.redesign):'<p class="qp-small">No reliable reconstruction suggested. Select the original graph.</p>')+'</div></div>'+
  '<div class="qb-crop-fields">'+['left','top','right','bottom'].map(edge=>'<label class="qb-label">'+edge+' (%)<input class="qp-input" type="number" min="0" max="100" step="0.1" data-qb-crop-edge="'+edge+'" value="'+r[edge]/10+'"></label>').join('')+'</div>'+
  '<div class="qp-actions">'+(src.redesign?'<button type="button" class="qp-btn qp-btn-primary" data-qp="quiz-design-save">Use redesigned visual</button>':'')+
  '<button type="button" class="qp-btn" data-qp="quiz-crop-save"'+(state.cropBusy?' disabled':'')+'>Use original crop</button>'+
  '<button type="button" class="qp-btn" data-qp="quiz-crop-cancel">Cancel</button></div></div>';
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
for(const type of ['pointerup','pointercancel'])document.addEventListener(type,e=>{if(drag?.id===e.pointerId)drag=null;});
document.addEventListener('input',e=>{if(e.target.matches?.('[data-qb-crop-edge]'))updateOutline(e.target.closest('.qb-crop-form'));});
async function saveCrop(form,i,render){
 const src=draftSources[i],q=state.questions[i],region=readCrop(form);
 if(!src||!q||!region){state.error='Choose a valid region, not the entire PDF page.';render();return;}
 state.cropBusy=true;state.approved=false;state.error='';render();
 try{
  const data=await window.AttendigoVisualPdfStaging.cropImage(src.imageData,region);
  if(draftSources[i]!==src||state.questions[i]!==q)return;
  q.visual=src.original=makeVisual(data,'Original lesson illustration');src.crop=region;state.cropping=-1;state.reviewedOnce=true;
 }catch(e){state.error=e.message||'Unable to crop.';}
 finally{state.cropBusy=false;render();}
}
function setCount(n,render){
 if(state.generating||state.cropBusy)return;
 if(!Number.isInteger(n)||n<1||n>100){state.error='Choose a whole number from 1 to 100.';render();return;}
 if(state.mode==='packs'){state.count=Math.min(n,5);choosePack(state.selected,false);}
 else if(n<state.questions.length){state.error='Remove questions first, or keep the existing draft count.';render();return;}
 else {state.count=n;state.approved=false;state.error='';}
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
    '<p>'+winner+'</p></div>'+scoreMarkup(score)+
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
  scoreMarkup(live.scores);
}
function board(){
 if(liveQuiz()){draftSources=[];state.cropping=-1;resetPrivateFile();return battleBoard();}return starterBoard();
}
function input(event){
 const el=event.target;
 if(el.matches('[data-qb-topic]'))state.topic=el.value.slice(0,100);
}
function handle(action,event,stage,render){
 redraw=render;
 const val=event.target.closest('[data-qp]')?.dataset.value;
 if(state.generating||state.cropBusy)return;
 if(!['quiz-clear-draft','quiz-clear-confirm','quiz-clear-cancel'].includes(action))state.clearConfirm=false;
 if(action==='quiz-pack'){choosePack(val);return;}
 if(action==='quiz-mode'){
   if(state.generating)return;
   const next=['packs','ai','pdf'].includes(val)?val:'packs';
   if(state.mode===next)return;
   clearDraft();state.mode=next;state.review=false;state.error='';
   if(next!=='packs'){state.questions=[];state.aiDraft=false;state.approved=false;state.reviewedOnce=false;}
   if(next==='packs'&&state.selected)choosePack(state.selected,false);
   if(next!=='pdf')resetPrivateFile();
   render();return;
 }
 if(action==='quiz-count'){setCount(Number(val),render);return;}
 if(action==='quiz-duration'){state.durationSeconds=[15,20,30,45,60,90,120].includes(Number(val))?Number(val):20;render();return;}
 if(action==='quiz-generate'){void generate();return;}
 if(action==='quiz-generate-pdf'){void generatePdf();return;}
 if(action==='quiz-pdf-clear'){resetPrivateFile();state.error='';render();return;}
 if(action==='quiz-pdf-prev'){void selectPdfPage(state.pdfCurrentPage-1,render);return;}
 if(action==='quiz-pdf-next'){void selectPdfPage(state.pdfCurrentPage+1,render);return;}
 if(action==='quiz-pdf-select'){
   const n=state.pdfCurrentPage;
   if(state.pdfSelectedPages.includes(n))state.pdfSelectedPages=state.pdfSelectedPages.filter(p=>p!==n);
   else if(state.pdfSelectedPages.length>=2){state.error='Select up to two pages. Remove one before choosing another.';render();return;}
   else state.pdfSelectedPages.push(n);
   state.pdfConsent=false;state.error='';render();return;
 }
 if(action==='quiz-review'){state.review=!state.review;if(state.review)state.reviewedOnce=true;state.editing=-1;state.cropping=-1;render();return;}
 if(action==='quiz-crop'){
  const i=Number(val);if(!state.review||!draftSources[i])return;
  state.cropping=i;state.editing=-1;state.approved=false;state.error='';render();return;
 }
 if(action==='quiz-design-save'){
  const i=state.cropping,src=draftSources[i];if(!state.review||!src?.redesign)return;
  state.questions[i].visual=src.redesign;state.cropping=-1;state.approved=false;state.reviewedOnce=true;render();return;
 }
 if(action==='quiz-crop-save'){
  const form=event.target.closest('.qb-crop-form');if(form&&state.review&&state.cropping>=0)void saveCrop(form,state.cropping,render);return;
 }
 if(action==='quiz-crop-cancel'){state.cropping=-1;state.error='';render();return;}
 if(action==='quiz-use-draft'){if(state.questions.length)setCount(state.questions.length,render);return;}
 if(action==='quiz-clear-draft'){state.clearConfirm=true;render();return;}
 if(action==='quiz-clear-cancel'){state.clearConfirm=false;render();return;}
 if(action==='quiz-clear-confirm'){if(state.clearConfirm){clearDraft();state.error='';render();}return;}
 if(action==='quiz-manual-add'){
  if(state.questions.length>=state.count)return;
  state.questions.push({prompt:'',choices:['','','',''],correctIndex:0,explanation:''});draftSources.push(null);
  state.review=true;state.reviewedOnce=false;state.approved=false;state.aiDraft=true;state.cropping=-1;state.editing=state.questions.length-1;render();return;
 }
 if(action==='quiz-remove'||action==='quiz-move-up'){
  const i=Number(val);if(!state.review||state.mode==='packs'||!Number.isInteger(i)||i<0||i>=state.questions.length)return;
  if(action==='quiz-remove'){state.questions.splice(i,1);draftSources.splice(i,1);}
  else if(i>0){[state.questions[i-1],state.questions[i]]=[state.questions[i],state.questions[i-1]];[draftSources[i-1],draftSources[i]]=[draftSources[i],draftSources[i-1]];}
  state.editing=-1;state.cropping=-1;state.approved=false;state.reviewedOnce=false;render();return;
 }
 if(action==='quiz-edit'){state.cropping=-1;state.review=true;state.editing=Number(val);render();return;}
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
 const figure=button.closest('.qb-question-visual');
 if(figure){figure.classList.toggle('qb-visual-expanded');
  button.textContent=figure.classList.contains('qb-visual-expanded')?'⤡ Reduce':'⤢ Enlarge';}
});
window.AttendigoQuizBattleStaging={enter,board,input,change,handle,payload,resetPrivateFile,ready:()=>state.approved&&validQuestions()&&!state.generating&&!state.cropBusy&&state.cropping<0&&state.editing<0,getPrep:()=>state};
})();
