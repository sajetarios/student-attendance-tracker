'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, generateKeyPairSync } = require('node:crypto');
const { offlineAuthorizationContext, issueOfflineLease } = require('../offline-authorization-lease');
const { issueOfflineClassQrGrant, verifyOfflineClassQrToken } = require('../offline-qr-grant');

const readPublic = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const publicJwkRaw = signer.publicKey.export({ format: 'jwk' });
const trustedIssuer = { crv: publicJwkRaw.crv, kty: publicJwkRaw.kty, x: publicJwkRaw.x, y: publicJwkRaw.y };
const ALL_ROLES = ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT'];

function createMultiDbMock() {
  const databases = new Map();
  const getDbState = name => {
    if (!databases.has(name)) databases.set(name, new Map());
    return databases.get(name);
  };
  const getStoreMap = (dbName, storeName) => {
    const dbState = getDbState(dbName);
    if (!dbState.has(storeName)) dbState.set(storeName, new Map());
    return dbState.get(storeName);
  };
  const indexedDB = {
    async databases() {
      return [...databases.keys()].map(name => ({ name, version: 1 }));
    },
    open(name, version) {
      const existed = databases.has(name);
      const dbState = getDbState(name);
      const db = {
        objectStoreNames: { contains: s => dbState.has(s) },
        createObjectStore(s) {
          const map = getStoreMap(name, s);
          return {
            indexNames: { contains: () => true },
            createIndex() {},
            _map: map
          };
        },
        close() {},
        transaction(storeNames) {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx = {
            error: null,
            aborted: false,
            abort() { this.aborted = true; this.onabort?.(); },
            objectStore(s) {
              const map = getStoreMap(name, s);
              const keyField = s === 'roles' || s === 'snapshots' || (name === 'attendigo-offline-snapshots-v1' && s === 'keys') ? 'role' : 'id';
              const runReq = fn => {
                const req = {};
                setImmediate(() => {
                  if (tx.aborted) return;
                  try {
                    req.result = fn();
                    req.onsuccess?.();
                    if (!tx.aborted && !tx.error) {
                      clearTimeout(tx._timer);
                      tx._timer = setImmediate(() => { if (!tx.aborted) tx.oncomplete?.(); });
                    }
                  } catch (err) {
                    tx.error = err;
                    tx.aborted = true;
                    tx.onabort?.();
                  }
                });
                return req;
              };
              return {
                get: k => runReq(() => map.get(k)),
                getAll: () => runReq(() => [...map.values()]),
                put: v => runReq(() => { map.set(v[keyField], v); return v[keyField]; }),
                add: v => runReq(() => {
                  if (map.has(v[keyField])) throw Object.assign(Error('ConstraintError'), { name: 'ConstraintError' });
                  map.set(v[keyField], v);
                  return v[keyField];
                }),
                delete: k => runReq(() => map.delete(k)),
                clear: () => runReq(() => map.clear()),
                index: idx => ({
                  getAll: val => runReq(() => [...map.values()].filter(r => r[idx] === val))
                })
              };
            }
          };
          for (const s of names) getStoreMap(name, s);
          return tx;
        }
      };
      const req = { result: db };
      setImmediate(() => {
        if (!existed && version !== undefined) {
          req.transaction = { objectStore: s => ({ indexNames: { contains: () => true }, createIndex() {} }), abort() {} };
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    }
  };
  return { indexedDB, databases, getStoreMap };
}

function bootBrowser(mock, { fetchImpl = async () => ({ ok: false, status: 503 }), pathname = '/portal.html', onLine = true, sessionUser = null } = {}) {
  const listeners = new Map();
  const elements = new Map();
  const makeEl = tag => {
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      children: [],
      attributes: {},
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      _listeners: {},
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(n, fn) { (this._listeners[n] ||= []).push(fn); },
      click() { for (const fn of (this._listeners.click || [])) fn({ currentTarget: this }); },
      querySelector() { return null; }
    };
    return node;
  };
  const mount = makeEl('section');
  mount.id = 'offline-authorized-workspace';
  mount.hidden = true;
  const lockedPanel = makeEl('section');
  const connBadge = makeEl('span');
  elements.set('offline-authorized-workspace', mount);

  const window = {
    location: { pathname, reload() { window._reloaded = true; } },
    addEventListener(name, fn) { (listeners.get(name) || listeners.set(name, []).get(name)).push(fn); },
    dispatchEvent(event) { for (const fn of (listeners.get(event.type) || [])) fn(event); }
  };
  const document = {
    readyState: 'loading',
    body: makeEl('body'),
    hidden: false,
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: sel => sel === '.connection' ? connBadge : sel === '.workspace-status' ? lockedPanel : null,
    createElement: makeEl,
    createTextNode: text => ({ nodeType: 3, textContent: String(text) })
  };
  const storageMap = new Map();
  if (sessionUser) storageMap.set('schoolAttendance.user', JSON.stringify(sessionUser));
  const sessionStorage = {
    getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
    setItem: (k, v) => { storageMap.set(String(k), String(v)); },
    removeItem: k => { storageMap.delete(k); }
  };
  const ctx = vm.createContext({
    window,
    document,
    navigator: { onLine, storage: { persisted: async () => true } },
    indexedDB: mock.indexedDB,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    Intl,
    Uint8Array,
    btoa,
    atob,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    sessionStorage,
    fetch: fetchImpl
  });
  for (const script of [
    'offline-dashboard-policy.js',
    'offline-lease-crypto.js',
    'offline-authorization-store.js',
    'offline-snapshot-store.js',
    'offline-qr-client.js',
    'offline-provisioning.js',
    'offline-attendance.js',
    'offline-lifecycle.js',
    'offline-dashboard-runtime.js'
  ]) {
    vm.runInContext(readPublic(script), ctx, { filename: script });
  }
  return { window, mount, lockedPanel, connBadge, ctx };
}

test('server-signed offline Teacher Class QR grant interoperates with browser signing and Student verification', async () => {
  const mock = createMultiDbMock();
  const browser = bootBrowser(mock);
  const device = await browser.window.AttendigoOfflineLeaseCrypto.createDeviceKey();
  const now = Date.now();
  const grant = issueOfflineClassQrGrant({
    schoolId: 'school-1',
    periodId: '11111111-1111-4111-8111-111111111111',
    schoolDate: '2026-11-28',
    teacherUserId: 'teacher-1',
    gradeLevel: 8,
    section: 'Narwhal',
    subjectName: 'Mathematics',
    startsAt: now - 60000,
    closesAt: now + 3600000,
    devicePublicKey: device.publicKey,
    privateKey,
    now
  });

  const signed = await browser.window.AttendigoOfflineQrClient.signOfflineClassQrToken({
    grantPayload: grant.payload,
    grantSignature: grant.signature,
    signBytes: async bytes => new Uint8Array(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.privateKey, bytes)),
    now
  });

  // Browser-side Student verification succeeds for matching school/grade/section
  const seen = new Set();
  const verified = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: signed.raw,
    trustedIssuer,
    expectedSchoolId: 'school-1',
    expectedGradeLevel: 8,
    expectedSection: 'narwhal',
    seenNonces: seen,
    now
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.grant.subjectName, 'Mathematics');

  // Server-side verification also accepts the exact browser-signed token
  const serverChecked = verifyOfflineClassQrToken({
    grantPayload: verified.grantPayload,
    grantSignature: verified.grantSignature,
    tokenPayload: verified.tokenPayload,
    tokenSignature: verified.tokenSignature,
    trustedIssuer,
    expectedSchoolId: 'school-1',
    now
  });
  assert.ok(serverChecked);
  assert.equal(serverChecked.grant.periodId, '11111111-1111-4111-8111-111111111111');

  // Local replay defense blocks duplicate nonce
  seen.add(verified.replayKey);
  const replay = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer, expectedSchoolId: 'school-1', expectedGradeLevel: 8, expectedSection: 'Narwhal', seenNonces: seen, now
  });
  assert.equal(replay.valid, false);
  assert.match(replay.reason, /Duplicate/);

  // Cross-school, wrong section, expired, and tampered QR all fail closed
  const wrongSchool = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer, expectedSchoolId: 'school-2', expectedGradeLevel: 8, expectedSection: 'Narwhal', now
  });
  assert.equal(wrongSchool.valid, false);
  const wrongSection = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer, expectedSchoolId: 'school-1', expectedGradeLevel: 8, expectedSection: 'Orion', now
  });
  assert.equal(wrongSection.valid, false);
  const expired = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: signed.raw, trustedIssuer, expectedSchoolId: 'school-1', expectedGradeLevel: 8, expectedSection: 'Narwhal', now: now + 600000
  });
  assert.equal(expired.valid, false);
  const flipFirst = s => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  const tamperedParts = signed.raw.split('.');
  tamperedParts[tamperedParts.length - 1] = flipFirst(tamperedParts[tamperedParts.length - 1]);
  const tampered = tamperedParts.join('.');
  const tamperedCheck = await browser.window.AttendigoOfflineQrClient.verifyOfflineClassQr({
    raw: tampered, trustedIssuer, expectedSchoolId: 'school-1', expectedGradeLevel: 8, expectedSection: 'Narwhal', now
  });
  assert.equal(tamperedCheck.valid, false);
  assert.equal(verifyOfflineClassQrToken({
    grantPayload: verified.grantPayload, grantSignature: verified.grantSignature,
    tokenPayload: verified.tokenPayload, tokenSignature: flipFirst(verified.tokenSignature),
    trustedIssuer, expectedSchoolId: 'school-1', now
  }), null);
});

