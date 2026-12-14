'use strict';
// Read-only. No credentials, DNS changes, uploads, or cache purges.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const host = 'attendigo.tech';
const assets = [
  '/assets/admin-campus.webp?v=1',
  '/assets/attendigo-apple-touch-icon.png?v=3',
  '/assets/attendigo-favicon.png?v=3',
  '/assets/attendigo-icon-192.png?v=3',
  '/assets/attendigo-icon-512.png?v=3',
  '/assets/attendigo-icon.png?v=3',
  '/assets/attendigo-logo.png?v=3',
  '/assets/attendigo-official-emblem.svg?v=5',
  '/assets/attendigo-official-lockup.svg?v=5',
  '/assets/attendigo-sidebar-logo.png?v=3',
  '/assets/attendigo-symbol-transparent.svg?v=2',
  '/assets/attendigo-symbol-transparent.svg?v=5',
  '/assets/attendigo-wordmark-on-dark.svg?v=5',
  '/assets/attendigo-wordmark-on-light.svg?v=5',
  '/fonts/InterVariable-Italic.woff2',
  '/fonts/InterVariable.woff2'
];
const protectedPaths = ['/', '/portal-login.html', '/portal.html', '/sw.js', '/health'];
const rules = [
  {
    description: 'AttendiGo - bypass API, pages, health and service worker',
    expression: '(http.host eq "' + host + '" and (starts_with(http.request.uri.path, "/api/") or ends_with(http.request.uri.path, ".html") or http.request.uri.path in {"/" "/api" "/sw.js" "/health"}))',
    action: 'set_cache_settings',
    action_parameters: {cache: false}
  }
];

async function verify(request = fetch) {
  async function get(uri) {
    return request('https://' + host + uri, {
      credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(15000)
    });
  }
  for (const uri of [...protectedPaths, '/api/health']) {
    const response = await get(uri);
    await response.body?.cancel();
    const status = response.headers.get('cf-cache-status');
    assert.ok(['DYNAMIC', 'BYPASS'].includes(status), uri + ' unexpected edge status ' + status);
    assert.ok(!response.headers.has('age'), uri + ' has cache age');
    if (uri === '/sw.js' || uri === '/health' || uri === '/api/health' || uri === '/portal-login.html') {
      assert.equal(response.status, 200, uri);
    }
    if (uri === '/sw.js' || uri === '/portal-login.html') {
      assert.match(response.headers.get('cache-control') || '', /no-store/i, uri);
    }
  }
  for (const uri of assets) {
    const file = uri.split('?')[0];
    const expected = fs.readFileSync(path.join(__dirname, '../public', file));
    let hit = false;
    for (let attempt = 0; attempt < 3 && !hit; attempt++) {
      const response = await get(uri);
      assert.equal(response.status, 200, uri);
      assert.ok(!response.headers.has('set-cookie'), uri);
      assert.match(response.headers.get('cache-control') || '', /\bpublic\b/i, uri);
      assert.equal(response.headers.get('content-type')?.split(';')[0],
        {'.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.webp':'image/webp'}[path.extname(file)], uri);
      assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())), uri + ' content changed');
      hit = response.headers.get('cf-cache-status') === 'HIT';
    }
    assert.ok(hit, uri + ' no confirmed edge hit');
    if (require.main === module) console.log('Verified HIT', uri);
  }
}
module.exports = {rules, assets, verify};
if (require.main === module) {
  if (process.argv[2] === '--verify') {
    verify().then(() => console.log('Public artwork and bypass checks passed')).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else console.log(JSON.stringify(rules, null, 2));
}
