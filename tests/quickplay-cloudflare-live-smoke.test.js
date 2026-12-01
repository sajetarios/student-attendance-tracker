'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const {mathGraphPng,mathLessonPdf}=require('../scripts/quickplay-cloudflare-math-fixtures.cjs');
const {validatePdf}=require('../quickplay-quiz-staging');
const {evaluate}=require('../scripts/quickplay-cloudflare-evaluate.cjs');
const {packs}=require('../quickplay-quiz-staging');

const ACCOUNT='0123456789abcdef0123456789abcdef',TOKEN='synthetic-token-only-no-cloudflare-call';
test('synthetic math lesson is a real bounded PDF containing vector graph and known coordinates',()=>{
 const pdf=mathLessonPdf();
 const text=pdf.toString('latin1');
 assert.ok(pdf.length<10000);
 assert.ok(text.startsWith('%PDF-1.4'));
 assert.ok(text.trimEnd().endsWith('%%EOF'));
 assert.match(text,/Linear Graphs/);
 assert.match(text,/Slope is rise divided by run/);
 assert.match(text,/170 260 m 370 660 l S/);
 assert.match(text,/BT \/F1 9 Tf/);
 assert.equal(validatePdf('synthetic-grade8-line.pdf',pdf.toString('base64')).bytes.length,pdf.length);
 const xref=Number(text.match(/startxref\n(\d+)/)?.[1]);
 assert.equal(text.slice(xref,xref+5),'xref\n','PDF xref points to the actual index');
});
test('synthetic PNG is a real 420x420 RGBA coordinate graph, not a placeholder URL or empty image',()=>{
 const png=mathGraphPng();
 assert.ok(png.length>1000&&png.length<100000);
 assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 assert.equal(png.readUInt32BE(16),420);
 assert.equal(png.readUInt32BE(20),420);
 const start=8+25,sz=png.readUInt32BE(start);
 const raw=zlib.inflateSync(png.subarray(start+8,start+8+sz));
 assert.equal(raw.length,420*(1+420*4));
 const get=(x,y)=>{
  const pos=y*(1+420*4)+1+x*4;
  return [...raw.subarray(pos,pos+3)];
 };
 const red=get(180,224),redQ=get(252,80);
 assert.ok(red[0]>red[1]&&red[0]>red[2]);
 assert.ok(redQ[0]>redQ[1]&&redQ[0]>redQ[2]);
 assert.notDeepEqual(get(180,224),get(300,300));
});
test('one-shot math evaluation feeds only synthetic PDF and PNG to Cloudflare, never OpenAI',async()=>{
 const pdf=mathLessonPdf(),png=mathGraphPng(),calls=[];
 const fake=async(url,opts)=>{
  calls.push({url,opts});
  assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'));
  if(url.endsWith('/ai/tomarkdown')){
   assert.equal(opts.body.get('files').name,'synthetic-grade8-line.pdf');
   return {ok:true,json:async()=>({success:true,result:[{
    mimeType:'application/pdf',format:'markdown',
    data:'Synthetic Grade 8 Math Lesson. P (0,1) and Q (2,5). Slope is rise/run. Y-intercept when x=0.'
   }]})};
  }
  const body=JSON.parse(opts.body);
  assert.equal(body.messages[0].role,'system');
  if(Array.isArray(body.messages[1].content)){
   assert.match(body.messages[1].content[1].image_url.url,/^data:image\/png;base64,/);
  } else assert.match(body.messages[1].content,/Slope is rise\/run/);
  return {ok:true,json:async()=>({success:true,result:{
   response:JSON.stringify({questions:packs[1].questions.slice(0,3)})
  }})};
 };
 const params={accountId:ACCOUNT,token:TOKEN,count:3,fetchImpl:fake};
 const fromPdf=await evaluate({...params,kind:'pdf',name:'synthetic-grade8-line.pdf',bytes:pdf});
 const fromImage=await evaluate({...params,kind:'image',name:'synthetic-graph.png',bytes:png});
 assert.equal(fromPdf.questions.length,3);
 assert.equal(fromImage.questions.length,3);
 assert.equal(calls.length,3,'one conversion + two question calls; no third-party fallback');
});
test('diagnostic is opt-in and explicitly restricted to the staging service',()=>{
 const startup=fs.readFileSync(path.join(__dirname,'../scripts/attendigo-start.js'),'utf8');
 const oneShot=fs.readFileSync(path.join(__dirname,'../scripts/quickplay-cloudflare-live-smoke.cjs'),'utf8');
 assert.doesNotMatch(startup,/quickplay-cloudflare-live-smoke|ATTENDIGO_CF_EVAL_ONCE/,'Production startup must not execute the staging diagnostic');
 assert.match(oneShot,/ATTENDIGO_CF_EVAL_ONCE!=='1'/);
 assert.match(oneShot,/attendigo-staging/);
 assert.match(oneShot,/srv-dbvkgbu1egvs73aiivi0/);
 assert.match(oneShot,/RENDER_SERVICE_NAME/);
 assert.match(oneShot,/ATTENDIGO_CLOUDFLARE_ACCOUNT_ID/);
 assert.match(oneShot,/ATTENDIGO_CLOUDFLARE_AI_TOKEN/);
 assert.doesNotMatch(oneShot,/api\.openai\.com|generativelanguage\.googleapis/);
});
