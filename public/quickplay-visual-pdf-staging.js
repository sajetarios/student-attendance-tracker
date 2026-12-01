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
const MAX_FILE=3*1024*1024,MAX_PAGE_BYTES=160*1024,MAX_PAGES_IN_DOCUMENT=80;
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
  throw new Error('Choose a lesson PDF smaller than 3 MB.');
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
 const cache=new Map();
 let destroyed=false;
 async function getPage(pageNumber){
  if(destroyed)throw new Error('Select a PDF again.');
  if(cache.has(pageNumber))return cache.get(pageNumber);
  const value=await renderPage(pdf,pageNumber);
  if(cache.size>=4)cache.delete(cache.keys().next().value);
  cache.set(pageNumber,value);
  return value;
 }
 return {pageCount:pdf.numPages,getPage,destroy:async()=>{
  destroyed=true;cache.clear();await pdf.destroy();
 }};
}
window.AttendigoVisualPdfStaging={load};
})();
