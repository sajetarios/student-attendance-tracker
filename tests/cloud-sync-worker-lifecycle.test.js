'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {cloudSyncConfigured}=require('../cloud-sync-routes');
test('Cloud worker starts only with a valid global or per-school credential',()=>{
 assert.equal(cloudSyncConfigured({}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SHARED_SECRET:'short'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:'invalid json'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:'null'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SHARED_SECRET:'x'.repeat(32)}),true);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:JSON.stringify({TEST:'x'.repeat(32)})}),true);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:JSON.stringify({TEST:'short'})}),false);
});

test('runtime starts cloud work only with credentials and drains a pending job before closing the pool',async()=>{
 const {createApplication}=require('../server');
 const keys=['CLOUD_SYNC_SHARED_SECRET','CLOUD_SYNC_SCHOOL_SECRETS_JSON','ATTENDIGO_MIGRATION_MODE'];
 const old=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 try{
  process.env.ATTENDIGO_MIGRATION_MODE='';
  for(const credentials of [{},{CLOUD_SYNC_SHARED_SECRET:'x'.repeat(32)},{CLOUD_SYNC_SCHOOL_SECRETS_JSON:JSON.stringify({TEST:'x'.repeat(32)})}]){
   for(const key of keys.slice(0,2)){if(credentials[key]===undefined)delete process.env[key];else process.env[key]=credentials[key];}
   let entered,release,count=0,ended=false;
   const started=new Promise(resolve=>{entered=resolve;});
   const pending=new Promise(resolve=>{release=resolve;});
   const pool={async query(sql){
    if(String(sql).startsWith('UPDATE school_cloud_sync_outbox')){count++;entered();await pending;}
    return {rows:[],rowCount:0};
   },async end(){ended=true;}};
   const runtime=createApplication({pool,closePool:true,port:0,host:'127.0.0.1',dependencies:{migrate:async()=>({applied:[],total:105}),preflight:async()=>{},startSmsWorker:()=>({stop:async()=>{}}),startParentPushWorker:()=>null}});
   try{
    await runtime.start();
    if(Object.keys(credentials).length){
     await started;const closing=runtime.close();await new Promise(resolve=>setImmediate(resolve));
     assert.equal(count,1);assert.equal(ended,false);release();await closing;
    }else{await new Promise(resolve=>setImmediate(resolve));assert.equal(count,0);await runtime.close();}
    assert.equal(ended,true);
   }finally{release();await runtime.close();}
  }
 }finally{for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
