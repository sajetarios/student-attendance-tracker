'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('backend /api/offline/snapshot provisions complete teacher and department head jhsEcr with advisory privacy boundary', async () => {
  const { registerOfflineSyncRoutes } = require('../offline-sync-routes');
  const routes = {};
  const app = {
    get(p, ...h) { routes['GET ' + p] = h.at(-1); },
    post(p, ...h) { routes['POST ' + p] = h.at(-1); }
  };

  const schoolId = '00000000-0000-4000-8000-000000000001';
  const teacherId = '00000000-0000-4000-8000-000000000010';
  const deptHeadId = '00000000-0000-4000-8000-000000000020';
  const yearId = '11111111-1111-4111-8111-111111111111';
  const deptEng = '22222222-2222-4222-8222-222222222222';
  const deptMath = '22222222-2222-4222-8222-222222222223';
  const subjEng = '33333333-3333-4333-8333-333333333333';
  const subjMath = '33333333-3333-4333-8333-333333333334';

  const pool = {
    async query(sql, params = []) {
      if (sql.includes('FROM schools')) {
        return { rows: [{ schoolId, schoolCode: 'MNCHS', schoolName: 'Mati National Comprehensive High School', brandColor: '#1d4ed8', hasLogo: false }], rowCount: 1 };
      }
      if (sql.includes('FROM school_calendar_exceptions')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM school_operating_days')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM school_memoranda')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM class_periods p') && sql.includes('authorizedToday')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM class_adviser_assignments') && !sql.includes('class_periods')) {
        return { rows: [{ gradeLevel: 'Grade 8', section: 'Abueva' }], rowCount: 1 };
      }
      if (sql.includes('FROM students s') && sql.includes('student_enrollments en')) {
        return { rows: [{ studentId: 'STU-1', fullName: 'DELA CRUZ, JUAN', gradeLevel: 'Grade 8', section: 'Abueva', sex: 'MALE', active: true, hasPhoto: false }], rowCount: 1 };
      }
      if (sql.includes('FROM school_years')) {
        return { rows: [{ id: yearId, label: '2026-2027', start: 2026 }], rowCount: 1 };
      }
      if (sql.includes('FROM class_periods p') && sql.includes('EXISTS(SELECT 1 FROM teacher_period_assignments')) {
        return {
          rows: [
            { grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptEng, subjectId: subjEng, departmentName: 'English', teaches: true, advises: true },
            { grade: 'Grade 8', section: 'Abueva', subject: 'Mathematics 8', dept: deptMath, subjectId: subjMath, departmentName: 'Math', teaches: false, advises: true }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('FROM class_periods p') && sql.includes('p.department_id=$2')) {
        return {
          rows: [{ grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptEng, subjectId: subjEng, departmentName: 'English' }],
          rowCount: 1
        };
      }
      if (sql.includes('WITH catalog AS')) {
        return {
          rows: [
            { department_id: deptEng, subject_id: subjEng, name: 'English 8', canonical: true },
            { department_id: deptMath, subject_id: subjMath, name: 'Mathematics 8', canonical: true }
          ],
          rowCount: 2
        };
      }
      if (sql.includes('FROM student_enrollments e JOIN students s')) {
        return { rows: [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }], rowCount: 1 };
      }
      if (sql.includes('FROM jhs_grading_rules')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM jhs_class_records')) {
        const dept = params[4];
        if (dept === deptEng) {
          return {
            rows: [{
              subject: 'English 8',
              term: 1,
              revision: 2,
              activities: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Quiz 1', kind: 0, max: 20, scores: { 'STU-1': 18 }, followUp: {} }],
              submitted: null
            }],
            rowCount: 1
          };
        }
        return {
          rows: [{
            subject: 'Mathematics 8',
            term: 1,
            revision: 4,
            activities: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: 'Secret Math Draft', kind: 0, max: 20, scores: { 'STU-1': 15 }, followUp: {} }],
            submitted: { 'STU-1': 89 }
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM school_departments')) {
        return { rows: [{ departmentId: deptEng, departmentName: 'English', departmentCode: 'ENG' }], rowCount: 1 };
      }
      if (sql.includes('FROM school_users')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM staff_attendance_events')) return { rows: [{ count: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }
  };

  registerOfflineSyncRoutes(app, pool, {
    authenticateSchoolClient: (_req, _res, next) => next(),
    requireSchoolRoles: () => (_req, _res, next) => next(),
    logSecurityError: () => {}
  });

  // 1. TEACHER snapshot
  let status = 200, body = null;
  const res = {
    set() { return this; },
    status(c) { status = c; return this; },
    json(d) { body = d; return this; },
    end() { return this; }
  };
  await routes['GET /api/offline/snapshot']({
    headers: {},
    auth: { type: 'SCHOOL_USER', schoolId, userId: teacherId, role: 'TEACHER', displayName: 'Teacher Maria', teacherDesignations: ['SUBJECT_TEACHER', 'CLASS_ADVISER'] }
  }, res);
  assert.equal(status, 200);
  const ecr = body.data.teacher.jhsEcr;
  assert.ok(ecr, 'teacher snapshot must include jhsEcr');
  assert.equal(ecr.year.id, yearId);
  assert.equal(ecr.components.length, 5);
  assert.equal(ecr.classes.length, 2);

  const engKey = `${yearId}|Grade 8|Abueva|${deptEng}|${subjEng}|1`;
  const mathKey = `${yearId}|Grade 8|Abueva|${deptMath}|${subjMath}|1`;
  assert.equal(ecr.records[engKey].activities.length, 1);
  assert.equal(ecr.records[engKey].revision, 2);
  assert.deepEqual(ecr.records[engKey].weights, [20, 50, 30]);
  // Privacy boundary: advisory-only class exposes submitted grades ONLY, never another teacher's draft activities.
  assert.deepEqual(ecr.records[mathKey].activities, []);
  assert.deepEqual(ecr.records[mathKey].submitted, { 'STU-1': 89 });

  // 2. DEPARTMENT_HEAD snapshot
  status = 200; body = null;
  await routes['GET /api/offline/snapshot']({
    headers: {},
    auth: { type: 'SCHOOL_USER', schoolId, userId: deptHeadId, role: 'DEPARTMENT_HEAD', departmentId: deptEng, displayName: 'Dept Head' }
  }, res);
  assert.equal(status, 200);
  const headEcr = body.data.departmentHead.jhsEcr;
  assert.ok(headEcr, 'department head snapshot must include read-only jhsEcr');
  assert.equal(headEcr.head, true);
  assert.equal(headEcr.rosters, undefined, 'department head snapshot must not include learner rosters');
  assert.deepEqual(headEcr.records[engKey].weights, [20, 50, 30]);
});