test('encrypted snapshot store enforces per-role/account/epoch isolation and preserves legacy stores read-only', async () => {
  const mock = createMultiDbMock();
  // Seed legacy stores to confirm inventory reads without mutating or deleting them
  mock.getStoreMap('attendigo-gatekeeper-capture-v1', 'prepared').set('gatekeeper-device', {
    id: 'gatekeeper-device', owner: { schoolId: 'school-a', userId: 'acct-1' }, ciphertext: 'legacy-cipher'
  });
  mock.getStoreMap('attendigo-student-class-outbox-v1', 'scans').set('school-a:acct-1:sess-1', {
    id: 'school-a:acct-1:sess-1', owner: 'school-a:acct-1', state: 'PENDING'
  });

  const browser = bootBrowser(mock);
  const snaps = browser.window.AttendigoOfflineSnapshots;
  const claims = { role: 'PRINCIPAL', schoolId: 'school-a', accountId: 'acct-1', departmentId: null, epoch: 'epoch-1' };
  await snaps.save(claims, { etag: '"snap-v1-abc"', generatedAt: '2026-11-28T08:00:00.000Z', serverDate: '2026-11-28', data: { principal: { activeStudents: 420 } } });

  const loaded = await snaps.read(claims);
  assert.equal(loaded.data.principal.activeStudents, 420);
  assert.equal(await snaps.getEtag(claims), '"snap-v1-abc"');

  // Wrong epoch, wrong account, wrong school fail closed
  assert.equal(await snaps.read({ ...claims, epoch: 'epoch-2' }), null);
  assert.equal(await snaps.read({ ...claims, accountId: 'acct-2' }), null);
  assert.equal(await snaps.read({ ...claims, schoolId: 'school-b' }), null);

  // Legacy inventory detects legacy records without modifying them
  const legacy = await snaps.readLegacyInventory({ schoolId: 'school-a', accountId: 'acct-1' });
  assert.equal(legacy.gateLegacyProfilePresent, true);
  assert.equal(legacy.studentLegacyScans, 1);
  assert.equal(mock.getStoreMap('attendigo-gatekeeper-capture-v1', 'prepared').size, 1);

  // clearAll wipes snapshots only, leaving legacy stores completely untouched
  await snaps.clearAll();
  assert.equal(await snaps.read(claims), null);
  assert.equal(mock.getStoreMap('attendigo-gatekeeper-capture-v1', 'prepared').size, 1);
  assert.equal(mock.getStoreMap('attendigo-student-class-outbox-v1', 'scans').size, 1);
});

