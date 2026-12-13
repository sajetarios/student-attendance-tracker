'use strict';

const { diagnosticCode } = require('./db-connection-reliability');

const DB_UNAVAILABLE_CODES = new Set([
  'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENETUNREACH', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', '53300', '53400', '08000', '08001', '08003', '08006', '08007', '08P01'
]);

function isDatabaseUnavailableError(err) {
  if (!err) return false;
  if (DB_UNAVAILABLE_CODES.has(String(err.code || ''))) return true;
  const msg = String(err.message || '');
  return /timeout exceeded when trying to connect|Connection terminated unexpectedly|Cannot use a pool after calling end|Client has encountered a connection error|sorry, too many clients|Query read timeout/i.test(msg);
}

function wrapAsyncHandler(fn) {
  if (typeof fn !== 'function') return fn;
  // Preserve 4-argument Express error-handling middleware signatures unchanged.
  if (fn.length >= 4) return fn;
  // Avoid double-wrapping Express sub-apps or already-wrapped handlers.
  if (fn._attendigoAsyncWrapped || typeof fn.handle === 'function') return fn;
  const wrapped = function attendigoAsyncRouteGuard(req, res, next) {
    try {
      const result = fn.call(this, req, res, next);
      if (result && typeof result.then === 'function') {
        result.catch(err => {
          if (typeof next === 'function') next(err);
        });
      }
      return result;
    } catch (err) {
      if (typeof next === 'function') return next(err);
      throw err;
    }
  };
  wrapped._attendigoAsyncWrapped = true;
  return wrapped;
}

function wrapArg(arg) {
  if (Array.isArray(arg)) return arg.map(wrapArg);
  return wrapAsyncHandler(arg);
}

/**
 * Patches Express 4 route registration methods on `app` so every async route
 * handler and middleware forwards rejected Promises (including pool.connect()
 * timeouts or mid-request socket disconnects) to Express error middleware
 * instead of triggering an unhandledRejection crash on Node.js 22.
 */
function installAsyncRouteSafety(app) {
  if (!app || app._attendigoAsyncSafetyInstalled) return app;
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all', 'use'];
  for (const method of methods) {
    if (typeof app[method] !== 'function') continue;
    const original = app[method].bind(app);
    app[method] = function wrappedRouteRegistration(...args) {
      // Preserve app.get('settingName') single-argument config getter.
      if (method === 'get' && args.length === 1 && typeof args[0] === 'string') {
        return original(args[0]);
      }
      return original(...args.map(wrapArg));
    };
  }
  app._attendigoAsyncSafetyInstalled = true;
  return app;
}

function createExpressErrorMiddleware(logger = console) {
  return function attendigoErrorMiddleware(err, req, res, next) {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'Request payload exceeds the allowed size limit.' });
    }
    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    if (err?.code === '22P02') {
      return res.status(400).json({ error: 'Invalid identifier format.' });
    }
    if (isDatabaseUnavailableError(err)) {
      logger.error('[HTTP] database_unavailable code=' + diagnosticCode(err) + ' method=' + req.method + ' path=' + req.path);
      return res.status(503).json({ error: 'Database service is temporarily unavailable. Please retry shortly.' });
    }
    if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: err.publicMessage || 'Request could not be processed.' });
    }
    logger.error('[HTTP] unhandled_route_error code=' + diagnosticCode(err) + ' method=' + req.method + ' path=' + req.path);
    return res.status(500).json({ error: 'An unexpected error occurred. Please retry.' });
  };
}

let processGuardsInstalled = false;
function installProcessFaultGuards(logger = console) {
  if (processGuardsInstalled) return;
  processGuardsInstalled = true;
  process.on('unhandledRejection', reason => {
    logger.error('[Process] unhandled_rejection code=' + diagnosticCode(reason));
  });
  process.on('uncaughtExceptionMonitor', error => {
    logger.error('[Process] uncaught_exception code=' + diagnosticCode(error));
  });
}

module.exports = {
  isDatabaseUnavailableError,
  wrapAsyncHandler,
  installAsyncRouteSafety,
  createExpressErrorMiddleware,
  installProcessFaultGuards
};
