/* AttendiGo Visual PDF: render private lesson pages locally using bundled PDF.js.
   The original PDF stays in the teacher's browser, never submitted to Cloudflare. */
(function(){
'use strict';
if(window.AttendigoVisualPdfStaging)return;
let pdfjsPromise=null;
function loadPdfjs(){
 if(!pdfjsPromise)pdfjsPromise=import('/vendor/attendigo/pdfjs/pdf.mjs').then(lib=>{
  lib.GlobalWorkerOptions.workerSrc='/vendor/attendigo/pdfjs/pdf.worker.mjs';
  return lib;
 });
 return pdfjsPromise;
}
const MAX_FILE=25*1024*1024,MAX_PAGE_BYTES=160*1024,MAX_PAGES_IN_DOCUMENT=80;
function isJpeg(s){return /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(s);}
// Preserve line structure for conservative, fully local import of keyed quizzes.
function lessonLines(items){
 const lines=[];let line='',lastY=null;
 for(const item of items){
  if(typeof item.str!=='string')continue;
  const y=Number(item.transform?.[5]);
  if(line&&Number.isFinite(y)&&lastY!==null&&Math.abs(y-lastY)>3){lines.push(line.trim());line='';}
  line+=(line?' ':'')+item.str;
  if(Number.isFinite(y))lastY=y;
  if(item.hasEOL){if(line.trim())lines.push(line.trim());line='';lastY=null;}
 }
 if(line.trim())lines.push(line.trim());
 return lines.filter(Boolean);
}
const figureReference=/\b(?:shown|illustrated|plotted|depicted|marked|labelled|labeled|indicated)\s+(?:in|on|by)\s+(?:the|this|a|an)\s+(?:[^.!?\n]{0,80}?\b)?(?:graph|chart|diagram|figure|map|illustration|table|image|picture|drawing|photograph|photo|pattern|matrix|circuit|timeline|number line|histogram|scatterplot|plot|cross[- ]section)\b|\b(?:graph|chart|diagram|figure|map|illustration|table|image|picture|drawing|photograph|photo|pattern|matrix|circuit|timeline|number line|histogram|scatterplot|plot|cross[- ]section)\s+(?:below|above|shown|provided|displayed|pictured|on the (?:left|right))\b|\b(?:refer to|look at|study|according to|based on|using|from|in|observe|examine)\s+(?:the|this|following|above|below)\s+(?:[^.!?\n]{0,80}?\b)?(?:graph|chart|diagram|figure|map|illustration|table|image|picture|drawing|photograph|photo|pattern|matrix|circuit|timeline|number line|histogram|scatterplot|plot|cross[- ]section)\b|\b(?:which|what)\s+(?:of the following\s+)?(?:figure|shape|pattern|image|picture|diagram)\s+(?:comes|fits|completes|belongs|is missing|should come|is shown)\b/i;
function classifyPage(text,ops,OPS){
 if(!ops||typeof ops.some!=='function'||!OPS)return {kind:'visual',hasGraphics:true};
 const graphics=new Set(['constructPath','paintImageXObject','paintInlineImageXObject','paintImageMaskXObject','paintImageMaskXObjectGroup','paintImageXObjectRepeat','paintImageMaskXObjectRepeat','paintInlineImageXObjectGroup','paintSolidColorImageMask','paintFormXObjectBegin','shadingFill','stroke','fill','fillStroke'].map(k=>OPS[k]).filter(Number.isInteger));
 const hasGraphics=ops.some(n=>graphics.has(n));
 return {kind:hasGraphics||text.trim().length<80||figureReference.test(text)?'visual':'text',hasGraphics};
}
// Never infer answers. Only a complete, unambiguous A-D keyed test qualifies.
function importKeyedQuiz(pages){
 if(!Array.isArray(pages)||!pages.length||pages.some(p=>p.hasGraphics||!Array.isArray(p.lines)))return [];
 const items=[],keys=new Map();let item=null,inKey=false,invalid=false;
 function commit(){
  if(!item)return;
  if(item.prompt.length<12||item.prompt.length>240||figureReference.test(item.prompt)||item.choices.length!==4||item.choices.some(c=>!c||c.length>110)||new Set(item.choices.map(c=>c.toLowerCase())).size!==4)invalid=true;
  items.push(item);item=null;
 }
 for(const page of pages)for(const raw of page.lines){
  const line=raw.trim();
  if(!line)continue;
  if(/^(?:answer\s*key|key\s*to\s*correction|answers)\s*:?\s*$/i.test(line)){commit();inKey=true;continue;}
  if(inKey){
   const pairs=[...line.matchAll(/(?:^|[\s,;])(\d{1,3})\s*[.):-]?\s*([A-D])(?=$|[\s,;])/gi)];
   if(!pairs.length||line.replace(/(?:^|[\s,;])\d{1,3}\s*[.):-]?\s*[A-D](?=$|[\s,;])/gi,'').replace(/[\s,;]/g,'')){invalid=true;continue;}
   for(const m of pairs){const n=Number(m[1]),a='ABCD'.indexOf(m[2].toUpperCase());if(keys.has(n))invalid=true;keys.set(n,a);}
   continue;
  }
  const stem=/^(\d{1,3})[.)]\s+(.+)$/.exec(line),choice=/^([A-D])[.)]\s+(.+)$/i.exec(line);
  if(stem){commit();item={number:Number(stem[1]),prompt:stem[2].trim(),choices:[],sourcePage:page.pageNumber};continue;}
  if(choice&&item){
   if('ABCD'.indexOf(choice[1].toUpperCase())!==item.choices.length){invalid=true;continue;}
   item.choices.push(choice[2].trim());continue;
  }
  if(item){if(item.choices.length===4)invalid=true;else if(item.choices.length)item.choices[item.choices.length-1]+=' '+line;else item.prompt+=' '+line;}
 }
 commit();
 if(invalid||!inKey||!items.length||items.length>100||new Set(items.map(i=>i.number)).size!==items.length||keys.size!==items.length||new Set(items.map(i=>i.prompt.toLowerCase())).size!==items.length||items.some(i=>!keys.has(i.number)))return [];
 if(items.some(i=>/\b\d{12}\b|\b09\d{9}\b|[a-z0-9.+_-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test([i.prompt,...i.choices].join(' '))))return [];
 return items.map(({number,prompt,choices,sourcePage})=>({prompt,choices,sourcePage,correctIndex:keys.get(number),explanation:'Answer supplied by the original lesson answer key. Verify before use.',visualKind:'text'}));
}
function smartGroups(pages,mode='auto'){
 const groups=[];
 if(mode==='text'||mode==='visual'){
  const limit=mode==='text'?6:2;
  for(let i=0;i<pages.length;i+=limit)groups.push({kind:mode,pages:pages.slice(i,i+limit).map(p=>p.pageNumber)});
 }else{
  // Text groups arrive first; graphic and uncertain pages always use the visual path.
  for(const kind of ['text','visual']){
   const selected=pages.filter(p=>p.kind===kind),limit=kind==='text'?6:2;
   for(let i=0;i<selected.length;i+=limit)groups.push({kind,pages:selected.slice(i,i+limit).map(p=>p.pageNumber)});
  }
 }
 return groups;
}
async function renderPage(pdf,pageNumber,thumbnail=false){
 if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pdf.numPages)
  throw new Error('Choose a page from the uploaded lesson.');
 const page=await pdf.getPage(pageNumber);
 const canvas=document.createElement('canvas');let reduced=null;
 try{
  const viewport=page.getViewport({scale:1});
  if(viewport.width<=0||viewport.height<=0||viewport.height>6000||viewport.width>6000)
   throw new Error('That PDF page has unusual dimensions. Choose another lesson.');
  const width=thumbnail?Math.max(1,Math.min(340,Math.round(viewport.width),Math.floor(Math.sqrt(2000000*viewport.width/viewport.height)))):Math.min(900,Math.round(viewport.width*1.4));
  const scaled=page.getViewport({scale:width/viewport.width});
  canvas.width=Math.ceil(scaled.width);canvas.height=Math.ceil(scaled.height);
  if(canvas.width*canvas.height>2100000)throw new Error('The PDF page is too complex to preview.');
  const context=canvas.getContext('2d',{alpha:false,willReadFrequently:false});
  context.fillStyle='#ffffff';context.fillRect(0,0,canvas.width,canvas.height);
  await page.render({canvasContext:context,viewport:scaled,canvas,background:'#ffffff'}).promise;
  const budget=thumbnail?36*1024:MAX_PAGE_BYTES;
  // Decode PDF vectors once. Compression retries use the existing bitmap.
  for(let attempt=0;attempt<6;attempt++){
   let target=canvas;
   if(attempt){
    if(!reduced)reduced=document.createElement('canvas');
    const ratio=Math.pow(0.78,attempt);
    reduced.width=Math.min(canvas.width,Math.max(thumbnail?120:360,Math.round(canvas.width*ratio)));
    reduced.height=Math.max(1,Math.round(canvas.height*reduced.width/canvas.width));
    reduced.getContext('2d',{alpha:false}).drawImage(canvas,0,0,reduced.width,reduced.height);
    target=reduced;
   }
   const data=target.toDataURL('image/jpeg',thumbnail?0.66:attempt<3?0.76:0.64);
   if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=budget)return {pageNumber,imageData:data};
  }
  throw new Error('This PDF page has too much detail for the protected image limit. Choose a simpler page.');
 }finally{
  canvas.width=0;canvas.height=0;if(reduced){reduced.width=0;reduced.height=0;}
  page.cleanup?.();
 }
}
function withTimeout(promise,ms,message){
 if(!Number.isFinite(ms)||ms<=0||typeof setTimeout!=='function')return promise;
 let timer=null;
 return Promise.race([
  Promise.resolve(promise),
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message||'Illustration processing timed out.')),ms);})
 ]).finally(()=>{if(timer!==null&&typeof clearTimeout==='function')clearTimeout(timer);});
}
function cropKey(pageNumber,crop){
 return pageNumber+':'+crop.left+','+crop.top+','+crop.right+','+crop.bottom;
}
function encodeBoundedJpeg(canvas,qualities=[.92,.86,.78,.70]){
 let reduced=null;
 try{
  for(let attempt=0;attempt<6;attempt++){
   let target=canvas;
   if(attempt>=2){
    if(!reduced)reduced=document.createElement('canvas');
    const ratio=Math.pow(.84,attempt-1);
    reduced.width=Math.max(1,Math.round(canvas.width*ratio));
    reduced.height=Math.max(1,Math.round(canvas.height*ratio));
    const rctx=reduced.getContext('2d',{alpha:false});
    rctx.fillStyle='#ffffff';rctx.fillRect(0,0,reduced.width,reduced.height);
    rctx.drawImage(canvas,0,0,reduced.width,reduced.height);
    target=reduced;
   }
   const q=qualities[Math.min(attempt,qualities.length-1)];
   const data=target.toDataURL('image/jpeg',q);
   if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=MAX_PAGE_BYTES)return data;
  }
  return null;
 }finally{if(reduced){reduced.width=0;reduced.height=0;}}
}
// Render only the selected figure from the original local PDF at a higher native
// resolution. Keep all source geometry, text and colors; never infer chart data.
async function renderFigure(pdf,pageNumber,region,timeoutMs=5500){
 const crop=normalizeCrop(region);
 if(!crop)throw Error('Select a valid illustration region.');
 const page=await withTimeout(pdf.getPage(pageNumber),timeoutMs,'Source PDF page timed out.');
 const canvas=document.createElement('canvas');
 let reduced=null;
 try{
  const v=page.getViewport({scale:1});
  if(!Number.isFinite(v.width)||!Number.isFinite(v.height)||v.width<=0||v.height<=0||v.width>6000||v.height>6000)throw Error('Unsupported PDF dimensions.');
  const w=v.width*(crop.right-crop.left)/1000,h=v.height*(crop.bottom-crop.top)/1000;
  if(w<3||h<3)throw Error('Illustration region is too small.');
  const scale=Math.min(4,1550/Math.max(w,h),Math.sqrt(1600000/(w*h)));
  const viewport=page.getViewport({scale});
  const x=Math.floor(viewport.width*crop.left/1000),y=Math.floor(viewport.height*crop.top/1000);
  canvas.width=Math.ceil(viewport.width*crop.right/1000)-x;canvas.height=Math.ceil(viewport.height*crop.bottom/1000)-y;
  if(canvas.width<12||canvas.height<12||canvas.width*canvas.height>1700000)throw Error('Unsupported illustration size.');
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  await withTimeout(page.render({canvasContext:ctx,viewport,transform:[1,0,0,1,-x,-y],canvas,background:'#ffffff'}).promise,timeoutMs,'Native PDF figure render timed out.');
  for(let attempt=0;attempt<6;attempt++){
   let target=canvas;
   if(attempt>=2){
    if(!reduced)reduced=document.createElement('canvas');
    const ratio=Math.pow(.82,attempt-1);
    reduced.width=Math.max(1,Math.round(canvas.width*ratio));reduced.height=Math.max(1,Math.round(canvas.height*ratio));
    const rctx=reduced.getContext('2d',{alpha:false});rctx.drawImage(canvas,0,0,reduced.width,reduced.height);target=reduced;
   }
   const data=target.toDataURL('image/jpeg',attempt===0?.92:attempt<4?.84:.72);
   if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=MAX_PAGE_BYTES)return data;
  }
  throw Error('Illustration exceeds protected image limit.');
 }finally{canvas.width=0;canvas.height=0;if(reduced){reduced.width=0;reduced.height=0;}page.cleanup?.();}
}
async function load(file){
 if(!file||!file.name?.toLowerCase().endsWith('.pdf')||file.size<90||file.size>MAX_FILE)
  throw new Error('Choose a lesson PDF smaller than 25 MB.');
 const lib=await loadPdfjs();
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(String.fromCharCode(...bytes.slice(0,5))!=='%PDF-')
  throw new Error('The selected file is not a valid PDF.');
 const loading=lib.getDocument({data:bytes,isEvalSupported:false,useSystemFonts:true});
 const pdf=await loading.promise;
 if(pdf.numPages<1||pdf.numPages>MAX_PAGES_IN_DOCUMENT){
  await pdf.destroy();
  throw new Error('Use a PDF containing 1 to 80 pages for this visual quiz.');
 }
 const cache=new Map(),thumbCache=new Map(),textCache=new Map(),analysisCache=new Map(),figureCache=new Map(),enhancedCache=new Map();
 let destroyed=false;
 function checkPage(pageNumber){
  if(destroyed||!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pdf.numPages)throw Error('Choose a valid lesson page.');
 }
 // In-flight promise caching prevents duplicate parsing and rasterization.
 function cachedKey(map,cacheKey,pageNumber,limit,work){
  checkPage(pageNumber);
  if(map.has(cacheKey)){const hit=map.get(cacheKey);map.delete(cacheKey);map.set(cacheKey,hit);return hit;}
  const promise=Promise.resolve().then(work);
  map.set(cacheKey,promise);
  if(map.size>limit)map.delete(map.keys().next().value);
  promise.catch(()=>{if(map.get(cacheKey)===promise)map.delete(cacheKey);});
  return promise;
 }
 function cached(map,pageNumber,limit,work){return cachedKey(map,pageNumber,pageNumber,limit,work);}
 function getExtracted(pageNumber){
  return cached(textCache,pageNumber,MAX_PAGES_IN_DOCUMENT,async()=>{
   const page=await pdf.getPage(pageNumber);
   const items=(await page.getTextContent({includeMarkedContent:false})).items||[];
   const lines=lessonLines(items),full=lines.join(' ').replace(/\s+/g,' ').trim();
   if(destroyed)throw Error('Select a PDF again.');
   return {pageNumber,text:full.slice(0,2600),lines:lines.join('\n').slice(0,24000).split('\n'),full};
  });
 }
 function getAnalysis(pageNumber){
  return cached(analysisCache,pageNumber,MAX_PAGES_IN_DOCUMENT,async()=>{
   const {full,...value}=await getExtracted(pageNumber);
   if(full.length<80||figureReference.test(full))return {...value,kind:'visual',hasGraphics:true};
   const page=await pdf.getPage(pageNumber);
   let ops;try{ops=(await page.getOperatorList()).fnArray;}catch{}
   if(destroyed)throw Error('Select a PDF again.');
   const classified=classifyPage(full,ops,lib.OPS);
   if(full.length>2600)classified.kind='visual';
   return {...value,...classified};
  });
 }
 async function getText(pageNumber){
  const value=await getExtracted(pageNumber);return {pageNumber,text:value.text};
 }
 function getPage(pageNumber){
  return cached(cache,pageNumber,24,async()=>{
   const [image,text]=await Promise.all([renderPage(pdf,pageNumber),getText(pageNumber)]);
   if(destroyed)throw Error('Select a PDF again.');
   return {...image,text:text.text};
  });
 }
 function getThumbnail(pageNumber){
  return cached(thumbCache,pageNumber,40,async()=>{
   const value=await renderPage(pdf,pageNumber,true);
   if(destroyed)throw Error('Select a PDF again.');
   return value;
  });
 }
 async function getFigure(pageNumber,region,timeoutMs=5500){
  checkPage(pageNumber);
  const crop=normalizeCrop(region);
  if(!crop)throw Error('Select a valid illustration region.');
  return cachedKey(figureCache,cropKey(pageNumber,crop),pageNumber,40,async()=>{
   const data=await renderFigure(pdf,pageNumber,crop,timeoutMs);
   if(destroyed)throw Error('Select a PDF again.');
   return data;
  });
 }
 async function getEnhancedFigure(pageNumber,region,options={}){
  checkPage(pageNumber);
  const crop=normalizeCrop(region);
  if(!crop)return {enhanced:null,original:null,tier:3,status:'needs-review',highResolution:false,improvements:[],fallbackReason:'missing-region'};
  const role=options.visualRole==='decorative'?'decorative':'essential';
  const title=typeof options.figureTitle==='string'?options.figureTitle.trim().slice(0,56):'';
  const key=cropKey(pageNumber,crop)+'|'+role+'|'+title;
  return cachedKey(enhancedCache,key,pageNumber,40,async()=>{
   const result=await enhanceSourceVisual({doc:{getFigure},imageData:options.imageData,pageNumber,region:crop,visualRole:role,figureTitle:title,timeoutMs:options.timeoutMs});
   if(destroyed)throw Error('Select a PDF again.');
   return result;
  });
 }
 return {pageCount:pdf.numPages,getPage,getThumbnail,getText,getAnalysis,getFigure,getEnhancedFigure,destroy:async()=>{
  destroyed=true;cache.clear();thumbCache.clear();textCache.clear();analysisCache.clear();figureCache.clear();enhancedCache.clear();await pdf.destroy();
 }};
}
function normalizeCrop(crop){
 if(!crop||typeof crop!=='object'||Array.isArray(crop))return null;
 const {left,top,right,bottom}=crop;
 if(![left,top,right,bottom].every(n=>Number.isInteger(n)&&n>=0&&n<=1000))return null;
 if(right-left<30||bottom-top<30||(right-left)*(bottom-top)>920000)return null;
 return {left,top,right,bottom};
}
function normalizeDesign(d){
 if(!d||typeof d!=='object'||Array.isArray(d))return null;
 const str=(x,n=40)=>typeof x==='string'&&x.trim().length<=n&&!/[<>\u0000-\u001f]/.test(x)?x.trim():'';
 const num=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1e6;
 const title=str(d.title,72);
 if(['bar','line','pie'].includes(d.kind)){
  if(['series','datasets','legend','stacked','secondaryAxis','y2Axis'].some(k=>Object.prototype.hasOwnProperty.call(d,k)))return null;
  if(!Array.isArray(d.values)||d.values.length<2||d.values.length>12)return null;
  const values=d.values.map(p=>({label:str(p?.label,24),value:p?.value}));
  if(values.some(p=>!p.label||!num(p.value))||new Set(values.map(p=>p.label)).size!==values.length)return null;
  if(d.kind==='pie'&&(values.some(p=>p.value<0)||!values.some(p=>p.value>0)))return null;
  const unit=str(d.unit,24);
  return {kind:d.kind,title,unit,values};
 }
 if(d.kind==='coordinate'||d.kind==='geometry'){
  const {xMin,xMax,yMin,yMax,xStep,yStep}=d;
  if(![xMin,xMax,yMin,yMax,xStep,yStep].every(num)||xMin>=xMax||yMin>=yMax||xStep<=0||yStep<=0||
     (xMax-xMin)/xStep>20||(yMax-yMin)/yStep>20||!Array.isArray(d.points)||d.points.length<2||d.points.length>32)return null;
  const points=d.points.map(p=>({x:p?.x,y:p?.y,label:str(p?.label,16)}));
  if(points.some(p=>!num(p.x)||!num(p.y)||p.x<xMin||p.x>xMax||p.y<yMin||p.y>yMax))return null;
  return {kind:d.kind,title,xMin,xMax,yMin,yMax,xStep,yStep,points,connect:d.connect===true,closed:d.kind==='geometry'&&d.closed===true,xLabel:str(d.xLabel,24)||'x',yLabel:str(d.yLabel,24)||'y'};
 }
 if(d.kind==='process'&&Array.isArray(d.steps)&&d.steps.length>=2&&d.steps.length<=5){
  const steps=d.steps.map(x=>str(x,45));if(steps.every(Boolean))return {kind:'process',title,steps};
 }
 return null;
}
// Confidence gate for Tier 2 structured branded redraws: reject cluttered or
// degenerate specs rather than rendering an unclear visual.
function evaluateDesignConfidence(raw){
 const d=normalizeDesign(raw);
 if(!d)return {ok:false,confidence:0,reason:'invalid-design',design:null};
 if(d.kind==='bar'||d.kind==='line'){
  if(d.values.length>10)return {ok:false,confidence:0.3,reason:'too-many-categories',design:null};
  const vals=d.values.map(p=>p.value),span=Math.max(...vals)-Math.min(...vals);
  if(span===0&&vals[0]===0)return {ok:false,confidence:0.2,reason:'empty-series',design:null};
  return {ok:true,confidence:0.92,reason:'clear-chart',design:d};
 }
 if(d.kind==='pie'){
  if(d.values.length>8)return {ok:false,confidence:0.35,reason:'too-many-slices',design:null};
  const total=d.values.reduce((n,p)=>n+p.value,0);
  if(total<=0)return {ok:false,confidence:0,reason:'invalid-total',design:null};
  return {ok:true,confidence:0.9,reason:'clear-pie',design:d};
 }
 if(d.kind==='coordinate'||d.kind==='geometry'){
  const gx=(d.xMax-d.xMin)/d.xStep,gy=(d.yMax-d.yMin)/d.yStep;
  if(gx>16||gy>16)return {ok:false,confidence:0.4,reason:'dense-grid',design:null};
  const distinct=new Set(d.points.map(p=>p.x+','+p.y)).size;
  if(distinct<2)return {ok:false,confidence:0.2,reason:'insufficient-points',design:null};
  return {ok:true,confidence:0.93,reason:'clear-coordinate',design:d};
 }
 if(d.kind==='process'){
  if(new Set(d.steps.map(s=>s.toLowerCase())).size!==d.steps.length)return {ok:false,confidence:0.3,reason:'duplicate-steps',design:null};
  return {ok:true,confidence:0.94,reason:'clear-process',design:d};
 }
 return {ok:false,confidence:0,reason:'unsupported',design:null};
}
function resolveBrandPalette(){
 let raw='';
 try{
  if(typeof getComputedStyle==='function'&&document?.documentElement){
   raw=getComputedStyle(document.documentElement).getPropertyValue('--ap-primary').trim();
  }
 }catch{}
 const hex=/^#[0-9a-f]{6}$/i.test(raw)?raw:'#166863';
 const linear=n=>{const s=n/255;return s<=.04045?s/12.92:Math.pow((s+.055)/1.055,2.4);};
 const rgb=[1,3,5].map(i=>linear(parseInt(hex.slice(i,i+2),16)));
 const primary=1.05/(.05+.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2])>=3?hex:'#166863';
 const teal='#16816c',amber='#d97d3a',navy='#173850';
 return {
  primary,teal,amber,ink:navy,muted:'#526d7f',surface:'#ffffff',
  frameBg:'#eef4f8',cardBorder:'#cfe0eb',grid:'#dce8f0',softTint:'#eaf4f3',
  palette:[primary,teal,amber,'#6d52ab','#3b84bd','#ad546c','#2c6f91','#b2762b']
 };
}
function roundedRectPath(ctx,x,y,w,h,r){
 const rad=Math.max(0,Math.min(r,w/2,h/2));
 if(typeof ctx.quadraticCurveTo!=='function'||typeof ctx.beginPath!=='function'){
  ctx.rect?.(x,y,w,h);return;
 }
 ctx.beginPath();
 ctx.moveTo(x+rad,y);
 ctx.lineTo(x+w-rad,y);
 ctx.quadraticCurveTo(x+w,y,x+w,y+rad);
 ctx.lineTo(x+w,y+h-rad);
 ctx.quadraticCurveTo(x+w,y+h,x+w-rad,y+h);
 ctx.lineTo(x+rad,y+h);
 ctx.quadraticCurveTo(x,y+h,x,y+h-rad);
 ctx.lineTo(x,y+rad);
 ctx.quadraticCurveTo(x,y,x+rad,y);
 ctx.closePath();
}
function fillRoundedRect(ctx,x,y,w,h,r,fill,stroke,lineWidth=1){
 if(typeof ctx.quadraticCurveTo==='function'&&typeof ctx.beginPath==='function'){
  roundedRectPath(ctx,x,y,w,h,r);
  if(fill){ctx.fillStyle=fill;ctx.fill();}
  if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=lineWidth;ctx.stroke();}
 }else{
  if(fill){ctx.fillStyle=fill;ctx.fillRect(x,y,w,h);}
  if(stroke&&typeof ctx.strokeRect==='function'){ctx.strokeStyle=stroke;ctx.lineWidth=lineWidth;ctx.strokeRect(x,y,w,h);}
 }
}
async function cropImage(imageData,region,timeoutMs=4000){
 const crop=normalizeCrop(region);
 if(!crop||!isJpeg(imageData)||Math.ceil((imageData.length-23)*3/4)>MAX_PAGE_BYTES)throw Error('Select a valid illustration region.');
 const img=new Image();
 await withTimeout(new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('Cannot open source image.'));img.src=imageData;}),timeoutMs,'Source image load timed out.');
 const w=img.naturalWidth,h=img.naturalHeight;
 if(!w||!h||w*h>2100000)throw Error('Unsupported source dimensions.');
 const x=Math.floor(w*crop.left/1000),y=Math.floor(h*crop.top/1000);
 const sw=Math.ceil(w*crop.right/1000)-x,sh=Math.ceil(h*crop.bottom/1000)-y;
 if(sw<12||sh<12)throw Error('Crop is too small to read.');
 const canvas=document.createElement('canvas');
 try{
  for(let attempt=0;attempt<6;attempt++){
   const scale=Math.pow(0.82,attempt);
   canvas.width=Math.max(1,Math.round(sw*scale));canvas.height=Math.max(1,Math.round(sh*scale));
   const ctx=canvas.getContext('2d',{alpha:false});
   ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.drawImage(img,x,y,sw,sh,0,0,canvas.width,canvas.height);
   const data=canvas.toDataURL('image/jpeg',attempt<3?0.87:0.72);
   if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=MAX_PAGE_BYTES)return data;
  }
  throw Error('Cropped illustration exceeds image limit.');
 }finally{canvas.width=0;canvas.height=0;}
}
// Conservative whitespace margin cleanup: trims only excess uniform light paper
// around the figure while keeping protective padding so labels/axes never clip.
function trimUniformMargins(canvas){
 const w=canvas.width,h=canvas.height;
 if(w<48||h<48)return {canvas,trimmed:false,ownsCanvas:false};
 let ctx,imgData;
 try{
  ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  if(typeof ctx?.getImageData!=='function')return {canvas,trimmed:false,ownsCanvas:false};
  imgData=ctx.getImageData(0,0,w,h);
 }catch{return {canvas,trimmed:false,ownsCanvas:false};}
 const d=imgData.data;
 // Estimate edge paper tone from the outer border ring.
 let rSum=0,gSum=0,bSum=0,samples=0;
 const step=Math.max(1,Math.floor(Math.min(w,h)/80));
 for(let x=0;x<w;x+=step){
  for(const y of [0,h-1]){const i=(y*w+x)*4;rSum+=d[i];gSum+=d[i+1];bSum+=d[i+2];samples++;}
 }
 for(let y=0;y<h;y+=step){
  for(const x of [0,w-1]){const i=(y*w+x)*4;rSum+=d[i];gSum+=d[i+1];bSum+=d[i+2];samples++;}
 }
 if(!samples)return {canvas,trimmed:false,ownsCanvas:false};
 const bgR=rSum/samples,bgG=gSum/samples,bgB=bSum/samples;
 const bgLuma=0.299*bgR+0.587*bgG+0.114*bgB;
 const chromaSpread=Math.max(bgR,bgG,bgB)-Math.min(bgR,bgG,bgB);
 // Only trim uniform light-paper margins (never dark photos or colored cards).
 if(bgLuma<208||chromaSpread>34)return {canvas,trimmed:false,ownsCanvas:false};
 const tol=18;
 const isContent=(x,y)=>{
  const i=(y*w+x)*4;
  return Math.abs(d[i]-bgR)>tol||Math.abs(d[i+1]-bgG)>tol||Math.abs(d[i+2]-bgB)>tol;
 };
 let minX=w,minY=h,maxX=-1,maxY=-1;
 const scan=w*h>450000?2:1;
 for(let y=0;y<h;y+=scan){
  for(let x=0;x<w;x+=scan){
   if(isContent(x,y)){
    if(x<minX)minX=x;if(x>maxX)maxX=x;
    if(y<minY)minY=y;if(y>maxY)maxY=y;
   }
  }
 }
 if(maxX<=minX||maxY<=minY)return {canvas,trimmed:false,ownsCanvas:false};
 const pad=Math.max(10,Math.round(Math.min(w,h)*0.025));
 const tx=Math.max(0,minX-pad),ty=Math.max(0,minY-pad);
 const tw=Math.min(w-tx,maxX-minX+1+pad*2),th=Math.min(h-ty,maxY-minY+1+pad*2);
 // Guard against over-cropping sparse diagrams or doing negligible work.
 if(tw<w*0.45||th<h*0.45||(tw>=w*0.97&&th>=h*0.97))return {canvas,trimmed:false,ownsCanvas:false};
 const out=document.createElement('canvas');
 out.width=tw;out.height=th;
 const octx=out.getContext('2d',{alpha:false});
 octx.fillStyle='#ffffff';octx.fillRect(0,0,tw,th);
 octx.drawImage(canvas,tx,ty,tw,th,0,0,tw,th);
 return {canvas:out,trimmed:true,ownsCanvas:true};
}
// Safe contrast normalization, background whitening, and gentle clarity sharpening.
// Essential figures preserve exact color hue/saturation so legend colors stay faithful.
function cleanFigurePixels(canvas,decorative=false){
 const w=canvas.width,h=canvas.height;
 if(w<24||h<24||w*h>1700000)return {cleaned:false,sharpened:false};
 let ctx,imgData;
 try{
  ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  if(typeof ctx?.getImageData!=='function'||typeof ctx?.putImageData!=='function')return {cleaned:false,sharpened:false};
  imgData=ctx.getImageData(0,0,w,h);
 }catch{return {cleaned:false,sharpened:false};}
 const d=imgData.data,total=w*h;
 const hist=new Uint32Array(256);
 const stride=total>260000?2:1;
 let counted=0;
 for(let p=0;p<total;p+=stride){
  const i=p*4;
  const luma=(77*d[i]+150*d[i+1]+29*d[i+2])>>8;
  hist[luma]++;counted++;
 }
 const p2Target=Math.max(1,Math.floor(counted*0.02));
 const p98Target=Math.max(1,Math.floor(counted*0.98));
 let acc=0,p2=0,p98=255;
 for(let v=0;v<256;v++){
  acc+=hist[v];
  if(acc>=p2Target&&p2===0)p2=v;
  if(acc>=p98Target){p98=v;break;}
 }
 let cleaned=false;
 const needsPaperWhiten=p98>175&&p98<(decorative?252:248);
 const needsInkBoost=p2>22&&p2<115;
 if(needsPaperWhiten||needsInkBoost){
  const lo=needsInkBoost?Math.min(decorative?58:42,Math.round(p2*(decorative?0.8:0.65))):0;
  const hi=needsPaperWhiten?Math.max(decorative?208:218,p98):255;
  const span=Math.max(64,hi-lo),scale=255/span;
  const satBoost=decorative?1.08:1;
  for(let i=0;i<d.length;i+=4){
   let r=(d[i]-lo)*scale,g=(d[i+1]-lo)*scale,b=(d[i+2]-lo)*scale;
   if(satBoost>1){
    const l=0.299*r+0.587*g+0.114*b;
    r=l+(r-l)*satBoost;g=l+(g-l)*satBoost;b=l+(b-l)*satBoost;
   }
   d[i]=r<0?0:r>255?255:r|0;
   d[i+1]=g<0?0:g>255?255:g|0;
   d[i+2]=b<0?0:b>255?255:b|0;
  }
  cleaned=true;
 }
 // Mild thresholded luminance sharpening improves scanned axis ticks and labels
 // without adding noise to clean flat areas.
 let sharpened=false;
 if(total<=950000){
  const lum=new Uint8Array(total);
  for(let p=0;p<total;p++){const i=p*4;lum[p]=(77*d[i]+150*d[i+1]+29*d[i+2])>>8;}
  const amt=decorative?0.26:0.18,threshold=10;
  for(let y=1;y<h-1;y++){
   const row=y*w;
   for(let x=1;x<w-1;x++){
    const idx=row+x,c=lum[idx];
    const blur=(lum[idx-1]+lum[idx+1]+lum[idx-w]+lum[idx+w])>>2;
    const diff=c-blur;
    if(diff>threshold||diff<-threshold){
     const delta=Math.round(diff*amt),i=idx*4;
     const nr=d[i]+delta,ng=d[i+1]+delta,nb=d[i+2]+delta;
     d[i]=nr<0?0:nr>255?255:nr;
     d[i+1]=ng<0?0:ng>255?255:ng;
     d[i+2]=nb<0?0:nb>255?255:nb;
    }
   }
  }
  sharpened=true;
 }
 if(cleaned||sharpened)ctx.putImageData(imgData,0,0);
 return {cleaned,sharpened};
}
// Present the source figure inside a clean, modern AttendiGo classroom card
// with balanced padding, brand accent strip, crisp border and exact 1:1 aspect ratio.
function composeClassroomCard(sourceCanvas,options={}){
 const sw=sourceCanvas.width,sh=sourceCanvas.height;
 if(sw<12||sh<12)return null;
 const brand=resolveBrandPalette();
 const decorative=options.visualRole==='decorative';
 const title=typeof options.figureTitle==='string'?options.figureTitle.replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,56):'';
 // Keep generous resolution while ensuring the framed card stays compact on all screens.
 const maxContentW=1240,maxContentH=860;
 const fit=Math.min(1,maxContentW/sw,maxContentH/sh);
 const cw=Math.max(12,Math.round(sw*fit)),ch=Math.max(12,Math.round(sh*fit));
 const base=Math.max(360,Math.min(cw,ch));
 const outerPad=Math.max(14,Math.min(24,Math.round(base*0.032)));
 const innerPad=Math.max(14,Math.min(24,Math.round(base*0.032)));
 const accentH=5;
 const headerH=title?42:0;
 const cardW=cw+innerPad*2;
 const cardH=accentH+headerH+ch+innerPad*2;
 const totalW=cardW+outerPad*2,totalH=cardH+outerPad*2;
 if(totalW*totalH>1850000)return null;
 const out=document.createElement('canvas');
 out.width=totalW;out.height=totalH;
 try{
  const c=out.getContext('2d',{alpha:false});
  // Soft tinted classroom matte background.
  c.fillStyle=decorative?'#edf4f7':brand.frameBg;
  c.fillRect(0,0,totalW,totalH);
  // Subtle card elevation shadow + clean white surface.
  const cx=outerPad,cy=outerPad,rad=16;
  if(typeof c.save==='function'){
   c.save();
   c.shadowColor='rgba(19, 52, 74, 0.08)';
   c.shadowBlur=14;c.shadowOffsetX=0;c.shadowOffsetY=4;
   fillRoundedRect(c,cx,cy,cardW,cardH,rad,brand.surface,null);
   c.restore();
  }else{
   fillRoundedRect(c,cx,cy,cardW,cardH,rad,brand.surface,null);
  }
  // Crisp card border + clipped top AttendiGo brand accent bar.
  if(typeof c.save==='function'&&typeof c.clip==='function'){
   c.save();
   roundedRectPath(c,cx,cy,cardW,cardH,rad);
   c.clip();
   let barFill=brand.primary;
   if(typeof c.createLinearGradient==='function'){
    const grad=c.createLinearGradient(cx,cy,cx+cardW,cy);
    grad.addColorStop(0,brand.primary);
    grad.addColorStop(1,brand.teal);
    barFill=grad;
   }
   c.fillStyle=barFill;
   c.fillRect(cx,cy,cardW,accentH);
   if(headerH){
    c.fillStyle='#f8fbfd';
    c.fillRect(cx,cy+accentH,cardW,headerH);
    c.fillStyle=brand.cardBorder;
    c.fillRect(cx,cy+accentH+headerH-1,cardW,1);
   }
   c.restore();
  }else{
   c.fillStyle=brand.primary;
   c.fillRect(cx,cy,cardW,accentH);
  }
  fillRoundedRect(c,cx,cy,cardW,cardH,rad,null,brand.cardBorder,1.5);
  if(title&&typeof c.fillText==='function'){
   const badgeText=decorative?'ILLUSTRATION':'SOURCE FIGURE';
   const titleSize=Math.max(15,Math.min(20,Math.round(cardW*0.022)));
   c.fillStyle=brand.ink;
   c.font='700 '+titleSize+'px system-ui,-apple-system,sans-serif';
   c.textAlign='left';c.textBaseline='middle';
   c.fillText(title,cx+innerPad,cy+accentH+headerH/2,Math.max(120,cardW-innerPad*2-128));
   const pillW=112,pillH=22,px=cx+cardW-innerPad-pillW,py=cy+accentH+(headerH-pillH)/2;
   fillRoundedRect(c,px,py,pillW,pillH,11,brand.softTint,brand.cardBorder,1);
   c.fillStyle=brand.primary;
   c.font='700 10px system-ui,-apple-system,sans-serif';
   c.textAlign='center';c.textBaseline='middle';
   c.fillText(badgeText,px+pillW/2,py+pillH/2+0.5,pillW-10);
  }
  // Draw figure centered at exact aspect ratio with crisp scaling.
  if('imageSmoothingEnabled' in c)c.imageSmoothingEnabled=true;
  if('imageSmoothingQuality' in c)c.imageSmoothingQuality='high';
  const fx=cx+innerPad,fy=cy+accentH+headerH+innerPad;
  c.drawImage(sourceCanvas,0,0,sw,sh,fx,fy,cw,ch);
  return encodeBoundedJpeg(out,[.92,.86,.78,.68]);
 }finally{out.width=0;out.height=0;}
}
function smartFigureBounds(data,w,h,region){
 const valid=region&&['left','top','right','bottom'].every(k=>Number.isInteger(region[k])&&region[k]>=0&&region[k]<=1000)&&region.right-region.left>=30&&region.bottom-region.top>=30&&(region.right-region.left)*(region.bottom-region.top)<=920000;
 if(!valid||!data||!Number.isInteger(w)||!Number.isInteger(h)||w<100||h<100||w*h>2100000||data.length!==w*h*4)return null;
 const bounds={left:Math.floor(region.left*w/1000),right:Math.ceil(region.right*w/1000),top:Math.floor(region.top*h/1000),bottom:Math.ceil(region.bottom*h/1000)};
 // Integral image counts non-paper pixels. Faint but meaningful gray/color marks count as ink.
 const stride=w+1,ink=new Uint32Array(stride*(h+1));
 for(let y=0;y<h;y++){let run=0;for(let x=0;x<w;x++){const p=(y*w+x)*4,r=data[p],g=data[p+1],b=data[p+2];if(Math.min(r,g,b)<232&&(r+g+b<724||Math.max(r,g,b)-Math.min(r,g,b)>17))run++;ink[(y+1)*stride+x+1]=ink[y*stride+x+1]+run;}}
 const count=(l,t,r,b)=>ink[b*stride+r]-ink[t*stride+r]-ink[b*stride+l]+ink[t*stride+l];
 const asRegion=b=>{const r={left:Math.max(0,Math.floor(b.left*1000/w)),top:Math.max(0,Math.floor(b.top*1000/h)),right:Math.min(1000,Math.ceil(b.right*1000/w)),bottom:Math.min(1000,Math.ceil(b.bottom*1000/h))};return r.right-r.left>=30&&r.bottom-r.top>=30&&(r.right-r.left)*(r.bottom-r.top)<=920000?r:null;};
 const initial={...bounds},adjusted={...bounds},uncertain=[];
 // Examine all edges with a small perpendicular halo; stop before the next content block.
 for(const edge of ['left','right','top','bottom']){
  const vertical=edge==='left'||edge==='right',negative=edge==='left'||edge==='top',extent=vertical?w:h,other=vertical?h:w,at=adjusted[edge],step=negative?-1:1;
  const a=Math.max(0,(vertical?adjusted.top:adjusted.left)-Math.round(other*.012)),b=Math.min(other,(vertical?adjusted.bottom:adjusted.right)+Math.round(other*.012));
  const gap=Math.max(4,Math.round(extent*.009)),max=Math.max(gap,Math.round(extent*.10));
  const density=p=>p<0||p>=extent?0:vertical?count(p,a,p+1,b):count(a,p,b,p+1);
  const blank=p=>density(p)<=Math.max(1,Math.floor((b-a)*.003));
  // If the edge is already in whitespace, leave it alone. Otherwise seek a blank separator.
  let nearInk=false;for(let d=-gap;d<=gap;d++)if(!blank(at+d)){nearInk=true;break;}
  if(!nearInk)continue;
  let run=0,found=null;
  for(let d=0;d<=max;d++){
   const p=at+d*step;
   if(p<=0||p>=extent){found=negative?0:extent;break;}
   if(blank(p)){run++;if(run>=gap){found=negative?p:p+1;break;}}else run=0;
  }
  if(found===null){uncertain.push(edge);continue;}
  adjusted[edge]=negative?Math.min(at,found):Math.max(at,found);
 }
 const recommended=asRegion(adjusted)||region;
 const options=[];
 const add=(label,b)=>{const r=asRegion(b);if(!r)return;const key=JSON.stringify(r);if(key===JSON.stringify(recommended)||options.some(o=>JSON.stringify(o.region)===key))return;options.push({label,region:r});};
 // Large internal whitespace gutters can separate neighboring figures. Offer both sides,
 // never silently choose one: the question may genuinely require multiple panels.
 for(const vertical of [true,false]){
  const a=vertical?adjusted.left:adjusted.top,b=vertical?adjusted.right:adjusted.bottom,span=b-a;
  const crossA=vertical?adjusted.top:adjusted.left,crossB=vertical?adjusted.bottom:adjusted.right;
  const minGap=Math.max(10,Math.round(span*.045)),minPart=Math.max(20,Math.round(span*.23));
  let start=-1,best=null;
  const density=p=>vertical?count(p,crossA,p+1,crossB):count(crossA,p,crossB,p+1);
  for(let p=a+minPart;p<=b-minPart;p++){
   const blank=p<b-minPart&&density(p)<=Math.max(1,Math.floor((crossB-crossA)*.002));
   if(blank&&start<0)start=p;
   if(!blank&&start>=0){if(p-start>=minGap&&(!best||p-start>best.end-best.start))best={start,end:p};start=-1;}
  }
  if(best){const mid=Math.floor((best.start+best.end)/2);const one={...adjusted},two={...adjusted};one[vertical?'right':'bottom']=mid;two[vertical?'left':'top']=mid;
   const meaningful=q=>count(q.left,q.top,q.right,q.bottom)>Math.max(20,(q.right-q.left)*(q.bottom-q.top)*.008);
   if(meaningful(one)&&meaningful(two)){add(vertical?'Left figure':'Upper figure',one);add(vertical?'Right figure':'Lower figure',two);}
  }
 }
 if(JSON.stringify(recommended)!==JSON.stringify(region))add('Original suggested region',initial);
 return {recommended,options,uncertain:uncertain.length>0,adjusted:JSON.stringify(recommended)!==JSON.stringify(region)};
}
const smartCropCache=new Map();
async function suggestFigureCrops(imageData,region){
 const crop=normalizeCrop(region);if(!crop||!isJpeg(imageData))return null;
 // Cache page decoding and crop advice; no additional provider calls or uploads.
 const key=imageData+'|'+cropKey(0,crop);
 if(smartCropCache.has(key))return smartCropCache.get(key);
 const work=(async()=>{
  let canvas=null;
  try{
   canvas=await loadCanvasFromJpeg(imageData);
   const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
   return smartFigureBounds(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height,crop);
  }catch{return null;}finally{if(canvas){canvas.width=0;canvas.height=0;}}
 })();
 smartCropCache.set(key,work);if(smartCropCache.size>16)smartCropCache.delete(smartCropCache.keys().next().value);
 return work;
}
function clearSmartCropCache(){smartCropCache.clear();}
async function loadCanvasFromJpeg(dataUrl,timeoutMs=4000){
 if(!isJpeg(dataUrl)||typeof Image!=='function')throw Error('Cannot decode source image.');
 const img=new Image();
 await withTimeout(new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('Cannot open source image.'));img.src=dataUrl;}),timeoutMs,'Image decode timed out.');
 const w=img.naturalWidth,h=img.naturalHeight;
 if(!w||!h||w*h>2100000)throw Error('Unsupported source dimensions.');
 const canvas=document.createElement('canvas');
 canvas.width=w;canvas.height=h;
 const ctx=canvas.getContext('2d',{alpha:false});
 ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);
 ctx.drawImage(img,0,0,w,h);
 return canvas;
}
// Multi-tier safe figure enhancement:
// - Extracts native high-res PDF region (bounded timeout), falling back to raster crop.
// - Applies Tier 1 safe margin/contrast/clarity cleanup + AttendiGo branded card framing.
// - Always returns both the untouched original source and enhanced version, falling back
//   cleanly to Tier 3 original if polishing fails. Never invents data or throws.
async function enhanceSourceVisual({doc,imageData,pageNumber,region,visualRole='essential',figureTitle='',timeoutMs=5500}={}){
 const crop=normalizeCrop(region);
 if(!crop){
  return {enhanced:null,original:null,tier:3,status:'needs-review',highResolution:false,improvements:[],fallbackReason:'missing-region'};
 }
 let rawDataUrl=null,highResolution=false,fallbackReason='';
 const improvements=[];
 if(doc?.getFigure){
  try{
   const hi=await withTimeout(doc.getFigure(pageNumber,crop,timeoutMs),timeoutMs+500,'High-resolution render timed out.');
   if(isJpeg(hi)&&Math.ceil((hi.length-23)*3/4)<=MAX_PAGE_BYTES){
    rawDataUrl=hi;highResolution=true;improvements.push('high-res-pdf');
   }
  }catch{fallbackReason='high-res-fallback';}
 }
 if(!rawDataUrl&&imageData){
  try{
   rawDataUrl=await cropImage(imageData,crop,Math.min(4000,timeoutMs));
   improvements.push('source-crop');
  }catch{fallbackReason='crop-failed';}
 }
 if(!rawDataUrl){
  return {enhanced:null,original:null,tier:3,status:'needs-review',highResolution:false,improvements:[],fallbackReason:fallbackReason||'source-unavailable'};
 }
 const originalVisual={mime:'image/jpeg',dataUrl:rawDataUrl,alt:highResolution?'Original source figure (high resolution)':'Original lesson illustration'};
 // Tier 1 fast safe enhancement + AttendiGo classroom card framing.
 let sourceCanvas=null,trimmedCanvas=null;
 try{
  sourceCanvas=await loadCanvasFromJpeg(rawDataUrl,Math.min(3500,timeoutMs));
  const trim=trimUniformMargins(sourceCanvas);
  const workCanvas=trim.canvas;
  if(trim.ownsCanvas)trimmedCanvas=trim.canvas;
  if(trim.trimmed)improvements.push('margin-cleanup');
  const px=cleanFigurePixels(workCanvas,visualRole==='decorative');
  if(px.cleaned)improvements.push('contrast-cleanup');
  if(px.sharpened)improvements.push('clarity-polish');
  const framed=composeClassroomCard(workCanvas,{visualRole,figureTitle});
  if(framed&&isJpeg(framed)&&Math.ceil((framed.length-23)*3/4)<=MAX_PAGE_BYTES){
   improvements.push('brand-frame');
   const alt=visualRole==='decorative'?'Enhanced branded classroom illustration':'Enhanced classroom-ready source figure';
   return {
    enhanced:{mime:'image/jpeg',dataUrl:framed,alt},
    original:originalVisual,
    tier:1,
    status:highResolution?'auto-enhanced':'cleaned-original',
    highResolution,
    improvements,
    fallbackReason
   };
  }
 }catch{
  fallbackReason=fallbackReason||'polish-fallback';
 }finally{
  if(trimmedCanvas){trimmedCanvas.width=0;trimmedCanvas.height=0;}
  if(sourceCanvas){sourceCanvas.width=0;sourceCanvas.height=0;}
 }
 // Tier 3 safe fallback: keep the verified untouched original source visual.
 return {
  enhanced:originalVisual,
  original:originalVisual,
  tier:3,
  status:'cleaned-original',
  highResolution,
  improvements,
  fallbackReason:fallbackReason||'polish-fallback'
 };
}
// Tier 2 structured branded redraw: uses only bounded declarative data with confidence gating.
// Never executes model-generated markup or overwrites essential PDF figures.
function renderDesign(raw){
 const gate=evaluateDesignConfidence(raw);if(!gate.ok||!gate.design)return null;
 const d=gate.design;
 const canvas=document.createElement('canvas');canvas.width=960;canvas.height=620;
 const c=canvas.getContext('2d',{alpha:false});
 const brand=resolveBrandPalette();
 const navy=brand.ink,teal=brand.teal,blue=brand.primary,grid=brand.grid,palette=brand.palette;
 const kindBadge={bar:'DATA CHART',line:'TREND GRAPH',pie:'PROPORTION',coordinate:'COORDINATE PLANE',geometry:'GEOMETRY FIGURE',process:'PROCESS FLOW'}[d.kind]||'LEARNING VISUAL';
 function text(s,x,y,size=18,color=navy,align='left',bold=false,max=undefined){
  c.fillStyle=color;c.font=(bold?'700 ':'500 ')+size+'px system-ui,-apple-system,sans-serif';
  c.textAlign=align;c.textBaseline='middle';
  if(max)c.fillText(String(s),x,y,max);else c.fillText(String(s),x,y);
 }
 function line(x,y,X,Y,color=grid,width=1,dashed=false){
  c.strokeStyle=color;c.lineWidth=width;
  if(typeof c.setLineDash==='function')c.setLineDash(dashed?[6,5]:[]);
  c.beginPath();c.moveTo(x,y);c.lineTo(X,Y);c.stroke();
  if(dashed&&typeof c.setLineDash==='function')c.setLineDash([]);
 }
 function dot(x,y,color=blue,radius=6.5){
  c.beginPath();c.arc(x,y,radius+2.5,0,Math.PI*2);c.fillStyle='#ffffff';c.fill();
  c.beginPath();c.arc(x,y,radius,0,Math.PI*2);c.fillStyle=color;c.fill();
 }
 function arrowHead(x,y,dx,dy,color=navy,size=8){
  c.fillStyle=color;c.beginPath();
  c.moveTo(x,y);c.lineTo(x-dx*size-dy*size*0.55,y-dy*size+dx*size*0.55);
  c.lineTo(x-dx*size+dy*size*0.55,y-dy*size-dx*size*0.55);c.closePath();c.fill();
 }
 // Clean AttendiGo classroom card shell.
 c.fillStyle=brand.frameBg;c.fillRect(0,0,960,620);
 const cx=22,cy=20,cw=916,ch=580;
 if(typeof c.save==='function'){
  c.save();c.shadowColor='rgba(19, 52, 74, 0.08)';c.shadowBlur=16;c.shadowOffsetY=4;
  fillRoundedRect(c,cx,cy,cw,ch,20,brand.surface,null);c.restore();
 }else fillRoundedRect(c,cx,cy,cw,ch,20,brand.surface,null);
 if(typeof c.save==='function'&&typeof c.clip==='function'){
  c.save();roundedRectPath(c,cx,cy,cw,ch,20);c.clip();
  let barFill=blue;
  if(typeof c.createLinearGradient==='function'){
   const g=c.createLinearGradient(cx,cy,cx+cw,cy);g.addColorStop(0,blue);g.addColorStop(1,teal);barFill=g;
  }
  c.fillStyle=barFill;c.fillRect(cx,cy,cw,7);
  c.fillStyle='#f8fbfd';c.fillRect(cx,cy+7,cw,74);
  c.fillStyle=brand.cardBorder;c.fillRect(cx,cy+80,cw,1);
  c.restore();
 }else{c.fillStyle=blue;c.fillRect(cx,cy,cw,7);}
 fillRoundedRect(c,cx,cy,cw,ch,20,null,brand.cardBorder,1.5);
 // Header: title + unit + AttendiGo category badge.
 text(d.title||'Lesson illustration',52,61,25,navy,'left',true,660);
 fillRoundedRect(c,762,45,150,30,15,brand.softTint,brand.cardBorder,1);
 text(kindBadge,837,60.5,11,blue,'center',true,136);
 const L=114,R=890,T=138,B=526;
 if(d.kind==='bar'||d.kind==='line'){
  const values=d.values,lo=Math.min(0,...values.map(p=>p.value)),hi=Math.max(0,...values.map(p=>p.value));
  const range=hi-lo||1;
  const step=Math.pow(10,Math.floor(Math.log10(range/5)));
  const scale=[1,2,2.5,5,10].map(n=>n*step).find(n=>range/n<=6)||step*10;
  const min=Math.floor(lo/scale)*scale,max=Math.max(min+scale,Math.ceil(hi/scale)*scale);
  const yy=n=>B-(n-min)/(max-min)*(B-T),xx=i=>L+(i+.5)*(R-L)/values.length;
  for(let j=0;j<=12;j++){
   const n=min+j*scale;if(n>max+scale*1e-6)break;
   line(L,yy(n),R,yy(n),grid,1,n!==0);
   text(Number(n.toPrecision(6)),L-14,yy(n),15,brand.muted,'right',false);
  }
  line(L,T-6,L,B,navy,2);line(L,yy(0),R,yy(0),navy,2);
  if(d.unit){
   fillRoundedRect(c,L,106,Math.min(220,Math.max(76,d.unit.length*10+24)),24,12,'#f0f6fa',brand.cardBorder,1);
   text(d.unit,L+12,118,13,brand.muted,'left',true,196);
  }
  const width=Math.min(68,(R-L)/values.length*.58);
  if(d.kind==='line'&&values.length>=2&&typeof c.lineTo==='function'){
   c.beginPath();c.moveTo(xx(0),yy(0));
   values.forEach((p,i)=>c.lineTo(xx(i),yy(p.value)));
   c.lineTo(xx(values.length-1),yy(0));c.closePath();
   c.fillStyle='rgba(22, 129, 108, 0.10)';c.fill();
  }
  values.forEach((p,i)=>{
   const x=xx(i),y=yy(p.value),y0=yy(0);
   if(d.kind==='bar'){
    const barColor=palette[i%palette.length];
    const topY=Math.min(y,y0),barH=Math.max(3,Math.abs(y-y0));
    fillRoundedRect(c,x-width/2,topY,width,barH,Math.min(8,barH/2),barColor,null);
    text(Number(p.value.toPrecision(6)),x,p.value>=0?Math.max(T-12,topY-14):Math.min(B+14,topY+barH+14),14,navy,'center',true,(R-L)/values.length-4);
   }else{
    if(i)line(xx(i-1),yy(values[i-1].value),x,y,blue,3.5);
    dot(x,y,teal,6.5);
    text(Number(p.value.toPrecision(6)),x,Math.max(T-12,y-18),14,navy,'center',true,(R-L)/values.length-4);
   }
   text(p.label,x,B+26,15,navy,'center',true,(R-L)/values.length-8);
  });
 }else if(d.kind==='pie'){
  const total=d.values.reduce((n,p)=>n+p.value,0);let angle=-Math.PI/2;
  const cxPie=308,cyPie=344,outerR=184,innerR=84;
  const rowStep=Math.min(48,Math.floor(400/Math.max(1,d.values.length)));
  const startY=Math.max(146,Math.round(cyPie-((d.values.length-1)*rowStep)/2));
  d.values.forEach((p,i)=>{
   const frac=p.value/total,next=angle+frac*Math.PI*2,col=palette[i%palette.length];
   c.beginPath();c.moveTo(cxPie,cyPie);c.arc(cxPie,cyPie,outerR,angle,next);c.closePath();
   c.fillStyle=col;c.fill();c.strokeStyle='#ffffff';c.lineWidth=3.5;c.stroke();angle=next;
   const rowY=startY+i*rowStep;
   fillRoundedRect(c,548,rowY-19,346,38,10,'#f7fafc',brand.cardBorder,1);
   fillRoundedRect(c,562,rowY-9,18,18,5,col,null);
   text(p.label,590,rowY,16,navy,'left',true,210);
   const pct=Math.round(frac*1000)/10+'%';
   fillRoundedRect(c,816,rowY-12,66,24,12,brand.softTint,null);
   text(pct,849,rowY,13,blue,'center',true,58);
  });
  // Clean donut center for modern classroom presentation.
  c.beginPath();c.arc(cxPie,cyPie,innerR,0,Math.PI*2);c.fillStyle='#ffffff';c.fill();
  text(d.unit||'Total',cxPie,cyPie-12,14,brand.muted,'center',true,130);
  text(Number(total.toPrecision(5)),cxPie,cyPie+14,24,navy,'center',true,140);
 }else if(d.kind==='coordinate'||d.kind==='geometry'){
  const sx=(R-L)/(d.xMax-d.xMin),sy=(B-T)/(d.yMax-d.yMin),scale=Math.min(sx,sy);
  const plotW=(d.xMax-d.xMin)*scale,plotH=(d.yMax-d.yMin)*scale;
  const left=L+(R-L-plotW)/2,top=T+(B-T-plotH)/2;
  const xx=x=>left+(x-d.xMin)*scale,yy=y=>top+(d.yMax-y)*scale;
  const axisX=d.xMin<=0&&d.xMax>=0?xx(0):left,axisY=d.yMin<=0&&d.yMax>=0?yy(0):top+plotH;
  fillRoundedRect(c,left-4,top-4,plotW+8,plotH+8,8,'#fafdff',brand.cardBorder,1);
  for(let i=0;i<=20;i++){
   const x=d.xMin+i*d.xStep;if(x>d.xMax+d.xStep*1e-7)break;
   line(xx(x),top,xx(x),top+plotH,grid,1);
   text(Number(x.toPrecision(6)),xx(x),top+plotH+22,14,brand.muted,'center');
  }
  for(let i=0;i<=20;i++){
   const y=d.yMin+i*d.yStep;if(y>d.yMax+d.yStep*1e-7)break;
   line(left,yy(y),left+plotW,yy(y),grid,1);
   text(Number(y.toPrecision(6)),left-14,yy(y),14,brand.muted,'right');
  }
  line(axisX,top-8,axisX,top+plotH+4,navy,2.2);line(left-4,axisY,left+plotW+8,axisY,navy,2.2);
  arrowHead(axisX,top-10,0,-1,navy,8);arrowHead(left+plotW+10,axisY,1,0,navy,8);
  text(d.xLabel,left+plotW+22,axisY,17,navy,'left',true,42);
  text(d.yLabel,axisX,top-24,17,navy,'center',true,75);
  if(d.closed&&d.connect&&d.points.length>=3&&typeof c.lineTo==='function'){
   c.beginPath();c.moveTo(xx(d.points[0].x),yy(d.points[0].y));
   d.points.slice(1).forEach(p=>c.lineTo(xx(p.x),yy(p.y)));c.closePath();
   c.fillStyle='rgba(22, 129, 108, 0.14)';c.fill();
  }
  d.points.forEach((p,i)=>{if(i&&d.connect)line(xx(d.points[i-1].x),yy(d.points[i-1].y),xx(p.x),yy(p.y),blue,3.8);});
  if(d.closed&&d.connect){const p=d.points.at(-1),a=d.points[0];line(xx(p.x),yy(p.y),xx(a.x),yy(a.y),blue,3.8);}
  d.points.forEach(p=>{
   const px=xx(p.x),py=yy(p.y);
   dot(px,py,teal,7);
   if(p.label){
    const lx=Math.min(left+plotW-36,px+12),ly=Math.max(top+14,py-16);
    fillRoundedRect(c,lx-5,ly-13,Math.min(96,p.label.length*11+14),26,7,'rgba(255,255,255,0.92)',brand.cardBorder,1);
    text(p.label,lx+2,ly,16,navy,'left',true,84);
   }
  });
 }else if(d.kind==='process'){
  const count=d.steps.length,gap=20;
  const h=Math.min(76,Math.floor((430-(count-1)*gap)/count));
  const totalH=count*h+(count-1)*gap,start=124+Math.max(0,Math.floor((440-totalH)/2));
  d.steps.forEach((s,i)=>{
   const y=start+i*(h+gap),accent=palette[i%palette.length];
   fillRoundedRect(c,118,y,724,h,14,i%2?'#f4f8fc':'#eef9f5',brand.cardBorder,1.5);
   fillRoundedRect(c,118,y,8,h,4,accent,null);
   c.beginPath();c.arc(166,y+h/2,20,0,Math.PI*2);c.fillStyle=accent;c.fill();
   text(String(i+1),166,y+h/2+1,18,'#ffffff','center',true);
   text(s,206,y+h/2,22,navy,'left',true,612);
   if(i<count-1){
    line(480,y+h+2,480,y+h+gap-3,teal,3);
    arrowHead(480,y+h+gap-1,0,1,teal,8);
   }
  });
 }
 try{return encodeBoundedJpeg(canvas,[.90,.82,.72,.62]);}
 finally{canvas.width=0;canvas.height=0;}
}
window.AttendigoVisualPdfStaging={load,cropImage,suggestFigureCrops,smartFigureBounds,clearSmartCropCache,enhanceSourceVisual,evaluateDesignConfidence,resolveBrandPalette,normalizeCrop,normalizeDesign,renderDesign,classifyPage,smartGroups,importKeyedQuiz,lessonLines,requiresSourceVisual:text=>figureReference.test(String(text||''))};
})();
