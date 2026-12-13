'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {packs}=require('../quickplay-quiz-staging');
const {evaluate,setup,looksLikeImage,responseError,parseQuestions,modelText,DEFAULT_MODEL}=require('../scripts/quickplay-cloudflare-evaluate.cjs');

const ACCOUNT='0123456789abcdef0123456789abcdef';
const TOKEN='synthetic-fixture-token-not-live';
const pdf=Buffer.from([
 '%PDF-1.4','1 0 obj','<< /Type /Catalog /Pages 2 0 R >>','endobj',
 '2 0 obj','<< /Type /Pages /Count 0 >>','endobj',
 'trailer','<< /Root 1 0 R >>','startxref','20','%%EOF'
].join('\n'));
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9rV+B/8AAAAASUVORK5CYII=','base64');
const questions=packs[0].questions.slice(0,3);

test('Only Cloudflare-hosted reviewed zero-retention models and a private API token are supported',()=>{
 assert.throws(()=>setup({accountId:ACCOUNT,token:'',model:DEFAULT_MODEL}),/TOKEN privately/);
 assert.throws(()=>setup({accountId:'abc',token:TOKEN,model:DEFAULT_MODEL}),/account ID/);
 assert.throws(()=>setup({accountId:ACCOUNT,token:TOKEN,model:'google/gemini-3-flash'}),/Unsupported model/);
 assert.equal(setup({accountId:ACCOUNT,token:TOKEN}).model,DEFAULT_MODEL);
 assert.match(responseError(429,'PDF').message,/No paid fallback/);
});
test('Image bytes must really be small PNG/JPEG, not remote URLs or disguised files',()=>{
 assert.equal(looksLikeImage(image,'illustration.png'),'image/png');
 assert.throws(()=>looksLikeImage(Buffer.from('http://image'), 'graph.png'),/PNG or JPEG/);
 assert.throws(()=>looksLikeImage(image,'graph.pdf'),/filename and contents/);
});
test('Cloudflare PDF experiment converts a temporary PDF to text, then calls hosted AI; never claims to see graphs',async()=>{
 const calls=[];
 const mock=async(url,opts)=>{
  calls.push({url,opts});
  if(url.endsWith('/ai/tomarkdown')){
   assert.equal(opts.headers.Authorization,'Bearer '+TOKEN);
   assert.equal(opts.body.get('files').name,'sample-lesson.pdf');
   assert.equal(opts.body.get('conversionOptions'),JSON.stringify({pdf:{metadata:false}}));
   return {ok:true,json:async()=>({success:true,result:[{
    name:'sample-lesson.pdf',mimeType:'application/pdf',format:'markdown',
    data:'A quadratic curve y = x^2 passes through (0,0). The PDF also includes a graph not represented in the text.'
   }]})};
  }
  assert.match(url,/\/ai\/run\/@cf\/google\/gemma-4-26b-a4b-it$/);
  const body=JSON.parse(opts.body);
  assert.match(body.messages[1].content,/quadratic curve/);
  assert.match(body.messages[0].content,/Graph.*NOT included/i);
  assert.doesNotMatch(url,/openai|gemini/);
  return {ok:true,json:async()=>({success:true,result:{
   response:JSON.stringify({questions}),usage:{prompt_tokens:90}
  }})};
 };
 const out=await evaluate({
  accountId:ACCOUNT,token:TOKEN,kind:'pdf',name:'sample-lesson.pdf',bytes:pdf,count:3,fetchImpl:mock
 });
 assert.equal(out.questions.length,3);
 assert.match(out.note,/PDF text only/);
 assert.equal(calls.length,2);
});
test('Cloudflare graph experiment sends an actual PNG to the vision model, not a PDF-to-text summary',async()=>{
 const calls=[];
 const mock=async(url,opts)=>{
  calls.push({url,opts});
  const body=JSON.parse(opts.body);
  assert.equal(body.chat_template_kwargs.enable_thinking,false,'Gemma should not exhaust output tokens on invisible reasoning');
  assert.equal(body.response_format.type,'json_object');
  assert.equal(body.max_completion_tokens,2300);
  assert.equal(body.max_tokens,undefined);
  const parts=body.messages[1].content;
  assert.equal(parts[0].type,'text');
  assert.equal(parts[1].type,'image_url');
  assert.equal(parts[1].image_url.url,'data:image/png;base64,'+image.toString('base64'));
  return {ok:true,json:async()=>({success:true,result:{
   response:JSON.stringify({questions})
  }})};
 };
 const out=await evaluate({
  accountId:ACCOUNT,token:TOKEN,kind:'image',name:'graph.png',bytes:image,count:3,fetchImpl:mock
 });
 assert.match(out.note,/manual inspection/);
 assert.equal(out.questions.length,3);
 assert.equal(calls.length,1);
});
test('PDF without extractable text refuses to invent questions based on invisible diagrams',async()=>{
 let calls=0;
 await assert.rejects(
  evaluate({accountId:ACCOUNT,token:TOKEN,kind:'pdf',name:'lesson.pdf',bytes:pdf,
   fetchImpl:async()=>{
    calls++;
    return {ok:true,json:async()=>({success:true,result:[{
     mimeType:'application/pdf',format:'markdown',data:'   '
    }]})};
   }}),
  /no readable lesson text/
 );
 assert.equal(calls,1,'no model call if conversion is empty');
});
test('Cloudflare free quota errors never trigger a retry or paid provider call',async()=>{
 let calls=0;
 await assert.rejects(
  evaluate({accountId:ACCOUNT,token:TOKEN,kind:'image',name:'chart.png',bytes:image,
   fetchImpl:async(url)=>{
    calls++;
    assert.match(url,/api.cloudflare.com/);
    return {ok:false,status:429,json:async()=>({success:false})};
   }}),
  /free quota or rate limit/
 );
 assert.equal(calls,1);
});
test('Invalid machine generated answers cannot be used as a quiz',()=>{
 assert.throws(()=>parseQuestions('not JSON',3),/invalid quiz JSON/);
 assert.throws(()=>parseQuestions(JSON.stringify({questions:[{
  prompt:'Q',choices:['A','A','B','C'],correctIndex:0,explanation:'Wrong'
 }]}),3),/invalid question structure/);
 assert.equal(parseQuestions(JSON.stringify({questions}),3).length,3);
});

