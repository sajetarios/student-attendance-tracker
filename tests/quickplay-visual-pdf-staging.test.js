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
 {prompt:'What are the coordinates of point $P$?',choices:['$(0,1)$','$(1,0)$','$(2,5)$','$(2,1)$'],correctIndex:0,explanation:'The graph shows $P$ at $(0,1)$.',sourcePage:1,visualKind:'diagram',crop:region,design},
 {prompt:'Which statement identifies the coordinates of $Q$?',choices:['$(1,5)$','$(2,5)$','$(5,2)$','$(0,2)$'],correctIndex:1,explanation:'The graph shows Q at (2,5).',sourcePage:1,visualKind:'diagram',crop:region,design},
 {prompt:'What is the gradient of the line through P and Q?',choices:['4','1','2','5'],correctIndex:2,explanation:'$m=\\frac{5-1}{2-0}=2$.',sourcePage:1,visualKind:'diagram',crop:region,design}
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
 assert.equal(output[0].design,null,'essential figure cannot be reconstructed');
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
 assert.match(route,/maxPdfBytes:25\*1024\*1024/);
});

test('plain PDF quiz questions ignore model-supplied crops and diagrams, including clipped answer lists',()=>{
 const textQuestion={prompt:'Who founded the nationalistic newspaper in 1882?',choices:['Person A','Person B','Person C','Person D'],correctIndex:0,explanation:'Synthetic lesson fact.',sourcePage:1,visualKind:'text',crop:region,design};
 const implicit={...textQuestion,prompt:'What type of article presents facts and events?',visualKind:undefined};
 const graphQuestion={...questions[0],prompt:'According to the graph shown, what is the coordinate of point P?',visualKind:'text',crop:region,design};
 const parsed=visual.parseQuiz(JSON.stringify({questions:[textQuestion,implicit,graphQuestion]}),pages,3,validate);
 for(const q of parsed.slice(0,2)){assert.equal(q.visualKind,'text');assert.equal(q.crop,null);assert.equal(q.design,null);assert.equal(q.visual,undefined);}
 assert.equal(parsed[2].visualKind,'diagram');assert.equal(parsed[2].design,null);
});
test('PDF client automatically prepares source figures privately and requires explicit verification before launch',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 const block=script.slice(script.indexOf('async function prepareVisualDraft'),script.indexOf('const math='));
 assert.match(block,/visualRequired:visualKind==='diagram'/);
 assert.match(block,/if\(src\.visualHelpful&&src\.redesign\)q\.visual=src\.redesign/);
 assert.match(block,/suggestFigureCrops\?\.\(src\.imageData,src\.crop\)/);
 assert.match(block,/const region=advice\?\.recommended\|\|src\.crop/);
 assert.match(block,/prepareSourceIllustration\(src,region,doc\)/);
 assert.match(block,/src\.crop=region;src\.cropOptions=advice\?\.options\|\|\[\]/);
 assert.match(block,/src\.prepared=prepared\.visual/);
 assert.doesNotMatch(block,/q\.visual=src\.prepared/);
 assert.match(script,/q\.visual=src\.original=src\.prepared;src\.visualVerified=true/);
 assert.match(script,/sameCrop\(region,src\.crop\)/);
 assert.match(script,/quiz-crop-preview/);
 assert.match(script,/doc\.getFigure\(src\.pageNumber,region\)/);
 assert.match(script,/engine\.cropImage\(src\.imageData,region\)/);
 assert.match(script,/src\?\.visualRequired&&\(!src\.visualVerified\|\|!safeVisual\(q\.visual\)\|\|q\.visual!==src\.original\)/);
 assert.match(script,/data-qb-crop-confirm/);
 assert.match(script,/quiz-visual-remove/);
 assert.match(script,/cropVersion:2/);
 const route=fs.readFileSync(path.join(__dirname,'../quickplay-staging-routes.js'),'utf8');
 assert.match(route,/cropVersion!==2/);
});

