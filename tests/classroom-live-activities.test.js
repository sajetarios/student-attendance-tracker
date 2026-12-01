'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { activitySettings, safeActivity } = require('../classroom-activity-routes');

const client = { window: {} };
runInNewContext(readFileSync(join(__dirname, '../public/classroom-live-activities.js'), 'utf8'), client);
const { balancedGroups } = client.window.AttendigoClassroomLive;

test('teacher activity settings validate four choices and keep brain-break prompts bounded', () => {
  assert.throws(() => activitySettings('pulse', { prompt: 'Which one?', choices: ['A', 'B', 'C'] }), { status: 400 });
  assert.throws(() => activitySettings('brain', { exercise: 'breathe', seconds: 500 }), { status: 400 });
  assert.equal(activitySettings('brain', { exercise: 'breathe', seconds: 60 }).seconds, 60);
  assert.equal(activitySettings('confidence', {}).choices.length, 3);
});

test('a flash review sends only the current prompt and reveals its answer on command', () => {
  const settings = activitySettings('flash', { items: [
    { mode: 'boolean', prompt: 'The Earth orbits the Sun.', answer: 'True' },
    { mode: 'short', prompt: 'Name the largest ocean.', answer: 'Pacific' }
  ] });
  const row = { activity_id: 'review', kind: 'flash', settings, round: 0, open: true, revealed: false };
  const question = safeActivity(row);
  assert.equal(question.answer, undefined);
  assert.deepEqual(question.choices, ['True', 'False']);
  assert.equal(question.hasNext, false);
  assert.equal(safeActivity(row, { teacher: true }).hasNext, true);
  assert.ok(!JSON.stringify(question).includes('Pacific'));
  assert.equal(safeActivity({ ...row, revealed: true }).answer, 'True');
  assert.equal(safeActivity({ ...row, round: 1 }).choices, undefined);
});

test('balanced groups retain each learner and enforce keep-apart rules', () => {
  const ids = ['ada', 'ben', 'cara', 'dev', 'eli', 'faye', 'gia'];
  const result = balancedGroups(ids, 2, [['ada', 'ben'], ['ada', 'cara'], ['ben', 'not-in-class']]);
  assert.deepEqual(Array.from(result.flat()).sort(), ids);
  assert.deepEqual(Array.from(result, (group) => group.length).sort(), [3, 4]);
  const ada = result.find((group) => group.includes('ada'));
  assert.ok(!ada.includes('ben') && !ada.includes('cara'));
  assert.equal(balancedGroups(ids, 2, [['ada', 'ben'], ['ada', 'cara'], ['ben', 'cara']]), null);
});

test('word cloud accepts configurable response limits and defaults to three', () => {
  for (const responseLimit of [1, 3, 5, 'unlimited']) {
    assert.equal(activitySettings('cloud', { prompt: 'One idea?', responseLimit }).responseLimit, responseLimit);
  }
  assert.equal(activitySettings('cloud', { prompt: 'Your ideas?' }).responseLimit, 3);
  for (const invalid of [0, 2, 6, '3', null, 'infinite', -1]) {
    assert.throws(() => activitySettings('cloud', { prompt: 'Your ideas?', responseLimit: invalid }), { status: 400 });
  }
});

test('student cloud payload exposes response limits and counts without unapproved words', () => {
  const row = {
    activity_id: 'cloud-activity', kind: 'cloud', settings: { prompt: 'Your ideas?', responseLimit: 5 },
    round: 0, open: true, revealed: false
  };
  const student = safeActivity(row, { submitted: true, responseCount: 2 });
  assert.equal(student.responseLimit, 5);
  assert.equal(student.responseCount, 2);
  assert.equal(student.submitted, true);
  assert.equal(student.prompt, 'Your ideas?');
  assert.ok(!JSON.stringify(student).includes('responses'));
  assert.equal(safeActivity({ ...row, settings: { prompt: 'Older activity' } }).responseLimit, 1);
  assert.equal(safeActivity({ ...row, settings: { ...row.settings, responseLimit: 'unlimited' } }).responseLimit, 'unlimited');
  assert.equal(safeActivity({ ...row, kind: 'confidence' }).responseLimit, undefined);
});

test('word cloud client renders a teacher limit selector and student response counter', () => {
  const clientScript = readFileSync(join(__dirname, '../public/classroom-live-activities.js'), 'utf8');
  assert.match(clientScript, /data-cla-field="responseLimit"/);
  assert.match(clientScript, /Up to 3 responses \(recommended\)/);
  assert.match(clientScript, /responseCount/);
  assert.match(clientScript, /remaining/);
  const routes = readFileSync(join(__dirname, '../classroom-activity-routes.js'), 'utf8');
  assert.match(routes, /maxResponses !== 'unlimited'/);
  assert.match(routes, /You already shared that word/);
  assert.match(routes, /Wait two seconds/);
});
