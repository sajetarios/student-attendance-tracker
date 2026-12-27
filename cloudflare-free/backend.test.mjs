import test from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './backend.mjs';
import {createProbe} from './probe.mjs';
const call=(path,opts,init)=>handle(new Request('https://stage.invalid'+path,init),opts);
const ready='/api/startup-readiness';
for (const path of ['/health','/api/health',ready]) {
  test(path+' success and failure',async()=>{
    let count=0;
    const r=await call(path,{probe:async()=>count++});
    assert.equal(count,1);
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),path===ready?{ready:true,service:'attendigo'}:{ok:true,service:'school-attendance',database:'reachable'});
    for (const probe of [undefined,async()=>{throw Error('private-test-host')}]) {
      const failure=await call(path,{probe});
      assert.equal(failure.status,503);
      assert.doesNotMatch(await failure.text(),/private-test-host/);
      assert.equal(failure.headers.get('Cloudflare-CDN-Cache-Control'),'no-store');
    }
  });
}
test('maintenance and disallowed traffic issue no queries',async()=>{
  let calls=0;
  const opts={probe:()=>calls++,maintenance:true};
  assert.equal((await call(ready,opts)).status,503);
  for(const path of ['/api/auth/me','/api/attendance','/api/offline/reachability','/sw.js'])
    assert.equal((await call(path,opts)).status,404);
  for(const method of ['POST','DELETE','PUT','PATCH'])
    assert.equal((await call('/health',opts,{method})).status,405);
  assert.equal(calls,0);
});
test('startup origin allowlist and empty HEAD',async()=>{
  for (const origin of ['https://welcome.attendigo.tech','https://untrusted.invalid']) {
    const r=await call(ready,{probe:async()=>{}},{headers:{origin},method:'HEAD'});
    assert.equal(await r.text(),'');
    assert.equal(r.headers.get('access-control-allow-origin'),origin.includes('untrusted')?null:origin);
    assert.equal(r.headers.get('access-control-allow-credentials'),null);
  }
});
test('disabled stage cannot connect, active stage only runs SELECT 1 and closes even on failure',async()=>{
  let connects=0,ends=0,queries=[];
  class Mock {
    async connect(){connects++}
    async query(q){queries.push(q.text);if(connects===2)throw Error('timeout');return {rows:[[1]]}}
    async end(){ends++}
  }
  const env={STAGE_DB:{connectionString:'synthetic'}};
  await assert.rejects(createProbe(env,Mock));
  assert.equal(connects,0);
  env.ATTENDIGO_STAGE='synthetic';
  await createProbe(env,Mock)();
  await assert.rejects(createProbe(env,Mock));
  assert.equal(ends,2);
  assert.deepEqual(queries,['SELECT 1','SELECT 1']);
});
