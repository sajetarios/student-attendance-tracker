'use strict';

const { performance } = require('node:perf_hooks');
const { logSecurityError } = require('./auth-security');

// Only waiting requests share a batch. Distinct members commit together, and
// a member already being processed waits for that result before it is retried.
function createDatabaseBatchQueue({
  pool, batchSize, maxQueued, delayMs, reservedConnections = 0, groupKey, memberKey, execute, unavailable, operation, overflowWaiters = 0
}) {
  const maxBatches = Math.max(1, Math.min(4, (pool.options?.max || 4) - reservedConnections));
  const activeMembers = new Set();
  let waiting = [];
  let active = 0;
  let timer;
  let dispatchQueued = false;

  function schedule() {
    if (dispatchQueued || active >= maxBatches) return;
    // A full queue can fill the next transaction now. Defer to the end of
    // this turn so synchronous submissions still share one dispatch.
    if (waiting.length >= batchSize) return dispatchSoon();
    if (timer) return;
    const oldest = waiting.find(entry => !activeMembers.has(entry.member));
    if (!oldest) return;
    // Time spent waiting for a free transaction counts toward the batch window.
    const remaining = oldest.queuedAt + delayMs - performance.now();
    if (remaining <= 0) return dispatchSoon();
    timer = setTimeout(dispatch, remaining);
  }

  function dispatchSoon() {
    if (timer) clearTimeout(timer);
    dispatchQueued = true;
    queueMicrotask(dispatch);
  }

  function dispatch() {
    timer = undefined;
    dispatchQueued = false;
    while (active < maxBatches) {
      const first = waiting.find(entry => !activeMembers.has(entry.member));
      if (!first) return;
      const batch = [];
      waiting = waiting.filter(entry => {
        if (entry.group !== first.group || activeMembers.has(entry.member) || batch.length >= batchSize) return true;
        activeMembers.add(entry.member);
        batch.push(entry);
        return false;
      });
      active++;
      void run(batch);
    }
  }

  async function run(batch) {
    try {
      const replies = await execute(batch.map(entry => entry.request));
      batch.forEach((entry, index) => entry.resolve(replies[index] || unavailable()));
    } catch (error) {
      logSecurityError(operation, error);
      batch.forEach(entry => entry.resolve(unavailable()));
    } finally {
      active--;
      for (const entry of batch) activeMembers.delete(entry.member);
      schedule();
    }
  }

  // Optional bounded admission delay before any query. Never replay a batch
  // that reached execute, including a failed or uncertain commit.
  let deferred = 0;
  return async request => {
    if (waiting.length >= maxQueued) {
      if (deferred >= overflowWaiters) return unavailable();
      deferred++;
      try {
        await new Promise(resolve => setTimeout(resolve, 300 + 50 * Math.floor(Math.random() * 31)));
      } finally {
        deferred--;
      }
      if (waiting.length >= maxQueued) return unavailable();
    }
    return new Promise(resolve => {
      waiting.push({ request, group: groupKey(request), member: memberKey(request), queuedAt: performance.now(), resolve });
      schedule();
    });
  };
}

module.exports = { createDatabaseBatchQueue };
