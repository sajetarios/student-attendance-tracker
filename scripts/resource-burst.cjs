'use strict';
// No network, credentials or live DB. Exercise the real QR handler and its
// lookup/write queues. Simulate eligible students and successful database I/O.
const {registerClassQrRoutes,sign}=require('../class-qr-routes');
const {QR_ROTATION_MS}=require('../class-qr-pin-checkin');
const {randomUUID}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const assert=require('node:assert/strict');
async function burst(users){
 let handler,transactions=0;
 const now=Date.now(),secret=randomUUID();
 const classrooms=Array.from({length:Math.ceil(users/40)},()=>randomUUID());
 const schools=Array.from({length:3},()=>randomUUID());
 const pool={options:{max:4},
  async query(sql,[school_id,sessions]){
   await wait(3);
   return {rows:sessions.map((session_id,i)=>({ordinal:i+1,school_id,session_id,eligible:true,secret,
    school_date:'2026-12-14',starts_at:now-1000,closes_at:now+60000,period_id:session_id}))};
  },
  async connect(){
   transactions++;
   return {release(){},async query(sql,params){
    await wait(2);
    if(sql.startsWith('WITH scans'))return {rows:JSON.parse(params[2]).reverse().map(r=>({...r,occurred_at_device:r.student_id}))};
    if(sql.startsWith('WITH policy'))return {rows:[{event_id:params[7],checked_in_at:params[2]}]};
   }};
  }
 };
 registerClassQrRoutes({get(){},post(url,...f){if(url==='/api/class-qr/check-in')handler=f.at(-1);}},
   pool,{authenticateSchoolClient(){},requireSchoolRoles:()=>()=>{}});
 const calls=Array.from({length:users},(_,i)=>{
  const sessionId=classrooms[Math.floor(i/40)];
  const token=sign(secret,sessionId,Math.floor(now/QR_ROTATION_MS));
  return {auth:{type:'STUDENT',schoolId:schools[Math.floor(i/40)%3],studentId:String(i)},body:{sessionId,token}};
 });
 const start=performance.now();
 const times=[];
 const results=await Promise.all(calls.map(async req=>{
  const res={status(n){this.code=n;return this;},json(body){this.body=body;}};
  await handler(req,res);
  if(res.code===201){
   assert.equal(res.body.checkedInAt,req.auth.studentId);
   times.push(performance.now()-start);
  }else assert.equal(res.code,503);
  return res.code;
 }));
 times.sort((a,b)=>a-b);
 assert.ok(times.length);
 return {users,confirmed:times.length,retry:results.filter(n=>n===503).length,transactions,
   simulatedP95ms:Math.ceil(times[Math.ceil(times.length*.95)-1])};
}
(async()=>{for(const n of [500,1000,3000,6000])console.log(await burst(n));})().catch(e=>{console.error(e);process.exitCode=1;});
