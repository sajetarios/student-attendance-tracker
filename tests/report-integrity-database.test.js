'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const registerSf2Routes = require('../sf2-routes');
const { database } = require('./helpers/database-safety-fixture');
const { trackPoolShutdown } = require('./helpers/database-pool');
const { runMigrations } = require('../scripts/migrate');
const { lockLearnerDays, hasConfirmedAbsence } = require('../attendance-write-integrity');
const { readLegacyReport, attachmentName } = require('../private-report-files');

function routes(pool) {
  const map = new Map();
  const app = Object.fromEntries(['get','post','put','patch','delete'].map(method => [method, (route,...handlers) => map.set(method.toUpperCase()+' '+route,handlers.at(-1))]));
  const noop = () => {};
  registerSf2Routes(app,pool,{authenticateSchoolClient:noop,requireSchoolUser:noop,requireSchoolAdmin:noop,requireSchoolAdminOrDepartmentHead:noop});
  return async (key,req) => {
    const res={statusCode:200,headers:{},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;},setHeader(name,value){this.headers[name]=value;},end(bytes){this.bytes=bytes;return this;}};
    await map.get(key)({query:{},params:{},...req},res);
    return res;
  };
}
function failAudits(pool) {
  return {query:pool.query.bind(pool),async connect(){const client=await pool.connect();return{query(sql,args){if(/INSERT INTO audit_logs/i.test(sql))throw Object.assign(new Error('Synthetic audit failure'),{code:'XX000'});return client.query(sql,args);},release:value=>client.release(value)};}};
}

test('registering SF2 routes performs no eager schema mutation', () => {
  routes({query(){throw new Error('Route registration must not query or mutate schema');}});
});

