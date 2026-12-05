'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {register}=require('../jhs-ecr');

function harness(pool){
 const routes=new Map();
 const app={
  get(path,...handlers){routes.set('GET '+path,handlers.at(-1));},
  post(path,...handlers){routes.set('POST '+path,handlers.at(-1));}
 };
 register(app,pool,{authenticateSchoolClient(){},requireSchoolRoles(){return ()=>{};}});
 return routes;
}
function response(){
 return {code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
}
const school='fictional-school',teacher='fictional-teacher',year='00000000-0000-0000-0000-000000000001';
test('academic routes return a clear 503 and never report a save when a database connection cannot be acquired',async()=>{
 const routes=harness({connect:async()=>{throw Error('private database error');}});
 for(const key of ['GET /api/jhs-ecr/classes','POST /api/jhs-ecr/record','GET /api/jhs-ecr/sf9/comments','POST /api/jhs-ecr/sf9/comments','GET /api/jhs-ecr/sf9/export','POST /api/jhs-ecr/sf9/share']){
  const [method,path]=key.split(' '),res=response();
  const data={year,student:'sample'};
  await routes.get(key)({method,path,query:data,body:data,auth:{schoolId:school,userId:teacher,role:'TEACHER'}},res);
  assert.equal(res.code,503,key);
  assert.equal(res.headers['Cache-Control'],'private, no-store',key);
  assert.match(res.body.error,/temporarily unavailable/,key);
  assert.doesNotMatch(res.body.error,/private database error/,key);
  assert.equal(res.body.saved,undefined,key);
 }
});

test('ECR malformed request remains a validation error even if rollback fails',async()=>{
 let released=0,releaseError;
 const pool={connect:async()=>({
  async query(sql){
   if(sql==='ROLLBACK')throw Error('connection lost');
   if(sql.includes('FROM school_years'))return {rows:[{id:year,start:2026}]};
   return {rows:[]};
  },
  release(error){released++;releaseError=error;}
 })};
 const routes=harness(pool),res=response();
 await routes.get('POST /api/jhs-ecr/record')({method:'POST',path:'/api/jhs-ecr/record',body:null,auth:{schoolId:school,userId:teacher,role:'TEACHER'}},res);
 assert.equal(res.code,400);
 assert.match(res.body.error,/Select a class/);
 assert.equal(released,1);
 assert.match(releaseError.message,/connection lost/);
});
