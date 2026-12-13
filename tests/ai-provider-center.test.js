'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const center=require('../ai-provider-center');
const prior=()=>({enabled:true,primary:null,fallback:null,monthlyLimit:500});
test('vault seals credentials and never returns them in public settings',()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='ab'.repeat(32);
 try{
  const cfg=center.normalizeSettings({enabled:true,primary:{provider:'gemini',model:'gemini-test',apiKey:'test-secret'},fallback:null,monthlyLimit:50},prior());
  assert.notEqual(cfg.primary.encryptedKey,'test-secret');
  assert.equal(center.unseal(cfg.primary.encryptedKey),'test-secret');
  assert.equal(JSON.stringify(center.publicSlot(cfg.primary)).includes('test-secret'),false);
  const retained=center.normalizeSettings({enabled:true,primary:{provider:'gemini',model:'gemini-test',apiKey:''},fallback:null,monthlyLimit:50},cfg);
  assert.equal(retained.primary.encryptedKey,cfg.primary.encryptedKey);
  assert.throws(()=>center.normalizeSettings({enabled:true,primary:{provider:'groq',model:'other',apiKey:''},monthlyLimit:50},cfg),/API key/);
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});
test('no untrusted endpoints or invalid request caps',()=>{
 assert.throws(()=>center.normalizeSettings({enabled:true,primary:{provider:'https://localhost',model:'x'},monthlyLimit:50},prior()),/provider/);
 assert.throws(()=>center.normalizeSettings({enabled:true,primary:null,monthlyLimit:0},prior()),/Monthly/);
 assert.equal(center.normalizeSettings({enabled:false,monthlyLimit:10},prior()).enabled,false);
});
test('text-only adapters do not forward PDF content',()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='cd'.repeat(32);
 try{
  const slot={provider:'groq',model:'test',encryptedKey:center.seal('fake-key')};
  assert.throws(()=>center.requestFor(slot,[{content:[{type:'input_file',file_data:'data:application/pdf;base64,FAKE'}]}],'test',{},'pdf'),/native PDF/);
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});
test('native Gemini adapter constructs authenticated PDF request without putting key in URL',async()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='ef'.repeat(32);
 try{
  const slot={provider:'gemini',model:'test-model',encryptedKey:center.seal('fake-key')};
  const result=await center.callProvider(slot,[{role:'user',content:[{type:'input_file',file_data:'data:application/pdf;base64,FAKE'},{type:'input_text',text:'lesson'}]}],'instructions',{type:'object'},'pdf',async(url,options)=>{
   assert.equal(url.includes('fake-key'),false);
   assert.equal(options.headers['x-goog-api-key'],'fake-key');
   assert.equal(options.redirect,'error');
   assert.equal(JSON.parse(options.body).contents[0].parts[0].inline_data.data,'FAKE');
   return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"questions":[]}'}]}}]})};
  });
  assert.deepEqual(result.parsed,{questions:[]});
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});

test('Cloudflare adapter accepts actual chat-choice envelope and keeps token in header',async()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='12'.repeat(32);
 try{
  const config=center.normalizeSettings({enabled:true,primary:{provider:'cloudflare',accountId:'a'.repeat(32),model:'@cf/google/test',apiKey:'secret-token'},monthlyLimit:100},prior());
  const slot=config.primary;
  const result=await center.callProvider(slot,[{role:'user',content:'Topic'}],'Return JSON',{type:'object'},'topic',async(url,options)=>{
   assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)+'/ai/run/@cf/google/test');
   assert.equal(options.headers.Authorization,'Bearer secret-token');
   assert.equal(options.redirect,'error');
   return {ok:true,json:async()=>({success:true,result:{choices:[{message:{content:'{"ok":true}'}}]}})};
  });
  assert.deepEqual(result.parsed,{ok:true});
  assert.equal(center.publicSlot(slot).pdfSupported,false);
  assert.throws(()=>center.normalizeSettings({enabled:true,primary:{provider:'cloudflare',accountId:'../../evil',model:'@cf/google/test',apiKey:'secret-token'},monthlyLimit:100},prior()),/Cloudflare account ID/);
  assert.throws(()=>center.normalizeSettings({enabled:true,primary:{provider:'cloudflare',accountId:'b'.repeat(32),model:'@cf/google/test',apiKey:''},monthlyLimit:100},config),/API key/);
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});
test('question maker and configuration routes require respective authentication and role guards',()=>{
 const routes=[],app={get:(path,...handlers)=>routes.push({path,handlers}),post:(path,...handlers)=>routes.push({path,handlers}),put:(path,...handlers)=>routes.push({path,handlers})};
 const platformAuth=()=>{},platformAdmin=()=>{},schoolAuth=()=>{},teacherGuard=()=>{};
 center.registerPlatformAiRoutes(app,{}, {authenticatePlatform:platformAuth,requirePlatformAdmin:platformAdmin});
 require('../question-maker-routes').registerQuestionMakerRoutes(app,{}, {authenticateSchoolClient:schoolAuth,requireSchoolRoles:(role)=>{assert.equal(role,'TEACHER');return teacherGuard;}});
 assert.equal(routes.length,6);
 for(const r of routes){
  assert.equal(r.handlers[0],r.path.startsWith('/api/platform/')?platformAuth:schoolAuth);
  assert.equal(r.handlers[1],r.path.startsWith('/api/platform/')?platformAdmin:teacherGuard);
 }
});
test('unconfirmed PDF is rejected before any AI request',async()=>{
 const routes={},app={get(){},post(path,...handlers){routes[path]=handlers.at(-1);}};
 require('../question-maker-routes').registerQuestionMakerRoutes(app,{query(){throw Error('Unexpected DB call');}},{authenticateSchoolClient(){},requireSchoolRoles(){return ()=>{};}});
 let code,response;
 const res={set(){},status(c){code=c;return this;},json(r){response=r;return this;}};
 await routes['/api/teacher/question-maker/from-pdf']({body:{confirmedPublic:false}},res);
 assert.equal(code,400);assert.match(response.error,/Confirm/);
});

