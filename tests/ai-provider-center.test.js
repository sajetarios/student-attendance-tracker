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
