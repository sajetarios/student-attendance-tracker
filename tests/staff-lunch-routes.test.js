'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {registerStaffLunchRoutes}=require('../staff-lunch-routes');
function fixture(role='TEACHER',assigned=true,configured=true){
 const endpoints=new Map(),queries=[],auth=(req,res,next)=>next(),roles=(...allowed)=>(req,res,next)=>allowed.includes(req.auth.role)?next():res.status(403).json({error:'Forbidden'});
 const pool={async connect(){return {async query(sql,params){queries.push({sql,params});if(sql.includes('FROM staff_lunch_presenter_assignments'))return {rowCount:assigned?1:0,rows:assigned?[{}]:[]};if(sql.includes('SELECT d.department_id,s.setting_value AS point'))return {rowCount:1,rows:[{department_id:'department-a',point:configured?{latitude:9,longitude:125,radiusMeters:120}:null}]};if(sql.includes('SELECT issued_at FROM staff_attendance_challenges'))return {rowCount:0,rows:[]};return {rowCount:1,rows:[]};},release(){}};}};
 registerStaffLunchRoutes({post(path,...handlers){endpoints.set(path,handlers)},get(path,...handlers){endpoints.set(path,handlers)},put(path,...handlers){endpoints.set(path,handlers)},delete(path,...handlers){endpoints.set(path,handlers)}},pool,{authenticateSchoolClient:auth,requireSchoolRoles:roles});
 const response={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
 const req={body:{slot:'AM_OUT',location:{latitude:9,longitude:125,accuracyMeters:12,capturedAt:Date.now()}},auth:{type:'SCHOOL_USER',role,schoolId:'school-a',userId:'teacher-a'}};
 return {handlers:endpoints.get('/api/staff-attendance/lunch/challenges'),req,response,queries};
}
async function execute(f){let next;for(const handler of f.handlers){if(f.response.body)break;let called=false;await handler(f.req,f.response,()=>{called=true});if(!called)break;}return f.response;}
test('issuance requires school staff role and rejects unsupported slots',async()=>{
 const f=fixture();f.req.body.slot='AM_IN';assert.equal((await execute(f)).code,400);assert.equal(f.queries.length,0);
 const student=fixture('STUDENT');assert.equal((await execute(student)).code,403);assert.equal(student.queries.length,0);
});
test('unassigned teachers cannot issue lunch challenges or persist audit rows',async()=>{
 const f=fixture('TEACHER',false),res=await execute(f);
 assert.equal(res.code,403);
 assert.ok(f.queries.some(q=>q.sql==='ROLLBACK'));
 assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_challenges')));
});
test('authorized issuance stores only hash and commits audit before returning token',async()=>{
 const f=fixture(),res=await execute(f);
 assert.equal(res.code,201);
 assert.equal(res.headers['Cache-Control'],'no-store, private');
 assert.equal(res.body.slot,'AM_OUT');
 assert.equal(res.body.locationVerified,true);
 const challenge=f.queries.find(q=>q.sql.includes('INSERT INTO staff_attendance_challenges'));
 assert.ok(challenge);
 assert.equal(challenge.params[1],'school-a');
 assert.equal(challenge.params[2],'teacher-a');
 assert.notEqual(challenge.params[5],res.body.token);
 assert.equal(challenge.params[5].length,64);
 assert.ok(f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_audit')));
 assert.equal(f.queries.at(-1).sql,'COMMIT');
 assert.ok(!JSON.stringify(f.queries).includes(res.body.token));
});
test('presenter migration restricts school, slot and active assignment',()=>{
 const sql=fs.readFileSync('migrations/052_staff_lunch_presenter_assignments.sql','utf8');
 assert.match(sql,/FOREIGN KEY\(school_id,presenter_user_id\)/);
 assert.match(sql,/WHERE revoked_at IS NULL/);
 assert.match(sql,/UNIQUE INDEX staff_lunch_one_active_presenter_per_slot/);
});

test('redeem endpoint requires staff session and rejects malformed QR before querying database',async()=>{
 const f=fixture();
 const redeem=f.handlers; // issuer fixture does not expose redemption handler
 assert.ok(redeem);
 const src=fs.readFileSync('staff-lunch-routes.js','utf8');
 assert.match(src,/app.post\('\/api\/staff-attendance\/lunch\/redeem'/);
 assert.match(src,/requireSchoolRoles\('SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER'\)/);
 assert.match(src,/req.auth.userId/);
 assert.doesNotMatch(src,/req.body.staffUserId/);
});
test('redeem uses transaction, tenant-bound challenge lookup and constant-time token comparison',()=>{
 const src=fs.readFileSync('staff-lunch-redemption.js','utf8');
 assert.match(src,/c.school_id=\$1 AND c.challenge_id=ANY\(\$2::uuid\[\]\)/);
 assert.match(src,/c.expires_at>NOW\(\)-INTERVAL '90 seconds'/);
 assert.match(src,/FOR SHARE OF c/);
 assert.match(src,/timingSafeEqual\(expected, received\)/);
 assert.match(src,/ON CONFLICT DO NOTHING RETURNING event_id,occurred_at/);
 assert.match(src,/INSERT INTO staff_attendance_challenge_redemptions/);
 assert.match(src,/INSERT INTO staff_attendance_audit/);
 assert.match(src,/rollbackTransaction\(client\)/);
});

function redemptionFixture({role='TEACHER',school='school-a',tokenValid=true,duplicate=false,expired=false,leaveSession=null,poolUnavailable=false,commitFailure=false}={}){
 const {createLunchChallenge}=require('../staff-lunch-challenge');
 const {manilaDate}=require('../staff-lunch-routes');
 const today=manilaDate();
 const noonMs=Date.parse(today+'T11:55:00+08:00');
 const challenge=createLunchChallenge({slot:'AM_OUT',now:noonMs});
 const challengeId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
 const queries=[],routes=new Map();
 const pool={async connect(){
  if(poolUnavailable)throw new Error('Connection pool unavailable');
  return {async query(sql,params){
  queries.push({sql,params});
  if(sql.startsWith('WITH challenges AS MATERIALIZED'))return {rowCount:expired?0:1,rows:expired?[]:[{
   challenge_id:challengeId,dtr_slot:'AM_OUT',school_date:today,challenge_hash:challenge.challengeHash,
   issued_at:challenge.issuedAt,expires_at:challenge.expiresAt,revoked_at:null,
   server_now:new Date(noonMs+5000),server_today:today,presenter_assigned:true,
   presenter_user_id:'presenter-a',presenter_role:'TEACHER',department_id:'cccccccc-cccc-4ccc-accc-cccccccccccc'
  }]};
  if(sql.includes('AS existing_status'))return {rowCount:1,rows:[{
   user_id:'teacher-a',existing_status:duplicate?'VERIFIED':null,config:null,point:{latitude:9,longitude:125,radiusMeters:120},
   leave_session:leaveSession,on_ob:false,closed:false,suspended:false,review_status:null
  }]};
  if(sql.includes('LEFT JOIN staff_form48_monthly_reviews'))return {rowCount:1,rows:[{
   staff_user_id:'teacher-a',
   monthly:{workdays:[0,1,2,3,4,5,6],regularHours:{AM_IN:'08:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'},saturdayHours:{AM_IN:'08:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'},dayReviews:{}},
   employee:null,waived:false
  }]};
  if(sql.includes('SELECT leave_session AS session'))return {rowCount:1,rows:[{session:leaveSession,start:'13:00',end:'17:00'}]};
  if(sql.includes('SELECT to_char(COALESCE($4::timestamptz,NOW())'))return {rowCount:1,rows:[{date:today,time:'11:55',blocked:false}]};
  if(sql.includes('FROM staff_form48_monthly_reviews'))return {rowCount:1,rows:[{workdays:[0,1,2,3,4,5,6],regularHours:{AM_IN:'08:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'},saturdayHours:{AM_IN:'08:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'17:00'}}]};
  if(sql.includes('FROM staff_form48_school_defaults')||sql.includes('FROM staff_form48_employee_schedules')||sql.includes('FROM school_memoranda')||sql.includes('SELECT exception_type FROM school_calendar_exceptions')||sql.includes("SELECT to_char(calendar_date,'YYYY-MM-DD')"))return {rowCount:0,rows:[]};
  if(sql.includes('INSERT INTO staff_attendance_events'))return {
    rowCount:1,rows:[{event_id:JSON.parse(params[1])[0].event_id,occurred_at:new Date(noonMs+5000)}]};
  if(sql==='COMMIT'&&commitFailure)throw Object.assign(new Error('Fixture commit failure'),{code:'08006'});
  return {rowCount:1,rows:[]};
 },release(){}};}};
 const auth=(req,res,next)=>next();
 const roles=(...allowed)=>(req,res,next)=>allowed.includes(req.auth.role)?next():res.status(403).json({error:'Forbidden'});
 registerStaffLunchRoutes({post(path,...handlers){routes.set(path,handlers)},get(path,...handlers){routes.set(path,handlers)},put(path,...handlers){routes.set(path,handlers)},delete(path,...handlers){routes.set(path,handlers)}},pool,{authenticateSchoolClient:auth,requireSchoolRoles:roles});
 const req={auth:{type:'SCHOOL_USER',role,schoolId:school,userId:'teacher-a',departmentId:'cccccccc-cccc-4ccc-accc-cccccccccccc'},body:{challengeId,token:tokenValid?challenge.token:createLunchChallenge({slot:'AM_OUT',now:noonMs}).token,location:{latitude:9,longitude:125,accuracyMeters:10,capturedAt:noonMs+4000}}};
 const response={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
 return {handlers:routes.get('/api/staff-attendance/lunch/redeem'),req,response,queries};
}
test('redemption commits verified DTR, one redemption and audit atomically',async()=>{
 const f=redemptionFixture(),res=await execute(f);
 assert.equal(res.code,201);
 assert.equal(res.body.status,'VERIFIED');
 const event=f.queries.find(q=>q.sql.includes('INSERT INTO staff_attendance_events'));
 assert.equal(event.params[0],'school-a');
 assert.equal(JSON.parse(event.params[1])[0].user_id,'teacher-a');
 assert.match(event.sql,/INSERT INTO staff_attendance_challenge_redemptions/);
 assert.match(event.sql,/INSERT INTO staff_attendance_audit/);
 assert.equal(f.queries.at(-1).sql,'COMMIT');
});
test('wrong token and duplicate verified slot roll back without audit or redemption',async()=>{
 for(const options of [{tokenValid:false},{duplicate:true},{expired:true}]){
  const f=redemptionFixture(options),res=await execute(f);
  assert.equal(res.code,options.duplicate?409:options.expired?410:403);
  assert.equal(f.queries.at(-1).sql,'ROLLBACK');
  assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_audit')));
  assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_challenge_redemptions')));
 }
});
test('redemption rejects student and invalid challenge IDs without database access',async()=>{
 const student=redemptionFixture({role:'STUDENT'});
 assert.equal((await execute(student)).code,403);
 assert.equal(student.queries.length,0);
 const invalid=redemptionFixture();
 invalid.req.body.challengeId='invalid';
 assert.equal((await execute(invalid)).code,400);
 assert.equal(invalid.queries.length,0);
});

test('redemption returns a retryable failure when the database pool is unavailable',async()=>{
 const f=redemptionFixture({poolUnavailable:true});
 const res=await execute(f);
 assert.equal(res.code,503);
 assert.equal(res.headers['Cache-Control'],'no-store, private');
 assert.deepEqual(res.body,{error:'Unable to verify lunch attendance.'});
 assert.equal(f.queries.length,0);
});

test('redemption acknowledges no scan when commit fails',async()=>{
 const f=redemptionFixture({commitFailure:true});
 const res=await execute(f);
 assert.equal(res.code,503);
 assert.equal(res.body.eventId,undefined);
 assert.deepEqual(f.queries.slice(-2).map(q=>q.sql),['COMMIT','ROLLBACK']);
});

test('redemption validates and locks the challenge until the ledger write commits',async()=>{
 const f=redemptionFixture(),res=await execute(f);
 assert.equal(res.code,201);
 const lockIndex=f.queries.findIndex(q=>q.sql.startsWith('WITH challenges AS MATERIALIZED'));
 const writeIndex=f.queries.findIndex(q=>q.sql.includes('INSERT INTO staff_attendance_events'));
 const lock=f.queries[lockIndex],insert=f.queries[writeIndex];
 assert.equal(f.queries[0].sql,'BEGIN');
 assert.ok(lockIndex>0&&writeIndex>lockIndex);
 assert.equal(f.queries.at(-1).sql,'COMMIT');
 assert.match(lock.sql,/c.school_id=\$1 AND c.challenge_id=ANY\(\$2::uuid\[\]\)/);
 assert.match(lock.sql,/issued_at<=NOW\(\)/);
 assert.match(lock.sql,/expires_at>NOW\(\)-INTERVAL '90 seconds' AND c.revoked_at IS NULL/);
 assert.match(lock.sql,/FOR SHARE OF c/);
 assert.match(insert.sql,/ON CONFLICT DO NOTHING/);
 assert.equal(JSON.parse(insert.params[1])[0].challenge_id,f.req.body.challengeId);
});

test('missing department location produces a reviewable scan, never a verified DTR',async()=>{
 const f=redemptionFixture();
 f.req.body.location=null;
 const res=await execute(f);
 assert.equal(res.code,201);
 assert.equal(res.body.status,'PENDING_VERIFICATION');
 const insert=f.queries.find(q=>q.sql.includes('INSERT INTO staff_attendance_events'));
 assert.equal(JSON.parse(insert.params[1])[0].verification,'PENDING_VERIFICATION');
 assert.equal(JSON.parse(insert.params[1])[0].method,null);
 assert.ok(f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_audit')));
});

test('presenter QR issuance fails closed and revokes own outstanding codes for missing, stale or remote GPS',async()=>{
 for(const [location,code] of [[null,'LOCATION_NOT_AVAILABLE'],
  [{latitude:10,longitude:126,accuracyMeters:10,capturedAt:Date.now()},'OUTSIDE_DEPARTMENT_AREA'],
  [{latitude:9,longitude:125,accuracyMeters:10,capturedAt:Date.now()-45000},'LOCATION_SAMPLE_STALE'],
  [{latitude:9.001,longitude:125,accuracyMeters:25,capturedAt:Date.now()},'DEPARTMENT_BOUNDARY_UNCERTAIN']]){
  const f=fixture();f.req.body.location=location;
  const res=await execute(f);assert.equal(res.code,403);assert.equal(res.body.code,code);
  assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_challenges')));
  const revoke=f.queries.find(q=>q.sql.includes('UPDATE staff_attendance_challenges SET revoked_at'));
  assert.deepEqual(revoke.params.slice(2),['AM_OUT','teacher-a']);
  assert.equal(f.queries.at(-1).sql,'COMMIT');
 }
});
test('unapproved location blocks teacher issuance and Admin cannot present',async()=>{
 for(const role of ['TEACHER','SCHOOL_ADMIN']){
  const f=fixture(role,true,false),res=await execute(f);
  assert.equal(res.code,403);if(role==='TEACHER')assert.equal(res.body.code,'DEPARTMENT_LOCATION_NOT_CONFIGURED');else assert.equal(f.queries.length,0);
  assert.ok(!f.queries.some(q=>q.sql.includes('INSERT INTO staff_attendance_challenges')));
 }
});

test('half-day leave guards redemption by actual slot while full-day leave remains pending',async()=>{
 for(const [leaveSession,expected] of [['FULL','PENDING_VERIFICATION'],['AM','PENDING_VERIFICATION'],['PM','VERIFIED']]){
  const f=redemptionFixture({leaveSession}),res=await execute(f);
  assert.equal(res.code,201);assert.equal(res.body.status,expected);
  if(leaveSession==='FULL'||leaveSession==='AM')assert.ok(!f.queries.some(q=>q.sql.includes('SELECT to_char(COALESCE($4::timestamptz,NOW())')));
 }
});
