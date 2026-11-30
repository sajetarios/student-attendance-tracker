'use strict';
require('dotenv').config();
const { createPool } = require('./db');
const readline = require('readline');
const { hashPassword, rollbackTransaction } = require('./auth-security');

let rl;

function ask(question) {
  return new Promise(resolve => rl.question(question, answer => resolve(answer.trim())));
}

function askHidden(question) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      return reject(new Error('Run this command in an interactive PowerShell or Command Prompt window.'));
    }
    process.stdout.write(question);
    let answer = '';
    const finish = () => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
      resolve(answer);
    };
    const onData = chunk => {
      for (const ch of String(chunk)) {
        if (ch === '\u0003') {
          input.removeListener('data', onData);
          input.setRawMode(false);
          process.stdout.write('\nCancelled.\n');
          process.exit(130);
        } else if (ch === '\r' || ch === '\n') {
          finish();
          return;
        } else if (ch === '\u0008' || ch === '\u007f') {
          if (answer.length) {
            answer = answer.slice(0, -1);
            process.stdout.write('\b \b');
          }
        } else if (ch >= ' ') {
          answer += ch;
          process.stdout.write('*');
        }
      }
    };
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    input.on('data', onData);
  });
}

async function createAccount({ pool, kind, schoolCode, role, username, displayName, password }) {
  if (!['platform', 'school'].includes(kind)) throw new Error('Account kind must be platform or school.');
  username = typeof username === 'string' ? username.trim() : '';
  displayName = typeof displayName === 'string' ? displayName.trim() : '';
  if (!username || username.length > 80 || !displayName || displayName.length > 160) throw new Error('Username (up to 80 characters) and display name (up to 160) are required.');
  schoolCode = typeof schoolCode === 'string' ? schoolCode.trim() : '';
  if (kind === 'school' && (!schoolCode || schoolCode.length > 80 || !['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'GATE_KEEPER', 'TEACHER'].includes(role))) {
    throw new Error('An active school code and a valid school role are required.');
  }
  const passwordHash = await hashPassword(password);
  let client = await pool.connect();
  try {
    await client.query('BEGIN');
    let schoolId = null;
    let schoolName = null;
    if (kind === 'platform') {
      // Keep the initial-account decision and insert under one transaction lock.
      // Two administrators running setup simultaneously cannot both bootstrap.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['attendigo:initial-platform-account']);
      const existing = await client.query('SELECT 1 FROM platform_users LIMIT 1');
      if (existing.rowCount) throw new Error('A platform account already exists. Use an authorized admin workflow for additional accounts.');
    } else {
      const school = await client.query('SELECT school_id,school_name FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE FOR SHARE', [schoolCode]);
      if (!school.rowCount) throw new Error('Active school code not found in this database.');
      schoolId = school.rows[0].school_id;
      schoolName = school.rows[0].school_name;
    }
    const result = kind === 'platform'
      ? await client.query('INSERT INTO platform_users(username,display_name,password_hash) VALUES($1,$2,$3) RETURNING user_id', [username, displayName, passwordHash])
      : await client.query(`INSERT INTO school_users(school_id,username,display_name,password_hash,role,teacher_designations)
          VALUES($1,$2,$3,$4,$5,$6) RETURNING user_id`, [schoolId, username, displayName, passwordHash, role, role === 'TEACHER' ? ['SUBJECT_TEACHER'] : []]);
    const userId = result.rows[0].user_id;
    await client.query(`INSERT INTO audit_logs(school_id,actor_type,action,entity_type,entity_id,details)
      VALUES($1,'SYSTEM','CLI_ACCOUNT_CREATED',$2,$3,$4::jsonb)`,
    [schoolId, kind === 'platform' ? 'PLATFORM_USER' : 'SCHOOL_USER', userId, JSON.stringify({ role: kind === 'platform' ? 'SUPER_ADMIN' : role })]);
    await client.query('COMMIT');
    return { userId, schoolId, schoolName };
  } catch (error) {
    client = await rollbackTransaction(client);
    throw error;
  } finally { client?.release(); }
}

async function main() {
  const pool = createPool();
  rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
  const [kind, schoolCode, roleArg] = process.argv.slice(2);
  if (!['platform', 'school'].includes(kind)) {
    throw new Error(
      'Usage:\n  node create-account.js platform\n  node create-account.js school LEGACY-SCHOOL SCHOOL_ADMIN\n  node create-account.js school LEGACY-SCHOOL DEPARTMENT_HEAD\n  node create-account.js school LEGACY-SCHOOL GATE_KEEPER\n  node create-account.js school LEGACY-SCHOOL TEACHER'
    );
  }
  let role = null;
  if (kind === 'school') {
    if (!schoolCode || !['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'GATE_KEEPER', 'TEACHER'].includes(roleArg)) {
      throw new Error('For school accounts, provide a school code and one of SCHOOL_ADMIN, DEPARTMENT_HEAD, GATE_KEEPER, or TEACHER.');
    }
    const school = await pool.query(
      'SELECT school_id, school_name FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE',
      [schoolCode]
    );
    if (!school.rowCount) throw new Error('Active school code not found in this database.');
    role = roleArg;
    console.log(`Creating ${role} account for ${school.rows[0].school_name} (${schoolCode}).`);
  } else {
    const existing = await pool.query('SELECT COUNT(*)::int AS count FROM platform_users');
    if (existing.rows[0].count > 0) {
      console.log('A platform account already exists. Additional platform accounts should be created through an authorized admin workflow.');
      process.exitCode = 2;
      return;
    }
    console.log('Creating the initial Super Administrator account.');
  }

  const username = await ask('Username: ');
  const displayName = await ask('Display name: ');
  if (!username || username.length > 80 || !displayName || displayName.length > 160) throw new Error('Username (up to 80 characters) and display name (up to 160) are required.');
  // Remove readline listeners before raw password input so terminal echo cannot reveal it.
  rl.close();
  const password = await askHidden('Password (minimum 12 characters; input hidden): ');
  const confirm = await askHidden('Confirm password: ');
  if (password !== confirm) throw new Error('Passwords do not match.');
  const account = await createAccount({ pool, kind, schoolCode, role, username, displayName, password });
  console.log(`Created ${kind === 'platform' ? 'Super Administrator' : role} account. User ID: ${account.userId}`);
  console.log('Keep the username and password private. The password is not stored in plain text.');
  } finally {
    rl.close();
    await pool.end();
  }
}

if (require.main === module) main().catch(err => {
  console.error('Account creation failed:', err.message);
  process.exitCode = 1;
});
module.exports = { createAccount };
