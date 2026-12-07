'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const portalJs = fs.readFileSync(path.join(__dirname, '../public/portal.js'), 'utf8');
const portalHtml = fs.readFileSync(path.join(__dirname, '../public/portal.html'), 'utf8');
const offlineAttendanceJs = fs.readFileSync(path.join(__dirname, '../public/offline-attendance.js'), 'utf8');
const { registerOfflineSyncRoutes, manilaDate } = require('../offline-sync-routes');

function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  const e = src.indexOf(endMarker, s);
  assert.ok(s >= 0 && e > s, `Could not find slice between ${startMarker} and ${endMarker}`);
  return src.slice(s, e);
}

function loadOfflineGateHelpers() {
  const code = sliceBetween(
    portalJs,
    '  function offlineManilaDateIso(',
    '  async function recordNativeOfflineGateObservation('
  );
  const helperFns = `
    function friendlyLeaveDate(iso) { return String(iso || ''); }
    ${code}
    ({ offlineManilaDateIso, offlineManilaTime, formatOfflineStaffMeta, pairOfflineObMovements, evaluateOfflineGateContext, buildOfflineObStrip, confirmOfflineGateIdentity })
  `;
  const elements = [];
  function createMockEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      classList: {
        _set: new Set(),
        add(...cls) { cls.forEach(c => this._set.add(c)); el.className = [...this._set].join(' '); },
        contains(c) { return this._set.has(c) || el.className.split(/\s+/).includes(c); }
      },
      dataset: {},
      attributes: {},
      children: [],
      listeners: {},
      textContent: '',
      disabled: false,
      complete: true,
      naturalWidth: 160,
      focused: false,
      tabIndex: 0,
      setAttribute(k, v) { this.attributes[k] = String(v); },
      append(...nodes) { this.children.push(...nodes); },
      addEventListener(evt, fn) { (this.listeners[evt] ||= []).push(fn); },
      focus() { this.focused = true; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      remove() { this.removed = true; },
      get lastChild() { return this.children[this.children.length - 1]; }
    };
    return el;
  }
  const document = {
    createElement: tag => createMockEl(tag),
    body: {
      append(el) { elements.push(el); }
    }
  };
  const api = vm.runInNewContext(helperFns, { document, Intl, Date, Number, Array, Object, Set, Boolean, Math, String });
  return { ...api, elements };
}

function collectText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  return [node.textContent || '', ...(node.children || []).map(collectText)].filter(Boolean).join(' ');
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const child of node.children || []) findAll(child, pred, out);
  return out;
}