test('fast text PDF validates up to six pages and rejects image, missing text and personal identifiers',()=>{
 const lesson=Array.from({length:6},(_,i)=>({pageNumber:i+1,text:'The slope of a straight line is the rise divided by the run.'}));
 assert.equal(visual.validateTextPages(lesson).length,6);
 assert.throws(()=>visual.validateTextPages([...lesson,{...lesson[0],pageNumber:7}]),/one to six/);
 assert.throws(()=>visual.validateTextPages([{...lesson[0],imageData:'data:image/jpeg;base64,abc'}]),/extracted text only/);
 assert.throws(()=>visual.validateTextPages([{pageNumber:1,text:'Scanned'}]),/insufficient selectable text/);
 assert.throws(()=>visual.validateTextPages([{pageNumber:1,text:'Confidential student identifier 123456789012'}]),/personal identifiers/);
});
test('one fast text request generates ten validated native questions without image input',async t=>{
 setup(t);
 const lesson=[{pageNumber:1,text:'The slope of a straight line measures the rate of change. It is rise divided by run.'}];
 const fixture=Array.from({length:10},(_,i)=>({prompt:'Which definition describes slope? Item '+(i+1),choices:['Rate of change','Area','Volume','Perimeter'],correctIndex:0,explanation:'Slope is rise divided by run.',sourcePage:1,visualKind:'text',crop:region,design}));
 let calls=0;
 const mock=async(url,options)=>{calls++;assert.match(url,/api.cloudflare.com/);const body=JSON.parse(options.body);const input=JSON.parse(body.messages[1].content);assert.deepEqual(input.pages,lesson);assert.equal(body.chat_template_kwargs.enable_thinking,false);assert.ok(!options.body.includes('image_url'));return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:fixture})}}]}})};};
 await assert.rejects(()=>visual.generateTextPdf(lesson,10,'text-school','text-teacher',false,mock),/Confirm/);
 const out=await visual.generateTextPdf(lesson,10,'text-school','text-teacher',true,mock);
 assert.equal(calls,1);assert.equal(out.length,10);
 assert.ok(out.every(q=>q.visualKind==='text'&&q.sourcePage===1&&!q.visual&&!q.crop&&!q.design));
});
test('fast text and topic share the rolling one-minute safety window',async t=>{
 setup(t);const lesson=[{pageNumber:1,text:'A straight line has a constant slope measured as rise over run.'}];const fixture={prompt:'What measures the rate of change of a line?',choices:['Slope','Area','Volume','Length'],correctIndex:0,explanation:'Slope measures rate of change.',sourcePage:1};
 const mock=async()=>({ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:[fixture]})}}]}})});
 for(let n=0;n<10;n++)await visual.generateTextPdf(lesson,1,'text-quota-school','text-quota-teacher',true,mock);
 await assert.rejects(()=>visual.generateTopic('Slope',1,'text-quota-school','text-quota-teacher',mock),e=>e.status===429&&e.retryAfterMs>0);
});

