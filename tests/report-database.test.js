'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { SF2_STORAGE } = require('../storage-paths');
const { schoolApiFixture } = require('./helpers/school-api-fixture');

const weekdays = [1, 2, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16, 19, 20, 21, 22, 23, 26, 27, 28, 29, 30]
  .map(day => `2026-01-${String(day).padStart(2, '0')}`);
const query = (section, mode = 'OFFICIAL') => new URLSearchParams({ month: '2026-01', gradeLevel: 'Grade 7', section, mode }).toString();

async function fillAbsences(f, studentIds, dates, except = null) {
  await f.pool.query(`INSERT INTO sf2_daily_overrides(school_id,student_id,school_date,status,absence_type,recorded_by_user_id)
    SELECT $1,learner.student_id,day.school_date,'ABSENT','UNEXCUSED',$4
    FROM unnest($2::text[]) AS learner(student_id) CROSS JOIN unnest($3::date[]) AS day(school_date)
    WHERE NOT (learner.student_id=COALESCE($5,'') AND day.school_date=COALESCE($6::date,'0001-01-01'::date))
    ON CONFLICT(school_id,student_id,school_date) DO NOTHING`,
  [f.schoolA, studentIds, dates, f.users.teacher, except?.studentId || null, except?.date || null]);
}

