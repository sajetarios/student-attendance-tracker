'use strict';

// Express 4 does not forward rejected promises to error middleware. Register
// handlers through this small adapter so database connection failures and other
// unexpected asynchronous errors always finish the request with a safe response.
function createAsyncApp(express) {
  const app = express();
  const wrap = handler => {
    if (Array.isArray(handler)) return handler.map(wrap);
    if (typeof handler !== 'function' || handler.length === 4) return handler;
    return function guardedHandler(req, res, next) {
      try {
        const result = handler(req, res, next);
        if (result && typeof result.then === 'function') result.catch(next);
        return result;
      } catch (error) { return next(error); }
    };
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
