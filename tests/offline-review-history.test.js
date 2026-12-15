'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerGateOfflineRoutes}=require('../gate-offline-routes');
const {randomUUID}=require('node:crypto');
function setup(query){
 const routes={};
 const auth={schoolId:randomUUID(),userId:randomUUID()};
 const authenticate=()=>{},admin=()=>{};
 registerGateOfflineRoutes({get:(path,...handlers)=>routes[path]=handlers,post(){}},{query},{
  authenticateSchoolClient:authenticate,requireSchoolRoles:role=>role==='SCHOOL_ADMIN'?admin:()=>{}
 });
 return async(path,id)=>{
  const [login,role,handle]=routes['/api/gate/offline/review'+path];
  assert.equal(login,authenticate);assert.equal(role,admin);
  const res={headers:{},code:200,set(k,v){this.headers[k]=v},status(code){this.code=code;return this},end(body){this.body=body},json(body){this.body=body}};
  await handle({auth,params:{id},query:{}},res);
  assert.match(res.headers['Cache-Control'],/no-store/);
  return res;
 };
}
test('review preserves verified directions and keeps unmatched observations unknown',async()=>{
 const call=setup(async(sql,params)=>{
  assert.match(sql,/movement.school_id=o.school_id/);
  assert.match(sql,/movement.event_id=o.event_id AND movement.staff_user_id::text=o.subject_reference/);
  assert.match(sql,/movement.verification_status='VERIFIED'/);
  assert.match(sql,/accepted.event_id=o.event_id AND accepted.student_id::text=o.subject_reference/);
  assert.match(sql,/accepted.sync_status='ACCEPTED'/);
  assert.match(sql,/staff.school_id=o.school_id/);
  assert.equal(params.length,2);
  return {rows:['TIME_IN','TIME_OUT','UNKNOWN'].map(direction=>({direction,deviceTime:new Date(),serverReceivedAt:new Date()}))};
 });
 assert.deepEqual((await call('')).body.items.map(row=>row.direction),['TIME_IN','TIME_OUT','UNKNOWN']);
});
test('admin thumbnail resolves only through same-school staff observation',async()=>{
 const id=randomUUID(),user=randomUUID(),bytes=Buffer.from('ffd8ff000000000000000000','hex');
 let school;
 const call=setup(async(sql,args)=>{
  if(sql.includes('offline_gate_observations')){
   assert.match(sql,/u.school_id=o.school_id/);assert.match(sql,/o.subject_kind='STAFF'/);
   school=args[0];return {rows:args[1]===id?[{user_id:user}]:[]};
  }
  assert.deepEqual(args,[school,'STAFF',user]);
  return {rowCount:1,rows:[{thumb_data:bytes}]};
 });
 const path='/:id/photo';
 assert.equal((await call(path,'bad')).code,400);
 assert.equal((await call(path,randomUUID())).code,404);
 const result=await call(path,id);
 assert.equal(result.headers['Content-Type'],'image/jpeg');
 assert.deepEqual(result.body,bytes);
});