test('all seven roles provision automatically, unlock their canonical offline dashboard, enforce read-only vs capture roles, and revoke atomically on sign-out without deleting outbox', async () => {
  const routesByRole = {
    SCHOOL_ADMIN: '/portal.html',
    DEPARTMENT_HEAD: '/portal.html',
    TEACHER: '/portal.html',
    GATE_KEEPER: '/portal.html',
    PRINCIPAL: '/principal.html',
    PARENT: '/parent-portal.html',
    STUDENT: '/student-portal.html'
  };

  for (const role of ALL_ROLES) {
    const mock = createMultiDbMock();
    const now = Date.now();
    const user = {
      role,
      schoolId: 'school-1',
      userId: 'user-' + role,
      studentAccountId: 'user-' + role,
      departmentId: role === 'DEPARTMENT_HEAD' ? 'dept-1' : null,
      displayName: 'Test ' + role
    };
    const input = { user, sessionId: 'sess-' + role, expiresAt: new Date(now + 3600000).toISOString(), privateKey, now };
    let snapshotCalls = 0;

    const online = bootBrowser(mock, {
      onLine: true,
      pathname: routesByRole[role],
      sessionUser: user,
      fetchImpl: async (url, opts = {}) => {
        if (url === '/api/auth/offline-context') return { ok: true, status: 200, json: async () => offlineAuthorizationContext(input) };
        if (url === '/api/auth/offline-lease') return { ok: true, status: 200, json: async () => issueOfflineLease({ ...input, ...JSON.parse(opts.body) }) };
        if (url === '/api/offline/snapshot') {
          snapshotCalls++;
          if (opts.headers?.['If-None-Match'] === '"snap-etag-' + role + '"') return { ok: false, status: 304 };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              snapshotVersion: 1, role, schoolId: 'school-1', accountId: 'user-' + role, departmentId: user.departmentId,
              generatedAt: new Date(now).toISOString(), serverDate: '2026-11-28', etag: '"snap-etag-' + role + '"',
              data: {
                school: { schoolName: 'Synthetic High School' },
                serverDate: '2026-11-28',
                directory: { learners: [], staff: [] },
                teacher: { periods: [], rosters: {}, todayMarks: [] },
                student: { profile: { fullName: 'Learner One', gradeLevel: 8, section: 'A' }, recentAttendance: [], offlineQrIssuerPublicKey: trustedIssuer },
                parent: { children: [{ fullName: 'Child One', gradeLevel: 8, section: 'A' }], recentEvents: [] },
                departmentHead: { department: { departmentName: 'Math' }, staffCount: 5, verifiedStaffToday: 4 },
                schoolAdmin: { activeStudents: 100, activeStaff: 12, learnersSeenToday: 80, pendingGateReviews: 1 },
                principal: { activeStudents: 100, activeStaff: 12, learnersSeenToday: 80, activeDepartments: 3, departments: [] }
              }
            })
          };
        }
        return { ok: false, status: 503, json: async () => ({}) };
      }
    });

    const prov = await online.window.AttendigoOfflineLifecycle.provisionAndSnapshot(user);
    assert.equal(prov.status, 'READY', 'provisioning ready for ' + role);
    assert.equal(snapshotCalls, 1);

    // Second refresh reuses ETag (304) without re-downloading unchanged snapshot
    const claims = await online.window.AttendigoOfflineAuthorizationStore.authorize(role);
    const secondSnap = await online.window.AttendigoOfflineLifecycle.refreshSnapshot(claims);
    assert.equal(secondSnap.status, 'UNCHANGED');

    // Cold offline reopen at canonical route unlocks authorized workspace
    const offline = bootBrowser(mock, {
      onLine: false,
      pathname: routesByRole[role],
      fetchImpl: async () => { throw Error('offline'); }
    });
    await offline.window.AttendigoOfflineDashboardRuntime.boot();
    assert.equal(offline.mount.hidden, false, 'workspace unlocked offline for ' + role);
    assert.equal(offline.lockedPanel.hidden, true);

    // Cross-route reopen stays locked (fail closed)
    const wrongRoute = routesByRole[role] === '/principal.html' ? '/parent-portal.html' : '/principal.html';
    const crossRoute = bootBrowser(mock, { onLine: false, pathname: wrongRoute, fetchImpl: async () => { throw Error('offline'); } });
    await crossRoute.window.AttendigoOfflineDashboardRuntime.boot();
    assert.equal(crossRoute.mount.hidden, true, 'wrong route stays locked for ' + role);

    // Read-only roles cannot enqueue attendance mutations
    if (['PARENT', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN', 'PRINCIPAL'].includes(role)) {
      await assert.rejects(
        offline.window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
          type: 'MANUAL_MARKS', operationId: 'op-readonly-' + role, payload: { periodId: 'p', date: '2026-11-28', marks: [] }
        }),
        /not permitted for read-only roles/
      );
    }

    // Queue an attendance item for capture roles, then sign out: auth & snapshot revoke, outbox preserved!
    if (role === 'GATE_KEEPER') {
      await offline.window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
        type: 'GATE_OBSERVATION',
        operationId: '11111111-1111-4111-8111-111111111112',
        payload: { eventId: '11111111-1111-4111-8111-111111111112', qr: 'JHS:22222222-2222-4222-8222-222222222222', capturedAtDevice: new Date().toISOString() }
      });
      assert.equal(mock.getStoreMap('attendigo-device-attendance-v1', 'events').size, 1);
    }

    await online.window.AttendigoOfflineLifecycle.signOut();
    const afterLogout = bootBrowser(mock, { onLine: false, pathname: routesByRole[role], fetchImpl: async () => { throw Error('offline'); } });
    await afterLogout.window.AttendigoOfflineDashboardRuntime.boot();
    assert.equal(afterLogout.mount.hidden, true, 'locked after logout for ' + role);
    if (role === 'GATE_KEEPER') {
      assert.equal(mock.getStoreMap('attendigo-device-attendance-v1', 'events').size, 1, 'sign-out must never delete queued attendance');
    }
  }
});

