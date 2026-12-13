'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto, generateKeyPairSync, randomUUID } = require('node:crypto');
const { offlineAuthorizationContext, issueOfflineLease } = require('../offline-authorization-lease');
const { issueOfflineClassQrGrant, verifyOfflineClassQrToken } = require('../offline-qr-grant');

const source = name => fs.readFileSync(require.resolve('../public/' + name), 'utf8');
const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
// The two-minute fast clock crosses midnight in Manila. A raw date comparison
// would hide today's otherwise valid class QR before its handler could run.
const SCHOOL_NOW = Date.parse('2026-12-11T15:59:30.000Z');
const PERIOD_ID = '11111111-1111-4111-8111-111111111111';

function browser(clockOffsetMs) {
  let clock = SCHOOL_NOW - clockOffsetMs;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const records = new Map(), nodes = [], timers = [], windowEvents = new Map(), documentEvents = new Map();
  const makeNode = tag => {
    const node = {
      tagName: tag.toUpperCase(), children: [], attributes: {}, dataset: {}, style: {},
      hidden: false, disabled: false, value: '', textContent: '', listeners: new Map(),
      classList: { add() {}, toggle() {} },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this.attributes[key] = String(value); if (['value', 'id'].includes(key)) this[key] = String(value); },
      removeAttribute(key) { delete this.attributes[key]; },
      addEventListener(type, listener) { const list = this.listeners.get(type) || []; list.push(listener); this.listeners.set(type, list); },
      async click() { for (const listener of this.listeners.get('click') || []) await listener({ target: this, currentTarget: this }); },
      querySelector(selector) { return flatten(this).find(child => selector === '[role="status"]' && child.attributes?.role === 'status') || null; }
    };
    nodes.push(node);
    return node;
  };
  const document = {
    readyState: 'loading', hidden: false,
    createElement: makeNode,
    createTextNode: text => ({ textContent: text }),
    getElementById: id => nodes.find(node => node.id === id) || null,
    addEventListener(type, handler) { documentEvents.set(type, handler); }
  };
  const window = {
    addEventListener(type, handler) { const list = windowEvents.get(type) || []; list.push(handler); windowEvents.set(type, list); }
  };
  const indexedDB = { open() {
    const request = { result: {
      close() {},
      transaction() {
        const tx = { abort() { this.onabort?.(); } };
        tx.objectStore = () => ({
          get(role) {
            const get = {};
            setImmediate(() => { get.result = records.get(role); get.onsuccess?.(); if (!tx.error) tx.oncomplete?.(); });
            return get;
          },
          put(row) { records.set(row.role, row); }
        });
        return tx;
      }
    } };
    setImmediate(() => request.onsuccess?.());
    return request;
  } };
  const context = vm.createContext({
    window, document, indexedDB, Date: Clock, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, Intl,
    navigator: { onLine: false },
    setTimeout(callback, delay) { const timer = { callback, delay, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; }
  });
  for (const script of ['offline-lease-crypto.js', 'offline-authorization-store.js', 'offline-qr-client.js']) {
    vm.runInContext(source(script), context, { filename: script });
  }
  const runtime = source('offline-dashboard-runtime.js');
  assert.ok(runtime.includes('  const runtimeApi = Object.freeze({'));
  vm.runInContext(runtime.replace('  const runtimeApi = Object.freeze({',
    '  const runtimeApi = Object.freeze({ renderGatekeeperWorkspace, renderTeacherWorkspace, renderStudentWorkspace, verifiedCaptureTime, watchLeaseExpiry,'), context);
  const api = window.AttendigoOfflineAuthorizationStore;
  const queue = [];
  window.AttendigoOffline = { enqueueForVerifiedClaims: async (claims, item) => { queue.push({ claims, ...item }); } };
  const authorize = async (role, accountId = role.toLowerCase() + '-1') => {
    const now = clock + clockOffsetMs;
    const input = {
      user: { role, schoolId: 'school-1', userId: accountId, studentAccountId: accountId, departmentId: 'department-1' },
      sessionId: 'session-' + accountId, expiresAt: new Date(now + 60000).toISOString(), now, privateKey
    };
    const expected = offlineAuthorizationContext(input), prepared = await api.begin(role, expected);
    const lease = issueOfflineLease({ ...input, devicePublicKey: prepared.devicePublicKey });
    assert.equal(await api.complete(role, prepared.generation, lease, expected), true);
    return api.authorize(role);
  };
  return { window, document, context, api, nodes, makeNode, records, timers, queue, windowEvents, documentEvents,
    runtime: window.AttendigoOfflineDashboardRuntime, authorize,
    now: () => clock, advance: ms => { clock += ms; }, clockOffsetMs };
}