function createMiniDom() {
  class MiniElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.title = '';
      this.id = '';
      this.type = '';
      this.open = false;
      this.parentElement = null;
      this._text = '';
      this._listeners = new Map();
      this.classList = {
        _set: new Set(),
        add(...names) { for (const n of names) this._set.add(n); },
        remove(...names) { for (const n of names) this._set.delete(n); },
        toggle(n, force) { if (force === undefined ? !this._set.has(n) : force) this._set.add(n); else this._set.delete(n); },
        contains(n) { return this._set.has(n); }
      };
    }
    get className() { return [...this.classList._set].join(' '); }
    set className(v) { this.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get childElementCount() { return this.children.length; }
    get firstChild() { return this.children[0] || null; }
    get textContent() {
      if (this.children.length) return this.children.map(c => c.textContent).join('');
      return this._text;
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? '');
    }
    get valueAsNumber() { return Number(this.value); }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null) continue;
        const child = typeof n === 'string' ? Object.assign(new MiniElement('span'), { textContent: n }) : n;
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx >= 0) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = this;
        this.children.push(child);
        if (this.tagName === 'SELECT' && child.tagName === 'OPTION' && this.children.length === 1) {
          this.value = child.value;
        }
      }
    }
    prepend(...nodes) {
      for (const n of nodes.reverse()) {
        if (n == null) continue;
        n.parentElement = this;
        this.children.unshift(n);
      }
    }
    after(...nodes) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      this.parentElement.children.splice(idx + 1, 0, ...nodes);
      for (const n of nodes) n.parentElement = this.parentElement;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    dispatchEvent(evt) {
      for (const fn of (this._listeners.get(evt.type) || [])) fn(evt);
    }
    click() {
      if (this.disabled) return;
      if (typeof this.onclick === 'function') return this.onclick({ target: this, preventDefault() {} });
    }
    focus() {}
    blur() {}
    scrollIntoView() {}
    scrollBy() {}
    scrollTo() {}
    getClientRects() { return []; }
    closest() { return null; }
    contains(el) {
      let cur = el;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    matches() { return false; }
    get options() { return this.children.filter(c => c.tagName === 'OPTION'); }
    get tHead() { return this.children.find(c => c.tagName === 'THEAD') || null; }
    get tBodies() { return this.children.filter(c => c.tagName === 'TBODY'); }
    get rows() { return this.children.filter(c => c.tagName === 'TR'); }
    get cells() { return this.children.filter(c => c.tagName === 'TH' || c.tagName === 'TD'); }
    createTHead() {
      const thead = new MiniElement('thead');
      this.append(thead);
      return thead;
    }
    createTBody() {
      const tbody = new MiniElement('tbody');
      this.append(tbody);
      return tbody;
    }
    insertRow() {
      const tr = new MiniElement('tr');
      this.append(tr);
      return tr;
    }
    insertCell() {
      const td = new MiniElement('td');
      this.append(td);
      return td;
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      return out;
    }
    querySelectorAll(sel) {
      return this.findAll(el => {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        if (sel === 'button') return el.tagName === 'BUTTON';
        if (sel === '[aria-pressed="true"]') return el.getAttribute('aria-pressed') === 'true';
        if (sel === 'link[data-academic-register]') return el.tagName === 'LINK' && el.dataset.academicRegister === 'true';
        return false;
      });
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const head = new MiniElement('head');
  const body = new MiniElement('body');
  const ecrView = new MiniElement('section'); ecrView.id = 'ecrView'; ecrView.hidden = false;
  const ecrControls = new MiniElement('div'); ecrControls.id = 'ecrControls';
  const ecrMessage = new MiniElement('p'); ecrMessage.id = 'ecrMessage';
  const ecrWork = new MiniElement('div'); ecrWork.id = 'ecrWork';
  ecrView.append(ecrControls, ecrMessage, ecrWork);
  const sf9View = new MiniElement('section'); sf9View.id = 'sf9View'; sf9View.hidden = true;
  const sf9Controls = new MiniElement('div'); sf9Controls.id = 'sf9Controls';
  const sf9Message = new MiniElement('p'); sf9Message.id = 'sf9Message';
  const sf9Work = new MiniElement('div'); sf9Work.id = 'sf9Work';
  sf9View.append(sf9Controls, sf9Message, sf9Work);
  body.append(ecrView, sf9View);

  const byId = { ecrView, ecrControls, ecrMessage, ecrWork, sf9View, sf9Controls, sf9Message, sf9Work };
  const docListeners = new Map();
  const document = {
    head, body, visibilityState: 'visible', activeElement: null,
    documentElement: { clientHeight: 800 },
    createElement: tag => new MiniElement(tag),
    createElementNS: (_ns, tag) => new MiniElement(tag),
    getElementById: id => byId[id] || null,
    querySelector: sel => {
      if (sel.startsWith('#')) return byId[sel.slice(1)] || null;
      return head.querySelector(sel) || body.querySelector(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of (docListeners.get(evt.type) || [])) fn(evt);
    }
  };
  return { document, byId, MiniElement };
}

function createEcrHarness({ online = false, snapshot = null, claims = null, queuedOps = [], staff = null, fetchImpl = null } = {}) {
  const { document, byId } = createMiniDom();
  const winListeners = new Map();
  const enqueued = [...queuedOps];
  const staffObj = staff || { schoolId: 'sch-1', userId: 'tch-1', role: 'TEACHER', displayName: 'Teacher Ana' };
  const verifiedClaims = claims || { role: 'TEACHER', schoolId: 'sch-1', accountId: 'tch-1', epoch: 'ep-1', expiresAt: Date.now() + 3600000 };
  let isOnline = online;

  const sessionMap = new Map();
  const windowObj = {
    innerHeight: 800,
    innerWidth: 390,
    attendigoStaffIdentity: Promise.resolve(staffObj),
    AttendigoRoster: {
      normalizeSex: s => String(s || '').toUpperCase(),
      sexLabels: { FEMALE: 'Female', MALE: 'Male' },
      counts: list => ({ FEMALE: list.filter(x => x.sex === 'FEMALE').length, MALE: list.filter(x => x.sex === 'MALE').length }),
      numberLearners: list => list.map((learner, i) => ({ learner, number: i + 1 }))
    },
    AttendigoStudentName: { parse: () => null },
    AppDialog: { confirm: async () => true },
    AttendigoInlineOffline: {
      active: () => !isOnline,
      getContext: () => (snapshot ? { claims: verifiedClaims, snapshot } : null)
    },
    AttendigoOfflineAuthorizationStore: {
      authorize: async role => (verifiedClaims && verifiedClaims.role === role ? verifiedClaims : null)
    },
    AttendigoOfflineSnapshots: {
      read: async c => (snapshot && c && c.schoolId === verifiedClaims.schoolId && c.accountId === verifiedClaims.accountId ? snapshot : null),
      save: async () => ({ syncedAt: new Date().toISOString() })
    },
    AttendigoOffline: {
      snapshot: async () => ({
        online: isOnline,
        syncing: false,
        storageUnavailable: false,
        needsReview: enqueued.filter(x => x.status === 'REVIEW').length,
        byType: { JHS_ECR_ACTIVITY: enqueued.filter(x => x.status === 'PENDING').length }
      }),
      listForVerifiedClaims: async () => ({
        items: [],
        marksByPeriod: {},
        ecrDrafts: enqueued.map(op => ({ id: op.operationId || op.id, status: op.status || 'PENDING', createdAt: op.createdAt || 1, payload: op.payload }))
      }),
      listEcrDrafts: async () => enqueued.map(op => ({ id: op.operationId || op.id, status: op.status || 'PENDING', createdAt: op.createdAt || 1, payload: op.payload })),
      enqueueOperation: async ({ type, operationId, payload }) => {
        enqueued.push({ id: operationId, operationId, type, status: 'PENDING', createdAt: Date.now() + enqueued.length, payload });
        return { operationId, status: 'PENDING' };
      }
    },
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of (winListeners.get(evt.type) || [])) fn(evt);
    }
  };

  const sandbox = {
    window: windowObj,
    globalThis: windowObj,
    document,
    navigator: { get onLine() { return isOnline; }, maxTouchPoints: 0 },
    sessionStorage: {
      getItem: k => sessionMap.get(k) ?? null,
      setItem: (k, v) => sessionMap.set(k, String(v))
    },
    Headers,
    URLSearchParams,
    AbortController,
    MutationObserver: class { observe() {} },
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    setTimeout,
    clearTimeout,
    crypto,
    Event: class { constructor(type) { this.type = type; } },
    fetch: fetchImpl || (async () => { throw new TypeError('Failed to fetch'); })
  };
  windowObj.window = windowObj;
  vm.createContext(sandbox);
  vm.runInContext(read('public/jhs-grade-policy.js'), sandbox);
  vm.runInContext(read('public/jhs-ecr-ui.js'), sandbox);

  return {
    byId,
    enqueued,
    windowObj,
    setOnline: v => { isOnline = v; },
    flush: () => new Promise(r => setTimeout(r, 30))
  };
}