test('unified outbox syncs GATE_OBSERVATION and STUDENT_OFFLINE_QR and persists confirmed receipts across reloads', async () => {
  const mock = createMultiDbMock();
  const gateUser = { role: 'GATE_KEEPER', schoolId: 'school-1', userId: 'gate-1' };
  const gateClaims = { role: 'GATE_KEEPER', schoolId: 'school-1', accountId: 'gate-1', epoch: 'ep-1' };

  const offlineGate = bootBrowser(mock, { onLine: false, sessionUser: null });
  const opId = '33333333-3333-4333-8333-333333333333';
  const committed = await offlineGate.window.AttendigoOffline.enqueueForVerifiedClaims(gateClaims, {
    type: 'GATE_OBSERVATION',
    operationId: opId,
    payload: { eventId: opId, qr: 'TCH:44444444-4444-4444-8444-444444444444', capturedAtDevice: '2026-11-28T00:05:00.000Z' }
  });
  assert.equal(committed.committed, true);

  // Reconnect online and sync
  const onlineGate = bootBrowser(mock, {
    onLine: true,
    sessionUser: gateUser,
    fetchImpl: async (url, opts) => {
      if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ user: gateUser }) };
      assert.equal(url, '/api/gate/offline/reconcile');
      const body = JSON.parse(opts.body);
      assert.equal(body.events[0].eventId, opId);
      return {
        ok: true,
        status: 200,
        json: async () => ({ officialAttendance: false, results: [{ eventId: opId, status: 'REVIEW_REQUIRED', officialAttendance: false }] })
      };
    }
  });
  const result = await onlineGate.window.AttendigoOffline.sync();
  assert.equal(result.confirmations[opId].status, 'REVIEW_REQUIRED');
  assert.equal(mock.getStoreMap('attendigo-device-attendance-v1', 'events').size, 0);

  // Fresh page context still reads durable lastConfirmedAt and confirmedCount from IndexedDB receipts store
  const reloaded = bootBrowser(mock, { onLine: false, sessionUser: gateUser });
  const snap = await reloaded.window.AttendigoOffline.snapshot();
  assert.equal(snap.pending, 0);
  assert.equal(snap.confirmedCount, 1);
  assert.ok(snap.lastConfirmedAt, 'persisted lastConfirmedAt must survive page reload');
});

