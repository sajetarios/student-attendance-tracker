'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto, generateKeyPairSync, randomUUID } = require('node:crypto');
const { offlineAuthorizationContext, issueOfflineLease } = require('../offline-authorization-lease');
const { verifyCaptureProof, payloadDigest } = require('../staff-lunch-offline');
const { verifyCapture: verifyGateCapture } = require('../verified-offline-gate');

const source = name => fs.readFileSync(require.resolve('../public/' + name), 'utf8');
const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const issuer = signer.publicKey.export({ format: 'jwk' });
const clone = value => JSON.parse(JSON.stringify(value));
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function device() {
  const records = new Map();
  let clock = Date.now(), beforeCaptureSign = async () => {}, beforeGateSign = async () => {}, beforeDeviceSign = async () => {}, beforeRead = () => {}, readCount = 0;
  class Clock extends Date { static now() { return clock; } }
  const db = {
    close() {},
    transaction() {
      const tx = { abort() { this.onabort?.(); } };
      tx.objectStore = () => ({
        get(role) {
          const request = {};
          setImmediate(() => { beforeRead(role, ++readCount); request.result = records.get(role); request.onsuccess?.(); if (!tx.error) tx.oncomplete?.(); });
          return request;
        },
        put(row) { records.set(row.role, row); }
      });
      return tx;
    }
  };
  const indexedDB = { open() { const request = { result: db }; setImmediate(() => request.onsuccess?.()); return request; } };
  const crypto = {
    randomUUID,
    getRandomValues: value => webcrypto.getRandomValues(value),
    subtle: new Proxy(webcrypto.subtle, {
      get(target, property) {
        if (property === 'sign') return async (...args) => {
          const message = new TextDecoder().decode(args[2]);
          if (message.startsWith('["attendigo:offline-lunch-capture:v1"')) await beforeCaptureSign();
          if (message.startsWith('["attendigo:offline-gate:v1"')) await beforeGateSign();
          if (message.startsWith('offline-teacher-test:')) await beforeDeviceSign();
          return target.sign(...args);
        };
        return typeof target[property] === 'function' ? target[property].bind(target) : target[property];
      }
    })
  };
  function reopen() {
    const window = {};
    const context = vm.createContext({ window, indexedDB, crypto, TextEncoder, TextDecoder, btoa, atob, Date: Clock, setTimeout, clearTimeout });
    vm.runInContext(source('offline-lease-crypto.js'), context);
    vm.runInContext(source('offline-authorization-store.js'), context);
    return window.AttendigoOfflineAuthorizationStore;
  }
  async function authorize(role = 'TEACHER', accountId = 'account-1', options = {}) {
    const api = reopen();
    const serverNow = clock + (options.clockOffsetMs || 0);
    const input = {
      user: { role, schoolId: 'school-1', userId: accountId, studentAccountId: accountId, departmentId: 'department-1' },
      sessionId: options.sessionId || 'session-' + accountId,
      expiresAt: new Date(serverNow + 60000).toISOString(), now: serverNow, privateKey
    };
    const context = offlineAuthorizationContext(input), attempt = await api.begin(role, context);
    const lease = issueOfflineLease({ ...input, devicePublicKey: attempt.devicePublicKey });
    assert.equal(await api.complete(role, attempt.generation, lease, context), true);
    return { api, claims: await api.authorize(role), auth: { type: 'SCHOOL_USER', ...input.user } };
  }
  const item = (accountId = 'account-1') => ({
    operationId: randomUUID(), challengeId: randomUUID(), token: 'x'.repeat(43),
    capturedAtDevice: new Date(clock).toISOString(), location: { latitude: 7.0, longitude: 125.0, accuracy: 5 },
    expectedSchoolId: 'school-1', expectedStaffUserId: accountId
  });
  return { records, reopen, authorize, item, advance: ms => { clock += ms; }, now: () => clock,
    onSign: handler => { beforeCaptureSign = handler; },
    onGateSign: handler => { beforeGateSign = handler; },
    onDeviceSign: handler => { beforeDeviceSign = handler; },
    onRead: handler => { readCount = 0; beforeRead = handler; } };
}

