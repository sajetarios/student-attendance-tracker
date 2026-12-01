'use strict';
// Only synthetic accounts in the dedicated, private acceptance database.
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { hashPassword } = require('../auth-security');
const { runMigrations } = require('./migrate');
const { manilaDate } = require('../staff-lunch-routes');

function checkEnvironment(env) {
  assert.equal(env.ATTENDIGO_ACCEPTANCE_ONLY, '1', 'Acceptance opt-in required');
  assert.equal(env.ATTENDIGO_PRIMARY_DATABASE, 'render', 'Acceptance must use isolated local PostgreSQL');
  for (const name of ['SUPABASE_DATABASE_URL','CLOUD_SYNC_SHARED_SECRET','CLOUD_SYNC_URL','ATTENDIGO_BACKUP_SIGNED_PUT_URL']) {
    assert.ok(!env[name], 'Refusing external or production configuration: ' + name);
  }
  const url = new URL(env.DATABASE_URL);
  assert.equal(url.protocol, 'postgres:');
  assert.ok(['acceptance-db','localhost','127.0.0.1'].includes(url.hostname), 'Refusing remote database');
  assert.equal(url.pathname, '/attendigo_lunch_acceptance');
  assert.equal(decodeURIComponent(url.username), 'acceptance');
  assert.equal(url.search, '');
  assert.ok(env.ACCEPTANCE_TEST_PASSWORD && env.ACCEPTANCE_TEST_PASSWORD.length >= 16, 'Strong separate test password required');
  assert.ok(env.ACCEPTANCE_LATITUDE?.trim() && env.ACCEPTANCE_LONGITUDE?.trim(), 'Explicit approved test site required');
  const lat = Number(env.ACCEPTANCE_LATITUDE), lng = Number(env.ACCEPTANCE_LONGITUDE);
  assert.ok(Number.isFinite(lat) && Math.abs(lat)<=90 && Number.isFinite(lng) && Math.abs(lng)<=180);
  const hours = Object.fromEntries(['AM_IN','AM_OUT','PM_IN','PM_OUT'].map(slot => [slot,env['ACCEPTANCE_'+slot]]));
  const times = Object.values(hours);
  assert.ok(times.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t||'')), 'Four valid Manila test schedule times required');
  assert.ok(times.every((t,i)=>i===0||t>times[i-1]), 'Test schedule must be chronological');
  const key = require('node:crypto').createPrivateKey({key:Buffer.from(env.ATTENDIGO_OFFLINE_SIGNING_KEY||'','base64'),format:'der',type:'pkcs8'});
  assert.equal(key.asymmetricKeyType,'ec');
  assert.equal(key.asymmetricKeyDetails.namedCurve,'prime256v1');
  return {lat,lng,hours};
}

async function seed(env=process.env) {
  const {lat,lng,hours} = checkEnvironment(env);
  const pool = new Pool({connectionString:env.DATABASE_URL});
  try {
    const db = await pool.query('SELECT current_database() AS name, current_user AS role');
    assert.equal(db.rows[0].name,'attendigo_lunch_acceptance');
    assert.equal(db.rows[0].role,'acceptance');
    const existing = await pool.query("SELECT to_regclass('public.schools') AS present");
    if (existing.rows[0].present) {
      const foreign = await pool.query("SELECT 1 FROM schools WHERE school_code <> 'LUNCH_ACCEPTANCE' LIMIT 1");
      assert.equal(foreign.rowCount,0,'Non-acceptance school found: refusing to touch database');
    }
    await pool.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF; END $$;");
    await runMigrations(pool);
    const previous = await pool.query("SELECT school_id FROM schools WHERE school_code='LUNCH_ACCEPTANCE'");
    if (previous.rowCount) {
      // Never silently reset attendance. The operator must use a fresh dedicated
      // acceptance volume for a new day, password, location or schedule.
      console.log('Existing synthetic acceptance school retained. No records reset.');
      return;
    }
    const pass = await hashPassword(env.ACCEPTANCE_TEST_PASSWORD);
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const schoolId=(await client.query("INSERT INTO schools(school_code,school_name,brand_color) VALUES('LUNCH_ACCEPTANCE','TEST ONLY - Lunch QR Acceptance','#0f5f7a') RETURNING school_id")).rows[0].school_id;
      const deptId=(await client.query("INSERT INTO school_departments(school_id,department_code,department_name,active) VALUES($1,'TEST','Synthetic Department',TRUE) RETURNING department_id",[schoolId])).rows[0].department_id;
      async function staff(role, username, name) {
        const r=await client.query("INSERT INTO school_users(school_id,department_id,username,display_name,password_hash,role,active,must_change_password,teacher_designations) VALUES($1,$2,$3,$4,$5,$6,TRUE,FALSE,CASE WHEN $6='TEACHER' THEN ARRAY['SUBJECT_TEACHER']::text[] ELSE ARRAY[]::text[] END) RETURNING user_id",[schoolId,deptId,username,name,pass,role]);
        return r.rows[0].user_id;
      }
      const principal=await staff('PRINCIPAL','test_principal','Synthetic Principal');
      const admin=await staff('SCHOOL_ADMIN','test_admin','Synthetic Admin');
      const head=await staff('DEPARTMENT_HEAD','test_head','Synthetic Department Head');
      const presenter=await staff('TEACHER','test_presenter','Synthetic Presenter');
      await staff('TEACHER','test_scanner','Synthetic Scanner');
      await client.query("INSERT INTO staff_form48_school_defaults(school_id,workdays,regular_hours,saturday_hours,updated_by_user_id) VALUES($1,ARRAY[0,1,2,3,4,5,6],$2::jsonb,$2::jsonb,$3)",[schoolId,JSON.stringify(hours),admin]);
      const campus=(await client.query("INSERT INTO staff_lunch_campuses(school_id,name,latitude,longitude,radius_meters,evidence_reference,authorized_by,active) VALUES($1,'Synthetic Test Campus',$2,$3,500,'Acceptance-only operator-approved test point',$4,TRUE) RETURNING campus_id",[schoolId,lat,lng,principal])).rows[0].campus_id;
      await client.query("INSERT INTO school_settings(school_id,setting_key,setting_value) VALUES($1,$2,$3::jsonb)",[schoolId,'staff_lunch_geo_'+deptId,JSON.stringify({latitude:lat,longitude:lng,radiusMeters:120,campusId:campus,approvedAt:new Date().toISOString()})]);
      await client.query("INSERT INTO school_settings(school_id,setting_key,setting_value) VALUES($1,$2,$3::jsonb)",[schoolId,'staff_lunch_config_'+deptId,JSON.stringify({enabled:true,windows:null})]);
      for(const slot of ['AM_OUT','PM_IN']) await client.query("INSERT INTO staff_lunch_presenter_assignments(school_id,presenter_user_id,school_date,dtr_slot,assigned_by_user_id,department_id) VALUES($1,$2,$3::date,$4,$5,$6)",[schoolId,presenter,manilaDate(),slot,head,deptId]);
      await client.query('COMMIT');
      console.log('Synthetic Lunch QR school created. Test accounts configured; credentials not logged.');
    } catch (error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
    finally { client.release(); }
  } finally { await pool.end(); }
}
if (require.main===module) seed().then(()=>{
  if (process.argv.includes('--seed-only')) return;
  require('../server');
}).catch(error=>{console.error('[Acceptance] Startup refused or failed: '+(error.code||error.name||'UNKNOWN'));process.exitCode=1;});
module.exports={checkEnvironment,seed};
