'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const source = fs.readFileSync(require.resolve('../public/gate-offline.js'), 'utf8');
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}
const mutationSource = between('function serializeQueueMutation(', 'const sameDoc=');
const captureSource = between('async function receive(', 'async function start(');
const syncSource = between('async function sync(', 'async function discardEvents(');
const badges = [
  'TCH:11111111-1111-4111-8111-111111111111',
  'TCH:22222222-2222-4222-8222-222222222222',
  'JHS:33333333-3333-4333-8333-333333333333'
];
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const clone = value => JSON.parse(JSON.stringify(value));

function scanner({ events = [], save = async () => {}, api } = {}) {
  const scope = { role: 'GATE_KEEPER', schoolId: 'school-1', userId: 'guard-1', validUntil: new Date(Date.now() + 3600000).toISOString() };
  const elements = new Map();
  const notices = [], saves = [];
  let persisted = clone(events);
  const context = {
    $: id => {
      if (!elements.has(id)) elements.set(id, { checked: false, disabled: false, textContent: '' });
      return elements.get(id);
    },
    data: { scope, events: clone(events) }, queueBusy: false, recoveryBusy: false, syncing: false,
    queueMutations: Promise.resolve(), queuedMutations: 0, lastScan: '', lastScanAt: 0,
    QR: /^(JHS|TCH):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
    crypto: { randomUUID }, Date, Promise, Set,
    matchesGate: value => value === scope, online: () => true, view: () => {},
    stop: async () => {}, lock: async () => { context.data = null; },
    notice: (id, message, error) => notices.push({ id, message, error }),
    save: async () => {
      const copy = clone(context.data.events);
      saves.push(copy);
      await save(copy, saves.length);
      persisted = copy;
    },
    api: api || (async path => path.endsWith('/prepare') ? scope : { officialAttendance: false, results: [] })
  };
  vm.runInNewContext(mutationSource + captureSource + syncSource, context);
  return { context, saves, notices, elements, persisted: () => persisted, receive: context.receive, sync: context.sync, scope };
}

test('concurrent legacy gate captures serialize persistence and a failed capture cannot remove a different badge', async () => {
  const firstWrite = defer();
  const h = scanner({ save: (_copy, number) => number === 1 ? firstWrite.promise : Promise.resolve() });
  const first = h.receive(badges[0]), second = h.receive(badges[1]);
  await settle();
  assert.equal(h.saves.length, 1);
  assert.equal(h.context.data.events.length, 1, 'second capture waits until the first transaction settles');
  assert.equal(h.context.queueBusy, true);
  firstWrite.reject(Error('IndexedDB transaction aborted'));
  await Promise.all([first, second]);
  assert.deepEqual(h.context.data.events.map(x => x.qr), [badges[1]]);
  assert.deepEqual(h.persisted().map(x => x.qr), [badges[1]]);
  assert.equal(h.notices.filter(x => x.error).length, 1);
  assert.equal(h.context.queueBusy, false);
});

test('repeated frames queued during a slow encrypted save create one observation', async () => {
  const write = defer();
  const h = scanner({ save: () => write.promise });
  const callbacks = Array.from({ length: 8 }, () => h.receive(badges[0]));
  await settle();
  assert.equal(h.saves.length, 1);
  write.resolve();
  await Promise.all(callbacks);
  assert.equal(h.saves.length, 1);
  assert.equal(h.persisted().length, 1);
  assert.equal(h.context.queueBusy, false);
});

test('captures remain durable while a network reconciliation response is in flight', async () => {
  const acknowledgment = defer();
  const prior = { eventId: randomUUID(), qr: badges[0], capturedAtDevice: new Date().toISOString() };
  let requests = 0;
  let h;
  h = scanner({ events: [prior], api: async path => {
    if (path.endsWith('/prepare')) return h.scope;
    requests++;
    if (requests === 1) return acknowledgment.promise;
    throw Error('Connection interrupted before next batch');
  } });
  const syncing = h.sync();
  await settle();
  await h.receive(badges[1]);
  assert.deepEqual(h.persisted().map(x => x.qr), [badges[0], badges[1]]);
  acknowledgment.resolve({ officialAttendance: false,
    results: [{ eventId: prior.eventId, status: 'REVIEW_REQUIRED', officialAttendance: false }] });
  await assert.rejects(syncing, /Connection interrupted/);
  assert.deepEqual(h.persisted().map(x => x.qr), [badges[1]], 'only the acknowledged original was removed');
  assert.deepEqual(h.context.data.events.map(x => x.qr), [badges[1]]);
});

test('failed local acknowledgment persistence restores pending records before the next capture', async () => {
  const prior = { eventId: randomUUID(), qr: badges[0], capturedAtDevice: new Date().toISOString() };
  let h;
  h = scanner({ events: [prior], save: async (_copy, number) => {
    if (number === 1) throw Error('Local acknowledgment transaction failed');
  }, api: async path => path.endsWith('/prepare') ? h.scope : {
    officialAttendance: false, results: [{ eventId: prior.eventId, status: 'ALREADY_RECEIVED', officialAttendance: false }]
  } });
  await assert.rejects(h.sync(), /Local acknowledgment transaction failed/);
  assert.deepEqual(h.context.data.events.map(x => x.eventId), [prior.eventId]);
  assert.equal(h.elements.get('syncResult')?.textContent || '', '', 'no success is shown before a durable local acknowledgment');
  await h.receive(badges[2]);
  assert.deepEqual(h.persisted().map(x => x.qr), [badges[0], badges[2]]);
});

test('locking during a save cannot resurrect the old profile or write queued captures into another account', async () => {
  const write = defer();
  const h = scanner({ save: () => write.promise });
  const first = h.receive(badges[0]), second = h.receive(badges[1]);
  const secondResult = assert.rejects(second, /locked or account changed/);
  await settle();
  h.context.data = null;
  write.reject(Error('Authorization generation changed'));
  await first;
  await secondResult;
  assert.equal(h.context.data, null);
  assert.equal(h.saves.length, 1);
  assert.deepEqual(h.persisted(), []);
  assert.equal(h.context.queueBusy, false);
});