test('STUDENT_OFFLINE_QR recovers from interrupted server ack via /api/offline/receipts/:operationId without duplicate POST', async () => {
  const mock = createMultiDbMock();
  const studentUser = { role: 'STUDENT', schoolId: 'school-1', studentAccountId: 'stu-acct-1' };
  const studentClaims = { role: 'STUDENT', schoolId: 'school-1', accountId: 'stu-acct-1', epoch: 'ep-1' };
  const opId = '55555555-5555-4555-8555-555555555555';

  const offlineStudent = bootBrowser(mock, { onLine: false, sessionUser: null });
  await offlineStudent.window.AttendigoOffline.enqueueForVerifiedClaims(studentClaims, {
    type: 'STUDENT_OFFLINE_QR',
    operationId: opId,
    payload: {
      grantPayload: 'gp', grantSignature: 'gs', tokenPayload: 'tp', tokenSignature: 'ts',
      capturedAtDevice: '2026-11-28T01:00:00.000Z', expectedStudentAccountId: 'stu-acct-1', expectedSchoolId: 'school-1'
    }
  });

  // First sync encounters a 503 after server committed (interrupted ack) -> attempts increments, record retained
  let postCount = 0;
  let receiptProbeCount = 0;
  const firstReconnect = bootBrowser(mock, {
    onLine: true,
    sessionUser: studentUser,
    fetchImpl: async url => {
      if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ user: studentUser }) };
      if (url === '/api/class-qr/offline-check-in') {
        postCount += 1;
        return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
      }
      throw Error('Unexpected URL on first attempt: ' + url);
    }
  });
  await firstReconnect.window.AttendigoOffline.sync();
  assert.equal(postCount, 1);
  const stored = mock.getStoreMap('attendigo-device-attendance-v1', 'events').get(opId);
  assert.equal(stored.attempts, 1, 'transient failure must increment attempts without altering queued record');

  // Subsequent reconnect probes /api/offline/receipts/:operationId and clears without issuing a duplicate POST
  const secondReconnect = bootBrowser(mock, {
    onLine: true,
    sessionUser: studentUser,
    fetchImpl: async url => {
      if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ user: studentUser }) };
      if (url === '/api/offline/receipts/' + opId) {
        receiptProbeCount += 1;
        return { ok: true, status: 200, json: async () => ({ confirmed: true, outcome: 'ACCEPTED', receiptId: 'rcpt-recovered-1' }) };
      }
      if (url === '/api/class-qr/offline-check-in') {
        postCount += 1;
        throw Error('Must not re-POST when durable server receipt is already confirmed');
      }
      throw Error('Unexpected URL on recovery attempt: ' + url);
    }
  });
  const recovered = await secondReconnect.window.AttendigoOffline.sync();
  assert.equal(receiptProbeCount, 1);
  assert.equal(postCount, 1, 'zero duplicate POSTs after receipt confirmation');
  assert.equal(recovered.confirmations[opId].status, 'ACCEPTED');
  assert.equal(mock.getStoreMap('attendigo-device-attendance-v1', 'events').size, 0);
});

