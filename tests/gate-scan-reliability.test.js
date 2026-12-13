'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const source = fs.readFileSync(require.resolve('../public/portal.js'), 'utf8');
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}
const offlinePolicy = between('  function gateScanCanUseOffline(', '  async function startStudentScanner(');
const decodeSource = between('  async function onStudentQrDecoded(', '  function gateLeaveBlocksDtr(');
const badge = 'TCH:11111111-1111-4111-8111-111111111111';
const learnerBadge = 'JHS:22222222-2222-4222-8222-222222222222';
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function decoder({ api = async () => ({ teacher: {}, student: {} }), show = async () => {} } = {}) {
  const elements = new Map(['studentScanNotice', 'studentScanResult', 'studentScanFeedback'].map(id => [id, { hidden: true }]));
  const calls = [], captures = [], errors = [];
  let now = 10000;
  const context = {
    $: id => elements.get(id), user: { role: 'GATE_KEEPER' }, navigator: { onLine: true },
    window: { AttendigoConnectivity: { reportTransportFailure() {} } },
    Date: { now: () => now },
    attendanceSubmissionPending: false, scannedStudent: null, scannedTeacher: null,
    gateScanType: 'BOTH', gateQrDecodePending: false, gateLastDecodedBadge: null, gateLastDecodedAt: 0,
    offlineGateLastBadge: null, offlineGateLastSeenAt: 0, offlineGateDecodePending: false, offlineGateVerificationOpen: false,
    gateScannerIsOffline: () => false,
    api: async (...args) => { calls.push(args); return api(...args); },
    showGatePersonResult: show,
    recordNativeOfflineGateObservation: async raw => { captures.push(raw); return { eventId: 'pending' }; },
    showScanErrorModal: (message, title) => {
      errors.push({ message, title });
      elements.set('studentScanErrorModal', { hidden: false });
    }
  };
  vm.runInNewContext(offlinePolicy + decodeSource, context);
  return { context, elements, calls, captures, errors, decode: context.onStudentQrDecoded, advance: ms => { now += ms; } };
}

test('Gatekeeper reserves one camera decode through lookup and photo/preview completion', async () => {
  const lookup = defer(), photo = defer();
  let renders = 0;
  const h = decoder({ api: () => lookup.promise, show: async () => { renders++; await photo.promise; } });
  const first = h.decode(badge);
  await h.decode(badge);
  await h.decode(learnerBadge);
  assert.equal(h.calls.length, 1, 'camera frames cannot create concurrent lookups');
  lookup.resolve({ teacher: {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(renders, 1);
  await h.decode(badge);
  assert.equal(h.calls.length, 1, 'reservation covers slow photo and preview requests');
  photo.resolve();
  await first;
  assert.equal(h.context.gateQrDecodePending, false);
  await h.decode(badge);
  assert.equal(h.calls.length, 1, 'held QR does not immediately repeat');
  h.advance(3100);
  await h.decode(badge);
  assert.equal(h.calls.length, 2);
});

for (const [label, code] of [['teacher', badge], ['learner', learnerBadge]]) {
  for (const failure of [Object.assign(Error('School server temporarily unreachable'), { isNetworkError: true }),
    Object.assign(Error('School temporarily unavailable'), { status: 503 })]) {
    test(`${label} gate lookup uses signed offline workflow for ${failure.status || 'transport'} failure`, async () => {
      const h = decoder({ api: async () => { throw failure; } });
      await h.decode(code);
      assert.deepEqual(h.captures, [code]);
      assert.deepEqual(h.errors, []);
      assert.equal(h.context.gateQrDecodePending, false);
      assert.equal(h.elements.get('studentScanNotice').hidden, true);
    });
  }
}

test('Gatekeeper never converts permission/policy errors to offline authorization and suppresses error loops', async () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429]) {
    const h = decoder({ api: async () => { throw Object.assign(Error('Denied'), { status }); } });
    await h.decode(badge);
    h.advance(4000);
    await h.decode(badge);
    assert.equal(h.calls.length, 1, 'an open error dialog pauses the camera callbacks');
    assert.equal(h.errors.length, 1);
    assert.deepEqual(h.captures, []);
    h.context.navigator.onLine = false;
    assert.equal(h.context.gateScanCanUseOffline({ status, isNetworkError: true }), false,
      'a server denial stays authoritative even if network state changes');
  }
});

test('Gatekeeper handles connection loss during registered-photo loading with the same offline verification', async () => {
  const h = decoder({ show: async () => { throw Object.assign(Error('Photo service unavailable'), { status: 503 }); } });
  await h.decode(badge);
  assert.deepEqual(h.captures, [badge]);
  assert.deepEqual(h.errors, []);
});

