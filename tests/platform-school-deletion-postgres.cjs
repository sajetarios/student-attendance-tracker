'use strict';
/* CI-only integration: a school with a completed pilot reset must be deletable
 * without leaving archived rows or touching another school. NEVER run on prod. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createAuthMiddleware } = require('../auth-middleware');
const { hashPassword, createOpaqueToken, hashToken } = require('../auth-security');
const { registerPlatformSchoolDeletionRoutes } = require('../platform-school-deletion-routes');

async function run() {
  assert.ok(process.env.DATABASE_URL && /school_attendance_test/.test(process.env.DATABASE_URL),
    'Refuse to run school deletion integration test outside an isolated test database.');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const marker = crypto.randomBytes(6).toString('hex');
  const owner = 'platform-delete-' + marker;
  const password = createOpaqueToken();
  const tokens = [createOpaqueToken(), createOpaqueToken()];
  let platformId, targetId, otherId, backupId, server;
  try {
    const platform = await pool.query(
      'INSERT INTO platform_users(username,display_name,password_hash) VALUES($1,$2,$3) RETURNING user_id',
      [owner,'Platform deletion regression admin',await hashPassword(password)]);
    platformId = platform.rows[0].user_id;
    for (const token of tokens) {
      await pool.query(
        "INSERT INTO user_sessions(token_hash,principal_type,platform_user_id,expires_at) VALUES($1,'PLATFORM',$2,NOW()+INTERVAL '1 hour')",
        [hashToken(token),platformId]);
    }
    const target = await pool.query(
      'INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',
      ['DEL'+marker,'Disposable deletion test school']);
    targetId = target.rows[0].school_id;
    const other = await pool.query(
      'INSERT INTO schools(school_code,school_name) VALUES($1,$2) RETURNING school_id',
      ['KEEP'+marker,'Unaffected school']);
    otherId = other.rows[0].school_id;

    for (const [schoolId,code] of [[targetId,'DEL'+marker],[otherId,'KEEP'+marker]]) {
      const reset=await pool.query(
        'INSERT INTO attendance_pilot_reset_runs(school_id,school_code,reason,archived_rows) VALUES($1,$2,$3,1) RETURNING reset_id',
        [schoolId,code,'Integration test reset '+marker]);
      await pool.query(
        'INSERT INTO attendance_pilot_reset_backup_rows(reset_id,source_table,source_row) VALUES($1,$2,$3::jsonb)',
        [reset.rows[0].reset_id,'attendance_events',JSON.stringify({ schoolCode:code, testOnly:true })]);
    }

    // A real staff audit row is append-only, and is referenced by restrictive
    // foreign keys. Normal DELETE/UPDATE must remain forbidden.
    const dept=await pool.query(
      'INSERT INTO school_departments(school_id,department_code,department_name) VALUES($1,$2,$3) RETURNING department_id',
      [targetId,'AUDIT'+marker,'Audit regression department']);
    const actor=await pool.query(
      "INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5,'SCHOOL_ADMIN') RETURNING user_id",
      [targetId,dept.rows[0].department_id,'auditor-'+marker,'Audit test staff','test-only-password-hash']);
    const audit=await pool.query(
      'INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING audit_id',
      [targetId,actor.rows[0].user_id,'TEST_AUDIT','school_user',actor.rows[0].user_id,JSON.stringify({testOnly:true})]);
    const auditId=audit.rows[0].audit_id;
    await assert.rejects(
      pool.query('DELETE FROM staff_attendance_audit WHERE audit_id=$1',[auditId]),
      /Staff attendance audit history is append-only/,
      'Without a verified school snapshot, staff audit rows cannot be deleted');
    await assert.rejects(
      pool.query("UPDATE staff_attendance_audit SET action='TAMPERED' WHERE audit_id=$1",[auditId]),
      /Staff attendance audit history is append-only/,
      'Audit history must remain immutable on UPDATE');

    const app=express();
    app.use(express.json());
    registerPlatformSchoolDeletionRoutes(app,pool,createAuthMiddleware(pool));
    server=await new Promise((resolve,reject)=>{
      const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));
      srv.on('error',reject);
    });
    const url='http://127.0.0.1:'+server.address().port;
    const headers = { 'Content-Type':'application/json', Authorization:'Bearer '+tokens[0] };
    const schoolUrl=url+'/api/platform/schools/'+targetId;
    const previewResponse=await fetch(schoolUrl+'/deletion-preview',{headers});
    assert.equal(previewResponse.status,200);
    const preview=await previewResponse.json();
    assert.equal(preview.school.schoolId,targetId);

    const body={previewToken:preview.previewToken,confirmationPhrase:'DELETE '+preview.school.schoolCode};
    const deleteSchool=(fields,requestHeaders=headers)=>fetch(schoolUrl,{
      method:'DELETE',headers:requestHeaders,body:JSON.stringify({...body,...fields})
    });
    assert.equal((await deleteSchool({})).status,400,'Confirmation must include the current password');
    assert.equal((await deleteSchool({currentPassword:'incorrect-password'})).status,400);
    assert.equal((await deleteSchool({currentPassword:password},{
      ...headers,Authorization:'Bearer '+tokens[1]
    })).status,409,'The preview must belong to the same live session');
    const rejected=await deleteSchool({confirmationPhrase:'DELETE wrong-code',currentPassword:password});
    assert.equal(rejected.status,409,'Wrong confirmation phrase cannot delete school');
    const stillPresent=await pool.query('SELECT 1 FROM schools WHERE school_id=$1',[targetId]);
    assert.equal(stillPresent.rowCount,1,'Rejected operation must not modify the target');

    const response=await deleteSchool({currentPassword:password});
    const data=await response.json();
    assert.equal(response.status,200,'Deletion should succeed with pilot archive foreign keys: '+JSON.stringify(data));
    assert.equal(data.deleted,true);
    assert.equal(data.schoolId,targetId);
    assert.ok(data.backupId,'Deleted school has verified backup');
    backupId=data.backupId;
    assert.equal((await pool.query('SELECT 1 FROM schools WHERE school_id=$1',[targetId])).rowCount,0);
    assert.equal((await pool.query('SELECT 1 FROM schools WHERE school_id=$1',[otherId])).rowCount,1);
    const remainingTargetReset=await pool.query('SELECT 1 FROM attendance_pilot_reset_runs WHERE school_id=$1',[targetId]);
    assert.equal(remainingTargetReset.rowCount,0);
    const otherArchive=await pool.query(
      'SELECT count(*)::int AS count FROM attendance_pilot_reset_backup_rows b JOIN attendance_pilot_reset_runs r ON b.reset_id=r.reset_id WHERE r.school_id=$1',[otherId]);
    assert.equal(otherArchive.rows[0].count,1,'Other school archives must remain untouched');
    const auditAfter=await pool.query('SELECT 1 FROM staff_attendance_audit WHERE audit_id=$1',[auditId]);
    assert.equal(auditAfter.rowCount,0,'Verified school deletion must remove only its archived staff audit rows');
    const protectedRows=await pool.query(
      "SELECT count(*)::int AS count FROM platform_school_deletion_backup_rows WHERE backup_id=$1 AND source_table='staff_attendance_audit'",[backupId]);
    assert.equal(protectedRows.rows[0].count,1,'Staff audit record must be retained in recovery snapshot');
    const archived=await pool.query(
      "SELECT source_table,count(*)::int AS count FROM platform_school_deletion_backup_rows WHERE backup_id=$1 AND source_table IN ('attendance_pilot_reset_backup_rows','attendance_pilot_reset_runs') GROUP BY source_table",
      [backupId]);
    const archiveCounts=Object.fromEntries(archived.rows.map(row=>[row.source_table,row.count]));
    assert.equal(archiveCounts.attendance_pilot_reset_backup_rows,1,'Deleted pilot archive row must be in recovery snapshot');
    assert.equal(archiveCounts.attendance_pilot_reset_runs,1,'Deleted pilot reset run must be in recovery snapshot');
    const snapshot=await pool.query('SELECT row_count FROM platform_school_deletion_backups WHERE backup_id=$1',[backupId]);
    assert.equal(snapshot.rows[0].row_count,data.backedUpRows,'Snapshot count must match actual archived rows');
    const erase=fields=>fetch(url+'/api/platform/deleted-school-backups/'+backupId,{
      method:'DELETE',headers,body:JSON.stringify({confirmationPhrase:'ERASE '+preview.school.schoolCode,...fields})
    });
    assert.equal((await erase({currentPassword:'incorrect-password'})).status,400);
    assert.equal((await pool.query('SELECT 1 FROM platform_school_deletion_backups WHERE backup_id=$1',[backupId])).rowCount,1);
    assert.equal((await erase({currentPassword:password})).status,200);
    assert.equal((await pool.query('SELECT 1 FROM platform_school_deletion_backups WHERE backup_id=$1',[backupId])).rowCount,0);
    const eraseAudit=await pool.query("SELECT 1 FROM audit_logs WHERE actor_user_id=$1 AND action='PLATFORM_ERASE_SCHOOL_BACKUP' AND entity_id=$2",[platformId,backupId]);
    assert.equal(eraseAudit.rowCount,1,'Erasure remains auditable after the archive is gone');
    console.log('PASS: current-password checks, same-session preview, verified recovery snapshot, audited erasure and other-school isolation.');
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));
    if(backupId)await pool.query('DELETE FROM platform_school_deletion_backups WHERE backup_id=$1',[backupId]).catch(()=>{});
    for(const schoolId of [targetId,otherId].filter(Boolean)) {
      await pool.query('DELETE FROM attendance_pilot_reset_backup_rows WHERE reset_id IN (SELECT reset_id FROM attendance_pilot_reset_runs WHERE school_id=$1)',[schoolId]).catch(()=>{});
      await pool.query('DELETE FROM attendance_pilot_reset_runs WHERE school_id=$1',[schoolId]).catch(()=>{});
      await pool.query('DELETE FROM schools WHERE school_id=$1',[schoolId]).catch(()=>{});
    }
    if(platformId) {
      await pool.query("DELETE FROM audit_logs WHERE actor_type='PLATFORM' AND actor_user_id=$1",[platformId]).catch(()=>{});
      await pool.query('DELETE FROM user_sessions WHERE platform_user_id=$1',[platformId]).catch(()=>{});
      await pool.query('DELETE FROM platform_users WHERE user_id=$1',[platformId]).catch(()=>{});
    }
    await pool.end();
  }
}
run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
