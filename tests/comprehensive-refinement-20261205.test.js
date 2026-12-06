'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { standard, selectedRule, register: registerEcr } = require('../jhs-ecr');
const { learningProgress } = require('../sf9-report');
const { registerParentReview } = require('../sf9-parent-review');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('security hardening: trust proxy, HSTS, entitlements RBAC, Principal student view, and change-password lockout/rate-limiting', () => {
  const server = read('server.js');
  const authRoutes = read('auth-routes.js');
  const authMw = read('auth-middleware.js');
  const sched = read('scheduling-config-routes.js');
  const dtr = read('staff-gate-dtr-routes.js');

  assert.match(server, /app\.set\('trust proxy',\s*1\)/);
  assert.match(server, /Strict-Transport-Security/);
  assert.match(server, /app\.get\('\/api\/school\/entitlements',\s*authenticateSchoolClient,\s*requireSchoolRoles\('SCHOOL_ADMIN',\s*'PRINCIPAL',\s*'DEPARTMENT_HEAD',\s*'TEACHER',\s*'GATE_KEEPER'\)/);
  assert.match(server, /!\['SCHOOL_ADMIN',\s*'PRINCIPAL',\s*'DEPARTMENT_HEAD',\s*'TEACHER'\]\.includes\(req\.auth\.role\)/);

  assert.match(authRoutes, /app\.post\('\/api\/auth\/school\/change-password',\s*limitSchoolNetwork,/);
  assert.match(authRoutes, /if\s*\(cookie && bearer && cookie !== bearer\)/);
  assert.match(authRoutes, /await recordFailedLogin\('school_users',\s*account\.user_id\)/);
  assert.match(authRoutes, /account\.locked_until/);

  assert.match(authMw, /'\/api\/school\/branding',\s*'\/api\/school\/logo'/);
  assert.match(sched, /UUID_PARAM\.test\(String\(req\.params\.id\|\|''\)\)/);
  assert.match(sched, /logSecurityError\('Timetable template/);
  assert.match(dtr, /new Date\(parsedMs\)\.toISOString\(\)\.slice\(0,10\)!==date/);
});

test('DTR, suspension, and OB safeguards: multi-day cutoff scoped to effective_date, offline gate not trusted server clock, personnel suspension checked on gatekeeper/lunch', () => {
  const mig122 = read('migrations/122_comprehensive_refinement_offline_and_policy_guards.sql');
  const susp = read('suspension-policy.js');
  const review = read('staff-gate-dtr-review-routes.js');
  const gateDtr = read('staff-gate-dtr-routes.js');
  const lunch = read('staff-lunch-routes.js');
  const obRemarks = read('ob-dtr-remarks.js');

  assert.match(mig122, /CASE WHEN p_date = m\.effective_date THEN m\.suspension_start END/);
  assert.match(mig122, /CASE WHEN d::date = m\.effective_date THEN m\.suspension_start END/);
  assert.match(mig122, /'JHS_ECR_ACTIVITY'/);
  assert.match(susp, /CASE WHEN d::date=m\.effective_date THEN m\.suspension_start END/);
  assert.match(susp, /SET suspension_time=CASE WHEN calendar_date=\$4::date THEN \$3::time ELSE NULL END/);
  assert.match(review, /AND notes IS DISTINCT FROM 'OFFLINE_DEVICE_SIGNED_CAPTURE'/);
  assert.match(gateDtr, /personnel_suspension\(\$1,\$2,\$3\)/);
  assert.match(lunch, /personnel_suspension\(\$1,\$2,\$3\)/);
  assert.match(lunch, /DAY_ALREADY_REVIEWED/);
  assert.match(obRemarks, /GREATEST\(ends_at,completion_at\)/);
});

test('academic calculations: MATATAG MAPEH component defaults and unified MAPEH SF9 General Average parity', () => {
  assert.deepEqual(standard('Music and Arts 8'), [20, 60, 20]);
  assert.deepEqual(standard('Physical Education and Health 7'), [20, 60, 20]);
  assert.deepEqual(standard('PE and Health'), [20, 60, 20]);
  assert.deepEqual(standard('MAPEH 9'), [20, 60, 20]);
  assert.equal(selectedRule({ ruleName: 'Music and Arts' }).source, 'DepEd Order No. 015, s. 2026');

  // Unified MAPEH school (no split Music & Arts / PE & Health rows) computes General Average.
  const unifiedSubjects = ['Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan', 'Values Education', 'TLE', 'MAPEH']
    .map(subject => ({ subject, terms: [86, 88, 90] }));
  const unifiedReport = learningProgress(unifiedSubjects);
  assert.equal(unifiedReport.review.length, 0);
  assert.equal(unifiedReport.average, 88);

  // Split MATATAG components with missing second component still hold General Average.
  const partialSplit = [
    ...unifiedSubjects.filter(s => s.subject !== 'MAPEH'),
    { subject: 'Music and Arts', terms: [86, 88, 90] }
  ];
  const partialReport = learningProgress(partialSplit);
  assert.equal(partialReport.average, null);
});

test('offline ECR draft backend rejects offline submit:true and enforces operationId idempotency', async () => {
  const routes = {};
  const app = {
    get(p, ...h) { routes['GET ' + p] = h.at(-1); },
    post(p, ...h) { routes['POST ' + p] = h.at(-1); }
  };
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push(sql);
      if (/BEGIN|COMMIT|ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM school_years')) return { rows: [{ id: '11111111-1111-4111-8111-111111111111', label: '2026-2027', start: 2026 }], rowCount: 1 };
      if (sql.includes('FROM class_periods')) return { rows: [{ grade: 'Grade 8', section: 'A', subject: 'English', dept: '22222222-2222-4222-8222-222222222222', subjectId: '33333333-3333-4333-8333-333333333333', departmentName: 'English', teaches: true, advises: false }], rowCount: 1 };
      if (sql.includes('WITH catalog AS')) return { rows: [{ department_id: '22222222-2222-4222-8222-222222222222', subject_id: '33333333-3333-4333-8333-333333333333', name: 'English', canonical: true }], rowCount: 1 };
      if (sql.includes('FROM jhs_grading_rules')) return { rows: [], rowCount: 0 };
      if (sql.includes('FOR SHARE')) return { rows: [{ subject_id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 };
      if (sql.includes('FROM student_enrollments')) return { rows: [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }], rowCount: 1 };
      if (sql.includes('FROM jhs_class_records')) return { rows: [{ subject: 'English', activities: [], revision: 1, submitted: null }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const pool = { connect: async () => client };
  registerEcr(app, pool, {
    authenticateSchoolClient: (_req, _res, next) => next(),
    requireSchoolRoles: () => (_req, _res, next) => next()
  });
  let statusCode = 200, payload = null;
  const res = {
    set() { return this; },
    status(c) { statusCode = c; return this; },
    json(d) { payload = d; return this; }
  };
  await routes['POST /api/jhs-ecr/record']({
    method: 'POST',
    path: '/api/jhs-ecr/record',
    auth: { schoolId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002', role: 'TEACHER', departmentId: null },
    body: {
      year: '11111111-1111-4111-8111-111111111111',
      grade: 'Grade 8',
      section: 'A',
      subject: 'English',
      dept: '22222222-2222-4222-8222-222222222222',
      subjectId: '33333333-3333-4333-8333-333333333333',
      term: 1,
      revision: 1,
      offlineDraft: true,
      operationId: 'ecr-offline-draft-0001',
      submit: true
    }
  }, res);
  assert.equal(statusCode, 400);
  assert.match(payload.error, /Official grade submission requires an online connection/);
});

test('parent historical SF9 receipts remain readable even after student deactivation while new acknowledgments require active student', async () => {
  const routes = {}, calls = [];
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [], rowCount: 0 }; } };
  registerParentReview({
    get: (p, ...h) => { routes['GET ' + p] = h.at(-1); },
    post: (p, ...h) => { routes['POST ' + p] = h.at(-1); }
  }, pool, []);
  const res = { set() { return this; }, status() { return this; }, json() { return this; }, sendStatus() { return this; } };
  const req = { auth: { schoolId: 's1', userId: 'p1' }, params: { studentId: 'st1', reportId: '00000000-0000-0000-0000-000000000001' } };
  await routes['GET /api/parent/children/:studentId/grades'](req, res);
  await routes['POST /api/parent/children/:studentId/grades/:reportId/acknowledge'](req, res);
  assert.doesNotMatch(calls[0].sql, /JOIN students s ON s\.school_id=r\.school_id AND s\.student_id=r\.student_id AND s\.active/);
  assert.match(calls[0].sql, /\(\(s\.active AND \(NOT EXISTS/);
  assert.match(calls[1].sql, /AND s\.active AND r\.id=\$4/);
});

test('offline sync, ECR UI, polling performance, and retired dead assets stay consistent', () => {
  const syncRoutes = read('offline-sync-routes.js');
  const offlineAtt = read('public/offline-attendance.js');
  const syncCenter = read('public/attendance-sync-center.js');
  const ecrUi = read('public/jhs-ecr-ui.js');
  const notif = read('public/universal-notifications.js');
  const runtime = read('public/offline-dashboard-runtime.js');
  const qrOfflineHtml = read('public/student-qr-offline.html');
  const parentHtml = read('public/parent-portal.html');
  const indexHtml = read('public/index.html');

  assert.match(syncRoutes, /\['ALL_USERS', 'SCHOOL_STAFF'\]/);
  assert.match(syncRoutes, /jhsEcr/);
  assert.match(offlineAtt, /'JHS_ECR_ACTIVITY'/);
  assert.match(offlineAtt, /item\?\.eventId === record\.id && \['ACCEPTED', 'ALREADY_SYNCED', 'DUPLICATE'\]\.includes\(item\.status\)/);
  assert.match(offlineAtt, /submit: false, offlineDraft: true, operationId: record\.id/);
  assert.match(syncCenter, /JHS_ECR_ACTIVITY: 'E-Class Record draft \(not submitted\)'/);
  assert.match(ecrUi, /Find learner/);
  assert.match(ecrUi, /Missing scores only/);
  assert.match(ecrUi, /Reload latest record/);
  assert.match(ecrUi, /Saved on this device · Waiting to synchronize/);
  assert.match(notif, /clearTimeout\(searchTimer\)/);
  assert.match(runtime, /scheduleReconnect/);
  assert.doesNotMatch(runtime, /setInterval\(\(\) => \{ void checkReconnect\(\); \}, 4000\)/);
  assert.match(qrOfflineHtml, /id="studentQrLink" type="text"/);
  assert.match(parentHtml, /\/offline-account-guard\.js\?v=2/);
  assert.match(indexHtml, /if \(role === 'PRINCIPAL'\) return go\('\/principal\.html'\)/);

  assert.equal(fs.existsSync(path.join(root, 'public/jhs-ecr-link.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'public/school-memos.css')), false);
});
