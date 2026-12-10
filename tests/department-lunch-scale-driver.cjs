'use strict';

const { performance } = require('node:perf_hooks');
const { Agent, request } = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const api = '/api/staff-attendance/lunch';
const timestamp = () => performance.timeOrigin + performance.now();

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

function submit(origin, scans, send = call) {
  return Promise.all(scans.map(({ token, challengeId, challengeToken, latitude, longitude }) =>
    send(origin, '/redeem', {
      challengeId, token: challengeToken,
      location: { latitude, longitude, accuracyMeters: 10, capturedAt: Date.now() }
    }, token)));
}

async function submitHttp(origin, scans) {
  const agent = new Agent({ keepAlive: false });
  function post(base, path, body, credential) {
    const startedAt = timestamp();
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = request(base + api + path, {
        method: 'POST', agent, timeout: 30000,
        headers: {
          Connection: 'close', Authorization: 'Bearer ' + credential,
          'Content-Type': 'application/json', 'Content-Length': payload.length
        }
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks));
            resolve({ status: response.statusCode, body, startedAt, ms: timestamp() - startedAt });
          } catch (error) { reject(error); }
        });
      });
      req.once('error', reject);
      req.once('timeout', () => req.destroy(new Error('Cold request timed out')));
      req.end(payload);
    });
  }
  try {
    return await submit(origin, scans, post);
  } finally {
    agent.destroy();
  }
}

if (require.main === module) {
  process.once('message', async ({ origin, scans, http }) => {
    try {
      const start = once(process, 'message');
      process.send({ ready: true });
      const [{ startAt }] = await start;
      await delay(Math.max(0, startAt - Date.now()));
      const results = await (http ? submitHttp : submit)(origin, scans);
      process.send({ results }, () => process.disconnect());
    } catch {
      process.send({ error: 'Cold Lunch QR request failed' }, () => process.disconnect());
    }
  });
}

module.exports = { call, submit };