test('gate photo retrieval uses the shared browser cookie without a stale tab bearer', async () => {
  const photoSource = between('  async function photoDataUrl(', '  async function uploadStudentPhoto(');
  let request;
  const context = {
    token: 'expired-tab-token',
    fetch: async (url, options) => { request = { url, options }; return { ok: true, blob: async () => ({}) }; },
    FileReader: class { readAsDataURL() { this.result = 'data:image/png;base64,fixture'; this.onload(); } }
  };
  vm.runInNewContext(photoSource, context);
  assert.equal(await context.photoDataUrl('/api/gate/teacher/photo/example', true), 'data:image/png;base64,fixture');
  assert.equal(request.options.credentials, 'same-origin');
  assert.equal(request.options.headers?.Authorization, undefined);
  context.fetch = async () => ({ ok: false, status: 401 });
  await assert.rejects(context.photoDataUrl('/api/gate/teacher/photo/example', true), error => error.status === 401 && !error.isNetworkError);
  context.fetch = async () => { throw Error('connection lost'); };
  await assert.rejects(context.photoDataUrl('/api/gate/teacher/photo/example', true), error => error.isNetworkError === true);
});

test('uncertain teacher gate write retains its idempotency key for retry and never claims it was rejected', async () => {
  const eventSource = between('  async function recordTeacherAutomaticGatePunch(', '  async function recordTeacherGatePunch(');
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { checked: true, hidden: false, disabled: false });
    return elements.get(id);
  };
  const requests = [], notices = [];
  const context = {
    $: get, user: { role: 'GATE_KEEPER' }, navigator: { onLine: true },
    scannedTeacher: { qrToken: badge.slice(4), fullName: 'Fictional Teacher', expectedGateEventType: 'TIME_IN' },
    scannedStudent: null, crypto: { randomUUID },
    beginAttendanceSubmission: () => () => {}, refreshGateShift: () => {}, showToast: () => {},
    showScanErrorModal: (message, title) => notices.push({ message, title }),
    api: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      if (requests.length === 1) throw Object.assign(Error('Temporary network outage'), { isNetworkError: true });
      return { event: { eventType: 'TIME_IN' }, autoDtr: { status: 'REVIEW_REQUIRED', reason: 'SCHEDULE_UNAVAILABLE' } };
    }
  };
  vm.runInNewContext(offlinePolicy + eventSource, context);
  await context.recordTeacherAutomaticGatePunch();
  assert.ok(context.scannedTeacher);
  assert.equal(notices[0].title, 'Gate confirmation pending');
  assert.match(notices[0].message, /confirmation is unavailable/i);
  await context.recordTeacherAutomaticGatePunch();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].clientEventKey, requests[1].clientEventKey);
  assert.equal(context.scannedTeacher, null);
  assert.match(get('studentScanFeedback').textContent, /time-in saved/);
});

