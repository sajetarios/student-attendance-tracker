import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import manifest from './static.json' with {type:'json'};

const read=key=>fs.readFileSync(new URL('../public'+key.split('?')[0],import.meta.url));
const origin='https://stage.invalid';
const listeners={},store=new Map();
let online=true;
const self={location:new URL(origin),addEventListener:(type,fn)=>listeners[type]=fn};
const caches={open:async()=>({put:async(req,res)=>store.set(req.url,res)}),match:async req=>store.get(req.url)?.clone()};
async function fetch(req){
  assert.ok(online,'network offline');
  const url=new URL(req.url);
  return new Response(read(url.pathname),{headers:{'cache-control':'public, max-age=3600'}});
}
vm.runInNewContext(read('/sw.js').toString(),{self,URL,Request,Response,Headers,caches,fetch,console,setTimeout,clearTimeout});
function dispatch(key,opts){
  let result;
  listeners.fetch({request:new Request(origin+key,opts),respondWith:p=>{result=p}});
  return result;
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
test('all pinned URLs exist in the sign-in HTML with unchanged bytes',()=>{
  const html=read('/portal-login.html').toString();
  assert.equal(Object.keys(manifest).length,29);
  for(const [key,digest] of Object.entries(manifest)){
    assert.ok(html.includes('"'+key+'"'),key);
    assert.equal(hash(read(key)),digest,key);
  }
});
test('existing service worker can reload each asset after loss of network',async()=>{
  for(const available of [true,false]){
    online=available;
    for(const [key,digest] of Object.entries(manifest)){
      const response=await dispatch(key);
      assert.equal(response?.status,200,key);
      assert.equal(hash(new Uint8Array(await response.arrayBuffer())),digest,key);
    }
  }
});
test('API traffic, authorized requests and writes stay outside asset cache',()=>{
  assert.equal(dispatch('/api/attendance'),undefined);
  assert.equal(dispatch('/api/auth/me'),undefined);
  assert.equal(dispatch('/portal-login.js?v=21',{headers:{authorization:'fixture'}}),undefined);
  assert.equal(dispatch('/api/auth/school/login',{method:'POST'}),undefined);
});
