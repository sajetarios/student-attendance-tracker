'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const mocks={
 '../staff-lunch-windows':{
  localTime:()=> '12:00',withinWindow:()=>true,officialScheduleDecision:async()=>null
 },
 '../staff-lunch-campus':{trustedDepartmentPoint:async()=>({latitude:7.2,longitude:125.6,radiusMeters:120})},
 '../staff-lunch-location':{classifyDepartmentPresence:(_point,location)=>({
  verified:location?.valid===true,
  reason:location?.valid===true?'DEPARTMENT_LOCATION_VERIFIED':'LOCATION_NOT_AVAILABLE',
  accuracyMeters:5,distanceMeters:0
 })},
 '../staff-leave-sessions':{partialDutySlotAllowed:async()=>false}
};
const restored=[];
for(const [relative,exports] of Object.entries(mocks)){
 const path=require.resolve(relative);
 restored.push([path,require.cache[path]]);
 require.cache[path]={id:path,filename:path,loaded:true,exports};
}
const {registerPresenterSelfLunchRoutes}=require('../staff-lunch-presenter-self');
for(const [path,prior] of restored){if(prior)require.cache[path]=prior;else delete require.cache[path];}
const schoolId='11111111-1111-4111-8111-111111111111';
const userId='22222222-2222-4222-8222-222222222222';
const dept='33333333-3333-4333-8333-333333333333';
function setup(opts={}){
 const queries=[];
 const db={
  async query(sql,args=[]){
   queries.push({sql,args});
   if(/FROM staff_lunch_presenter_assignments a/.test(sql))
    return {rowCount:opts.grant===false?0:1,rows:opts.grant===false?[]:[{}]};
   if(/FROM staff_attendance_events WHERE school_id/.test(sql))
    return {rowCount:opts.prior?1:0,rows:opts.prior?[{}]:[]};
   if(/SELECT setting_value FROM school_settings/.test(sql))
    return {rowCount:1,rows:[{setting_value:{enabled:true}}]};
   if(/SELECT clock_timestamp\(\) AS now/.test(sql))
    return {rowCount:1,rows:[{now:new Date()}]};
   if(/SELECT setting_value AS point/.test(sql))
    return {rowCount:1,rows:[{point:{latitude:7.2,longitude:125.6,radiusMeters:120}}]};
   if(/FROM staff_form48_approved_leaves/.test(sql))
    return {rowCount:opts.leave?1:0,rows:opts.leave?[{leave_session:'FULL'}]:[]};
   if(/FROM staff_official_business_requests/.test(sql))
    return {rowCount:opts.ob?1:0,rows:opts.ob?[{}]:[]};
   if(/FROM school_calendar_exceptions/.test(sql))
    return {rowCount:opts.closed?1:0,rows:opts.closed?[{}]:[]};
   if(/INSERT INTO staff_attendance_events/.test(sql))
    return {rowCount:1,rows:[{occurredAt:new Date()}]};
   return {rowCount:0,rows:[]};
  },
  release(){queries.push({sql:'RELEASE'})}
 };
 const routes={};
 const app={
  get(path,...handlers){routes['GET '+path]=handlers},
  post(path,...handlers){routes['POST '+path]=handlers}
 };
 const pool={connect:async()=>db,query:(...params)=>db.query(...params)};
 registerPresenterSelfLunchRoutes(app,pool,{
  authenticateSchoolClient:(_req,_res,next)=>next(),
  requireSchoolRoles:(...roles)=>{assert.deepEqual(roles,['TEACHER']);return (_req,_res,next)=>next()}
 });
 const req={auth:{schoolId,userId,departmentId:dept,type:'SCHOOL_USER',role:'TEACHER'},
  body:{slot:'AM_OUT',location:{valid:true}}};
 const res={statusCode:200,body:null,
  set(){return this},
  status(code){this.statusCode=code;return this},
  json(data){this.body=data;return this}
 };
 return {req,res,queries,handler:routes['POST /api/staff-attendance/lunch/self'].at(-1)};
}
test('self-attendance only accepts two lunch slots',async()=>{
 const h=setup();h.req.body.slot='AM_IN';
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,400);
 assert.equal(h.queries.length,0);
});
test('self-attendance requires an authenticated staff identity and department',async()=>{
 const h=setup();h.req.auth.type='STUDENT';
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,403);
 assert.equal(h.queries.length,0);
});
test('revoked or unassigned presenter cannot create a DTR punch',async()=>{
 const h=setup({grant:false});
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,403);
 assert.ok(h.queries.some(x=>x.sql==='ROLLBACK'));
 assert.ok(!h.queries.some(x=>/INSERT INTO staff_attendance_events/.test(x.sql)));
});
test('one-time lunch slots reject an existing verified or pending punch',async()=>{
 const h=setup({prior:true});
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,409);
 assert.equal(h.res.body.alreadyRecorded,true);
 assert.ok(!h.queries.some(x=>/INSERT INTO staff_attendance_events/.test(x.sql)));
});
test('missing fresh location evidence fails closed without creating a punch',async()=>{
 const h=setup();h.req.body.location=null;
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,422);
 assert.ok(h.queries.some(x=>x.sql==='ROLLBACK'));
 assert.ok(!h.queries.some(x=>/INSERT INTO staff_attendance_events/.test(x.sql)));
});
test('a verified presenter writes exactly one DTR event and audit in one transaction',async()=>{
 const h=setup();
 await h.handler(h.req,h.res);
 assert.equal(h.res.statusCode,201);
 assert.equal(h.res.body.status,'VERIFIED');
 const inserts=h.queries.filter(x=>/INSERT INTO staff_attendance_events/.test(x.sql));
 assert.equal(inserts.length,1);
 assert.match(inserts[0].sql,/'SELF_SERVICE','VERIFIED','PRESENTER_GPS'/);
 assert.ok(h.queries.some(x=>/INSERT INTO staff_attendance_audit/.test(x.sql)));
 assert.ok(h.queries.some(x=>x.sql==='COMMIT'));
 assert.ok(h.queries.some(x=>/pg_advisory_xact_lock/.test(x.sql)));
});
