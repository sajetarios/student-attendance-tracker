'use strict';

const { performance } = require('node:perf_hooks');
const { setImmediate: yieldToIO } = require('node:timers/promises');
const { logSecurityError } = require('./auth-security');

// Only waiting requests share a batch. Distinct members commit together, and
// a member already being processed waits for that result before it is retried.
function createDatabaseBatchQueue({
  pool, batchSize, maxQueued, delayMs, reservedConnections = 0, groupKey, memberKey, execute, unavailable, operation
}) {
  const maxBatches = Math.max(1, Math.min(4, (pool.options?.max || 4) - reservedConnections));
  const activeMembers = new Set();
  let waiting = [];
  let active = 0;
  let timer;

  function schedule() {
    if (timer || active >= maxBatches) return;
    const oldest = waiting.find(entry => !activeMembers.has(entry.member));
    if (!oldest) return;
    // Time spent waiting for a free transaction counts toward the batch window.
    timer = setTimeout(dispatch, Math.max(0, oldest.queuedAt + delayMs - performance.now()));
  }

  function dispatch() {
    timer = undefined;
    while (active < maxBatches) {
      const first = waiting.find(entry => !activeMembers.has(entry.member));
      if (!first) return;
      const batch = [];
      const remaining = [];
      // Partition waiting entries in one pass without a callback allocation
      // for each item. Keep the original FIFO order for both partitions.
      // Mark each member before considering the next entry so duplicate
      // requests cannot enter the same transaction.
      for (const entry of waiting) {
        if (entry.group === first.group && !activeMembers.has(entry.member) && batch.length < batchSize) {
          activeMembers.add(entry.member);
          batch.push(entry);
        } else {
          remaining.push(entry);
        }
      }
      waiting = remaining;
      active++;
      void run(batch);
    }
  }

  async function run(batch) {
    try {
      const replies = await execute(batch.map(entry => entry.request));
      // Bound response continuations so fresh sockets and session reads can
      // progress between groups. Keep members active until all replies settle.
      for (let index = 0; index < batch.length; index++) {
        batch[index].resolve(replies[index] || unavailable());
        if ((index + 1) % 32 === 0 && index + 1 < batch.length) await yieldToIO();
      }
    } catch (error) {
      logSecurityError(operation, error);
      batch.forEach(entry => entry.resolve(unavailable()));
    } finally {
      active--;
      for (const entry of batch) activeMembers.delete(entry.member);
      schedule();
    }
  }

  return request => {
    if (waiting.length >= maxQueued) return Promise.resolve(unavailable());
    return new Promise(resolve => {
      waiting.push({ request, group: groupKey(request), member: memberKey(request), queuedAt: performance.now(), resolve });
      schedule();
    });
  };
}

module.exports = { createDatabaseBatchQueue };