test('real device lunch signatures interoperate with the server for all permitted staff roles after cold reopen', async () => {
  for (const role of ['TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN']) {
    const d = device(), prepared = await d.authorize(role);
    d.advance(1000);
    const item = d.item();
    item.proof = await d.reopen().signLunchCapture(item);
    assert.ok(item.proof, role);
    assert.equal(d.records.get(role).device.privateKey.extractable, false);
    assert.equal(item.proof.devicePublicKey.d, undefined);
    assert.equal(item.proof.privateKey, undefined);
    assert.equal(item.proof.token, undefined);
    const verified = verifyCaptureProof(item, prepared.auth, issuer, d.now());
    assert.equal(verified.accountId, 'account-1');
    assert.equal(verified.device, prepared.claims.device);
  }
});

test('lunch capture proof binds operation, challenge, token, time, location, school and staff identity', async () => {
  const d = device(), { api, auth } = await d.authorize();
  d.advance(1000);
  const original = d.item(); original.proof = await api.signLunchCapture(original);
  assert.ok(verifyCaptureProof(original, auth, issuer, d.now()));
  const changes = {
    operationId: randomUUID(), challengeId: randomUUID(), token: 'y'.repeat(43),
    capturedAtDevice: new Date(d.now() - 500).toISOString(), location: { latitude: 8.0, longitude: 126.0 },
    expectedSchoolId: 'school-2', expectedStaffUserId: 'account-2'
  };
  for (const [field, value] of Object.entries(changes)) {
    const altered = { ...original, [field]: value };
    assert.equal(verifyCaptureProof(altered, auth, issuer, d.now()), null, field);
    assert.notEqual(payloadDigest(altered), payloadDigest(original), field);
  }
  const wrongDevice = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const altered = clone(original);
  altered.proof.devicePublicKey = await webcrypto.subtle.exportKey('jwk', wrongDevice.publicKey);
  assert.equal(verifyCaptureProof(altered, auth, issuer, d.now()), null);
});

test('client and server compute the same immutable lunch receipt digest including the complete proof', async () => {
  const d = device(), { api } = await d.authorize();
  d.advance(1000);
  const item = d.item(); item.proof = await api.signLunchCapture(item);
  const queue = source('offline-attendance.js');
  const from = queue.indexOf('  async function receiptPayloadHash('), to = queue.indexOf('  function matchesReceipt(', from);
  assert.ok(from >= 0 && to > from);
  const hash = vm.runInNewContext(queue.slice(from, to) + '\nreceiptPayloadHash', { crypto: webcrypto, encoder: new TextEncoder() });
  assert.equal(await hash('LUNCH_OFFLINE_QR', item), payloadDigest(item));
  const altered = clone(item); altered.proof.signature = 'z'.repeat(86);
  assert.notEqual(await hash('LUNCH_OFFLINE_QR', altered), payloadDigest(item));
});

test('non-staff roles and mismatched school/account never obtain a lunch capture signature', async () => {
  for (const role of ['STUDENT', 'PARENT', 'GATE_KEEPER', 'PRINCIPAL']) {
    const d = device(), { api } = await d.authorize(role);
    assert.equal(await api.signLunchCapture(d.item()), null, role);
  }
  const d = device(), { api } = await d.authorize();
  assert.equal(await api.signLunchCapture(d.item('account-2')), null);
  assert.equal(await api.signLunchCapture({ ...d.item(), expectedSchoolId: 'school-2' }), null);
});

test('sign-out during lunch signature computation returns no proof and cannot restore authorization', async () => {
  const d = device(), { api } = await d.authorize(), entered = defer(), blocked = defer();
  d.onSign(async () => { entered.resolve(); await blocked.promise; });
  const signing = api.signLunchCapture(d.item());
  await entered.promise;
  await d.reopen().revokeAll();
  blocked.resolve();
  assert.equal(await signing, null);
  assert.equal(await api.authorize('TEACHER'), null);
});

