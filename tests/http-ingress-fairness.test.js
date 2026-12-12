'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { installHttpIngressFairness } = require('../http-ingress-fairness');

function mockSocket() {
  return {
    destroyed: false,
    pauses: 0,
    resumes: 0,
    pause() { this.pauses++; },
    resume() { this.resumes++; }
  };
}

test('new HTTP sockets resume in bounded groups without skipping any socket', { timeout: 10000 }, async () => {
  const server = new EventEmitter();
  assert.equal(installHttpIngressFairness(server, { resumePerTurn: 32 }), server);
  const sockets = Array.from({ length: 130 }, mockSocket);
  sockets.forEach(socket => server.emit('connection', socket));
  assert.equal(sockets.reduce((n, socket) => n + socket.pauses, 0), 130);
  assert.equal(sockets.reduce((n, socket) => n + socket.resumes, 0), 0);
  for (let turn = 1; turn <= 5; turn++) {
    await nextTurn();
    assert.equal(sockets.reduce((n, socket) => n + socket.resumes, 0), Math.min(turn * 32, 130));
  }
  assert.ok(sockets.every(socket => socket.resumes === 1));
  // The same listener remains usable after a drained burst.
  const later = mockSocket();
  server.emit('connection', later);
  await nextTurn();
  assert.equal(later.pauses, 1);
  assert.equal(later.resumes, 1);
});

test('destroyed and overflow sockets do not remain in an ingress queue', { timeout: 10000 }, async () => {
  const server = new EventEmitter();
  installHttpIngressFairness(server, { resumePerTurn: 2, maxPendingSockets: 4 });
  const sockets = Array.from({ length: 7 }, mockSocket);
  sockets.forEach(socket => server.emit('connection', socket));
  assert.ok(sockets.slice(0, 4).every(socket => socket.pauses === 1));
  assert.ok(sockets.slice(4).every(socket => socket.pauses === 0),
    'over-capacity sockets must remain available to the normal HTTP parser');
  sockets[0].destroyed = true;
  await nextTurn();
  await nextTurn();
  assert.equal(sockets[0].resumes, 0);
  assert.ok(sockets.slice(1, 4).every(socket => socket.resumes === 1));
  assert.ok(sockets.slice(4).every(socket => socket.resumes === 0));
});

test('accepted real HTTP connections still complete independently and fully', { timeout: 20000 }, async () => {
  let accepted = 0;
  const server = http.createServer((request, response) => {
    let bytes = 0;
    request.on('data', chunk => { bytes += chunk.length; });
    request.on('end', () => {
      response.writeHead(201, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(JSON.stringify({ bytes }));
    });
  });
  installHttpIngressFairness(server);
  server.on('connection', () => { accepted++; });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', 2048, resolve);
  });
  try {
    const port = server.address().port;
    const requests = Array.from({ length: 128 }, (_, index) => new Promise((resolve, reject) => {
      const payload = JSON.stringify({ record: index });
      const request = http.request({
        hostname: '127.0.0.1', port, method: 'POST', path: '/capture', agent: false,
        headers: { Connection: 'close', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          try {
            assert.equal(response.statusCode, 201);
            assert.equal(JSON.parse(Buffer.concat(chunks).toString()).bytes, Buffer.byteLength(payload));
            resolve();
          } catch (error) { reject(error); }
        });
      });
      request.setTimeout(15000, () => request.destroy(new Error('HTTP ingress stalled')));
      request.once('error', reject);
      request.end(payload);
    }));
    await Promise.all(requests);
    assert.equal(accepted, 128, 'every independent request must use its own accepted TCP socket');
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});
