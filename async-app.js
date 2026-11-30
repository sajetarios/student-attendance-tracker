'use strict';

// Express 4 ignores returned promises. Catch synchronous throws and asynchronous
// rejections without changing route signatures or middleware ordering.
function createAsyncApp(express) {
  const app = express();
  const wrapped = new WeakMap();
  const forward = (next, error) => next(error || new Error('Asynchronous request failed.'));
  const wrap = handler => {
    if (Array.isArray(handler)) return handler.map(wrap);
    if (typeof handler !== 'function') return handler;
    if (wrapped.has(handler)) return wrapped.get(handler);
    const guarded = handler.length === 4
      ? function guardedError(error, req, res, next) {
        try { return Promise.resolve(handler(error, req, res, next)).catch(failure => forward(next, failure)); }
        catch (failure) { return forward(next, failure); }
      }
      : function guardedHandler(req, res, next) {
        try { return Promise.resolve(handler(req, res, next)).catch(error => forward(next, error)); }
        catch (error) { return forward(next, error); }
      };
    wrapped.set(handler, guarded);
    wrapped.set(guarded, guarded);
    return guarded;
  };
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all', 'use']) {
    const original = app[method];
    app[method] = function register(...args) {
      return original.apply(this, args.map(wrap));
    };
  }
  return app;
}

module.exports = { createAsyncApp };