test('GATE_KEEPER offline snapshot includes approved same-day OB/OOO, gate-safe leave, staff metadata, today movements, and deterministic ETag', async () => {
  const routes = {};
  const app = {
    get(route, ...handlers) { routes[`GET ${route}`] = handlers[handlers.length - 1]; },
    post(route, ...handlers) { routes[`POST ${route}`] = handlers[handlers.length - 1]; }
  };
  const today = manilaDate();
  const staffId = '11111111-1111-4111-8111-111111111111';
  const learnerId = 'STU-001';
  const pool = {
    async query(sql) {
      const ok = rows => ({ rows, rowCount: rows.length });
      if (sql.includes('FROM schools')) return ok([{ schoolName: 'Sample NHS', schoolCode: 'SNHS' }]);
      if (sql.includes('FROM school_calendar_exceptions')) return ok([]);
      if (sql.includes('FROM school_operating_days')) return ok([]);
      if (sql.includes('FROM school_memoranda')) return ok([]);
      if (sql.includes('FROM students s')) {
        return ok([{
            studentId: learnerId, fullName: 'Juan Dela Cruz', gradeLevel: 'Grade 8', section: 'Rizal',
            qrToken: '22222222-2222-4222-8222-222222222222', legacyPhotoPath: null, hasPhoto: false
          }]);
      }
      if (sql.includes('FROM school_users su')) {
        return {
          rows: [{
            userId: staffId, displayName: 'Dorothy Mae S. Sajetarios', role: 'TEACHER',
            teacherDesignations: ['CLASS_ADVISER'], department: 'Mathematics',
            legacyStatus: 'ACTIVE', legacyStart: null, legacyEnd: null,
            qrToken: '33333333-3333-4333-8333-333333333333', legacyPhotoPath: null, hasPhoto: false
          }]
        };
      }
      if (sql.includes('FROM staff_official_business_requests')) {
        return {
          rows: [
            {
              staffUserId: staffId, requestId: 'ob-approved-1',
              startsAt: `${today}T08:00:00+08:00`, endsAt: `${today}T12:00:00+08:00`,
              status: 'APPROVED', purpose: 'Division Seminar', destination: 'SDO Office'
            },
            {
              staffUserId: staffId, requestId: 'ob-pending-2',
              startsAt: `${today}T13:00:00+08:00`, endsAt: `${today}T15:00:00+08:00`,
              status: 'PENDING_HEAD', purpose: 'Unapproved Draft', destination: 'Hidden'
            }
          ]
        };
      }
      if (sql.includes('FROM staff_form48_approved_leaves')) {
        return {
          rows: [{
            staffUserId: staffId, startDate: today, endDate: today,
            leaveSession: 'PM', approvalReference: 'SO-2026-044',
            leaveType: 'SICK_LEAVE' // Must never leak to Gatekeeper
          }]
        };
      }
      if (sql.includes('FROM staff_attendance_events')) {
        return {
          rows: [{ staffUserId: staffId, eventType: 'TIME_IN', occurredAt: `${today}T07:05:00+08:00` }]
        };
      }
      if (sql.includes('FROM attendance_events')) {
        return {
          rows: [{ studentId: learnerId, eventType: 'TIME_IN', occurredAt: `${today}T07:12:00+08:00` }]
        };
      }
      if (sql.includes('FROM official_profile_photos')) return { rows: [] };
      return { rows: [] };
    }
  };
  registerOfflineSyncRoutes(app, pool, {
    authenticateSchoolClient: (_req, _res, next) => next(),
    requireSchoolRoles: () => (_req, _res, next) => next()
  });

  const handler = routes['GET /api/offline/snapshot'];
  assert.ok(handler);
  const runReq = async (ifNoneMatch = null) => {
    const headers = {};
    let statusCode = 200;
    let body = null;
    await handler(
      {
        auth: { type: 'SCHOOL_USER', role: 'GATE_KEEPER', schoolId: 'school-1', userId: 'guard-1', departmentId: null },
        headers: ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}
      },
      {
        set(k, v) { headers[k.toLowerCase()] = v; },
        status(c) { statusCode = c; return this; },
        json(d) { body = d; return this; },
        end() { return this; }
      }
    );
    return { statusCode, headers, body };
  };

  const first = await runReq();
  assert.equal(first.statusCode, 200);
  const dir = first.body.data.directory;
  assert.equal(dir.schoolDate, today);
  assert.deepEqual(dir.authorizationCoverage, { obIncluded: true, leaveIncluded: true, movementsIncluded: true });
  assert.equal(dir.staff.length, 1);
  const teacher = dir.staff[0];
  assert.equal(teacher.department, 'Mathematics');
  assert.deepEqual(teacher.teacherDesignations, ['CLASS_ADVISER']);
  assert.equal(teacher.obAuthorizations.length, 1);
  assert.equal(teacher.obAuthorizations[0].requestId, 'ob-approved-1');
  assert.equal(teacher.obAuthorizations[0].purpose, 'Division Seminar');
  assert.equal(teacher.leaveStatus.status, 'ACTIVE');
  assert.equal(teacher.leaveStatus.leaveSession, 'PM');
  assert.equal(teacher.leaveStatus.approvalReference, 'SO-2026-044');
  assert.equal(Object.hasOwn(teacher.leaveStatus, 'leaveType'), false);
  assert.equal(teacher.todayMovements.length, 1);
  assert.equal(teacher.todayMovements[0].eventType, 'TIME_IN');
  assert.equal(dir.learners[0].todayMovements.length, 1);

  const second = await runReq(first.headers.etag);
  assert.equal(second.statusCode, 304);
});

