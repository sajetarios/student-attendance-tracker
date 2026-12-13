'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { assertCachedAsset, assertCacheRevisionAtLeast } = require('./support/asset-contract');
const path = require('node:path');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');

const {
  SUBJECT_CATEGORIES,
  INTERVENTION_STATUSES,
  GUIDANCE_RATING_CODES,
  detectPolicyClassification,
  resolveEffectiveCategory,
  isAcademicSubject,
  isLearningIntervention,
  isGuidanceProgram,
  computeInterventionSummary
} = require('../public/subject-classification');
const { evaluateAcademicHonors } = require('../public/jhs-grade-policy');
const { register: registerEcr } = require('../jhs-ecr');
const { register: registerSf9, reportProgress, workbook: buildSf9Workbook } = require('../sf9-report');
const { registerSubjectManagementRoutes } = require('../subject-management-routes');
const { registerInterventionProgressRoutes } = require('../intervention-progress-routes');
const { registerOfflineSyncRoutes } = require('../offline-sync-routes');
const { runMigrations } = require('../scripts/migrate');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

function createExpressHarness() {
  const routes = new Map();
  const registerRoute = (method, routePath, handlers) => {
    routes.set(`${method} ${routePath}`, handlers);
  };
  const app = {
    get: (p, ...h) => registerRoute('GET', p, h),
    post: (p, ...h) => registerRoute('POST', p, h),
    patch: (p, ...h) => registerRoute('PATCH', p, h),
    delete: (p, ...h) => registerRoute('DELETE', p, h)
  };
  async function invoke(method, routePath, { auth, query = {}, body = {}, params = {}, headers: reqHeaders = {} } = {}) {
    const handlers = routes.get(`${method} ${routePath}`);
    assert.ok(handlers, `Missing route handler for ${method} ${routePath}`);
    let statusCode = 200;
    let payload = null;
    const headers = {};
    const req = {
      method,
      path: routePath,
      auth,
      query,
      body,
      params,
      headers: reqHeaders,
      get(k) { return reqHeaders[String(k).toLowerCase()]; },
      ip: '127.0.0.1'
    };
    const res = {
      set(k, v) { headers[String(k).toLowerCase()] = v; return this; },
      type(v) { headers['content-type'] = v; return this; },
      status(c) { statusCode = c; return this; },
      json(d) { payload = d; return this; },
      send(d) { payload = d; return this; },
      end(d) { payload = d ?? payload; return this; }
    };
    const runAt = async idx => {
      if (idx >= handlers.length) return;
      let nextCalled = false;
      await handlers[idx](req, res, () => { nextCalled = true; });
      if (nextCalled) await runAt(idx + 1);
    };
    await runAt(0);
    return { status: statusCode, body: payload, headers };
  }
  return { app, invoke };
}

const passAuth = {
  authenticateSchoolClient: (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required.' });
    next();
  },
  requireSchoolRoles: (...roles) => (req, res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) return res.status(403).json({ error: 'Forbidden.' });
    next();
  },
  logSecurityError: () => {}
};

test('authoritative policy classification separates ARAL, Homeroom Guidance, Araling Panlipunan, and ambiguous titles', () => {
  for (const name of [
    'ARAL',
    'ARAL Reading',
    'ARAL-Reading 7',
    'ARAL Mathematics 8',
    'ARAL-Science 9',
    'Academic Recovery and Accessible Learning',
    'ARAL Program'
  ]) {
    const res = detectPolicyClassification(name);
    assert.equal(res.category, SUBJECT_CATEGORIES.LEARNING_INTERVENTION, `${name} must be LEARNING_INTERVENTION`);
    assert.equal(res.confidence, 'VERIFIED');
    assert.equal(res.reviewRequired, false);
  }

  for (const name of [
    'Araling Panlipunan',
    'Araling Panlipunan 7',
    'Araling Panlipunan 10',
    'English 8',
    'Mathematics 9',
    'TLE 8',
    'MAPEH 7',
    'Creative Writing (SPJ)',
    'Research in Daily Life'
  ]) {
    const res = detectPolicyClassification(name);
    assert.equal(res.category, SUBJECT_CATEGORIES.ACADEMIC_SUBJECT, `${name} must remain ACADEMIC_SUBJECT`);
    assert.equal(res.reviewRequired, false);
  }

  for (const name of [
    'Homeroom Guidance',
    'Home Guidance',
    'Homeroom Guidance Program',
    'Homeroom Guidance 8',
    'HGP 7'
  ]) {
    const res = detectPolicyClassification(name);
    assert.equal(res.category, SUBJECT_CATEGORIES.GUIDANCE_PROGRAM, `${name} must be GUIDANCE_PROGRAM`);
    assert.equal(res.confidence, 'VERIFIED');
    assert.equal(res.reviewRequired, false);
  }

  for (const name of ['Remedial Reading', 'Homeroom', 'Guidance', 'Reading Intervention']) {
    const res = detectPolicyClassification(name);
    assert.equal(res.category, null, `${name} must not be auto-reclassified`);
    assert.equal(res.confidence, 'AMBIGUOUS');
    assert.equal(res.reviewRequired, true);
  }

  // Authoritative catalog overrides take precedence over name heuristics
  assert.equal(
    resolveEffectiveCategory({ subjectCategory: 'ACADEMIC_SUBJECT', subjectName: 'ARAL Reading', hasAuthoritativeCatalog: true }),
    'ACADEMIC_SUBJECT'
  );
  // Legacy unlinked periods without an authoritative catalog fall back to verified policy detection
  assert.equal(
    resolveEffectiveCategory({ subjectCategory: null, subjectName: 'ARAL Reading', hasAuthoritativeCatalog: false }),
    'LEARNING_INTERVENTION'
  );
  assert.equal(
    resolveEffectiveCategory({ subjectCategory: null, subjectName: 'Home Guidance', hasAuthoritativeCatalog: false }),
    'GUIDANCE_PROGRAM'
  );
  assert.equal(isAcademicSubject('ACADEMIC_SUBJECT'), true);
  assert.equal(isLearningIntervention('LEARNING_INTERVENTION'), true);
  assert.equal(isGuidanceProgram('GUIDANCE_PROGRAM'), true);
});

test('intervention summary computes objective improvement without arbitrary auto-exit', () => {
  const summary = computeInterventionSummary({
    baselineAssessment: { stage: 'BASELINE', score: 12, maxScore: 40, proficiencyLevel: 'Frustration', assessedDate: '2026-06-15' },
    assessments: [
      { stage: 'PERIODIC', score: 24, maxScore: 40, proficiencyLevel: 'Instructional', assessedDate: '2026-09-10' },
      { stage: 'EOSY', score: 38, maxScore: 40, proficiencyLevel: 'Independent', assessedDate: '2027-03-01' }
    ]
  });
  assert.equal(summary.baselineScore, 12);
  assert.equal(summary.latestScore, 38);
  assert.equal(summary.scoreDelta, 26);
  assert.equal(summary.baselinePercent, 30);
  assert.equal(summary.latestPercent, 95);
  assert.equal(summary.percentPointDelta, 65);
  assert.equal(summary.periodicCount, 2);
  assert.equal(summary.exitEligible, undefined, 'must never invent automatic exit thresholds');
  assert.equal(summary.status, undefined, 'status must remain an authorized teacher decision');
});

