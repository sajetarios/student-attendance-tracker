'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/principal-trusted-campus.js'), 'utf8');
const start = source.indexOf("(()=>{\n const panel=document.getElementById('principalLunchReview')");
assert.ok(start >= 0);
function element(tag = 'div') {
  return { tag, textContent: '', children: [], listeners: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(event, callback) { this.listeners[event] = callback; },
    set innerHTML(_value) { throw Error('Review evidence must use text nodes'); }
  };
}
function text(node) { return [node.textContent, ...node.children.map(text)].filter(Boolean).join('\n'); }
async function review(items) {
  const elements = new Map(['principalLunchReview', 'principalLunchList', 'principalLunchStatus', 'principalLunchRefresh'].map(id => [id, element()]));
  vm.runInNewContext(source.slice(start), {
    document: { getElementById: id => elements.get(id), createElement: element },
    fetch: async () => ({ ok: true, json: async () => ({ items }) }),
    window: {}, Intl, Date
  });
  elements.get('principalLunchRefresh').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  return { content: text(elements.get('principalLunchList')), elements };
}

test('Principal review distinguishes claimed offline capture time from later server receipt and retains review reasons safely', async () => {
  const { content } = await review([{
    teacherName: '<img src=x onerror=alert(1)> Fictional Head', schoolDate: '2026-12-11', slot: 'AM_OUT',
    occurredAt: '2026-12-11T04:04:00Z', deviceCaptureAt: '2026-12-11T04:04:00Z', receivedAt: '2026-12-12T00:15:00Z',
    notes: 'Independent evidence required; location unavailable.'
  }]);
  assert.match(content, /Captured offline:.*Dec 11.*12:04/);
  assert.match(content, /Server received:.*Dec 12.*08:15/);
  assert.match(content, /Independent evidence required; location unavailable/);
  assert.match(content, /<img src=x onerror=alert\(1\)> Fictional Head/);
});

test('Principal labels an online scan separately and never invents a missing timestamp', async () => {
  const { content } = await review([
    { teacherName: 'Fictional Head', schoolDate: '2026-12-11', slot: 'PM_IN', occurredAt: '2026-12-11T05:01:00Z', receivedAt: '2026-12-11T05:01:02Z' },
    { teacherName: 'Missing-time fixture', schoolDate: '2026-12-11', slot: 'AM_OUT', occurredAt: 'bad-date', receivedAt: null }
  ]);
  assert.match(content, /Scan time:.*13:01|Scan time:.*01:01/);
  assert.doesNotMatch(content, /Captured offline:/);
  assert.match(content, /Scan time: Unavailable · Server received: Unavailable/);
  assert.doesNotMatch(content, /Invalid Date|1970/);
});