test('evaluateOfflineGateContext pairs cached OB/OOO exits, returns, late returns, local offline queues, and staleness accurately', () => {
  const { evaluateOfflineGateContext, formatOfflineStaffMeta } = loadOfflineGateHelpers();
  const today = '2026-12-06';
  const badge = 'TCH:33333333-3333-4333-8333-333333333333';
  const ob = {
    requestId: 'ob-1', status: 'APPROVED',
    startsAt: `${today}T08:00:00+08:00`, endsAt: `${today}T12:00:00+08:00`,
    purpose: 'Division Seminar', destination: 'SDO Office'
  };
  const staff = {
    kind: 'STAFF', id: 's1', name: 'Dorothy Mae S. Sajetarios', role: 'TEACHER',
    department: 'Mathematics', badge,
    obAuthorizations: [ob],
    todayMovements: [{ eventType: 'TIME_IN', occurredAt: `${today}T07:05:00+08:00` }]
  };
  const snapshot = {
    syncedAt: `${today}T07:10:00+08:00`,
    serverDate: today,
    data: {
      serverDate: today,
      directory: {
        schoolDate: today,
        authorizationCoverage: { obIncluded: true, leaveIncluded: true, movementsIncluded: true }
      }
    }
  };

  assert.equal(formatOfflineStaffMeta(staff), 'Teacher · Mathematics');

  // 1) Departing at 8:05 AM after 7:05 AM arrival -> expected TIME_OUT paired as OB_EXIT
  const exitCtx = evaluateOfflineGateContext(staff, snapshot, [], Date.parse(`${today}T08:05:00+08:00`));
  assert.equal(exitCtx.obState, 'ACTIVE_OB');
  assert.equal(exitCtx.expectedDirection, 'TIME_OUT');
  assert.equal(exitCtx.obContext?.movement, 'OB_EXIT');
  assert.equal(exitCtx.obRows[0].movement, 'OB_EXIT');

  // 2) Returning at 12:30 PM after offline-queued 8:05 AM exit -> expected TIME_IN paired as overdue OB_RETURN
  const queued = [{
    type: 'GATE_OBSERVATION', gateBadge: badge, gateDirection: 'TIME_OUT',
    capturedAtDevice: `${today}T08:05:00+08:00`, photoVerified: true
  }];
  const retCtx = evaluateOfflineGateContext(staff, snapshot, queued, Date.parse(`${today}T12:30:00+08:00`));
  assert.equal(retCtx.movements.length, 2);
  assert.equal(retCtx.lastMovement.source, 'OFFLINE');
  assert.equal(retCtx.expectedDirection, 'TIME_IN');
  assert.equal(retCtx.obContext?.movement, 'OB_RETURN');
  assert.equal(retCtx.obRows[0].lateReturn, true);
  assert.equal(retCtx.obRows[0].reviewRequired, true);

  // 3) Recent scan within 90 seconds triggers duplicate warning
  const recentCtx = evaluateOfflineGateContext(staff, snapshot, queued, Date.parse(`${today}T08:05:25+08:00`));
  assert.equal(recentCtx.recentScanSeconds, 25);

  // 4) Staff with no OB on fresh today snapshot -> NONE_CACHED (clean, not UNAVAILABLE)
  const noObCtx = evaluateOfflineGateContext({ ...staff, obAuthorizations: [] }, snapshot, [], Date.parse(`${today}T07:23:00+08:00`));
  assert.equal(noObCtx.obState, 'NONE_CACHED');

  // 5) Snapshot from yesterday -> UNAVAILABLE (never shows yesterday's OB as today's)
  const staleSnap = {
    ...snapshot, serverDate: '2026-12-05',
    data: { serverDate: '2026-12-05', directory: { schoolDate: '2026-12-05', authorizationCoverage: { obIncluded: true, leaveIncluded: true, movementsIncluded: true } } }
  };
  const staleCtx = evaluateOfflineGateContext(staff, staleSnap, [], Date.parse(`${today}T07:23:00+08:00`));
  assert.equal(staleCtx.isTodaySnapshot, false);
  assert.equal(staleCtx.obState, 'UNAVAILABLE');
  assert.equal(staleCtx.obRows.length, 0);
});