test('offline ECR loads cached class records, chains multiple offline draft saves, replays pending drafts, and keeps official submit disabled', async () => {
  const yearId = 'yr-2026';
  const deptId = 'dept-eng';
  const subjId = 'subj-eng';
  const recKey = `${yearId}|Grade 8|Abueva|${deptId}|${subjId}|1`;
  const advDeptId = 'dept-math';
  const advSubjId = 'subj-math';
  const advKey = `${yearId}|Grade 8|Abueva|${advDeptId}|${advSubjId}|1`;

  const cachedSnapshot = {
    etag: '"snap-test"',
    generatedAt: '2026-12-06T08:00:00Z',
    serverDate: '2026-12-06',
    data: {
      school: { schoolName: 'Mati National Comprehensive High School' },
      teacher: {
        jhsEcr: {
          year: { id: yearId, label: '2026-2027', start: 2026 },
          policyVersion: 'DO-015-2026',
          components: ['Written or oral work', 'Product or performance task', 'Summative test 1', 'Summative test 2', 'Term examination'],
          classes: [
            { grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptId, subjectId: subjId, departmentName: 'English', teaches: true, advises: true, weights: [20, 50, 30] },
            { grade: 'Grade 8', section: 'Abueva', subject: 'Mathematics 8', dept: advDeptId, subjectId: advSubjId, departmentName: 'Math', teaches: false, advises: true, weights: [20, 50, 30] }
          ],
          rosters: {
            'Grade 8||Abueva': [
              { id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' },
              { id: 'STU-2', name: 'SANTOS, MARIA', sex: 'FEMALE' }
            ]
          },
          records: {
            [recKey]: {
              revision: 2,
              weights: [20, 50, 30],
              submitted: null,
              policyVersion: 'DO-015-2026',
              activities: [
                { id: '11111111-1111-4111-8111-111111111111', title: 'Quiz 1', kind: 0, max: 20, scores: { 'STU-1': 18, 'STU-2': 20 }, followUp: {} }
              ]
            },
            [advKey]: {
              revision: 5,
              weights: [20, 50, 30],
              submitted: { 'STU-1': 91, 'STU-2': 94 },
              activities: []
            }
          }
        }
      }
    }
  };

  // 1. Cold offline load: renders class record from encrypted snapshot (no error card!)
  const h = createEcrHarness({ online: false, snapshot: cachedSnapshot });
  await h.flush();

  assert.ok(!h.byId.ecrWork.textContent.includes('Connection unavailable'), 'offline ECR must load cached record instead of connection error');
  assert.ok(h.byId.ecrControls.textContent.includes('2026-2027'), 'controls bar must render active school year');
  assert.ok(h.byId.ecrWork.textContent.includes('English 8'), 'subject heading must render');
  assert.ok(h.byId.ecrWork.textContent.includes('Quiz 1'), 'cached activity must render');
  assert.ok(h.byId.ecrWork.textContent.includes('Dela Cruz'), 'enrolled learner must render');
  assert.match(h.byId.ecrMessage.textContent, /Offline mode/);

  // Official Submit term grades button must be disabled while offline
  const submitBtn = h.byId.ecrWork.findAll(el => el.tagName === 'BUTTON' && el.textContent.includes('Submit term grades'))[0];
  assert.ok(submitBtn && submitBtn.disabled, 'Submit term grades must remain disabled offline');

  // 2. Add a new assessment offline and save TWICE -> verifies chained revisions (2 -> 3) and immediate UI reflection!
  const addWrittenBtn = h.byId.ecrWork.findAll(el => el.tagName === 'BUTTON' && el.textContent.includes('Add written work'))[0];
  assert.ok(addWrittenBtn, 'Add written work button must be available offline');
  await addWrittenBtn.click();
  await h.flush();

  const textInputs = h.byId.ecrWork.findAll(el => el.tagName === 'INPUT' && el.type === 'text');
  const numInputs = h.byId.ecrWork.findAll(el => el.tagName === 'INPUT' && el.type === 'number');
  textInputs[0].value = 'Quiz 2 Offline';
  numInputs[0].value = '25'; // max
  numInputs[1].value = '22'; // STU-1
  numInputs[2].value = '24'; // STU-2

  const saveBtn = h.byId.ecrWork.findAll(el => el.tagName === 'BUTTON' && el.dataset.ecrSave === 'true')[0];
  assert.ok(saveBtn, 'Save button must exist in editor');
  await saveBtn.click();
  await h.flush();

  assert.equal(h.enqueued.length, 1);
  assert.equal(h.enqueued[0].type, 'JHS_ECR_ACTIVITY');
  assert.equal(h.enqueued[0].payload.revision, 2);
  assert.equal(h.enqueued[0].payload.activity.title, 'Quiz 2 Offline');

  // Edit score and save a second time offline before returning -> revision chains to 3!
  numInputs[1].value = '23';
  await saveBtn.click();
  await h.flush();
  assert.equal(h.enqueued.length, 2);
  assert.equal(h.enqueued[1].payload.revision, 3, 'second offline save must chain revision to 3');
  assert.equal(h.enqueued[1].payload.activity.scores['STU-1'], 23);

  // Click Back to class record -> newly saved offline assessment must immediately appear in overview!
  const backBtn = h.byId.ecrWork.findAll(el => el.tagName === 'BUTTON' && el.textContent.includes('Back to class record'))[0];
  await backBtn.click();
  await h.flush();
  assert.ok(h.byId.ecrWork.textContent.includes('Quiz 2 Offline'), 'offline saved assessment must immediately appear in class record overview');

  // 3. Fresh cold offline reopen with pending + REVIEW drafts: replays PENDING in FIFO order, ignores REVIEW
  const reviewDraft = {
    id: 'op-review',
    type: 'JHS_ECR_ACTIVITY',
    status: 'REVIEW',
    createdAt: Date.now() + 9999,
    payload: {
      year: yearId, grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptId, subjectId: subjId, term: 1, revision: 9,
      activity: { id: '99999999-9999-4999-8999-999999999999', title: 'Conflicted Review Draft', kind: 0, max: 10, scores: {}, followUp: {} }
    }
  };
  const h2 = createEcrHarness({ online: false, snapshot: cachedSnapshot, queuedOps: [...h.enqueued, reviewDraft] });
  await h2.flush();
  assert.ok(h2.byId.ecrWork.textContent.includes('Quiz 2 Offline'), 'reopened offline ECR must replay PENDING draft');
  assert.ok(!h2.byId.ecrWork.textContent.includes('Conflicted Review Draft'), 'REVIEW draft must not be blindly overlaid');

  // 4. Advisory mode offline: switch workspace select to My Advisory Class
  const workspaceSelect = h2.byId.ecrControls.findAll(el => el.tagName === 'SELECT')[0];
  workspaceSelect.value = '1';
  await workspaceSelect.onchange();
  await h2.flush();
  assert.ok(h2.byId.ecrWork.textContent.includes('Subject submissions'), 'advisory mode must render offline');
  assert.ok(h2.byId.ecrWork.textContent.includes('91'), 'submitted advisory grade must render offline');
});

test('offline ECR enforces strict account isolation and recovers cleanly on reconnect without stale sync closures', async () => {
  const yearId = 'yr-2026';
  const deptId = 'dept-eng';
  const subjId = 'subj-eng';
  const otherSnapshot = {
    data: {
      teacher: {
        jhsEcr: {
          year: { id: yearId, label: '2026-2027', start: 2026 },
          classes: [{ grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptId, subjectId: subjId, teaches: true, advises: false }],
          rosters: { 'Grade 8||Abueva': [{ id: 'STU-X', name: 'OTHER SCHOOL LEARNER', sex: 'MALE' }] },
          records: { [`${yearId}|Grade 8|Abueva|${deptId}|${subjId}|1`]: { revision: 1, weights: [20, 50, 30], activities: [], submitted: null } }
        }
      }
    }
  };

  // Mismatched claims (different accountId) must be rejected fail-closed!
  const wrongClaims = { role: 'TEACHER', schoolId: 'sch-1', accountId: 'different-teacher', epoch: 'ep-x', expiresAt: Date.now() + 3600000 };
  let fetchCalls = 0;
  const h = createEcrHarness({
    online: false,
    snapshot: otherSnapshot,
    claims: wrongClaims,
    staff: { schoolId: 'sch-1', userId: 'tch-1', role: 'TEACHER' },
    fetchImpl: async url => {
      fetchCalls++;
      if (!url.includes('/api/jhs-ecr/')) throw new TypeError('offline');
      if (url.includes('/classes')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            year: { id: yearId, label: '2026-2027', start: 2026 },
            components: ['Written or oral work', 'Product or performance task', 'Summative test 1', 'Summative test 2', 'Term examination'],
            head: false,
            classes: [{ grade: 'Grade 8', section: 'Abueva', subject: 'English 8', dept: deptId, subjectId: subjId, teaches: true, advises: false }]
          })
        };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          roster: [{ id: 'STU-1', name: 'DELA CRUZ, JUAN', sex: 'MALE' }],
          weights: [20, 50, 30],
          revision: 1,
          activities: [],
          submitted: null,
          grades: { 'STU-1': null },
          details: {}
        })
      };
    }
  });
  await h.flush();
  assert.ok(h.byId.ecrWork.textContent.includes('Connection unavailable'), 'mismatched account snapshot must be rejected');
  assert.ok(!h.byId.ecrWork.textContent.includes('OTHER SCHOOL LEARNER'), 'cross-account learner data must never leak');

  // Reconnect online -> activeEcrSyncObserver must auto-mount ECR without stale closure!
  h.setOnline(true);
  h.windowObj.dispatchEvent({ type: 'online' });
  await h.flush();
  assert.ok(fetchCalls >= 2, 'reconnect must automatically reload ECR');
  assert.ok(h.byId.ecrWork.textContent.includes('English 8'), 'reconnected ECR must load live class record');
});