test('native gate readiness distinguishes unavailable storage, saved reviews and unusable offline details', async () => {
  const statusSource = between('  async function refreshNativeGateOfflineStatus(', '  function ensureNativeGateOfflineControls(');
  const elements = new Map([
    'nativeGateOfflineStatus', 'nativeGateOfflineBox', 'nativeGateOfflineTitle',
    'nativeGateOfflineDetails', 'nativeGateOfflineQueue', 'nativeGateOfflineSymbol'
  ].map(id => [id, { textContent: '', hidden: false, dataset: {} }]));
  const get = id => elements.get(id);
  const freshSnapshot = () => ({
    serverDate: '2026-12-12', syncedAt: '2026-12-12T00:00:00.000Z',
    data: { directory: {
      schoolDate: '2026-12-12', learners: [{ badge: learnerBadge }], staff: [{ badge }],
      photoCoverage: { cached: 1 }, authorizationCoverage: { obIncluded: true }
    } }
  });
  let authorized = { claims: { schoolId: 'school-1', accountId: 'guard-1' }, snapshot: freshSnapshot() };
  let queue = null, queueReads = 0;
  const context = {
    $: get, Date,
    offlineManilaDateIso: () => '2026-12-12', offlineManilaTime: () => '08:00',
    resolveGateOfflineDirectory: async () => authorized,
    window: { AttendigoOffline: { snapshotForVerifiedClaims: async claims => {
      queueReads++;
      assert.equal(claims, authorized.claims, 'queue status must stay bound to the authorized account');
      if (!queue) throw Error('Storage unavailable');
      return queue;
    } } }
  };
  vm.runInNewContext(statusSource, context);
  await context.refreshNativeGateOfflineStatus();
  assert.match(get('nativeGateOfflineTitle').textContent, /could not be checked/i);
  assert.match(get('nativeGateOfflineStatus').textContent, /before saving another scan/i);
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'true');
  assert.notEqual(get('nativeGateOfflineSymbol').textContent, '✓');
  assert.equal(get('nativeGateOfflineQueue').hidden, true);
  assert.doesNotMatch(get('nativeGateOfflineDetails').textContent, /No saved scans|0 queued/i,
    'an unreadable queue must never be presented as an empty queue');

  queue = { byType: { GATE_OBSERVATION: 0, QR_SCAN: 5 }, waiting: 5 };
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'false');
  assert.equal(get('nativeGateOfflineSymbol').textContent, '✓');
  assert.match(get('nativeGateOfflineTitle').textContent, /keep scanning/i);
  assert.match(get('nativeGateOfflineDetails').textContent, /No saved scans waiting to send or review/i);
  assert.match(get('nativeGateOfflineDetails').textContent, /2 badge records/);
  assert.match(get('nativeGateOfflineDetails').textContent, /1 photo available/);
  assert.equal(get('nativeGateOfflineQueue').textContent, '');
  assert.equal(get('nativeGateOfflineQueue').hidden, true,
    'other operation types must not become pending gate scans');

  queue = { byType: { GATE_OBSERVATION: 3 }, waiting: 0, needsReview: 3, pausedCount: 0 };
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineQueue').hidden, false);
  assert.match(get('nativeGateOfflineQueue').textContent, /3 saved scans.*sending or review/i,
    'retained review rows remain visible even when no rows are waiting to upload');
  assert.doesNotMatch(get('nativeGateOfflineQueue').textContent, /automatically|attendance (saved|confirmed)/i);
  assert.doesNotMatch(get('nativeGateOfflineDetails').textContent, /No saved scans/i);

  authorized.snapshot.data.directory.schoolDate = '2026-12-11';
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'true');
  assert.match(get('nativeGateOfflineTitle').textContent, /need updating/i,
    'the directory date takes precedence over a newer snapshot server date');
  assert.match(get('nativeGateOfflineStatus').textContent, /Reconnect.*may need review/i);
  assert.match(get('nativeGateOfflineDetails').textContent, /approval information is unavailable/i);
  assert.doesNotMatch(get('nativeGateOfflineDetails').textContent, /Last updated today/i);

  authorized.snapshot = freshSnapshot();
  authorized.snapshot.data.directory.learners = [];
  authorized.snapshot.data.directory.staff = [];
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'true');
  assert.match(get('nativeGateOfflineTitle').textContent, /No badge details saved/i);
  assert.match(get('nativeGateOfflineStatus').textContent, /only be saved for review/i,
    'an empty directory must disclose the existing review-only capture boundary');

  // The resolver returns null when either the signed snapshot or authorization is unavailable.
  authorized = null;
  const readsBeforeMissingSnapshot = queueReads;
  await context.refreshNativeGateOfflineStatus();
  assert.equal(queueReads, readsBeforeMissingSnapshot);
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'true');
  assert.match(get('nativeGateOfflineTitle').textContent, /Connect to prepare offline scanning/i);
  assert.match(get('nativeGateOfflineDetails').textContent, /unavailable until your access is checked/i);
  assert.equal(get('nativeGateOfflineQueue').textContent, '');
  assert.equal(get('nativeGateOfflineQueue').hidden, true);

  // Losing authorization after a reassuring status must remove its saved-data claims.
  authorized = { claims: { schoolId: 'school-1', accountId: 'guard-1' }, snapshot: freshSnapshot() };
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'false');
  assert.equal(get('nativeGateOfflineQueue').hidden, false);
  authorized = null;
  await context.refreshNativeGateOfflineStatus();
  assert.equal(get('nativeGateOfflineBox').dataset.attention, 'true');
  assert.doesNotMatch(get('nativeGateOfflineTitle').textContent, /keep scanning/i);
  assert.doesNotMatch(get('nativeGateOfflineDetails').textContent, /2 badge records|1 photo available|Last updated today/i);
  assert.equal(get('nativeGateOfflineQueue').textContent, '');
  assert.equal(get('nativeGateOfflineQueue').hidden, true);
});

test('offline gate verification never predicts a new movement from an unreadable prior queue', async () => {
  const recordSource = between('  async function recordNativeOfflineGateObservation(', '  async function refreshNativeGateOfflineStatus(');
  let confirmations = 0, writes = 0;
  const context = {
    gateScanType: 'BOTH', Date, crypto: { randomUUID },
    resolveGateOfflineDirectory: async () => ({ claims: { schoolId: 'school-1', accountId: 'guard-1' }, snapshot: { data: { directory: {} } } }),
    window: { AttendigoOfflineAuthorizationStore: { captureTimestamp: async () => new Date().toISOString() }, AttendigoOffline: {
      listForVerifiedClaims: async () => { throw Error('Storage unavailable'); },
      enqueueForVerifiedClaims: async () => { writes++; }
    } },
    confirmOfflineGateIdentity: async () => { confirmations++; return 'TIME_IN'; }
  };
  vm.runInNewContext(recordSource, context);
  await assert.rejects(context.recordNativeOfflineGateObservation(badge), /Pending gate scans could not be read/);
  context.window.AttendigoOffline.listForVerifiedClaims = async () => ({ items: [{ type: 'GATE_OBSERVATION', gateBadge: null, capturedAtDevice: null }] });
  await assert.rejects(context.recordNativeOfflineGateObservation(badge), /Pending gate scans could not be read/);
  assert.equal(confirmations, 0);
  assert.equal(writes, 0);
});
