'use strict';

// Behind a reverse proxy (Render) the real client address is in X-Forwarded-For. Without trusting the proxy,
// every visitor shares one IP, so per-IP limits would lock out the whole school at once.
function configureProxy(app) {
  const hops = process.env.TRUST_PROXY;
  if (hops === 'false' || hops === '0') { app.set('trust proxy', false); return; }
  if (hops !== undefined && hops !== '') {
    if (!/^\d+$/.test(hops) || Number(hops) > 32) {
      throw new Error('TRUST_PROXY must be false or a number of proxy hops between 0 and 32.');
    }
    app.set('trust proxy', Number(hops));
    return;
  }
  // Production may run directly on a school server. Trust forwarded headers only
  // on the known hosted platform or when the operator explicitly configures it.
  app.set('trust proxy', process.env.RENDER === 'true' ? 1 : false);
}

// Send plain-HTTP visitors to HTTPS in production. /health stays reachable for platform health checks.
function httpsRedirect(req, res, next) {
  const enforce = process.env.FORCE_HTTPS === 'true' || (process.env.FORCE_HTTPS !== 'false' && process.env.NODE_ENV === 'production');
  if (!enforce || req.secure || req.path === '/health') return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).json({ error: 'HTTPS is required.' });
  const host = req.headers.host;
  if (typeof host !== 'string' || !host || /[\s\\/@?#]/.test(host) ||
      typeof req.originalUrl !== 'string' || !req.originalUrl.startsWith('/')) {
    return res.status(400).json({ error: 'Invalid request host or URL.' });
  }
  try { new URL(`https://${host}`); }
  catch { return res.status(400).json({ error: 'Invalid request host or URL.' }); }
  return res.redirect(308, `https://${host}${req.originalUrl}`);
}

function createRateLimiter({ windowMs, max, message, keyFn, maxKeys = 10000 }) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1 || windowMs > 86400000 ||
      !Number.isSafeInteger(max) || max < 1 ||
      !Number.isSafeInteger(maxKeys) || maxKeys < 1) {
    throw new Error('Rate limits require a positive integer maximum, window (up to one day), and key capacity.');
  }
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, Math.max(30000, windowMs));
  timer.unref();
  return (req, res, next) => {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (!entry && hits.size >= maxKeys) {
        for (const [expiredKey, value] of hits) if (value.resetAt <= now) hits.delete(expiredKey);
        if (hits.size >= maxKeys) {
          // Do not evict active limits: rotating spoofed/new keys must not reset them.
          const retryAfterSeconds = Math.max(1, Math.ceil(windowMs / 1000));
          res.setHeader('Retry-After', String(retryAfterSeconds));
          return res.status(429).json({ error: 'Authentication is busy. Please try again later.', retryAfterSeconds });
        }
      }
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count = Math.min(max + 1, entry.count + 1);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      const retry = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: message || 'Too many requests. Please wait a moment and try again.', retryAfterSeconds: retry });
    }
    return next();
  };
}

module.exports = { configureProxy, httpsRedirect, createRateLimiter };
