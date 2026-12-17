'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {cents,validDate,registerSchoolServices}=require('../school-services');
test('PHP validation preserves centavos and rejects rounding or exponent notation',()=>{
 assert.equal(cents('0.01')+cents('10.2'),1021n);
 assert.equal(cents('99999999.99')*12n,119999999988n);
 for(const v of [null,[],{},3.1,'1e5','0.001','-1','+4','100000000',''])assert.equal(cents(v),null);
 assert.ok(validDate('2028-02-29'));
 assert.ok(!validDate('2027-02-29'));
});
test('school service operations require an authenticated user and all platform operations also require Super Admin',()=>{
 const platform=()=>{},school=()=>{},admin=()=>{},routes=[];
 const add=(path,...handlers)=>routes.push({path,handlers});
 registerSchoolServices({get:add,post:add},null,{authenticateSchoolClient:school,authenticatePlatform:platform,requirePlatformAdmin:admin,requireSchoolRoles:()=>()=>{}});
 assert.ok(routes.length>=15);
 for(const {path,handlers} of routes){
  if(path.startsWith('/api/platform/'))assert.deepEqual(handlers.slice(0,2),[platform,admin],path);
  else assert.equal(handlers[0],school,path);
 }
});
