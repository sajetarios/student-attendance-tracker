'use strict';

// A narrow fast path for the small, fixed-length JSON posted by the scanner.
// Keep the normal parser (and its limits, verify hook and content negotiation)
// for every other endpoint, compressed/streamed bodies and larger requests.
const path = '/api/staff-attendance/lunch/redeem';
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
  req.once('aborted', fail);
  req.once('error', fail);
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
  req.once('end', () => {
    if (done) return;
    if (received !== size) return fail();
    try {
      req.body = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
      if (!req.body || typeof req.body !== 'object') return fail();
    } catch { return fail(); }
    done = true;
    req._body = true; // Express 4 body-parser must not read the stream twice.
    next();
  });
}

module.exports = { parseLunchJson };