test('calendar, absence review, and generated SF2 reports use real school data and preserve atomicity', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for database verification'
}, async t => {
  const f = await schoolApiFixture(t);
  const { request, tokens, users, pool, faults, sync, event } = f;
  const section = 'REPORT';
  const boy = await f.addStudent({ section, sex: 'MALE', name: 'Report Boy' });
  const girl = await f.addStudent({ section, sex: 'FEMALE', name: 'Report Girl' });
  const reportPeriod = await f.addPeriod({ section, teacher: users.teacher });
  await pool.query("INSERT INTO class_adviser_assignments(school_id,grade_level,section,adviser_user_id,assigned_by) VALUES($1,'Grade 7',$2,$3,$4)", [f.schoolA, section, users.teacher, users.admin]);
  let reportDates;
  const calendar = (date, isInstructional, token = tokens.admin) => request(`/api/calendar/${date}`, {
    method: 'PUT', token, body: { title: isInstructional ? 'Synthetic makeup class' : 'Synthetic holiday', isInstructional }
  });

  await t.test('calendar changes require administrators and affect only the authenticated school', async () => {
    const initial = await request('/api/calendar?month=2026-01');
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.body.instructionalDates, weekdays);
    assert.equal((await calendar('2026-01-01', false, tokens.teacher)).status, 403);
    assert.equal((await calendar('2026-01-01', false, tokens.department)).status, 403);
    assert.equal((await calendar('2026-02-30', false)).status, 400);
    assert.equal((await request('/api/calendar?month=2026-13')).status, 400);
    assert.equal((await calendar('2026-01-01', false)).status, 200);
    assert.equal((await calendar('2026-01-03', true)).status, 200);
    const updated = await request('/api/calendar?month=2026-01', { token: tokens.teacher });
    reportDates = weekdays.filter(day => day !== '2026-01-01').concat('2026-01-03').sort();
    assert.deepEqual(updated.body.instructionalDates, reportDates);
    assert.equal(updated.body.days.length, 2);
    assert.equal((await request('/api/calendar?month=2026-01', { token: tokens.department })).status, 200);
    for (const token of [tokens.gate, tokens.parent, tokens.device]) {
      assert.ok([401, 403].includes((await request('/api/calendar?month=2026-01', { token })).status));
    }
    const foreign = await request('/api/calendar?month=2026-01', { token: tokens.foreignAdmin });
    assert.deepEqual(foreign.body.days, []);
    assert.deepEqual(foreign.body.instructionalDates, weekdays);
  });

  await t.test('official missing attendance stays pending; personal missing records do not become absences', async () => {
    const official = await request(`/api/sf2/preview?${query(section)}`);
    assert.equal(official.status, 200);
    assert.deepEqual(official.body.dates, reportDates);
    assert.equal(official.body.summary.pending, reportDates.length * 2);
    assert.equal(official.body.summary.absent, 0);
    const personal = await request(`/api/sf2/preview?${query(section, 'PERSONAL')}`, { token: tokens.teacher });
    assert.equal(personal.status, 200);
    assert.equal(personal.body.summary.noRecord, reportDates.length * 2);
    assert.equal(personal.body.summary.absent, 0);
    assert.equal((await request(`/api/sf2/export?${query(section)}`)).status, 409);
    assert.equal((await request(`/api/sf2/preview?${query(section)}`, { token: tokens.unassignedTeacher })).status, 403);
    assert.equal((await request(`/api/sf2/export?${query(section)}`, { token: tokens.department })).status, 403);
    const foreign = await request(`/api/sf2/preview?${query(section)}`, { token: tokens.foreignAdmin });
    assert.deepEqual(foreign.body.students, []);
  });

  await t.test('only the assigned adviser confirms absences and a check-in cannot coexist with that confirmation', async () => {
    const body = { studentId: f.students.one, date: '2026-02-02', absenceType: 'EXCUSED', note: 'Synthetic reviewed absence' };
    const absence = (method = 'PUT', token = tokens.teacher) => request('/api/sf2/absence', { method, token, body });
    assert.equal((await absence('PUT', tokens.admin)).status, 403);
    assert.equal((await absence('PUT', tokens.unassignedTeacher)).status, 403);
    assert.equal((await absence()).status, 200);
    const punch = event({ studentId: f.students.one, attendanceScope: 'CLASS', periodId: f.periods.assigned, schoolDate: body.date, occurredAt: `${body.date}T07:35:00+08:00` });
    const blocked = await sync([punch], tokens.teacher);
    assert.equal(blocked.body.results[0].status, 'REJECTED');
    assert.match(blocked.body.results[0].reason, /confirmed absence/i);
    assert.equal((await absence('DELETE')).status, 200);
    assert.equal((await sync([punch], tokens.teacher)).body.results[0].status, 'ACCEPTED');
    assert.equal((await absence()).status, 409);
    const weekend = await request('/api/sf2/absence', { method: 'PUT', token: tokens.teacher, body: { ...body, studentId: f.students.two, date: '2026-02-07' } });
    assert.equal(weekend.status, 409);
    const foreign = await request('/api/sf2/absence', { method: 'PUT', token: tokens.teacher, body: { ...body, studentId: f.students.foreign } });
    assert.equal(foreign.status, 404);
  });

  await t.test('concurrent absence confirmation and class check-in commit exactly one outcome', async () => {
    const date = '2026-02-03', student = f.students.two;
    const punch = event({ studentId: student, attendanceScope: 'CLASS', periodId: f.periods.assigned, schoolDate: date, occurredAt: `${date}T07:35:00+08:00` });
    const [recorded, absence] = await Promise.all([
      sync([punch], tokens.teacher),
      request('/api/sf2/absence', { method: 'PUT', token: tokens.teacher, body: { studentId: student, date, absenceType: 'UNEXCUSED' } })
    ]);
    assert.equal(recorded.status, 200);
    assert.ok([200, 409].includes(absence.status), JSON.stringify(absence.body));
    const count = await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM attendance_events WHERE school_id=$1 AND student_id=$2 AND school_date=$3 AND attendance_scope='CLASS' AND event_type='TIME_IN' AND sync_status='ACCEPTED') AS present,
      (SELECT COUNT(*)::int FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2 AND school_date=$3) AS absent`, [f.schoolA, student, date]);
    assert.equal(count.rows[0].present + count.rows[0].absent, 1);
    assert.equal(recorded.body.results[0].status === 'ACCEPTED', count.rows[0].present === 1);
  });

  await t.test('absence review and SF2 submission work with a single database connection', async single => {
    const limited = await schoolApiFixture(single, { max: 1 });
    const absent = await limited.request('/api/sf2/absence', { method: 'PUT', token: limited.tokens.teacher, body: { studentId: limited.students.one, date: '2026-02-04', absenceType: 'UNEXCUSED' } });
    assert.equal(absent.status, 200, JSON.stringify(absent.body));
    const pupils = (await limited.pool.query("SELECT student_id FROM students WHERE school_id=$1 AND section='A'", [limited.schoolA])).rows.map(row => row.student_id);
    await fillAbsences(limited, pupils, weekdays);
    assert.equal((await limited.request('/api/settings', { method: 'PUT', body: { schoolStartTime: '07:30', schoolGraceMinutes: 5, officialSchoolId: '123456', schoolYear: '2025-2026' } })).status, 200);
    const submitted = await limited.request('/api/sf2/submissions', { method: 'POST', token: limited.tokens.teacher, body: { month: '2026-01', gradeLevel: 'Grade 7', section: 'A' } });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  });

  await t.test('official report configuration is required and school-year validation preserves existing settings', async () => {
    const classPunch = event({ studentId: boy, attendanceScope: 'CLASS', periodId: reportPeriod, schoolDate: '2026-01-02', occurredAt: '2026-01-02T07:35:00+08:00' });
    assert.equal((await sync([classPunch], tokens.teacher)).body.results[0].status, 'ACCEPTED');
    await fillAbsences(f, [boy, girl], reportDates, { studentId: boy, date: '2026-01-02' });
    const gatePunches = ['2026-01-01', '2026-01-02'].map(date => event({ studentId: boy, schoolDate: date, occurredAt: `${date}T07:35:01+08:00` }));
    assert.deepEqual((await sync(gatePunches)).body.results.map(row => row.status), ['ACCEPTED', 'ACCEPTED']);
    const unconfigured = await request(`/api/sf2/export?${query(section)}`);
    assert.equal(unconfigured.status, 409);
    assert.match(unconfigured.body.error, /school ID|school year/i);
    const invalid = await request('/api/settings', { method: 'PUT', body: { schoolStartTime: '07:30', officialSchoolId: '123456', schoolYear: '2025-2027' } });
    assert.equal(invalid.status, 400);
    const saved = await request('/api/settings', { method: 'PUT', body: { schoolStartTime: '07:30', schoolGraceMinutes: 5, officialSchoolId: '123456', schoolYear: '2025-2026' } });
    assert.equal(saved.status, 200);
    const settings = await request('/api/settings');
    assert.equal(settings.body.officialSchoolId, '123456');
    assert.equal(settings.body.schoolYear, '2025-2026');
  });

  await t.test('actual exported XLSX contains school headers, makeup dates, learner marks, totals, and instructional-day tardiness', async () => {
    const report = await request(`/api/sf2/export?${query(section)}`);
    assert.equal(report.status, 200, JSON.stringify(report.body));
    assert.match(report.headers.get('content-type'), /spreadsheetml/);
    assert.equal(Number(report.headers.get('content-length')), report.buffer.length);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(report.buffer);
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.name, 'School Form 2 (SF2)');
    assert.equal(sheet.getCell('C6').value, '123456');
    assert.equal(sheet.getCell('K6').value, '2025-2026');
    assert.equal(sheet.getCell('C8').value, 'Synthetic API School A');
    assert.equal(sheet.getCell('X6').value, 'JANUARY');
    assert.equal(sheet.getCell('AC8').value, section);
    assert.match(String(sheet.getCell('D10').value), /1st row for date/);
    assert.deepEqual(reportDates.map((_, index) => sheet.getCell(11, index + 4).value.toISOString().slice(0, 10)), reportDates);
    assert.equal(sheet.getCell('D12').value, 'F');
    assert.equal(sheet.getCell('E12').value, 'SA');
    assert.equal(sheet.getCell('B14').value, 'Report Boy');
    assert.equal(sheet.getCell('B36').value, 'Report Girl');
    assert.equal(sheet.getCell('B15').value, null);
    assert.equal(sheet.getCell('B37').value, null);
    assert.equal(sheet.getCell('D14').value, null, 'present is an unmarked cell on the official template');
    assert.equal(sheet.getCell('E14').value, 'X');
    assert.equal(sheet.getCell('D36').value, 'X');
    assert.equal(sheet.getCell('AC14').value, reportDates.length - 1);
    assert.equal(sheet.getCell('AC36').value, reportDates.length);
    assert.equal(sheet.getCell('AD14').value, 1, 'late gate scan on excluded holiday must not inflate tardiness');
    assert.equal(sheet.getCell('AD36').value, 0);
    assert.equal(sheet.getCell('D35').value, 1);
    assert.equal(sheet.getCell('D61').value, 0);
    assert.equal(sheet.getCell('D62').value, 1);
    const personal = await request(`/api/sf2/export?${query(section, 'PERSONAL')}`, { token: tokens.teacher });
    assert.equal(personal.status, 200);
    const personalBook = new ExcelJS.Workbook();
    await personalBook.xlsx.load(personal.buffer);
    const personalSheet = personalBook.worksheets[0];
    assert.match(personalSheet.getCell('A1').value, /NOT OFFICIAL/);
    assert.equal(personalSheet.getCell('E6').value, 'P');
    assert.equal(personalSheet.getCell('E7').value, 'NR');
  });

  await t.test('legacy conflicting present-and-absent records are visible and block official export', async () => {
    await fillAbsences(f, [boy], ['2026-01-02']);
    const preview = await request(`/api/sf2/preview?${query(section)}`);
    assert.equal(preview.body.summary.conflicts, 1);
    assert.equal(preview.body.students.find(row => row.id === boy).days[0], 'CONFLICT');
    const rejected = await request(`/api/sf2/export?${query(section)}`);
    assert.equal(rejected.status, 409);
    assert.match(rejected.body.error, /conflicting attendance/i);
    await pool.query('DELETE FROM sf2_daily_overrides WHERE school_id=$1 AND student_id=$2 AND school_date=$3', [f.schoolA, boy, '2026-01-02']);
  });

  await t.test('male and female template capacities reject overflow and preserve the last supported learner', async () => {
    for (const [sex, count, capacity, lastRow] of [['MALE', 22, 21, 34], ['FEMALE', 26, 25, 60]]) {
      const ids = [];
      for (let i = 0; i < count; i++) ids.push(await f.addStudent({ section: `${sex}-LIMIT`, sex, name: `${sex} Learner ${String(i).padStart(2, '0')}` }));
      await fillAbsences(f, ids, reportDates);
      const overflow = await request(`/api/sf2/export?${query(`${sex}-LIMIT`)}`);
      assert.equal(overflow.status, 409);
      assert.match(overflow.body.error, /21 male learners and 25 female learners/);
      await pool.query('UPDATE students SET active=FALSE WHERE school_id=$1 AND student_id=$2', [f.schoolA, ids.at(-1)]);
      const boundary = await request(`/api/sf2/export?${query(`${sex}-LIMIT`)}`);
      assert.equal(boundary.status, 200, JSON.stringify(boundary.body));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(boundary.buffer);
      assert.equal(book.worksheets[0].getCell(lastRow, 2).value, `${sex} Learner ${String(capacity - 1).padStart(2, '0')}`);
    }
  });

  await t.test('the 25-date template limit is enforced without silently omitting instructional days', async () => {
    for (const date of ['2026-01-04', '2026-01-10', '2026-01-11']) assert.equal((await calendar(date, true)).status, 200);
    const boundary = await request(`/api/sf2/export?${query('EMPTY-CALENDAR-CHECK')}`);
    assert.equal(boundary.status, 200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(boundary.buffer);
    assert.equal(Array.from({ length: 25 }, (_, i) => book.worksheets[0].getCell(11, 4 + i).value).filter(Boolean).length, 25);
    assert.equal((await calendar('2026-01-17', true)).status, 200);
    const overflow = await request(`/api/sf2/export?${query('EMPTY-CALENDAR-CHECK')}`);
    assert.equal(overflow.status, 409);
    assert.match(overflow.body.error, /more than 25 instructional days/);
    for (const date of ['2026-01-04', '2026-01-10', '2026-01-11', '2026-01-17']) assert.equal((await request(`/api/calendar/${date}`, { method: 'DELETE' })).status, 200);
  });

  await t.test('SF2 submission, download, and collection keep files, revisions, permissions, and audits consistent', async () => {
    const body = { month: '2026-01', gradeLevel: 'Grade 7', section };
    assert.equal((await request('/api/sf2/submissions', { method: 'POST', body })).status, 403);
    faults.audit = true;
    try {
      assert.equal((await request('/api/sf2/submissions', { method: 'POST', token: tokens.teacher, body })).status, 500);
    } finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sf2_submissions WHERE school_id=$1', [f.schoolA])).rows[0].n, 0);
    const savedDirectory = path.join(SF2_STORAGE, f.schoolA, '2026-01');
    assert.deepEqual(await fs.readdir(savedDirectory), [], 'failed submission must not leave its report file behind');
    const submitted = await request('/api/sf2/submissions', { method: 'POST', token: tokens.teacher, body });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    const submissionId = submitted.body.submission.submissionId;
    assert.equal(submitted.body.submission.revision, 1);
    const download = await request(`/api/sf2/submissions/${submissionId}/download`, { token: tokens.teacher });
    assert.equal(download.status, 200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(download.buffer);
    assert.equal(book.worksheets[0].getCell('C6').value, '123456');
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/download`, { token: tokens.unassignedTeacher })).status, 403);
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/download`, { token: tokens.foreignAdmin })).status, 404);
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/download`, { token: tokens.department })).status, 200);
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/collect`, { method: 'PATCH', token: tokens.department })).status, 403);
    faults.audit = true;
    try {
      assert.equal((await request(`/api/sf2/submissions/${submissionId}/collect`, { method: 'PATCH' })).status, 500);
    } finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT status FROM sf2_submissions WHERE submission_id=$1', [submissionId])).rows[0].status, 'SUBMITTED');
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/collect`, { method: 'PATCH' })).status, 200);
    assert.equal((await request(`/api/sf2/submissions/${submissionId}/collect`, { method: 'PATCH' })).status, 404);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND action='SCHOOL_ADMIN_COLLECT_SF2' AND entity_id=$2", [f.schoolA, submissionId])).rows[0].n, 1);
    const revisions = await Promise.all([
      request('/api/sf2/submissions', { method: 'POST', token: tokens.teacher, body }),
      request('/api/sf2/submissions', { method: 'POST', token: tokens.teacher, body })
    ]);
    assert.deepEqual(revisions.map(r => r.status), [201, 201]);
    assert.deepEqual(revisions.map(r => r.body.submission.revision).sort(), [2, 3]);
    const stored = await pool.query('SELECT file_path,is_current FROM sf2_submissions WHERE school_id=$1', [f.schoolA]);
    assert.equal(new Set(stored.rows.map(row => row.file_path)).size, 3);
    assert.equal(stored.rows.filter(row => row.is_current).length, 1);
    assert.ok(stored.rows.every(row => row.file_path.startsWith(`${f.schoolA}/2026-01/`)));
    assert.equal((await fs.readdir(savedDirectory)).length, 3);
  });
});
