'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { deflateSync } = require('node:zlib');
const { schoolApiFixture } = require('./helpers/school-api-fixture');
const { verifyPassword } = require('../auth-security');
const { STUDENT_PHOTO_ROOT, TEACHER_PHOTO_ROOT } = require('../storage-paths');

function png(red, green, blue) {
  function chunk(type, data) {
    const payload = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of payload) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, payload, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, red, green, blue, 255]))), chunk('IEND', Buffer.alloc(0))
  ]);
}

test('administrative changes and private photos preserve data across failed writes', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for database verification'
}, async t => {
  const f = await schoolApiFixture(t);
  const { pool, request, faults, tokens, users, students } = f;
  const password = 'Synthetic New Account Password 456!';
  const newStudent = `ADMIN-${crypto.randomUUID()}`;
  const studentBody = {
    studentId: newStudent, fullName: 'New Synthetic Learner', gradeLevel: 'Grade 7', section: 'A',
    parentName: 'Synthetic Guardian', parentMobile: '09123456789', lrn: null, schoolId: f.schoolB
  };
  const red = png(255, 0, 0), blue = png(0, 0, 255), green = png(0, 255, 0);
  const upload = (studentId, bytes, token = tokens.admin, contentType = 'image/png') => request(`/api/students/${studentId}/photo`, { method: 'PUT', token, bytes, contentType });
  const storedStudent = async id => (await pool.query('SELECT * FROM students WHERE school_id=$1 AND student_id=$2', [f.schoolA, id])).rows[0];

  await t.test('settings and their audit either both commit or leave previous configuration intact', async () => {
    const before = (await request('/api/settings')).body;
    const body = { schoolStartTime: '08:00', schoolGraceMinutes: 10, officialSchoolId: '654321', schoolYear: '2026-2027' };
    faults.audit = true;
    try { assert.equal((await request('/api/settings', { method: 'PUT', body })).status, 500); }
    finally { faults.audit = false; }
    assert.deepEqual((await request('/api/settings')).body, before);
    assert.equal((await request('/api/settings', { method: 'PUT', body, token: tokens.teacher })).status, 403);
    assert.equal((await request('/api/settings', { method: 'PUT', body })).status, 200);
    assert.equal((await request('/api/settings')).body.officialSchoolId, '654321');
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND action='SCHOOL_SETTINGS_UPDATE'", [f.schoolA])).rows[0].n, 1);
  });

  await t.test('school account creation is administrator-only, tenant-bound, hashed, and atomic with audit', async () => {
    const body = { username: 'new-gate', displayName: 'New Synthetic Gate Keeper', password, role: 'GATE_KEEPER', schoolId: f.schoolB };
    assert.equal((await request('/api/school-users', { method: 'POST', token: tokens.teacher, body })).status, 403);
    assert.equal((await request('/api/school-users', { method: 'POST', body: { ...body, role: 'SUPER_ADMIN' } })).status, 400);
    faults.audit = true;
    try { assert.equal((await request('/api/school-users', { method: 'POST', body })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query("SELECT 1 FROM school_users WHERE school_id=$1 AND username='new-gate'", [f.schoolA])).rowCount, 0);
    const created = await request('/api/school-users', { method: 'POST', body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const account = (await pool.query('SELECT school_id,password_hash FROM school_users WHERE user_id=$1', [created.body.user.userId])).rows[0];
    assert.equal(account.school_id, f.schoolA);
    assert.equal(await verifyPassword(password, account.password_hash), true);
    assert.equal((await request('/api/school-users', { method: 'POST', body: { ...body, username: 'NEW-GATE' } })).status, 409);
  });

  await t.test('teacher designation and adviser assignment mutations roll back when audit storage fails', async () => {
    const designation = `/api/teachers/${users.unassignedTeacher}/designations`;
    faults.audit = true;
    try {
      assert.equal((await request(designation, { method: 'PATCH', body: { teacherDesignations: ['SUBJECT_TEACHER', 'CLASS_ADVISER'] } })).status, 500);
    } finally { faults.audit = false; }
    assert.deepEqual((await pool.query('SELECT teacher_designations FROM school_users WHERE user_id=$1', [users.unassignedTeacher])).rows[0].teacher_designations, ['SUBJECT_TEACHER']);
    const body = { adviserUserId: users.adviserOnly, gradeLevel: 'Grade 7', section: 'C' };
    faults.audit = true;
    try { assert.equal((await request('/api/class-adviser-assignments', { method: 'POST', body })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query("SELECT 1 FROM class_adviser_assignments WHERE school_id=$1 AND section='C'", [f.schoolA])).rowCount, 0);
    const assignment = await request('/api/class-adviser-assignments', { method: 'POST', body });
    assert.equal(assignment.status, 201);
    const id = assignment.body.assignment.assignmentId;
    faults.audit = true;
    try { assert.equal((await request(`/api/class-adviser-assignments/${id}`, { method: 'DELETE' })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT 1 FROM class_adviser_assignments WHERE assignment_id=$1', [id])).rowCount, 1);
    assert.equal((await request(`/api/class-adviser-assignments/${id}`, { method: 'DELETE' })).status, 200);
  });

  await t.test('registration never overwrites an existing learner, QR token, or tenant through duplicate requests', async () => {
    faults.audit = true;
    try { assert.equal((await request('/api/students', { method: 'POST', body: studentBody })).status, 500); }
    finally { faults.audit = false; }
    assert.equal(await storedStudent(newStudent), undefined);
    const created = await request('/api/students', { method: 'POST', body: studentBody });
    assert.equal(created.status, 201);
    const before = await storedStudent(newStudent);
    assert.equal(before.school_id, f.schoolA);
    const duplicate = await request('/api/students', { method: 'POST', body: { ...studentBody, fullName: 'Incorrect Replacement', section: 'B' } });
    assert.equal(duplicate.status, 409);
    const after = await storedStudent(newStudent);
    assert.equal(after.full_name, before.full_name);
    assert.equal(after.section, 'A');
    assert.equal(after.qr_token, before.qr_token);
    assert.equal((await request('/api/students', { method: 'POST', token: tokens.teacher, body: { ...studentBody, studentId: crypto.randomUUID(), section: 'B' } })).status, 403);
    assert.equal((await request('/api/students', { method: 'POST', token: tokens.unassignedTeacher, body: { ...studentBody, studentId: crypto.randomUUID() } })).status, 403);
    faults.audit = true;
    try { assert.equal((await request(`/api/students/${newStudent}`, { method: 'PATCH', body: { ...studentBody, fullName: 'Failed Change' } })).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await storedStudent(newStudent)).full_name, before.full_name);
    assert.equal((await request(`/api/students/${newStudent}`, { method: 'PATCH', body: { ...studentBody, fullName: 'Approved Change' } })).status, 200);
    assert.equal((await storedStudent(newStudent)).qr_token, before.qr_token);
  });

  await t.test('private photo upload/retrieval respects roles, school, section, MIME, and request size', async () => {
    assert.equal((await upload(students.one, red, tokens.parent)).status, 403);
    assert.equal((await upload(students.one, red, tokens.unassignedTeacher)).status, 403);
    assert.equal((await upload(students.otherSection, red, tokens.teacher)).status, 404);
    assert.equal((await upload(students.foreign, red)).status, 404);
    assert.equal((await upload(students.one, red, tokens.admin, 'image/jpeg')).status, 415);
    assert.equal((await upload(students.one, Buffer.from('not an image'))).status, 415);
    assert.equal((await upload(students.one, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    const saved = await upload(students.one, red, tokens.teacher);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const stored = await storedStudent(students.one);
    assert.ok(stored.photo_path.startsWith(`${f.schoolA}/`));
    assert.deepEqual(await fs.readFile(path.join(STUDENT_PHOTO_ROOT, stored.photo_path)), red);
    const stat = await fs.stat(path.join(STUDENT_PHOTO_ROOT, stored.photo_path));
    assert.equal(stat.mode & 0o077, 0, 'saved private photo must not be world/group readable');
    for (const token of [tokens.admin, tokens.teacher, tokens.device]) {
      const image = await request(`/api/students/${students.one}/photo`, { token });
      assert.equal(image.status, 200);
      assert.deepEqual(image.buffer, red);
    }
    assert.equal((await request(`/api/students/${students.one}/photo`, { token: tokens.foreignAdmin })).status, 404);
    assert.equal((await request(`/api/students/${students.one}/photo`, { token: tokens.unassignedTeacher })).status, 404);
  });

  await t.test('photo audit failure preserves the old path and bytes and removes the uncommitted file', async () => {
    const before = await storedStudent(students.one);
    const directory = path.join(STUDENT_PHOTO_ROOT, f.schoolA);
    const names = (await fs.readdir(directory)).sort();
    faults.audit = true;
    try { assert.equal((await upload(students.one, blue)).status, 500); }
    finally { faults.audit = false; }
    assert.equal((await storedStudent(students.one)).photo_path, before.photo_path);
    assert.deepEqual(await fs.readFile(path.join(STUDENT_PHOTO_ROOT, before.photo_path)), red);
    assert.deepEqual((await fs.readdir(directory)).sort(), names);
  });

  await t.test('insufficient storage leaves the prior photo and database reference intact', async disk => {
    const before = await storedStudent(students.one);
    const open = fs.open.bind(fs);
    const mocked = disk.mock.method(fs, 'open', async (filename, ...args) => {
      if (String(filename).startsWith(path.join(STUDENT_PHOTO_ROOT, f.schoolA) + path.sep) && String(filename).endsWith('.png')) {
        throw Object.assign(new Error('Synthetic disk full'), { code: 'ENOSPC' });
      }
      return open(filename, ...args);
    });
    try { assert.equal((await upload(students.one, blue)).status, 500); }
    finally { mocked.mock.restore(); }
    assert.equal((await storedStudent(students.one)).photo_path, before.photo_path);
    assert.deepEqual((await request(`/api/students/${students.one}/photo`)).buffer, red);
  });

  await t.test('concurrent photo replacements leave one usable final file rather than deleting the winner', async () => {
    const results = await Promise.all([upload(students.one, blue), upload(students.one, green)]);
    assert.deepEqual(results.map(result => result.status), [200, 200]);
    const current = await storedStudent(students.one);
    const bytes = await fs.readFile(path.join(STUDENT_PHOTO_ROOT, current.photo_path));
    assert.ok(bytes.equals(blue) || bytes.equals(green));
    assert.deepEqual(await fs.readdir(path.join(STUDENT_PHOTO_ROOT, f.schoolA)), [path.basename(current.photo_path)]);
    assert.deepEqual((await request(`/api/students/${students.one}/photo`)).buffer, bytes);
  });

  await t.test('a lost commit acknowledgement never deletes a newly committed photo', async () => {
    const before = await storedStudent(students.one);
    faults.commitResponse = true;
    const result = await upload(students.one, red);
    assert.equal(result.status, 500, 'the response must not claim success after losing commit acknowledgement');
    const after = await storedStudent(students.one);
    assert.notEqual(after.photo_path, before.photo_path);
    assert.deepEqual(await fs.readFile(path.join(STUDENT_PHOTO_ROOT, after.photo_path)), red);
    assert.deepEqual((await request(`/api/students/${students.one}/photo`)).buffer, red);
    assert.equal((await fs.stat(path.join(STUDENT_PHOTO_ROOT, before.photo_path))).isFile(), true, 'uncertain commit keeps recoverable previous bytes');
  });

  await t.test('teacher photo failure preserves prior bytes and successful upload is available to authorized gate staff', async () => {
    const url = `/api/teachers/${users.teacher}/photo`;
    assert.equal((await request(url, { method: 'PUT', bytes: red, contentType: 'image/png', token: tokens.teacher })).status, 403);
    assert.equal((await request(url, { method: 'PUT', bytes: red, contentType: 'image/png' })).status, 200);
    const before = (await pool.query('SELECT teacher_photo_path,teacher_qr_token FROM school_users WHERE user_id=$1', [users.teacher])).rows[0];
    faults.audit = true;
    try { assert.equal((await request(url, { method: 'PUT', bytes: blue, contentType: 'image/png' })).status, 500); }
    finally { faults.audit = false; }
    const after = (await pool.query('SELECT teacher_photo_path FROM school_users WHERE user_id=$1', [users.teacher])).rows[0];
    assert.equal(after.teacher_photo_path, before.teacher_photo_path);
    assert.deepEqual(await fs.readFile(path.join(TEACHER_PHOTO_ROOT, after.teacher_photo_path)), red);
    const photo = await request(`/api/gate/teacher/photo/${before.teacher_qr_token}`, { token: tokens.gate });
    assert.equal(photo.status, 200);
    assert.deepEqual(photo.buffer, red);
  });
});
