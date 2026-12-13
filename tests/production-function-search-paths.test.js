'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {database}=require('./helpers/database-safety-fixture');
const {runMigrations}=require('../scripts/migrate');
const fs=require('node:fs');
const names=["attendigo_location_notification_trigger","attendigo_location_notify","attendigo_lunch_redemption_notify","attendigo_lunch_review_notify","attendigo_lunch_review_pending","attendigo_missing_scan_notification_trigger","attendigo_missing_scan_pending","attendigo_ob_notification_trigger","attendigo_parent_subject_finalized_notice","attendigo_prepare_coverage_ack","attendigo_publish_coverage_ack","attendigo_queue_subject_push","attendigo_revoke_lunch_on_staff_change","learner_suspension_days","personnel_suspension","suspension_overlaps"];
test('migration pins exactly the reviewed function signatures, without changing data or privileges',()=>{
 const sql=fs.readFileSync(require('node:path').join(__dirname,'../migrations/124_production_function_search_paths.sql'),'utf8');
 const lines=sql.split('\n').filter(line=>line.startsWith('ALTER FUNCTION'));
 assert.equal(lines.length,16);
 assert.deepEqual(lines.map(line=>line.match(/^ALTER FUNCTION public\.([a-z_]+)\(/)[1]),names);
 assert.ok(lines.every(line=>line.endsWith(' SET search_path TO pg_catalog, public, pg_temp;')));
 assert.doesNotMatch(sql,/\b(?:INSERT INTO|UPDATE|DELETE FROM|DROP|GRANT|REVOKE|SECURITY DEFINER)\b/i);
});
test('full clean migration chain applies all reviewed search paths and preserves invoker rights',{skip:!process.env.TEST_DATABASE_URL&&'Native isolated PostgreSQL required'},async t=>{
 const {pool}=await database(t,'functionpaths');
 await runMigrations(pool,{log(){}});
 const rows=(await pool.query("SELECT p.proname,p.proconfig,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY($1::text[])",[names])).rows;
 assert.equal(rows.length,names.length);
 for(const row of rows){
  assert.equal(row.prosecdef,false);
  assert.ok(row.proconfig.includes('search_path=pg_catalog, public, pg_temp'),row.proname);
 }
 const r=await pool.query("SELECT public.suspension_overlaps('12:00'::time,NULL,'11:00'::time,'13:00'::time) AS overlaps");
 assert.equal(r.rows[0].overlaps,true);
});