test('adaptive local document recognition preserves graphics, scans and uncertain pages',()=>{
 const vm=require('node:vm'),context={window:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8'),context);
 const engine=context.window.AttendigoVisualPdfStaging,ops={constructPath:91,paintImageXObject:85};
 const prose='A lesson describes the causes of a natural event. '.repeat(4);
 assert.equal(engine.classifyPage(prose,[],ops).kind,'text');
 assert.equal(engine.classifyPage(prose,[91],ops).kind,'visual');
 assert.equal(engine.classifyPage(prose,[85],ops).kind,'visual');
 assert.equal(engine.classifyPage('Short scanned page',[],ops).kind,'visual');
 assert.equal(engine.classifyPage(prose+' Refer to the graph below.',[],ops).kind,'visual');
 assert.equal(engine.classifyPage(prose,null,ops).kind,'visual');
 const analyzed=[{pageNumber:1,kind:'text'},{pageNumber:2,kind:'visual'},{pageNumber:3,kind:'text'},{pageNumber:4,kind:'visual'}];
 const groups=JSON.parse(JSON.stringify(engine.smartGroups(analyzed)));
 assert.deepEqual(groups,[{kind:'text',pages:[1,3]},{kind:'visual',pages:[2,4]}]);
 assert.ok(engine.smartGroups(analyzed,'visual').every(x=>x.kind==='visual'));
});
test('direct import uses explicit complete answer keys, never guesses or imports graphics',()=>{
 const vm=require('node:vm'),context={window:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8'),context);
 const engine=context.window.AttendigoVisualPdfStaging;
 const page={pageNumber:1,hasGraphics:false,lines:['1. What is the primary source of energy for photosynthesis?','A. Water','B. Sunlight','C. Soil','D. Oxygen','2. What gas do plants release during photosynthesis?','A. Nitrogen','B. Hydrogen','C. Oxygen','D. Helium','Answer Key','1. B 2. C']};
 const imported=engine.importKeyedQuiz([page]);
 assert.equal(imported.length,2);assert.equal(imported[0].correctIndex,1);assert.equal(imported[1].correctIndex,2);
 assert.equal(engine.importKeyedQuiz([{...page,hasGraphics:true}]).length,0);
 assert.equal(engine.importKeyedQuiz([{...page,lines:page.lines.slice(0,-2)}]).length,0);
 assert.equal(engine.importKeyedQuiz([{...page,lines:[...page.lines.slice(0,-1),'1. B']}]).length,0);
});
test('helpful structured illustration may enrich a text lesson without an image upload',async t=>{
 setup(t);
 const lesson=[{pageNumber:1,text:'The water cycle includes evaporation, condensation, precipitation and collection.'}];
 const q={prompt:'Which change occurs during evaporation?',choices:['Liquid becomes vapor','Vapor becomes liquid','Ice becomes liquid','Water becomes ice'],correctIndex:0,explanation:'Evaporation converts liquid water into vapor.',sourcePage:1,visualKind:'helpful',design:{kind:'process',title:'Water cycle',steps:['Evaporation','Condensation','Precipitation','Collection']}};
 const mock=async(url,options)=>{assert.ok(!options.body.includes('image_url'));return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:[q]})}}]}})};};
 const out=await visual.generateTextPdf(lesson,1,'helpful-school','helpful-teacher',true,mock,[],{style:'auto',difficulty:'application'});
 assert.equal(out[0].visualKind,'helpful');assert.equal(out[0].design.kind,'process');assert.equal(out[0].crop,undefined);
 const fast=await visual.generateTextPdf(lesson,1,'helpful-school','helpful-teacher',true,mock,[],{style:'text'});
 assert.equal(fast[0].visualKind,'text');assert.equal(fast[0].design,undefined);
});

test('ten illustrated pages complete five sequential visual requests without an artificial cooldown',async t=>{
 setup(t);const used=[];
 for(let n=0;n<5;n++){
  const selected=[{...pages[0],pageNumber:n*2+1},{...pages[0],pageNumber:n*2+2}];
  const mock=async(_url,options)=>{
   const content=JSON.parse(options.body).messages[1].content;
   assert.equal(content.filter(c=>c.type==='image_url').length,2);
   used.push(...selected.map(p=>p.pageNumber));
   const output=questions.slice(0,2).map((q,i)=>({...q,sourcePage:selected[i].pageNumber}));
   return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:output})}}]}})};
  };
  const out=await visual.generateVisual(selected,2,'ten-page-school','ten-page-teacher',true,mock);
  assert.equal(out.length,2);assert.ok(out.every(q=>q.design===null&&q.visualKind==='diagram'));
 }
 assert.deepEqual(used,[1,2,3,4,5,6,7,8,9,10]);
});

