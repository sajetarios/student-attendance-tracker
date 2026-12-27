import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{checkDatabase} from './production-health.mjs';

test('private health checks permit exactly one constant read and always disconnect',async()=>{
  for(const failure of ['connect','query','result',null]){
    const calls=[];
    class Driver {
      on(){}
      async connect(){calls.push('connect');if(failure==='connect')throw Error()}
      async query(q){
        calls.push(q.text);
        if(failure==='query')throw Error();
        return {rows:[[failure==='result'?0:1]]};
      }
      async end(){calls.push('end')}
    }
    const check=checkDatabase({connectionString:'mock'},Driver);
    if(failure)await assert.rejects(check);else await check;
    assert.deepEqual(calls,failure==='connect'?['connect','end']:['connect','SELECT 1','end']);
  }
});
test('private entry fails closed for missing credentials and never accepts a write',async()=>{
  for(const [path,method,status] of [['/health','GET',503],['/api/startup-readiness','GET',503],
    ['/api/health','POST',405],['/api/auth/me','GET',404]]){
    const response=await worker.fetch(new Request('https://local.invalid'+path,{method}),{MAINTENANCE:'false'});
    assert.equal(response.status,status);
    assert.match(response.headers.get('cache-control'),/no-store/);
  }
});
