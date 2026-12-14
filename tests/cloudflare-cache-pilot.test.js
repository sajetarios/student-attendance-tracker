'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {assets, rules, verify} = require('../scripts/cloudflare-cache-pilot.cjs');
const read = file => fs.readFileSync(path.join(__dirname, '../public', file));

test('public probe covers only known shell images and fonts', () => {
  assert.equal(new Set(assets.map(uri => uri.split("?")[0])).size, 15);
  for (const uri of assets) {
    assert.match(uri, /^\/(assets\/(attendigo-[a-z0-9-]+\.(png|svg)|admin-campus\.webp)\?v=\d+|fonts\/InterVariable(-Italic)?\.woff2)$/);
    assert.ok(read('sw.js').includes(JSON.stringify(uri)));
  }
  assert.equal(rules[0].action_parameters.cache, false);
  for (const route of ['/api/', '/sw.js', '.html', '/health']) assert.ok(rules[0].expression.includes(route));
});

function simulate(failure) {
  const seen = new Set();
  return async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
    const {origin, pathname, search} = new URL(url);
    assert.equal(origin, 'https://attendigo.tech');
    if (!assets.includes(pathname + search)) {
      if (failure === 'offline') throw new Error('offline');
      return new Response(null, {headers: {
        'cache-control': 'private, no-store',
        'cf-cache-status': pathname === '/api/health' && failure === 'api' ? 'HIT' : 'DYNAMIC'
      }});
    }
    const headers = {
      'content-type': {'.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.webp':'image/webp'}[path.extname(pathname)],
      'cache-control': 'public, max-age=86400',
      'cf-cache-status': seen.has(url) && failure !== 'miss' ? 'HIT' : 'MISS'
    };
    seen.add(url);
    if (failure === 'cookie') headers['set-cookie'] = 'test=1';
    return new Response(failure === 'stale' ? 'old' : read(pathname), {headers});
  };
}
test('a cold miss followed by a verified hit succeeds', () => verify(simulate()));
for (const issue of ['api', 'offline', 'miss', 'stale', 'cookie']) {
  test('rejects ' + issue, () => assert.rejects(verify(simulate(issue))));
}
