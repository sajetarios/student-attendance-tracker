'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { evaluateSubmissionReadiness, breakdown } = require('../public/jhs-grade-policy');
const { register: registerEcr } = require('../jhs-ecr');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('shared evaluateSubmissionReadiness accurately distinguishes zero scores, missing scores, empty rosters, special programs, and submitted records', () => {
  const roster = [
    { id: 'STU-1', name: 'ALVAREZ, SOFIA', sex: 'FEMALE' },
    { id: 'STU-2', name: 'BAUTISTA, GABRIEL', sex: 'MALE' }
  ];

  // 1. Empty roster + no activities -> enrollment & assessments incomplete; learner_scores & max_scores & term_grades inapplicable
  const empty = evaluateSubmissionReadiness({ roster: [], activities: [], weights: [20, 50, 30], submitted: null });
  assert.equal(empty.ready, false);
  assert.equal(empty.status, 'DRAFT');
  assert.equal(empty.checks.find(c => c.key === 'enrollment').status, 'incomplete');
  assert.equal(empty.checks.find(c => c.key === 'grading_rule').status, 'complete');
  assert.equal(empty.checks.find(c => c.key === 'assessments').status, 'incomplete');
  assert.equal(empty.checks.find(c => c.key === 'learner_scores').status, 'inapplicable');
  assert.equal(empty.checks.find(c => c.key === 'max_scores').status, 'inapplicable');
  assert.equal(empty.checks.find(c => c.key === 'term_grades').status, 'inapplicable');
  assert.equal(empty.completedCount, 1);
  assert.equal(empty.applicableCount, 3);

  // 2. Legitimate zero scores (0) are COMPLETE and READY to submit (never confused with missing!)
  const zeroActivities = [0, 1, 2, 3, 4].map(kind => ({
    id: `00000000-0000-4000-8000-00000000000${kind}`,
    title: `Comp ${kind}`,
    kind,
    max: 50,
    scores: { 'STU-1': 0, 'STU-2': 40 }
  }));
  const zeroReady = evaluateSubmissionReadiness({ roster, activities: zeroActivities, weights: [20, 50, 30], submitted: null });
  assert.equal(zeroReady.ready, true);
  assert.equal(zeroReady.status, 'READY');
  assert.equal(zeroReady.progressPercent, 100);
  assert.equal(breakdown(zeroActivities, 'STU-1', [20, 50, 30]).grade, 60);

  // 3. One missing learner score blocks readiness and identifies exact assessment gap
  const withMissing = zeroActivities.map((a, idx) => idx === 3 ? { ...a, scores: { 'STU-1': 0 } } : a);
  const missingRes = evaluateSubmissionReadiness({ roster, activities: withMissing, weights: [20, 50, 30], submitted: null });
  assert.equal(missingRes.ready, false);
  assert.equal(missingRes.status, 'DRAFT');
  const scoreCheck = missingRes.checks.find(c => c.key === 'learner_scores');
  assert.equal(scoreCheck.status, 'incomplete');
  assert.equal(scoreCheck.gaps.length, 1);
  assert.equal(scoreCheck.gaps[0].missingCount, 1);

  // 4. Special academic program with unconfirmed weights (null) cannot be ready even with all scores
  const specialUnconfirmed = evaluateSubmissionReadiness({ roster, activities: zeroActivities, weights: null, submitted: null });
  assert.equal(specialUnconfirmed.ready, false);
  assert.equal(specialUnconfirmed.checks.find(c => c.key === 'grading_rule').status, 'incomplete');

  // 5. Special academic program with confirmed custom weights (e.g. [20, 60, 20]) IS ready
  const specialConfirmed = evaluateSubmissionReadiness({ roster, activities: zeroActivities, weights: [20, 60, 20], submitted: null });
  assert.equal(specialConfirmed.ready, true);
  assert.equal(specialConfirmed.status, 'READY');

  // 6. Submitted record reports SUBMITTED and ready: false
  const submittedRes = evaluateSubmissionReadiness({ roster, activities: zeroActivities, weights: [20, 50, 30], submitted: { 'STU-1': 60, 'STU-2': 88 } });
  assert.equal(submittedRes.status, 'SUBMITTED');
  assert.equal(submittedRes.ready, false);
});

