'use strict';
// This suite creates and drops only its own randomly named disposable database.
// It never falls back to DATABASE_URL and never touches a deployed database.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { Pool } = require('pg');
const { runMigrations } = require('../scripts/migrate');
const { trackPoolShutdown } = require('./helpers/database-pool');
const { hashPassword, hashToken, verifyPassword } = require('../auth-security');
const { registerAuthRoutes } = require('../auth-routes');
const { createAuthMiddleware } = require('../auth-middleware');
const { registerStudentRoutes } = require('../student-routes');
const { registerStudentPortalAccountRoutes } = require('../student-portal-account-routes');
const { registerParentRoutes } = require('../parent-routes');
const { registerAccountRoutes } = require('../account-routes');
const { registerPlatformBootstrapRoutes } = require('../platform-bootstrap-routes');
const { createAccount } = require('../create-account');
const { createDeviceCredential } = require('../create-device-credential');
const { createSchool } = require('../create-school');
const { resetSchoolUserPassword } = require('../scripts/reset-school-user-password');
const { verifyOfflineLease } = require('../offline-authorization-lease');

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('live-branch authentication and provisioning preserve atomicity, isolation and offline access', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required', timeout: 60000
}, async t => {
  const database = 'attendigo_security_test_' + crypto.randomUUID().replaceAll('-', '');
  const adminPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const closeAdmin = trackPoolShutdown(adminPool);
  await adminPool.query(`CREATE DATABASE "${database}"`);
  const url = new URL(process.env.TEST_DATABASE_URL); url.pathname = '/' + database;
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  const closePool = trackPoolShutdown(pool);
  let server, failAudit = false, failSession = false, beforeQuery = null;
  const oldEnv = Object.fromEntries(['PLATFORM_BOOTSTRAP_CODE','PLATFORM_BOOTSTRAP_EXPIRES_AT','ATTENDIGO_OFFLINE_SIGNING_KEY'].map(k => [k, process.env[k]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(oldEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    try { await closePool(); await adminPool.query(`DROP DATABASE "${database}"`); }
    finally { await closeAdmin(); }
  });
  await runMigrations(pool, { log() {} });
  async function query(target, sql, args) {
    if (failAudit && /^\s*INSERT INTO audit_logs/i.test(sql)) throw Object.assign(new Error('synthetic audit fault with private value'), { code: 'XX000' });
    if (failSession && /^\s*INSERT INTO user_sessions/i.test(sql)) throw Object.assign(new Error('synthetic session insertion fault'), { code: 'XX000' });
    if (beforeQuery) await beforeQuery(target, sql, args);
    return target.query(sql, args);
  }
  const appPool = {
    query: (...args) => query(pool, ...args),
    async connect() {
      const client = await pool.connect();
      return { query: (...args) => query(client, ...args), release: error => client.release(error) };
    }
  };
  const app = express(); app.use(express.json());
  const auth = createAuthMiddleware(appPool);
  registerAuthRoutes(app, appPool);
  registerStudentRoutes(app, appPool, { ...auth, requireSchoolAdmin: auth.requireSchoolRoles('SCHOOL_ADMIN') });
  registerStudentPortalAccountRoutes(app, appPool, auth);
  registerParentRoutes(app, appPool, auth);
  registerAccountRoutes(app, appPool, auth);
  registerPlatformBootstrapRoutes(app, appPool);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, { method = 'GET', token, cookie, body, headers = {} } = {}) {
    const result = await fetch(base + path, { method, signal: AbortSignal.timeout(10000), headers: {
      ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {})
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const content = await result.text();
    return { status: result.status, body: content ? JSON.parse(content) : null, cookie: result.headers.get('set-cookie') };
  }
  const password = 'Synthetic account passphrase 2026!';
  const hash = await hashPassword(password);
  const a = await createSchool({ pool, schoolCode: 'SECURITY-A', schoolName: 'Synthetic security school A' });
  const b = await createSchool({ pool, schoolCode: 'SECURITY-B', schoolName: 'Synthetic security school B' });
  const admin = await createAccount({ pool, kind: 'school', schoolCode: a.school_code, role: 'SCHOOL_ADMIN', username: 'admin', displayName: 'Synthetic administrator', password });
  const teacher = await createAccount({ pool, kind: 'school', schoolCode: a.school_code, role: 'TEACHER', username: 'teacher', displayName: 'Synthetic teacher', password });
  const foreignAdmin = await createAccount({ pool, kind: 'school', schoolCode: b.school_code, role: 'SCHOOL_ADMIN', username: 'admin', displayName: 'Other synthetic administrator', password });
  const principalId = crypto.randomUUID();
  await pool.query(`INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role,department_id)
    SELECT $1,$2,'principal','Synthetic principal',$3,'PRINCIPAL',department_id FROM school_departments WHERE school_id=$2 AND department_code='UNASSIGNED'`, [principalId,a.school_id,hash]);
  for (const [id, schoolId] of [['SEC-A',a.school_id],['SEC-A-EXTRA',a.school_id],['SEC-A-NEW',a.school_id],['SEC-A-PROVISION',a.school_id],['SEC-B',b.school_id]]) {
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile) VALUES($1,$2,'Synthetic Learner','Grade 7','Original Section','09123456789')`, [schoolId,id]);
  }
  const studentAccountId = crypto.randomUUID();
  await pool.query(`INSERT INTO student_accounts(student_account_id,school_id,student_id,username,password_hash,must_change_password) VALUES($1,$2,'SEC-A','SEC-A',$3,FALSE)`, [studentAccountId,a.school_id,hash]);
  const login = (kind, username, secret = password, schoolCode = a.school_code, cookie) => request(`/api/auth/${kind}/login`, { method:'POST', cookie, body:{schoolCode,username,password:secret} });
  const adminToken = (await login('school','admin')).body.accessToken;
  const teacherToken = (await login('school','teacher')).body.accessToken;
  const foreignToken = (await login('school','admin',password,b.school_code)).body.accessToken;
  assert.ok(adminToken && teacherToken && foreignToken);

  await t.test('new-school provisioning seeds the required department and rolls back failed audits', async () => {
    const created = await pool.query('SELECT department_id FROM school_users WHERE user_id=$1', [teacher.userId]);
    assert.ok(created.rows[0].department_id);
    assert.deepEqual((await pool.query('SELECT teacher_designations FROM school_users WHERE user_id=$1',[teacher.userId])).rows[0].teacher_designations,['SUBJECT_TEACHER']);
    failAudit = true;
    try { await assert.rejects(createSchool({ pool:appPool,schoolCode:'ROLLBACK-SCHOOL',schoolName:'Synthetic rollback school' }), /synthetic audit fault/); }
    finally { failAudit = false; }
    assert.equal((await pool.query("SELECT 1 FROM schools WHERE school_code='ROLLBACK-SCHOOL'")).rowCount,0);
  });

  await t.test('web and CLI bootstrap audits fail atomically before any initial owner exists', async () => {
    process.env.PLATFORM_BOOTSTRAP_CODE = crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_BOOTSTRAP_EXPIRES_AT = new Date(Date.now()+60000).toISOString();
    failAudit = true;
    try {
      const failed = await request('/api/platform/bootstrap/first-admin', {method:'POST',body:{setupCode:process.env.PLATFORM_BOOTSTRAP_CODE,username:'failed-web-owner',displayName:'Synthetic owner',password,confirmPassword:password}});
      assert.equal(failed.status,500);
      await assert.rejects(createAccount({pool:appPool,kind:'platform',username:'failed-cli-owner',displayName:'Synthetic owner',password}),/synthetic audit fault/);
    } finally { failAudit = false; }
    assert.equal((await pool.query('SELECT 1 FROM platform_users')).rowCount,0);
    assert.equal((await pool.query('SELECT 1 FROM audit_logs WHERE school_id IS NULL')).rowCount,0);
  });

  await t.test('web and CLI initial-platform setup share one lock and create exactly one audited owner', async () => {
    process.env.PLATFORM_BOOTSTRAP_CODE = crypto.randomBytes(32).toString('base64url');
    process.env.PLATFORM_BOOTSTRAP_EXPIRES_AT = new Date(Date.now()+60000).toISOString();
    const results = await Promise.allSettled([
      ...Array.from({length:3},(_,i)=>createAccount({pool:appPool,kind:'platform',username:'cli-owner-'+i,displayName:'Synthetic owner',password})),
      request('/api/platform/bootstrap/first-admin',{method:'POST',body:{setupCode:process.env.PLATFORM_BOOTSTRAP_CODE,username:'web-owner',displayName:'Synthetic web owner',password,confirmPassword:password}})
    ]);
    const successful = results.filter(r=>r.status==='fulfilled' && (!('status' in r.value) || r.value.status===201));
    assert.equal(successful.length,1);
    assert.equal((await pool.query('SELECT 1 FROM platform_users')).rowCount,1);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action IN ('CLI_ACCOUNT_CREATED','PLATFORM_BOOTSTRAP_FIRST_ADMIN') AND school_id IS NULL")).rowCount,1);
    const owner = (await pool.query('SELECT username FROM platform_users')).rows[0];
    assert.equal((await login('platform',owner.username)).status,200);
  });

  await t.test('parallel device setup cannot duplicate active tokens or cross school ownership', async () => {
    const make = schoolCode => createDeviceCredential({pool:appPool,schoolCode,deviceId:'contested-device',deviceName:'Synthetic gate',entranceName:'Synthetic entrance'});
    const results = await Promise.allSettled([make(a.school_code),make(a.school_code),make(b.school_code),make(b.school_code)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const winner=results.find(r=>r.status==='fulfilled').value;
    const device=(await pool.query("SELECT school_id FROM attendance_devices WHERE device_id='contested-device'")).rows[0];
    assert.equal(device.school_id,winner.schoolId);
    const credentials=await pool.query("SELECT token_hash FROM device_api_credentials WHERE device_id='contested-device' AND active AND revoked_at IS NULL");
    assert.equal(credentials.rowCount,1); assert.equal(credentials.rows[0].token_hash,hashToken(winner.token));
    failAudit=true;
    try { await assert.rejects(createDeviceCredential({pool:appPool,schoolCode:a.school_code,deviceId:'failed-device',deviceName:'Synthetic gate',entranceName:'Synthetic entrance'}),/synthetic audit fault/); }
    finally {failAudit=false;}
    assert.equal((await pool.query("SELECT 1 FROM attendance_devices WHERE device_id='failed-device'")).rowCount,0);
  });

  await t.test('principal role, cookie account binding and signed offline lease survive hardening', async () => {
    const signedIn=await login('school','principal');
    assert.equal(signedIn.status,200); assert.equal(signedIn.body.user.role,'PRINCIPAL');
    const cookie='__Host-attendigo-staff='+signedIn.body.accessToken;
    const conflict=await login('school','teacher',password,a.school_code,cookie);
    assert.equal(conflict.status,409); assert.equal(conflict.body.accountSwitchRequired,true);
    assert.equal((await request('/api/auth/me',{token:teacherToken,cookie})).status,401);
    const key=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    process.env.ATTENDIGO_OFFLINE_SIGNING_KEY=key.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
    const device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});
    const context=await request('/api/auth/offline-context',{cookie});
    const lease=await request('/api/auth/offline-lease',{method:'POST',cookie,body:{devicePublicKey:device}});
    assert.equal(context.status,200); assert.equal(lease.status,200);
    assert.equal(verifyOfflineLease({lease:lease.body,trustedIssuer:context.body.trustedIssuer,expected:context.body.expected,devicePublicKey:device,lastObservedAt:context.body.serverTime}).role,'PRINCIPAL');
  });

  await t.test('concurrent failed student logins lock once and an expired lock starts a fresh counter', async () => {
    const replies=await Promise.all(Array.from({length:6},()=>login('student','SEC-A','Incorrect synthetic password')));
    assert.equal(replies.filter(r=>r.status===401).length,5);
    assert.equal(replies.filter(r=>r.status===423).length,1);
    assert.equal((await pool.query('SELECT failed_login_attempts FROM student_accounts WHERE student_account_id=$1',[studentAccountId])).rows[0].failed_login_attempts,5);
    await pool.query("UPDATE student_accounts SET locked_until=NOW()-INTERVAL '1 minute' WHERE student_account_id=$1",[studentAccountId]);
    assert.equal((await login('student','SEC-A','Incorrect synthetic password')).status,401);
    const state=(await pool.query('SELECT failed_login_attempts,locked_until FROM student_accounts WHERE student_account_id=$1',[studentAccountId])).rows[0];
    assert.deepEqual(state,{failed_login_attempts:1,locked_until:null});
    await pool.query('UPDATE student_accounts SET failed_login_attempts=0,locked_until=NULL WHERE student_account_id=$1',[studentAccountId]);
  });

  await t.test('login session insertion holds the student account lock until an administrative reset can revoke it', async () => {
    const reached=deferred(), release=deferred(), resetObserved=deferred();
    beforeQuery=async(target,sql)=>{
      if (/INSERT INTO student_sessions/.test(sql)) {reached.resolve();await release.promise;}
      if (/UPDATE student_accounts SET password_hash/.test(sql)) resetObserved.resolve(target.processID);
    };
    const loginPromise=login('student','SEC-A');
    await reached.promise;
    const newPassword='Reset after simultaneous sign-in 123!';
    const resetPromise=request('/api/students/SEC-A/account/password',{method:'PUT',token:adminToken,body:{password:newPassword}});
    try {
      const pid=await resetObserved.promise;
      let blocked=false;
      for(let attempt=0;attempt<100;attempt++){
        const row=(await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0];
        if(row?.wait_event_type==='Lock'){blocked=true;break;}
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(blocked,true,'reset must wait for the login transaction account lock');
    } finally {release.resolve();beforeQuery=null;}
    const [signedIn,reset]=await Promise.all([loginPromise,resetPromise]);
    assert.equal(signedIn.status,200); assert.equal(reset.status,200);
    assert.equal((await request('/api/auth/me',{token:signedIn.body.accessToken})).status,401);
    assert.equal(await verifyPassword(newPassword,(await pool.query('SELECT password_hash FROM student_accounts WHERE student_account_id=$1',[studentAccountId])).rows[0].password_hash),true);
  });

  await t.test('required staff rotation rolls back password, revocation and audit when replacement session fails', async () => {
    await pool.query('UPDATE school_users SET must_change_password=TRUE WHERE user_id=$1',[teacher.userId]);
    const loginResult=await login('school','teacher');
    assert.equal(loginResult.status,200);
    failSession=true;
    let failed;
    try {failed=await request('/api/auth/school/change-password',{method:'POST',token:loginResult.body.accessToken,body:{currentPassword:password,newPassword:'Replacement staff password 2026!'}});}
    finally {failSession=false;}
    assert.equal(failed.status,500); assert.equal(failed.cookie,null);
    const current=(await pool.query('SELECT password_hash,must_change_password FROM school_users WHERE user_id=$1',[teacher.userId])).rows[0];
    assert.equal(current.must_change_password,true); assert.equal(await verifyPassword(password,current.password_hash),true);
    assert.equal((await request('/api/auth/me',{token:loginResult.body.accessToken})).status,200);
    const success=await request('/api/auth/school/change-password',{method:'POST',token:loginResult.body.accessToken,body:{currentPassword:password,newPassword:'Replacement staff password 2026!'}});
    assert.equal(success.status,200); assert.match(success.cookie,/__Host-attendigo-staff=/);
    assert.equal((await request('/api/auth/me',{token:loginResult.body.accessToken})).status,401);
    assert.equal((await request('/api/auth/me',{token:success.body.accessToken})).status,200);
  });

  await t.test('concurrent staff password changes cannot both validate an old password', async () => {
    const signedIn=await login('school','principal');
    const changes=await Promise.all(['First concurrent replacement 123!','Second concurrent replacement 123!'].map(newPassword=>request('/api/account/change-password',{method:'POST',token:signedIn.body.accessToken,body:{currentPassword:password,newPassword}})));
    assert.deepEqual(changes.map(r=>r.status).sort(),[200,400]);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE actor_user_id=$1 AND action='ACCOUNT_CHANGE_OWN_PASSWORD'",[principalId])).rowCount,1);
  });

  await t.test('legacy student creation/reset and staff profile changes roll back if their audit fails', async () => {
    const studentLogin=await login('student','SEC-A','Reset after simultaneous sign-in 123!');
    failAudit=true;
    try {
      assert.equal((await request('/api/students/SEC-A-NEW/account',{method:'POST',token:adminToken,body:{username:'new-learner',password}})).status,500);
      assert.equal((await request('/api/students/SEC-A/account/password',{method:'PUT',token:adminToken,body:{password:'Must never persist reset 123!'}})).status,500);
      assert.equal((await request('/api/account/profile',{method:'PATCH',token:adminToken,body:{displayName:'Must roll back'}})).status,500);
    } finally {failAudit=false;}
    assert.equal((await pool.query("SELECT 1 FROM student_accounts WHERE student_id='SEC-A-NEW'")).rowCount,0);
    assert.equal((await request('/api/auth/me',{token:studentLogin.body.accessToken})).status,200);
    assert.equal((await pool.query('SELECT display_name FROM school_users WHERE user_id=$1',[admin.userId])).rows[0].display_name,'Synthetic administrator');
    assert.equal((await request('/api/students/SEC-A-NEW/account',{method:'POST',token:adminToken,body:{username:'new-learner',password}})).status,201);
  });

  let parentId, parentToken;
  await t.test('parent linking/revocation is atomic and cannot cross schools', async () => {
    const created=await request('/api/parents',{method:'POST',token:adminToken,body:{username:'parent',displayName:'Synthetic parent',mobile:'09123456789',password,studentId:'SEC-A',relationship:'Guardian'}});
    assert.equal(created.status,201,JSON.stringify(created.body)); parentId=created.body.parent.userId;
    parentToken=(await login('school','parent')).body.accessToken;
    assert.equal((await request('/api/parents/'+parentId+'/links',{method:'POST',token:foreignToken,body:{studentId:'SEC-B',relationship:'Guardian'}})).status,404);
    failAudit=true;
    try {
      assert.equal((await request('/api/parents/'+parentId+'/links',{method:'POST',token:adminToken,body:{studentId:'SEC-A-EXTRA',relationship:'Guardian'}})).status,500);
      assert.equal((await request('/api/parents/'+parentId+'/links/SEC-A',{method:'DELETE',token:adminToken})).status,500);
    } finally {failAudit=false;}
    assert.equal((await pool.query("SELECT 1 FROM parent_student_links WHERE parent_user_id=$1 AND student_id='SEC-A-EXTRA'",[parentId])).rowCount,0);
    assert.equal((await pool.query("SELECT status FROM parent_student_links WHERE parent_user_id=$1 AND student_id='SEC-A'",[parentId])).rows[0].status,'APPROVED');
    assert.equal((await request('/api/parent/children/SEC-B/attendance',{token:parentToken})).status,404);
  });

  await t.test('a parent link revoked between authorization and data read exposes no attendance', async () => {
    await createDeviceCredential({pool,schoolCode:a.school_code,deviceId:'parent-read-fixture',deviceName:'Synthetic gate',entranceName:'Synthetic entrance'});
    await pool.query(`INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date)
      VALUES($1,$2,'parent-read-fixture','SEC-A','SCHOOL','TIME_IN','2026-11-01T00:00:00Z','2026-11-01')`,[crypto.randomUUID(),a.school_id]);
    const endpoint='/api/parent/children/SEC-A/attendance';
    assert.equal((await request(endpoint,{token:parentToken})).body.attendance.length,1);
    let revoked=false;
    beforeQuery=async(_target,sql)=>{
      if (/FROM attendance_events e LEFT JOIN class_periods/.test(sql)) {
        beforeQuery=null;
        const result=await request('/api/parents/'+parentId+'/links/SEC-A',{method:'DELETE',token:adminToken});
        assert.equal(result.status,200); revoked=true;
      }
    };
    try {
      const result=await request(endpoint,{token:parentToken});
      assert.equal(revoked,true); assert.equal(result.status,200); assert.deepEqual(result.body.attendance,[]);
      assert.equal((await request(endpoint,{token:parentToken})).status,404);
    } finally { beforeQuery=null; }
  });

  await t.test('pending parent activation cannot bypass relationship review; concurrent review has one winner', async () => {
    const registered=await request('/api/parents/register',{method:'POST',body:{schoolCode:a.school_code,username:'pending-parent',displayName:'Synthetic pending parent',mobile:'09123456789',password,studentId:'SEC-A',relationship:'Guardian'}});
    assert.equal(registered.status,201);
    const pending=(await pool.query("SELECT user_id FROM school_users WHERE school_id=$1 AND username='pending-parent'",[a.school_id])).rows[0].user_id;
    assert.equal((await request('/api/parents/'+pending,{method:'PATCH',token:adminToken,body:{active:true}})).status,409);
    assert.equal((await pool.query('SELECT active FROM school_users WHERE user_id=$1',[pending])).rows[0].active,false);
    const reviewed=await Promise.all(['approve','reject'].map(action=>request('/api/parents/'+pending+'/'+action,{method:'POST',token:adminToken})));
    assert.deepEqual(reviewed.map(r=>r.status).sort(),[200,404]);
    const state=(await pool.query('SELECT su.active,l.status FROM school_users su JOIN parent_student_links l ON l.parent_user_id=su.user_id WHERE su.user_id=$1',[pending])).rows[0];
    assert.ok((state.active && state.status==='APPROVED') || (!state.active && state.status==='REJECTED'));
  });

  await t.test('new student-portal controls preserve administrator-only issuance and audit rollback', async () => {
    const freshTeacher=(await login('school','teacher','Replacement staff password 2026!')).body.accessToken;
    const endpoint='/api/student-portal/accounts/SEC-A-PROVISION/provision';
    assert.equal((await request(endpoint,{method:'POST',token:freshTeacher,body:{action:'CREATE'}})).status,403);
    assert.equal((await request(endpoint,{method:'POST',token:foreignToken,body:{action:'CREATE'}})).status,404);
    assert.equal((await request('/api/student-portal/requests/'+('-'.repeat(36))+'/review',{method:'POST',token:adminToken,body:{decision:'APPROVE'}})).status,400);
    failAudit=true;
    try { assert.equal((await request(endpoint,{method:'POST',token:adminToken,body:{action:'CREATE'}})).status,500); }
    finally { failAudit=false; }
    assert.equal((await pool.query("SELECT 1 FROM student_accounts WHERE student_id='SEC-A-PROVISION'")).rowCount,0);
    const created=await request(endpoint,{method:'POST',token:adminToken,body:{action:'CREATE'}});
    assert.equal(created.status,201); assert.equal(created.body.credentials.mustChangePassword,true);
    const signedIn=await login('student','SEC-A-PROVISION',created.body.credentials.temporaryPassword);
    assert.equal(signedIn.status,200);
    assert.equal((await request('/api/auth/offline-context',{token:signedIn.body.accessToken})).status,403);
  });

  await t.test('student and parent profiles retain active-year enrollment labels', async () => {
    const year=(await pool.query(`INSERT INTO school_years(school_id,school_year_label,start_date,end_date,status)
      VALUES($1,'2026-2027','2026-06-01','2027-04-30','ACTIVE') RETURNING school_year_id`,[a.school_id])).rows[0].school_year_id;
    await pool.query(`INSERT INTO student_enrollments(school_id,school_year_id,student_id,grade_level,section,enrollment_date)
      VALUES($1,$2,'SEC-A','Grade 8','Current Enrollment','2026-06-01')`,[a.school_id,year]);
    const signedIn=await login('student','SEC-A','Reset after simultaneous sign-in 123!');
    assert.equal(signedIn.status,200);
    const profile=await request('/api/student/profile',{token:signedIn.body.accessToken});
    assert.equal(profile.body.student.gradeLevel,'Grade 8'); assert.equal(profile.body.student.section,'Current Enrollment');
    assert.equal((await request('/api/parents/'+parentId+'/links',{method:'POST',token:adminToken,body:{studentId:'SEC-A',relationship:'Guardian'}})).status,201);
    const children=await request('/api/parent/children',{token:parentToken});
    assert.equal(children.body.children[0].gradeLevel,'Grade 8'); assert.equal(children.body.children[0].section,'Current Enrollment');
  });

  await t.test('CLI password reset keeps role/designations, revokes sessions and rolls back audit faults', async () => {
    const before=(await pool.query('SELECT password_hash,role,teacher_designations,session_version FROM school_users WHERE user_id=$1',[teacher.userId])).rows[0];
    const secret='Private CLI replacement password 123!';
    failAudit=true;
    try { await assert.rejects(resetSchoolUserPassword({pool:appPool,schoolId:a.school_id,userId:teacher.userId,password:secret}),/synthetic audit fault/); }
    finally { failAudit=false; }
    assert.deepEqual((await pool.query('SELECT password_hash,role,teacher_designations,session_version FROM school_users WHERE user_id=$1',[teacher.userId])).rows[0],before);
    const reset=await resetSchoolUserPassword({pool:appPool,schoolId:a.school_id,userId:teacher.userId,password:secret});
    assert.ok(reset.revokedSessions>0);
    const after=(await pool.query('SELECT password_hash,role,teacher_designations,session_version FROM school_users WHERE user_id=$1',[teacher.userId])).rows[0];
    assert.equal(await verifyPassword(secret,after.password_hash),true);
    assert.equal(after.role,before.role); assert.deepEqual(after.teacher_designations,before.teacher_designations);
    assert.equal(after.session_version,before.session_version+1);
    assert.equal((await pool.query('SELECT 1 FROM user_sessions WHERE school_user_id=$1 AND revoked_at IS NULL',[teacher.userId])).rowCount,0);
  });
});
