'use strict';

const { performance } = require('node:perf_hooks');
const { Agent, request } = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const api = '/api/staff-attendance/lunch';
const timestamp = () => performance.timeOrigin + performance.now();
const profile = process.env.ATTENDIGO_LUNCH_PROFILE === '1';

async function call(origin, path, body, token) {
  const start = timestamp();
  const response = await fetch(origin + api + path, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  return { status: response.status, body: payload, startedAt: start, ms: timestamp() - start };
}

function redemptionBody({ challengeId, challengeToken, latitude, longitude }) {
  return {
    challengeId, token: challengeToken,
    location: { latitude, longitude, accuracyMeters: 10, capturedAt: Date.now() }
  };
}

function submit(origin, scans) {
  return Promise.all(scans.map(scan => call(origin, '/redeem', redemptionBody(scan), scan.token)));
}

function prepareHttpBurst(origin, scans) {
  const agent = new Agent({ keepAlive: false });
  const { hostname, port } = new URL(origin);
  const prepared = scans.map((scan, index) => {
    const payload = Buffer.from(JSON.stringify(redemptionBody(scan)));
    const benchmarkRequestId = process.pid + ':' + index;
    return { payload, benchmarkRequestId, options: {
      hostname, port, path: api + '/redeem', method: 'POST', agent, timeout: 30000,
      headers: {
        Connection: 'close', Authorization: 'Bearer ' + scan.token,
        'Content-Type': 'application/json', 'Content-Length': payload.length,
        ...(profile ? { 'X-Attendigo-Benchmark-Request-Id': benchmarkRequestId } : {})
      }
    } };
  });
  function post({ options, payload, benchmarkRequestId }) {
    const started = performance.now();
    const startedAt = performance.timeOrigin + started;
    let dispatchMs, socketConnectMs;
    return new Promise((resolve, reject) => {
      const req = request(options, response => {
        const responseStartMs = profile ? performance.now() - started : undefined;
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks));
            const ms = performance.now() - started;
            let phases;
            if (profile) {
              const reportedHandlerMs = Number(response.headers['x-attendigo-benchmark-handler-ms']);
              if (response.headers['x-attendigo-benchmark-request-id'] !== benchmarkRequestId ||
                  !Number.isFinite(reportedHandlerMs) || reportedHandlerMs < 0) {
                throw new Error('Benchmark response is missing its matching server timing');
              }
              // Both durations use their own process's monotonic clock. No
              // subtraction of client and server wall-clock timestamps.
              phases = { benchmarkRequestId, reportedHandlerMs, outsideHandlerMs: ms - reportedHandlerMs,
                responseWaitMs: responseStartMs - dispatchMs, responseReadMs: ms - responseStartMs };
            }
            resolve({ status: response.statusCode, body, startedAt, ms,
              dispatchMs, socketConnectMs, responseStartMs, ...phases });
          } catch (error) { reject(error); }
        });
      });
      req.once('error', reject);
      req.once('timeout', () => req.destroy(new Error('Cold request timed out')));
      if (profile) {
        req.once('finish', () => { dispatchMs = performance.now() - started; });
        req.once('socket', socket => socket.once('connect', () => { socketConnectMs = performance.now() - started; }));
      }
      req.end(payload);
    });
  }
  return async () => {
    try {
      return await Promise.all(prepared.map(post));
    } finally {
      agent.destroy();
    }
  };
}

if (require.main === module) {
  process.once('message', async ({ origin, scans, http }) => {
    let outcome;
    try {
      const run = http ? prepareHttpBurst(origin, scans) : () => submit(origin, scans);
      const start = once(process, 'message');
      process.send({ ready: true });
      const [{ startAt }] = await start;
      await delay(Math.max(0, startAt - Date.now()));
      outcome = { results: await run() };
    } catch {
      outcome = { error: 'Cold Lunch QR request failed' };
    }
    // With a large IPC message, the parent's exit event can arrive before it
    // has read the result. Keep the child alive until receipt is acknowledged.
    try {
      if (!process.connected) return;
      const received = Promise.race([once(process, 'message'), once(process, 'disconnect')]);
      process.send(outcome);
      await received;
    } finally {
      if (process.connected) process.disconnect();
    }
  });
}

module.exports = { call, submit };