test('essential source references override the model label across subjects and discard lossy design',()=>{
 const stems=[
  "According to the 'Origin of Insurance Securities' pie chart, what is the US percentage?",
  "Which sector has the highest stocks in the grouped bar chart?",
  "Based on the table above, which value is greatest?",
  "Which region is marked on the map?",
  "Which figure completes the sequence?",
  "Observe the circuit diagram. Which component is missing?",
  "What is the value shown on the number line?",
  "Which label is indicated in the anatomical cross-section?"
 ];
 for(const prompt of stems){
  const item={...questions[0],prompt,visualKind:'text',design,crop:region};
  const q=visual.parseQuiz(JSON.stringify({questions:[item]}),pages,1,validate)[0];
  assert.equal(q.visualKind,'diagram',prompt);
  assert.equal(q.design,null,prompt);
  assert.deepEqual(q.crop,region,prompt);
 }
 for(const prompt of ['What type of graph displays proportions?','Which definition describes a circuit?','Which fraction is equivalent to one half?']){
  const item={...questions[0],prompt,visualKind:'text',design,crop:region};
  const q=visual.parseQuiz(JSON.stringify({questions:[item]}),pages,1,validate)[0];
  assert.equal(q.visualKind,'text',prompt);
  assert.equal(q.design,null,prompt);
 }
 assert.equal(visual.normalizeDesign({kind:'bar',title:'Securities',values:[{label:'Audit',value:33},{label:'IT',value:15}],series:[{name:'Stocks'},{name:'Bonds'}]}),null);
});

test('PDF thumbnails avoid text extraction, oversized snapshots render once, and concurrent page reads coalesce',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 const rendered=[],encoded=[],extracted=[];
 const pdf={numPages:2,destroy:async()=>{},getPage:async n=>({
  getViewport:({scale})=>({width:600*scale,height:800*scale}),
  getTextContent:async()=>{extracted.push(n);return {items:[{str:'Complete source lesson text'}]};},
  render:({canvas})=>{rendered.push({n,width:canvas.width});return {promise:Promise.resolve()};},
  cleanup(){}
 })};
 const context={window:{fakePdfjs:{GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.resolve(pdf)})}},Uint8Array,
  document:{createElement:()=>({width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}}),
   toDataURL(){encoded.push(this.width);return this.width>800?'data:image/jpeg;base64,'+'A'.repeat(240000):url;}})}};
 vm.runInNewContext(source.replace("import('/vendor/attendigo/pdfjs/pdf.mjs')","Promise.resolve(window.fakePdfjs)"),context);
 const engine=context.window.AttendigoVisualPdfStaging;
 const bytes=new Uint8Array(100);bytes.set([37,80,68,70,45]);
 const doc=await engine.load({name:'lesson.pdf',size:100,arrayBuffer:async()=>bytes.buffer});
 await Promise.all([doc.getThumbnail(1),doc.getThumbnail(1)]);
 assert.equal(rendered.length,1);assert.ok(rendered[0].width<=340);
 assert.equal(extracted.length,0,'gallery must not parse full source text');
 const [a,b]=await Promise.all([doc.getPage(1),doc.getPage(1)]);
 assert.equal(a,b,'in-flight requests share one result');
 assert.equal(rendered.length,2,'one PDF render for full-size source, even after JPEG limit retry');
 assert.ok(encoded.length>=3,'oversized snapshot is encoded again from the existing bitmap');
 assert.equal(extracted.length,1);
 assert.equal(a.text,'Complete source lesson text');
 await doc.getText(1);assert.equal(extracted.length,1);
 await doc.destroy();
 assert.throws(()=>doc.getPage(1),/valid lesson page/);
});

