'use strict';
const zlib = require('node:zlib');

const COMPRESSIBLE_RE = /^(?:text\/|application\/(?:javascript|json|manifest\+json|xml|xhtml\+xml)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

function isCompressible(contentType) {
  if (!contentType) return false;
  const mime = String(contentType).split(';')[0].trim();
  return COMPRESSIBLE_RE.test(mime);
}

function chooseEncoding(acceptEncoding) {
  const header = String(acceptEncoding || '').toLowerCase();
  if (!header) return null;
  if (/\bbr\b/.test(header) && !/\bbr\s*;\s*q=0(?:\.0+)?\b/.test(header)) return 'br';
  if (/\bgzip\b/.test(header) && !/\bgzip\s*;\s*q=0(?:\.0+)?\b/.test(header)) return 'gzip';
  return null;
}

function appendVary(res, value) {
  const existing = res.getHeader('Vary');
  if (!existing) {
    res.setHeader('Vary', value);
    return;
  }
  const list = String(existing).split(',').map(s => s.trim().toLowerCase());
  if (!list.includes(value.toLowerCase())) {
    res.setHeader('Vary', `${existing}, ${value}`);
  }
}

function createCompressionMiddleware({ minBytes = MIN_BYTES } = {}) {
  return function compressResponse(req, res, next) {
    if (req.method === 'HEAD' || req.headers['range']) return next();
    const encoding = chooseEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origOn = res.on.bind(res);
    let stream = null;
    let decided = false;
    let passthrough = false;
    let buffered = [];
    let bufferedBytes = 0;
    let streamPaused = false;
    let emittingDrain = false;
    let ended = false;

    function emitDrain() {
      if (emittingDrain || ended) return;
      emittingDrain = true;
      try {
        res.emit('drain');
      } finally {
        emittingDrain = false;
      }
    }

    function shouldSkip() {
      if (res.headersSent) return true;
      if (res.statusCode === 204 || res.statusCode === 304) return true;
      if (res.getHeader('Content-Encoding')) return true;
      if (String(res.getHeader('Cache-Control') || '').includes('no-transform')) return true;
      const ct = res.getHeader('Content-Type');
      if (!isCompressible(ct)) return true;
      const cl = Number(res.getHeader('Content-Length'));
      if (Number.isFinite(cl) && cl > 0 && cl < minBytes) return true;
      return false;
    }

    function startCompression() {
      decided = true;
      appendVary(res, 'Accept-Encoding');
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', encoding);
      stream = encoding === 'br'
        ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : zlib.createGzip({ level: 6 });
      stream.on('data', chunk => {
        if (origWrite(chunk) === false) {
          streamPaused = true;
          stream.pause();
        }
      });
      stream.on('drain', () => {
        if (!streamPaused) emitDrain();
      });
      origOn('drain', () => {
        if (emittingDrain || !stream) return;
        if (streamPaused) {
          streamPaused = false;
          stream.resume();
        }
        if (!stream.writableNeedDrain) emitDrain();
      });
      stream.on('end', () => {
        ended = true;
        if (!res.writableEnded) origEnd();
      });
      stream.on('error', () => {
        ended = true;
        if (!res.writableEnded) origEnd();
      });
      origOn('close', () => {
        ended = true;
        if (stream && !res.writableEnded && !stream.destroyed) stream.destroy();
      });
      for (const part of buffered) stream.write(part);
      buffered = [];
    }

    function flushPassthrough() {
      decided = true;
      passthrough = true;
      for (const part of buffered) origWrite(part);
      buffered = [];
    }

    res.write = function wrappedWrite(chunk, enc, cb) {
      const callback = typeof enc === 'function' ? enc : cb;
      const encArg = typeof enc === 'string' ? enc : undefined;
      if (passthrough) return origWrite(chunk, enc, cb);
      if (stream) return stream.write(chunk, encArg, callback) && !streamPaused;
      if (chunk == null) return true;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encArg || 'utf8');
      if (!decided && shouldSkip()) {
        flushPassthrough();
        return origWrite(buf, undefined, callback);
      }
      buffered.push(buf);
      bufferedBytes += buf.length;
      if (bufferedBytes >= minBytes) {
        startCompression();
        const ready = !stream.writableNeedDrain && !streamPaused;
        if (typeof callback === 'function') callback();
        return ready;
      }
      if (typeof callback === 'function') callback();
      return true;
    };

    res.end = function wrappedEnd(chunk, enc, cb) {
      let callback = cb;
      let encodingArg = enc;
      let data = chunk;
      if (typeof chunk === 'function') { callback = chunk; data = undefined; encodingArg = undefined; }
      else if (typeof enc === 'function') { callback = enc; encodingArg = undefined; }

      if (passthrough) return origEnd(data, encodingArg, callback);
      if (data != null) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), typeof encodingArg === 'string' ? encodingArg : 'utf8');
        if (stream) {
          stream.end(buf);
          if (typeof callback === 'function') res.once('finish', callback);
          return res;
        }
        buffered.push(buf);
        bufferedBytes += buf.length;
      }
      if (stream) {
        stream.end();
        if (typeof callback === 'function') res.once('finish', callback);
        return res;
      }
      if (!decided && (shouldSkip() || bufferedBytes < minBytes)) {
        passthrough = true;
        decided = true;
        const combined = buffered.length === 1 ? buffered[0] : Buffer.concat(buffered);
        buffered = [];
        return origEnd(combined, undefined, callback);
      }
      startCompression();
      stream.end();
      if (typeof callback === 'function') res.once('finish', callback);
      return res;
    };

    next();
  };
}

module.exports = { createCompressionMiddleware, isCompressible, chooseEncoding };