function flatten(node) { return [node, ...(node.children || []).flatMap(flatten)]; }
function byText(root, text) { return flatten(root).find(node => node.textContent === text); }
function byLabel(root, text) { return flatten(root).find(node => node.attributes?.['aria-label'] === text); }
function textOf(root) { return flatten(root).map(node => node.textContent || '').join(' '); }

async function teacherFixture(browser, { startsAt = SCHOOL_NOW - 30000, closesAt = SCHOOL_NOW + 45000, policy = null } = {}) {
  const claims = await browser.authorize('TEACHER');
  const grant = issueOfflineClassQrGrant({
    schoolId: claims.schoolId, periodId: PERIOD_ID, schoolDate: '2026-12-11', teacherUserId: claims.accountId,
    gradeLevel: '8', section: 'A', subjectName: 'Mathematics', startsAt, closesAt,
    devicePublicKey: browser.records.get('TEACHER').device.publicKey, privateKey, now: SCHOOL_NOW
  });
  const period = { periodId: PERIOD_ID, gradeLevel: '8', section: 'A', subjectName: 'Mathematics',
    startTime: '23:00', endTime: '23:59', weekdays: [5], isAssignedTeacher: true,
    schedulePolicy: policy || { eligible: true, code: 'REGULAR_CLASS', statusLabel: 'Scheduled', reason: 'Scheduled class.' } };
  const snapshot = { data: { serverDate: '2026-12-11', teacher: {
    periods: [period], rosters: {}, finalizations: [],
    offlineQrGrants: { [PERIOD_ID]: { payload: grant.payload, signature: grant.signature,
      startsAt: new Date(startsAt).toISOString(), closesAt: new Date(closesAt).toISOString() } }
  } } };
  return { claims, grant, period, snapshot };
}

async function renderTeacher(browser, fixture) {
  const container = browser.makeNode('main');
  const capture = await browser.runtime.verifiedCaptureTime(fixture.claims);
  browser.runtime.renderTeacherWorkspace(container, fixture.claims, fixture.snapshot, async () => {}, () => ({ marksByPeriod: {} }), capture.now - browser.now());
  return container;
}

async function renderNativeTeacher(browser, fixture) {
  const host = browser.makeNode('section'); host.id = 'manualFolio';
  const sheet = browser.makeNode('section'); sheet.id = 'mfSheet'; host.append(sheet);
  const state = { period: fixture.period, offlineClaims: null, snapshot: null, offlineClockOffsetMs: null };
  browser.window.AttendigoInlineOffline = { getContext: () => ({ claims: fixture.claims, snapshot: fixture.snapshot }) };
  Object.assign(browser.context, { state, host, el: id => browser.document.getElementById(id), isOnlineNow: () => false });
  const script = source('manual-folio.js');
  const start = script.indexOf(' async function refreshOfflineCaptureNow()');
  const end = script.indexOf(' async function hydratePeriodFromSnapshot()', start);
  assert.ok(start > 0 && end > start);
  vm.runInContext(script.slice(start, end) + '\nwindow.testNativeQr={loadEncryptedTeacherSnapshot,renderOfflineQrPanel};', browser.context);
  await browser.window.testNativeQr.loadEncryptedTeacherSnapshot();
  browser.window.testNativeQr.renderOfflineQrPanel();
  return host;
}