// Regression: valid questions survive a sibling rejected by the strict quiz validator.
test('visual generation keeps valid drafts when one generated item is invalid',async t=>{
 setup(t);let calls=0;
 const mock=async()=>{calls++;return {ok:true,json:async()=>({success:true,result:{choices:[{message:{content:JSON.stringify({questions:[questions[0],{...questions[1],choices:['same','same','third','fourth']},questions[2]]})},finish_reason:'stop'}]}})};};
 const out=await visual.generateVisual(pages,3,'partial-visual-school','partial-visual-teacher',true,mock);
 assert.equal(calls,1);assert.equal(out.length,2);assert.deepEqual(out.map(q=>q.prompt),[questions[0].prompt,questions[2].prompt]);
 assert.ok(out.every(q=>q.sourcePage===1&&q.crop&&q.design===null));
});
test('visual generation retries unusable model output once with a smaller batch',async t=>{
 setup(t);let calls=0;
 const mock=async(_,request)=>{
  calls++;const body=JSON.parse(request.body);assert.match(body.messages[1].content[0].text,calls===1?/Create exactly 3 grounded/:/Create exactly 1 grounded/);
  return {ok:true,json:async()=>({success:true,result:{choices:[{message:{content:JSON.stringify({questions:calls===1?questions.map(q=>({...q,correctIndex:4})):[questions[0]]})},finish_reason:'stop'}]}})};
 };
 const out=await visual.generateVisual(pages,3,'retry-visual-school','retry-visual-teacher',true,mock);
 assert.equal(calls,2);assert.equal(out.length,1);assert.equal(out[0].correctIndex,0);
});


test('native figure rendering clips the original PDF at higher resolution within protected canvas and image limits',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 const rendered=[];
 const pdf={numPages:1,destroy:async()=>{},getPage:async()=>({
  getViewport:({scale})=>({width:600*scale,height:800*scale}),
  render:({canvas,viewport,transform})=>{rendered.push({width:canvas.width,height:canvas.height,viewport,transform});return {promise:Promise.resolve()};},
  cleanup(){}
 })};
 const context={window:{fakePdfjs:{GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.resolve(pdf)})}},Uint8Array,
  document:{createElement:()=>({width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}}),toDataURL:()=>url})}};
 vm.runInNewContext(source.replace("import('/vendor/attendigo/pdfjs/pdf.mjs')","Promise.resolve(window.fakePdfjs)"),context);
 const bytes=new Uint8Array(100);bytes.set([37,80,68,70,45]);
 const doc=await context.window.AttendigoVisualPdfStaging.load({name:'lesson.pdf',size:100,arrayBuffer:async()=>bytes.buffer});
 const crop={left:200,top:250,right:600,bottom:750};
 assert.equal(await doc.getFigure(1,crop),url);
 assert.equal(rendered.length,1);
 const frame=rendered[0];assert.ok(frame.width>600*.4&&frame.height>800*.5,'native PDF region is rendered at a higher scale');
 assert.ok(frame.width*frame.height<=1700000);
 assert.deepEqual(Array.from(frame.transform),[1,0,0,1,-Math.floor(frame.viewport.width*.2),-Math.floor(frame.viewport.height*.25)]);
 assert.ok(Math.abs(frame.width/frame.height-.6)<.01,'aspect ratio is preserved');
 await assert.rejects(()=>doc.getFigure(1,{left:0,top:0,right:1000,bottom:1000}),/valid illustration region/);
 await doc.destroy();
 await assert.rejects(()=>doc.getFigure(1,crop),/valid lesson page/);
});