test('Cloudflare Gemma 4 chat-choice envelope is extracted without raw output or credentials in logs',()=>{
 const lesson=JSON.stringify({questions});
 assert.equal(modelText({result:{response:lesson}}),lesson);
 assert.equal(modelText({result:{choices:[{message:{content:lesson}}]}}),lesson);
 assert.equal(modelText({result:{choices:[{message:{content:[{type:'text',text:lesson}]}}]}}),lesson);
 assert.equal(modelText({result:{output_text:lesson}}),lesson);
 assert.throws(()=>modelText({result:{unknown_field:'PRIVATE_API_TOKEN_SHOULD_NOT_APPEAR'}}),
  e=>/unsupported response envelope/.test(e.message)&&!e.message.includes('PRIVATE_API_TOKEN'));
});
test('Cloudflare image evaluation handles OpenAI-compatible choices payload for Gemma 4',async()=>{
 const sample=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9rV+B/8AAAAASUVORK5CYII=','base64');
 const fetchImpl=async()=>({ok:true,json:async()=>({success:true,result:{
  choices:[{message:{role:'assistant',content:JSON.stringify({questions})}}],
  usage:{input_tokens:100,output_tokens:400}
 }})});
 const out=await evaluate({accountId:ACCOUNT,token:TOKEN,kind:'image',
  name:'graph.png',bytes:sample,count:3,fetchImpl});
 assert.equal(out.questions.length,3);
 assert.equal(out.usage.output_tokens,400);
});

test('A provider finish_reason of length blocks an incomplete visual quiz',async()=>{
 const sample=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9rV+B/8AAAAASUVORK5CYII=','base64');
 await assert.rejects(()=>evaluate({accountId:ACCOUNT,token:TOKEN,kind:'image',
  name:'example.png',bytes:sample,count:3,
  fetchImpl:async()=>({ok:true,json:async()=>({success:true,result:{
   choices:[{finish_reason:'length',message:{content:null}}],
   usage:{completion_tokens:2300}
  }})})
 }),/reached the answer token limit/);
});
