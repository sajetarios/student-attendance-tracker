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
async function renderPage(pdf,pageNumber){
 if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pdf.numPages)
  throw new Error('Choose a page from the uploaded lesson.');
 const page=await pdf.getPage(pageNumber);
 const lines=(await page.getTextContent({includeMarkedContent:false})).items||[];
 const text=lines.map(item=>typeof item.str==='string'?item.str:'').join(' ').slice(0,2600);
 let canvas=document.createElement('canvas');
 try{
  const viewport=page.getViewport({scale:1});
  if(viewport.width<=0||viewport.height<=0||viewport.height>6000||viewport.width>6000)
   throw new Error('That PDF page has unusual dimensions. Choose another lesson.');
  let width=Math.min(900,Math.round(viewport.width*1.4));
  for(let attempt=0;attempt<6;attempt++){
   const ratio=width/viewport.width,scaled=page.getViewport({scale:ratio});
   canvas.width=Math.ceil(scaled.width);canvas.height=Math.ceil(scaled.height);
   if(canvas.width*canvas.height>2100000)throw new Error('The PDF page is too complex to preview.');
   const context=canvas.getContext('2d',{alpha:false,willReadFrequently:false});
   context.fillStyle='#ffffff';context.fillRect(0,0,canvas.width,canvas.height);
   await page.render({canvasContext:context,viewport:scaled,canvas,background:'#ffffff'}).promise;
   const data=canvas.toDataURL('image/jpeg',attempt<3?0.76:0.64);
   if(isJpeg(data)&&Math.ceil((data.length-23)*3/4)<=MAX_PAGE_BYTES)
    return {pageNumber,imageData:data,text};
   width=Math.max(360,Math.round(width*0.78));
  }
  throw new Error('This PDF page has too much detail for the protected image limit. Choose a simpler page.');
 }finally{
  canvas.width=0;canvas.height=0;
  page.cleanup?.();
 }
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
 const cache=new Map(),textCache=new Map();
 let destroyed=false;
 async function getText(pageNumber){
  if(destroyed||!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pdf.numPages)throw Error('Choose a valid lesson page.');
  if(textCache.has(pageNumber))return textCache.get(pageNumber);
  const page=await pdf.getPage(pageNumber);
  const items=(await page.getTextContent({includeMarkedContent:false})).items||[];
  const value={pageNumber,text:items.map(item=>typeof item.str==='string'?item.str+(item.hasEOL?'\\n':' '):'').join('').replace(/\\s+/g,' ').trim().slice(0,2600)};
  textCache.set(pageNumber,value);return value;
 }
 async function getPage(pageNumber){
  if(destroyed)throw new Error('Select a PDF again.');
  if(cache.has(pageNumber))return cache.get(pageNumber);
  const value=await renderPage(pdf,pageNumber);
  if(!textCache.has(pageNumber))textCache.set(pageNumber,{pageNumber,text:value.text});
  if(cache.size>=4)cache.delete(cache.keys().next().value);
  cache.set(pageNumber,value);
  return value;
 }
 return {pageCount:pdf.numPages,getPage,getText,destroy:async()=>{
  destroyed=true;cache.clear();textCache.clear();await pdf.destroy();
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
window.AttendigoVisualPdfStaging={load,cropImage,normalizeCrop,normalizeDesign,renderDesign};
})();
