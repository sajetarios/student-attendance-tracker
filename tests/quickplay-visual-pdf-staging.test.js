'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {validate}=require('../quickplay-quiz-staging');
const visual=require('../quickplay-cloudflare-visual-staging');

const jpeg=Buffer.concat([
 Buffer.from('ffd8ffe000104a46494600010100000100010000','hex'),
 Buffer.alloc(260,0x23),
 Buffer.from('ffd9','hex')
]);
const url='data:image/jpeg;base64,'+jpeg.toString('base64');
const pages=[{pageNumber:1,imageData:url,text:'Grade 8 Linear Graphs. P(0,1) and Q(2,5). Slope = 2.'}];
const region={left:140,top:140,right:800,bottom:720};
const design={kind:'coordinate',title:'Linear graph',xMin:-4,xMax:5,yMin:-4,yMax:6,xStep:1,yStep:1,xLabel:'x',yLabel:'y',points:[{x:0,y:1,label:'P'},{x:2,y:5,label:'Q'}],connect:true,closed:false};
const questions=[
 {prompt:'What are the coordinates of point $P$?',choices:['$(0,1)$','$(1,0)$','$(2,5)$','$(2,1)$'],correctIndex:0,explanation:'The graph shows $P$ at $(0,1)$.',sourcePage:1,crop:region,design},
 {prompt:'Which statement identifies the coordinates of $Q$?',choices:['$(1,5)$','$(2,5)$','$(5,2)$','$(0,2)$'],correctIndex:1,explanation:'The graph shows Q at (2,5).',sourcePage:1,crop:region,design},
 {prompt:'What is the gradient of the line through P and Q?',choices:['4','1','2','5'],correctIndex:2,explanation:'$m=\\frac{5-1}{2-0}=2$.',sourcePage:1,crop:region,design}
];
function setup(t){
 const saved=Object.fromEntries(['ATTENDIGO_QUIZ_VISUAL_PROVIDER','ATTENDIGO_VISUAL_UNIT_TEST','ATTENDIGO_CLOUDFLARE_ACCOUNT_ID',
 'ATTENDIGO_CLOUDFLARE_AI_TOKEN'].map(k=>[k,process.env[k]]));
 process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER='cloudflare';
 process.env.ATTENDIGO_VISUAL_UNIT_TEST='1';
 process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='0123456789abcdef0123456789abcdef';
 process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN='synthetic-only-test-secret';
 t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;});
}
test('visual quiz is disabled by default without explicit staging-only provider opt-in',()=>{
 const prior=process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER;
 delete process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER;
 try{assert.equal(visual.available(),false);}
 finally{if(prior===undefined)delete process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER;else process.env.ATTENDIGO_QUIZ_VISUAL_PROVIDER=prior;}
});
test('PDF snapshot validation enforces two JPEG pages, numeric page identity and strict size bounds',()=>{
 assert.equal(visual.validatePages(pages).length,1);
 assert.throws(()=>visual.validatePages([]),/Select 1 or 2/);
 assert.throws(()=>visual.validatePages([pages[0],pages[0]]),/distinct/);
 assert.throws(()=>visual.validatePages([{...pages[0],imageData:'data:text/html;base64,SGVsbG8='}]),/JPEG/);
 assert.throws(()=>visual.validatePages([{...pages[0],imageData:'data:image/jpeg;base64,ZmFrZQ=='}]),/valid JPEG/);
 assert.throws(()=>visual.validatePages([{...pages[0],imageData:'data:image/jpeg;base64,'+Buffer.alloc(200000).toString('base64')}]),/160 KB/);
 assert.throws(()=>visual.validatePages([{...pages[0],text:'s'.repeat(3000)}]),/too much/);
});
test('live session image validation rejects attacker URLs, HTML and oversized content',()=>{
 const good={mime:'image/jpeg',dataUrl:url,alt:'Lesson PDF page 1'};
 assert.deepEqual(visual.validateVisualData(good),good);
 assert.throws(()=>visual.validateVisualData({...good,dataUrl:'https://attacker.example/tracker.png'}),/JPEG/);
 assert.throws(()=>visual.validateVisualData({...good,alt:'<svg onload=alert(1)>'}),/safe image/);
 const q=validate(questions.map(q=>({prompt:q.prompt,choices:q.choices,correctIndex:q.correctIndex,explanation:q.explanation,visual:good})));
 assert.equal(q[0].visual.dataUrl,url);
});
test('Cloudflare gets only selected pages and generates grounded source-linked visual questions',async t=>{
 setup(t);
 const calls=[];
 const mock=async(endpoint,options)=>{
  calls.push({endpoint,options});
  const body=JSON.parse(options.body);
  assert.equal(body.messages[1].content[2].image_url.url,url);
  assert.match(body.messages[1].content[1].text,/P\(0,1\)/);
  assert.equal(body.chat_template_kwargs.enable_thinking,false);
  assert.equal(body.response_format.type,'json_object');
  assert.ok(!String(endpoint).includes('openai'));
  return {ok:true,json:async()=>({success:true,result:{
   choices:[{message:{role:'assistant',content:JSON.stringify({questions})},finish_reason:'stop'}]
  }})};
 };
 const output=await visual.generateVisual(pages,3,'visual-school','visual-teacher',true,mock);
 assert.equal(calls.length,1,'only one model request per generated quiz');
 assert.equal(output.length,3);
 assert.equal(output[0].visual,undefined,'original page never travels as the quiz image');
 assert.deepEqual(output[0].crop,region);
 assert.deepEqual(output[0].design,design);
 assert.equal(output[2].correctIndex,2);
 assert.equal(output[2].explanation,questions[2].explanation);
 assert.ok(!JSON.stringify(output).includes(url));
});
test('invalid or whole-page regions and unsafe or impossible designs require manual review',()=>{
 assert.deepEqual(visual.normalizeCrop(region),region);
 for(const bad of [null,{}, {left:0,top:0,right:1000,bottom:1000}, {...region,right:1}, {...region,top:-1}, {...region,left:'110'}])assert.equal(visual.normalizeCrop(bad),null);
 assert.deepEqual(visual.normalizeDesign(design),design);
 for(const bad of [null,{kind:'svg',html:'<script>'},{...design,xStep:0},{...design,points:[{x:999,y:1},{x:2,y:5}]},{kind:'pie',values:[{label:'A',value:-2},{label:'B',value:4}]}])assert.equal(visual.normalizeDesign(bad),null);
 const drafts=visual.parseQuiz(JSON.stringify({questions:questions.map(q=>({...q,crop:null,design:null}))}),pages,3,validate);
 assert.ok(drafts.every(q=>q.crop===null&&q.design===null&&q.visual===undefined));
});
test('no teacher consent means no model request even when page image is supplied',async t=>{
 setup(t);let called=false;
 await assert.rejects(()=>visual.generateVisual(pages,3,'consent-school','consent-teacher',false,async()=>{
  called=true;throw Error('should not call');}),err=>err.status===400&&/Confirm/.test(err.message));
 assert.equal(called,false);
});
test('invalid page provenance and incorrect question count block launch rather than inventing graphs',()=>{
 const wrong=questions.map(x=>({...x,sourcePage:33}));
 assert.throws(()=>visual.parseQuiz(JSON.stringify({questions:wrong}),pages,3,validate),/identify the relevant lesson page/);
 assert.throws(()=>visual.parseQuiz(JSON.stringify({questions:questions.slice(0,2)}),pages,3,validate),/Not enough reliable/);
 assert.throws(()=>visual.parseQuiz('not json',pages,3,validate),/invalid question data/);
});
test('Cloudflare quota failure never calls a paid provider or prints secret contents',async t=>{
 setup(t);let called=0;
 const previous=console.warn;let log='';
 console.warn=(...args)=>log+=args.join(' ');
 t.after(()=>{console.warn=previous;});
 await assert.rejects(()=>visual.generateVisual(pages,3,'quota-visual-school','quota-visual-teacher',true,async endpoint=>{
  called++;assert.match(endpoint,/api.cloudflare.com/);
  return {ok:false,status:429,json:async()=>({error:{message:'PRIVATE SECRET PDF CONTENT',code:429}})};
 }),e=>e.status===429&&/No paid fallback/.test(e.message));
 assert.equal(called,1);
 assert.doesNotMatch(log,/PRIVATE SECRET/);
});
test('native MathML rendering escapes untrusted scripts and displays fractions',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-math-staging.js'),'utf8');
 const context={window:{}};vm.runInNewContext(script,context);
 const html=context.window.AttendigoQuizMath.format('Find $m=\\frac{5-1}{2-0}$ <img src=x onerror=alert(1)>');
 assert.match(html,/<mfrac>/);
 assert.match(html,/<math/);
 assert.doesNotMatch(html,/<img/);
 assert.match(html,/&lt;img/);
 const exponent=context.window.AttendigoQuizMath.format('$x^2+1$');
 assert.match(exponent,/<msup>/);
});
test('teacher and student use the same visual data, but answer keys stay locked until reveal',()=>{
 const route=fs.readFileSync(path.join(__dirname,'../quickplay-staging-routes.js'),'utf8');
 const teacher=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 const student=fs.readFileSync(path.join(__dirname,'../public/quickplay-student-staging.js'),'utf8');
 const client=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 assert.match(route,/current\.visual\?\{visual:current\.visual\}/);
 assert.match(teacher,/visualImage\(q\?\.visual\)/);
 assert.match(student,/studentVisual\(q\.question\?\.visual\)/);
 assert.match(client,/pdfjs\/pdf\.mjs/);
 assert.match(client,/getTextContent/);
 assert.match(client,/toDataURL\('image\/jpeg'/);
 assert.match(teacher,/quiz-pdf-toggle/);
 assert.match(teacher,/quiz-approve/);
 assert.match(client,/ctx\.drawImage/);
 assert.match(client,/renderDesign/);
 assert.match(teacher,/quiz-crop-save/);
});

test('visual PDF upload allows 25 MiB locally without raising the provider image limit',()=>{
 const client=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 const route=fs.readFileSync(path.join(__dirname,'../quickplay-staging-routes.js'),'utf8');
 assert.match(client,/MAX_FILE=25\*1024\*1024,MAX_PAGE_BYTES=160\*1024/);
 assert.match(route,/maxPdfBytes:visualSource\.available\(\)\?25\*1024\*1024:quizSource\.MAX_PDF_BYTES/);
});
