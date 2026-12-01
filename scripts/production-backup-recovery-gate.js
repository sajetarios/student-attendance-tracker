'use strict';
// Operator-run pre-release recovery gate. No database dump is uploaded to GitHub.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {createReadStream,createWriteStream}=require('node:fs');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {Pool}=require('pg');
const {inspectTarget}=require('./supabase-connection-preflight');
function checkedSettings(env) {
  assert.equal(env.ATTENDIGO_PRIMARY_DATABASE,'supabase','Explicit production primary required');
  assert.equal(inspectTarget(env.SUPABASE_DATABASE_URL).status,'configured','Approved production Supabase project required');
  assert.equal(Buffer.from(env.ATTENDIGO_BACKUP_KEY_BASE64||'','base64').length,32,'Independent 32-byte backup key required');
  const host=env.ATTENDIGO_BACKUP_APPROVED_HOST;
  assert.ok(host && !host.includes('/') && !host.includes(':'),'Approved independent storage hostname required');
  const urls=['ATTENDIGO_BACKUP_SIGNED_PUT_URL','ATTENDIGO_BACKUP_SIGNED_GET_URL'].map(name=>new URL(env[name]));
  for(const u of urls) {
    assert.equal(u.protocol,'https:');
    assert.equal(u.hostname,host,'Storage host does not match approved host');
    assert.ok(!u.username&&!u.password&&!u.port&&!u.hash&&u.search,'Signed HTTPS object URL required');
    assert.ok(!/(^|\.)supabase\.(co|com)$/i.test(u.hostname),'Choose storage independent from production Supabase');
  }
  assert.equal(urls[0].pathname,urls[1].pathname,'PUT and GET must address the same new object');
  const target=new URL(env.ATTENDIGO_RESTORE_TEST_DATABASE_URL);
  assert.ok(['postgres:','postgresql:'].includes(target.protocol));
  assert.ok(['localhost','127.0.0.1','::1','[::1]'].includes(target.hostname),'Restore target must be local and isolated');
  assert.equal(target.pathname,'/attendigo_restore_test');
  assert.equal(target.search,'');
  return {readUrl:urls[1].href,target:target.href};
}
async function digest(file) {
  const hash=crypto.createHash('sha256');
  for await(const chunk of createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}
async function script(args,env) {
  await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(__dirname,'verified-database-backup.js'),...args],{env,stdio:'ignore'});
    child.once('error',reject);
    child.once('exit',code=>code===0?resolve():reject(Error('Backup or restore command failed; inspect securely on the operator machine')));
  });
}
async function run(env=process.env) {
  const {readUrl,target}=checkedSettings(env);
  const pool=new Pool({connectionString:target});
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-release-recovery-'));
  try {
    await fs.chmod(temp,0o700);
    const state=(await pool.query("SELECT current_database() AS name, (SELECT count(*)::int FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')) AS tables")).rows[0];
    assert.equal(state.name,'attendigo_restore_test');
    assert.equal(state.tables,0,'Fresh empty restore database required; do not overwrite prior rehearsal');
    const put=new URL(env.ATTENDIGO_BACKUP_SIGNED_PUT_URL);
    // Insist on a new unique object path selected by the operator; never overwrite an existing snapshot.
    const before=await fetch(readUrl,{method:'GET',redirect:'error',signal:AbortSignal.timeout(30000)});
    if(before.body)await before.body.cancel();
    assert.equal(before.status,404,'Object must not already exist and the read URL must permit a 404 on a new key');
    const source=path.join(temp,'uploaded.attbk'),download=path.join(temp,'readback.attbk');
    await script(['backup',source],{...env,ATTENDIGO_BACKUP_REQUIRE_NEW_OBJECT:'1'});
    const expected=await digest(source);
    const response=await fetch(readUrl,{redirect:'error',signal:AbortSignal.timeout(180000)});
    assert.ok(response.ok&&response.body,'Independent archive readback failed');
    await pipeline(Readable.fromWeb(response.body),createWriteStream(download,{flags:'wx',mode:0o600}));
    assert.equal(await digest(download),expected,'Encrypted offsite archive did not match uploaded bytes');
    const restoreEnv={...env};delete restoreEnv.SUPABASE_DATABASE_URL;delete restoreEnv.DATABASE_URL;delete restoreEnv.ATTENDIGO_BACKUP_SIGNED_PUT_URL;delete restoreEnv.ATTENDIGO_BACKUP_SIGNED_GET_URL;
    await script(['restore-test',download],restoreEnv);
    const verified=await pool.query("SELECT (SELECT count(*)::int FROM schema_migrations) AS migrations, (SELECT count(*)::int FROM schools) AS schools, (SELECT count(*)::int FROM school_users) AS staff, (SELECT count(*)::int FROM students) AS students, (SELECT count(*)::int FROM staff_attendance_events) AS dtr, (SELECT count(*)::int FROM sf2_submissions) AS sf2");
    assert.ok(verified.rows[0].migrations>=107,'Production migration history incomplete in restored archive');
    const history=await pool.query("SELECT migration_name FROM schema_migrations WHERE migration_name IN ('106_classroom_live_activities.sql','107_presenter_self_gps_verification.sql')");
    assert.equal(history.rowCount,2,'Required deployed production migrations missing in restored archive');
    // Evidence contains only hash, aggregate counts and UTC timestamp, never names, keys or signed URLs.
    console.log(JSON.stringify({status:'OFFSITE_READBACK_AND_ISOLATED_RESTORE_PASSED',sha256:expected,verifiedAt:new Date().toISOString(),restoredCounts:verified.rows[0],operatorReviewRequired:true}));
  } finally {await pool.end();await fs.rm(temp,{recursive:true,force:true});}
}
if(require.main===module)run().catch(()=>{console.error('[Recovery gate] Failed closed. Production was not restored or modified. Review configuration/restore diagnostics securely.');process.exitCode=1;});
module.exports={checkedSettings};
