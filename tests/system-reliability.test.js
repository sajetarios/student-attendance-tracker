'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify,filterInput,releaseInfo,CHECKS,createSystemReliability}=require('../system-reliability');
test('diagnostics distinguish ordinary inactivity from repeated server failure',()=>{
 const base={requests:1,errors:1,slow:1,queuedOld:0,integrity:0,readinessFailures:0};
 assert.equal(classify(base).some(x=>x.active),false);
 assert.equal(classify({...base,requests:30,errors:5}).find(x=>x.key==='api-5xx').active,true);
 assert.equal(classify({...base,queuedOld:1}).find(x=>x.key==='cloud-retry-old').active,true);
});
test('filters reject untrusted values; backup status never assumes a successful backup',()=>{
 assert.equal(filterInput({severity:"HIGH' OR 1=1"}),null);
 assert.equal(filterInput({from:'2026-02-30'}),null);
 assert.ok(filterInput({status:'ACKNOWLEDGED',from:'2026-11-01'}));
 assert.equal(releaseInfo({ATTENDIGO_PRIMARY_DATABASE:'supabase',ATTENDIGO_BACKUP_KEY_BASE64:'configured',ATTENDIGO_BACKUP_SIGNED_PUT_URL:'configured'}).backup.status,'NOT_VERIFIED');
 assert.equal(releaseInfo({}).backup.lastSuccessfulBackup,null);
 assert.ok(CHECKS.every(([,sql])=>/^SELECT/.test(sql)&&!/UPDATE|DELETE|INSERT/i.test(sql)));
});
test('both operational administration routes are protected; client readiness writes are authenticated',()=>{
 const routes=[];const app={get:(...a)=>routes.push(a),patch:(...a)=>routes.push(a),post:(...a)=>routes.push(a)};
 const auth=()=>{},admin=()=>{},school=()=>{};
 createSystemReliability({}).register(app,{authenticatePlatform:auth,requirePlatformAdmin:admin,authenticateSchoolClient:school});
 assert.equal(routes.length,3);
 assert.deepEqual(routes[0].slice(1,3),[auth,admin]);assert.deepEqual(routes[1].slice(1,3),[auth,admin]);assert.equal(routes[2][1],school);
});
test('concurrent failed sampling shares one diagnostic attempt and returns no healthy result',async()=>{
 let calls=0;const svc=createSystemReliability({connect:async()=>{calls++;throw Error('secret');}},{logger:{warn:()=>{}}});
 const a=svc.run(),b=svc.run();assert.equal(a,b);assert.equal(await a,null);assert.equal(calls,1);
});
