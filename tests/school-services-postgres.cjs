'use strict';
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const express=require('express'),assert=require('node:assert/strict');
const {hashPassword,hashToken,createOpaqueToken}=require('../auth-security');
const target=new URL(process.env.DATABASE_URL);
assert.ok(['127.0.0.1','localhost'].includes(target.hostname)&&target.pathname==='/school_attendance_test');
const pool=new Pool({connectionString:target.href});
async function main(){
 const app=express();app.use(express.json());
 const guards=require('../auth-middleware').createAuthMiddleware(pool);
 require('../school-services').registerSchoolServices(app,pool,guards);
 require('../platform-plan-routes').registerPlatformPlanRoutes(app,pool,guards);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try{
  const one=async(sql,args)=>(await pool.query(sql,args)).rows[0];
  const code='Q'+randomUUID().slice(0,8),password=randomUUID();
  const school=async suffix=>(await one("INSERT INTO schools(school_code,school_name) VALUES($1,'Synthetic school') RETURNING school_id",[code+suffix])).school_id;
  const a=await school('A'),b=await school('B');
  const secret=await hashPassword(password);
  async function account(schoolId,role){
   const department=(await one(`INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'UNASSIGNED','Unassigned') RETURNING department_id`,[schoolId])).department_id;
   const uid=(await one('INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role) VALUES($1,$2,$3,$3,$4,$5) RETURNING user_id',[schoolId,department,code,secret,role])).user_id;
   const login=async()=>{
    const token=createOpaqueToken();
    const {session_id}=await one("INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,now()+interval '5 minutes') RETURNING session_id",[hashToken(token),schoolId,uid]);
    return {token,id:session_id};
   };
   return {login,...await login()};
  }
  const admin=await account(a,'SCHOOL_ADMIN'),other=await account(b,'SCHOOL_ADMIN'),old=await admin.login();
  const root=(await one("INSERT INTO platform_users(username,display_name,password_hash) VALUES($1,$1,$2) RETURNING user_id",[code,secret])).user_id;
  const token=createOpaqueToken();
  await one("INSERT INTO user_sessions(token_hash,principal_type,platform_user_id,expires_at) VALUES($1,'PLATFORM',$2,now()+interval '5 minutes')",[hashToken(token),root]);
  async function call(path,credential,body,method){
   const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:method||(body?'POST':'GET'),headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
   return {status:response.status,data:await response.json().catch(()=>null)};
  }
  const sessions='self/sessions',support='self/support';
  const listing=await call(sessions,admin.token);
  assert.equal(listing.data.sessions.length,2);
  assert.equal(listing.data.sessions.filter(x=>x.current).length,1);
  const label=(id,device)=>call(sessions+'/recognize',admin.token,{id,device});
  assert.equal((await label(old.id,'Personal tablet')).status,400);
  assert.equal((await label(other.id,null)).status,404);
  assert.equal((await label(admin.id,'Avoid MFA')).status,400);
  const expiry=listing.data.sessions[0].expires_at;
  assert.equal((await label(admin.id,'Personal tablet')).status,200);
  const device=(await call(sessions,admin.token)).data.sessions[0];
  assert.equal(device.recognized_browser,'Personal tablet');
  assert.equal(device.expires_at,expiry);
  assert.equal((await label(admin.id,null)).status,200);
  assert.equal((await call(sessions+'/revoke',admin.token,{id:other.id})).status,404);
  assert.equal((await call(sessions+'/revoke',admin.token,{id:admin.id})).status,400);
  assert.equal((await call(sessions+'/revoke',admin.token,{id:old.id})).status,200);
  assert.equal((await call(sessions,old.token)).status,401);
  const ticket={topic:'Offline sync',id:randomUUID(),priority:'Normal',revision:0,status:'Open',reply:'Cannot save'};
  assert.equal((await call(support,admin.token,{...ticket,reply:'sensitive free text'})).status,400);
  assert.equal((await call(support,admin.token,ticket)).status,200);
  assert.equal((await call(support,other.token)).data.tickets.length,0);
  assert.equal((await call('platform/'+support,token)).data.tickets[0].ticket_id,ticket.id);
  const reply={id:ticket.id,revision:1,status:'Resolved',reply:'Service restored'};
  assert.equal((await call(support,other.token,reply)).status,409);
  assert.equal((await call('platform/'+support,token,reply)).status,200);
  assert.equal((await call(support,admin.token,reply)).status,409);
  assert.equal((await call(support,admin.token)).data.tickets[0].thread.length,2);
  assert.equal((await call('admin/onboarding/verify',admin.token,{step:'device',confirmed:true})).status,200);
  const prefix='platform/schools/'+a,ledger=prefix+'/ledger';
  assert.equal((await call(ledger,admin.token)).status,401);
  const plan=await one("INSERT INTO platform_plans(name,code,monthly_price_php,features,limits) VALUES('Synthetic plan',$1,100,'{}','{}') RETURNING plan_id",[code.toLowerCase()]);
  const terms={planId:plan.plan_id,status:'TRIAL',overrides:{},agreedPrice:'53.20',discount:'3.19',endsAt:null};
  assert.equal((await call(prefix+'/subscription',token,{...terms,discount:'53.21'},'PUT')).status,400);
  assert.equal((await call(prefix+'/subscription',token,terms,'PUT')).status,200);
  const invoice={id:randomUUID(),months:2,billingStart:'2026-12',due:'2099-06-01',rate:'50.01'};
  assert.equal((await call(ledger+'/invoice',token,{...invoice,billingStart:'2026-13'})).status,400);
  assert.equal((await call(ledger+'/invoice',token,invoice)).status,200);
  assert.equal((await call(ledger+'/invoice',token,invoice)).status,409);
  const pay=amount=>({id:randomUUID(),reference:randomUUID(),invoice:invoice.id,amount});
  assert.equal((await call('platform/schools/'+b+'/ledger/payment',token,pay('1'))).status,404);
  assert.equal((await call(ledger+'/payment',token,pay('0.005'))).status,400);
  const pair=await Promise.all([1,2].map(()=>call(ledger+'/payment',token,pay('60.01'))));
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const last=pay('40.01');
  assert.equal((await call(ledger+'/payment',token,last)).status,200);
  assert.equal((await call(ledger+'/payment',token,last)).status,409);
  const read=await call(ledger,token);
  assert.equal(read.data.invoices[0].balance,'0.00');
  assert.equal(read.data.profile.rate,'50.01');
  assert.equal(read.data.payments.length,2);
  assert.ok(Number.isFinite(Date.parse(read.data.profile.as_of)));
  const saved=read.data.invoices[0];
  assert.equal(saved.billing_start,'2026-12-01');
  assert.equal(saved.monthly_php,'50.01');
  assert.match(saved.invoice_no,/^[1-9][0-9]*$/);
  assert.equal(new Set(read.data.payments.map(p=>p.payment_no)).size,2);
  for(const p of read.data.payments)assert.match(p.payment_no,/^[1-9][0-9]*$/);
  const legacy={...invoice,id:randomUUID()};delete legacy.billingStart;
  assert.equal((await call(ledger+'/invoice',token,legacy)).status,200);
  const again=(await call(ledger,token)).data;
  const legacyRow=again.invoices.find(i=>i.invoice_id===legacy.id);
  assert.equal(legacyRow.billing_start,null);
  assert.notEqual(legacyRow.invoice_no,saved.invoice_no);
  assert.equal(again.invoices.find(i=>i.invoice_id===invoice.id).invoice_no,saved.invoice_no);
  assert.equal((await call('platform/schools/'+b+'/ledger',token)).data.invoices.length,0);
  const permissions=await one(`SELECT bool_or(has_sequence_privilege(client,seq,'USAGE,SELECT,UPDATE')) AS exposed
   FROM unnest(ARRAY[pg_get_serial_sequence('school_invoices','invoice_no'),
    pg_get_serial_sequence('school_payments','payment_no')]) seq CROSS JOIN unnest(ARRAY['anon','authenticated']) client`);
  assert.equal(permissions.exposed,false);
  assert.equal((await call('platform/financial-summary',token)).status,200);
  const proof={code:code+'A',currentPassword:password};
  assert.equal((await call(ledger+'/export',token,{...proof,kind:'configuration',code:code+'B'})).status,409);
  for(const kind of ['configuration','academic','attendance','enrollment']){
   const exported=await call(ledger+'/export',token,{...proof,kind,day:'2026-12-17'});
   assert.equal(exported.status,200);
   assert.equal(exported.data.school,proof.code);
   assert.doesNotMatch(JSON.stringify(exported.data),/password_hash|qr_token|token_hash/);
  }
  assert.equal((await call(ledger+'/retain',token,{...proof,until:'2099-01-01',archive:false})).status,200);
  assert.equal((await call(ledger+'/retain',token,{...proof,until:'2098-01-01',archive:false})).status,409);
  assert.equal((await call(prefix+'/records',admin.token)).status,401);
  const records=await call(prefix+'/records',token);
  assert.equal(records.status,200);
  assert.equal(records.data.profile.school_code,proof.code);
  assert.equal(records.data.profile.retain_until,'2099-01-01');
  assert.equal(records.data.history.filter(row=>row.action==='SCHOOL_EXPORT').length,4);
  assert.ok(Array.isArray(records.data.archived));
  assert.ok(!('invoices' in records.data||'payments' in records.data));
  const controls=await one(`SELECT count(*)::int n,bool_and(relrowsecurity AND NOT has_table_privilege('anon',oid,'SELECT,UPDATE,INSERT,DELETE')
    AND NOT has_table_privilege('authenticated',oid,'SELECT,UPDATE,INSERT,DELETE')) AS safe FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relname IN ('school_invoices','school_payments','support_requests','school_service_settings','service_windows')`);
  assert.deepEqual(controls,{n:5,safe:true});
  console.log('PASS isolated school services, session revocation, conflict checks, PHP ledger, exports, retention and client isolation');
 }finally{server.close();await pool.end();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