test('offline-lifecycle warms ECR register stylesheet & scripts and sw.js tracks ECR assets at v562+', () => {
  const lifecycle = read('public/offline-lifecycle.js');
  const sw = read('public/sw.js');
  const portalCss = read('public/jhs-ecr-portal.css');
  const offlineAtt = read('public/offline-attendance.js');

  assert.match(lifecycle, /\/subject-classification\.js\?v=1/);
  assert.match(lifecycle, /\/jhs-ecr-register\.css\?v=20/);
  assert.match(lifecycle, /\/jhs-ecr-ui\.js\?v=head-rules-1/);
  assert.match(lifecycle, /\/jhs-ecr-portal\.css\?v=7/);
  assert.match(lifecycle, /\/jhs-grade-policy\.js\?v=aral-unified-1/);

  const swVersion = Number(sw.match(/const CACHE = "attendigo-v(\d+)-/)?.[1] || 0);
  assert.ok(swVersion >= 563, `Expected SW cache version >= 563, got ${swVersion}`);
  assert.match(sw, /"\/subject-classification\.js\?v=1"/);
  assert.match(sw, /"\/jhs-ecr-register\.css\?v=20"/);
  assert.match(portalCss, /:is\(#ecrControls,#sf9Controls\):empty\{display:none\}/);
  assert.match(offlineAtt, /listEcrDrafts/);
  assert.match(offlineAtt, /ecr\|\$\{p\.year\}/);
  assert.match(offlineAtt, /type === 'JHS_ECR_ACTIVITY' \? 'E-Class Record draft'/);
});

// Regression (2026-12-07): Department Head "JHS grading rules" crashed with
// "undefined is not an object (evaluating 'r.roster.length')" because the
// authoritative head payload intentionally omits learner rosters.
function headClassesPayload(yearId, deptId, subjId) {
  return {
    year: { id: yearId, label: '2026-2027', start: 2026 },
    components: ['Written or oral work', 'Product or performance task', 'Summative test 1', 'Summative test 2', 'Term examination'],
    head: true,
    learningAreas: [{ name: 'Languages', weights: [30, 50, 20] }],
    classes: [{ grade: 'Grade 8', section: 'Celerio', subject: 'English 8', dept: deptId, subjectId: subjId, departmentName: 'English', subjectCategory: 'ACADEMIC_SUBJECT', teaches: false, advises: false }]
  };
}
const headStaff = { schoolId: 'sch-1', userId: 'dh-1', role: 'DEPARTMENT_HEAD', displayName: 'Dept Head' };
const headClaims = { role: 'DEPARTMENT_HEAD', schoolId: 'sch-1', accountId: 'dh-1', epoch: 'ep-1', expiresAt: Date.now() + 3600000 };

test('Department Head grading rules render a confirmed rule from the roster-free head payload without crashing', async () => {
  const yearId = 'yr-2026', deptId = 'dept-eng', subjId = 'subj-eng';
  const requested = [];
  const h = createEcrHarness({
    online: true,
    staff: headStaff,
    claims: headClaims,
    fetchImpl: async url => {
      requested.push(url);
      if (url.includes('/api/jhs-ecr/classes')) return { ok: true, status: 200, json: async () => headClassesPayload(yearId, deptId, subjId) };
      if (url.includes('/api/jhs-ecr/record')) {
        // Exact shape returned by jhs-ecr.js for DEPARTMENT_HEAD GET: no roster, activities or grades.
        return { ok: true, status: 200, json: async () => ({ weights: [30, 50, 20], ruleName: 'Languages', guideline: 'DepEd Order No. 015, s. 2026', subjectCategory: 'ACADEMIC_SUBJECT', requiresAcademicGrades: true }) };
      }
      throw new TypeError('unexpected request ' + url);
    }
  });
  await h.flush();
  const text = h.byId.ecrWork.textContent;
  assert.ok(requested.some(u => u.includes('/api/jhs-ecr/record')), 'head must request the authoritative record endpoint');
  assert.ok(!text.includes('Unable to load this class record'), 'head view must not show the server-error card');
  assert.ok(!/roster/.test(h.byId.ecrMessage.textContent), 'no roster TypeError may surface');
  assert.ok(text.includes('English 8'), 'subject heading must render');
  assert.ok(text.includes('Languages · DepEd Order No. 015, s. 2026'), 'confirmed rule and guideline must render');
  assert.ok(!text.includes('learner'), 'head view must not expose learner counts or rosters');
});

test('Department Head without a confirmed rule gets the Apply grading rule workflow, and a 403 is reported without a crash', async () => {
  const yearId = 'yr-2026', deptId = 'dept-eng', subjId = 'subj-eng';
  const h = createEcrHarness({
    online: true,
    staff: headStaff,
    claims: headClaims,
    fetchImpl: async url => {
      if (url.includes('/api/jhs-ecr/classes')) return { ok: true, status: 200, json: async () => headClassesPayload(yearId, deptId, subjId) };
      return { ok: true, status: 200, json: async () => ({ weights: null, ruleName: null, guideline: null, subjectCategory: 'ACADEMIC_SUBJECT', requiresAcademicGrades: true }) };
    }
  });
  await h.flush();
  const text = h.byId.ecrWork.textContent;
  assert.ok(!text.includes('Unable to load this class record'));
  assert.ok(text.includes('Choose a rule') && text.includes('Languages') && text.includes('Program guideline'), 'rule chooser must render');
  assert.ok(text.includes('Select the grading rule for this subject'), 'head sees a head-specific rule notice');
  assert.ok(!text.includes('Scores can be saved now'), 'teacher-only score guidance must not be shown to the head');
  assert.ok(h.byId.ecrWork.findAll(el => el.tagName === 'BUTTON' && el.textContent.includes('Apply grading rule')).length === 1);

  const denied = createEcrHarness({
    online: true,
    staff: headStaff,
    claims: headClaims,
    fetchImpl: async url => {
      if (url.includes('/api/jhs-ecr/classes')) return { ok: true, status: 200, json: async () => headClassesPayload(yearId, deptId, subjId) };
      return { ok: false, status: 403, json: async () => ({ error: 'Refresh and select an assigned class in the active school year.' }) };
    }
  });
  await denied.flush();
  const deniedText = denied.byId.ecrWork.textContent + denied.byId.ecrMessage.textContent;
  assert.ok(!/roster\.length/.test(deniedText), 'authorization failure must not degrade into a roster TypeError');
  assert.ok(!deniedText.includes('Languages · DepEd'), 'no rule may be implied after an authorization failure');
});

test('Department Head offline cached grading rule renders from the verified snapshot without learner data', async () => {
  const yearId = 'yr-2026', deptId = 'dept-eng', subjId = 'subj-eng';
  const recKey = `${yearId}|Grade 8|Celerio|${deptId}|${subjId}|1`;
  const snapshot = {
    data: {
      departmentHead: {
        jhsEcr: {
          ...headClassesPayload(yearId, deptId, subjId),
          records: { [recKey]: { weights: [30, 50, 20], ruleName: 'Languages', guideline: 'DepEd Order No. 015, s. 2026' } }
        }
      }
    }
  };
  const h = createEcrHarness({ online: false, snapshot, staff: headStaff, claims: headClaims });
  await h.flush();
  const text = h.byId.ecrWork.textContent;
  assert.ok(!text.includes('Unable to load this class record'));
  assert.ok(text.includes('Languages · DepEd Order No. 015, s. 2026'), 'cached confirmed rule must render offline');
  assert.match(h.byId.ecrMessage.textContent, /Offline mode/);
});
