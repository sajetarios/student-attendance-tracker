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
test('ignore only the verified socket-close event during explicit shutdown',async t=>{
  const log=t.mock.method(console,'error',()=>{});
  for(const phase of ['connect','query','shutdown','other']){
    class Driver {
      on(_,fn){this.fail=()=>fn(Error(phase==='other'?'unknown':'This socket has been closed.'))}
      async connect(){if(phase==='connect')this.fail()}
      async query(){if(phase==='query')this.fail();return {rows:[[1]]}}
      async end(){if(['shutdown','other'].includes(phase))this.fail()}
    }
    const check=checkDatabase({connectionString:'mock'},Driver);
    if(phase==='shutdown')await check;else await assert.rejects(check,/interrupted/);
  }
  assert.deepEqual(log.mock.calls.map(c=>c.arguments[0]),[
    'Database connection interrupted','Database connection interrupted','Database shutdown interrupted']);
});