test('account switch and same-account lease replacement during signing cannot return an obsolete lunch proof', async () => {
  for (const replacementAccount of ['account-2', 'account-1']) {
    const d = device(), { api } = await d.authorize(), entered = defer(), blocked = defer();
    d.onSign(async () => { entered.resolve(); await blocked.promise; });
    const signing = api.signLunchCapture(d.item());
    await entered.promise;
    await d.authorize('TEACHER', replacementAccount);
    blocked.resolve();
    assert.equal(await signing, null);
    assert.equal((await api.authorize('TEACHER')).accountId, replacementAccount);
  }
});

test('expired captures, lease expiration and clock rollback during signing all fail closed', async () => {
  {
    const d = device(), { api, claims } = await d.authorize();
    assert.equal(await api.signLunchCapture({ ...d.item(), capturedAtDevice: new Date(claims.issuedAt - 1).toISOString() }), null);
    assert.equal(await api.signLunchCapture({ ...d.item(), capturedAtDevice: new Date(claims.expiresAt).toISOString() }), null);
  }
  for (const shift of [60001, -1]) {
    const d = device(), { api } = await d.authorize(), entered = defer(), blocked = defer();
    d.onSign(async () => { entered.resolve(); await blocked.promise; });
    const signing = api.signLunchCapture(d.item());
    await entered.promise;
    d.advance(shift);
    blocked.resolve();
    assert.equal(await signing, null);
  }
});

test('new lunch and gate captures use the verified school clock offset on clocks ahead or behind', async () => {
  for (const clockOffsetMs of [-120000, 120000]) {
    for (const role of ['TEACHER', 'GATE_KEEPER']) {
      const d = device(), { api, auth } = await d.authorize(role, 'account-1', { clockOffsetMs });
      d.advance(1000);
      const capturedAtDevice = await api.captureTimestamp(role);
      assert.equal(Date.parse(capturedAtDevice), d.now() + clockOffsetMs);
      if (role === 'TEACHER') {
        const raw = d.item();
        assert.equal(await api.signLunchCapture(raw), null, 'raw skewed time must not be silently accepted');
        const corrected = { ...raw, capturedAtDevice };
        corrected.proof = await api.signLunchCapture(corrected);
        assert.ok(corrected.proof);
        assert.ok(verifyCaptureProof(corrected, auth, issuer, d.now() + clockOffsetMs));
      } else {
        const capture = { eventId: randomUUID(), qr: 'TCH:' + randomUUID(), capturedAtDevice,
          direction: 'TIME_IN', photoDigest: 'a'.repeat(64), photoVerified: true };
        capture.proof = await api.signGateCapture(capture);
        assert.ok(capture.proof);
        assert.equal(verifyGateCapture(capture, auth, d.now() + clockOffsetMs, privateKey), true);
      }
    }
  }
});

test('capture timestamps fail closed after revocation, expiry, rollback or a generation change before the final read', async () => {
  {
    const d = device(), { api } = await d.authorize();
    assert.ok(await api.captureTimestamp('TEACHER'));
    await api.revokeAll();
    assert.equal(await api.captureTimestamp('TEACHER'), null);
  }
  for (const shift of [60001, -1]) {
    const d = device(), { api } = await d.authorize();
    d.advance(1000);
    assert.ok(await api.captureTimestamp('TEACHER'));
    d.advance(shift);
    assert.equal(await api.captureTimestamp('TEACHER'), null);
  }
  {
    const d = device(), { api } = await d.authorize();
    d.onRead((role, count) => {
      if (count === 4) d.records.set(role, { role, generation: randomUUID(), state: 'REVOKED' });
    });
    assert.equal(await api.captureTimestamp('TEACHER'), null);
    assert.equal(d.records.get('TEACHER').state, 'REVOKED');
  }
});

const teacherBytes = new TextEncoder().encode('offline-teacher-test:rotating-class-qr');
function gateItem(d) {
  return { eventId: randomUUID(), qr: 'TCH:' + randomUUID(), capturedAtDevice: new Date(d.now()).toISOString(),
    direction: 'TIME_IN', photoDigest: 'a'.repeat(64), photoVerified: true };
}
function signerFor(d, prepared, kind) {
  if (kind === 'gate') return { sign: () => prepared.api.signGateCapture(gateItem(d)), hook: d.onGateSign };
  if (kind === 'lunch') return { sign: () => prepared.api.signLunchCapture(d.item()), hook: d.onSign };
  return { sign: () => prepared.api.signWithDeviceKey('TEACHER', teacherBytes, prepared.claims), hook: d.onDeviceSign };
}

