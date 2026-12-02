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
// Render only the selected figure from the original local PDF at a higher native
// resolution. Keep all source geometry, text and colors; never infer chart data.
async function renderFigure(pdf,pageNumber,region){
 const crop=normalizeCrop(region);
 if(!crop)throw Error('Select a valid illustration region.');
 const page=await pdf.getPage(pageNumber),canvas=document.createElement('canvas');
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
  await page.render({canvasContext:ctx,viewport,transform:[1,0,0,1,-x,-y],canvas,background:'#ffffff'}).promise;
  for(let attempt=0;attempt<6;attempt++){
   let target=canvas;
   if(attempt>=2){
    if(!reduced)reduced=document.createElement('canvas');
    const ratio=Math.pow(.82,attempt-1);
    reduced.width=Math.max(1,Math.round(canvas.width*ratio));reduced.height=Math.max(1,Math.round(canvas.height*ratio));
    const ctx=reduced.getContext('2d',{alpha:false});ctx.drawImage(canvas,0,0,reduced.width,reduced.height);target=reduced;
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
 const cache=new Map(),thumbCache=new Map(),textCache=new Map(),analysisCache=new Map();
 let destroyed=false;
 function checkPage(pageNumber){
  if(destroyed||!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pdf.numPages)throw Error('Choose a valid lesson page.');
 }
 // In-flight promise caching prevents duplicate parsing and rasterization.
 function cached(map,pageNumber,limit,work){
  checkPage(pageNumber);
  if(map.has(pageNumber)){const hit=map.get(pageNumber);map.delete(pageNumber);map.set(pageNumber,hit);return hit;}
  const promise=Promise.resolve().then(work);
  map.set(pageNumber,promise);
  if(map.size>limit)map.delete(map.keys().next().value);
  promise.catch(()=>{if(map.get(pageNumber)===promise)map.delete(pageNumber);});
  return promise;
 }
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
  return cached(cache,pageNumber,12,async()=>{
   const [image,text]=await Promise.all([renderPage(pdf,pageNumber),getText(pageNumber)]);
   if(destroyed)throw Error('Select a PDF again.');
   return {...image,text:text.text};
  });
 }
 function getThumbnail(pageNumber){
  return cached(thumbCache,pageNumber,24,async()=>{
   const value=await renderPage(pdf,pageNumber,true);
   if(destroyed)throw Error('Select a PDF again.');
   return value;
  });
 }
 async function getFigure(pageNumber,region){
  checkPage(pageNumber);
  const data=await renderFigure(pdf,pageNumber,region);
  if(destroyed)throw Error('Select a PDF again.');
  return data;
 }
 return {pageCount:pdf.numPages,getPage,getThumbnail,getText,getAnalysis,getFigure,destroy:async()=>{
  destroyed=true;cache.clear();thumbCache.clear();textCache.clear();analysisCache.clear();await pdf.destroy();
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
async function cropImage(imageData,region){
 const crop=normalizeCrop(region);
 if(!crop||!isJpeg(imageData)||Math.ceil((imageData.length-23)*3/4)>MAX_PAGE_BYTES)throw Error('Select a valid illustration region.');
 const img=new Image();
 await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('Cannot open source image.'));img.src=imageData;});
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
// Canvas uses only bounded declarative data; never executes model-generated markup.
function renderDesign(raw){
 const d=normalizeDesign(raw);if(!d)return null;
 const canvas=document.createElement('canvas');canvas.width=900;canvas.height=600;
 const c=canvas.getContext('2d',{alpha:false});
 const navy='#23445c',teal='#16816c',orange='#e38c4b',grid='#d9e6ee';
 const brand=getComputedStyle(document.documentElement).getPropertyValue('--ap-primary').trim();
 // Use the school's configured primary when it is a readable six-digit color on white.
 const hex=/^#[0-9a-f]{6}$/i.test(brand)?brand:'#265995';
 const linear=n=>{const s=n/255;return s<=.04045?s/12.92:Math.pow((s+.055)/1.055,2.4);};
 const rgb=[1,3,5].map(i=>linear(parseInt(hex.slice(i,i+2),16)));
 const blue=1.05/(.05+.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2])>=3?hex:'#265995';
 const palette=[blue,teal,orange,'#7356b1','#4d9aca','#ac5970'];
 function text(s,x,y,size=19,color=navy,align='left',bold=false,max=undefined){c.fillStyle=color;c.font=(bold?'700 ':'500 ')+size+'px system-ui,sans-serif';c.textAlign=align;c.textBaseline='middle';if(max)c.fillText(String(s),x,y,max);else c.fillText(String(s),x,y);}
 function line(x,y,X,Y,color=grid,width=1){c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(X,Y);c.stroke();}
 function dot(x,y,color=blue){c.beginPath();c.arc(x,y,6,0,Math.PI*2);c.fillStyle=color;c.fill();}
 c.fillStyle='#ffffff';c.fillRect(0,0,900,600);c.fillStyle='#e8f7f1';c.fillRect(0,0,900,10);
 text(d.title||'Lesson illustration',38,43,28,navy,'left',true,824);
 const L=98,R=856,T=98,B=515;
 if(d.kind==='bar'||d.kind==='line'){
  const values=d.values,lo=Math.min(0,...values.map(p=>p.value)),hi=Math.max(0,...values.map(p=>p.value));const range=hi-lo||1;
  const step=Math.pow(10,Math.floor(Math.log10(range/5)));const scale=[1,2,2.5,5,10].map(n=>n*step).find(n=>range/n<=6)||step*10;
  const min=Math.floor(lo/scale)*scale,max=Math.max(min+scale,Math.ceil(hi/scale)*scale);
  const yy=n=>B-(n-min)/(max-min)*(B-T),xx=i=>L+(i+.5)*(R-L)/values.length;
  for(let j=0;j<=12;j++){const n=min+j*scale;if(n>max+scale*1e-6)break;line(L,yy(n),R,yy(n));text(Number(n.toPrecision(6)),L-12,yy(n),17,navy,'right');}
  line(L,T,L,B,navy,2);line(L,yy(0),R,yy(0),navy,2);if(d.unit)text(d.unit,L,T-20,17);
  const width=Math.min(64,(R-L)/values.length*.62);
  values.forEach((p,i)=>{const x=xx(i),y=yy(p.value);
   if(d.kind==='bar'){c.fillStyle=blue;c.fillRect(x-width/2,Math.min(y,yy(0)),width,Math.abs(y-yy(0)));}
   else {if(i)line(xx(i-1),yy(values[i-1].value),x,y,blue,4);dot(x,y);}
   text(p.label,x,B+26,16,navy,'center',false,(R-L)/values.length-6);
  });
 }else if(d.kind==='pie'){
  const total=d.values.reduce((n,p)=>n+p.value,0);let angle=-Math.PI/2;
  d.values.forEach((p,i)=>{const next=angle+p.value/total*Math.PI*2;c.beginPath();c.moveTo(295,310);c.arc(295,310,190,angle,next);c.closePath();c.fillStyle=palette[i%palette.length];c.fill();c.strokeStyle='#fff';c.lineWidth=3;c.stroke();angle=next;
   const y=126+i*34;c.fillStyle=palette[i%palette.length];c.fillRect(565,y-9,18,18);text(p.label,594,y,18,navy,'left',false,265);
  });
 }else if(d.kind==='coordinate'||d.kind==='geometry'){
  const sx=(R-L)/(d.xMax-d.xMin),sy=(B-T)/(d.yMax-d.yMin),scale=Math.min(sx,sy);
  const plotW=(d.xMax-d.xMin)*scale,plotH=(d.yMax-d.yMin)*scale;
  const left=L+(R-L-plotW)/2,top=T+(B-T-plotH)/2;
  const xx=x=>left+(x-d.xMin)*scale,yy=y=>top+(d.yMax-y)*scale;
  const axisX=d.xMin<=0&&d.xMax>=0?xx(0):left,axisY=d.yMin<=0&&d.yMax>=0?yy(0):top+plotH;
  for(let i=0;i<=20;i++){let x=d.xMin+i*d.xStep;if(x>d.xMax+d.xStep*1e-7)break;line(xx(x),top,xx(x),top+plotH);text(Number(x.toPrecision(6)),xx(x),top+plotH+21,15,navy,'center');}
  for(let i=0;i<=20;i++){let y=d.yMin+i*d.yStep;if(y>d.yMax+d.yStep*1e-7)break;line(left,yy(y),left+plotW,yy(y));text(Number(y.toPrecision(6)),left-12,yy(y),15,navy,'right');}
  line(axisX,top,axisX,top+plotH,navy,2);line(left,axisY,left+plotW,axisY,navy,2);
  text(d.xLabel,left+plotW+12,axisY,18,navy,'left',true,42);text(d.yLabel,axisX,top-16,18,navy,'center',true,75);
  d.points.forEach((p,i)=>{if(i&&d.connect)line(xx(d.points[i-1].x),yy(d.points[i-1].y),xx(p.x),yy(p.y),blue,4);});
  if(d.closed&&d.connect){const p=d.points.at(-1),a=d.points[0];line(xx(p.x),yy(p.y),xx(a.x),yy(a.y),blue,4);}
  d.points.forEach(p=>{dot(xx(p.x),yy(p.y),teal);if(p.label)text(p.label,xx(p.x)+10,yy(p.y)-14,20,navy,'left',true,85);});
 }else if(d.kind==='process'){
  const h=74, gap=17,start=95;
  d.steps.forEach((s,i)=>{const y=start+i*(h+gap);c.fillStyle=i%2?'#e8f0ff':'#e6f7f0';c.fillRect(115,y,670,h);text(s,450,y+h/2,25,navy,'center',true,620);if(i<d.steps.length-1){line(450,y+h,450,y+h+gap,teal,3);line(443,y+h+gap-7,450,y+h+gap,teal,3);line(457,y+h+gap-7,450,y+h+gap,teal,3);}});
 }
 try{for(const quality of [.88,.75,.62]){const data=canvas.toDataURL('image/jpeg',quality);if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=MAX_PAGE_BYTES)return data;}return null;}
 finally{canvas.width=0;canvas.height=0;}
}
window.AttendigoVisualPdfStaging={load,cropImage,normalizeCrop,normalizeDesign,renderDesign,classifyPage,smartGroups,importKeyedQuiz,lessonLines,requiresSourceVisual:text=>figureReference.test(String(text||''))};
})();
