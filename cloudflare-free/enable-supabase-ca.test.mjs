import test from 'node:test';
import assert from 'node:assert/strict';
import {enable,root} from './enable-supabase-ca.mjs';
const env={CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'dummy'};
const ca={id:'1'.repeat(32),ca:true,certificates:root()};
for(const existing of [false,true])test('CA setup with existing root = '+existing,async()=>{
  const writes=[];
  const state=await enable(env,async(url,options)=>{
    assert.equal(options.redirect,'error');
    assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID+'/'));
    if(options.method==='GET')return Response.json({success:true,result:existing?[ca]:[]});
    writes.push(JSON.parse(options.body));
    return Response.json({success:true,result:url.endsWith('/mtls_certificates')?ca:{binding_status:'pending_deployment'}});
  });
  assert.equal(state,'pending_deployment');
  assert.equal(writes.length,existing?1:2);
  if(!existing)assert.equal(writes[0].certificates,root());
  assert.deepEqual(writes.at(-1),{mtls_certificate_id:ca.id,enabled:true});
});
test('no write after failed certificate lookup',async()=>{
  let calls=0;
  await assert.rejects(enable(env,async()=>{calls++;return new Response(null,{status:403})}));
  assert.equal(calls,1);
});
test('refuse activation if a response adds another certificate',async()=>{
  let bound=false;
  await assert.rejects(enable(env,async(url,options)=>{
    if(options.method==='GET')return Response.json({success:true,result:[]});
    if(url.endsWith('/bind'))bound=true;
    return Response.json({success:true,result:{...ca,certificates:root()+root()}});
  }),/Uploaded certificate differs/);
  assert.equal(bound,false);
});
