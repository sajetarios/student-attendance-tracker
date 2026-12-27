import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPhotoContinuity} from './photo-continuity.mjs';
test('only a complete cross-school result can confirm photo coverage',async()=>{
  const run=row=>checkPhotoContinuity({async query({text}){
    assert.match(text,/^\s*SELECT/);
    assert.doesNotMatch(text,/\b(DELETE|UPDATE|INSERT|DROP|ALTER)\b/i);
    return {rows:[row]};
  }});
  const full={complete_view:true,students_covered:true,staff_covered:true};
  assert.equal((await run(full)).verified,true);
  for(const field of Object.keys(full))assert.equal((await run({...full,[field]:false})).verified,false);
  assert.deepEqual(await run({}),{verified:false});
  assert.deepEqual(await checkPhotoContinuity({query(){throw Error('private')}}),{verified:false});
});