test('legacy report reads reject traversal and escaping symlinks; attachment names cannot inject headers',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-private-report-'));
  try{
    const root=path.join(dir,'storage','sf2');await fs.mkdir(root,{recursive:true});
    await fs.writeFile(path.join(root,'safe.xlsx'),'Synthetic workbook');
    await fs.writeFile(path.join(dir,'outside'),'Private outside file');
    assert.equal((await readLegacyReport(root,'storage/sf2/safe.xlsx',dir)).toString(),'Synthetic workbook');
    await assert.rejects(readLegacyReport(root,'outside',dir),error=>error.code==='UNSAFE_REPORT_PATH');
    await fs.symlink(path.join(dir,'outside'),path.join(root,'escape.xlsx'));
    await assert.rejects(readLegacyReport(root,'storage/sf2/escape.xlsx',dir),error=>error.code==='UNSAFE_REPORT_PATH');
    assert.doesNotMatch(attachmentName('report"\r\nInjected: value.xlsx'),/["\r\n]/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('SF2 writes, snapshots and legacy bytes retain integrity on the current migration chain',{
  skip:!process.env.TEST_DATABASE_URL&&'TEST_DATABASE_URL is required for native PostgreSQL verification'
},async t=>{
  const {pool,url}=await database(t,'reports');await runMigrations(pool,{log(){}});
  const schoolId=crypto.randomUUID(),teacherId=crypto.randomUUID(),adminId=crypto.randomUUID();
  await pool.query("INSERT INTO schools(school_id,school_code,school_name) VALUES($1,'123456','Synthetic report school')",[schoolId]);
  const department=(await pool.query("INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,'REPORTS','Synthetic department') RETURNING department_id",[schoolId])).rows[0].department_id;
  await pool.query(`INSERT INTO school_users(user_id,school_id,department_id,username,display_name,password_hash,role,teacher_designations)
    VALUES($1,$3,$4,'synthetic-adviser','Synthetic Adviser','fixture-no-login','TEACHER',ARRAY['CLASS_ADVISER']::text[]),
      ($2,$3,$4,'synthetic-admin','Synthetic Admin','fixture-no-login','SCHOOL_ADMIN',ARRAY[]::text[])`,[teacherId,adminId,schoolId,department]);
  await pool.query("INSERT INTO class_adviser_assignments(school_id,adviser_user_id,grade_level,section,assigned_by) VALUES($1,$2,'Grade 7','Empty',$3),($1,$2,'Grade 7','Absence',$3)",[schoolId,teacherId,adminId]);
  const studentId='SYNTHETIC-REPORT-LEARNER';
  await pool.query("INSERT INTO students(student_id,school_id,full_name,grade_level,section,sex,parent_mobile) VALUES($1,$2,'Synthetic Learner','Grade 7','Absence','MALE','09000000000')",[studentId,schoolId]);
  const teacher={type:'SCHOOL_USER',role:'TEACHER',teacherDesignations:['CLASS_ADVISER'],schoolId,userId:teacherId};
  const admin={type:'SCHOOL_USER',role:'SCHOOL_ADMIN',schoolId,userId:adminId};
  const call=routes(pool),failing=routes(failAudits(pool));
  const submission={auth:teacher,body:{month:'2026-11',gradeLevel:'Grade 7',section:'Empty'}};

  await t.test('single-connection submission completes with durable bytes and concurrent revisions stay unique',async()=>{
    const single=new Pool({connectionString:url,max:1,connectionTimeoutMillis:1000});const close=trackPoolShutdown(single);
    try{const response=await routes(single)('POST /api/sf2/submissions',submission);assert.equal(response.statusCode,201,JSON.stringify(response.body));}finally{await close();}
    const concurrent=await Promise.all([call('POST /api/sf2/submissions',submission),call('POST /api/sf2/submissions',submission)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode),[201,201]);
    const stored=(await pool.query('SELECT revision,is_current,file_bytes,file_size,file_sha256 FROM sf2_submissions WHERE school_id=$1 ORDER BY revision',[schoolId])).rows;
    assert.deepEqual(stored.map(row=>row.revision),[1,2,3]);assert.equal(stored.filter(row=>row.is_current).length,1);
    for(const row of stored){assert.equal(row.file_bytes.length,row.file_size);assert.equal(crypto.createHash('sha256').update(row.file_bytes).digest('hex'),row.file_sha256);}
    const failed=await failing('POST /api/sf2/submissions',submission);assert.equal(failed.statusCode,500);
    assert.equal((await pool.query('SELECT 1 FROM sf2_submissions WHERE school_id=$1',[schoolId])).rowCount,3);
  });
  await t.test('collection and its audit commit together',async()=>{
    const id=(await pool.query('SELECT submission_id FROM sf2_submissions WHERE school_id=$1 AND is_current',[schoolId])).rows[0].submission_id;
    const req={auth:admin,params:{submissionId:id}};
    assert.equal((await failing('PATCH /api/sf2/submissions/:submissionId/collect',req)).statusCode,500);
    assert.equal((await pool.query('SELECT status FROM sf2_submissions WHERE submission_id=$1',[id])).rows[0].status,'SUBMITTED');
    assert.equal((await call('PATCH /api/sf2/submissions/:submissionId/collect',req)).statusCode,200);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE school_id=$1 AND action='SCHOOL_ADMIN_COLLECT_SF2'",[schoolId])).rowCount,1);
    const read=await call('GET /api/sf2/submissions/:submissionId/download',req);assert.equal(read.statusCode,200);assert.ok(Buffer.isBuffer(read.bytes));assert.equal(read.headers['Cache-Control'],'private, no-store');
    assert.equal((await call('GET /api/sf2/submissions/:submissionId/download',{...req,auth:{...admin,schoolId:crypto.randomUUID()}})).statusCode,404);
  });
  await t.test('absence mutations roll back failed audits and validate real dates',async()=>{
    const req={auth:teacher,body:{studentId,date:'2026-11-03',note:'Synthetic guardian confirmed full day absence.'}};
    assert.equal((await call('PUT /api/sf2/absence',{...req,body:{...req.body,date:'2026-02-31'}})).statusCode,400);
    assert.equal((await failing('PUT /api/sf2/absence',req)).statusCode,500);
    assert.equal((await pool.query('SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1',[schoolId])).rowCount,0);
    assert.equal((await call('PUT /api/sf2/absence',req)).statusCode,200);
    assert.equal((await failing('DELETE /api/sf2/absence',req)).statusCode,500);
    assert.equal((await pool.query('SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1',[schoolId])).rowCount,1);
    assert.equal((await call('DELETE /api/sf2/absence',req)).statusCode,200);
  });
  await t.test('absence confirmation waits for a concurrent accepted presence using the shared learner-day lock',async()=>{
    const writer=await pool.connect();const date='2026-11-04';
    try{
      await writer.query('BEGIN');await lockLearnerDays(writer,schoolId,[{studentId,schoolDate:date}]);
      assert.equal(await hasConfirmedAbsence(writer,schoolId,studentId,date),false);
      let finished=false;
      const absent=call('PUT /api/sf2/absence',{auth:teacher,body:{studentId,date,note:'Synthetic full day absence evidence.'}}).then(result=>{finished=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,35));assert.equal(finished,false);
      await writer.query("INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,event_type,occurred_at_device,school_date) VALUES($1,$2,'synthetic-report-device',$3,'ADVISORY','TIME_IN',$4,$5)",[crypto.randomUUID(),schoolId,studentId,date+'T00:00:00Z',date]);
      await writer.query('COMMIT');
      assert.equal((await absent).statusCode,409);
      assert.equal((await pool.query('SELECT 1 FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2 AND school_date=$3',[schoolId,studentId,date])).rowCount,0);
    }finally{await writer.query('ROLLBACK').catch(()=>{});writer.release();}
  });
});