test('SF9 reportProgress, General Average, Academic Honors, and Excel export exclude ARAL and Home Guidance while preserving SPJ, TLE, and MAPEH', async () => {
  const schoolId = '00000000-0000-4000-8000-000000000001';
  const yearId = '11111111-1111-4111-8111-111111111111';
  const deptId = '22222222-2222-4222-8222-222222222222';

  const makeMockClient = rows => ({
    async query(sql) {
      if (sql.includes('WITH expected AS')) {
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('WITH catalog AS')) {
        return {
          rows: rows.map(r => ({
            department_id: r.department_id,
            subject_id: r.subject_id,
            name: r.subject,
            subject_category: r.subject_category,
            canonical: true
          })),
          rowCount: rows.length
        };
      }
      return { rows: [], rowCount: 0 };
    }
  });

  const makeRow = (subject, terms, subject_category = 'ACADEMIC_SUBJECT') => ({
    subject,
    department_id: deptId,
    subject_id: crypto.randomUUID(),
    subject_category,
    terms
  });

  const baseAcademic = [
    makeRow('Filipino', [92, 93, 94]),
    makeRow('English', [91, 92, 93]),
    makeRow('Mathematics', [90, 91, 92]),
    makeRow('Science', [93, 94, 95]),
    makeRow('Araling Panlipunan', [91, 92, 93]),
    makeRow('Values Education', [94, 94, 95]),
    makeRow('Technology and Livelihood Education', [92, 93, 94]),
    makeRow('MAPEH', [90, 91, 92])
  ];

  // 1. Regular JHS learner: without ARAL vs with ARAL + Home Guidance (null grades)
  const regularWithout = (await reportProgress(makeMockClient(baseAcademic), [schoolId, yearId, 'Grade 8', 'Rizal', 'STU-1'], null)).report;
  const regularWith = (await reportProgress(makeMockClient([
    ...baseAcademic,
    makeRow('ARAL Reading', [null, null, null], 'LEARNING_INTERVENTION'),
    makeRow('ARAL Mathematics', [null, null, null], 'LEARNING_INTERVENTION'),
    makeRow('Home Guidance', [null, null, null], 'GUIDANCE_PROGRAM')
  ]), [schoolId, yearId, 'Grade 8', 'Rizal', 'STU-1'], null)).report;

  assert.equal(regularWith.average, regularWithout.average, 'ARAL and Home Guidance must not change General Average');
  assert.equal(regularWith.average, 93, 'Expected exact General Average of 93');
  assert.deepEqual(regularWith.review, [], 'ARAL and Home Guidance must not appear in Adviser-only curriculum review');
  assert.equal(regularWith.areas.some(a => /\bARAL\b|Guidance/i.test(a.label)), false);
  assert.ok(regularWith.areas.some(a => /Araling Panlipunan/i.test(a.label)), 'Araling Panlipunan must remain in SF9 areas');
  assert.equal(regularWith.interventions.length, 2, 'Adviser should see separate ARAL summaries');
  assert.equal(regularWith.guidancePrograms.length, 1, 'Adviser should see separate Home Guidance summary');

  const honorsWithout = evaluateAcademicHonors(regularWithout);
  const honorsWith = evaluateAcademicHonors(regularWith);
  assert.deepEqual(honorsWith, honorsWithout, 'ARAL must not change academic honors eligibility');
  assert.equal(honorsWith.eligible, true);
  assert.equal(honorsWith.status, 'ACADEMIC_EXCELLENCE');
  assert.equal(honorsWith.label, 'Academic Excellence Award');

  // Honors rule check: a single academic area below 80 disqualifies honors even when GA >= 90
  const lowAcademic = baseAcademic.map(r =>
    r.subject === 'Mathematics' ? { ...r, terms: [78, 78, 79] } : { ...r, terms: [96, 97, 98] }
  );
  const lowAcademicProgress = (await reportProgress(makeMockClient(lowAcademic), [schoolId, yearId, 'Grade 8', 'Rizal', 'STU-1'], null)).report;
  assert.ok(lowAcademicProgress.average >= 90);
  assert.equal(evaluateAcademicHonors(lowAcademicProgress).eligible, false);

  // 2. SPJ Tuvera learner (verified MNCHS catalog identities from sf9-tuvera.js):
  // SPJ mapping must be byte-for-byte identical with and without ARAL/Home Guidance.
  const mnchsSchool = 'e4f0dd17-a6d4-40fc-8a11-8d6b0b797206';
  const mnchsYear = '31427fb0-4e75-4945-ba5b-70f04cd837a0';
  const spjAcademic = [
    ...baseAcademic.filter(r => r.subject !== 'English'),
    { ...makeRow('English', [91, 92, 93]), subject_id: '6d528086-36cc-47ea-a977-8738730310c6' },
    { ...makeRow('Journalism 8', [95, 96, 97]), subject_id: '5f1214e4-37ba-4778-a933-b922b3dadd4a' },
    { ...makeRow('Advanced English', [94, 95, 96]), subject_id: 'ac6023c4-93d4-4c9c-905f-bb5a0c4a27f3' }
  ];
  const spjArgs = [mnchsSchool, mnchsYear, 'Grade 8', 'SPJ Tuvera', 'STU-2'];
  const spjWithout = (await reportProgress(makeMockClient(spjAcademic), spjArgs, 'spj')).report;
  const spjProgress = (await reportProgress(makeMockClient([
    ...spjAcademic,
    makeRow('ARAL Reading', [null, null, null], 'LEARNING_INTERVENTION'),
    makeRow('Home Guidance', [null, null, null], 'GUIDANCE_PROGRAM')
  ]), spjArgs, 'spj')).report;
  assert.deepEqual(spjProgress.areas, spjWithout.areas, 'SPJ learning areas must be unaffected by ARAL/Home Guidance');
  assert.deepEqual(spjProgress.review, spjWithout.review, 'ARAL/Home Guidance must not add SPJ review items');
  assert.equal(spjProgress.average, spjWithout.average);
  assert.equal(spjProgress.notice, spjWithout.notice, 'Existing SPJ contextual-TLE notice is preserved');
  assert.equal(spjProgress.review.some(e => /\bARAL\b|Guidance/i.test(e.subject || '')), false);
  assert.ok(spjProgress.areas.some(a => a.label === 'Journalism 8' && a.final === 96), 'SPJ Journalism 8 must stay in SF9 areas');
  assert.ok(spjProgress.areas.some(a => a.label === 'TLE'), 'SPJ must retain its TLE learning area');
  assert.equal(spjProgress.areas.some(a => a.label === 'Advanced English'), false, 'Advanced English remains in ECR but is not a separate SPJ SF9 area');
  assert.equal(spjProgress.interventions.length, 1);
  assert.equal(spjProgress.guidancePrograms.length, 1);

  // 3. Split MAPEH components (Music and Arts + Physical Education and Health) still map accurately
  const matatagRows = [
    ...baseAcademic.filter(r => r.subject !== 'MAPEH'),
    makeRow('Music and Arts', [92, 92, 94]),
    makeRow('Physical Education and Health', [90, 92, 92]),
    makeRow('ARAL Reading', [null, null, null], 'LEARNING_INTERVENTION')
  ];
  const matatagProgress = (await reportProgress(makeMockClient(matatagRows), [schoolId, yearId, 'Grade 7', 'Bonifacio', 'STU-3'], null)).report;
  assert.equal(matatagProgress.review.length, 0);
  const mapehArea = matatagProgress.areas.find(a => a.label === 'MAPEH');
  assert.ok(mapehArea && mapehArea.final === 92, 'MAPEH split components must still compute accurately');

  // 4. Official SF9 Excel workbook export contains ONLY academic learning areas (zero ARAL/Guidance rows)
  const student = {
    name: 'DELA CRUZ, MARIA CLARA',
    lrn: '123456789012',
    age: 13,
    sex: 'FEMALE',
    grade: 'Grade 7',
    section: 'Tuvera',
    school: 'Mati National Comprehensive High School',
    year: '2026-2027',
    brand: { region: 'Region XI', division: 'City of Mati', address: 'Mati City' }
  };
  const workbookText = async progress => {
    const buffer = await buildSf9Workbook(student, progress, [], [], 'Adviser Test', 'Principal Test', 'Principal IV');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const allText = [];
    wb.eachSheet(ws => ws.eachRow(row => row.eachCell(cell => {
      if (cell.value != null) allText.push(typeof cell.value === 'object' ? JSON.stringify(cell.value) : String(cell.value));
    })));
    return { wb, joined: allText.join('\n') };
  };
  const regularBook = await workbookText(regularWith);
  assert.match(regularBook.joined, /Araling Panlipunan/);
  assert.doesNotMatch(regularBook.joined, /ARAL Reading|ARAL Mathematics|Home Guidance|Homeroom Guidance/i, 'Official SF9 Excel must never include ARAL or Homeroom Guidance');
  const averageRow = 32 + regularWith.areas.length;
  assert.equal(regularBook.wb.worksheets[0].getCell('I' + averageRow).value, 93, 'Exported General Average must match the academic-only average');
  const spjBook = await workbookText(spjProgress);
  assert.doesNotMatch(spjBook.joined, /Advanced English/i, 'Excluded program course must not enter the SPJ workbook');
  assert.match(spjBook.joined, /Journalism 8/);
  assert.equal(spjBook.wb.worksheets[0].getCell('B38').value,'TLE');
  assert.doesNotMatch(spjBook.joined, /ARAL Reading|ARAL Mathematics|Home Guidance|Homeroom Guidance/i, 'SPJ SF9 Excel must never include ARAL or Homeroom Guidance');
});