function verifyGenerated(raw, grant, now) {
  assert.ok(raw.startsWith('ATTENDIGO-OFFLINE-QR:v1:'), 'UI must produce an actual signed QR');
  const [grantPayload, grantSignature, tokenPayload, tokenSignature] = raw.slice('ATTENDIGO-OFFLINE-QR:v1:'.length).split('.');
  const verified = verifyOfflineClassQrToken({ grantPayload, grantSignature, tokenPayload, tokenSignature,
    trustedIssuer: grant.issuerPublicKey, expectedSchoolId: 'school-1', now });
  assert.ok(verified, 'school server must verify the displayed teacher token');
  const token = JSON.parse(Buffer.from(tokenPayload, 'base64url').toString('utf8'));
  assert.equal(token.issuedAt, now, 'rotating token must use the verified effective capture time');
}

test('fallback gate saves verified device-observed time with fast or slow clocks and refuses revoked capture', async () => {
  for (const offset of [-120000, 120000]) {
    const b = browser(offset), claims = await b.authorize('GATE_KEEPER'), container = b.makeNode('main');
    b.runtime.renderGatekeeperWorkspace(container, claims, { data: { gateDirectory: { learners: [], staff: [] } } }, async () => {});
    const input = flatten(container).find(node => node.tagName === 'INPUT');
    const save = byText(container, 'Record gate observation');
    input.value = 'TCH:' + randomUUID();
    await save.click();
    assert.equal(b.queue.length, 1, offset);
    assert.equal(b.queue[0].payload.capturedAtDevice, new Date(SCHOOL_NOW).toISOString());
    assert.equal(b.queue[0].type, 'GATE_OBSERVATION');
    await b.api.revoke('GATE_KEEPER');
    input.value = 'TCH:' + randomUUID();
    await save.click();
    assert.equal(b.queue.length, 1, 'revoked helper cannot fall back to raw time');
    assert.match(textOf(container), /authorization is unavailable or expired/i);
  }
});

test('fallback teacher QR stays available across clock skew and Manila midnight, then student verification uses its own verified clock', async () => {
  for (const offset of [-120000, 120000]) {
    const b = browser(offset), fixture = await teacherFixture(b), container = await renderTeacher(b, fixture);
    const issue = byText(container, 'Generate signed offline class QR');
    assert.ok(issue, 'valid class must remain selectable despite raw expiry/date skew');
    await issue.click();
    const raw = byLabel(container, 'Signed offline class QR payload').value;
    verifyGenerated(raw, fixture.grant, SCHOOL_NOW);
    const student = browser(-offset), studentClaims = await student.authorize('STUDENT'), studentContainer = student.makeNode('main');
    student.runtime.renderStudentWorkspace(studentContainer, studentClaims, { data: { student: {
      profile: { gradeLevel: '8', section: 'A' }, offlineQrIssuerPublicKey: fixture.grant.issuerPublicKey
    } } }, async () => {});
    const input = byLabel(studentContainer, 'Signed offline class QR code');
    input.value = raw;
    await byText(studentContainer, 'Verify & Save for Later').click();
    assert.equal(student.queue.length, 1, textOf(studentContainer));
    assert.equal(student.queue[0].payload.capturedAtDevice, new Date(SCHOOL_NOW).toISOString());
    input.value = raw;
    await byText(studentContainer, 'Verify & Save for Later').click();
    assert.equal(student.queue.length, 1, 'same rotating token is not saved twice');
    assert.match(textOf(studentContainer), /Duplicate QR scan/);
    await student.api.revoke('STUDENT');
    input.value = raw;
    await byText(studentContainer, 'Verify & Save for Later').click();
    assert.equal(student.queue.length, 1);
    assert.match(textOf(studentContainer), /authorization is unavailable or expired/i);
  }
});

