'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ExcelJS = require('exceljs');

const { breakdown, evaluateAcademicHonors } = require('../public/jhs-grade-policy');
const { detectPolicyClassification, resolveEffectiveCategory } = require('../public/subject-classification');
const { parseSf1Base64 } = require('../sf1-import-parser');
const { parseSf1PdfText } = require('../sf1-pdf-parser');
const { learningProgress, workbook: buildSf9Workbook } = require('../sf9-report');
const { summarizeForm48 } = require('../form48-calculations');
const { readBody: readForm48Body } = require('../form48-review-routes');
const registerSf2 = require('../sf2-routes');
const { registerManualAttendanceRoutes } = require('../manual-attendance-routes');

test('Phase 3: JHS ECR extends DepEd Order No. 015, s. 2026 to SY 2027+ without 2026 cliff', () => {
  const backend = fs.readFileSync('jhs-ecr.js', 'utf8');
  const ui = fs.readFileSync('public/jhs-ecr-ui.js', 'utf8');
  assert.doesNotMatch(backend, /year\.start\s*===\s*2026|year\.start\s*!==\s*2026/);
  assert.match(backend, /year\.start\s*>=\s*2026/);
  assert.match(backend, /year\.start\s*<\s*2026/);
  assert.doesNotMatch(ui, /year\.start\s*!==\s*2026/);
  assert.match(ui, /year\.start\s*<\s*2026/);
});

test('Phase 3: JHS omitST2 examPercent rounds to hundredths and MAPEH subcomponents do not falsely disqualify honors', () => {
  // Components: 0=WW, 1=PT, 2=ST1, 3=ST2, 4=QE; weights=[WW, PT, Exam]
  const activities = [
    { id: 'ww1', kind: 0, max: 100, scores: { s1: 90 } },
    { id: 'pt1', kind: 1, max: 100, scores: { s1: 88 } },
    { id: 'st1', kind: 2, max: 100, scores: { s1: 80 } },
    { id: 'qe1', kind: 4, max: 100, scores: { s1: 85 } }
  ];
  const res = breakdown(activities, 's1', [30, 50, 20], { omitST2: true });
  assert.ok(res && Array.isArray(res.points));
  // ST1 (80%*30 = 24) + QE (85%*40 = 34) = 58 / 70 -> hundredths(82.8571)=82.86 -> 82.86%*20 = 16.572 -> 16.57
  assert.deepEqual(res.points, [27, 44, 16.57]);
  assert.equal(res.initialGrade, 87.57);
  assert.equal(res.grade, 89);

  const honorsPass = evaluateAcademicHonors({
    average: 92,
    areas: [
      { label: 'Filipino', final: 92 },
      { label: 'English', final: 91 },
      { label: 'Mathematics', final: 93 },
      { label: 'Science', final: 94 },
      { label: 'Araling Panlipunan', final: 91 },
      { label: 'Values Education', final: 92 },
      { label: 'TLE', final: 93 },
      { label: 'MAPEH', final: 88 },
      { label: 'Music and Arts', final: 79 },
      { label: 'Physical Education and Health', final: 97 }
    ]
  });
  assert.equal(honorsPass.eligible, true);
  assert.equal(honorsPass.lowestAcademicGrade, 88);

  const honorsFail = evaluateAcademicHonors({
    average: 90,
    areas: [
      { label: 'Filipino', final: 79 },
      { label: 'Mathematics', final: 96 },
      { label: 'MAPEH', final: 92 },
      { label: 'Music and Arts', final: 78 }
    ]
  });
  assert.equal(honorsFail.eligible, false);
  assert.equal(honorsFail.lowestAcademicGrade, 79);
});

test('Phase 3: Araling Panlipunan abbreviations never misclassify as ARAL intervention', () => {
  for (const name of ['Aral. Pan.', 'Aral Pan', 'Aral-Pan 8', 'Aral/Pan 7', 'Araling Panlipunan 9']) {
    assert.equal(detectPolicyClassification(name).category, 'ACADEMIC_SUBJECT', `Expected ACADEMIC_SUBJECT policy for "${name}"`);
    assert.equal(resolveEffectiveCategory({ subjectName: name }), 'ACADEMIC_SUBJECT', `Expected ACADEMIC_SUBJECT for "${name}"`);
  }
  assert.equal(resolveEffectiveCategory({ subjectName: 'ARAL Reading' }), 'LEARNING_INTERVENTION');
  assert.equal(resolveEffectiveCategory({ subjectName: 'ARAL Mathematics 7' }), 'LEARNING_INTERVENTION');
});

