'use strict';

const { performance } = require('node:perf_hooks');

const redemption = '/api/staff-attendance/lunch/redeem';
const statements = [
  ['WITH authorized AS MATERIALIZED', 'sessionLookupAndTouch'],
  ['WITH challenges AS MATERIALIZED', 'challengeAndStaffLocks'],
  ['WITH scan AS MATERIALIZED', 'attendancePolicy'],
  ['WITH input AS (', 'writeAttendance'],
  ['COMMIT', 'commit'],
  ['BEGIN', 'begin']
];

function createLunchProfile(pool, stats) {
  const requests = new WeakMap();
  const observed = new WeakSet();
  let samples;

  function record(sink, name, ms) {
    if (!sink) return;
    if (!sink.has(name)) sink.set(name, []);
    sink.get(name).push(ms);
  }

  function observe(client) {
    if (!client || observed.has(client)) return client;
    observed.add(client);
    const query = client.query.bind(client);
    client.query = (statement, ...args) => {
      const sink = samples;
      const sql = typeof statement === 'string' ? statement : statement?.text;
      const entry = sink && sql && statements.find(([prefix]) => sql.startsWith(prefix));
      if (!entry) return query(statement, ...args);
      const started = performance.now();
      const finish = () => record(sink, entry[1], performance.now() - started);
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        args[args.length - 1] = (...values) => { finish(); return callback(...values); };
        return query(statement, ...args);
      }
      return query(statement, ...args).finally(finish);
    };
    return client;
  }

  const connect = pool.connect.bind(pool);
  pool.connect = callback => {
    const sink = samples;
    if (!sink) return connect(callback);
    const started = performance.now();
    if (typeof callback === 'function') return connect((error, client, release) => {
      record(sink, 'poolWaitForQuery', performance.now() - started);
      callback(error, observe(client), release);
    });
    return connect().then(client => {
      record(sink, 'poolWaitForTransaction', performance.now() - started);
      return observe(client);
    });
  };

  return {
    start() { samples = new Map(); },
    request(req, res, next) {
      const sink = samples;
      if (sink && req.path === redemption) {
        const started = performance.now();
        requests.set(req, started);
        res.setHeader('X-Lunch-Test-Received-Ms', String(performance.timeOrigin + started));
        const writeHead = res.writeHead.bind(res);
        res.writeHead = (...args) => {
          res.setHeader('X-Lunch-Test-Response-Ms', String(performance.timeOrigin + performance.now()));
          return writeHead(...args);
        };
        res.once('finish', () => record(sink, 'server', performance.now() - started));
      }
      return next();
    },
    authenticate(middleware) {
      return (req, res, next) => {
        const sink = samples;
        const started = requests.get(req);
        if (!sink || started === undefined) return middleware(req, res, next);
        const authStart = performance.now();
        record(sink, 'httpParsing', authStart - started);
        return middleware(req, res, (...args) => {
          record(sink, 'authentication', performance.now() - authStart);
          return next(...args);
        });
      };
    },
    finish(results) {
      const snapshot = samples;
      samples = undefined;
      for (const { dispatchMs, responseStartMs, startedAt, serverReceivedAt, serverRespondedAt, clientReceivedAt } of results) {
        if (dispatchMs !== undefined) record(snapshot, 'httpDispatch', dispatchMs);
        if (responseStartMs !== undefined) record(snapshot, 'responseStart', responseStartMs);
        if (serverReceivedAt > 0) record(snapshot, 'requestToHandler', serverReceivedAt - startedAt);
        if (serverRespondedAt > 0) record(snapshot, 'responseToClient', clientReceivedAt - serverRespondedAt);
      }
      return Object.fromEntries([...snapshot].map(([name, values]) => [name, {
        count: values.length, ...stats(values)
      }]));
    }
  };
}

module.exports = { createLunchProfile };
