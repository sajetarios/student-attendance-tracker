'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const window={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8'),{window});
const {smartFigureBounds}=window.AttendigoVisualPdfStaging;
const raster=(w,h,rects)=>{const d=new Uint8ClampedArray(w*h*4).fill(255);for(const [l,t,r,b] of rects)for(let y=t;y<b;y++)for(let x=l;x<r;x++){const i=(y*w+x)*4;d[i]=40;d[i+1]=70;d[i+2]=110;}return d;};
const w=500,h=500;
test('smart crop includes clipped edges but stops before neighboring ink',()=>{
 const advice=smartFigureBounds(raster(w,h,[[100,100,375,350],[405,100,470,350]]),w,h,{left:230,top:240,right:700,bottom:660});
 const r=advice.recommended;assert.ok(r.left<=200&&r.top<=200&&r.right>=750&&r.right<810&&r.bottom>=700);assert.equal(advice.adjusted,true);
});
test('independent side-by-side figures get one-tap alternatives without silently dropping either panel',()=>{
 const advice=smartFigureBounds(raster(w,h,[[70,100,220,350],[280,100,430,350]]),w,h,{left:100,top:170,right:900,bottom:730});
 assert.equal(advice.adjusted,false);assert.ok(advice.options.some(o=>o.label==='Left figure'));assert.ok(advice.options.some(o=>o.label==='Right figure'));
});
test('already-safe region remains unchanged and whole page is refused',()=>{
 const data=raster(w,h,[[100,100,375,350]]);
 assert.equal(smartFigureBounds(data,w,h,{left:160,top:160,right:790,bottom:740}).adjusted,false);
 assert.equal(smartFigureBounds(data,w,h,{left:0,top:0,right:1000,bottom:1000}),null);
});
test('client preserves private teacher confirmation and automatic suggestion preview',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 assert.match(script,/quiz-crop-suggestion/);assert.match(script,/suggestFigureCrops/);assert.match(script,/src\.visualVerified=true/);assert.match(script,/quiz-approve/);
});