test('Phase 3: pg DATE type parser (OID 1082) preserves ISO YYYY-MM-DD strings without timezone shift', () => {
  require('../db-connection-reliability');
  const pgTypes = require('pg').types;
  const parser = pgTypes.getTypeParser(1082, 'text');
  assert.equal(parser('2026-06-15'), '2026-06-15');
  assert.equal(parser('2012-03-01'), '2012-03-01');
});

test('Phase 3: SF1 parser handles native Excel Date cells, em-dash, 4-part suffix names, and PDF middle initials M/F', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('SF1');
  ws.getCell('A1').value = 'School Form 1 (SF 1) School Register';
  ws.getCell('A3').value = 'Grade Level: Grade 8   Section: SAMPAGUITA   School Year: 2026-2027';
  ws.getCell('A5').value = 'LRN';
  ws.getCell('B5').value = 'NAME (Last Name, First Name, Middle Name)';
  ws.getCell('C5').value = 'SEX (M/F)';
  ws.getCell('D5').value = 'BIRTH DATE (mm/dd/yyyy)';
  ws.getCell('E5').value = 'PARENTS';
  ws.getCell('A6').value = '123456789012';
  ws.getCell('B6').value = 'DELA CRUZ, JUAN, SANTOS, JR.';
  ws.getCell('C6').value = 'M';
  ws.getCell('D6').value = new Date(Date.UTC(2012, 4, 15));
  ws.getCell('E6').value = 'DELA CRUZ, PEDRO —';
  ws.getCell('A7').value = '123456789013';
  ws.getCell('B7').value = 'REYES, MARIA, —';
  ws.getCell('C7').value = 'F';
  ws.getCell('D7').value = '03/08/2013';
  ws.getCell('E7').value = 'REYES, ANA';
  const buf = await wb.xlsx.writeBuffer();
  const parsed = await parseSf1Base64(Buffer.from(buf).toString('base64'), 'xlsx');
  assert.equal(parsed.learners.length, 2);
  const first = parsed.learners[0];
  assert.equal(first.birthDate, '2012-05-15');
  assert.deepEqual(first.officialNameParts, { lastName: 'DELA CRUZ', firstName: 'JUAN JR.', middleName: 'SANTOS' });
  const second = parsed.learners[1];
  assert.equal(second.officialNameParts.middleName, '');
  assert.equal(second.fullName, 'MARIA REYES');
  assert.equal(second.officialFullName, 'REYES, MARIA');

  const pdfText = [
    'School Form 1 (SF 1) School Register',
    'Grade Level: Grade 8 Section: NARRA School Year: 2026-2027',
    'LRN NAME (Last Name, First Name, Middle Name) SEX (M/F) BIRTH DATE',
    '123456789014 SANTOS, JUAN M. M 05/15/2012 14 FILIPINO',
    '123456789015 GARCIA, ANA F. F 07/20/2012 14 FILIPINO'
  ].join('\n');
  const pdfParsed = parseSf1PdfText(pdfText);
  assert.equal(pdfParsed.learners.length, 2);
  assert.equal(pdfParsed.learners[0].officialFullName, 'SANTOS, JUAN M.');
  assert.equal(pdfParsed.learners[0].sex, 'MALE');
  assert.equal(pdfParsed.learners[1].officialFullName, 'GARCIA, ANA F.');
  assert.equal(pdfParsed.learners[1].sex, 'FEMALE');
});

