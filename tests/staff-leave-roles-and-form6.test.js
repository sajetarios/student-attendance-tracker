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
 const invoke=async(path,role,userId='00000000-0000-4000-8000-000000000002',method='GET')=>{
  const req={auth:{role,userId,schoolId:'00000000-0000-4000-8000-000000000003'},query:{}};
  const res={statusCode:200,status(n){this.statusCode=n;return this;},
   json(v){this.body=v;return this;}};
  await handlers.get(method+' '+path)(req,res);
  return res;
 };
 return {invoke,queries};
}
test('legacy clients cannot retrieve balances or pending claims',async()=>{
 const h=harness();
 for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL']){
  for(const path of ['credits','credits/pending']){
   const res=await h.invoke('/api/staff-leave/'+path,role);
   assert.equal(res.statusCode,410);
   assert.equal(res.body.balances,undefined);
   assert.equal(res.body.entries,undefined);
  }
 }
 assert.equal(h.queries.length,0);
});
test('retired credit operations never write to the database',async()=>{
 const h=harness();
 for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL']){
  for(const endpoint of ['credits','credits/opening','credits/:id/verify','credits/:id/documents']){
   const res=await h.invoke('/api/staff-leave/'+endpoint,role,undefined,'POST');
   assert.equal(res.statusCode,410);
  }
 }
 assert.equal(h.queries.length,0);
});
test('leave workspace offers scheme verification without balance operations',()=>{
 const ui=read('public/staff-leave-ui.js');
 assert.doesNotMatch(ui,/call\('\/credits/);
 assert.match(ui,/Verify employee leave scheme/);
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

test('Form 6 commutation uses an accessible optional radio group and keeps leave eligibility',()=>{
 const ui=read('public/staff-leave-ui.js');
 assert.match(ui,/class="leave-commutation-choice" role="group" aria-labelledby="leaveCommutationLabel" aria-describedby="leaveCommutationHelp"/);
 assert.match(ui,/<input type="radio" name="commutation" value="NOT_REQUESTED" checked>/);
 assert.match(ui,/<input type="radio" name="commutation" value="REQUESTED">/);
 assert.doesNotMatch(ui,/<input[^>]+name="commutation"[^>]+required/);
 assert.match(ui,/Attendigo does not process payments/);
 assert.doesNotMatch(ui,/subject to HR review|if HR confirms|HR will determine/);
 const start=ui.indexOf('   const refreshCreditChoice=()=>{');
 const end=ui.indexOf('   birthdayAction.addEventListener',start);
 assert.ok(start>=0&&end>start);
 const vm=require('node:vm');
 for(const [leaveType,scheme,disabled,invalid] of [
  ['SICK','REGULAR_VL_SL',false,false],['VACATION','REGULAR_VL_SL',false,false],
  ['SPECIAL_PRIVILEGE','REGULAR_VL_SL',true,false],['WELLNESS','REGULAR_VL_SL',true,false],
  ['SPECIAL_PRIVILEGE','TEACHING_VSC',true,true]
 ]) {
  const commutationControl={value:'REQUESTED'},commutationRadios=[{},{}];
  let validity='';
  const context={certifiedScheme:scheme,leaveTypeControl:{value:leaveType,setCustomValidity:value=>{validity=value;}},
   sickInfo:{},start:{value:''},end:{value:''},manilaDate:()=> '2026-11-30',
   commutationControl,commutationRadios,commutationInfo:{},typeInfo:{},updateBirthdayHint(){}};
  vm.runInNewContext(ui.slice(start,end)+'\nrefreshCreditChoice();',context);
  assert.equal(commutationControl.value,disabled?'NOT_REQUESTED':'REQUESTED',leaveType+'/'+scheme);
  assert.ok(commutationRadios.every(radio=>radio.disabled===disabled));
  assert.equal(Boolean(validity),invalid,'teaching eligibility must remain enforced');
 }
});

test('leave filing omits the credit selector and uses only explicit or verified credit mapping',()=>{
 const ui=read('public/staff-leave-ui.js');
 const filing=ui.slice(ui.indexOf('function newRequest()'),ui.indexOf('async function renderScheme('));
 assert.doesNotMatch(filing,/Applicable leave credit|accountControl|leave-credit-guidance|Ask your School Admin if verification is needed/);
 const mapping=filing.match(/payload\.creditAccount=([^;]+);/)[1];
 const vm=require('node:vm');
 for(const [leaveType,certifiedScheme,expected] of [['VSC','UNVERIFIED','VSC'],['SICK','TEACHING_VSC','VSC'],['SICK','REGULAR_VL_SL','SL'],['SICK','UNVERIFIED','NONE'],['VACATION','REGULAR_VL_SL','VL'],['VACATION','UNVERIFIED','NONE'],['VACATION','TEACHING_VSC','NONE'],['WELLNESS','REGULAR_VL_SL','NONE'],['MATERNITY','REGULAR_VL_SL','NONE'],['SPECIAL_PRIVILEGE','REGULAR_VL_SL','NONE']]){
  assert.equal(vm.runInNewContext(mapping,{payload:{leaveType},certifiedScheme}),expected);
 }
});