test('Cloudflare setup defaults the blank model, retains saved token, and rejects invalid explicit models',()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='34'.repeat(32);
 try{
  const primary={provider:'cloudflare',accountId:'a'.repeat(32),apiKey:'test-only-token',model:''};
  const first=center.normalizeSettings({enabled:true,primary,monthlyLimit:500},prior());
  assert.equal(first.primary.model,'@cf/google/gemma-4-26b-a4b-it');
  const next=center.normalizeSettings({enabled:true,primary:{...primary,apiKey:'',model:'@cf/meta/llama-4-scout-17b-16e-instruct'},monthlyLimit:500},first);
  assert.equal(next.primary.encryptedKey,first.primary.encryptedKey);
  assert.equal(next.primary.model,'@cf/meta/llama-4-scout-17b-16e-instruct');
  assert.throws(()=>center.normalizeSettings({enabled:true,primary:{...primary,model:'invalid'},monthlyLimit:500},prior()),/model identifier/);
  assert.equal(center.normalizeSettings({enabled:false,monthlyLimit:500},first).primary.encryptedKey,first.primary.encryptedKey);
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});
test('Cloudflare connection diagnostics distinguish permission, model and quota failures without exposing tokens',async()=>{
 const old=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;
 process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY='56'.repeat(32);
 try{
  const slot=center.normalizeSettings({enabled:true,primary:{provider:'cloudflare',accountId:'b'.repeat(32),apiKey:'test-only-token',model:''},monthlyLimit:500},prior()).primary;
  for(const [status,expected] of [[403,/permissions/],[404,/account or model/],[429,/quota/],[503,/temporarily unavailable/]]){
   await assert.rejects(()=>center.callProvider(slot,[{role:'user',content:'Test'}],'Return JSON',{},'topic',async()=>({ok:false,status})),e=>expected.test(e.message)&&!e.message.includes('test-only-token'));
  }
 }finally{if(old===undefined)delete process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY;else process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY=old;}
});
test('smart AI setup exposes all controls and matching versioned offline assets',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
 const html=read('public/portal.html'),ui=read('public/platform-ai-ui.js'),sw=read('public/sw.js');
 assert.doesNotThrow(()=>new vm.Script(ui));
 const ids=['platformAiConnection','platformAiAdvanced','platformAiForm','platformAiSave','platformAiReload','platformAiHistory','platformAiFeedback','platformAiEnabled','platformAiMonthlyLimit','platformAiActive','platformAiUsage','platformAiVault','platformAiTestPrimary','platformAiTestFallback'];
 for(const p of ['Primary','Fallback'])for(const suffix of ['Provider','Fields','ModelPresetWrap','ModelPreset','ModelWrap','Model','AccountWrap','Account','Key','Note','Capability'])ids.push('platformAi'+p+suffix);
 for(const id of ids)assert.equal(html.split('id="'+id+'"').length-1,1,id);
 assert.match(html,/\/platform-ai-ui\.js\?v=2/);
 assert.match(sw,/\/platform-ai-ui\.js\?v=2/);
 assert.match(html,/#platformAiCenter \[hidden\]\{display:none!important\}/);
});