test('backend GET /api/jhs-ecr/record returns authoritative shared readiness and enrollmentDiagnostics without bypassing submit validation', async () => {
  const routes = {};
  const app = {
    get(p, ...h) { routes['GET ' + p] = h.at(-1); },
    post(p, ...h) { routes['POST ' + p] = h.at(-1); }
  };
  let mockRoster = [];
  const client = {
    async query(sql) {
      if (/BEGIN|COMMIT|ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM school_years')) return { rows: [{ id: '11111111-1111-4111-8111-111111111111', label: '2026-2027', start: 2026 }], rowCount: 1 };
      if (sql.includes('FROM class_periods')) return { rows: [{ grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: '22222222-2222-4222-8222-222222222222', subjectId: '33333333-3333-4333-8333-333333333333', departmentName: 'English', teaches: true, advises: false }], rowCount: 1 };
      if (sql.includes('WITH catalog AS')) return { rows: [{ department_id: '22222222-2222-4222-8222-222222222222', subject_id: '33333333-3333-4333-8333-333333333333', name: 'English 8', canonical: true }], rowCount: 1 };
      if (sql.includes('FROM jhs_grading_rules')) return { rows: [], rowCount: 0 };
      if (sql.includes('FOR SHARE')) return { rows: [{ subject_id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 };
      if (sql.includes('nonEnrolledInSection')) return { rows: [{ nonEnrolledInSection: 2, enrolledOtherYear: 5 }], rowCount: 1 };
      if (sql.includes('FROM student_enrollments')) return { rows: mockRoster, rowCount: mockRoster.length };
      if (sql.includes('FROM jhs_class_records')) return { rows: [{ subject: 'English 8', activities: [], revision: 1, submitted: null }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  registerEcr(app, { connect: async () => client }, {
    authenticateSchoolClient: (_req, _res, next) => next(),
    requireSchoolRoles: () => (_req, _res, next) => next()
  });

  const baseQuery = {
    year: '11111111-1111-4111-8111-111111111111',
    grade: 'Grade 8',
    section: 'Abueva',
    subject: 'English 8',
    dept: '22222222-2222-4222-8222-222222222222',
    subjectId: '33333333-3333-4333-8333-333333333333',
    term: '1'
  };
  const auth = { schoolId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002', role: 'TEACHER', departmentId: null };
  let code = 200, body = null;
  const res = { set() { return this; }, status(c) { code = c; return this; }, json(d) { body = d; return this; } };

  await routes['GET /api/jhs-ecr/record']({ method: 'GET', path: '/api/jhs-ecr/record', auth, query: baseQuery }, res);
  assert.equal(code, 200);
  assert.equal(body.readiness.status, 'DRAFT');
  assert.equal(body.readiness.ready, false);
  assert.deepEqual(body.enrollmentDiagnostics, { enrolledCount: 0, nonEnrolledInSection: 2, enrolledOtherYear: 5 });

  // Attempt POST submit with incomplete activities must be rejected server-side
  mockRoster = [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }];
  code = 200; body = null;
  await routes['POST /api/jhs-ecr/record']({ method: 'POST', path: '/api/jhs-ecr/record', auth, body: { ...baseQuery, term: 1, revision: 1, submit: true } }, res);
  assert.equal(code, 400);
  assert.match(body.error, /Complete every component and learner score/);
});

test('ECR UI/UX enhancement removes redundant Open assessments and vague Draft status while preserving architecture and offline integrity', () => {
  const ui = read('public/jhs-ecr-ui.js');
  const portalCss = read('public/jhs-ecr-portal.css');
  const registerCss = read('public/jhs-ecr-register.css');
  const html = read('public/portal.html');

  // 1. Weights always come from server r.weights, never hardcoded
  assert.match(ui, /r\.weights\[i\]\+'%'/);
  assert.match(ui, /r\.weights\[meta\.weightIndex\]\+'%'/);
  assert.doesNotMatch(ui, /['"](20|50|30|60)%['"]/);

  // 2. Meaningful statuses & removal of vague "Draft · Review requirements", bulky "Before submitting term grades", and redundant "Open assessments"
  assert.doesNotMatch(ui, /Draft · Review requirements/);
  assert.doesNotMatch(ui, /Before submitting term grades/);
  assert.doesNotMatch(ui, /Open assessments/);
  assert.match(ui, /'Ready to submit'/);
  assert.match(ui, /'Submitted'/);
  assert.match(ui, /'Submission readiness'/);

  // 3. Shared readiness validator & local-readiness guard
  assert.match(ui, /evaluateSubmissionReadiness/);
  assert.match(ui, /hasUnconfirmedLocalState/);
  assert.match(ui, /Local draft changes are not yet server-confirmed/);

  // 4. All 4 explicit offline sync states
  assert.match(ui, /'Saved locally'/);
  assert.match(ui, /Pending synchronization/);
  assert.match(ui, /'Synchronized'/);
  assert.match(ui, /'Synchronization failed'/);
  assert.match(ui, /Saved on this device · Waiting to synchronize/);

  // 5. Session-persistent Whole class / Group by sex view & learner numbering
  assert.match(ui, /attendigo\.ecr\.learnerView:/);
  assert.match(ui, /numberLearners/);

  // 6. Categorized error handling & auto-refresh
  assert.match(ui, /function classifyError\(error\)/);
  assert.match(ui, /kind:'permission'/);
  assert.match(ui, /kind:'connectivity'/);
  assert.match(ui, /autoRefreshTrigger/);

  // 7. Compact topbar clearance, sticky spreadsheet columns, mobile two-tier tabs, refined learner roster, dark mode & reduced motion
  assert.match(portalCss, /--ecr-topbar-clearance:124px/);
  assert.match(portalCss, /\.ecr-tab-label/);
  assert.match(ui, /ecr-tab-label/);
  assert.match(ui, /ecr-learner-avatar/);
  assert.match(ui, /ecr-learner-surname/);
  assert.match(registerCss, /\.ecr-subject-icon/);
  assert.match(registerCss, /\.ecr-learner-avatar/);
  assert.match(registerCss, /position:sticky;\s*right:0;/);
  assert.match(registerCss, /html\[data-ui-theme="dark"\],html\[data-theme="dark"\]/);
  assert.match(registerCss, /prefers-reduced-motion:reduce/);

  // 8. Aligned asset versions
  assert.match(html, /\/jhs-ecr-portal\.css\?v=7/);
  assert.match(html, /\/subject-classification\.js\?v=1/);
  assert.match(html, /\/jhs-grade-policy\.js\?v=aral-unified-1/);
  assert.match(ui, /\/jhs-ecr-register\.css\?v=20/);
});
