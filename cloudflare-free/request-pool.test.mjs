import test from 'node:test';
import assert from 'node:assert/strict';
import {pool,withAuthDb} from './request-pool.mjs';
const enabled = id=>({AUTH_DB:{connectionString:id},MAINTENANCE:'false'});
class Client {
  constructor({connectionString,max}){ this.id=connectionString;assert.equal(max,2); }
  on(){}
  async query(){ await new Promise(r=>setImmediate(r));return this.id; }
  async connect(){return this}
  async end(){assert(!this.closed);this.closed=true}
}
test('overlapping requests never share clients',async()=>{
  await Promise.all(Array.from({length:24},async(_,i)=>{
    const id=String(i);
    const db=await withAuthDb(enabled(id),Client,async()=>{
      assert.equal(await pool.query(),id);
      const db=await pool.connect();
      assert.equal(db.id,id);
      return db;
    });
    assert.equal(db.closed,true);
  }));
  assert.throws(()=>pool.query(),/No active/);
});
test('failure closes request and prevents late queries',async()=>{
  let db,late,release;
  const done=new Promise(resolve=>release=resolve);
  await assert.rejects(withAuthDb(enabled('x'),Client,async()=>{
    db=await pool.connect();
    late=done.then(()=>assert.throws(()=>pool.query(),/No active/));
    throw Error('synthetic');
  }),/synthetic/);
  assert(db.closed);release();await late;
});
test('missing binding and maintenance fail before client creation',async()=>{
  for(const env of [{},{AUTH_DB:enabled('x').AUTH_DB},{...enabled('x'),MAINTENANCE:'true'},{MAINTENANCE:'false'}])
    await assert.rejects(withAuthDb(env,null,null),/unavailable/);
});
test('usage metering attaches exactly once per request database',async()=>{
  const hook=()=>{};
  assert.throws(()=>pool.on('end',hook),/Unsupported/);
  pool.on('connect',hook);
  class Metered extends Client {
    on(event,fn){
      if(event==='error')return;
      assert.equal(event,'connect');
      assert.equal(fn,hook);
      this.hits=(this.hits||0)+1;
    }
  }
  await Promise.all(['first','second'].map(id=>withAuthDb(enabled(id),Metered,async()=>{
    const db=await pool.connect();
    assert.equal(await pool.query(),id);
    assert.equal(db.hits,1);
  })));
});
