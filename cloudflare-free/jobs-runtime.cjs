'use strict';
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {buildJobs}=require('./jobs-build.cjs');
async function check(){
 const script=(await buildJobs({entryPoints:undefined,stdin:{resolveDir:__dirname,contents:`
 import {runScheduled} from './jobs.mjs';
 export default {async fetch(request){
   const mode=new URL(request.url).pathname.slice(1),events=[];
   class Fixture {
     on(){}
     async query(text){
       const type=['WITH due AS','DELETE FROM user_sessions','DELETE FROM student_sessions',
        'DELETE FROM class_qr_pin_ip_limits','SELECT DISTINCT u.school_id','FROM school_memoranda',
        'UPDATE sms_outbox SET status', 'BEGIN','FROM sms_outbox o','COMMIT'].findIndex(key=>text.includes(key));
       events.push(type);
       if(type<0)throw Error('Unexpected SQL');
       if(mode==='fault'&&type===0)throw Error('synthetic');
       return {rows:[],rowCount:0};
     }
     async connect(){return this}
     release(){}
     async end(){events.push('closed')}
   }
   const env={AUTH_DB:{connectionString:'fixture'},MAINTENANCE:mode==='maintenance'?'true':'false',
    OUTBOX_OWNER:mode==='outbox'?'cloudflare':'render',JOB_OWNER:mode==='render'?'render':'cloudflare',SMS_DELIVERY_ENABLED:'true',SEMAPHORE_API_KEY:'fixture'};
   const event={cron:'* * * * *',scheduledTime:Date.UTC(2026,11,1,mode==='daily'?16:8,mode==='minute'?1:0),
    noRetry(){events.push('once')}};
   try{await runScheduled(event,env,Fixture)}catch{events.push('failed')}
   return Response.json(events)
 }};
 `}})).outputFiles[0].text;
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'jobs-test',modules:true,script,
  compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],outboundService:()=>new Response(null,{status:403})}]}));
 try{
   await mf.ready;
   for(const [mode,expected] of Object.entries({render:[],maintenance:[],minute:['once',0,'closed'],
     outbox:['once',0,1,2,3,4,6,7,8,9,'closed'],hourly:['once',0,1,2,3,4,'closed'],daily:['once',0,1,2,3,4,5,'closed'],fault:['once',0,1,2,3,4,'closed','failed']})){
     const response=await mf.dispatchFetch('https://local.invalid/'+mode);
     assert.deepEqual(await response.json(),expected,mode);
   }
   console.log('PASS scheduled ownership, maintenance, minute, hourly, Manila midnight and failure isolation');
 }finally{await mf.dispose()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
