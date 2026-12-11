'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const scannerSource = read('public/student-qr-scanner.js');
const queueSource = read('public/student-qr-offline.js');
const pageSource = read('public/student-qr-offline-page.js');
const sid = '12345678-1234-1234-1234-123456789abc';
const token = 'a'.repeat(64);
const link = `https://attendigo.tech/class-qr-checkin.html?sessionId=${sid}&token=${token}`;
const student = { role: 'STUDENT', schoolId: 'school-a', studentAccountId: 'student-a' };
const claims = { role: 'STUDENT', schoolId: 'school-a', accountId: 'student-a', epoch: 'epoch-a', expiresAt: Date.now() + 3600000 };
const snapshot = { data: { student: { profile: { gradeLevel: 7, section: 'A' }, offlineQrIssuerPublicKey: { testKey: true } } } };
const response = (status, data = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => data });
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
}
function dom() {
  const elements = new Map(), events = {};
  const make = () => ({ hidden: false, disabled: false, value: '', textContent: '', style: {}, dataset: {}, events: {}, children: [], addEventListener(name, fn) { this.events[name] = fn; }, replaceChildren(...values) { this.children = values; }, append(...values) { this.children.push(...values); } });
  return { elements, events, document: { hidden: false, getElementById(id) { if (!elements.has(id)) elements.set(id, make()); return elements.get(id); }, createElement: make, addEventListener(name, fn) { events[name] = fn; } } };
}
function scanner({ replies = [], prepared = true, queueResult = { committed: true, status: 'PENDING' }, captureTimestamp = async () => new Date().toISOString(), authorize = async () => claims, verify = async () => ({ valid: true, grant: { subjectName: 'English' }, replayKey: 'nonce-a', grantPayload: 'grant', grantSignature: 'grant-sig', tokenPayload: 'token', tokenSignature: 'token-sig' }), user = student } = {}) {
  const ui = dom(), calls = [], saved = [], signed = [], events = [];
  const window = {
    addEventListener() {}, dispatchEvent(event) { events.push(event); },
    StudentQrOffline: { ready: () => prepared, enable() {}, async enqueue(qr) { saved.push(qr); }, sync() {} },
    AttendigoOfflineAuthorizationStore: { authorize, captureTimestamp }, AttendigoOfflineSnapshots: { read: async () => snapshot },
    AttendigoOfflineQrClient: { verifyOfflineClassQr: verify },
    AttendigoOffline: { async enqueueForVerifiedClaims(c, item) { signed.push({ c, item }); return queueResult; } }
  };
  vm.runInNewContext(scannerSource, {
    ...ui, window, location: { origin: 'https://attendigo.tech' }, URL, navigator: { onLine: true }, crypto: webcrypto,
    Event: class { constructor(type) { this.type = type; } }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    fetch: async (url, options) => { calls.push({ url, options }); const next = replies.shift(); if (next instanceof Error) throw next; if (!next) throw Error('Unexpected request'); return next; }
  });
  window.StudentClassQrScanner.enable(user);
  const get = id => ui.document.getElementById(id);
  return { ...ui, window, calls, saved, signed, events, get, async paste(raw = link) { get('studentQrLink').value = raw; await get('studentQrPasteForm').events.submit({ preventDefault() {} }); }, confirm: () => get('studentQrConfirm').events.click() };
}

