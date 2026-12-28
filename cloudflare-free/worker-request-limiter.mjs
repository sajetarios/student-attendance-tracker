// Worker-safe distributed replacement for ../request-limiter.js.
// Coordinates fixed-window rate limits across all edge isolates via the
// existing LoginBudget SQLite Durable Object namespace.
import { createHash } from 'node:crypto';
import { getContext } from './request-context.mjs';

let nextLimiterId = 0;

export function createIpRateLimiter({
  windowMs,
  maxRequests,
  message,
  keyForRequest,
  countOnlyFailures = false
}) {
  if (!Number.isFinite(windowMs) || windowMs < 1 || !Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new TypeError('A positive windowMs and maxRequests are required.');
  }
  const limiterId = ++nextLimiterId;

  return async function workerIpRateLimit(req, res, next) {
    let ctxState;
    try {
      ctxState = getContext();
    } catch {
      return res.status(503).json({ error: 'Rate limit service unavailable.' });
    }
    const { env, ctx, cfIp } = ctxState;
    if (!env?.LOGIN_BUDGET) {
      return res.status(503).json({ error: 'Rate limit service unavailable.' });
    }
    const rawKey = keyForRequest
      ? keyForRequest(req)
      : (cfIp || req.headers?.['cf-connecting-ip'] || req.ip || 'unknown');
    const bucketId = createHash('sha256')
      .update(JSON.stringify(['rl', limiterId, windowMs, maxRequests, String(rawKey ?? 'unknown')]))
      .digest('hex');

    let ticket;
    const budget = env.LOGIN_BUDGET.getByName(bucketId);
    try {
      ticket = await budget.reserve(maxRequests, windowMs);
    } catch {
      return res.status(503).json({ error: 'Rate limit service unavailable.' });
    }
    if (ticket?.retry) {
      res.setHeader('Retry-After', String(ticket.retry));
      return res.status(429).json({ error: message || 'Too many requests. Please try again later.' });
    }
    if (countOnlyFailures && ticket?.until) {
      res.once('finish', () => {
        if (![400, 401, 423].includes(res.statusCode)) {
          const releasePromise = budget.release(ticket.until)
            .catch(() => console.error('Rate limit budget release failed'));
          if (ctx?.waitUntil) ctx.waitUntil(releasePromise);
        }
      });
    }
    return next();
  };
}

export default { createIpRateLimiter };
