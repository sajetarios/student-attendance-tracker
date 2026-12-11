'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createDatabaseBatchQueue } = require('../database-batch-queue');

const deferred = () => Promise.withResolvers();
const record = (id, group = 'school-a:owner-a', member = id) => ({ id, group, member });
const reply = request => ({ status: 201, body: { recordId: request.id } });
const unavailable = () => ({ status: 503, body: { error: 'Keep the device record and retry.' } });

function queueFor(execute, options = {}) {
  return createDatabaseBatchQueue({
    pool: { options: { max: 1 } }, batchSize: 128, maxQueued: 512, delayMs: 0,
    groupKey: request => request.group,
    memberKey: request => request.group + ':' + request.member,
    execute, unavailable, operation: 'Synthetic batch failure', ...options
  });
}

test('transaction completion precedes every acknowledgment', { timeout: 10000 }, async () => {
  const started = deferred(), committed = deferred();
  let acknowledgments = 0;
  const queue = queueFor(async batch => {
    started.resolve();
    // The transaction executor may not return its replies until COMMIT finishes.
    await committed.promise;
    return batch.map(reply);
  });
  const requests = Array.from({ length: 7 }, (_, index) => record('capture-' + index));
  const pending = requests.map(request => queue(request).then(value => {
    acknowledgments++;
    return value;
  }));
  try {
    await started.promise;
    await nextTurn();
    assert.equal(acknowledgments, 0, 'a pending transaction cannot acknowledge any device record');
  } finally {
    committed.resolve();
  }
  const results = await Promise.all(pending);
  assert.deepEqual(results, requests.map(reply));
});

test('a large committed batch gives I/O a turn before all replies finish', { timeout: 10000 }, async () => {
  const started = deferred(), committed = deferred();
  const acknowledgments = [];
  let transactions = 0;
  const queue = queueFor(async batch => {
    transactions++;
    started.resolve();
    await committed.promise;
    return batch.map(reply);
  });
  const requests = Array.from({ length: 100 }, (_, index) => record('capture-' + index));
  const pending = requests.map(request => queue(request).then(value => {
    acknowledgments.push(value.body.recordId);
    return value;
  }));
  await started.promise;
  const ioOpportunity = nextTurn();
  committed.resolve();
  await ioOpportunity;
  const completedAtIo = acknowledgments.length;
  await Promise.all(pending);
  assert.equal(transactions, 1, 'the observed I/O opportunity must occur inside one completed batch');
  assert.ok(completedAtIo > 0 && completedAtIo < requests.length,
    'other I/O must run while some committed replies remain to be delivered');
  assert.deepEqual(acknowledgments, requests.map(request => request.id),
    'yielding cannot lose, reorder or misassign a batch reply');
});

test('same-member retries stay excluded during reply delivery while unrelated work can run', { timeout: 10000 }, async t => {
  // Control only the dispatch timers so a queued retry can be challenged while
  // the real event loop is between reply chunks. No chunk size is assumed.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = deferred(), committed = deferred();
  const requests = Array.from({ length: 100 }, (_, index) => record('capture-' + index));
  const executed = [], delivered = [], additions = [];
  let retry;
  const queue = queueFor(async batch => {
    executed.push(batch.map(request => request.id));
    if (batch.some(request => request.id === requests[0].id)) {
      started.resolve();
      await committed.promise;
    }
    if (batch.some(request => request.id === 'retry')) {
      assert.equal(delivered.length, requests.length,
        'the same member cannot re-enter while the previous batch is still delivering replies');
    }
    return batch.map(reply);
  }, { pool: { options: { max: 2 } } });
  const pending = requests.map(request => queue(request).then(value => {
    delivered.push(value.body.recordId);
    if (request === requests[0]) {
      retry = queue(record('retry', request.group, request.member));
      additions.push(retry);
    }
    return value;
  }));
  t.mock.timers.tick(1);
  await started.promise;
  const ioOpportunity = nextTurn();
  committed.resolve();
  try {
    await ioOpportunity;
    assert.ok(delivered.length > 0 && delivered.length < requests.length,
      'this check must run while the original committed batch is still delivering');
    assert.ok(retry, 'the first acknowledged member has submitted its retry');
    additions.push(queue(record('unrelated')));
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.ok(executed.some(batch => batch.includes('unrelated')),
      'free concurrency may serve a different member during the yield');
    assert.ok(!executed.some(batch => batch.includes('retry')),
      'free concurrency must not bypass the active-member exclusion');
  } finally {
    await Promise.all(pending);
    t.mock.timers.tick(1);
    await Promise.all(additions);
  }
  assert.deepEqual(await retry, reply(record('retry')));
  assert.equal(executed.flat().filter(id => id === 'retry').length, 1);
});

test('tenant and account groups remain separate and reserved database capacity is respected', { timeout: 10000 }, async () => {
  const firstWave = deferred(), gates = [], executed = [];
  let active = 0, peak = 0, releaseAll = false;
  const queue = queueFor(async batch => {
    active++;
    peak = Math.max(peak, active);
    executed.push(batch);
    const gate = deferred();
    gates.push(gate);
    if (active === 2) firstWave.resolve();
    try {
      if (!releaseAll) await gate.promise;
      return batch.map(reply);
    } finally {
      active--;
    }
  }, { pool: { options: { max: 3 } }, reservedConnections: 1 });
  const groups = ['school-a:owner-a', 'school-b:owner-a', 'school-a:owner-b'];
  const requests = Array.from({ length: 4 }, (_, index) =>
    groups.map(group => record(group + ':capture-' + index, group, 'staff-' + index))).flat();
  const pending = requests.map(queue);
  try {
    await firstWave.promise;
    await nextTurn();
    assert.equal(executed.length, 2, 'one pool connection must stay reserved during active transactions');
    assert.equal(active, 2);
  } finally {
    releaseAll = true;
    gates.forEach(gate => gate.resolve());
  }
  const results = await Promise.all(pending);
  assert.equal(peak, 2);
  for (const batch of executed) assert.equal(new Set(batch.map(request => request.group)).size, 1,
    'a transaction may not combine different school/account groups');
  assert.deepEqual(new Set(executed.map(batch => batch[0].group)), new Set(groups));
  assert.deepEqual(results, requests.map(reply), 'each caller receives only its own result');
});

test('failed execution returns retryable failures and releases members for later work', { timeout: 10000 }, async t => {
  t.mock.method(console, 'error', () => {});
  const started = deferred(), failure = deferred();
  const executed = [];
  const queue = queueFor(async batch => {
    executed.push(batch.map(request => request.id));
    if (executed.length === 1) {
      started.resolve();
      await failure.promise;
    }
    return batch.map(reply);
  });
  const original = record('original'), peer = record('peer');
  const first = queue(original), second = queue(peer);
  await started.promise;
  const retry = queue(record('retry', original.group, original.member));
  failure.reject(Object.assign(new Error('Synthetic failed COMMIT'), { code: '08006' }));
  const failed = await Promise.all([first, second]);
  assert.deepEqual(failed, [unavailable(), unavailable()]);
  assert.ok(failed.every(result => result.body.recordId === undefined),
    'failed transactions cannot produce a record acknowledgment');
  assert.deepEqual(await retry, reply(record('retry')));
  assert.deepEqual(executed, [['original', 'peer'], ['retry']]);
});
