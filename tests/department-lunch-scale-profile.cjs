'use strict';

const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const { availableParallelism, cpus } = require('node:os');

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
  const sockets = new WeakMap();
  const observed = new WeakSet();
  let samples;
  let resourceStart;
  let firstAcceptedAt;
  const eventLoopDelay = monitorEventLoopDelay({ resolution: 10 });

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
    start() {
      samples = new Map();
      firstAcceptedAt = undefined;
      resourceStart = {
        time: performance.now(), cpu: process.cpuUsage(), usage: process.resourceUsage(),
        eventLoop: performance.eventLoopUtilization()
      };
      eventLoopDelay.reset();
      eventLoopDelay.enable();
    },
    connection(socket) {
      if (!samples) return;
      const acceptedAt = performance.now();
      firstAcceptedAt ??= acceptedAt;
      sockets.set(socket, acceptedAt);
      record(samples, 'connectionAcceptSpread', acceptedAt - firstAcceptedAt);
    },
    request(req, res, next) {
      const sink = samples;
      if (sink && req.path === redemption) {
        const started = performance.now();
        requests.set(req, started);
        const accepted = sockets.get(req.socket);
        if (accepted !== undefined) record(sink, 'socketToHandler', started - accepted);
        // Echo only the synthetic request identifier and a monotonic duration.
        // These headers exist only in this disposable benchmark middleware.
        const requestId = req.headers['x-attendigo-benchmark-request-id'];
        if (typeof requestId === 'string' && /^\d+:\d+$/.test(requestId)) {
          res.setHeader('X-Attendigo-Benchmark-Request-Id', requestId);
        }
        const end = res.end;
        res.end = function (...args) {
          if (!res.headersSent) res.setHeader('X-Attendigo-Benchmark-Handler-Ms', performance.now() - started);
          return end.apply(this, args);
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
      eventLoopDelay.disable();
      for (const { dispatchMs, socketConnectMs, responseStartMs, responseWaitMs, responseReadMs, reportedHandlerMs, outsideHandlerMs } of results) {
        if (dispatchMs !== undefined) record(snapshot, 'httpDispatch', dispatchMs);
        if (socketConnectMs !== undefined) record(snapshot, 'socketConnect', socketConnectMs);
        if (responseStartMs !== undefined) record(snapshot, 'responseStart', responseStartMs);
        if (responseWaitMs !== undefined) record(snapshot, 'responseWait', responseWaitMs);
        if (responseReadMs !== undefined) record(snapshot, 'responseRead', responseReadMs);
        if (reportedHandlerMs !== undefined) record(snapshot, 'reportedHandler', reportedHandlerMs);
        if (outsideHandlerMs !== undefined) record(snapshot, 'outsideHandler', outsideHandlerMs);
      }
      const timings = Object.fromEntries([...snapshot].map(([name, values]) => [name, {
        count: values.length, ...stats(values)
      }]));
      const cpu = process.cpuUsage(resourceStart.cpu);
      const usage = process.resourceUsage();
      timings.runtime = {
        node: process.version, platform: process.platform, arch: process.arch,
        availableParallelism: availableParallelism(), cpuModels: [...new Set(cpus().map(cpu => cpu.model))],
        elapsedMs: Math.round(performance.now() - resourceStart.time),
        serverCpuUserMs: Math.round(cpu.user / 1000), serverCpuSystemMs: Math.round(cpu.system / 1000),
        voluntaryContextSwitches: usage.voluntaryContextSwitches - resourceStart.usage.voluntaryContextSwitches,
        involuntaryContextSwitches: usage.involuntaryContextSwitches - resourceStart.usage.involuntaryContextSwitches,
        eventLoop: performance.eventLoopUtilization(resourceStart.eventLoop),
        eventLoopDelayP95Ms: Math.round(eventLoopDelay.percentile(95) / 1e6),
        eventLoopDelayMaxMs: Math.round(eventLoopDelay.max / 1e6)
      };
      return timings;
    }
  };
}

module.exports = { createLunchProfile };