test('visual, text-PDF, and topic batches recover valid items from prose-wrapped, over-count, or partially invalid AI outputs',async t=>{
 setup(t);
 // Over-count visual batch wrapped in prose keeps first count valid items in 1 call (no wasted retry).
 let visualCalls=0;
 const overCount=[questions[0],questions[1],questions[2],{...questions[0],prompt:'What is the y-intercept shown in the coordinate graph?'}];
 const visualMock=async()=>{visualCalls++;return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:'Here are the questions:\n'+JSON.stringify({questions:overCount})+'\nDone.'}}]}})};};
 const vOut=await visual.generateVisual(pages,3,'overcount-school','overcount-teacher',true,visualMock);
 assert.equal(visualCalls,1);assert.equal(vOut.length,3);
 // Text-PDF batch with 1 malformed sibling + 1 accidental diagram item still preserves valid text questions.
 const lesson=[{pageNumber:1,text:'Photosynthesis converts sunlight, water, and carbon dioxide into glucose and oxygen.'}];
 let textCalls=0;
 const textItems=[
  {prompt:'Which gas do green plants release during photosynthesis?',choices:['Oxygen','Nitrogen','Argon','Helium'],correctIndex:0,explanation:'Oxygen is released.',sourcePage:1,visualKind:'text'},
  {prompt:'Bad',choices:['A','A','B','C'],correctIndex:0,explanation:'',sourcePage:1,visualKind:'text'},
  {prompt:'Based on the diagram shown, which layer is thickest?',choices:['A','B','C','D'],correctIndex:1,explanation:'Diagram item.',sourcePage:1,visualKind:'diagram'},
  {prompt:'Which energy source drives photosynthesis in green leaves?',choices:['Sunlight','Wind','Gravity','Sound'],correctIndex:0,explanation:'Sunlight powers photosynthesis.',sourcePage:1,visualKind:'text'}
 ];
 const textMock=async()=>{textCalls++;return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:textItems})}}]}})};};
 const tOut=await visual.generateTextPdf(lesson,3,'partial-text-school','partial-text-teacher',true,textMock);
 assert.equal(textCalls,1);assert.equal(tOut.length,2);assert.ok(tOut.every(q=>q.visualKind==='text'));
 // Topic batch preserves valid questions when one item is invalid.
 let topicCalls=0;
 const topicMock=async()=>{topicCalls++;return {ok:true,json:async()=>({success:true,result:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({questions:[textItems[0],textItems[1],textItems[3]]})}}]}})};};
 const topicOut=await visual.generateTopic('Photosynthesis',3,'partial-topic-school','partial-topic-teacher',topicMock);
 assert.equal(topicCalls,1);assert.equal(topicOut.length,2);
});

test('essential figures preserve accuracy classification while generic supporting visuals allow decorative polish',()=>{
 const essentialItem={...questions[0],prompt:'According to the bar chart shown, which month had the highest rainfall?',visualKind:'diagram',visualRole:'decorative',figureTitle:'Monthly Rainfall (mm)',crop:region,design};
 const parsedEssential=visual.parseQuiz(JSON.stringify({questions:[essentialItem]}),pages,1,validate)[0];
 assert.equal(parsedEssential.visualKind,'diagram');
 assert.equal(parsedEssential.visualRole,'essential','essential data prompts must never downgrade to decorative');
 assert.equal(parsedEssential.design,null,'essential figures must never be reconstructed');
 assert.equal(parsedEssential.figureTitle,'Monthly Rainfall (mm)');

 const decorativeItem={...questions[0],prompt:'Which historical movement inspired the 1896 Philippine Revolution?',visualKind:'diagram',visualRole:'decorative',figureTitle:'Historical Scene <script>',crop:region,design:null};
 const parsedDecorative=visual.parseQuiz(JSON.stringify({questions:[decorativeItem]}),pages,1,validate)[0];
 assert.equal(parsedDecorative.visualRole,'decorative');
 assert.equal(parsedDecorative.figureTitle,'Historical Scene script');
});

