'use strict';

// A narrow fast path for the small, fixed-length JSON posted by the scanner.
// Keep the normal parser (and its limits, verify hook and content negotiation)
// for every other endpoint, compressed/streamed bodies and larger requests.
const path = '/api/staff-attendance/lunch/redeem';
// Give the existing 128-session lookup a contiguous set of requests during
// a burst. Never pool identities, tokens, bodies or authorization decisions.
// A lone scanner continues immediately. The deadline starts at the first
// queued request and is never extended by new arrivals.
const { AsyncResource } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
let previous = -Infinity;
let pending = [];
let deadline;
function flush() {
  clearTimeout(deadline);
  deadline = undefined;
  const ready = pending;
  pending = [];
  for (const { context, next } of ready) {
    try { context.runInAsyncScope(next); }
    finally { context.emitDestroy(); }
  }
}
function continueScan(next) {
  const now = performance.now();
  const idle = now - previous > 4;
  previous = now;
  if (!pending.length && idle) return next();
  // Match the existing 128-key session read. One full wave starts its
  // lookup immediately, without waiting for a second authentication timer.
  if (!pending.length) deadline = setTimeout(flush, 12);
  pending.push({ context: new AsyncResource('LunchScan', { requireManualDestroy: true }), next });
  if (pending.length >= 128) flush();
}
function parseLunchJson(req, res, next) {
  const size = Number(req.headers['content-length']);
  if (req.method !== 'POST' || req.url !== path || req._body ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers['content-encoding'] || req.headers['transfer-encoding'] ||
      !Number.isSafeInteger(size) || size <= 0 || size > 4096) return next();
  let data;
  let received = 0;
  let done = false;
  function fail() {
    if (done) return;
    done = true;
    if (!res.destroyed) res.status(400).json({error: 'Invalid lunch request body.'});
  }
  req.on('aborted', fail);
  req.on('error', fail);
  req.on('data', chunk => {
    if (done) return;
    received += chunk.length;
    if (received > size) return fail();
    if (chunk.length === size) data = chunk;
    else {
      if (!data) data = Buffer.alloc(size);
      chunk.copy(data, received - chunk.length);
    }
  });
  req.on('end', () => {
    if (done) return;
    if (received !== size) return fail();
    try {
      req.body = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
      if (!req.body || typeof req.body !== 'object') return fail();
    } catch { return fail(); }
    done = true;
    req._body = true; // Express 4 body-parser must not read the stream twice.
    continueScan(next);
  });
}

module.exports = { parseLunchJson };
