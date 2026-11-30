'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Local = require('../public/offline-store');

function event(overrides = {}) {
  return { eventId: crypto.randomUUID(), studentId: 'SYNTHETIC-1', deviceId: 'TEST-DEVICE', attendanceScope: 'SCHOOL', periodId: null,
    eventType: 'TIME_IN', occurredAt: '2026-11-30T00:00:00.000Z', schoolDate: '2026-11-30', syncStatus: 'PENDING', metadata: { source: 'test' }, ...overrides };
}

test('school dates cross UTC midnight using Asia/Manila calendar dates', () => {
  assert.equal(Local.schoolDate(new Date('2026-11-30T15:59:59Z')), '2026-11-30');
  assert.equal(Local.schoolDate(new Date('2026-11-30T16:00:00Z')), '2026-12-01');
});

test('offline profiles separate school, principal, role, and server', () => {
  const profile = { schoolId: 'school-a', principalId: 'principal-a', role: 'SCHOOL_ADMIN' };
  const a = Local.profileKey('https://school.example', profile);
  for (const other of [{ ...profile, schoolId: 'school-b' }, { ...profile, principalId: 'principal-b' }, { ...profile, role: 'TEACHER' }]) assert.notEqual(Local.profileKey('https://school.example', other), a);
  assert.notEqual(Local.profileKey('https://other.example', profile), a);
  assert.throws(() => Local.profileKey('https://school.example', { schoolId: 'school-a' }), /identify/);
});

test('queue synchronization uses bounded ordered batches and drains new pending records', async () => {
  const records = Array.from({ length: 501 }, (_, i) => event({ studentId: 'S' + i, occurredAt: new Date(Date.parse('2026-11-30T00:00:00Z') + i * 1000).toISOString() })).reverse();
  const sizes = [], order = [];
  const sync = Local.synchronizer({
    pending: async () => records.filter(item => item.syncStatus === 'PENDING'),
    send: async batch => { sizes.push(batch.length); order.push(...batch.map(item => item.studentId)); return { results: batch.map(item => ({ eventId: item.eventId, status: 'ACCEPTED' })) }; },
    save: async (batch, results) => { for (const result of results) records.find(item => item.eventId === result.eventId).syncStatus = 'SYNCED'; }
  });
  assert.deepEqual(await sync(), { accepted: 501, review: 0 });
  assert.deepEqual(sizes, [200, 200, 101]);
  assert.equal(order[0], 'S0'); assert.equal(order.at(-1), 'S500');
});

test('simultaneous synchronization callers share one in-flight request', async () => {
  const record = event(); let count = 0, finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const sync = Local.synchronizer({ pending: async () => record.syncStatus === 'PENDING' ? [record] : [], send: async () => { count++; await wait; return { results: [{ eventId: record.eventId, status: 'ACCEPTED' }] }; }, save: async () => { record.syncStatus = 'SYNCED'; } });
  const first = sync(), second = sync();
  assert.equal(first, second); finish(); await first; assert.equal(count, 1);
});

test('network failure preserves stable event IDs for a safe retry after ambiguous server acceptance', async () => {
  const record = event(); let calls = 0, saved = 0; const ids = [];
  const sync = Local.synchronizer({ pending: async () => record.syncStatus === 'PENDING' ? [record] : [], send: async events => { ids.push(events[0].eventId); if (++calls === 1) throw new Error('response lost'); return { results: [{ eventId: record.eventId, status: 'ALREADY_SYNCED' }] }; }, save: async () => { saved++; record.syncStatus = 'SYNCED'; } });
  await assert.rejects(sync(), /response lost/); assert.equal(saved, 0); assert.equal(record.syncStatus, 'PENDING');
  await sync(); assert.equal(saved, 1); assert.deepEqual(ids, [record.eventId, record.eventId]);
});

test('missing, repeated, unknown, or transient acknowledgements never mark a batch as saved', async () => {
  const first = event(), second = event();
  const invalid = [
    { results: [{ eventId: first.eventId, status: 'ACCEPTED' }] },
    { results: [{ eventId: first.eventId, status: 'ACCEPTED' }, { eventId: first.eventId, status: 'ACCEPTED' }] },
    { results: [{ eventId: first.eventId, status: 'ACCEPTED' }, { eventId: 'unknown', status: 'REJECTED' }] },
    { results: [{ eventId: first.eventId, status: 'ACCEPTED' }, { eventId: second.eventId, status: 'ERROR' }] }
  ];
  for (const response of invalid) {
    let saves = 0;
    const sync = Local.synchronizer({ pending: async () => [first, second], send: async () => response, save: async () => { saves++; } });
    await assert.rejects(sync(), /acknowledg/); assert.equal(saves, 0);
  }
});

test('rejected attendance is counted as requiring review, never accepted', async () => {
  const first = event(), second = event(); let done = false;
  const sync = Local.synchronizer({ pending: async () => done ? [] : [first, second], send: async () => ({ results: [{ eventId: first.eventId, status: 'REJECTED', reason: 'Inactive student' }, { eventId: second.eventId, status: 'DUPLICATE' }] }), save: async () => { done = true; } });
  assert.deepEqual(await sync(), { accepted: 0, review: 2 });
});

