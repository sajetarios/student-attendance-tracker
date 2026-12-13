'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabaseBatchQueue } = require('../database-batch-queue');

test('full scan batches start without a timer and preserve member and school isolation', async () => {
  const batches = [], releases = [];
  const submit = createDatabaseBatchQueue({
    pool: { options: {max: 2} }, reservedConnections: 1,
    batchSize: 2, maxQueued: 4, delayMs: 5000,
    groupKey: r => r.school, memberKey: r => r.school + ':' + r.user,
    execute(entries) {
      batches.push(entries.map(e => e.id));
      return new Promise(resolve => releases.push(() => resolve(entries.map(e => e.id))));
    },
    unavailable: () => 'busy'
  });
  const send = (id, school, user) => submit({id, school, user});
  const replies = [send(1,'a',1), send(2,'a',2)];
  await Promise.resolve();
  assert.deepEqual(batches, [[1,2]]);
  replies.push(send(3,'a',1),send(4,'b',1),send(5,'a',3),send(6,'b',2));
  assert.equal(await send(7,'b',3),'busy');
  assert.equal(batches.length,1);
  for (const expected of [[3,5],[4,6]]) {
    releases.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(batches.at(-1),expected);
  }
  releases.shift()();
  assert.deepEqual(await Promise.all(replies), [1,2,3,4,5,6]);
});
