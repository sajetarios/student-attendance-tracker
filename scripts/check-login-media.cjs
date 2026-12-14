'use strict';
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const assert = require('node:assert/strict');
const {redirect} = require('../login-media');
async function check(name) {
  const path = '/media/' + name;
  const local = readFileSync(join(__dirname, '..', 'public', path));
  let url;
  redirect({method:'GET', path}, {setHeader(){}, redirect(code, target){url = target;}}, assert.fail);
  assert.equal(url, 'https://media.attendigo.tech' + path);
  const options = {headers:{Origin:'https://attendigo.tech'}, redirect:'error', signal:AbortSignal.timeout(120000)};
  const response = await fetch(url, options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('content-type').split(';')[0], name.endsWith('.mp4') ? 'video/mp4' : 'image/webp');
  assert.ok(local.equals(Buffer.from(await response.arrayBuffer())), 'Public bytes differ for ' + name);
  if (name.endsWith('.mp4')) {
    const sample = await fetch(url, {...options, headers:{...options.headers,Range:'bytes=0-31'}});
    assert.equal(sample.status, 206);
    assert.equal(sample.headers.get('content-range'), 'bytes 0-31/' + local.length);
    assert.ok(local.subarray(0,32).equals(Buffer.from(await sample.arrayBuffer())));
  }
  console.log('Verified', name, local.length);
}
(async () => {
  for (const orientation of ['Portrait', 'Landscape']) {
    await check('Attendigo-4K-' + orientation + '.mp4');
    await check('attendigo-preview-' + orientation.toLowerCase() + '.webp');
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