test('encrypted backup round trips and refuses incorrect passphrases and tampering', async () => {
  const payload = { version: 1, profileKey: 'school-a', events: [event()] };
  const encrypted = await Local.encryptBackup(payload, 'correct synthetic passphrase', crypto.webcrypto);
  assert.equal(JSON.stringify(encrypted).includes('SYNTHETIC-1'), false);
  assert.deepEqual(await Local.decryptBackup(encrypted, 'correct synthetic passphrase', crypto.webcrypto), payload);
  await assert.rejects(Local.decryptBackup(encrypted, 'incorrect synthetic passphrase', crypto.webcrypto), /could not be decrypted/);
  const damaged = { ...encrypted, data: (encrypted.data.startsWith('A') ? 'B' : 'A') + encrypted.data.slice(1) };
  await assert.rejects(Local.decryptBackup(damaged, 'correct synthetic passphrase', crypto.webcrypto), /could not be decrypted/);
  await assert.rejects(Local.encryptBackup(payload, 'short', crypto.webcrypto), /12 characters/);
});

test('restore validation rejects another school, duplicated IDs, and date mismatch', () => {
  const record = event(); const payload = { version: 1, profileKey: 'school-a', events: [record] };
  assert.equal(Local.validateBackup(payload, 'school-a').length, 1);
  assert.throws(() => Local.validateBackup(payload, 'school-b'), /another school/);
  assert.throws(() => Local.validateBackup({ ...payload, events: [record, record] }, 'school-a'), /invalid attendance/);
  assert.throws(() => Local.validateBackup({ ...payload, events: [{ ...record, schoolDate: '2026-11-29' }] }, 'school-a'), /invalid attendance/);
});

test('transaction promise waits for commit and rejects an abort after a request succeeded', async () => {
  let tx; const db = { transaction() { tx = { objectStore() { return { put() { return {}; } }; }, abort() { tx.onabort(); } }; return tx; } };
  let resolved = false;
  const save = Local.put(db, 'events', event()).then(() => { resolved = true; });
  await Promise.resolve(); assert.equal(resolved, false); tx.oncomplete(); await save; assert.equal(resolved, true);
  const failed = Local.put(db, 'events', event()); tx.error = new Error('disk failure'); tx.onabort();
  await assert.rejects(failed, /disk failure/);
});

function worker(fetchImpl, cached = new Map()) {
  const handlers = new Map(), writes = [], deleted = [];
  const cache = { addAll: async () => {}, match: async key => cached.get(key), put: async (key, value) => { writes.push(key); cached.set(key, value); } };
  const self = { location: { origin: 'https://school.example' }, clients: { claim: async () => {} }, skipWaiting: async () => {}, addEventListener(type, fn) { handlers.set(type, fn); } };
  const caches = { open: async () => cache, keys: async () => ['attendigo-shell-old', 'school-attendance-shell-v14', 'unrelated-app'], delete: async key => { deleted.push(key); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8'), { self, caches, fetch: fetchImpl, URL, Response, Set });
  return { handlers, writes, deleted };
}
function fetchEvent(url, options = {}) {
  const request = new Request(url, options); let response;
  return { request, respondWith(value) { response = value; }, waitUntil() {}, result: () => response };
}

test('service worker never intercepts APIs, private photos, reports, or external assets', () => {
  const w = worker(() => assert.fail('network should not be intercepted'));
  for (const url of ['/api/students', '/api/students/S1/photo', '/api/sf2/preview', '/private/report.pdf', 'https://cdn.example/script.js']) {
    const event = fetchEvent(url.startsWith('https') ? url : 'https://school.example' + url); w.handlers.get('fetch')(event); assert.equal(event.result(), undefined);
  }
  const authorized = fetchEvent('https://school.example/portal.js', { headers: { Authorization: 'Bearer synthetic' } }); w.handlers.get('fetch')(authorized); assert.equal(authorized.result(), undefined);
});

test('versioned local assets resolve to cached static bytes, not another page', async () => {
  const cached = new Map([['/portal.css', new Response('body{color:navy}', { headers: { 'Content-Type': 'text/css' } })]]);
  const w = worker(async () => { throw new Error('offline'); }, cached);
  const event = fetchEvent('https://school.example/portal.css?v=0.8.2'); w.handlers.get('fetch')(event);
  assert.equal(await (await event.result()).text(), 'body{color:navy}');
  const missing = fetchEvent('https://school.example/portal.js?v=0.8.2'); w.handlers.get('fetch')(missing); const response = await missing.result();
  assert.equal(response.status, 503); assert.match(response.headers.get('content-type'), /text\/plain/);
});

test('service worker activation removes only its own obsolete caches', async () => {
  const w = worker(async () => new Response('ok')); let activation;
  w.handlers.get('activate')({ waitUntil(value) { activation = value; } }); await activation;
  assert.deepEqual(w.deleted, ['attendigo-shell-old', 'school-attendance-shell-v14']);
});
