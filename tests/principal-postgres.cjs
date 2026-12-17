'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto'),express=require('express');
const {Pool}=require('pg');
const {createOpaqueToken,hashToken}=require('../auth-security');
const {createAuthMiddleware}=require('../auth-middleware');
const {registerPrincipalRoutes}=require('../principal-overview-routes');
const {registerPrincipalClassImpactRoutes}=require('../principal-class-impact-routes');
const {registerPrincipalWorkspaceRoutes}=require('../principal-workspace-routes');
const fs=require('node:fs'),path=require('node:path');
const {manilaDate}=require('../staff-lunch-routes');
async function main(){
 const url=process.env.DATABASE_URL;
 assert.ok(url&&new URL(url).pathname==='/school_attendance_test',
  'Refusing Principal integration tests outside disposable school_attendance_test database');
 const pool=new Pool({connectionString:url,max:8,connectionTimeoutMillis:5000});
 let server;
 try{
  const suffix=crypto.randomBytes(5).toString('hex'),today=manilaDate();
  async function school(name){
   const id=(await pool.query('INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',
     ['P'+suffix+name,'Principal integration '+name])).rows[0].school_id;
   const dep=(await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'ENG','English Department') RETURNING department_id",[id])).rows[0].department_id;
   const unassigned=(await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'UNASSIGNED','Unassigned') RETURNING department_id",[id])).rows[0].department_id;
   return {id,dep,unassigned};
  }
  async function staff(s,role,name){
   const teacher=role==='TEACHER';
   const id=(await pool.query(`INSERT INTO school_users
    (school_id,department_id,username,display_name,password_hash,role,teacher_designations)
    VALUES($1,$2,$3,$4,'test-only-hash',$5,$6) RETURNING user_id`,
    [s.id,teacher?s.dep:s.unassigned,name+suffix,name,role,teacher?['SUBJECT_TEACHER']:[]])).rows[0].user_id;
   const token=createOpaqueToken();
   await pool.query(`INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at)
     VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '10 minutes')`,[hashToken(token),s.id,id]);
   return {id,token};
  }
  const a=await school('A'),b=await school('B');
  const principal=await staff(a,'PRINCIPAL','principal-alpha');
  const admin=await staff(a,'SCHOOL_ADMIN','admin-alpha');
  const teacher=await staff(a,'TEACHER','teacher-alpha');
  const outsider=await staff(b,'PRINCIPAL','principal-beta');
  const teacherB=await staff(b,'TEACHER','teacher-beta');
  async function event(s,u,status,slot){
   await pool.query(`INSERT INTO staff_attendance_events
     (school_id,staff_user_id,event_kind,dtr_slot,school_date,occurred_at,
      source,verification_status,verification_method,actor_user_id,client_event_key)
     VALUES($1,$2,'DTR_SLOT',$3,$4::date,NOW(),'SELF_SERVICE',$5,$6,$2,$7)`,
    [s.id,u.id,slot,today,status,status==='VERIFIED'?'ROTATING_QR':null,crypto.randomUUID()]);
  }
  await event(a,teacher,'VERIFIED','AM_IN');
  await event(a,teacher,'PENDING_VERIFICATION','AM_OUT');
  await event(b,teacherB,'VERIFIED','AM_IN');
  const app=express();app.use(express.json());
  const {authenticateSchoolClient,requireSchoolRoles}=createAuthMiddleware(pool);
  require('../school-onboarding').registerOnboarding(app,pool,{authenticateSchoolClient,requireSchoolRoles});
  require('../principal-insights').registerInsights(app,pool,{authenticateSchoolClient,requireSchoolRoles});
  registerPrincipalRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles});
  registerPrincipalClassImpactRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles});
  registerPrincipalWorkspaceRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles});
  // Verify the production document guard and exercise that same middleware in this isolated app.
  const serverSource=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  assert.match(serverSource,/app\.get\('\/principal\.html', authenticateSchoolClient, requireSchoolRoles\('PRINCIPAL'\)/);
  app.get('/principal.html',authenticateSchoolClient,requireSchoolRoles('PRINCIPAL'),(_req,res)=>res.sendStatus(200));
  server=await new Promise((resolve,reject)=>{
   const instance=app.listen(0,'127.0.0.1',()=>resolve(instance));instance.on('error',reject);
  });
  const base='http://127.0.0.1:'+server.address().port;
  async function overview(token,query=''){
   const response=await fetch(base+'/api/principal/overview'+query,
    {headers:{Authorization:'Bearer '+token},cache:'no-store'});
   return {status:response.status,body:await response.json()};
  }
  const first=await overview(principal.token);
  assert.equal(first.status,200,'Principal dashboard API must load: '+JSON.stringify(first.body));
  assert.equal(first.body.school.schoolCode,'P'+suffix+'A');
  assert.equal(first.body.metrics.trackedStaff,3,'Principal, School Admin and Teacher are tracked separately within the school');
  assert.equal(first.body.metrics.withVerifiedPunch,1,'Only verified employee has a verified punch');
  assert.equal(first.body.metrics.withPendingPunch,1);
  assert.equal(first.body.metrics.verifiedDtrSlots,1,'Cross-school event must never count');
  assert.equal(first.body.metrics.pendingDtrSlots,1);
  assert.equal(first.body.schoolDate,today);
  assert.equal(first.body.staffRows.find(r=>r.staffUserId===teacher.id).verifiedSlots,1);
  assert.ok(first.body.definitions.withVerifiedPunch.includes('Not a presence or punctuality rate'));
  const scoped=await overview(principal.token,'?departmentId='+a.dep+'&days=14');
  assert.equal(scoped.status,200);
  assert.equal(scoped.body.metrics.trackedStaff,1,'Department filters must scope staff metrics');
  assert.equal(scoped.body.trends.length,14);
  assert.equal(scoped.body.metrics.verifiedDtrSlots,1);
  const foreign=await overview(principal.token,'?departmentId='+b.dep);
  assert.equal(foreign.status,404,'Cross-school department cannot be accessed');
  const invalid=await overview(principal.token,'?date=2020-01-01');
  assert.equal(invalid.status,400);
  const preview=await overview(admin.token);
  assert.equal(preview.status,403,'School Admin cannot access Principal leadership records');
  for(const path of ['/api/principal/class-impact','/api/principal/workspace','/principal.html']){
   const blocked=await fetch(base+path,{headers:{Authorization:'Bearer '+admin.token},cache:'no-store'});
   assert.equal(blocked.status,403,'School Admin denied '+path);
  }
  const outside=await overview(outsider.token);
  assert.equal(outside.status,200);
  assert.equal(outside.body.metrics.verifiedDtrSlots,1,'Other tenant sees only its own event');
  const teacherAccess=await overview(teacher.token);
  assert.equal(teacherAccess.status,403,'Regular teachers cannot access Principal school-wide records');
  const forbidden=await fetch(base+'/api/principal/overview',{method:'POST',
   headers:{Authorization:'Bearer '+principal.token}});
  assert.equal(forbidden.status,404,'Principal endpoint has no write action');
  const request=async (path,account)=>fetch(base+path,{headers:{Authorization:'Bearer '+account.token}});
  const setup='/api/admin/onboarding',dashboard='/api/principal/insights';
  assert.equal((await request(setup,principal)).status,403);
  assert.equal((await request(dashboard,admin)).status,403);
  assert.equal((await request(dashboard,teacher)).status,403);
  assert.equal((await request(dashboard+'?departmentId='+b.dep,principal)).status,404);
  assert.equal((await request(dashboard+'?date=wrong',principal)).status,400);
  const initial=await (await request(setup,admin)).json();
  assert.equal(initial.steps.length,12);
  assert.equal(initial.ready,false);
  assert.equal(initial.departments.length,1);
  const shift=n=>new Date(Date.parse(today+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
  const yesterday=shift(-1);
  const year=(await pool.query(`INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status)
    VALUES($1,'Fixture',$2,$3,'ACTIVE') RETURNING school_year_id`,[a.id,shift(-100),shift(100)])).rows[0].school_year_id;
  const query=(sql,...values)=>pool.query(sql,[a.id,...values]);
  await query("INSERT INTO school_operating_days(school_id,weekday,is_operating_day) SELECT $1,g,TRUE FROM generate_series(0,6) g ON CONFLICT DO NOTHING");
  await query("INSERT INTO school_sections(school_id,grade_level,section_name) VALUES($1,'Grade 8','Test')");
  const learner='T'+suffix;
  await query("INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile) VALUES($1,$2,'Synthetic Learner','Grade 8','Test','')",learner);
  await query("INSERT INTO student_enrollments(school_id,student_id,grade_level,section,school_year_id,enrollment_date) VALUES($1,$4,'Grade 8','Test',$2,$3)",year,shift(-60),learner);
  await query("INSERT INTO sf2_daily_overrides(school_id,student_id,school_date,recorded_by_user_id) SELECT $1,$4,$2::date-g,$3 FROM generate_series(1,3) g",yesterday,teacher.id,learner);
  const period=(await query(`INSERT INTO class_periods(school_id,department_id,period_name,grade_level,section,subject_name,start_time,end_time)
    VALUES($1,$2,'First','Grade 8','Test','English','08:00','09:00') RETURNING period_id`,a.dep)).rows[0].period_id;
  await query("INSERT INTO class_period_days(school_id,period_id,weekday) SELECT $1,$2,g FROM generate_series(0,6) g ON CONFLICT DO NOTHING",period);
  await query("INSERT INTO teacher_period_assignments(school_id,period_id,teacher_user_id) VALUES($1,$2,$3)",period,teacher.id);
  await query(`INSERT INTO jhs_class_records VALUES($1,$2,'Grade 8','Test','English',$3,1,1,'[]',$4),
    ($1,$2,'Grade 8','Test','English',$3,2,1,'[]',NULL)`,year,a.dep,{[learner]:85});
  const report=async account=>(await request(dashboard+'?date='+yesterday,account)).json();
  const open=await report(principal);
  assert.equal(open.registers.missing.length,1);
  assert.equal(open.risk.items[0].absences,3);
  assert.deepEqual(open.grades,[{term:1,mean:85,entries:1}]);
  assert.ok(!JSON.stringify(await report(outsider)).includes('Synthetic Learner'));
  assert.equal((await report(outsider)).registers.total,0);
  await query("INSERT INTO manual_attendance_marks(school_id,period_id,student_id,school_date,status,marked_by) VALUES($1,$2,$5,$3::date,'LATE',$4),($1,$2,$5,$3::date-1,'PRESENT',$4)",period,yesterday,teacher.id,learner);
  await query("INSERT INTO class_attendance_finalizations(school_id,period_id,school_date,finalized_by_user_id) VALUES($1,$2,$3,$4)",period,yesterday,teacher.id);
  const confirmed=await report(principal);
  assert.equal(confirmed.registers.missing.length,0);
  assert.equal(confirmed.risk.items.length,0,'Conflicting presence is excluded from absence alerts');
  assert.equal(confirmed.daily.at(-1).present,1);
  assert.equal(confirmed.daily.at(-2).present,null,'Unfinalized records do not enter trends');
  await query("INSERT INTO school_subjects(school_id,department_id,subject_name) VALUES($1,$2,'English')",a.dep);
  const assignments=(await (await request(setup,admin)).json()).steps[6];
  assert.equal(assignments.title,'Subjects and teaching assignments');
  assert.equal(assignments.complete,true);
  const {publishWeekly}=require('../principal-insights');
  await Promise.all([publishWeekly(pool),publishWeekly(pool)]);
  const notices=await query("SELECT recipient_id,body FROM user_notifications WHERE school_id=$1 AND event_key LIKE 'principal-week:%'");
  assert.equal(notices.rowCount,1);
  assert.equal(notices.rows[0].recipient_id,principal.id);
  assert.ok(!notices.rows[0].body.includes('Synthetic Learner'));
  console.log('Principal leadership tests passed: tenant isolation, staff verification, filters, read-only boundaries.');
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  await pool.end();
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
