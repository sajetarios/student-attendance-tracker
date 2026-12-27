import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateConfig} from './private-config.mjs';
test('private production Worker declares no public ingress, schedules or unrelated bindings',()=>{
  const id='b'.repeat(32);
  const c=privateConfig(id);
  assert.equal(c.name,'attendigo-api');
  assert.equal(c.main,'production-health.mjs');
  assert.equal(c.workers_dev,false);
  assert.equal(c.preview_urls,false);
  assert.deepEqual(c.routes,[]);
  assert.deepEqual(c.hyperdrive,[{binding:'AUTH_DB',id}]);
  assert.deepEqual(c.vars,{MAINTENANCE:'false'});
  for(const key of ['triggers','r2_buckets','services','assets','build','route'])assert.ok(!(key in c));
});
test('reject missing IDs, DB URLs and injected values',()=>{
  for(const input of [undefined,null,'postgresql://example.invalid/db','a'.repeat(32)+'\n','x'.repeat(32)])assert.throws(()=>privateConfig(input));
});