test('student scanner saves pending work for temporary HTTP outages as well as network loss', async () => {
  for (const status of [408, 429, 500, 503, 504]) {
    const x = scanner({ replies: [response(status)] });
    await x.paste();
    assert.equal(x.get('studentQrConfirm').textContent, 'Save pending scan');
    await x.confirm();
    assert.equal(x.saved.length, 1);
    assert.equal(x.events[0].detail.pending, true);
    assert.match(x.get('studentQrFeedback').textContent, /pending verification/);
    assert.equal(x.calls.length, 1);
  }
});
test('student POST outage keeps a pending scan and binds it to the selected account', async () => {
  for (const failure of [response(503), Error('Connection lost after server commit')]) {
    const x = scanner({ replies: [response(200, { recorded: false }), failure] });
    await x.paste(); await x.confirm();
    assert.equal(x.saved.length, 1);
    assert.equal(x.saved[0].expectedStudentAccountId, student.studentAccountId);
    assert.equal(x.saved[0].expectedSchoolId, student.schoolId);
    assert.match(x.calls[0].url, /expectedStudentAccountId=student-a/);
    assert.equal(x.calls[1].options.credentials, 'same-origin');
  }
});
test('incomplete student acknowledgements stay pending and never announce verified attendance', async () => {
  for (const body of [{}, null, { ok: false, status: 'PRESENT' }, { ok: true }, { ok: true, status: 'PENDING_VERIFICATION' }]) {
    const x = scanner({ replies: [response(200, { recorded: false }), response(200, body)] });
    await x.paste(); await x.confirm();
    assert.equal(x.saved.length, 1, 'retain an uncertain submission for server readback');
    assert.equal(x.saved[0].sessionId, sid);
    assert.equal(x.saved[0].token, token);
    assert.equal(x.events.length, 1);
    assert.equal(x.events[0].detail.pending, true);
    assert.doesNotMatch(x.get('studentQrFeedback').textContent, /Attendance confirmed|undefined/);
  }
});
test('student success requires an explicit accepted outcome while duplicate replies require HTTP 409', async () => {
  for (const status of ['PRESENT', 'LATE']) {
    const x = scanner({ replies: [response(200, { recorded: false }), response(201, { ok: true, status })] });
    await x.paste(); await x.confirm();
    assert.equal(x.saved.length, 0);
    assert.equal(x.events[0].detail.pending, undefined);
    assert.equal(x.events[0].detail.status, status);
  }
  for (const status of [401, 403, 428, 503]) {
    const x = scanner({ replies: [response(200, { recorded: false }), response(status, { alreadyRecorded: true })] });
    await x.paste(); await x.confirm();
    assert.ok(x.events.every(event => event.detail.pending === true));
    assert.doesNotMatch(x.get('studentQrFeedback').textContent, /Attendance already recorded/);
  }
});
test('authorization and policy denials never become queued attendance or repeat submissions', async () => {
  for (const status of [401, 403, 409, 410, 428]) {
    const x = scanner({ replies: [response(200, { recorded: false }), response(status, { error: 'Review required' })] });
    await x.paste(); await x.confirm(); await x.confirm();
    assert.equal(x.saved.length, 0);
    assert.equal(x.signed.length, 0);
    assert.equal(x.get('studentQrConfirm').disabled, true);
    assert.equal(x.calls.length, 2);
  }
});
test('signed QR confirmation rejects an intervening account switch or revocation', async () => {
  for (const renewed of [null, { ...claims, accountId: 'student-b' }, { ...claims, epoch: 'new-session' }]) {
    let reads = 0;
    const x = scanner({ authorize: async () => reads++ ? renewed : claims });
    await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed');
    assert.equal(x.get('studentQrConfirm').disabled, false);
    await x.confirm();
    assert.equal(x.signed.length, 0);
    assert.equal(x.saved.length, 0);
    assert.equal(x.get('studentQrConfirm').disabled, true);
    assert.match(x.get('studentQrFeedback').textContent, /authorization changed or expired/);
  }
});
test('signed QR is verified again before durable save, rejecting expiry while confirmation was open', async () => {
  let checks = 0;
  const x = scanner({ verify: async () => ++checks === 1 ? { valid: true, grant: { subjectName: 'English' } } : { valid: false, reason: 'This rotating class QR has expired.' } });
  await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed'); await x.confirm();
  assert.equal(checks, 2);
  assert.equal(x.signed.length, 0);
  assert.equal(x.get('studentQrConfirm').disabled, true);
  assert.match(x.get('studentQrFeedback').textContent, /QR has expired/);
});
test('Student Portal resumes a valid QR continuation without opening a new browser or camera', async () => {
  const x = scanner({ replies: [response(200, { recorded: false })] });
  assert.equal(await x.window.StudentClassQrScanner.resume(link), true);
  assert.equal(x.get('studentQrScannerCard').hidden, false);
  assert.equal(x.get('studentQrConfirm').disabled, false);
  assert.equal(await x.window.StudentClassQrScanner.resume(link.replace('attendigo.tech', 'example.com')), false);
  assert.equal(x.calls.length, 1);
});
test('signed scan duplicate preserves review status instead of promising automatic confirmation', async () => {
  const x = scanner({ queueResult: { committed: true, status: 'REVIEW', deduplicated: true } });
  await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed'); await x.confirm();
  assert.match(x.get('studentQrFeedback').textContent, /already saved and needs teacher review/);
  assert.doesNotMatch(x.get('studentQrFeedback').textContent, /Will sync automatically/);
  assert.equal(x.events[0].detail.needsReview, true);
  assert.equal(x.get('studentQrConfirm').disabled, true);
});
test('signed scan duplicate pending state is distinct from confirmed attendance', async () => {
  const x = scanner({ queueResult: { committed: true, status: 'PENDING', deduplicated: true } });
  await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed'); await x.confirm();
  assert.match(x.get('studentQrFeedback').textContent, /already saved.*pending verification/);
  assert.equal(x.events[0].detail.pending, true);
});
test('signed QR verification and capture use the verified server offset instead of raw device time', async () => {
  const adjusted = new Date(Date.now() + 120000).toISOString(), seen = [];
  const x = scanner({ captureTimestamp: async () => adjusted, verify: async options => {
    seen.push(options.now);
    return { valid: options.now === Date.parse(adjusted), grant: { subjectName: 'English' }, grantPayload: 'grant', grantSignature: 'grant-sig', tokenPayload: 'token', tokenSignature: 'token-sig' };
  } });
  await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed'); await x.confirm();
  assert.deepEqual(seen, [Date.parse(adjusted), Date.parse(adjusted)]);
  assert.equal(x.signed[0].item.payload.capturedAtDevice, adjusted);
});
test('missing verified capture time never falls back to an untrusted local clock', async () => {
  const x = scanner({ captureTimestamp: async () => null });
  await x.paste('ATTENDIGO-OFFLINE-QR:v1:signed');
  assert.equal(x.get('studentQrConfirm').disabled, true);
  assert.equal(x.signed.length, 0);
  assert.match(x.get('studentQrFeedback').textContent, /capture time could not be verified/);
});