test('native teacher QR uses verified clock for visual policy and signed issuance at both offset directions', async () => {
  for (const offset of [-120000, 120000]) {
    const b = browser(offset), fixture = await teacherFixture(b), claimsBefore = JSON.stringify(fixture.claims);
    const host = await renderNativeTeacher(b, fixture), issue = b.document.getElementById('mfOfflineQrBtn');
    assert.ok(issue, 'native view must not hide a still-valid grant because of raw device time');
    await issue.click();
    verifyGenerated(b.document.getElementById('mfOfflineQrPayload').value, fixture.grant, SCHOOL_NOW);
    assert.equal(JSON.stringify(fixture.claims), claimsBefore, 'UI offset must never rewrite signed claims');
    await b.api.revoke('TEACHER');
    await issue.click();
    assert.equal(b.document.getElementById('mfOfflineQrPayload').value, '');
    assert.match(textOf(host), /authorization is unavailable or expired/i);
  }
});

test('both teacher issuers preserve schedule denial and enforce class-window boundaries with effective time', async () => {
  for (const native of [false, true]) {
    for (const edge of ['before', 'after']) {
      const b = browser(edge === 'before' ? -120000 : 120000);
      const fixture = await teacherFixture(b, edge === 'before' ? { startsAt: SCHOOL_NOW + 10000 } : { closesAt: SCHOOL_NOW + 10000 });
      const root = native ? await renderNativeTeacher(b, fixture) : await renderTeacher(b, fixture);
      if (edge === 'after') b.advance(10000);
      await byText(root, 'Generate signed offline class QR').click();
      assert.equal(byLabel(root, 'Signed offline class QR payload').value, '');
      assert.match(textOf(root), edge === 'before' ? /not opened|opens at/ : /ended/);
    }
    const b = browser(-120000), fixture = await teacherFixture(b, { policy: {
      eligible: false, code: 'CLASS_SUSPENDED', statusLabel: 'Suspended', reason: 'Class suspended by school.'
    } });
    const root = native ? await renderNativeTeacher(b, fixture) : await renderTeacher(b, fixture);
    assert.equal(byText(root, 'Generate signed offline class QR'), undefined);
    assert.match(textOf(root), /Class suspended by school/);
  }
});

test('offline shell expiry follows verified time, rechecks on wake and never extends the original signed lease', async () => {
  for (const offset of [-120000, 120000]) {
    const b = browser(offset), claims = await b.authorize('TEACHER'), mount = b.makeNode('main'), locked = b.makeNode('section');
    mount.append(b.makeNode('section')); locked.hidden = true;
    await b.runtime.watchLeaseExpiry(claims, mount, locked);
    const timer = b.timers.find(timer => !timer.cleared);
    assert.equal(timer.delay, 60001, 'fast/slow clock must not shorten or lengthen the signed window');
    assert.equal(mount.hidden, false);
    b.advance(60001);
    await timer.callback();
    assert.equal(mount.hidden, true);
    assert.equal(mount.children.length, 0);
    assert.equal(locked.hidden, false);
  }
  const b = browser(-120000), claims = await b.authorize('TEACHER'), mount = b.makeNode('main'), locked = b.makeNode('section');
  await b.runtime.watchLeaseExpiry(claims, mount, locked);
  await b.api.revoke('TEACHER');
  await b.documentEvents.get('visibilitychange')();
  assert.equal(mount.hidden, true, 'revocation during standby locks on wake');
});

test('shell expiry revalidation rejects a different account or a replaced device without extending the original view', async () => {
  const switched = browser(120000), first = await switched.authorize('TEACHER'), mount = switched.makeNode('main');
  await switched.runtime.watchLeaseExpiry(first, mount, null);
  await switched.authorize('TEACHER', 'another-teacher');
  for (const handler of switched.windowEvents.get('pageshow')) await handler();
  assert.equal(mount.hidden, true);

  const renewed = browser(-120000), original = await renewed.authorize('TEACHER'), originalMount = renewed.makeNode('main');
  await renewed.runtime.watchLeaseExpiry(original, originalMount, null);
  renewed.advance(30000);
  const current = await renewed.authorize('TEACHER');
  assert.ok(current.expiresAt > original.expiresAt);
  assert.notEqual(current.device, original.device);
  for (const handler of renewed.windowEvents.get('pageshow')) await handler();
  assert.equal(originalMount.hidden, true, 'device replacement requires rehydration with its new signed claims');
  assert.equal(renewed.timers.some(timer => !timer.cleared), false);
});
