// Separate bundle for validation. No HTTP interface, no cron configured.
// Never enable concurrently with the Render background workers.
import {Pool} from 'pg';
import serverJobs from 'attendigo:server-jobs';
import suspension from '../suspension-policy.js';
import insights from '../principal-insights.js';
import sms from '../sms-service.js';
import push from '../parent-web-push.js';
import sync from '../cloud-sync-routes.js';
import {withAuthDb,pool} from './request-pool.mjs';

export async function runScheduled(event,env,Driver=Pool){
 if(env.JOB_OWNER!=='cloudflare'||env.MAINTENANCE!=='false')return;
 if(event.cron!=='* * * * *'||!Number.isSafeInteger(event.scheduledTime))throw Error('Invalid schedule');
 event.noRetry();
 const time=new Date(event.scheduledTime);
 return withAuthDb(env,Driver,async()=>{
   const server=serverJobs(pool);
   const tasks=[server.processDueTeacherReturns];
   if(time.getUTCMinutes()===0){
     tasks.push(server.pruneExpiredSessionsAndLimits,()=>insights.publishWeekly(pool));
     if(time.getUTCHours()===16)tasks.push(()=>suspension.refreshIndefinite(pool));
   }
   if(env.OUTBOX_OWNER==='cloudflare'){
     if(sms.providerReady(env))tasks.push(()=>sms.startSmsWorker(pool,{env}).tick());
     if(push.vapidConfig(env))tasks.push(()=>push.startParentPushWorker(pool,{env}).tick());
     if(sync.cloudSyncConfigured(env))tasks.push(()=>sync.processCloudSyncOutbox(pool));
   }
   let failed=false;
   for(const run of tasks){
     try{if((await run())?.failed)failed=true}catch{failed=true}
   }
   if(failed)throw Error('Scheduled work incomplete');
 });
}
export default {async scheduled(event,env){await runScheduled(event,env)}};