async function standalone({ online = false, reply, signed = claims, legacy = false } = {}) {
  const ui = dom(), calls = [], enabled = [], stored = storage(), revoked = [], states = [];
  const window = {
    addEventListener() {}, AttendigoOfflineAccount: { clear() {}, record() {}, watch() {}, current: () => null },
    AttendigoOfflineAuthorizationStore: { async authorize() { states.push('authorize'); return signed; }, async revokeAll() { revoked.push(true); } },
    AttendigoOfflineSnapshots: { async read() { return snapshot; } },
    StudentQrOffline: { disable() {}, enable: async () => true, enableForVerifiedClaims: async value => value === signed, restoreCapture: () => legacy, render: async () => {} },
    StudentClassQrScanner: { enable: value => enabled.push(value) }, AttendigoOffline: { sync() {} }
  };
  vm.runInNewContext(pageSource, { ...ui, window, navigator: { onLine: online }, sessionStorage: stored, fetch: async (...args) => { calls.push(args); return reply; } });
  await settle();
  return { ...ui, calls, enabled, stored, revoked, states, get: id => ui.document.getElementById(id) };
}
test('standalone student scanner cold-reopens offline using a signed lease with empty tab storage', async () => {
  const x = await standalone();
  assert.equal(x.calls.length, 0);
  assert.equal(x.enabled.length, 1);
  assert.equal(JSON.parse(x.stored.getItem('schoolAttendance.user')).studentAccountId, claims.accountId);
  assert.match(x.get('studentOfflinePageStatus').textContent, /Offline ready/);
});
test('standalone server outage uses verified offline context without requesting another sign-in', async () => {
  const x = await standalone({ online: true, reply: response(503) });
  assert.equal(x.calls.length, 1);
  assert.equal(x.enabled.length, 1);
  assert.match(x.get('studentOfflinePageStatus').textContent, /Offline ready/);
});
test('standalone authoritative session rejection revokes access without falling back to stale signed data', async () => {
  for (const status of [401, 403, 428]) {
    const x = await standalone({ online: true, reply: response(status) });
    assert.equal(x.revoked.length, 1);
    assert.equal(x.states.length, 0);
    assert.equal(x.enabled.length, 0);
    assert.equal(x.get('studentScanQr').disabled, true);
  }
});
test('standalone scanner refuses missing or expired offline authorization', async () => {
  const x = await standalone({ signed: null });
  assert.equal(x.enabled.length, 0);
  assert.equal(x.get('studentScanQr').disabled, true);
  assert.match(x.get('studentOfflinePageStatus').textContent, /not prepared or its authorization expired/);
});

