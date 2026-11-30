'use strict';
require('dotenv').config();
const { Pool } = require('pg');
const { resolveMigrationPoolOptions } = require('./scripts/db-migrate');
const { rollbackTransaction } = require('./auth-security');

async function createSchool({ pool, schoolCode, schoolName }) {
  schoolCode = typeof schoolCode === 'string' ? schoolCode.trim() : '';
  schoolName = typeof schoolName === 'string' ? schoolName.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/.test(schoolCode) || schoolName.length < 2 || schoolName.length > 200) {
    throw new Error('Usage: node create-school.js SCHOOL-CODE "School Name"');
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO schools(school_code, school_name)
       VALUES($1,$2) RETURNING school_id, school_code, school_name`,
      [schoolCode, schoolName]
    );
    const school = result.rows[0];
    // Migration 013 seeds existing schools only. New schools need the same
    // department before their first staff account can be provisioned.
    await client.query(
      `INSERT INTO school_departments(school_id,department_code,department_name,description)
       VALUES($1,'UNASSIGNED','Unassigned','Default department pending school assignment.')`,
      [school.school_id]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id,actor_type,action,entity_type,entity_id,details)
       VALUES($1,'SYSTEM','CLI_SCHOOL_CREATED','SCHOOL',$2,'{}'::jsonb)`,
      [school.school_id, school.school_id]
    );
    await client.query('COMMIT');
    return school;
  } catch (error) {
    client = await rollbackTransaction(client);
    if (error.code === '23505') throw new Error('That school code is already registered. Use a different school code.');
    throw error;
  } finally { client?.release(); }
}

async function main() {
  const [schoolCode, ...schoolNameParts] = process.argv.slice(2);
  const pool = new Pool(await resolveMigrationPoolOptions());
  try {
    const school = await createSchool({ pool, schoolCode, schoolName: schoolNameParts.join(' ') });
    console.log('School created successfully:');
    console.log(`School ID: ${school.school_id}`);
    console.log(`School Code: ${school.school_code}`);
    console.log(`School Name: ${school.school_name}`);
    console.log(`Next: node create-account.js school ${school.school_code} SCHOOL_ADMIN`);
  } finally { await pool.end(); }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { createSchool };
