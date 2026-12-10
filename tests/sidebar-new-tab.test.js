const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const asset = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');

test('native parent management waits for verified staff identity and makes no parent requests for a teacher', async () => {
  const requests = [];
  const redirects = [];
  const element = {addEventListener() {}, querySelector() { return element; }, querySelectorAll() { return []; }};
  let identify;
  vm.runInNewContext(asset('parent-dashboard.js'), {
    window: {attendigoStaffIdentity: new Promise(resolve => { identify = resolve; })},
    sessionStorage: {getItem: () => null},
    location: {replace: url => redirects.push(url)},
    document: {getElementById: () => element},
    Headers,
    fetch: async (url, options) => {
      requests.push(url);
      assert.equal(options.headers.has('Authorization'), false);
      return {ok: true, json: async () => ({user: {role: 'TEACHER'}})};
    }
  });
  assert.deepEqual(requests, []);
  identify({role:'TEACHER'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(redirects, []);
  assert.deepEqual(requests, []);
});

test('visible staff sidebar destinations have native URLs before module scripts execute', () => {
  const sidebar = asset('portal.html').match(/<nav class="side-nav"[\s\S]*?<\/nav>/)[0];
  const items = sidebar.match(/<(?:a|button)\b[^>]*class="nav-item\b[^>]*>/g);
  assert.ok(items.length > 15);
  for (const item of items) {
    if (item.includes('id="guardianApprovalsNav"') && item.includes('hidden')) continue;
    if (item.includes('id="offlineScanReviewsNav"')) {
      assert.match(item, /href="\/portal\.html\?view=offlineScanReviews"/);
      assert.match(item, /hidden/);
      continue;
    }
    if (item.includes('id="principalSdoRequestsNav"')) {
      assert.match(item, /^<a\b[^>]*href="\/admin-sdo-coordination\.html"[^>]*\bhidden\b/);
      continue;
    }
    assert.match(item, /^<a\b/);
    if (item.includes('id="principalSdoRequestsNav"')) {
      assert.match(item, /href="\/admin-sdo-coordination\.html"/);
      assert.match(item, /\bhidden\b/);
      continue;
    }
    assert.match(item, /href="\/(portal\.html\?view=|sms\.html)/);
  }
});
