'use strict';
// This is a ONE-TIME opt-in diagnostic. Never exposed through HTTP.
// It calls only Cloudflare-hosted Workers AI, without paid-provider fallback.
// The sample contains invented coordinate values, NOT student or school data.
const {evaluate}=require('./quickplay-cloudflare-evaluate.cjs');
const {mathGraphPng,mathLessonPdf}=require('./quickplay-cloudflare-math-fixtures.cjs');
const MODEL='@cf/google/gemma-4-26b-a4b-it';
async function main(){
 if(process.env.ATTENDIGO_CF_EVAL_ONCE!=='1')return;
 const service=process.env.RENDER_SERVICE_NAME||'';
 const sid=process.env.RENDER_SERVICE_ID||'';
 if(service!=='attendigo-staging'&&sid!=='srv-dbvkgbu1egvs73aiivi0'){
  console.log('[CF-MATH-EVAL] skipped_not_staging');
  return;
 }
 const accountId=process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID;
 const token=process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN;
 if(!accountId||!token){
  console.log('[CF-MATH-EVAL] missing_credentials');
  return;
 }
 const requested=process.env.ATTENDIGO_CF_EVAL_KIND||'both';
 if(!['both','pdf','image'].includes(requested)){
  console.log('[CF-MATH-EVAL] unsupported_test_kind');return;
 }
 const tests=[
  ...(requested==='both'||requested==='pdf'?[{kind:'pdf',name:'synthetic-grade8-line.pdf',bytes:mathLessonPdf()}]:[]),
  ...(requested==='both'||requested==='image'?[{kind:'image',name:'synthetic-coordinate-line.png',bytes:mathGraphPng()}]:[])
 ];
 for(const item of tests){
  try{
   const out=await evaluate({
    accountId,token,model:MODEL,...item,count:3
   });
   const summary=out.questions.map((q,index)=>({
    number:index+1,
    question:q.prompt.slice(0,180),
    answer:q.choices[q.correctIndex].slice(0,110),
    reasoning:q.explanation.slice(0,180)
   }));
   console.log('[CF-MATH-EVAL] '+JSON.stringify({
    kind:item.kind,status:'success',questionCount:out.questions.length,
    model:MODEL,elapsedMs:out.elapsedMs,summary
   }));
  }catch(err){
   // Do not log raw upstream responses or request data; the evaluator already
   // maps provider errors to generic safe messages.
   console.log('[CF-MATH-EVAL] '+JSON.stringify({
    kind:item.kind,status:'failed',
    reason:String(err?.message||'Unexpected evaluation error').slice(0,180)
   }));
  }
 }
 console.log('[CF-MATH-EVAL] '+JSON.stringify({finished:true,trials:tests.length,paidFallback:false}));
}
if(require.main===module){
 main().catch(()=>{console.log('[CF-MATH-EVAL] unexpected_failure');process.exitCode=1;});
}
module.exports={main};
