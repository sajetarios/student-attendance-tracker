'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Pool } = require('pg');
const { trackPoolShutdown } = require('./helpers/database-pool');

test('database teardown waits for client disconnects after the pool reports itself ended', async () => {
  const pool = new EventEmitter();
  const first = new EventEmitter();
  const second = new EventEmitter();
  let poolEnded = false;
  let closed = false;
  pool.end = async () => { poolEnded = true; };
  const closePool = trackPoolShutdown(pool);
  pool.emit('connect', first);
  pool.emit('connect', second);
  const shutdown = closePool();
  shutdown.then(() => { closed = true; });
  assert.equal(closePool(), shutdown);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(poolEnded, true);
  assert.equal(closed, false, 'pool.end() completion alone does not make DROP DATABASE safe');
  first.emit('end');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false, 'all underlying sessions must disconnect');
  second.emit('end');
  await shutdown;
  assert.equal(closed, true);
});

test('database teardown preserves pool shutdown errors instead of hiding them', async () => {
  const pool = new EventEmitter();
  const failure = new Error('Synthetic pool close failure');
  pool.end = async () => { throw failure; };
  await assert.rejects(trackPoolShutdown(pool)(), error => error === failure);
});

test('PostgreSQL pool shutdown drains a deliberately delayed socket disconnect', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for shutdown verification'
}, async () => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
  const closePool = trackPoolShutdown(pool);
  const client = await pool.connect();
  const actualEnd = client.end.bind(client);
  let allowDisconnect;
  const disconnectGate = new Promise(resolve => { allowDisconnect = resolve; });
  // Expose the driver's real pool/socket completion gap deterministically.
  client.end = callback => disconnectGate.then(() => actualEnd(callback));
  client.release();
  let allDisconnected = false;
  const shutdown = closePool().then(() => { allDisconnected = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pool.ended, true);
    assert.equal(allDisconnected, false);
    assert.equal((await client.query('SELECT 1 AS still_connected')).rows[0].still_connected, 1);
    allowDisconnect();
    await shutdown;
    assert.equal(allDisconnected, true);
  } finally {
    allowDisconnect();
    await shutdown;
  }
});