test('teacher device signing returns a real bounded signature and rejects claims for a replaced classroom device', async () => {
  const d = device(), prepared = await d.authorize();
  const signature = await prepared.api.signWithDeviceKey('TEACHER', teacherBytes, prepared.claims);
  assert.ok(signature);
  const key = await webcrypto.subtle.importKey('jwk', d.records.get('TEACHER').device.publicKey,
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, teacherBytes), true);
  assert.equal(d.records.get('TEACHER').device.privateKey.extractable, false);
  await d.authorize('TEACHER');
  assert.equal(await prepared.api.signWithDeviceKey('TEACHER', teacherBytes, prepared.claims), null,
    'an old snapshot must not generate an invalid token under a newly provisioned device key');
});

test('teacher and gate signing cannot return a proof after revocation, account/device replacement, expiry, rollback or exact-lease replacement during WebCrypto', async () => {
  for (const kind of ['teacher', 'gate']) {
    for (const change of ['revoke', 'account', 'device', 'expire', 'rollback', 'lease']) {
      const role = kind === 'gate' ? 'GATE_KEEPER' : 'TEACHER';
      const d = device(), prepared = await d.authorize(role), entered = defer(), blocked = defer();
      const signer = signerFor(d, prepared, kind);
      signer.hook(async () => { entered.resolve(); await blocked.promise; });
      const pending = signer.sign();
      await entered.promise;
      if (change === 'revoke') await d.reopen().revokeAll();
      else if (change === 'account' || change === 'device') await d.authorize(role, change === 'account' ? 'account-2' : 'account-1');
      else if (change === 'expire') d.advance(60001);
      else if (change === 'rollback') d.advance(-1);
      else {
        const row = d.records.get(role);
        const lease = issueOfflineLease({ user: { role, schoolId: 'school-1', userId: 'account-1', departmentId: 'department-1' },
          sessionId: 'session-account-1', expiresAt: new Date(prepared.claims.expiresAt).toISOString(),
          devicePublicKey: row.device.publicKey, privateKey, now: prepared.claims.issuedAt });
        assert.equal(lease.payload, row.lease.payload);
        assert.notEqual(lease.signature, row.lease.signature);
        d.records.set(role, { ...row, lease });
      }
      blocked.resolve();
      assert.equal(await pending, null, kind + ':' + change);
    }
  }
});

test('all capture signers bind the key read to the same account and device that authorize verified', async () => {
  for (const kind of ['teacher', 'gate', 'lunch']) {
    for (const replacementAccount of ['account-1', 'account-2']) {
      const role = kind === 'gate' ? 'GATE_KEEPER' : 'TEACHER';
      const d = device(), prepared = await d.authorize(role), other = device();
      await other.authorize(role, replacementAccount);
      const replacement = other.records.get(role);
      let signatures = 0;
      const signer = signerFor(d, prepared, kind);
      signer.hook(async () => { signatures++; });
      d.onRead((readRole, count) => {
        // authorize reads, verifies cryptographically, then commits its clock.
        // Replace the row before the separate signing-key read starts.
        if (count === 3) d.records.set(readRole, replacement);
      });
      assert.equal(await signer.sign(), null, kind + ':' + replacementAccount);
      assert.equal(signatures, 0, 'unverified replacement key must not be used to sign');
    }
  }
});

test('all capture signers recheck the exact row after post-sign authorization and cannot revive a revoked final generation', async () => {
  for (const kind of ['teacher', 'gate', 'lunch']) {
    const role = kind === 'gate' ? 'GATE_KEEPER' : 'TEACHER', d = device(), prepared = await d.authorize(role);
    const signer = signerFor(d, prepared, kind);
    signer.hook(async () => {
      d.onRead((readRole, count) => {
        if (count === 3) d.records.set(readRole, { role: readRole, generation: randomUUID(), state: 'REVOKED' });
      });
    });
    assert.equal(await signer.sign(), null, kind);
    assert.equal(d.records.get(role).state, 'REVOKED');
  }
});
