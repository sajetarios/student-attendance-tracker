'use strict';
const {createIpRateLimiter}=require('./request-limiter');
const {verifyPassword}=require('./auth-security');
const uuid=v=>typeof v==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
function validDate(s){
 return typeof s==='string' && /^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
}
function cents(s){
 if(typeof s!=='string'||!/^\d{1,8}(?:\.\d{1,2})?$/.test(s))return null;
 const [whole,fraction='']=s.split('.');
 return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
}
function check(condition,message='Check the required fields.',status=400){
 if(!condition)throw Object.assign(new Error(message),{safeStatus:status});
}
const today="(now() AT TIME ZONE 'Asia/Manila')::date";
const replies={
 Open:['Cannot open','Cannot save','Wrong status','Missing option','Need instructions','Still happening','Fixed on my device'],
 'In progress':['Investigating','Check the on-screen guide','Reconnect and retry','Sign in again with the same account','Contact your school administrator privately','Please verify on your device'],
 Resolved:['Resolved with requester','Configuration corrected','Service restored','Instructions provided']
};
const topics=['Attendance','Offline sync','School setup','Reports','Account access','Class schedules','Grades','Notifications'];
const priorities=['Normal','High','Urgent'];
const services=['School portals','Reports','Attendance sync','Account access'];