test('Phase 3: SF2 derives BOSY cutoff from school_years.start_date, marks pre-enrollment NOT_ENROLLED, unifies tardyCount/lateDays, and blocks future absences', async () => {
  const routes = {};
  const app = {};
  for (const m of ['get', 'post', 'put', 'delete', 'patch']) app[m] = (url, ...h) => { routes[m + url] = h.at(-1); };
  const noop = () => {};
  const roster = [
    { id: 'stu-1', name: 'DELA CRUZ, JUAN', gradeLevel: 'Grade 8', section: 'NARRA', sex: 'MALE', enrollmentDate: '2026-06-15' },
    { id: 'stu-2', name: 'REYES, MARIA', gradeLevel: 'Grade 8', section: 'NARRA', sex: 'FEMALE', enrollmentDate: '2026-06-18' }
  ];
  const pool = {
    query: async sql => {
      if (sql.includes('SELECT s.student_id AS id,s.full_name')) return { rows: roster, rowCount: roster.length };
      if (sql.includes('JOIN class_periods p ON p.school_id=m.school_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM manual_attendance_marks m')) return { rows: [{ id: 'stu-1', date: '2026-06-15', status: 'LATE', periodId: 'p1', markedBy: 'u1' }], rowCount: 1 };
      if (sql.includes('SELECT DISTINCT e.student_id AS id') && sql.includes('FROM attendance_events')) {
        return {
          rows: [
            { id: 'stu-1', date: '2026-06-16' },
            { id: 'stu-1', date: '2026-06-17' },
            { id: 'stu-1', date: '2026-06-18' },
            { id: 'stu-2', date: '2026-06-18' }
          ],
          rowCount: 4
        };
      }
      if (sql.includes('FROM sf2_daily_overrides o')) return { rows: [], rowCount: 0 };
      if (sql.includes('COUNT(DISTINCT e.school_date)')) {
        assert.match(sql, /IN \('SCHOOL','CLASS','ADVISORY'\)/);
        assert.match(sql, /FROM manual_attendance_marks lm/);
        return { rows: [{ id: 'stu-1', count: 2, lateDates: ['2026-06-15', '2026-06-29'] }], rowCount: 1 };
      }
      if (sql.includes('FROM school_calendar_exceptions')) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT 'ADVISER' AS kind")) return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT school_name,school_code,document_branding FROM schools')) return { rows: [{ school_name: 'TEST SCHOOL', school_code: '123456' }], rowCount: 1 };
      if (sql.includes('FROM school_settings')) return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT start_date FROM school_years')) return { rows: [{ start_date: '2026-06-15' }], rowCount: 1 };
      if (sql.includes('FROM student_enrollments e JOIN school_years sy')) {
        return {
          rows: [
            { sex: 'MALE', student_id: 'stu-1', enrollmentDate: '2026-06-15' },
            { sex: 'FEMALE', student_id: 'stu-2', enrollmentDate: '2026-06-18' }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('FROM student_movements m')) return { rows: [], rowCount: 0 };
      throw new Error('Unexpected SQL: ' + sql);
    }
  };
  registerSf2(app, pool, { authenticateSchoolClient: noop, requireSchoolUser: noop });

  const req = { auth: { schoolId: 'sch-1', userId: 'u1', role: 'SCHOOL_ADMIN' }, query: { month: '2026-06', gradeLevel: 'Grade 8', section: 'NARRA', mode: 'OFFICIAL' } };
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await routes['get/api/sf2/preview'](req, res);
  assert.equal(res.code, 200);
  const stu1 = res.body.students.find(s => s.id === 'stu-1');
  const stu2 = res.body.students.find(s => s.id === 'stu-2');
  // 2026-06-29 has no presence mark, so lateDays only marks 2026-06-15 and tardyCount reconciles to 1!
  assert.equal(stu1.tardyCount, 1);
  assert.equal(stu1.lateDays.filter(Boolean).length, 1);
  // stu-2 enrolled 2026-06-18 -> June 1..17 weekdays are NOT_ENROLLED, NOT PENDING!
  const idxJune15 = res.body.dates.indexOf('2026-06-15');
  const idxJune18 = res.body.dates.indexOf('2026-06-18');
  assert.equal(stu2.days[idxJune15], 'NOT_ENROLLED');
  assert.equal(stu2.days[idxJune18], 'PRESENT');
  assert.ok(res.body.summary.notEnrolled > 0);

  // Future date SF2 absence must be rejected before DB connect
  const futureRes = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await routes['put/api/sf2/absence']({
    auth: { schoolId: 'sch-1', userId: 'u1', role: 'TEACHER' },
    body: { studentId: 'stu-1', date: '2099-12-31', absenceType: 'UNEXCUSED', note: 'Future date should fail immediately' }
  }, futureRes);
  assert.equal(futureRes.code, 400);
  assert.match(futureRes.body.error, /future date/i);
});

test('Phase 3: SF9 maps 4-component G9-10 MAPEH, Aral. Pan., expands workbook rows cleanly, and populates attendance total AC', async () => {
  const entries = [
    { subject: 'Filipino', terms: [90, 91, 92] },
    { subject: 'English', terms: [88, 89, 90] },
    { subject: 'Mathematics', terms: [92, 93, 94] },
    { subject: 'Science', terms: [90, 90, 91] },
    { subject: 'Aral. Pan.', terms: [89, 90, 91] },
    { subject: 'Values Education', terms: [92, 92, 93] },
    { subject: 'TLE', terms: [91, 91, 92] },
    { subject: 'Music', terms: [88, 90, 90] },
    { subject: 'Arts', terms: [90, 92, 92] },
    { subject: 'Physical Education', terms: [92, 94, 94] },
    { subject: 'Health', terms: [90, 92, 92] }
  ];
  const progress = learningProgress(entries);
  assert.equal(progress.review.length, 0);
  assert.equal(progress.areas.length, 12);
  const mapeh = progress.areas.find(a => a.label === 'MAPEH');
  assert.deepEqual(mapeh.terms, [90, 92, 92]);
  assert.equal(mapeh.final, 91);
  assert.ok(Number.isInteger(progress.average));

  const buf = await buildSf9Workbook(
    { name: 'REYES, MARIA', lrn: '123456789012', sex: 'FEMALE', age: 15, grade: 'Grade 9', section: 'NARRA', year: '2026-2027', school: 'TEST SCHOOL', brand: {} },
    progress,
    [],
    [
      { month: 6, days: 20, present: 19, absent: 1 },
      { month: 7, days: 22, present: 22, absent: 0 }
    ],
    'ADVISER EXAMPLE',
    'PRINCIPAL EXAMPLE',
    'Principal I'
  );
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  assert.equal(ws.getCell('B44').value, 'General Average');
  assert.equal(ws.getCell('I44').value, progress.average);
  assert.equal(ws.getCell('AC5').value, 42);
  assert.equal(ws.getCell('AC7').value, 41);
  assert.equal(ws.getCell('AC9').value, 1);
});

test('Phase 3: Manual attendance rejects PRESENT/LATE when a confirmed SF2 absence exists and queues cloud sync on conflict resolution', async () => {
  const routes = {};
  const app = {};
  for (const m of ['get', 'post', 'put', 'delete', 'patch']) app[m] = (url, ...h) => { routes[m + url] = h.at(-1); };
  const noop = (req, res, next) => next();
  const periodId = '11111111-1111-4111-8111-111111111111';
  const queries = [];
  const pool = {
    connect: async () => ({
      query: async (sql, params) => {
        queries.push({ sql, params });
        if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT' || sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM class_periods p WHERE p.school_id=$1')) return { rows: [{ period_id: periodId, grade_level: 'Grade 8', section: 'NARRA', subject_name: 'Math', period_name: 'P1' }], rowCount: 1 };
        if (sql.includes('FROM class_period_days')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM school_calendar_exceptions')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM class_attendance_finalizations')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM students s')) return { rows: params[1].map(student_id=>({student_id})), rowCount: 1 };
        if (sql.includes('FROM sf2_daily_overrides')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release() {}
    })
  };
  registerManualAttendanceRoutes(app, pool, { authenticateSchoolClient: noop, requireSchoolRoles: () => noop });
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await routes['post/api/manual-attendance/sync']({
    auth: { schoolId: 'sch-1', userId: 't1', role: 'TEACHER' },
    body: { periodId, date: '2026-06-16', marks: [{ studentId: 'stu-1', status: 'PRESENT', note: '' }] }
  }, res);
  assert.equal(res.code, 409);
  assert.equal(res.body.code, 'CONFIRMED_ABSENCE_CONFLICT');
  assert.ok(queries.some(q => q.sql.includes('sf2_daily_overrides')));

  const src = fs.readFileSync('manual-attendance-routes.js', 'utf8');
  assert.match(src, /\/api\/manual-attendance\/conflicts\/resolve[\s\S]*queueCloudOperation/);
});

test('Phase 3: Form 48 supports REVIEWED closure for conflict-free OB/partial leave, preserves Mon-Fri totals on unconfigured OPEN Saturday, and shows combined Undertime + TOTAL row', () => {
  const times = { AM_IN: '08:00', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '17:00' };
  const obClosed = summarizeForm48({
    month: '2026-02', today: '2026-02-05',
    settings: { workdays: [1, 2, 3, 4, 5], regularHours: times, saturdayHours: {}, dayReviews: { '2026-02-03': 'REVIEWED' } },
    records: [
      { date: '2026-02-02', slots: { AM_IN: '08:10', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '16:50' } },
      { date: '2026-02-04', slots: { AM_IN: '08:00', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '17:00' } }
    ],
    officialBusiness: [{ from: '2026-02-03', to: '2026-02-03' }]
  });
  const obDay = obClosed.assessments.find(a => a.date === '2026-02-03');
  assert.equal(obDay.status, 'APPROVED_OB_VERIFIED');
  assert.equal(obDay.needsReview, false);
  assert.equal(obClosed.summary.hasUnreviewed, false);

  // Conflict (OB + Leave on same date) CANNOT be closed by REVIEWED!
  const obConflict = summarizeForm48({
    month: '2026-02', today: '2026-02-05',
    settings: { workdays: [1, 2, 3, 4, 5], regularHours: times, saturdayHours: {}, dayReviews: { '2026-02-03': 'REVIEWED' } },
    officialBusiness: [{ from: '2026-02-03', to: '2026-02-03' }],
    approvedLeaves: [{ from: '2026-02-03', to: '2026-02-03', leaveType: 'SICK' }]
  });
  assert.equal(obConflict.assessments.find(a => a.date === '2026-02-03').status, 'OB_LEAVE_CONFLICT');
  assert.equal(obConflict.assessments.find(a => a.date === '2026-02-03').needsReview, true);

  // OPEN Saturday without saturdayHours keeps Mon-Fri monthly tardy/undertime totals intact!
  const satOpen = summarizeForm48({
    month: '2026-02', today: '2026-02-10',
    settings: { workdays: [1, 2, 3, 4, 5], regularHours: times, saturdayHours: {}, dayReviews: {} },
    calendar: [{ date: '2026-02-07', type: 'OPEN' }],
    records: [
      { date: '2026-02-02', slots: { AM_IN: '08:15', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '16:45' } },
      { date: '2026-02-07', slots: { AM_IN: '08:00', AM_OUT: '12:00', PM_IN: '13:00', PM_OUT: '17:00' } }
    ]
  });
  assert.equal(satOpen.summary.tardyMinutes, 15);
  assert.equal(satOpen.summary.undertimeMinutes, 15);
  assert.equal(satOpen.assessments.find(a => a.date === '2026-02-07').needsReview, true);

  assert.ok(readForm48Body({
    body: {
      staffUserId: '22222222-2222-4222-8222-222222222222',
      month: '2026-02', workdays: [1, 2, 3, 4, 5], regularHours: times, saturdayHours: {},
      dayReviews: { '2026-02-03': 'REVIEWED' }, revision: 0
    }
  }));

  const ui = fs.readFileSync('public/form48-report.js', 'utf8');
  assert.match(ui, /Number\(a\.lateMinutes\|\|0\)\+Number\(a\.undertimeMinutes\|\|0\)/);
  assert.match(ui, /<tfoot>/);
  assert.match(ui, /tardyDays/);
  assert.match(ui, /canVerifyObOrPartial/);
});

test('Phase 3: Finalization, suspension next-day resumption, missing-scan suspension guard, and lunch schedule parity', () => {
  const fin = fs.readFileSync('class-finalization-routes.js', 'utf8');
  assert.match(fin, /da\.adjustment_type<>'CANCEL'/);
  assert.match(fin, /SF2_ALREADY_SUBMITTED/);

  const susp = fs.readFileSync('suspension-policy.js', 'utf8');
  assert.match(susp, /effective_date < \$3::date OR \$4::time>suspension_start/);

  const missing = fs.readFileSync('missing-scan-routes.js', 'utf8');
  assert.match(missing, /personnel_suspension\(\$1,\$2,\$3::date\)/);

  const lunch = fs.readFileSync('staff-lunch-redemption.js', 'utf8');
  assert.match(lunch, /if \(config\?\.windows != null\) \{\s*const time = localTime\(new Date\(now\)\);\s*if \(!withinWindow\(config\.windows, challenge\.dtr_slot, time\)\) reasons\.push\('OUTSIDE_DEPARTMENT_QR_WINDOW'\);\s*scheduled\.push/);
  assert.match(lunch, /SLOT_CHRONOLOGY_CONFLICT/);
});
