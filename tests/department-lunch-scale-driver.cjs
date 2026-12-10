'use strict';

const { performance } = require('node:perf_hooks');

async function call(origin, path, body, token) {
  const start = performance.now();
  const response = await fetch(origin + '/api/staff-attendance/lunch' + path, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  return { status: response.status, body: payload, ms: performance.now() - start };
}

function submit(origin, scans) {
  return Promise.all(scans.map(({ token, challengeId, challengeToken, latitude, longitude }) =>
    call(origin, '/redeem', {
      challengeId, token: challengeToken,
      location: { latitude, longitude, accuracyMeters: 10, capturedAt: Date.now() }
    }, token)));
}

if (require.main === module) {
  process.once('message', async ({ origin, scans }) => {
    try {
      process.send({ results: await submit(origin, scans) }, () => process.disconnect());
    } catch {
      process.send({ error: 'Cold Lunch QR request failed' }, () => process.disconnect());
    }
  });
}

module.exports = { call, submit };
