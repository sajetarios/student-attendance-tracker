'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(?:js|cjs|mjs|html|json|md|css)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

// SHA-256 hashes of normalized previously-exposed learner identifiers so CI blocks
// re-introduction without storing any real learner name or LRN in source code.
const BLOCKED_TOKEN_HASHES = new Set([
  'b0000433d9d25702c7808b46460b0f7167c93d079eb78f5c790677996420e617', // real-format LRN 1
  '19b53328067e99d999e2d8858d3f23a01cf1c24322d8d0399817021c97d19553'  // real-format LRN 2
]);

test('test fixtures and public assets contain no previously exposed learner LRNs or real-school placeholders', () => {
  const files = [...walk(path.join(ROOT, 'tests')), ...walk(path.join(ROOT, 'public'))];
  const violations = [];
  for (const file of files) {
    if (file === __filename) continue;
    const content = fs.readFileSync(file, 'utf8');
    // Reject previously exposed Davao Oriental school-prefix LRN patterns in fixtures.
    if (/\b12938018\d{4}\b/.test(content) || /\b12945318\d{4}\b/.test(content)) {
      violations.push(`${path.relative(ROOT, file)}: contains real-school-prefix LRN`);
    }
    for (const token of content.match(/\b\d{12}\b/g) || []) {
      const digest = crypto.createHash('sha256').update(token).digest('hex');
      if (BLOCKED_TOKEN_HASHES.has(digest)) {
        violations.push(`${path.relative(ROOT, file)}: matches blocked learner LRN hash`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('public login and portal placeholders use generic school/section examples', () => {
  const loginHtml = fs.readFileSync(path.join(ROOT, 'public/portal-login.html'), 'utf8');
  const portalHtml = fs.readFileSync(path.join(ROOT, 'public/portal.html'), 'utf8');
  assert.doesNotMatch(loginHtml, /placeholder="[^"]*MNCHS/i);
  assert.doesNotMatch(portalHtml, /placeholder="[^"]*SPJ TUVERA/i);
});
