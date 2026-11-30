'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createSystemReliability}=require('../system-reliability');
const {startParentPushWorker}=require('../parent-web-push');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('diagnostics stop waits for an active sample and cannot schedule or run another',async()=>{
 const entered=deferred(),release=deferred();let connects=0,released=0;
 const pool={async connect(){connects++;entered.resolve();await release.promise;return {
  async query(sql){return {rows:sql.includes('pg_try_advisory_xact_lock')?[{locked:false}]:[]};},release(){released++;}
 };}};
 const service=createSystemReliability(pool,{logger:{warn(){}}});
 service.start();const active=service.run();await entered.promise;
 let stopped=false;const stopping=service.stop().then(()=>{stopped=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(stopped,false);release.resolve();await stopping;await active;
 assert.equal(released,1);service.start();assert.equal(await service.run(),null);assert.equal(connects,1);
});

test('parent push stop drains a pending database operation and prevents new claims or ticks',async()=>{
 const key=crypto.createECDH('prime256v1');key.generateKeys();
 const env={PARENT_PUSH_VAPID_PUBLIC_KEY:key.getPublicKey().toString('base64url'),PARENT_PUSH_VAPID_PRIVATE_KEY:key.getPrivateKey().toString('base64url'),PARENT_PUSH_VAPID_SUBJECT:'mailto:synthetic@example.invalid'};
 const entered=deferred(),release=deferred();let calls=0;
 const pool={async query(){calls++;entered.resolve();await release.promise;return {rows:[]};}};
 const worker=startParentPushWorker(pool,{env,pollMs:5});await entered.promise;
 let stopped=false;const stopping=worker.stop().then(()=>{stopped=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(stopped,false);release.resolve();await stopping;
 await worker.tick();await new Promise(resolve=>setTimeout(resolve,15));assert.equal(calls,1);
});
