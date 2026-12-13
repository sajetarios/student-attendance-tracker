'use strict';
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const CLOUDFLARE_RECOMMENDED_MODEL='@cf/google/gemma-4-26b-a4b-it';
const CLOUDFLARE_MODELS=Object.freeze([
  {id:CLOUDFLARE_RECOMMENDED_MODEL,label:'Gemma 4 — Recommended (QuickPlay)'},
  {id:'@cf/meta/llama-4-scout-17b-16e-instruct',label:'Llama 4 Scout — Alternative'}
]);

const PROVIDERS = Object.freeze({
  openai:{name:'OpenAI',pdf:true,url:'https://api.openai.com/v1/responses'},
  gemini:{name:'Google Gemini',pdf:true,url:'https://generativelanguage.googleapis.com/v1beta/models/'},
  anthropic:{name:'Anthropic Claude',pdf:true,url:'https://api.anthropic.com/v1/messages'},
  openrouter:{name:'OpenRouter',pdf:false,url:'https://openrouter.ai/api/v1/chat/completions'},
  groq:{name:'Groq',pdf:false,url:'https://api.groq.com/openai/v1/chat/completions'},
  deepseek:{name:'DeepSeek',pdf:false,url:'https://api.deepseek.com/chat/completions'},
  mistral:{name:'Mistral AI',pdf:false,url:'https://api.mistral.ai/v1/chat/completions'},
  cloudflare:{name:'Cloudflare Workers AI',pdf:false,url:'https://api.cloudflare.com/client/v4/accounts/'},
  custom:{name:'Approved OpenAI-compatible endpoint',pdf:false}
});
const fault=(status,message,retryable=false)=>Object.assign(new Error(message),{status,retryable});
const own=(o,k)=>Object.hasOwn(o,k);
const defaultSettings=()=>({enabled:true,primary:null,fallback:null,monthlyLimit:500});
function encryptionKey(){
  const raw=process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY||process.env.ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY_V1||'';
  return /^[a-f0-9]{64}$/i.test(raw)?Buffer.from(raw,'hex'):null;
}
function seal(secret){
  const key=encryptionKey();
  if(!key)throw fault(503,'A server encryption key must be configured before storing API credentials.');
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const bytes=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),bytes].map(b=>b.toString('base64')).join('.');
}
function unseal(encoded){
  const key=encryptionKey();
  if(!key)throw fault(503,'AI credential vault is unavailable. Contact the platform administrator.');
  try{
    const [iv,tag,bytes]=encoded.split('.').map(v=>Buffer.from(v,'base64'));
    const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(bytes),decipher.final()]).toString('utf8');
  }catch{throw fault(503,'AI credential vault could not be unlocked. Contact the platform administrator.');}
}
function endpoint(provider){
  if(provider!=='custom')return PROVIDERS[provider].url;
  // Custom destinations can be configured only by the deployment operator.
  // Never allow a browser-supplied URL, redirects or a key-bearing URL.
  try{
    const u=new URL(process.env.ATTENDIGO_AI_CUSTOM_CHAT_URL||'');
    if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.pathname.endsWith('/chat/completions'))throw Error();
    return u.href;
  }catch{throw fault(400,'The deployment operator must configure an approved HTTPS custom chat endpoint.');}
}
function normalizeSlot(input,previous){
  if(input==null)return null;
  if(typeof input!=='object'||Array.isArray(input)||typeof input.provider!=='string'||!own(PROVIDERS,input.provider))throw fault(400,'Choose a supported provider.');
  const provider=input.provider,model=String(input.model||'').trim()||(input.provider==='cloudflare'?CLOUDFLARE_RECOMMENDED_MODEL:'');
  const modelPattern=provider==='cloudflare'?/^@(cf|hf)\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/:/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
  if(model.length>160||!modelPattern.test(model))throw fault(400,'Enter a valid provider model identifier.');
  endpoint(provider);
  const accountId=provider==='cloudflare'?String(input.accountId||process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID||'').trim().toLowerCase():null;
  if(provider==='cloudflare'&&!/^[a-f0-9]{32}$/.test(accountId))throw fault(400,'Enter a valid Cloudflare account ID.');
  let encryptedKey=previous?.provider===provider&&(provider!=='cloudflare'||previous.accountId===accountId)?previous.encryptedKey||null:null;
  if(typeof input.apiKey!=='undefined'&&typeof input.apiKey!=='string')throw fault(400,'Invalid credential.');
  const provided=(input.apiKey||'').trim();
  if(provided){
    if(provided.length>4096||/\s/.test(provided))throw fault(400,'Invalid API credential format.');
    encryptedKey=seal(provided);
  }
  const slot={provider,model,encryptedKey,...(accountId?{accountId}:{})};
  if(!encryptedKey&&!environmentKey(slot))throw fault(400,'Enter an API key for the selected provider.');
  return slot;
}
function normalizeSettings(input,previous){
  if(!input||typeof input.enabled!=='boolean')throw fault(400,'Choose whether AI is enabled.');
  if(!Number.isSafeInteger(input.monthlyLimit)||input.monthlyLimit<1||input.monthlyLimit>100000)
    throw fault(400,'Monthly request limit must be between 1 and 100,000.');
  if(!input.enabled) return {...previous,enabled:false,monthlyLimit:input.monthlyLimit};
  const primary=normalizeSlot(input.primary,previous.primary);
  const fallback=normalizeSlot(input.fallback,previous.fallback);
  if(!primary&&fallback)throw fault(400,'Configure a primary provider before enabling fallback.');
  if(primary&&fallback&&primary.provider===fallback.provider&&primary.model===fallback.model&&primary.accountId===fallback.accountId)
    throw fault(400,'Choose a different fallback provider or model.');
  return {enabled:true,primary,fallback,monthlyLimit:input.monthlyLimit};
}
function legacySlot(){
  return process.env.ATTENDIGO_QUIZ_AI_API_KEY?{provider:'openai',model:process.env.ATTENDIGO_QUIZ_AI_MODEL||'gpt-4.1-mini',encryptedKey:null}:null;
}
function effective(settings){return settings.enabled?(settings.primary||legacySlot()):null;}
function environmentKey(slot){
  if(slot.provider==='openai')return process.env.ATTENDIGO_QUIZ_AI_API_KEY||null;
  if(slot.provider==='cloudflare'&&slot.accountId===String(process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID||'').toLowerCase())return process.env.ATTENDIGO_CLOUDFLARE_AI_TOKEN||null;
  return null;
}
function keyFor(slot){
  if(slot.encryptedKey)return unseal(slot.encryptedKey);
  const key=environmentKey(slot);if(key)return key;
  throw fault(503,'The selected AI provider has no configured credential.');
}
function publicSlot(slot){return slot?{provider:slot.provider,model:slot.model,hasKey:Boolean(slot.encryptedKey||environmentKey(slot)),keySource:slot.encryptedKey?'vault':'environment',pdfSupported:PROVIDERS[slot.provider].pdf,...(slot.accountId?{accountId:slot.accountId}:{})}:null;}
async function read(pool){
  const {rows}=await pool.query('SELECT version,settings,updated_at FROM platform_ai_configuration WHERE singleton=TRUE');
  if(!rows[0])throw fault(503,'AI configuration is unavailable.');
  return rows[0];
}
async function status(pool){
  const {settings}=await read(pool);
  const slot=effective(settings);
  return {aiEnabled:Boolean(slot),pdfSupported:Boolean(slot&&[slot,settings.fallback].some(s=>s&&PROVIDERS[s.provider].pdf))};
}
const monthSQL="date_trunc('month',now() AT TIME ZONE 'Asia/Manila')::date";
async function reserve(pool,limit){
  const r=await pool.query('INSERT INTO platform_ai_usage(month_start,attempts) VALUES('+monthSQL+',1) ON CONFLICT(month_start) DO UPDATE SET attempts=platform_ai_usage.attempts+1 WHERE platform_ai_usage.attempts<$1 RETURNING attempts',[limit]);
  if(!r.rowCount)throw fault(429,'The platform monthly AI request limit has been reached. Ready-made questions remain available.');
}
const token=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647?n:null;
async function event(pool,action,slot,outcome,actor,usage){
  await pool.query('INSERT INTO platform_ai_events(action,provider,model,outcome,actor_user_id,input_tokens,output_tokens) VALUES($1,$2,$3,$4,$5,$6,$7)',[action,slot?.provider||'',slot?.model||'',outcome,actor||null,token(usage?.input),token(usage?.output)]);
}
function requestFor(slot,input,instructions,schema,mode){
  const key=keyFor(slot),headers={'Content-Type':'application/json'};
  const content=input[0]?.content;
  const topic=typeof content==='string'?content:content?.find(x=>x.type==='input_text')?.text||'';
  const file=Array.isArray(content)?content.find(x=>x.type==='input_file'):null;
  if(mode==='pdf'&&(!file||!PROVIDERS[slot.provider].pdf))throw fault(422,'The selected provider does not support native PDF input.');
  const data=file?.file_data?.split(',')[1];
  let url=endpoint(slot.provider),body,extract;
  if(slot.provider==='openai'){
    headers.Authorization='Bearer '+key;
    body={model:slot.model,store:false,max_output_tokens:2400,instructions,text:{format:{type:'json_schema',name:'attendigo_quiz_questions',strict:true,schema}},input};
    extract=d=>({text:(d.output||[]).flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join(''),usage:{input:d.usage?.input_tokens,output:d.usage?.output_tokens}});
  }else if(slot.provider==='gemini'){
    headers['x-goog-api-key']=key;
    url+=encodeURIComponent(slot.model)+':generateContent';
    const parts=[{text:topic}];if(file)parts.unshift({inline_data:{mime_type:'application/pdf',data}});
    body={system_instruction:{parts:[{text:instructions}]},contents:[{role:'user',parts}],generationConfig:{maxOutputTokens:2400,responseMimeType:'application/json',responseJsonSchema:schema}};
    extract=d=>({text:(d.candidates?.[0]?.content?.parts||[]).filter(x=>!x.thought).map(x=>x.text||'').join(''),usage:{input:d.usageMetadata?.promptTokenCount,output:d.usageMetadata?.candidatesTokenCount}});
  }else if(slot.provider==='anthropic'){
    headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';
    const parts=[{type:'text',text:topic}];if(file)parts.unshift({type:'document',source:{type:'base64',media_type:'application/pdf',data}});
    body={model:slot.model,max_tokens:2400,system:instructions+'\nReturn this JSON shape: '+JSON.stringify(schema),messages:[{role:'user',content:parts}]};
    extract=d=>({text:(d.content||[]).filter(x=>x.type==='text').map(x=>x.text).join(''),usage:{input:d.usage?.input_tokens,output:d.usage?.output_tokens}});
  }else if(slot.provider==='cloudflare'){
    if(!/^[a-f0-9]{32}$/.test(slot.accountId||'')||!/^@(cf|hf)\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(slot.model))throw fault(400,'Invalid Cloudflare configuration.');
    headers.Authorization='Bearer '+key;
    url+=slot.accountId+'/ai/run/'+slot.model;
    body={messages:[{role:'system',content:instructions+'\nReturn this JSON shape: '+JSON.stringify(schema)},{role:'user',content:topic}],max_tokens:2400,temperature:0.2};
    extract=d=>{
      const r=d.result||{};
      const output=r.response??r.choices?.[0]?.message?.content??r.choices?.[0]?.text??r.output_text??r.message?.content??'';
      return {text:typeof output==='string'?output:JSON.stringify(output),usage:{input:r.usage?.prompt_tokens,output:r.usage?.completion_tokens}};
    };
  }else{
    headers.Authorization='Bearer '+key;
    body={model:slot.model,max_tokens:2400,messages:[{role:'system',content:instructions+'\nReturn this JSON shape: '+JSON.stringify(schema)},{role:'user',content:topic}],response_format:{type:'json_object'}};
    extract=d=>({text:d.choices?.[0]?.message?.content||'',usage:{input:d.usage?.prompt_tokens,output:d.usage?.completion_tokens}});
  }
  return {url,headers,body,extract};
}
async function callProvider(slot,input,instructions,schema,mode,fetcher=fetch){
  const request=requestFor(slot,input,instructions,schema,mode);
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),25000);
  try{
    const r=await fetcher(request.url,{method:'POST',headers:request.headers,body:JSON.stringify(request.body),signal:controller.signal,redirect:'error'});
    if(!r.ok){
      const temporary=[401,402,403,404,408,429].includes(r.status)||r.status>=500;
      const diagnostic=slot.provider==='cloudflare'?(
        r.status===401||r.status===403?'Cloudflare denied access. Check the account ID, Workers AI token and account permissions.':
        r.status===404?'Cloudflare could not find the account or model. Check the account ID and selected model.':
        r.status===402||r.status===429?'Cloudflare usage, billing or rate limit reached. Check the Workers AI quota.':
        r.status>=500?'Cloudflare Workers AI is temporarily unavailable. Try again later.':
        'Cloudflare rejected the request. Check model compatibility and the Workers AI configuration.'
      ):'The selected AI provider rejected the request. Check the configured model, credentials, quota or document compatibility.';
      throw fault(temporary?503:422,diagnostic,temporary);
    }
    const data=await r.json();
    if(slot.provider==='cloudflare'&&data.success===false)throw fault(503,'Cloudflare Workers AI rejected the request. Check the account, token and quota.',true);
    const result=request.extract(data);
    if(typeof result.text!=='string'||!result.text.trim()||result.text.length>100000)throw fault(502,'The AI returned an incomplete response.');
    try{return {parsed:JSON.parse(result.text.trim().replace(/^~~~(?:json)?\s*|\s*~~~$/gi,'').replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,'')),usage:result.usage};}
    catch{throw fault(502,'The AI did not return valid question JSON. Choose a compatible model.');}
  }catch(e){
    if(e.status)throw e;
    // Upstream exception text can contain credentials or request URLs.
    throw fault(e.name==='AbortError'?504:503,e.name==='AbortError'?'AI connection timed out. The provider may be busy; try again later.':'The AI provider is temporarily unavailable.',true);
  }finally{clearTimeout(timeout);}
}
async function run(pool,{input,instructions,schema,mode,validate}){
  const {settings}=await read(pool);
  const primary=effective(settings);
  if(!primary)throw fault(503,'AI Question Maker is disabled or not configured. Ready-made questions remain available.');
  const slots=[primary,settings.fallback].filter(Boolean).filter(s=>mode!=='pdf'||PROVIDERS[s.provider].pdf);
  if(!slots.length)throw fault(422,'No configured provider supports PDF question generation.');
  for(let i=0;i<slots.length;i++){
    const slot=slots[i];
    await reserve(pool,settings.monthlyLimit);
    let result;
    try{
      result=await callProvider(slot,input,instructions,schema,mode);
      const questions=validate(result.parsed.questions);
      await event(pool,'generation',slot,'success',null,result.usage);
      return questions;
    }catch(e){
      await event(pool,'generation',slot,'failure',null,result?.usage).catch(()=>{});
      // No fallback on invalid material or bad JSON. Fallback is explicitly
      // configured and used only for availability/auth/quota failures.
      if(!e.retryable||i===slots.length-1)throw e;
    }
  }
}
const connectionSchema={type:'object',additionalProperties:false,required:['ok'],properties:{ok:{type:'boolean'}}};
async function testSlot(pool,slot,limit,actor){
  await reserve(pool,limit);
  let result;
  try{
    result=await callProvider(slot,[{role:'user',content:'Return {"ok":true}.'}],'Return only JSON with ok set to true.',connectionSchema,'topic');
    if(result.parsed?.ok!==true)throw fault(422,'The model did not return the expected test response.');
    await event(pool,'test',slot,'success',actor,result.usage);
  }catch(e){await event(pool,'test',slot,'failure',actor,result?.usage).catch(()=>{});throw e;}
}
function registerPlatformAiRoutes(app,pool,{authenticatePlatform,requirePlatformAdmin}){
  const guard=[authenticatePlatform,requirePlatformAdmin];
  const handler=fn=>async(req,res)=>{
    res.set('Cache-Control','no-store, private');
    try{res.json(await fn(req));}
    catch(e){if(!e.status)console.error('AI configuration request failed');res.status(e.status||500).json({error:e.status?e.message:'AI configuration is currently unavailable.'});}
  };
  app.get('/api/platform/ai/configuration',...guard,handler(async()=>{
    const {version,settings,updated_at}=await read(pool);
    const [usage,history]=await Promise.all([
      pool.query('SELECT attempts FROM platform_ai_usage WHERE month_start='+monthSQL),
      pool.query('SELECT created_at,action,provider,model,outcome,input_tokens,output_tokens FROM platform_ai_events ORDER BY event_id DESC LIMIT 30')
    ]);
    return {version,updatedAt:updated_at,enabled:settings.enabled,primary:publicSlot(settings.primary),fallback:publicSlot(settings.fallback),
      effective:publicSlot(effective(settings)),legacy:!settings.primary&&Boolean(legacySlot()),vaultReady:Boolean(encryptionKey()),
      monthlyLimit:settings.monthlyLimit,attempts:usage.rows[0]?.attempts||0,history:history.rows,
      providers:Object.entries(PROVIDERS).filter(([id])=>id!=='custom'||Boolean(process.env.ATTENDIGO_AI_CUSTOM_CHAT_URL)).map(([id,p])=>({id,name:p.name,pdfSupported:p.pdf,...(id==='cloudflare'?{recommendedModel:CLOUDFLARE_RECOMMENDED_MODEL,models:CLOUDFLARE_MODELS}:{} )}))};
  }));
  const lastTest=new Map();
  function throttle(actor){
    const now=Date.now();
    for(const [id,time] of lastTest)if(now-time>60000)lastTest.delete(id);
    if(lastTest.has(actor)&&now-lastTest.get(actor)<10000)throw fault(429,'Wait 10 seconds before another AI connection test.');
    lastTest.set(actor,now);
  }
  app.post('/api/platform/ai/test',...guard,handler(async req=>{
    const {settings}=await read(pool);
    const slot=normalizeSlot(req.body?.slot,req.body?.target==='fallback'?settings.fallback:settings.primary);
    if(!slot)throw fault(400,'Choose a provider to test.');
    throttle(req.auth.userId);
    await testSlot(pool,slot,settings.monthlyLimit,req.auth.userId);
    return {ok:true,pdfSupported:PROVIDERS[slot.provider].pdf};
  }));
  app.put('/api/platform/ai/configuration',...guard,handler(async req=>{
    const current=await read(pool);
    if(req.body?.version!==current.version)throw fault(409,'The configuration changed. Reload it before saving.');
    const candidate=normalizeSettings(req.body,current.settings);
    if(candidate.enabled){
      const changed=[['primary',candidate.primary],['fallback',candidate.fallback]].filter(([name,s])=>s&&JSON.stringify(s)!==JSON.stringify(current.settings[name]));
      if(changed.length){
        throttle(req.auth.userId);
        for(const [,slot] of changed)await testSlot(pool,slot,Math.min(current.settings.monthlyLimit,candidate.monthlyLimit),req.auth.userId);
      }
    }
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const r=await client.query('UPDATE platform_ai_configuration SET settings=$1::jsonb,version=version+1,updated_at=now() WHERE singleton=TRUE AND version=$2 RETURNING version',[JSON.stringify(candidate),current.version]);
      if(!r.rowCount)throw fault(409,'The configuration changed. Reload it before saving.');
      await event(client,'configuration',effective(candidate),'saved',req.auth.userId);
      await client.query('COMMIT');
      return {ok:true,version:r.rows[0].version};
    }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
    finally{client.release();}
  }));
}
// QuickPlay uses its validated multimodal model and Cloudflare credentials only.
// Respect the platform AI switch and monthly allowance, never another provider.
async function quickPlayCloudflare(pool,model){
  const {settings}=await read(pool);
  if(!settings.enabled)throw fault(503,'Platform AI is disabled.');
  const configured=[settings.primary,settings.fallback].find(s=>s?.provider==='cloudflare');
  const accountId=String(configured?.accountId||process.env.ATTENDIGO_CLOUDFLARE_ACCOUNT_ID||'').toLowerCase();
  if(!/^[a-f0-9]{32}$/.test(accountId))throw fault(503,'Configure Cloudflare Workers AI in Platform AI settings.');
  const slot={provider:'cloudflare',accountId,model,encryptedKey:configured?.encryptedKey||null};
  const token=keyFor(slot);
  return {accountId,token,reserve:()=>reserve(pool,settings.monthlyLimit),
    finish:ok=>event(pool,'generation',slot,ok?'success':'failure',null,null).catch(()=>{})};
}
module.exports={quickPlayCloudflare,PROVIDERS,seal,unseal,normalizeSettings,publicSlot,requestFor,callProvider,run,status,registerPlatformAiRoutes};
