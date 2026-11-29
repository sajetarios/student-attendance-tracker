'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {registerStaffLeaveRoutes}=require('../staff-leave-routes');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');

function harness(){
 const handlers=new Map(),queries=[];
 const pool={query:async (sql,params)=>{
  queries.push({sql,params});
  if(sql.includes('FROM staff_leave_credit_entries e JOIN school_users u'))
   return {rows:[{entryId:'11111111-1111-4111-8111-111111111111',staffUserId:'00000000-0000-4000-8000-000000000001',staffName:'Simulated Administrator'}],rowCount:1};
  return {rows:[],rowCount:0};
 }};
 const app={get:(p,...f)=>handlers.set('GET '+p,f.at(-1)),
  post:(p,...f)=>handlers.set('POST '+p,f.at(-1))};
 registerStaffLeaveRoutes(app,pool,{authenticateSchoolClient:()=>{},
  requireSchoolRoles:()=>()=>{}});
 const invoke=async(path,role,userId='00000000-0000-4000-8000-000000000002')=>{
  const req={auth:{role,userId,schoolId:'00000000-0000-4000-8000-000000000003'},query:{}};
  const res={statusCode:200,status(n){this.statusCode=n;return this;},
   json(v){this.body=v;return this;}};
  await handlers.get('GET '+path)(req,res);
  return res;
 };
 return {invoke,queries};
}
test('leave credit read endpoints report external HR authority without internal balances',async()=>{
 for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN']){
  const h=harness(),res=await h.invoke('/api/staff-leave/credits/pending',role);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.managedExternallyByHr,true);
  assert.deepEqual(res.body.entries,[]);
  assert.equal(h.queries.length,0);
 }
});
test('credit balance read enforces self-or-admin scope and returns no fabricated balances',async()=>{
 const h=harness(),res=await h.invoke('/api/staff-leave/credits','TEACHER');
 assert.equal(res.statusCode,200);
 assert.equal(res.body.managedExternallyByHr,true);
 assert.deepEqual(res.body.balances,[]);
 assert.deepEqual(res.body.entries,[]);
 const denied=await h.invoke('/api/staff-leave/credits','TEACHER',{staffUserId:'00000000-0000-4000-8000-000000000099'});
 assert.equal(denied.statusCode,403);
});
test('internal leave credit write endpoints are retired with HTTP 410 and UI removes HRMS credit directory',()=>{
 const ui=read('public/staff-leave-ui.js'),routes=read('staff-leave-routes.js');
 assert.doesNotMatch(ui,/Staff certified credit directory/);
 assert.match(ui,/Leave credits are managed externally by HR/);
 assert.match(routes,/const hrRetired=\(_req,res\)=>res\.status\(410\)\.json/);
 assert.match(routes,/app\.post\('\/api\/staff-leave\/credits\/opening',\.\.\.auth,hrRetired\)/);
 assert.match(routes,/app\.post\('\/api\/staff-leave\/credits',\.\.\.auth,hrRetired\)/);
 assert.match(routes,/app\.post\('\/api\/staff-leave\/credits\/:id\/verify',\.\.\.auth,hrRetired\)/);
 assert.match(routes,/wanted!==req\.auth\.userId&&req\.auth\.role!=='SCHOOL_ADMIN'/);
});
test('CSC Form 6 blank worksheet is available before filing, but request details still require authorization',()=>{
 const ui=read('public/staff-leave-ui.js'),print=read('public/leave-form6.js');
 assert.match(ui,/leave-form6\.html\?template=1/);
 assert.match(ui,/Print prefilled CSC Form No\. 6/);
 assert.match(print,/params\.get\('template'\)==='1'/);
 assert.ok(print.indexOf("params.get('template')==='1'") <
  print.indexOf("if(!/^[a-f0-9-]{36}$/i.test(id))"));
 assert.match(print,/\/api\/staff-leave\/requests\/.*\/form6/);
 assert.match(read('public/leave-form6.html'),/Revised 2020/);
});
test('leave changes do not write gate punches or bypass school approval',()=>{
 const routes=read('staff-leave-routes.js');
 assert.doesNotMatch(routes,/INSERT INTO staff_attendance_events/i);
 assert.doesNotMatch(routes,/UPDATE staff_attendance_events/i);
 assert.doesNotMatch(routes,/INSERT INTO teacher_gate_events/i);
 assert.match(routes,/LEAVE_EXTERNAL_APPROVED/);
 assert.match(routes,/staff_form48_approved_leaves/);
});

test('Form 6 uses the staff cookie, Manila filing date and recorded decision',async()=>{
 const vm=require('node:vm');
 for(const [status,decision] of [['REJECTED','Disapproved'],['CANCELLED','Application cancelled'],['APPROVED','Fictional Officer'],['PENDING_EXTERNAL','Authorization pending']]){
  const nodes=new Map();
  const get=id=>{
   if(!nodes.has(id))nodes.set(id,{append(){},replaceChildren(){},addEventListener(){}});
   return nodes.get(id);
  };
  const request={status,leaveType:'SICK',submittedAt:'2026-11-22T17:00:00Z',
   startDate:'2026-11-23',endDate:'2026-11-23',externalApprover:'Fictional Officer'};
  let fetched=false;
  await vm.runInNewContext(read('public/leave-form6.js'),{
   URLSearchParams,location:{search:'?requestId=11111111-1111-4111-8111-111111111111'},
   window:{},sessionStorage:{getItem:()=>null},
   document:{getElementById:get,createElement:()=>({})},
   fetch:async(url,options)=>{
    assert.equal(options.credentials,'same-origin');assert.equal(options.headers.Authorization,undefined);
    fetched=true;return {ok:true,json:async()=>({request,estimatedSchoolWorkingDays:1})};
   }
  });
  assert.equal(fetched,true);
  assert.equal(get('filed').textContent,'2026-11-23');
  assert.ok(get(status==='REJECTED'?'disapproval':'officialName').textContent.includes(decision));
 }
});

test('commutation stays optional on the attendance form without HR instructions',()=>{
 const ui=read('public/staff-leave-ui.js');
 assert.match(ui,/class="leave-form6-options"><summary>Additional Form 6 options/);
 assert.match(ui,/\['NOT_REQUESTED','Not requested'\]/);
 assert.match(ui,/Attendigo does not process payments/);
 assert.doesNotMatch(ui,/subject to HR review|if HR confirms|HR will determine/);
});

test('leave filing omits the credit selector and uses only explicit or verified credit mapping',()=>{
 const ui=read('public/staff-leave-ui.js');
 const filing=ui.slice(ui.indexOf('function newRequest()'),ui.indexOf('function creditForm()'));
 assert.doesNotMatch(filing,/Applicable leave credit|accountControl|leave-credit-guidance|Ask your School Admin if verification is needed/);
 const mapping=filing.match(/payload\.creditAccount=([^;]+);/)[1];
 const vm=require('node:vm');
 for(const [leaveType,certifiedScheme,expected] of [['VSC','UNVERIFIED','VSC'],['SICK','TEACHING_VSC','VSC'],['SICK','REGULAR_VL_SL','SL'],['SICK','UNVERIFIED','NONE'],['VACATION','REGULAR_VL_SL','VL'],['VACATION','UNVERIFIED','NONE'],['VACATION','TEACHING_VSC','NONE'],['WELLNESS','REGULAR_VL_SL','NONE'],['MATERNITY','REGULAR_VL_SL','NONE'],['SPECIAL_PRIVILEGE','REGULAR_VL_SL','NONE']]){
  assert.equal(vm.runInNewContext(mapping,{payload:{leaveType},certifiedScheme}),expected);
 }
});
