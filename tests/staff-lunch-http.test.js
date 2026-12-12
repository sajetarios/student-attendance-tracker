'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { parseLunchJson } = require('../staff-lunch-http');
const url = '/api/staff-attendance/lunch/redeem';

function run(text, options = {}) {
  const buffer = Buffer.from(text);
  const req = Readable.from(options.split ? [buffer.subarray(0, options.split), buffer.subarray(options.split)] : [buffer]);
  Object.assign(req, { url, method: 'POST', headers: { 'content-type': 'application/json',
    'content-length': String(buffer.length), ...options.headers } }, options.request);
  return new Promise(resolve => parseLunchJson(req, {
    status(status) { this.code = status; return this; },
    json() { resolve(this.code); }
  }, () => resolve(req._body ? req.body : 'fallback')));
}

test('Lunch JSON handles one chunk and split UTF-8 without reading other endpoints', async () => {
  const data = { token: 'abc', location: { name: 'ñ' } };
  const text = JSON.stringify(data);
  assert.deepEqual(await run(text), data);
  assert.deepEqual(await run(text, {split: text.indexOf('ñ') + 1}), data);
  for (const request of [{url: '/api/cloud-sync/receive'}, {method: 'GET'}]) {
    assert.equal(await run(text, {request}), 'fallback');
  }
  for (const headers of [{'content-length': '4097'}, {'content-encoding': 'gzip'},
    {'transfer-encoding':'chunked'}, {'content-type':'text/plain'}]) {
    assert.equal(await run(text, {headers}), 'fallback');
  }
});
test('Lunch JSON fails closed on invalid bodies and mismatched lengths', async () => {
  for (const text of ['null', 'true', '123', '{', '"string"']) assert.equal(await run(text), 400);
  for (const length of ['1','3']) assert.equal(await run('{}',{headers:{'content-length':length}}),400);
});

test('bursts and partial batches retain the individual request context and payload', async () => {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const context = new AsyncLocalStorage();
  const cases = Array.from({length: 301}, (_, id) => context.run(id, () => {
    const data = { id };
    const req = Readable.from([Buffer.from(JSON.stringify(data))]);
    Object.assign(req, {method:'POST', url, headers:{'content-type':'application/json',
      'content-length':String(JSON.stringify(data).length)}});
    return new Promise(resolve => parseLunchJson(req, {}, () => {
      resolve([context.getStore(),req.body.id]);
    }));
  }));
  const results = await Promise.all(cases);
  results.forEach((entry,id) => assert.deepEqual(entry,[id,id]));
});
