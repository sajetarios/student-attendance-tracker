'use strict';

const assert = require('node:assert/strict');
const {randomBytes, randomUUID} = require('node:crypto');
const express = require('express');
const {Pool} = require('pg');
const {hashPassword, hashToken} = require('../auth-security');
const {createAuthMiddleware} = require('../auth-middleware');
const {registerAuthRoutes} = require('../auth-routes');
const {authenticatorCode, registerPrivilegedMfaRoutes} = require('../privileged-mfa');

function decodeBase32(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let current = 0, bits = 0;
  const bytes = [];
  for (const char of value) {
    current = (current << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((current >>> bits) & 255);
    }
  }
  return Buffer.from(bytes).toString('base64url');
}

async function main() {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1','localhost'].includes(url.hostname) && url.pathname === '/school_attendance_test',
    'Run only on the disposable school_attendance_test database');
  assert.equal(authenticatorCode(Buffer.from('12345678901234567890').toString('base64url'),1),'287082');

  const pool = new Pool({connectionString:url.href,max:4});
  const app = express();
  app.use(express.json());
  const guards = createAuthMiddleware(pool);
  registerAuthRoutes(app,pool);
  require('../class-qr-routes').registerClassQrRoutes(app,pool,guards);
  const classCheck = token=>call('/api/class-qr/check-in',{token,body:{}});
  registerPrivilegedMfaRoutes(app,pool,guards);
  const server = await new Promise(resolve=>{
    const listener = app.listen(0,'127.0.0.1',()=>resolve(listener));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const testKey = randomBytes(32).toString('base64');
  process.env.ATTENDIGO_MFA_KEY_BASE64 = testKey;
  process.env.ATTENDIGO_ENABLE_MFA_ENROLLMENT = 'true';
  const password = 'Synthetic!DemoPassword123';
  const passwordHash = await hashPassword(password);

  async function call(path,{body,token}={}) {
    const response = await fetch(origin+path,{
      method:body?'POST':'GET',
      headers:{...(body&&{'Content-Type':'application/json'}),...(token&&{Authorization:'Bearer '+token})},
      ...(body&&{body:JSON.stringify(body)})
    });
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')};
  }

  try {
    const code = 'MFA_'+randomUUID().slice(0,8);
    const school = (await pool.query('INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',[code,'Isolated authenticator fixture'])).rows[0].school_id;
    const department = (await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'TEST','Fixture') RETURNING department_id",[school])).rows[0].department_id;
    const roles = ['SCHOOL_ADMIN','TEACHER','GATE_KEEPER','PARENT','PRINCIPAL','DEPARTMENT_HEAD'];
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile,active)
      VALUES($1,'123456789012','Fixture Student','Grade 9','Test-A','09000000000',TRUE)`,[school]);
    await pool.query(`INSERT INTO student_accounts(school_id,student_id,username,password_hash,active,must_change_password)
      VALUES($1,'123456789012','student',$2,TRUE,FALSE)`,[school,passwordHash]);
    for (const role of roles) {
      await pool.query(`INSERT INTO school_users(school_id,username,display_name,password_hash,role,must_change_password,department_id,teacher_designations)
        VALUES($1,$2,$2,$3,$4,FALSE,$5,CASE WHEN $4='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END)`,
      [school,role.toLowerCase(),passwordHash,role,department]);
    }
    const platformUsername = 'fixture_'+randomUUID().slice(0,8);
    await pool.query('INSERT INTO platform_users(username,display_name,password_hash) VALUES($1,$1,$2)',[platformUsername,passwordHash]);
    const teacher = await call('/api/auth/school/login',{body:{schoolCode:code,username:'teacher',password}});
    assert.equal(teacher.status,200);
    assert.equal((await call('/api/auth/school/mfa',{token:teacher.body.accessToken})).status,200);
    assert.equal((await call('/api/auth/platform/mfa',{token:teacher.body.accessToken})).status,401);
    assert.equal((await call('/api/auth/school/mfa')).status,401);

    for (const role of [...roles,'SUPER_ADMIN','STUDENT']) {
      console.log('Checking',role);
      const scope = role === 'SUPER_ADMIN' ? 'platform' : 'school';
      const path = '/api/auth/' + scope;
      const credentials = scope==='school'
        ? {schoolCode:code,username:role.toLowerCase(),password}
        : {username:platformUsername,password};
      const login = factor=>call(role==='STUDENT'?'/api/auth/student/login':path+'/login',{body:{...credentials,factor}});
      const initial = await login();
      assert.equal(initial.status,200);
      const token = initial.body.accessToken;
      if(role==='STUDENT'){
        await pool.query('UPDATE student_sessions SET last_seen_at=NULL WHERE token_hash=$1',[hashToken(token)]);
        const responses=await Promise.all([classCheck(token),classCheck(token),classCheck('invalid')]);
        assert.deepEqual(responses.map(r=>r.status),[400,400,401],'Only a current learner reaches QR validation');
        const touched=await pool.query('SELECT last_seen_at FROM student_sessions WHERE token_hash=$1',[hashToken(token)]);
        assert.ok(touched.rows[0].last_seen_at);
      }else if(role==='TEACHER'){
        assert.equal((await classCheck(token)).status,403,'A staff bearer cannot check in as a learner');
      }
      const setup = await call(path+'/mfa/begin',{token,body:{currentPassword:password}});
      assert.equal(setup.status,200,JSON.stringify(setup.body.error));
      assert.match(setup.body.qr,/^data:image\/png;base64,/);
      assert.equal(setup.body.recoveryCodes.length,8);
      const secret = decodeBase32(setup.body.manualKey);
      const now = Math.floor(Date.now()/30_000);
      const factor = authenticatorCode(secret,now-1);
      const confirmed = await call(path+'/mfa/confirm',{token,body:{pending:setup.body.pending,currentPassword:password,factor,codesSaved:true}});
      assert.equal(confirmed.status,200,JSON.stringify(confirmed.body.error));
      assert.equal((await call('/api/auth/me',{token})).status,401,'Enrollment revokes the prior session');
      if(role==='STUDENT')assert.equal((await classCheck(token)).status,401,'A new dispatch rejects the revoked pre-enrollment session');
      const prompt = await login();
      assert.equal(prompt.status,202);
      assert.equal(prompt.cookie,null);
      assert.equal(prompt.body.accessToken,undefined);
      assert.equal((await login(factor)).status,401,'The setup code cannot sign in');
      const clockCode = authenticatorCode(secret,now);
      const verified = await login(clockCode);
      assert.equal(verified.status,200);
      assert.equal((await call('/api/auth/me',{token:verified.body.accessToken})).status,200);
      assert.equal((await login(clockCode)).status,401,'A used clock code cannot sign in again');

      if(role==='STUDENT'){
        assert.equal((await classCheck(verified.body.accessToken)).status,400);
        await pool.query('UPDATE student_sessions SET mfa_version=NULL WHERE token_hash=$1',[hashToken(verified.body.accessToken)]);
        assert.equal((await classCheck(verified.body.accessToken)).status,401,'A stale session version cannot enter the classroom');
      }
      const recoveryCode = setup.body.recoveryCodes[0];
      const recoveries = await Promise.all([login(recoveryCode),login(recoveryCode)]);
      assert.deepEqual(recoveries.map(result=>result.status).sort(),[200,401]);
      const recoveredToken = recoveries.find(result=>result.status===200).body.accessToken;
      const status = await call(path+'/mfa',{token:recoveredToken});
      assert.equal(status.body.recoveryCodesRemaining,7);
      const replacement = await call(path+'/mfa/begin',{token:recoveredToken,body:{currentPassword:password}});
      assert.equal(replacement.status,200);
      const replaced = await call(path+'/mfa/confirm',{token:recoveredToken,body:{
        pending:replacement.body.pending,currentPassword:password,codesSaved:true,
        factor:authenticatorCode(decodeBase32(replacement.body.manualKey),Math.floor(Date.now()/30_000))
      }});
      assert.equal(replaced.status,200);
      assert.equal((await call('/api/auth/me',{token:recoveredToken})).status,401);
      assert.equal((await login(setup.body.recoveryCodes[1])).status,401,'Old backup codes cannot survive replacement');
      assert.equal((await login(replacement.body.recoveryCodes[0])).status,200);

      delete process.env.ATTENDIGO_MFA_KEY_BASE64;
      assert.equal((await login()).status,503,'Removing the key cannot bypass an enrolled factor');
      process.env.ATTENDIGO_MFA_KEY_BASE64 = testKey;
      const revoked = await pool.query(`SELECT revoked_at FROM ${role==='STUDENT'?'student_sessions':'user_sessions'} WHERE token_hash=$1`,[hashToken(token)]);
      assert.ok(revoked.rows[0]?.revoked_at);
    }

    const audits = await pool.query(`SELECT action, count(*)::int AS count FROM audit_logs
      WHERE entity_type='user_mfa' AND (school_id=$1 OR actor_user_id IN (SELECT user_id FROM platform_users WHERE username=$2))
      GROUP BY action ORDER BY action`,[school,platformUsername]);
    assert.deepEqual(audits.rows,[
      {action:'MFA_ENROLLED',count:8},{action:'MFA_RECOVERY_CODE_USED',count:16},{action:'MFA_REPLACED',count:8}
    ]);
    console.log('Eight-role enrollment, replay protection, recovery, replacement and revocation passed.');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await pool.end();
  }
}

main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