// Asynchronous transactional IndexedDB model for queue behavior. Cryptography
// uses Node Web Crypto; browser/device IndexedDB is exercised by the browser gate.
function database() {
  const stores = { scans: new Map(), keys: new Map() };
  const db = {
    close() {}, transaction(name, mode) {
      const original = stores[name], working = new Map(original);
      let pending = 0, aborted = false, completed = false;
      const tx = { abort() { aborted = true; tx.onabort?.(); } };
      const request = operation => {
        pending++; const req = {};
        queueMicrotask(() => {
          if (aborted) return;
          try { req.result = operation(); req.onsuccess?.(); }
          catch (error) { tx.error = error; aborted = true; tx.onabort?.(); }
          pending--;
          queueMicrotask(() => { if (!aborted && !completed && pending === 0) { completed = true; if (mode === 'readwrite') { original.clear(); for (const pair of working) original.set(...pair); } tx.oncomplete?.(); } });
        });
        return req;
      };
      tx.objectStore = () => ({
        get: id => request(() => working.get(id)),
        add: row => request(() => { if (working.has(row.id)) throw Error('ConstraintError'); working.set(row.id, row); return row.id; }),
        put: row => request(() => { working.set(row.id, row); return row.id; }),
        delete: id => request(() => working.delete(id)),
        index: () => ({ getAll: owner => request(() => [...working.values()].filter(row => row.owner === owner)) })
      });
      return tx;
    }
  };
  return { stores, indexedDB: { open() { const req = { result: db }; queueMicrotask(() => req.onsuccess?.()); return req; } } };
}
async function queue({ onRequest } = {}) {
  const ui = dom(), db = database(), calls = [], timers = new Map(), listeners = {}, events = [];
  let active = student, timerId = 0;
  const navigator = { onLine: false };
  const guard = { record(user) { active = user; }, clear() { active = null; }, matches: (role, school, account) => active?.role === role && active?.schoolId === school && active?.studentAccountId === account, watch() {} };
  const window = { AttendigoOfflineAccount: guard, addEventListener(name, fn) { listeners[name] = fn; }, dispatchEvent(event) { events.push(event); } };
  vm.runInNewContext(queueSource, {
    ...ui, window, indexedDB: db.indexedDB, navigator, crypto: webcrypto, TextEncoder, TextDecoder, URLSearchParams, sessionStorage: storage(),
    Event: class { constructor(type) { this.type = type; } },
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; }, clearTimeout(id) { timers.delete(id); },
    fetch: async (url, options) => { calls.push({ url, options }); return onRequest(url, options, { switchAccount(value) { active = value; } }); }
  });
  await window.StudentQrOffline.enable(student);
  await window.StudentQrOffline.enqueue({ sessionId: sid, token });
  await settle(); navigator.onLine = true;
  return { ...ui, ...db, window, calls, timers, listeners, events, navigator, api: window.StudentQrOffline, async runRetry() { const [id, scheduled] = timers.entries().next().value; timers.delete(id); scheduled.fn(); await settle(); } };
}
test('legacy pending scan survives an interrupted acknowledgement and recovers without repeating POST', async () => {
  let posts = 0, committed = false;
  const x = await queue({ onRequest: async url => {
    if (url === '/api/auth/me') return response(200, { user: student });
    if (url.includes('/status?')) return response(200, { recorded: committed });
    posts++; committed = true; throw Error('Network interrupted after commit');
  } });
  await x.api.sync();
  assert.equal(x.stores.scans.size, 1);
  assert.equal([...x.stores.scans.values()][0].state, 'PENDING');
  assert.equal([...x.timers.values()][0].delay, 2500);
  await x.runRetry();
  assert.equal(x.stores.scans.size, 0);
  assert.equal(posts, 1);
  assert.equal(x.events.length, 1);
});
test('incomplete legacy acknowledgement preserves original ciphertext until independent server readback', async () => {
  for (const body of [{}, null, { ok: true }, { ok: true, status: 'PENDING_VERIFICATION' }]) {
    let posts = 0, readback = false;
    const x = await queue({ onRequest: async url => {
      if (url === '/api/auth/me') return response(200, { user: student });
      if (url.includes('/status?')) return response(200, { recorded: readback, status: readback ? 'PRESENT' : null });
      posts++; return response(200, body);
    } });
    const saved = JSON.stringify([...x.stores.scans.values()][0]);
    await x.api.sync();
    assert.equal(JSON.stringify([...x.stores.scans.values()][0]), saved);
    assert.equal(x.events.length, 0);
    assert.equal(x.timers.size, 1);
    readback = true; await x.runRetry();
    assert.equal(x.stores.scans.size, 0);
    assert.equal(posts, 1, 'readback must not repeat the uncertain write');
    assert.equal(x.events.length, 1);
  }
});
test('legacy sync retries temporary failures with bounded backoff, preserving the encrypted scan', async () => {
  const x = await queue({ onRequest: async url => url === '/api/auth/me' ? response(200, { user: student }) : response(503) });
  await x.api.sync();
  for (let i = 0; i < 6; i++) { assert.equal(x.timers.size, 1); await x.runRetry(); }
  assert.equal(x.timers.size, 0);
  assert.equal(x.stores.scans.size, 1);
  assert.equal([...x.stores.scans.values()][0].state, 'PENDING');
  assert.ok([...x.stores.scans.values()][0].cipher.length > 0);
});
test('legacy sync keeps authentication failures pending and sends finalized conflicts to review once', async () => {
  for (const outcome of ['auth', 'account', 'finalized', 'expired']) {
    const x = await queue({ onRequest: async url => {
      if (url === '/api/auth/me') return response(200, { user: student });
      if (url.includes('/status?')) return outcome === 'auth' ? response(403) : response(200, { recorded: false });
      return outcome === 'expired' ? response(410) : response(409, outcome === 'account' ? { code: 'ACCOUNT_CHANGED' } : { error: 'This class attendance register is already finalized.', code: 'FINALIZED_REGISTER' });
    } });
    await x.api.sync();
    assert.equal([...x.stores.scans.values()][0].state, ['finalized', 'expired'].includes(outcome) ? 'REVIEW' : 'PENDING');
    assert.equal(x.timers.size, 0);
    if (['finalized', 'expired'].includes(outcome)) { const posts = x.calls.filter(call => call.options.method === 'POST').length; await x.api.sync(); assert.equal(x.calls.filter(call => call.options.method === 'POST').length, posts); }
  }
});
test('account switch while a legacy status response is in flight never removes the prior account scan', async () => {
  const x = await queue({ onRequest: async (url, _options, controls) => {
    if (url === '/api/auth/me') return response(200, { user: student });
    controls.switchAccount({ ...student, studentAccountId: 'student-b' });
    return response(200, { recorded: true });
  } });
  await x.api.sync();
  assert.equal(x.stores.scans.size, 1);
  assert.equal(x.events.length, 0);
});
test('a repeated legacy scan keeps its original ciphertext and timestamp and reports already saved', async () => {
  const x = await queue({ onRequest: async () => response(503) });
  const first = JSON.stringify([...x.stores.scans.values()][0]);
  await assert.rejects(x.api.enqueue({ sessionId: sid.toUpperCase(), token }), error => error.code === 'ALREADY_SAVED');
  assert.equal(x.stores.scans.size, 1);
  assert.equal(JSON.stringify([...x.stores.scans.values()][0]), first);
});
test('student queue counters include both existing stores without hiding signed pending scans', async () => {
  const x = await queue({ onRequest: async () => response(503) });
  x.window.AttendigoOfflineAuthorizationStore = { authorize: async () => claims };
  x.window.AttendigoOffline = { listForVerifiedClaims: async () => ({ items: [
    { id: 'signed-pending', type: 'STUDENT_OFFLINE_QR', status: 'PENDING', createdAt: Date.now() },
    { id: 'signed-review', type: 'STUDENT_OFFLINE_QR', status: 'REVIEW', reason: 'Class needs review', createdAt: Date.now() }
  ] }) };
  await x.api.render();
  assert.equal(x.document.getElementById('studentQrPendingCount').textContent, '2');
  assert.equal(x.document.getElementById('studentQrReviewCount').textContent, '1');
  assert.match(x.document.getElementById('studentQrQueueStatus').textContent, /not official attendance/);
  assert.equal(x.stores.scans.size, 1, 'displaying the unified queue never copies records into the legacy store');
});
