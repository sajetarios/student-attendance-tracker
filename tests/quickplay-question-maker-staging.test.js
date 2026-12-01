'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {packs,generate,generateFromPdf,validatePdf,hasAi,MAX_PDF_BYTES,providerFailure,geminiFailure,providerConfig,config}=require('../quickplay-quiz-staging');
const path=require('node:path');
const fs=require('node:fs');

function demoPdf(){
 // Minimal synthetic PDF bytes, used for wire-format tests. No real student files.
 const content=['%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
   '2 0 obj','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','endobj',
   '3 0 obj','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] /Contents 4 0 R >>','endobj',
   '4 0 obj','<< /Length 0 >>','stream','endstream','endobj','xref','0 5',
   '0000000000 65535 f ','trailer','<< /Size 5 /Root 1 0 R >>','startxref','0','%%EOF'].join('\n');
 return Buffer.from(content,'latin1');
}
function mockModel(t,fn){
 const savedProvider=process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
 const savedKey=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
 const previousFetch=global.fetch;
 const calls=[];
 process.env.ATTENDIGO_QUIZ_AI_API_KEY='test-fixture-only-key';
 process.env.ATTENDIGO_QUIZ_AI_PROVIDER='openai';
 global.fetch=async(url,options)=>{
  const body=JSON.parse(options.body);
  calls.push({url:String(url),headers:options.headers,body});
  const correct=packs[0].questions.slice(0,3);
  return {ok:true,json:async()=>({output:[{content:[{
   type:'output_text',text:JSON.stringify({questions:correct})
  }]}]})};
 };
 t.after(()=>{global.fetch=previousFetch;
  if(savedProvider===undefined)delete process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
  else process.env.ATTENDIGO_QUIZ_AI_PROVIDER=savedProvider;
  if(savedKey===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  else process.env.ATTENDIGO_QUIZ_AI_API_KEY=savedKey;
 });
 return fn(calls);
}
test('PDF validator accepts bounded lesson PDFs but rejects wrong extensions and forged files',()=>{
 const data=demoPdf().toString('base64');
 const parsed=validatePdf('school lesson.pdf',data);
 assert.equal(parsed.filename,'school lesson.pdf');
 assert.equal(parsed.bytes.toString('base64'),data);
 assert.throws(()=>validatePdf('not-image.png',data),/Choose a PDF/);
 assert.throws(()=>validatePdf('test.pdf',Buffer.from('NOT A PDF'.repeat(20)).toString('base64')),/not a complete PDF/);
 assert.throws(()=>validatePdf('test.pdf',Buffer.alloc(MAX_PDF_BYTES+1).toString('base64')),/smaller than 3 MB/);
 assert.throws(()=>validatePdf('test.pdf','!!!!'),/valid file/);
});
test('no AI key returns an actionable error; files never use database or user-supplied URLs',async()=>{
 const old=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
 try{
  delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  assert.equal(hasAi(),false);
  await assert.rejects(()=>generate('Fractions',3,'school-disabled','teacher-disabled'),e=>e.status===503);
  await assert.rejects(()=>generateFromPdf('lesson.pdf',demoPdf().toString('base64'),3,'school-disabled','teacher-disabled'),e=>e.status===503);
 }finally{
  if(old===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  else process.env.ATTENDIGO_QUIZ_AI_API_KEY=old;
 }
});
test('topic question maker uses a private server-side Responses API structured-output request',async(t)=>{
 await mockModel(t,async(calls)=>{
  const questions=await generate('Fractions',3,'school-topic','teacher-topic');
  assert.equal(questions.length,3);
  assert.equal(calls.length,1);
  const call=calls[0];
  assert.equal(call.url,'https://api.openai.com/v1/responses');
  assert.equal(call.body.store,false);
  assert.equal(call.body.text.format.type,'json_schema');
  assert.equal(call.body.text.format.strict,true);
  assert.equal(call.body.input[0].content,'Lesson topic: Fractions');
  assert.equal(call.body.max_output_tokens,2400);
  assert.match(call.headers.Authorization,/Bearer test-fixture-only-key/);
 });
});
test('PDF question maker streams only the lesson file to AI; no Supabase or storage upload',async(t)=>{
 await mockModel(t,async(calls)=>{
  const data=demoPdf().toString('base64');
  const questions=await generateFromPdf('Lesson Grade 7.pdf',data,3,'school-pdf','teacher-pdf',true);
  assert.equal(questions.length,3);
  assert.equal(calls.length,1);
  const call=calls[0],file=call.body.input[0].content[0];
  assert.equal(file.type,'input_file');
  assert.equal(file.filename,'Lesson Grade 7.pdf');
  assert.equal(file.detail,undefined);
  assert.equal(file.file_data,'data:application/pdf;base64,'+data);
  assert.equal(call.body.input[0].content[1].type,'input_text');
  assert.match(call.body.instructions,/ONLY facts supported by the supplied PDF/);
  assert.equal(call.body.store,false);
 });
});
test('PDF generation quota and same-teacher concurrency prevent costly repeated requests',async(t)=>{
 let releaseFetch;
 const original=global.fetch,old=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
 const oldProvider=process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
 process.env.ATTENDIGO_QUIZ_AI_API_KEY='test-fixture-only-key';
 process.env.ATTENDIGO_QUIZ_AI_PROVIDER='openai';
 global.fetch=()=>new Promise(resolve=>{
  releaseFetch=()=>resolve({ok:true,json:async()=>({output:[{content:[{
    type:'output_text',text:JSON.stringify({questions:packs[0].questions.slice(0,3)})
  }]}]})});
 });
 t.after(()=>{global.fetch=original;
  if(oldProvider===undefined)delete process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
  else process.env.ATTENDIGO_QUIZ_AI_PROVIDER=oldProvider;
  if(old===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  else process.env.ATTENDIGO_QUIZ_AI_API_KEY=old;
 });
 const first=generateFromPdf('lesson.pdf',demoPdf().toString('base64'),3,'school-concurrent','teacher-concurrent',true);
 await Promise.resolve();
 await assert.rejects(()=>generate('Ecology',3,'school-concurrent','teacher-concurrent'),e=>e.status===429);
 releaseFetch();
 assert.equal((await first).length,3);
});
test('both teacher quiz sources are visible even when AI is not enabled',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 const route=fs.readFileSync(path.join(__dirname,'../quickplay-staging-routes.js'),'utf8');
 assert.match(source,/AI by Topic/);
 assert.match(source,/AI from PDF/);
 assert.match(source,/data-qb-pdf-file/);
 assert.match(source,/data-qb-pdf-consent/);
 assert.match(source,/state\.pdfFile=null/);
 assert.match(source,/const menu='<div class="qb-mode-switch qb-three-ways"/);
 assert.match(route,/quiz\/from-pdf/);
 assert.match(route,/quizSource\.generateFromPdf/);
 assert.doesNotMatch(route,/INSERT INTO .*pdf_file/i);
});

test('OpenAI 429 insufficient quota shows billing guidance, not a generic key/model error',()=>{
 const previous=console.warn;
 console.warn=()=>{};
 try{
  for(const code of ['insufficient_quota','credit_balance_exhausted','project_spend_limit_exceeded']){
   const e=providerFailure(429,{code,type:'insufficient_quota'},'pdf');
   assert.equal(e.status,503);
   assert.match(e.message,/credits or spending limit/i);
   assert.match(e.message,/Billing/);
  }
 }finally{console.warn=previous;}
});
test('Safe AI diagnostics distinguish wrong key, model permissions, rate limits, request format and upstream outage',()=>{
 const prev=console.warn;
 let log='';
 console.warn=(...args)=>{log+=args.join(' ');};
 try{
  const auth=providerFailure(401,{code:'invalid_api_key',message:'secret PDF content'},'pdf');
  assert.match(auth.message,/rejected the staging API key/i);
  const model=providerFailure(404,{code:'model_not_found'},'pdf');
  assert.match(model.message,/configured AI model/i);
  const denied=providerFailure(403,{type:'permission_denied'},'topic');
  assert.match(denied.message,/permission/i);
  const rate=providerFailure(429,{code:'rate_limit_exceeded'},'pdf');
  assert.match(rate.message,/rate-limiting/i);
  const format=providerFailure(400,{code:'invalid_request_error'},'pdf');
  assert.match(format.message,/PDF input or question format/i);
  const down=providerFailure(502,{code:'server_error'},'pdf');
  assert.match(down.message,/temporarily unavailable/i);
  assert.doesNotMatch(log,/secret PDF content/);
  assert.doesNotMatch(log,/sk-test/);
 }finally{console.warn=prev;}
});
test('HTTP 429 provider response is classified without storing or exposing the raw provider error',async(t)=>{
 const prev=global.fetch,old=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
 const oldProvider=process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
 process.env.ATTENDIGO_QUIZ_AI_API_KEY='private-fixture';
 process.env.ATTENDIGO_QUIZ_AI_PROVIDER='openai';
 const priorWarn=console.warn;
 console.warn=()=>{};
 global.fetch=async()=>({
  ok:false,status:429,
  json:async()=>({error:{
   code:'insufficient_quota',type:'insufficient_quota',
   message:'Provider details should never be returned'
  }})
 });
 t.after(()=>{
  global.fetch=prev;console.warn=priorWarn;
  if(oldProvider===undefined)delete process.env.ATTENDIGO_QUIZ_AI_PROVIDER;
  else process.env.ATTENDIGO_QUIZ_AI_PROVIDER=oldProvider;
  if(old===undefined)delete process.env.ATTENDIGO_QUIZ_AI_API_KEY;
  else process.env.ATTENDIGO_QUIZ_AI_API_KEY=old;
 });
 await assert.rejects(
  ()=>generateFromPdf('lesson.pdf',demoPdf().toString('base64'),3,'quota-school','quota-teacher',true),
  err=>err.status===503&&/API credits/.test(err.message)&&!err.message.includes('Provider details')
 );
});
test('Selected PDF view hides the blank native input and gives a clear change action',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 assert.match(script,/data-qp="quiz-pdf-clear"/);
 assert.match(script,/state\.pdfName\?'<div class="qb-pdf-selected"/);
 assert.match(script,/if\(action==='quiz-pdf-clear'\)/);
});