test('backend ECR rejects academic grades, grading rules, submissions, and stale offline drafts for ARAL and Guidance with HTTP 422 POLICY_CONFLICT', async () => {
  const { app, invoke } = createExpressHarness();
  const schoolId = '00000000-0000-4000-8000-000000000001';
  const teacherId = '00000000-0000-4000-8000-000000000002';
  const headId = '00000000-0000-4000-8000-000000000003';
  const yearId = '11111111-1111-4111-8111-111111111111';
  const deptId = '22222222-2222-4222-8222-222222222222';
  const aralSubjectId = '33333333-3333-4333-8333-333333333333';
  const guidanceSubjectId = '33333333-3333-4333-8333-333333333334';

  let currentSubject = {
    subjectId: aralSubjectId,
    subject: 'ARAL Reading',
    subjectCategory: 'LEARNING_INTERVENTION'
  };

  const client = {
    async query(sql) {
      if (/BEGIN|COMMIT|ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM school_years')) return { rows: [{ id: yearId, label: '2026-2027', start: 2026 }], rowCount: 1 };
      if (sql.includes('FROM class_periods')) {
        return {
          rows: [{
            grade: 'Grade 8',
            section: 'Abueva',
            subject: currentSubject.subject,
            dept: deptId,
            subjectId: currentSubject.subjectId,
            subjectCategory: currentSubject.subjectCategory,
            departmentName: 'English',
            teaches: true,
            advises: true
          }],
          rowCount: 1
        };
      }
      if (sql.includes('WITH catalog AS')) {
        return {
          rows: [{
            department_id: deptId,
            subject_id: currentSubject.subjectId,
            name: currentSubject.subject,
            subject_category: currentSubject.subjectCategory,
            canonical: true
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM jhs_grading_rules')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM student_enrollments')) return { rows: [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }], rowCount: 1 };
      if (sql.includes('nonEnrolledInSection')) return { rows: [{ nonEnrolledInSection: 0, enrolledOtherYear: 0 }], rowCount: 1 };
      if (sql.includes('FROM jhs_class_records')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };

  registerEcr(app, { connect: async () => client }, passAuth);

  const teacherAuth = { type: 'SCHOOL_USER', schoolId, userId: teacherId, role: 'TEACHER', departmentId: null };
  const headAuth = { type: 'SCHOOL_USER', schoolId, userId: headId, role: 'DEPARTMENT_HEAD', departmentId: deptId };
  const baseParams = { year: yearId, grade: 'Grade 8', section: 'Abueva', subject: 'ARAL Reading', dept: deptId, subjectId: aralSubjectId, term: 1 };

  // GET returns clean non-academic status without readiness warnings
  const getRes = await invoke('GET', '/api/jhs-ecr/record', { auth: teacherAuth, query: { ...baseParams, term: '1' } });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.body.subjectCategory, 'LEARNING_INTERVENTION');
  assert.equal(getRes.body.requiresAcademicGrades, false);
  assert.equal(getRes.body.readiness, null);

  // POST teacher academic score mutation -> 422 POLICY_CONFLICT
  const scoreRes = await invoke('POST', '/api/jhs-ecr/record', {
    auth: teacherAuth,
    body: { ...baseParams, revision: 0, activity: { id: crypto.randomUUID(), title: 'WW1', kind: 0, max: 20, scores: { 'STU-1': 18 } } }
  });
  assert.equal(scoreRes.status, 422);
  assert.equal(scoreRes.body.code, 'POLICY_CONFLICT');

  // POST teacher academic submit -> 422 POLICY_CONFLICT
  const submitRes = await invoke('POST', '/api/jhs-ecr/record', {
    auth: teacherAuth,
    body: { ...baseParams, revision: 0, submit: true }
  });
  assert.equal(submitRes.status, 422);
  assert.equal(submitRes.body.code, 'POLICY_CONFLICT');

  // POST stale offline JHS_ECR_ACTIVITY draft replay -> 422 POLICY_CONFLICT (offline-attendance moves to REVIEW)
  const offlineDraftRes = await invoke('POST', '/api/jhs-ecr/record', {
    auth: teacherAuth,
    body: { ...baseParams, revision: 0, operationId: crypto.randomUUID(), policyVersion: '2026-v1', activity: { id: crypto.randomUUID(), title: 'Offline Draft', kind: 0, max: 20, scores: { 'STU-1': 15 } } }
  });
  assert.equal(offlineDraftRes.status, 422);
  assert.equal(offlineDraftRes.body.code, 'POLICY_CONFLICT');

  // POST Department Head WW/PT/SA grading rule -> 422 POLICY_CONFLICT
  const ruleRes = await invoke('POST', '/api/jhs-ecr/record', {
    auth: headAuth,
    body: { ...baseParams, weights: [20, 50, 30] }
  });
  assert.equal(ruleRes.status, 422);
  assert.equal(ruleRes.body.code, 'POLICY_CONFLICT');

  // Repeat for Homeroom Guidance -> also rejected with 422 POLICY_CONFLICT
  currentSubject = { subjectId: guidanceSubjectId, subject: 'Homeroom Guidance', subjectCategory: 'GUIDANCE_PROGRAM' };
  const guidanceRes = await invoke('POST', '/api/jhs-ecr/record', {
    auth: teacherAuth,
    body: { ...baseParams, subject: 'Homeroom Guidance', subjectId: guidanceSubjectId, revision: 0, submit: true }
  });
  assert.equal(guidanceRes.status, 422);
  assert.equal(guidanceRes.body.code, 'POLICY_CONFLICT');
});

test('offline snapshot keeps ARAL available for attendance scheduling while excluding it from academic grading rules', async () => {
  const { app, invoke } = createExpressHarness();
  const schoolId = '00000000-0000-4000-8000-000000000001';
  const teacherId = '00000000-0000-4000-8000-000000000010';
  const yearId = '11111111-1111-4111-8111-111111111111';
  const deptId = '22222222-2222-4222-8222-222222222222';
  const engId = '33333333-3333-4333-8333-333333333333';
  const aralId = '33333333-3333-4333-8333-333333333334';

  const pool = {
    async query(sql) {
      if (sql.includes('FROM schools')) return { rows: [{
        schoolId, schoolCode: 'MNCHS', schoolName: 'Test School', brandColor: '#1d4ed8',
        hasLogo: false, calendarException: null, operatingDays: []
      }], rowCount: 1 };
      if (sql.includes('FROM class_periods p') && sql.includes('authorizedToday')) {
        return {
          rows: [
            { periodId: 'p-eng', periodName: 'Period 1', subjectName: 'English 8', subjectCategory: 'ACADEMIC_SUBJECT', gradeLevel: 'Grade 8', section: 'Abueva', startTime: '08:00', endTime: '09:00', classroom: '101', authorizedToday: true, isAssignedTeacher: true },
            { periodId: 'p-aral', periodName: 'Period 6', subjectName: 'ARAL Reading', subjectCategory: 'LEARNING_INTERVENTION', gradeLevel: 'Grade 8', section: 'Abueva', startTime: '14:00', endTime: '15:00', classroom: 'Reading Lab', authorizedToday: true, isAssignedTeacher: true }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('FROM school_years')) return { rows: [{ id: yearId, label: '2026-2027', start: 2026 }], rowCount: 1 };
      if (sql.includes('FROM class_periods p') && sql.includes('EXISTS(SELECT 1 FROM teacher_period_assignments')) {
        return {
          rows: [
            { grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptId, subjectId: engId, subjectCategory: 'ACADEMIC_SUBJECT', departmentName: 'English', teaches: true, advises: false },
            { grade: 'Grade 8', section: 'Abueva', subject: 'ARAL Reading', dept: deptId, subjectId: aralId, subjectCategory: 'LEARNING_INTERVENTION', departmentName: 'English', teaches: true, advises: false }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('WITH catalog AS')) {
        return {
          rows: [
            { department_id: deptId, subject_id: engId, name: 'English 8', subject_category: 'ACADEMIC_SUBJECT', canonical: true },
            { department_id: deptId, subject_id: aralId, name: 'ARAL Reading', subject_category: 'LEARNING_INTERVENTION', canonical: true }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('WITH learners AS MATERIALIZED')) {
        return { rows: [{ rawKey: 'Grade 8||Abueva', students: [{ studentId: 'STU-1', fullName: 'DELA CRUZ, JUAN' }] }], rowCount: 1 };
      }
      if (sql.includes('FROM student_enrollments')) return { rows: [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }], rowCount: 1 };
      if (sql.includes('FROM jhs_grading_rules')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM jhs_class_records')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    }
  };

  registerOfflineSyncRoutes(app, pool, passAuth);
  const res = await invoke('GET', '/api/offline/snapshot', {
    auth: { type: 'SCHOOL_USER', schoolId, userId: teacherId, role: 'TEACHER', displayName: 'Teacher Test', username: 'teacher1' }
  });
  assert.equal(res.status, 200);
  const teacherSnap = res.body.data.teacher;
  const aralPeriod = teacherSnap.periods.find(p => p.subjectName === 'ARAL Reading');
  assert.ok(aralPeriod, 'ARAL must remain present in offline teacher attendance periods');
  assert.equal(aralPeriod.subjectCategory, 'LEARNING_INTERVENTION');

  const aralEcrClass = teacherSnap.jhsEcr.classes.find(c => c.subject === 'ARAL Reading');
  assert.ok(aralEcrClass);
  assert.equal(aralEcrClass.subjectCategory, 'LEARNING_INTERVENTION');
  assert.equal(aralEcrClass.requiresAcademicGrades, false);
  const aralRecKey = `${yearId}|Grade 8|Abueva|${deptId}|${aralId}|1`;
  const aralRec = teacherSnap.jhsEcr.records[aralRecKey];
  assert.ok(aralRec, 'ARAL offline metadata stub should identify non-academic status offline');
  assert.equal(aralRec.requiresAcademicGrades, false);
  assert.equal(aralRec.weights, null);
  assert.equal(aralRec.subjectCategory, 'LEARNING_INTERVENTION');
  assert.deepEqual(aralRec.activities, []);
});

test('frontend UI/UX, badges, and service worker asset parity cover all unified portals', () => {
  const portalHtml = read('public/portal.html');
  const parentHtml = read('public/parent-portal.html');
  const studentHtml = read('public/student-portal.html');
  const sw = read('public/sw.js');
  const lifecycle = read('public/offline-lifecycle.js');
  const ecrUi = read('public/jhs-ecr-ui.js');
  const deptUi = read('public/department-workspace.js');

  for (const [name, html] of [['portal.html', portalHtml], ['parent-portal.html', parentHtml], ['student-portal.html', studentHtml]]) {
    assert.match(html, /\/subject-classification\.js\?v=1/, `${name} must load subject-classification.js?v=1`);
    assertCachedAsset(html, sw, 'subject-classification.js', { minimumVersion: 1 });
  }
  assertCacheRevisionAtLeast(sw, 566);
  assertCachedAsset(portalHtml, sw, 'leave-approval-inbox.js', { minimumVersion: 10 });
  assertCachedAsset(read('public/principal.html'), sw, 'leave-approval-inbox.js', { minimumVersion: 10 });
  assert.match(sw, /"\/subject-classification\.js\?v=1"/);
  assert.match(sw, /'\/subject-classification\.js'/);
  assert.match(lifecycle, /\/subject-classification\.js\?v=1/);

  // Intervention UI actions and labels
  assert.match(ecrUi, /Learning Intervention/);
  assert.match(ecrUi, /Guidance Program/);
  assert.match(ecrUi, /Record Assessment/);
  assert.match(ecrUi, /View Progress/);
  assert.match(ecrUi, /Record Attendance/);
  assert.match(ecrUi, /Add Intervention Notes/);
  assert.match(ecrUi, /\/api\/interventions\/progress/);
  assert.match(ecrUi, /\/api\/guidance\/assessments/);
  assert.match(deptUi, /subjectCategory/);
});

const isLocalDisposableTestDb = (() => {
  try {
    const u = new URL(process.env.DATABASE_URL || '');
    return ['localhost', '127.0.0.1'].includes(u.hostname) && /_test$/.test(u.pathname);
  } catch {
    return false;
  }
})();

test('PostgreSQL 17 end-to-end integration: reconciliation, preservation of history, intervention progress, guidance ratings, and SF9 finalization', {
  skip: !isLocalDisposableTestDb ? 'Set local disposable *_test DATABASE_URL to run live PostgreSQL integration checks' : false
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const schoolId = crypto.randomUUID();
  const otherSchoolId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const teacherId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const yearId = crypto.randomUUID();
  const deptEngId = crypto.randomUUID();
  const deptApId = crypto.randomUUID();
  const deptMathId = crypto.randomUUID();
  const deptSciId = crypto.randomUUID();
  const deptFilId = crypto.randomUUID();
  const deptVeId = crypto.randomUUID();
  const deptTleId = crypto.randomUUID();
  const deptMapehId = crypto.randomUUID();
  const spjProgramId = crypto.randomUUID();

  const studentId = `STU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const spjStudentId = `SPJ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  try {
    await runMigrations(pool, { log: () => {}, warn: () => {} });
    // 1. Seed isolated test school + second tenant school
    await pool.query(
      `INSERT INTO schools(school_id, school_code, school_name, active) VALUES
       ($1, $2, 'ARAL Integration Test HS', TRUE),
       ($3, $4, 'Other Tenant School', TRUE)`,
      [schoolId, 'ARAL' + schoolId.slice(0, 6).toUpperCase(), otherSchoolId, 'OTHR' + otherSchoolId.slice(0, 6).toUpperCase()]
    );
    const departments = [
      [deptEngId, 'ENG', 'English'],
      [deptApId, 'AP', 'Araling Panlipunan'],
      [deptMathId, 'MATH', 'Mathematics'],
      [deptSciId, 'SCI', 'Science'],
      [deptFilId, 'FIL', 'Filipino'],
      [deptVeId, 'VE', 'Values Education'],
      [deptTleId, 'TLE', 'TLE'],
      [deptMapehId, 'MAPEH', 'MAPEH']
    ];
    for (const [deptId, code, name] of departments) {
      await pool.query(
        `INSERT INTO school_departments(department_id, school_id, department_code, department_name, active)
         VALUES ($1, $2, $3, $4, TRUE)`,
        [deptId, schoolId, code, name]
      );
    }
    await pool.query(
      `INSERT INTO school_users(user_id, school_id, username, display_name, role, department_id, teacher_designations, password_hash, active) VALUES
       ($1, $4, $5, 'Admin Test', 'SCHOOL_ADMIN', $8, '{}'::text[], 'hash', TRUE),
       ($2, $4, $6, 'Teacher Adviser', 'TEACHER', $8, ARRAY['CLASS_ADVISER','SUBJECT_TEACHER']::text[], 'hash', TRUE),
       ($3, $4, $7, 'Principal Test', 'PRINCIPAL', $8, '{}'::text[], 'hash', TRUE)`,
      [
        adminId, teacherId, principalId, schoolId,
        'admin_' + schoolId.slice(0, 6),
        'teacher_' + schoolId.slice(0, 6),
        'principal_' + schoolId.slice(0, 6),
        deptEngId
      ]
    );
    await pool.query(
      `INSERT INTO school_years(school_year_id, school_id, school_year_label, start_date, end_date, status)
       VALUES ($1, $2, '2026-2027', '2026-06-01', '2027-03-31', 'ACTIVE')`,
      [yearId, schoolId]
    );

    // Create subjects — intentionally misclassify ARAL Reading & Home Guidance as ACADEMIC_SUBJECT to test reconciliation!
    const subjectDefs = [
      ['Filipino', deptFilId, 'ACADEMIC_SUBJECT'],
      ['English', deptEngId, 'ACADEMIC_SUBJECT'],
      ['Mathematics', deptMathId, 'ACADEMIC_SUBJECT'],
      ['Science', deptSciId, 'ACADEMIC_SUBJECT'],
      ['Araling Panlipunan', deptApId, 'ACADEMIC_SUBJECT'],
      ['Values Education', deptVeId, 'ACADEMIC_SUBJECT'],
      ['Technology and Livelihood Education', deptTleId, 'ACADEMIC_SUBJECT'],
      ['MAPEH', deptMapehId, 'ACADEMIC_SUBJECT'],
      ['Journalism', deptEngId, 'ACADEMIC_SUBJECT'],
      ['ARAL Reading', deptEngId, 'ACADEMIC_SUBJECT'], // misclassified on purpose
      ['Home Guidance', deptVeId, 'ACADEMIC_SUBJECT'], // misclassified on purpose
      ['Remedial Reading', deptEngId, 'ACADEMIC_SUBJECT'] // ambiguous on purpose
    ];
    const subjectIds = {};
    for (const [name, deptId, cat] of subjectDefs) {
      const id = crypto.randomUUID();
      subjectIds[name] = { id, deptId };
      await pool.query(
        `INSERT INTO school_subjects(subject_id, school_id, department_id, subject_name, subject_category, active)
         VALUES ($1, $2, $3, $4, $5, TRUE)`,
        [id, schoolId, deptId, name, cat]
      );
    }

    // Enroll regular learner (Grade 8 Rizal) and SPJ learner (Grade 7 Tuvera)
    await pool.query(
      `INSERT INTO students(school_id, student_id, full_name, grade_level, section, sex, birth_date, lrn, parent_mobile, active) VALUES
       ($1, $2, 'SANTOS, ELENA', 'Grade 8', 'Rizal', 'FEMALE', '2012-08-14', '109876543210', '+639171234567', TRUE),
       ($1, $3, 'REYES, MARCO', 'Grade 7', 'Tuvera', 'MALE', '2013-05-20', '109876543211', '+639171234568', TRUE)`,
      [schoolId, studentId, spjStudentId]
    );
    const enroll1 = crypto.randomUUID();
    const enroll2 = crypto.randomUUID();
    await pool.query(
      `INSERT INTO student_enrollments(enrollment_id, school_id, school_year_id, student_id, grade_level, section, enrollment_date, enrollment_status) VALUES
       ($1, $3, $4, $5, 'Grade 8', 'Rizal', '2026-06-01', 'ENROLLED'),
       ($2, $3, $4, $6, 'Grade 7', 'Tuvera', '2026-06-01', 'ENROLLED')`,
      [enroll1, enroll2, schoolId, yearId, studentId, spjStudentId]
    );
    await pool.query(
      `INSERT INTO special_program_types(program_type_id, school_id, program_code, program_name, active)
       VALUES ($1, $2, 'SPJ', 'Special Program in Journalism', TRUE)`,
      [spjProgramId, schoolId]
    );
    await pool.query(
      `INSERT INTO student_special_programs(student_program_id, school_id, student_id, school_year_id, enrollment_id, program_type_id, is_primary, start_date, status)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, '2026-06-01', 'ACTIVE')`,
      [crypto.randomUUID(), schoolId, spjStudentId, yearId, enroll2, spjProgramId]
    );
    await pool.query(
      `INSERT INTO class_adviser_assignments(assignment_id, school_id, grade_level, section, adviser_user_id, assigned_by) VALUES
       ($1, $3, 'Grade 8', 'Rizal', $4, $5),
       ($2, $3, 'Grade 7', 'Tuvera', $4, $5)`,
      [crypto.randomUUID(), crypto.randomUUID(), schoolId, teacherId, adminId]
    );

    // Schedule all academic subjects + ARAL Reading + Home Guidance for Grade 7 Tuvera and Grade 8 Rizal
    let aralPeriodRizal = null;
    for (const [grade, section, subjects] of [
      ['Grade 8', 'Rizal', ['Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan', 'Values Education', 'Technology and Livelihood Education', 'MAPEH', 'ARAL Reading', 'Home Guidance']],
      ['Grade 7', 'Tuvera', ['Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan', 'Values Education', 'Technology and Livelihood Education', 'MAPEH', 'Journalism', 'ARAL Reading', 'Home Guidance']]
    ]) {
      let idx = 1;
      for (const name of subjects) {
        const periodId = crypto.randomUUID();
        if (grade === 'Grade 8' && name === 'ARAL Reading') aralPeriodRizal = periodId;
        const { id: subjId, deptId } = subjectIds[name];
        await pool.query(
          `INSERT INTO class_periods(period_id, school_id, department_id, subject_id, period_name, subject_name, grade_level, section, start_time, end_time, grace_minutes, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '08:00', '09:00', 10, TRUE)`,
          [periodId, schoolId, deptId, subjId, `P${idx++}`, name, grade, section]
        );
        await pool.query(
          `INSERT INTO class_period_days(school_id, period_id, weekday) VALUES ($1, $2, 1)`,
          [schoolId, periodId]
        );
        await pool.query(
          `INSERT INTO teacher_period_assignments(assignment_id, school_id, period_id, teacher_user_id) VALUES ($1, $2, $3, $4)`,
          [crypto.randomUUID(), schoolId, periodId, teacherId]
        );
      }
    }

    // Seed historical submitted grades for all 8 academic subjects + SPJ, PLUS an accidental historical jhs_class_records row on ARAL Reading
    for (const [grade, section, stu, academicList] of [
      ['Grade 8', 'Rizal', studentId, ['Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan', 'Values Education', 'Technology and Livelihood Education', 'MAPEH']],
      ['Grade 7', 'Tuvera', spjStudentId, ['Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan', 'Values Education', 'Technology and Livelihood Education', 'MAPEH', 'Journalism']]
    ]) {
      for (const name of academicList) {
        const { deptId } = subjectIds[name];
        for (const term of [1, 2, 3]) {
          await pool.query(
            `INSERT INTO jhs_class_records(school_id, year_id, grade, section, department_id, subject, term, revision, activities, submitted)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 1, '[]'::jsonb, $8::jsonb)`,
            [schoolId, yearId, grade, section, deptId, name, term, JSON.stringify({ [stu]: 92 })]
          );
        }
      }
    }
    // Historical ARAL record (must NEVER be silently deleted during reconciliation)
    await pool.query(
      `INSERT INTO jhs_class_records(school_id, year_id, grade, section, department_id, subject, term, revision, activities, submitted)
       VALUES ($1, $2, 'Grade 8', 'Rizal', $3, 'ARAL Reading', 1, 1, '[]'::jsonb, NULL)`,
      [schoolId, yearId, deptEngId]
    );

    // Seed real ARAL attendance (1 QR event + 1 manual mark) to verify intervention attendance aggregation
    await pool.query(
      `INSERT INTO attendance_events(event_id, school_id, device_id, student_id, attendance_scope, period_id, school_date, occurred_at_device, event_type, recorded_by_user_id)
       VALUES ($1, $2, 'DEV-1', $3, 'CLASS', $4, '2026-07-06', '2026-07-06T08:05:00+08:00', 'TIME_IN', $5)`,
      [crypto.randomUUID(), schoolId, studentId, aralPeriodRizal, teacherId]
    );
    await pool.query(
      `INSERT INTO manual_attendance_marks(school_id, period_id, student_id, school_date, status, marked_by)
       VALUES ($1, $2, $3, '2026-07-13', 'LATE', $4)`,
      [schoolId, aralPeriodRizal, studentId, teacherId]
    );

    // Register real route modules against live PG17 pool
    const { app, invoke } = createExpressHarness();
    registerSubjectManagementRoutes(app, pool, passAuth);
    registerInterventionProgressRoutes(app, pool, passAuth);
    registerEcr(app, pool, passAuth);
    registerSf9(app, pool, passAuth);
    registerOfflineSyncRoutes(app, pool, passAuth);

    const adminAuth = { type: 'SCHOOL_USER', schoolId, userId: adminId, role: 'SCHOOL_ADMIN', departmentId: null };
    const teacherAuth = { type: 'SCHOOL_USER', schoolId, userId: teacherId, role: 'TEACHER', displayName: 'Teacher Adviser', departmentId: null };
    const otherTenantAuth = { type: 'SCHOOL_USER', schoolId: otherSchoolId, userId: crypto.randomUUID(), role: 'SCHOOL_ADMIN', departmentId: null };

    // 2. Run classification review & transactional idempotent reconciliation
    const reviewBefore = await invoke('GET', '/api/subjects/classification-review', { auth: adminAuth });
    assert.equal(reviewBefore.status, 200);
    assert.equal(reviewBefore.body.summary.reconciliationRecommended, 2, 'ARAL Reading and Home Guidance should be flagged for reconciliation');
    assert.equal(reviewBefore.body.summary.ambiguousForReview, 1, 'Remedial Reading should be flagged as ambiguous');

    const recon1 = await invoke('POST', '/api/subjects/reconcile-classifications', { auth: adminAuth, body: {} });
    assert.equal(recon1.status, 200);
    assert.equal(recon1.body.reconciledCount, 2);
    assert.equal(recon1.body.ambiguous.length, 1);
    assert.equal(recon1.body.ambiguous[0].subjectName, 'Remedial Reading');

    // Second run must be idempotent (0 updates)
    const recon2 = await invoke('POST', '/api/subjects/reconcile-classifications', { auth: adminAuth, body: {} });
    assert.equal(recon2.status, 200);
    assert.equal(recon2.body.reconciledCount, 0);

    // Verify DB state: historical jhs_class_records untouched, audit_logs recorded, no duplicates created
    const histCheck = await pool.query(
      `SELECT count(*)::int AS c FROM jhs_class_records WHERE school_id=$1 AND subject='ARAL Reading'`,
      [schoolId]
    );
    assert.equal(histCheck.rows[0].c, 1, 'Historical ARAL class record must be preserved, never deleted');
    const auditCheck = await pool.query(
      `SELECT count(*)::int AS c FROM audit_logs WHERE school_id=$1 AND action='SUBJECT_CATEGORY_RECONCILED'`,
      [schoolId]
    );
    assert.equal(auditCheck.rows[0].c, 2, 'Audit log must record both reconciliations');
    const subjCount = await pool.query(
      `SELECT count(*)::int AS c FROM school_subjects WHERE school_id=$1`,
      [schoolId]
    );
    assert.equal(subjCount.rows[0].c, subjectDefs.length, 'No duplicate subjects created');

    // 3. Test unauthorized academic grade submission for reconciled ARAL -> HTTP 422 POLICY_CONFLICT
    const rejectAral = await invoke('POST', '/api/jhs-ecr/record', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal',
        dept: deptEngId, subjectId: subjectIds['ARAL Reading'].id, subject: 'ARAL Reading',
        term: 1, revision: 1, submit: true
      }
    });
    assert.equal(rejectAral.status, 422);
    assert.equal(rejectAral.body.code, 'POLICY_CONFLICT');

    // 4. Test integrated ARAL intervention progress monitoring + attendance aggregation + optimistic locking + tenant isolation
    const intGet1 = await invoke('GET', '/api/interventions/progress', {
      auth: teacherAuth,
      query: { year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['ARAL Reading'].id }
    });
    assert.equal(intGet1.status, 200);
    assert.equal(intGet1.body.learners.length, 1);
    assert.equal(intGet1.body.learners[0].attendance.present, 1);
    assert.equal(intGet1.body.learners[0].attendance.late, 1);
    assert.equal(intGet1.body.learners[0].attendance.attended, 2);
    assert.equal(intGet1.body.learners[0].attendance.totalSessions, 2);
    assert.equal(intGet1.body.learners[0].attendance.participationRate, 100);

    const intSave1 = await invoke('POST', '/api/interventions/progress', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['ARAL Reading'].id,
        studentId, revision: 0,
        targetCompetencies: 'Reading fluency and literal comprehension',
        baselineAssessment: { stage: 'BASELINE', tool: 'Phil-IRI', score: 14, maxScore: 40, proficiencyLevel: 'Frustration', assessedDate: '2026-06-20' },
        assessment: { stage: 'MIDLINE', tool: 'Phil-IRI', score: 34, maxScore: 40, proficiencyLevel: 'Independent', assessedDate: '2026-11-15' },
        note: {
          observation: 'Consistent attendance and strong decoding improvement.',
          recommendation: 'Recommend collaborative exit conference with adviser and parent.'
        },
        interventionStatus: INTERVENTION_STATUSES.ELIGIBLE_FOR_EXIT,
        statusRationale: 'Reached independent reading level on Midline Phil-IRI.'
      }
    });
    assert.equal(intSave1.status, 200);
    assert.equal(intSave1.body.record.revision, 1);
    assert.equal(intSave1.body.record.summary.scoreDelta, 20);
    assert.equal(intSave1.body.record.interventionStatus, 'ELIGIBLE_FOR_EXIT');
    assert.equal(intSave1.body.record.teacherNotes.length, 1);

    // Stale revision conflict -> 409
    const intConflict = await invoke('POST', '/api/interventions/progress', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['ARAL Reading'].id,
        studentId, revision: 0, note: { observation: 'Stale overwrite attempt' }
      }
    });
    assert.equal(intConflict.status, 409);

    // Calling intervention API on an academic subject -> 422 POLICY_CONFLICT
    const intWrongCategory = await invoke('GET', '/api/interventions/progress', {
      auth: teacherAuth,
      query: { year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['English'].id }
    });
    assert.equal(intWrongCategory.status, 422);

    // Cross-school tenant isolation -> 403/404 (never leaks another school's data)
    const crossTenant = await invoke('GET', '/api/interventions/progress', {
      auth: otherTenantAuth,
      query: { year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['ARAL Reading'].id }
    });
    assert.ok([403, 404].includes(crossTenant.status), `Cross-tenant must fail closed, got ${crossTenant.status}`);

    // Confirm ARAL assessment NEVER wrote into jhs_class_records
    const ecrStillClean = await pool.query(
      `SELECT submitted FROM jhs_class_records WHERE school_id=$1 AND subject='ARAL Reading'`,
      [schoolId]
    );
    assert.equal(ecrStillClean.rows[0].submitted, null, 'ARAL assessment must never enter academic grading engine');

    // 5. Test Homeroom Guidance descriptive ratings (NO/NI/D/SD/DC only) + optimistic locking
    const guidBad = await invoke('POST', '/api/guidance/assessments', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['Home Guidance'].id,
        term: 1, studentId, revision: 0, overallRating: '95'
      }
    });
    assert.equal(guidBad.status, 400, 'Homeroom Guidance must reject numerical ratings');

    const guidGood = await invoke('POST', '/api/guidance/assessments', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['Home Guidance'].id,
        term: 1, studentId, revision: 0, overallRating: 'SD',
        domainRatings: { personalSocial: 'SD', academic: 'DC' },
        observations: 'Demonstrates strong peer collaboration.'
      }
    });
    assert.equal(guidGood.status, 200);
    assert.equal(guidGood.body.savedCount, 1);

    const guidGet = await invoke('GET', '/api/guidance/assessments', {
      auth: teacherAuth,
      query: { year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['Home Guidance'].id, term: 1 }
    });
    assert.equal(guidGet.status, 200);
    assert.ok(GUIDANCE_RATING_CODES.includes(guidGet.body.learners[0].overallRating));
    assert.equal(guidGet.body.learners[0].overallRating, 'SD');
    assert.equal(guidGet.body.learners[0].domainRatings.academic, 'DC');
    assert.equal(guidGet.body.learners[0].revision, 1);

    const guidConflict = await invoke('POST', '/api/guidance/assessments', {
      auth: teacherAuth,
      body: {
        year: yearId, grade: 'Grade 8', section: 'Rizal', subjectId: subjectIds['Home Guidance'].id,
        term: 1, studentId, revision: 0, overallRating: 'D'
      }
    });
    assert.equal(guidConflict.status, 409, 'Homeroom Guidance must reject stale revision overwrites');

    // 6. Test SF9 comments, sharing/finalization, and Excel export for regular learner with ARAL & Home Guidance
    const sf9Regular = await invoke('GET', '/api/jhs-ecr/sf9/comments', {
      auth: teacherAuth,
      query: { year: yearId, student: studentId }
    });
    assert.equal(sf9Regular.status, 200, 'Regular Grade 8 SF9 load must succeed');
    assert.equal(sf9Regular.body.progress.review.length, 0, 'Regular Grade 8 must have zero missing-grade review items for ARAL/Guidance');
    assert.equal(sf9Regular.body.progress.average, 92, 'Regular Grade 8 General Average must be 92');
    assert.equal(sf9Regular.body.progress.honors.eligible, true);
    assert.equal(sf9Regular.body.progress.interventions.length, 1, 'Should expose separate adviser intervention summary');
    assert.equal(sf9Regular.body.progress.interventions[0].interventionStatus, 'ELIGIBLE_FOR_EXIT');
    assert.equal(sf9Regular.body.progress.interventions[0].attendance.attended, 2);
    assert.equal(sf9Regular.body.progress.guidancePrograms.length, 1, 'Should expose separate adviser guidance summary');
    assert.equal(sf9Regular.body.progress.guidancePrograms[0].terms[0], 'SD');

    // Finalize / share Term 1 SF9 report — must NOT be blocked by ARAL or Home Guidance!
    const shareRes = await invoke('POST', '/api/jhs-ecr/sf9/share', {
      auth: teacherAuth,
      body: { year: yearId, student: studentId, term: 1 }
    });
    assert.equal(shareRes.status, 200, `Regular Grade 8 SF9 share/finalization must succeed without ARAL academic grades, got ${JSON.stringify(shareRes.body)}`);

    // Export SF9 Excel and verify ARAL & Home Guidance do not appear
    const exportRes = await invoke('GET', '/api/jhs-ecr/sf9/export', {
      auth: teacherAuth,
      query: { year: yearId, student: studentId }
    });
    assert.equal(exportRes.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportRes.body);
    const text = [];
    wb.eachSheet(ws => ws.eachRow(r => r.eachCell(c => { if (c.value != null) text.push(typeof c.value === 'object' ? JSON.stringify(c.value) : String(c.value)); })));
    assert.doesNotMatch(text.join('\n'), /ARAL Reading|Home Guidance/i, 'Regular Grade 8 SF9 Excel export must exclude ARAL and Home Guidance');

    // Special-program learner in a non-MNCHS school: ARAL & Home Guidance must still stay out of review and Excel export,
    // while unmapped academic subjects (Journalism) stay visible for explicit school policy review without guessing.
    const sf9Spj = await invoke('GET', '/api/jhs-ecr/sf9/comments', {
      auth: teacherAuth,
      query: { year: yearId, student: spjStudentId }
    });
    assert.equal(sf9Spj.status, 200, 'SPJ Grade 7 SF9 load must succeed');
    assert.equal(
      sf9Spj.body.progress.review.some(item => /ARAL|Guidance/i.test(item.subject || '')),
      false,
      'SPJ learner review list must never include ARAL or Home Guidance'
    );
    assert.equal(sf9Spj.body.progress.interventions.length, 1);
    assert.equal(sf9Spj.body.progress.guidancePrograms.length, 1);

    // Open a clean synthetic record after checking all submitted-report fixtures.
    await pool.query(`DELETE FROM jhs_class_records WHERE school_id=$1 AND year_id=$2
      AND grade='Grade 8' AND section='Rizal' AND subject='English' AND term=3`, [schoolId, yearId]);
    const draft = {
      year: yearId, grade: 'Grade 8', section: 'Rizal', subject: 'English', dept: deptEngId,
      subjectId: subjectIds.English.id, term: 3, revision: 0, policyVersion: 'DO-015-2026',
      operationId: crypto.randomUUID(), offlineDraft: true, submit: false,
      activity: {id: crypto.randomUUID(), title: 'Draft written work', kind: 0, max: 10, scores: {[studentId]: 0}}
    };
    const saved = await invoke('POST', '/api/jhs-ecr/record', {auth: teacherAuth, body: draft});
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const payloadSha256 = crypto.createHash('sha256').update(JSON.stringify([
      yearId, 'Grade 8', 'Rizal', 'English', deptEngId, draft.subjectId, 3, 'DO-015-2026', 0, draft.activity
    ])).digest('hex');
    assert.deepEqual(saved.body.receipt, {
      schoolId, accountId: teacherId, operationId: draft.operationId, operationType: 'JHS_ECR_ACTIVITY',
      receiptId: saved.body.receiptId, outcome: 'ACCEPTED', payloadSha256
    });
    const lookup = auth => invoke('GET', '/api/offline/receipts/:operationId', {
      auth, params: {operationId: draft.operationId}
    });
    const recovered = await lookup(teacherAuth);
    assert.equal(recovered.body.confirmed, true);
    for (const [field, value] of Object.entries(saved.body.receipt)) assert.equal(recovered.body.receipt[field], value);
    assert.deepEqual((await lookup(adminAuth)).body, {confirmed: false});
    assert.deepEqual((await lookup(otherTenantAuth)).body, {confirmed: false});
    const replay = await invoke('POST', '/api/jhs-ecr/record', {auth: teacherAuth, body: draft});
    assert.equal(replay.body.duplicate, true);
    assert.deepEqual(replay.body.receipt, saved.body.receipt);
    const changed = await invoke('POST', '/api/jhs-ecr/record', {
      auth: teacherAuth, body: {...draft, activity: {...draft.activity, scores: {[studentId]: 10}}}
    });
    assert.equal(changed.status, 409);
    const persisted = await pool.query(`SELECT revision,submitted,activities FROM jhs_class_records
      WHERE school_id=$1 AND year_id=$2 AND grade='Grade 8' AND section='Rizal' AND subject='English' AND term=3`, [schoolId, yearId]);
    assert.equal(persisted.rows[0].revision, 1);
    assert.equal(persisted.rows[0].submitted, null);
    assert.equal(persisted.rows[0].activities[0].scores[studentId], 0);
  } finally {
    await pool.query('DELETE FROM schools WHERE school_id = ANY($1::uuid[])', [[schoolId, otherSchoolId]]).catch(() => {});
    await pool.end();
  }
});