test('offline-lifecycle consumes deferred session-guard handoff and hydrates sessionStorage on cookie-restored cold reopen', async () => {
  const mock = createMultiDbMock();
  const now = Date.now();
  const user = { role: 'GATE_KEEPER', schoolId: 'school-1', userId: 'gate-cold-1', displayName: 'Cold Gatekeeper' };
  const input = { user, sessionId: 'sess-cold', expiresAt: new Date(now + 3600000).toISOString(), privateKey, now };

  // Pre-seed a queued observation while offline (with empty sessionStorage)
  const offlineCap = bootBrowser(mock, { onLine: false, sessionUser: null });
  const opId = '66666666-6666-4666-8666-666666666666';
  await offlineCap.window.AttendigoOffline.enqueueForVerifiedClaims(
    { role: 'GATE_KEEPER', schoolId: 'school-1', accountId: 'gate-cold-1', epoch: 'ep-cold' },
    { type: 'GATE_OBSERVATION', operationId: opId, payload: { eventId: opId, qr: 'JHS:11111111-1111-4111-8111-111111111111', capturedAtDevice: new Date(now).toISOString() } }
  );

  // Simulate cookie-restored cold reopen: sessionStorage is EMPTY, session-guard verified before offline-lifecycle loaded
  let syncedGate = false;
  const coldOnline = bootBrowser(mock, {
    onLine: true,
    pathname: '/portal.html',
    sessionUser: null,
    fetchImpl: async (url, opts = {}) => {
      if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ user }) };
      if (url === '/api/auth/offline-context') return { ok: true, status: 200, json: async () => offlineAuthorizationContext(input) };
      if (url === '/api/auth/offline-lease') return { ok: true, status: 200, json: async () => issueOfflineLease({ ...input, ...JSON.parse(opts.body) }) };
      if (url === '/api/offline/snapshot') {
        return {
          ok: true, status: 200,
          json: async () => ({
            snapshotVersion: 1, role: 'GATE_KEEPER', schoolId: 'school-1', accountId: 'gate-cold-1', departmentId: null,
            generatedAt: new Date(now).toISOString(), serverDate: '2026-11-28', etag: '"snap-cold"',
            data: { school: { schoolName: 'Cold Test High' }, directory: { learners: [], staff: [] } }
          })
        };
      }
      if (url === '/api/gate/offline/reconcile') {
        syncedGate = true;
        return { ok: true, status: 200, json: async () => ({ officialAttendance: false, results: [{ eventId: opId, status: 'REVIEW_REQUIRED' }] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  await coldOnline.window.AttendigoOfflineLifecycle.provisionAndSnapshot(user);
  for (let i = 0; i < 20 && !syncedGate; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(syncedGate, true, 'cookie-restored cold reopen must hydrate sessionStorage user and flush queued outbox');
  assert.equal(mock.getStoreMap('attendigo-device-attendance-v1', 'events').size, 0);

  // Verify session-guard sets and clears window.__attendigoVerifiedSession on 401 and pagehide
  const guardSrc = fs.readFileSync(path.join(__dirname, '..', 'public/session-guard.js'), 'utf8');
  assert.match(guardSrc, /window\.__attendigoVerifiedSession = \{ user: payload\.user, expiresAt: payload\.expiresAt \};/);
  assert.match(guardSrc, /pagehide[\s\S]*window\.__attendigoVerifiedSession = null;/);
  const routesSrc = fs.readFileSync(path.join(__dirname, '..', 'offline-sync-routes.js'), 'utf8');
  assert.match(routesSrc, /offlineSigningConfigured:\s*Boolean\(issuerPublicKeyJwk\(\)\)|const offlineSigningConfigured = Boolean\(issuerPublicKeyJwk\(\)\)/);
});

test('auth-middleware enforces exact X-Attendigo-Queue-Owner matching for STUDENT sessions and blocks mismatches/devices', async () => {
  const { createAuthMiddleware } = require('../auth-middleware');
  const runCase = async ({ studentRow = null, deviceRow = null, headerOwner }) => {
    let queryCount = 0;
    const pool = {
      query: async sql => {
        queryCount += 1;
        if (sql.includes('FROM user_sessions')) return { rowCount: 0, rows: [] };
        if (sql.includes('FROM student_sessions')) return studentRow ? { rowCount: 1, rows: [studentRow] } : { rowCount: 0, rows: [] };
        if (sql.includes('UPDATE student_sessions')) return { rowCount: 1, rows: [] };
        if (sql.includes('FROM device_api_credentials')) return deviceRow ? { rowCount: 1, rows: [deviceRow] } : { rowCount: 0, rows: [] };
        return { rowCount: 0, rows: [] };
      }
    };
    const { authenticateSchoolClient } = createAuthMiddleware(pool);
    let status = 200, body = null, passed = false;
    const req = { headers: { cookie: '__Host-attendigo-student=test-token', 'x-attendigo-queue-owner': headerOwner } };
    const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; } };
    await authenticateSchoolClient(req, res, () => { passed = true; });
    return { status, body, passed, auth: req.auth, queryCount };
  };

  const baseStudent = {
    session_id: 'ss-1', school_id: 'sch-1', student_account_id: 'sa-1', student_id: 'stu-1',
    username: 'stu1', must_change_password: false, full_name: 'Student One', grade_level: '8', section: 'Orion',
    school_code: 'SCH1', school_name: 'School One'
  };

  const ok = await runCase({ studentRow: baseStudent, headerOwner: 'sch-1:sa-1' });
  assert.equal(ok.passed, true);
  assert.equal(ok.auth.type, 'STUDENT');

  const wrongOwner = await runCase({ studentRow: baseStudent, headerOwner: 'sch-1:sa-OTHER' });
  assert.equal(wrongOwner.passed, false);
  assert.equal(wrongOwner.status, 401);

  const mustChange = await runCase({ studentRow: { ...baseStudent, must_change_password: true }, headerOwner: 'sch-1:sa-1' });
  assert.equal(mustChange.passed, false);
  assert.equal(mustChange.status, 428);

  const deviceBlocked = await runCase({ deviceRow: { credential_id: 'c1', school_id: 'sch-1', device_id: 'd1' }, headerOwner: 'sch-1:d1' });
  assert.equal(deviceBlocked.passed, false);
  assert.equal(deviceBlocked.status, 401);
});

test('staging authenticated offline simulator refuses production origins and reconciled de9de13e OB layout CSS is present', () => {
  const { validateOrigin, ROLE_ROUTES } = require('../scripts/verify-staging-authenticated-offline.cjs');
  assert.equal(Object.keys(ROLE_ROUTES).length, 7);
  assert.equal(validateOrigin('https://attendigo-staging.onrender.com'), 'https://attendigo-staging.onrender.com');
  assert.equal(validateOrigin('http://localhost:39123'), 'http://localhost:39123');
  assert.throws(() => validateOrigin('https://attendigo.tech'), /production origin/i);
  assert.throws(() => validateOrigin('https://www.attendigo.tech'), /production origin/i);
  assert.throws(() => validateOrigin('https://example.com'), /Unsupported staging origin/i);
  const obCss = fs.readFileSync(path.join(__dirname, '..', 'public/attendigo-form-overlap-guard.css'), 'utf8');
  assert.match(obCss, /OB completion: isolate the native iOS date picker/);
});

test('authenticated staging simulator fails closed on missing, duplicate, unexpected roles or absent credentials', () => {
  const { validateAccounts, ROLE_ROUTES } = require('../scripts/verify-staging-authenticated-offline.cjs');
  const accounts = Object.keys(ROLE_ROUTES).map(role => ({role, username: 'synthetic-'+role, password: 'synthetic-test-only'}));
  assert.equal(validateAccounts(accounts), accounts);
  assert.throws(() => validateAccounts(accounts.slice(0, 6)), /Exactly seven/);
  assert.throws(() => validateAccounts([...accounts.slice(0, 6), accounts[0]]), /exactly once/);
  assert.throws(() => validateAccounts([...accounts.slice(0, 6), {...accounts[6], role: 'SUPER_ADMIN'}]), /exactly once/);
  assert.throws(() => validateAccounts(accounts.map((a,i) => i===0 ? {...a,password:''} : a)), /requires credentials/);
});

test('interrupted WebKit IDB transactions recover automatically without false Device storage unavailable on cold reopen', async () => {
  const mock = createMultiDbMock();
  // Wrap mock indexedDB.open to inject transient WebKit AbortError on first 2 attempts
  let openAttempts = 0;
  const flakyIndexedDB = {
    databases: mock.indexedDB.databases,
    open(name, version) {
      openAttempts += 1;
      if (openAttempts <= 2) {
        const req = {};
        setImmediate(() => {
          req.error = Object.assign(Error('Connection to Indexed Database server lost'), { name: 'AbortError' });
          req.onerror?.();
        });
        return req;
      }
      return mock.indexedDB.open(name, version);
    }
  };
  const flakyMock = { ...mock, indexedDB: flakyIndexedDB };

  // Cold reopen with empty sessionStorage must NOT emit storageUnavailable: true
  const emitted = [];
  const cold = bootBrowser(flakyMock, { onLine: false, pathname: '/portal.html', sessionUser: null });
  cold.window.addEventListener('attendigo-offline-status', ev => emitted.push(ev.detail));
  await cold.window.AttendigoOffline.refreshStatus();
  assert.equal(emitted.at(-1).storageUnavailable, false, 'empty sessionStorage must not trigger Device storage unavailable');
  assert.equal(emitted.at(-1).awaitingSession, true);

  // Durable write recovers transparently from 2 consecutive transient WebKit AbortErrors
  const claims = { role: 'TEACHER', schoolId: 'school-1', accountId: 'teacher-1', epoch: 'ep-1' };
  const opId = '77777777-7777-4777-8777-777777777777';
  const res = await cold.window.AttendigoOffline.enqueueForVerifiedClaims(claims, {
    type: 'MANUAL_MARKS',
    operationId: opId,
    payload: { periodId: 'p1', date: '2026-11-28', marks: [{ studentId: 's1', status: 'PRESENT', note: '' }] }
  });
  assert.equal(res.committed, true);
  const diag = cold.window.AttendigoOffline.getDiagnostics();
  assert.ok(diag.retryRecoveries >= 1, 'diagnostics must record transient IDB retry recovery');
  const snap = await cold.window.AttendigoOffline.snapshotForVerifiedClaims(claims);
  assert.equal(snap.waiting, 1);
});

test('duplicated grade labels are prevented and unified offline UI preserves light default and adaptive school palette', () => {
  const mock = createMultiDbMock();
  const browser = bootBrowser(mock, { onLine: false, pathname: '/portal.html' });
  const rt = browser.window.AttendigoOfflineDashboardRuntime;
  assert.equal(rt.formatGradeSection('Grade 7', 'B'), 'Grade 7 B');
  assert.equal(rt.formatGradeSection('7', 'B'), 'Grade 7 B');
  assert.equal(rt.formatGradeSection('grade 11', 'STEM'), 'grade 11 STEM');
  assert.equal(rt.formatGradeSection('8', 'Orion'), 'Grade 8 Orion');
  assert.equal(rt.formatGradeLabel('Grade 10'), 'Grade 10');
  assert.equal(rt.formatGradeLabel('10'), 'Grade 10');

  const palette = rt.buildPalette('#0f5f7a');
  assert.equal(palette.nav, '#0f5f7a');
  assert.equal(palette.cards.length, 4);

  const css = fs.readFileSync(path.join(__dirname, '..', 'public/offline-dashboard-shell.css'), 'utf8');
  assert.doesNotMatch(css, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/, 'must not force standalone dark workspace via OS media query');
  assert.match(css, /html\[data-ui-theme="dark"\]/, 'must honor explicit Attendigo theme attribute');
  assert.match(css, /InterVariable\.woff2/, 'must use precached Inter Variable typography');
});

test('304 Not Modified still refreshes missing Teacher offline QR grants when signing key becomes active', async () => {
  const mock = createMultiDbMock();
  const now = Date.now();
  const teacherUser = { role: 'TEACHER', schoolId: 'school-1', userId: 'teacher-qr-1', displayName: 'Teacher One' };
  const input = { user: teacherUser, sessionId: 'sess-t1', expiresAt: new Date(now + 3600000).toISOString(), privateKey, now };
  let signingEnabled = false;
  let grantCalls = 0;

  const online = bootBrowser(mock, {
    onLine: true,
    pathname: '/portal.html',
    sessionUser: teacherUser,
    fetchImpl: async (url, opts = {}) => {
      if (url === '/api/auth/offline-context') return { ok: true, status: 200, json: async () => offlineAuthorizationContext(input) };
      if (url === '/api/auth/offline-lease') return { ok: true, status: 200, json: async () => issueOfflineLease({ ...input, ...JSON.parse(opts.body) }) };
      if (url === '/api/offline/snapshot') {
        if (opts.headers?.['If-None-Match'] === '"etag-t1"') return { ok: false, status: 304 };
        return {
          ok: true, status: 200,
          json: async () => ({
            snapshotVersion: 1, role: 'TEACHER', schoolId: 'school-1', accountId: 'teacher-qr-1', departmentId: null,
            generatedAt: new Date(now).toISOString(), serverDate: '2026-11-28', etag: '"etag-t1"',
            data: {
              school: { schoolName: 'Synthetic High', brandColor: '#0f5f7a' },
              serverDate: '2026-11-28',
              teacher: {
                periods: [{ periodId: '11111111-1111-4111-8111-111111111111', gradeLevel: 'Grade 7', section: 'B', subjectName: 'Math', startTime: '08:00', endTime: '09:00', scheduledToday: true, isAssignedTeacher: true }],
                rosters: {}, todayMarks: [], finalizations: []
              }
            }
          })
        };
      }
      if (url === '/api/class-qr/offline-grant') {
        grantCalls += 1;
        if (!signingEnabled) return { ok: false, status: 503, json: async () => ({ error: 'Signing key unconfigured' }) };
        return {
          ok: true, status: 200,
          json: async () => ({
            payload: 'gp-ok', signature: 'gs-ok',
            startsAt: new Date(now - 60000).toISOString(),
            closesAt: new Date(now + 3600000).toISOString(),
            expiresAt: new Date(now + 3600000).toISOString()
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  // First provision before signing key configured -> snapshot saved with empty grants
  await online.window.AttendigoOfflineLifecycle.provisionAndSnapshot(teacherUser);
  const claims = await online.window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
  const before = await online.window.AttendigoOfflineSnapshots.read(claims);
  assert.equal(Object.keys(before.data.teacher.offlineQrGrants || {}).length, 0);

  // Signing key enabled; snapshot returns 304 -> lifecycle must still refresh missing Teacher QR grant!
  signingEnabled = true;
  const second = await online.window.AttendigoOfflineLifecycle.refreshSnapshot(claims);
  assert.equal(second.status, 'UNCHANGED');
  const after = await online.window.AttendigoOfflineSnapshots.read(claims);
  assert.equal(after.data.teacher.offlineQrGrants['11111111-1111-4111-8111-111111111111'].payload, 'gp-ok');
  assert.equal(after.data.teacher.offlineQrGrantStatus['11111111-1111-4111-8111-111111111111'].status, 'READY');
  assert.equal(grantCalls, 2);
});
