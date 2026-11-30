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