test('multi-tier enhancement produces AttendiGo-framed visual with untouched original, caches figure renders, and degrades safely on failures',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 const enhancedJpeg=Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000','hex'),Buffer.alloc(320,0x44),Buffer.from('ffd9','hex')]);
 const enhancedUrl='data:image/jpeg;base64,'+enhancedJpeg.toString('base64');
 const rendered=[];
 const pixelOps=[];
 function makeMockCanvas(){
  const c={width:0,height:0,pixels:null};
  c.getContext=()=>({
   fillStyle:'',strokeStyle:'',lineWidth:1,font:'',textAlign:'',textBaseline:'',shadowColor:'',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   fillRect(x,y,w,h){if(!c.pixels&&c.width>0&&c.height>0)c.pixels=new Uint8ClampedArray(c.width*c.height*4).fill(232);},
   drawImage(src){
    if(!c.pixels&&c.width>0&&c.height>0){
     // Simulate dingy gray paper (230) with dark chart ink block in center (40,60,180).
     c.pixels=new Uint8ClampedArray(c.width*c.height*4);
     for(let y=0;y<c.height;y++){
      for(let x=0;x<c.width;x++){
       const idx=(y*c.width+x)*4;
       const inChart=x>=Math.floor(c.width*0.2)&&x<Math.floor(c.width*0.8)&&y>=Math.floor(c.height*0.2)&&y<Math.floor(c.height*0.8);
       c.pixels[idx]=inChart?40:230;c.pixels[idx+1]=inChart?60:230;c.pixels[idx+2]=inChart?180:230;c.pixels[idx+3]=255;
      }
     }
    }
   },
   getImageData(_x,_y,w,h){
    const buf=c.pixels&&c.pixels.length===w*h*4?new Uint8ClampedArray(c.pixels):new Uint8ClampedArray(w*h*4).fill(230);
    return {width:w,height:h,data:buf};
   },
   putImageData(img){c.pixels=new Uint8ClampedArray(img.data);pixelOps.push({w:img.width,h:img.height,sampleCorner:img.data[0]});},
   beginPath(){},moveTo(){},lineTo(){},quadraticCurveTo(){},closePath(){},fill(){},stroke(){},clip(){},save(){},restore(){},arc(){},fillText(){},
   createLinearGradient(){return {addColorStop(){}};}
  });
  c.toDataURL=()=>c.width>140?enhancedUrl:url;
  return c;
 }
 class MockImage{
  set src(v){this._src=v;this.naturalWidth=240;this.naturalHeight=180;Promise.resolve().then(()=>this.onload?.());}
 }
 const pdf={numPages:1,destroy:async()=>{},getPage:async()=>({
  getViewport:({scale})=>({width:600*scale,height:800*scale}),
  render:({canvas})=>{rendered.push({w:canvas.width,h:canvas.height});return {promise:Promise.resolve()};},
  cleanup(){}
 })};
 const context={
  window:{fakePdfjs:{GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.resolve(pdf)})}},
  Uint8Array,Uint32Array,Uint8ClampedArray,Image:MockImage,setTimeout,clearTimeout,
  getComputedStyle:()=>({getPropertyValue:()=>'#146b64'}),
  document:{documentElement:{},createElement:makeMockCanvas}
 };
 vm.runInNewContext(source.replace("import('/vendor/attendigo/pdfjs/pdf.mjs')","Promise.resolve(window.fakePdfjs)"),context);
 const engine=context.window.AttendigoVisualPdfStaging;
 const bytes=new Uint8Array(100);bytes.set([37,80,68,70,45]);
 const doc=await engine.load({name:'lesson.pdf',size:100,arrayBuffer:async()=>bytes.buffer});
 const crop={left:200,top:250,right:600,bottom:750};

 // 1. Success path: Tier 1 high-res + cleanup + AttendiGo framing, and untouched original retained.
 const [first,second]=await Promise.all([
  doc.getEnhancedFigure(1,crop,{imageData:url,visualRole:'essential',figureTitle:'Velocity Graph'}),
  doc.getEnhancedFigure(1,crop,{imageData:url,visualRole:'essential',figureTitle:'Velocity Graph'})
 ]);
 assert.equal(first,second,'repeated requests for the same figure share cached result');
 assert.equal(rendered.length,1,'figure rendered once and cached');
 assert.equal(first.status,'auto-enhanced');
 assert.equal(first.tier,1);
 assert.equal(first.highResolution,true);
 assert.equal(first.original.dataUrl,enhancedUrl);
 assert.ok(first.improvements.includes('high-res-pdf')&&first.improvements.includes('brand-frame'));
 assert.ok(pixelOps.length>=1&&pixelOps[0].sampleCorner>=245,'dingy scanned paper background is cleaned toward crisp white');

 // 2. High-res failure / timeout falls back gracefully to raster crop without throwing.
 const failingDoc={getFigure:async()=>{throw Error('PDF render stalled');}};
 const rasterFallback=await engine.enhanceSourceVisual({doc:failingDoc,imageData:url,pageNumber:1,region:crop,visualRole:'decorative'});
 assert.equal(rasterFallback.status,'cleaned-original');
 assert.equal(rasterFallback.highResolution,false);
 assert.ok(rasterFallback.enhanced&&rasterFallback.original);

 // 3. Missing region or total failure degrades to needs-review safely without failing the quiz.
 const missing=await engine.enhanceSourceVisual({doc:failingDoc,imageData:null,pageNumber:1,region:crop});
 assert.equal(missing.status,'needs-review');
 assert.equal(missing.enhanced,null);
 const noCrop=await engine.enhanceSourceVisual({doc,imageData:url,pageNumber:1,region:null});
 assert.equal(noCrop.status,'needs-review');

 // 4. Tier 2 confidence gating + portable AttendiGo branded diagram rendering (no ctx.roundRect needed).
 assert.equal(engine.evaluateDesignConfidence(design).ok,true);
 assert.equal(engine.evaluateDesignConfidence({kind:'bar',title:'Empty',unit:'',values:[{label:'A',value:0},{label:'B',value:0}]}).ok,false);
 assert.equal(engine.evaluateDesignConfidence({...design,xMin:-20,xMax:20,xStep:1}).ok,false,'overly dense grid rejected by confidence gate');
 const renderedChart=engine.renderDesign({kind:'bar',title:'Monthly Sales',unit:'units',values:[{label:'Jan',value:12},{label:'Feb',value:20}]});
 assert.ok(renderedChart&&renderedChart.startsWith('data:image/jpeg;base64,'));
 const renderedPie=engine.renderDesign({kind:'pie',title:'Energy Mix',unit:'%',values:[{label:'Solar',value:40},{label:'Wind',value:60}]});
 assert.ok(renderedPie&&renderedPie.startsWith('data:image/jpeg;base64,'));
 const renderedProcess=engine.renderDesign({kind:'process',title:'Water Cycle',steps:['Evaporation','Condensation','Precipitation']});
 assert.ok(renderedProcess&&renderedProcess.startsWith('data:image/jpeg;base64,'));
 await doc.destroy();
});

test('progressive visual preparation queue isolates single bad illustrations and preserves non-blocking teacher controls',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 assert.match(script,/enqueueVisualPreparation\(draft\.pendingVisuals\)/);
 assert.match(script,/waitForVisualQueue\(400\)/);
 assert.match(script,/quiz-visual-accept-enhanced/);
 assert.match(script,/quiz-visual-use-original/);
 assert.match(script,/quiz-crop-save-original/);
 assert.match(script,/Auto-enhanced/);
 assert.match(script,/Using cleaned original/);
 assert.match(script,/Needs manual review/);
 assert.match(script,/warmSelectedAnalysis/);
 assert.doesNotMatch(script,/\.roundRect\(/,'avoid non-portable canvas roundRect for Safari/WebKit compatibility');
 const visualClient=fs.readFileSync(path.join(__dirname,'../public/quickplay-visual-pdf-staging.js'),'utf8');
 assert.doesNotMatch(visualClient,/\.roundRect\(/,'avoid non-portable canvas roundRect for Safari/WebKit compatibility');
});

