'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {packs,generate,hasAi}=require('../quickplay-quiz-staging');
const visual=require('../quickplay-cloudflare-visual-staging');
const fs=require('node:fs');
const path=require('node:path');
function setup(t){
 const keys=['ATTENDIGO_QUIZ_VISUAL_PROVIDER','ATTENDIGO_VISUAL_UNIT_TEST','ATTENDIGO_CLOUDFLARE_ACCOUNT_ID','ATTENDIGO_CLOUDFLARE_AI_TOKEN'];
 const old=Object.fromEntries(keys.map(k=>[k,process.env[k]])),fetchBefore=global.fetch;
 Object.assign(process.env,{ATTENDIGO_QUIZ_VISUAL_PROVIDER:'cloudflare',ATTENDIGO_VISUAL_UNIT_TEST:'1',ATTENDIGO_CLOUDFLARE_ACCOUNT_ID:'0123456789abcdef0123456789abcdef',ATTENDIGO_CLOUDFLARE_AI_TOKEN:'synthetic-only-test-secret'});
 t.after(()=>{global.fetch=fetchBefore;for(const [k,value] of Object.entries(old))if(value===undefined)delete process.env[k];else process.env[k]=value;});
}
const response=questions=>({ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions})}}]}})});
test('topic and PDF share one Cloudflare opt-in; no separate provider key',async t=>{
 setup(t);delete process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER;
 assert.equal(hasAi(),false);
 await assert.rejects(()=>generate('Fractions',3,'disabled','teacher'),e=>e.status===503);
 process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
 assert.equal(hasAi(),true);
 assert.equal(visual.available(),true);
});
test('topic generation uses only Cloudflare and structured output; prior prompts are bounded and sanitized',async t=>{
 setup(t);const calls=[];
 global.fetch=async(url,options)=>{calls.push({url,body:JSON.parse(options.body),headers:options.headers});return response(packs[0].questions.slice(0,3));};
 const result=await generate('Fractions',3,'topic-school','topic-teacher',['Previously drafted question','student@example.com']);
 assert.equal(result.length,3);assert.equal(calls.length,1);
 assert.match(calls[0].url,/^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\//);
 assert.equal(calls[0].body.response_format.type,'json_object');
 assert.equal(calls[0].body.max_completion_tokens,2400);
 assert.equal(calls[0].body.chat_template_kwargs.enable_thinking,false);
 assert.deepEqual(JSON.parse(calls[0].body.messages[1].content),{topic:'Fractions',priorPrompts:['Previously drafted question']});
 assert.match(calls[0].headers.Authorization,/Bearer synthetic-only-test-secret/);
});
test('topic generation rejects private topics and invalid counts without contacting AI',async t=>{
 setup(t);let called=false;global.fetch=()=>{called=true;throw Error('not expected');};
 await assert.rejects(()=>generate('student@example.com',3,'private','teacher'),e=>e.status===400);
 await assert.rejects(()=>generate('Fractions',11,'private','teacher'),e=>e.status===400);
 assert.equal(called,false);
});
test('same-teacher concurrency, bounded quota and retry metadata prevent excess requests',async t=>{
 setup(t);let done;
 global.fetch=()=>new Promise(resolve=>{done=()=>resolve(response(packs[0].questions.slice(0,3)));});
 const first=generate('Fractions',3,'concurrency','teacher');
 await assert.rejects(()=>generate('Fractions',3,'concurrency','teacher'),e=>e.status===429);
 done();assert.equal((await first).length,3);
 global.fetch=async()=>response(packs[0].questions.slice(0,3));
 for(let i=0;i<9;i++)await generate('Fractions',3,'concurrency','teacher');
 await assert.rejects(()=>generate('Fractions',3,'concurrency','teacher'),e=>e.status===429&&e.retryAfterMs>0&&e.retryAfterMs<=60000&&e.limitType==='local-rate');
});
test('Cloudflare upstream quota fails closed with no paid fallback or secret disclosure',async t=>{
 setup(t);let calls=0;global.fetch=async()=>{calls++;return {ok:false,status:429,json:async()=>({errors:[{code:1234,message:'PRIVATE SECRET'}]})};};
 await assert.rejects(()=>generate('Fractions',3,'quota','teacher'),e=>e.status===429&&/No paid fallback/.test(e.message)&&!e.message.includes('PRIVATE SECRET')&&!e.retryAfterMs);
 assert.equal(calls,1);
});
test('raw-PDF provider retired; client runs cancellable one-click batches and shows real progress',()=>{
 const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
 const source=read('public/quickplay-quiz-battle-staging.js'),route=read('quickplay-staging-routes.js'),server=read('quickplay-quiz-staging.js');
 assert.match(source,/AI by Topic/);assert.match(source,/AI from PDF/);
 assert.match(source,/data-qb-pdf-consent/);assert.match(source,/data-qb-pdf-file/);
 assert.match(source,/while\(activeGeneration\(job\)/);
 assert.match(source,/quiz-stop-generation/);assert.match(source,/retryAfterMs/);
 assert.match(source,/qb-generation-panel/);assert.match(source,/data-qb-duration/);
 assert.doesNotMatch(source,/pdfBase64|api\.openai\.com|OpenAI credits/);
 assert.doesNotMatch(server,/api\.openai\.com|ATTENDIGO_QUIZ_AI_API_KEY/);
 assert.match(route,/fail\(410,'Raw PDF upload has been retired/);
 assert.match(source,/data-qp="quiz-pdf-clear"/);
 assert.match(source,/state\.pdfName\?'<div class="qb-pdf-selected"/);
 assert.match(source,/if\(action==='quiz-pdf-clear'\)/);
});
