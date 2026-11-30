'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createApplication } = require('../../server');
const { SF2_STORAGE, STUDENT_PHOTO_ROOT, TEACHER_PHOTO_ROOT } = require('../../storage-paths');
const { createOpaqueToken, hashToken, hashPassword } = require('../../auth-security');

async function schoolApiFixture(t, { max = 12 } = {}) {
  assert.ok(process.env.TEST_DATABASE_URL, 'A disposable TEST_DATABASE_URL is required.');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max, connectionTimeoutMillis: 1000 });
  const marker = crypto.randomUUID().replaceAll('-', '');
  const schoolA = crypto.randomUUID(), schoolB = crypto.randomUUID();
  const users = {}, tokens = {};
  const faults = { audit: false, outbox: false, commitResponse: false, onQuery: null };
  async function run(target, ...args) {
    if ((faults.audit && /^\s*INSERT INTO audit_logs/i.test(args[0])) ||
        (faults.outbox && /^\s*INSERT INTO sms_outbox/i.test(args[0]))) {
      throw Object.assign(new Error('Synthetic database write interruption'), { code: 'XX000' });
    }
    if (faults.onQuery) await faults.onQuery(args[0], args[1], target);
    const result = await target.query(...args);
    if (faults.commitResponse && /^\s*COMMIT\s*$/i.test(args[0])) {
      faults.commitResponse = false;
      throw Object.assign(new Error('Synthetic lost commit acknowledgement'), { code: '08006' });
    }
    return result;
  }
  const appPool = {
    query: (...args) => run(pool, ...args),
    connect: async () => {
      const client = await pool.connect();
      return { query: (...args) => run(client, ...args), release: error => client.release(error) };
    }
  };
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      const ids = [schoolA, schoolB];
      for (const table of ['sms_outbox', 'sf2_submissions', 'sf2_daily_overrides', 'teacher_gate_events', 'attendance_events', 'parent_student_links', 'audit_logs', 'teacher_period_substitutions', 'teacher_period_assignments', 'class_adviser_assignments']) {
        if (table === 'sms_outbox') await pool.query('DELETE FROM sms_outbox WHERE event_id IN (SELECT event_id FROM attendance_events WHERE school_id=ANY($1::uuid[]))', [ids]);
        else await pool.query(`DELETE FROM ${table} WHERE school_id=ANY($1::uuid[])`, [ids]);
      }
      await pool.query('DELETE FROM schools WHERE school_id=ANY($1::uuid[])', [ids]);
      for (const id of ids) for (const root of [SF2_STORAGE, STUDENT_PHOTO_ROOT, TEACHER_PHOTO_ROOT]) {
        await fs.rm(path.join(root, id), { recursive: true, force: true });
      }
    } finally { await pool.end(); }
  });
  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3),($4,$5,$6)',
    [schoolA, `API-${marker}-A`, 'Synthetic API School A', schoolB, `API-${marker}-B`, 'Synthetic API School B']);
  const passwordHash = await hashPassword('Synthetic Fixture Password 123!');
  const definitions = [
    ['admin', schoolA, 'SCHOOL_ADMIN', []], ['otherAdmin', schoolA, 'SCHOOL_ADMIN', []],
    ['foreignAdmin', schoolB, 'SCHOOL_ADMIN', []], ['gate', schoolA, 'GATE_KEEPER', []],
    ['otherGate', schoolA, 'GATE_KEEPER', []], ['department', schoolA, 'DEPARTMENT_HEAD', []],
    ['parent', schoolA, 'PARENT', []], ['teacher', schoolA, 'TEACHER', ['SUBJECT_TEACHER', 'CLASS_ADVISER']],
    ['unassignedTeacher', schoolA, 'TEACHER', ['SUBJECT_TEACHER']],
    ['adviserOnly', schoolA, 'TEACHER', ['CLASS_ADVISER']],
    ['foreignTeacher', schoolB, 'TEACHER', ['SUBJECT_TEACHER', 'CLASS_ADVISER']]
  ];
  for (const [name, school, role, designations] of definitions) {
    const user = crypto.randomUUID(), token = createOpaqueToken();
    await pool.query(`INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role,teacher_designations,teacher_photo_path,teacher_qr_token)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $6='TEACHER' THEN gen_random_uuid() ELSE NULL END)`,
    [user, school, name, `Synthetic ${name}`, passwordHash, role, designations, role === 'TEACHER' ? `${school}/synthetic-teacher.jpg` : null]);
    await pool.query("INSERT INTO user_sessions(token_hash,principal_type,school_id,school_user_id,expires_at) VALUES($1,'SCHOOL',$2,$3,NOW()+INTERVAL '1 hour')", [hashToken(token), school, user]);
    users[name] = user; tokens[name] = token;
  }

  let nextStudent = 0;
  async function addStudent({ school = schoolA, section = 'A', grade = 'Grade 7', sex = 'MALE', name = 'Synthetic Learner', photo = true } = {}) {
    const id = `API-${marker}-${++nextStudent}`;
    await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile,sex,photo_path)
      VALUES($1,$2,$3,$4,$5,'09123456789',$6,$7)`, [school, id, name, grade, section, sex, photo ? `${school}/synthetic-student.jpg` : null]);
    return id;
  }
  const students = {};
  for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) students[name] = await addStudent({ name: `Synthetic ${name}` });
  students.otherSection = await addStudent({ section: 'B' });
  students.foreign = await addStudent({ school: schoolB });
  students.noPhoto = await addStudent({ photo: false });
  async function addPeriod({ school = schoolA, section = 'A', start = '07:30:00', end = '08:30:00', grace = 5, teacher } = {}) {
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO class_periods(period_id,school_id,period_name,grade_level,section,subject_name,start_time,end_time,grace_minutes)
      VALUES($1,$2,'Synthetic period','Grade 7',$3,'Synthetic subject',$4,$5,$6)`, [id, school, section, start, end, grace]);
    if (teacher) await pool.query('INSERT INTO teacher_period_assignments(school_id,teacher_user_id,period_id) VALUES($1,$2,$3)', [school, teacher, id]);
    return id;
  }
  const periods = {
    assigned: await addPeriod({ teacher: users.teacher }),
    otherSection: await addPeriod({ section: 'B' }),
    foreign: await addPeriod({ school: schoolB, teacher: users.foreignTeacher })
  };
  await pool.query("INSERT INTO class_adviser_assignments(school_id,grade_level,section,adviser_user_id,assigned_by) VALUES($1,'Grade 7','A',$2,$3)", [schoolA, users.teacher, users.admin]);
  const device = `API-DEVICE-${marker}`;
  tokens.device = createOpaqueToken();
  await pool.query("INSERT INTO attendance_devices(device_id,school_id,device_name,entrance_name) VALUES($1,$2,'Synthetic gate device','Synthetic gate')", [device, schoolA]);
  await pool.query("INSERT INTO device_api_credentials(school_id,device_id,device_name,token_hash) VALUES($1,$2,'Synthetic gate device',$3)", [schoolA, device, hashToken(tokens.device)]);
  await pool.query("INSERT INTO school_settings(school_id,setting_key,setting_value) VALUES($1,'school_start_time',$2::jsonb)", [schoolA, JSON.stringify({ time: '07:30', graceMinutes: 5 })]);

  const app = createApplication({ pool: appPool });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { method = 'GET', token = tokens.admin, body, bytes, contentType = 'application/octet-stream' } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(bytes !== undefined ? { 'Content-Type': contentType } : body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(bytes !== undefined ? { body: bytes } : body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000)
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    const responseContentType = res.headers.get('content-type') || '';
    return { status: res.status, body: responseContentType.includes('application/json') && buffer.length ? JSON.parse(buffer.toString()) : null, buffer, headers: res.headers };
  }
  function event(overrides = {}) {
    return {
      eventId: crypto.randomUUID(), studentId: students.one, attendanceScope: 'SCHOOL',
      eventType: 'TIME_IN', occurredAt: '2026-01-05T07:35:00+08:00', schoolDate: '2026-01-05',
      metadata: { photoVerified: true }, ...overrides
    };
  }
  const sync = (events, token = tokens.admin) => request('/api/sync/events', { method: 'POST', token, body: { events } });
  return { pool, appPool, app, base, request, sync, event, users, tokens, students, periods, schoolA, schoolB, device, faults, addStudent, addPeriod };
}

module.exports = { schoolApiFixture };
