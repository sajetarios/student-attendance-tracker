'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('ECR premium UI/UX preserves unified architecture, server-provided weights, and existing contracts', () => {
  const ui = read('public/jhs-ecr-ui.js');
  const portalCss = read('public/jhs-ecr-portal.css');
  const registerCss = read('public/jhs-ecr-register.css');
  const html = read('public/portal.html');

  // 1. Weights always come from server r.weights, never hardcoded in component cards
  assert.match(ui, /r\.weights\[i\]\+'%'/);
  assert.match(ui, /r\.weights\[meta\.weightIndex\]\+'%'/);
  assert.doesNotMatch(ui, /['"](20|50|30|60)%['"]/);

  // 2. Compact academic header replaces oversized dark-green banner & prevents topbar overlap
  assert.doesNotMatch(registerCss, /linear-gradient\(110deg,#103d34/);
  assert.match(portalCss, /--ecr-topbar-clearance:/);
  assert.match(portalCss, /scroll-margin-top:calc\(var\(--ecr-topbar-clearance\)/);
  assert.match(registerCss, /\.ecr-subject::before/);

  // 3. Intelligent collapsible submission readiness with explicit category distinctions
  assert.match(ui, /id='ecr-submission-requirements'/);
  assert.match(ui, /tag:'Enrollment issue'/);
  assert.match(ui, /tag:'Missing assessments'/);
  assert.match(ui, /tag:'Incomplete scores'/);
  assert.match(ui, /tag:'Submission restriction'/);
  assert.match(ui, /aria-expanded/);
  assert.match(ui, /readinessExpanded/);

  // 4. Empty roster is explicitly distinguished from data-unavailable / loading failure
  assert.match(ui, /function renderLoadError\(container,error,retryFn\)/);
  assert.match(ui, /Enrolled learners and saved scores could not be verified\. This does not mean the class roster is empty\./);
  assert.match(ui, /function renderSkeleton\(container\)/);

  // 5. Navigation tabs preserve selected tab across reloads and support keyboard navigation
  assert.match(ui, /rememberedViews/);
  assert.match(ui, /ArrowLeft','ArrowRight','Home','End'/);

  // 6. Live synchronization state & offline safeguards remain accurate
  assert.match(ui, /attendigo-offline-status/);
  assert.match(ui, /ecr-sync-chip/);
  assert.match(ui, /Saved on this device · Waiting to synchronize/);
  assert.match(ui, /Official grade submission requires an online connection and server confirmation/);

  // 7. Grade sheet spreadsheet features sticky learner + sticky term grade & accessible dark mode
  assert.match(registerCss, /\.grade-sheet \.ecr-table-scroll tbody tr:not\(\.ecr-group-row\)>:last-child/);
  assert.match(registerCss, /position:sticky;\s*right:0;/);
  assert.match(registerCss, /html\[data-ui-theme="dark"\],html\[data-theme="dark"\]/);
  assert.match(registerCss, /prefers-reduced-motion:reduce/);

  // 8. Asset versioning stays aligned with network-first service worker
  assert.match(html, /\/jhs-ecr-portal\.css\?v=5/);
  assert.match(ui, /\/jhs-ecr-register\.css\?v=17/);
});