function registerSchoolServices(app,pool,guards){
 const devices=['Personal phone','Personal tablet','Personal computer','School device'];
 const superGuard=[guards.authenticatePlatform,guards.requirePlatformAdmin];
 const school=[guards.authenticateSchoolClient,(req,res,next)=>{
  if(!['SCHOOL_USER','STUDENT'].includes(req.auth?.type)||!req.auth.schoolId)return res.sendStatus(403);
  next();
 }];
 const admin=[...school,guards.requireSchoolRoles('SCHOOL_ADMIN')];
 const rate=createIpRateLimiter({windowMs:60000,maxRequests:12,keyForRequest:req=>req.auth.studentAccountId||req.auth.userId,message:'Wait a minute before trying again.'});
 const passwordLimit=createIpRateLimiter({windowMs:900000,maxRequests:5,countOnlyFailures:true,keyForRequest:req=>req.auth.userId,message:'Please wait before trying another password.'});
 function route(method,path,guard,fn){
  app[method]('/api/'+path,...guard,async(req,res)=>{
   res.set('Cache-Control','private, no-store');
   let db;
   try{
    db=await pool.connect();
    await db.query('BEGIN');
    const rows=async(sql,values=[])=>(await db.query(sql,values)).rows;
    const one=async(...args)=>(await rows(...args))[0];
    const a=req.auth,actor=a.studentAccountId||a.userId;
    const audit=async(action,entity,id,details={},schoolId=a.schoolId||null)=>rows(
     `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[schoolId,a.type==='PLATFORM_USER'?'PLATFORM':'SCHOOL',actor,action,entity,id,details]);
    const data=await fn({a,actor,body:req.body||{},params:req.params,rows,one,audit});
    await db.query('COMMIT');
    res.json(data);
   }catch(e){
    if(db)await db.query('ROLLBACK').catch(()=>{});
    if(e.safeStatus)return res.status(e.safeStatus).json({error:e.message});
    if(e.code==='23505')return res.status(409).json({error:'Already recorded. Refresh and check the existing reference.'});
    res.status(503).json({error:'Could not confirm this request. Refresh to verify before trying again.'});
   }finally{db?.release();}
  });
 }
 for(const [base,guard,platform] of [['self',school,false],['platform/self',superGuard,true]]){
  // Only fixed predicates. Never return token hashes or authorize by a client-supplied user ID.
  function sessions({a,actor}){
   const student=a.type==='STUDENT';
   const table=student?'student_sessions':'user_sessions';
   const scope=platform?"principal_type='PLATFORM' AND platform_user_id=$1":(student?'student_account_id=$1':"principal_type='SCHOOL' AND school_user_id=$1")+' AND school_id=$2';
   return {table,scope:scope+' AND revoked_at IS NULL AND expires_at>now()',args:platform?[actor]:[actor,a.schoolId]};
  }
  route('get',base+'/sessions',guard,async ctx=>{
   const {table,scope,args}=sessions(ctx);
   return {devices,sessions:await ctx.rows(`SELECT session_id AS id,recognized_browser,created_at,last_seen_at,expires_at,session_id=$${args.length+1} AS current
    FROM ${table} WHERE ${scope} ORDER BY current DESC,last_seen_at DESC`,[...args,ctx.a.sessionId])};
  });
  route('post',base+'/sessions/recognize',[...guard,rate],async ctx=>{
   const {table,scope,args}=sessions(ctx),{id,device}=ctx.body;
   check(uuid(id)&&(device===null||(id===ctx.a.sessionId&&devices.includes(device))),
    'Only recognize the browser you are using. You can remove recognition from any of your sessions.');
   check(await ctx.one(`UPDATE ${table} SET recognized_browser=$${args.length+2} WHERE ${scope} AND session_id=$${args.length+1} RETURNING 1`,[...args,id,device]),'Session unavailable.',404);
   await ctx.audit(device?'RECOGNIZED_BROWSER':'REMOVED_BROWSER_RECOGNITION','session',id);
   return {ok:true};
  });
  route('post',base+'/sessions/revoke',guard,async ctx=>{
   const {table,scope,args}=sessions(ctx),id=ctx.body.id;
   check(uuid(id)&&ctx.a.sessionId&&id.toLowerCase()!==ctx.a.sessionId.toLowerCase(),'Use Sign out to end your current session.');
   check(await ctx.one(`UPDATE ${table} SET revoked_at=now() WHERE ${scope} AND session_id=$${args.length+1} RETURNING 1`,[...args,id]),'Session unavailable.',404);
   await ctx.audit('SELF_REVOKE_SESSION','session',id);
   return {ok:true};
  });
  const scope=platform?'TRUE':"school_id=$1 AND ($2='SCHOOL_ADMIN' OR (requester_type=$3 AND requested_by=$4))";
  const args=({a,actor})=>platform?[]:[a.schoolId,a.role,a.type,actor];
  route('get',base+'/support',guard,async ctx=>{
   const tickets=await ctx.rows(`SELECT ticket_id,topic,priority,status,support_requests.updated_at,revision,thread${platform?',s.school_name':''}
    FROM support_requests ${platform?'JOIN schools s USING(school_id)':''} WHERE ${scope}
    ORDER BY (status='Resolved'),support_requests.updated_at DESC LIMIT 100`,args(ctx));
   const windows=await ctx.rows("SELECT service,starts_at,ends_at FROM service_windows WHERE ends_at>now()-interval '30 days' ORDER BY starts_at DESC LIMIT 30");
   const incidents=await ctx.rows("SELECT category,first_seen,resolved_at FROM system_reliability_incidents WHERE school_id IS NULL AND category='APPLICATION' AND last_seen>now()-interval '30 days' ORDER BY first_seen DESC LIMIT 20");
   return {tickets,windows,incidents,replies,topics,priorities,services};
  });
  route('post',base+'/support',[...guard,rate],async ctx=>{
   const {a,actor,body:b,one,audit}=ctx;
   const staff=platform||a.role==='SCHOOL_ADMIN';
   check(uuid(b.id)&&typeof b.status==='string'&&Object.hasOwn(replies,b.status)&&replies[b.status].includes(b.reply));
   check(staff||b.status==='Open','A support reviewer must change the resolution.',403);
   const message=JSON.stringify([{role:a.role,reply:b.reply,at:new Date().toISOString()}]);
   if(b.revision===0){
    check(!platform&&b.status==='Open'&&topics.includes(b.topic)&&priorities.includes(b.priority));
    await one(`INSERT INTO support_requests(school_id,ticket_id,requested_by,requester_type,topic,priority,thread)
     VALUES($1,$2,$3,$4,$5,$6,$7)`,[a.schoolId,b.id,actor,a.type,b.topic,b.priority,message]);
   }else{
    check(Number.isInteger(b.revision)&&b.revision>0);
    const bind=args(ctx),n=bind.length;
    const updated=await one(`UPDATE support_requests SET status=$${n+1},revision=revision+1,updated_at=now(),thread=thread||$${n+2}::jsonb
     WHERE ${scope} AND ticket_id=$${n+3} AND revision=$${n+4} RETURNING school_id`,[...bind,b.status,message,b.id,b.revision]);
    check(updated,'Ticket changed or unavailable. Refresh before replying.',409);
    await audit('SUPPORT_REPLY','ticket',b.id,{status:b.status},updated.school_id);
   }
   return {ok:true};
  });
 }
 route('post','platform/self/maintenance',[...superGuard,rate],async({body:b,one,audit})=>{
  check(uuid(b.id)&&services.includes(b.service)&&Date.parse(b.start)>Date.now()&&Date.parse(b.end)>Date.parse(b.start),'Choose a future start and later end.');
  await one('INSERT INTO service_windows(window_id,service,starts_at,ends_at) VALUES($1,$2,$3,$4)',[b.id,b.service,b.start,b.end]);
  await audit('MAINTENANCE_WINDOW','maintenance',b.id);
  return {ok:true};
 });
 route('post','admin/onboarding/verify',admin,async({a,body:b,one,audit})=>{
  const column={device:'device_checked_at',security:'security_checked_at',notifications:'notify_setup'};
  check(Object.hasOwn(column,b.step)&&typeof b.step==='string'&&b.confirmed===true);
  const key=column[b.step];
  await one(`INSERT INTO school_service_settings(school_id,${key}) VALUES($1,${key==='notify_setup'?'true':'now()'})
   ON CONFLICT(school_id) DO UPDATE SET ${key}=EXCLUDED.${key}`,[a.schoolId]);
  await audit('SETUP_REVIEWED','school',a.schoolId,{step:b.step});
  return {ok:true};
 });

 route('get','platform/schools/:schoolId/records',superGuard,async({params,rows,one})=>{
  const id=params.schoolId;
  check(uuid(id));
  await rows('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  const profile=await one(`SELECT s.school_name,s.school_code,s.active,x.retain_until::text,x.archived_at
    FROM schools s LEFT JOIN school_service_settings x USING(school_id) WHERE s.school_id=$1`,[id]);
  check(profile,'School unavailable.',404);
  const history=await rows(`SELECT action,created_at,details->>'kind' AS kind FROM audit_logs
    WHERE school_id=$1 AND action IN ('SCHOOL_EXPORT','RETAIN_SCHOOL','ARCHIVE_SCHOOL','PLATFORM_UPDATE_SCHOOL_STATUS')
    ORDER BY created_at DESC LIMIT 50`,[id]);
  const archived=await rows(`SELECT s.school_name,s.school_code,x.archived_at FROM school_service_settings x
    JOIN schools s USING(school_id) WHERE x.archived_at IS NOT NULL ORDER BY x.archived_at DESC`);
  return {profile,history,archived};
 });
 const ledger='platform/schools/:schoolId/ledger';
 const price='coalesce(ss.agreed_price_php,p.monthly_price_php)-ss.discount_php';
 route('get',ledger,superGuard,async({params,rows,one})=>{
  const id=params.schoolId;
  check(uuid(id));
  // Keep the invoice balances and payments on the same snapshot during simultaneous entries.
  await rows('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  const profile=await one(`SELECT now() as as_of,s.school_name,s.active,ss.status,ss.ends_at,${price} AS rate,
    x.retain_until::text,x.archived_at,
    (SELECT count(*)::int FROM students WHERE school_id=$1 AND active) students,
    (SELECT count(*)::int FROM school_users WHERE school_id=$1 AND active AND role<>'PARENT') staff,
    (SELECT count(*)::int FROM attendance_events WHERE school_id=$1 AND school_date BETWEEN ${today}-6 AND ${today} AND sync_status='ACCEPTED') latest,
    (SELECT count(*)::int FROM attendance_events WHERE school_id=$1 AND school_date BETWEEN ${today}-13 AND ${today}-7 AND sync_status='ACCEPTED') previous
    FROM schools s LEFT JOIN school_subscriptions ss USING(school_id)
    LEFT JOIN platform_plans p USING(plan_id) LEFT JOIN school_service_settings x USING(school_id)
    WHERE s.school_id=$1`,[id]);
  check(profile,'School unavailable.',404);
  const invoices=await rows(`SELECT i.invoice_id,i.invoice_no::text,i.issued_at,i.months,i.billing_start::text,i.monthly_php,i.due_on::text,i.amount_php,
    i.amount_php-coalesce(sum(p.paid_php),0) balance FROM school_invoices i
    LEFT JOIN school_payments p USING(school_id,invoice_id) WHERE i.school_id=$1 GROUP BY i.invoice_id ORDER BY issued_at DESC`,[id]);
  const payments=await rows('SELECT payment_id,payment_no::text,invoice_id,recorded_at,reference,paid_php FROM school_payments WHERE school_id=$1 ORDER BY recorded_at DESC',[id]);
  const history=await rows(`SELECT action,created_at,details->>'kind' AS kind FROM audit_logs WHERE school_id=$1
    AND action IN ('SCHOOL_EXPORT','RETAIN_SCHOOL','PLATFORM_UPDATE_SCHOOL_STATUS','PLATFORM_UPDATE_SUBSCRIPTION','ARCHIVE_SCHOOL')
    ORDER BY created_at DESC LIMIT 50`,[id]);
  const {setupSql,readiness}=require('./school-onboarding');
  const saved=profile.active&&await one(setupSql,[id]);
  return {profile,invoices,payments,history,readyPercent:saved?readiness(saved).percent:null};
 });
 route('post',ledger+'/invoice',[...superGuard,rate],async({params,body:b,one,audit})=>{
  const id=params.schoolId;
  check(uuid(id)&&uuid(b.id)&&validDate(b.due)&&Number.isInteger(b.months)&&b.months>0&&b.months<=12&&cents(b.rate)>0n,'Check the monthly rate, billing months and due date.');
  // Older clients only supplied the number of months.
  check(b.billingStart===undefined||(typeof b.billingStart==='string'&&/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(b.billingStart)),'Choose a valid first billing month.');
  const invoice=await one(`INSERT INTO school_invoices(school_id,invoice_id,due_on,months,monthly_php,amount_php,billing_start)
   SELECT $1,$2,$3,$4,${price},(${price})*$4::int,$6::date FROM school_subscriptions ss JOIN platform_plans p USING(plan_id)
   WHERE ss.school_id=$1 AND (${price})=$5::numeric AND $3::date>=${today} RETURNING invoice_id`,[id,b.id,b.due,b.months,b.rate,b.billingStart?b.billingStart+'-01':null]);
  check(invoice,'Check the saved rate and due date. Refresh and try again.',409);
  await audit('INTERNAL_INVOICE','invoice',b.id,{},id);
  return invoice;
 });
 route('post',ledger+'/payment',[...superGuard,rate],async({params,body:b,one,audit})=>{
  const id=params.schoolId;
  check(uuid(id)&&uuid(b.id)&&uuid(b.invoice)&&cents(b.amount)>0n&&typeof b.reference==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9-]{2,47}$/.test(b.reference),'Use a positive peso amount with at most two decimals and a unique reference.');
  // Lock first, then read the balance under a fresh READ COMMITTED snapshot.
  check(await one('SELECT 1 FROM school_invoices WHERE school_id=$1 AND invoice_id=$2 FOR UPDATE',[id,b.invoice]),'Invoice unavailable.',404);
  const receipt=await one(`INSERT INTO school_payments(school_id,invoice_id,payment_id,paid_php,reference)
   SELECT $1,$2,$3,$4,$5 FROM school_invoices i WHERE school_id=$1 AND invoice_id=$2 AND
    i.amount_php >= $4::numeric + coalesce((SELECT sum(paid_php) FROM school_payments WHERE school_id=$1 AND invoice_id=$2),0)
   RETURNING payment_id`,[id,b.invoice,b.id,b.amount,b.reference.toUpperCase()]);
  check(receipt,'Payment exceeds the remaining balance. Reload the ledger.',409);
  await audit('INTERNAL_PAYMENT','payment',b.id,{},id);
  return receipt;
 });
 route('get','platform/financial-summary',superGuard,async({one})=>one(`
   WITH payments AS (SELECT paid_php, (recorded_at AT TIME ZONE 'Asia/Manila')::date paid FROM school_payments)
   SELECT (SELECT count(*) FROM schools) registered,(SELECT count(*) FROM schools WHERE active) active,
   (SELECT count(*) FROM students JOIN schools USING(school_id) WHERE schools.active AND students.active) learners,
   (SELECT count(*) FROM school_users u JOIN schools s USING(school_id) WHERE s.active AND u.active AND role<>'PARENT') staff,
   coalesce(sum(paid_php) FILTER(WHERE paid>=date_trunc('month',${today}::timestamp)),0) monthly,
   coalesce(sum(paid_php) FILTER(WHERE paid>=date_trunc('year',${today}::timestamp)),0) annual,
   coalesce((SELECT sum(amount_php) FROM school_invoices),0)-coalesce(sum(paid_php),0) balance
   FROM payments`));
 async function stepUp(ctx){
  const {a,body,one,params}=ctx;
  check(uuid(params.schoolId));
  const user=await one(`SELECT password_hash FROM platform_users u JOIN user_sessions s ON s.platform_user_id=u.user_id
    WHERE s.session_id=$1 AND u.user_id=$2 AND u.active AND s.revoked_at IS NULL AND s.expires_at>now()
    AND s.mfa_version::text IS NOT DISTINCT FROM (u.privileged_mfa->>'version')`,[a.sessionId,a.userId]);
  check(user&&await verifyPassword(body.currentPassword,user.password_hash),'Confirm your current password and session.',403);
  const target=await one('SELECT school_code,active FROM schools WHERE school_id=$1 FOR UPDATE',[params.schoolId]);
  check(target&&target.school_code===body.code,'Confirm the exact school code.',409);
  return target;
 }
 route('post',ledger+'/retain',[...superGuard,passwordLimit],async ctx=>{
  const target=await stepUp(ctx),id=ctx.params.schoolId,{until,archive}=ctx.body;
  check(validDate(until)&&typeof archive==='boolean'&&(!archive||!target.active),'Choose a future date. Deactivate the school before archiving.');
  check(await ctx.one(`INSERT INTO school_service_settings(school_id,retain_until,archived_at)
   SELECT $1,$2,CASE WHEN $3 THEN now() END WHERE $2::date>${today}
   ON CONFLICT(school_id) DO UPDATE SET retain_until=EXCLUDED.retain_until,
    archived_at=coalesce(EXCLUDED.archived_at,school_service_settings.archived_at)
   WHERE coalesce(school_service_settings.retain_until,current_date)<=EXCLUDED.retain_until RETURNING 1`,[id,until,archive]),
   'Retention can only be extended. Choose a later date.',409);
  await ctx.audit(archive?'ARCHIVE_SCHOOL':'RETAIN_SCHOOL','school',id,{until},id);
  return {ok:true};
 });
 const exports={
  configuration:{schools:'school_code,school_name,active,brand_color',school_years:'school_year_id,school_year_label,start_date,end_date,status',
   school_departments:'department_id,department_code,department_name,active',school_sections:'grade_level,section_name,active',
   school_subjects:'subject_id,subject_name,department_id,active',class_periods:'period_id,subject_id,grade_level,section,start_time,end_time,active'},
  enrollment:{students:'student_id,full_name,grade_level,section,active',student_enrollments:'student_id,school_year_id,grade_level,section,enrollment_status,enrollment_date'},
  academic:{jhs_class_records:'year_id,grade,section,subject,term,revision,activities,submitted'},
  attendance:{attendance_events:'event_id,student_id,event_type,school_date,period_id,occurred_at_device,sync_status,late',
   manual_attendance_marks:'student_id,period_id,school_date,status,revision'}
 };
 route('post',ledger+'/export',[...superGuard,passwordLimit],async ctx=>{
  const {kind,day}=ctx.body,id=ctx.params.schoolId;
  check(typeof kind==='string'&&Object.hasOwn(exports,kind)&&(kind!=='attendance'||validDate(day)));
  await ctx.rows('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  const target=await stepUp(ctx);
  const data={};
  for(const [table,fields] of Object.entries(exports[kind])){
   const daily=kind==='attendance';
   data[table]=await ctx.rows('SELECT '+fields+' FROM '+table+' WHERE school_id=$1'+(daily?' AND school_date=$2::date':''),daily?[id,day]:[id]);
  }
  await ctx.audit('SCHOOL_EXPORT','school',id,{kind,day:kind==='attendance'?day:null},id);
  return {school:target.school_code,kind,generated:new Date(),data};
 });
}
module.exports={registerSchoolServices,cents,validDate};
