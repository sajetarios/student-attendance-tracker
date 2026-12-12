'use strict';

// An HTTP listener can accept many new device sockets in the same poll cycle.
// Let libuv accept them before running unbounded request-processing work.
// This is a transport-only scheduling change: the normal HTTP parser, Express
// middlewares, authentication, request limits, CSRF and attendance routes all
// still process every request unchanged.
const { setImmediate } = require('node:timers');

// Keep HTTP socket resume groups bounded; measured 128-socket groups did not
// satisfy the strict Lunch QR gate and increased tail latency in CI.
function installHttpIngressFairness(server, { resumePerTurn = 64, maxPendingSockets = 2048 } = {}) {
  if (!server || typeof server.on !== 'function' ||
      !Number.isSafeInteger(resumePerTurn) || resumePerTurn < 1 ||
      !Number.isSafeInteger(maxPendingSockets) || maxPendingSockets < resumePerTurn) {
    throw new TypeError('HTTP ingress requires a listener and bounded positive socket limits');
  }
  const pending = [];
  let head = 0;
  let scheduled = false;

  function resumeGroup() {
    scheduled = false;
    const end = Math.min(pending.length, head + resumePerTurn);
    while (head < end) {
      const socket = pending[head++];
      if (!socket.destroyed) socket.resume();
    }
    if (head === pending.length) {
      pending.length = 0;
      head = 0;
    } else {
      schedule();
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(resumeGroup);
  }

  server.on('connection', socket => {
    // Do not grow an additional unbounded queue in front of HTTP. Above the
    // bound, leave the socket to Node's normal HTTP parser immediately.
    if (!socket || socket.destroyed || pending.length - head >= maxPendingSockets) return;
    socket.pause();
    pending.push(socket);
    schedule();
  });
  return server;
}

module.exports = { installHttpIngressFairness };