test('confirmOfflineGateIdentity focuses dialog (not Save for review), renders cached OB/OOO safely via text nodes, and highlights recommended direction', async () => {
  const { evaluateOfflineGateContext, confirmOfflineGateIdentity, elements } = loadOfflineGateHelpers();
  const today = '2026-12-06';
  const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKioAAAAASUVORK5CYII=';
  const staff = {
    kind: 'STAFF', id: 's1', name: 'Dorothy Mae S. Sajetarios', role: 'TEACHER',
    department: 'Science', badge: 'TCH:33333333-3333-4333-8333-333333333333',
    photoDataUrl: pngDataUrl, photoDigest: 'a'.repeat(64),
    obAuthorizations: [{
      requestId: 'ob-1', status: 'APPROVED',
      startsAt: `${today}T08:00:00+08:00`, endsAt: `${today}T12:00:00+08:00`,
      purpose: '<img src=x onerror=alert(1)> Seminar', destination: 'Division Office'
    }],
    todayMovements: [{ eventType: 'TIME_IN', occurredAt: `${today}T07:05:00+08:00` }]
  };
  const snapshot = {
    syncedAt: `${today}T07:10:00+08:00`, serverDate: today,
    data: { serverDate: today, directory: { schoolDate: today, authorizationCoverage: { obIncluded: true, leaveIncluded: true, movementsIncluded: true } } }
  };
  const ctx = evaluateOfflineGateContext(staff, snapshot, [], Date.parse(`${today}T08:05:00+08:00`));
  const pending = confirmOfflineGateIdentity(staff, staff.badge, ctx);
  const dialog = elements[0];
  assert.ok(dialog);
  assert.equal(dialog.focused, true, 'dialog container receives initial focus');
  const buttons = findAll(dialog, n => n.tagName === 'BUTTON');
  const reviewBtn = buttons.find(b => b.textContent === 'Save for review');
  const outBtn = buttons.find(b => b.dataset.direction === 'TIME_OUT');
  const inBtn = buttons.find(b => b.dataset.direction === 'TIME_IN');
  assert.equal(reviewBtn.focused, false, 'Save for review must not steal initial focus');
  assert.ok(outBtn.classList.contains('is-recommended'), 'Record OUT is highlighted as expected next movement');
  assert.equal(inBtn.classList.contains('is-recommended'), false);
  assert.equal(outBtn.disabled, false);
  const fullText = collectText(dialog);
  assert.match(fullText, /Teacher · Science/);
  assert.match(fullText, /Approved OB · Exit/);
  assert.match(fullText, /Division Office/);
  assert.doesNotMatch(fullText, /OB\/OOO authorization not live-verified/);
  assert.equal(findAll(dialog, n => n.tagName === 'IMG').length, 1, 'no injected HTML elements from OB text');

  // Click Record OUT resolves cleanly
  outBtn.listeners.click[0]();
  assert.equal(await pending, 'TIME_OUT');
});

test('portal.html includes offline-gate-dialog styles and offline-attendance exposes gate observation queue fields', () => {
  assert.match(portalHtml, /dialog\.offline-gate-dialog/);
  assert.match(portalHtml, /\.offline-gate-primary-actions/);
  assert.match(offlineAttendanceJs, /gateBadge:\s*payload\?\.qr/);
  assert.match(offlineAttendanceJs, /gateDirection:\s*payload\?\.direction/);
  assert.doesNotMatch(portalJs, /OB\/OOO authorization not live-verified/);
});
