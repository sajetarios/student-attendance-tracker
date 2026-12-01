'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { activitySettings, safeActivity } = require('../classroom-activity-routes');

const client = { window: {} };
runInNewContext(readFileSync(join(__dirname, '../public/classroom-live-activities.js'), 'utf8'), client);
const { balancedGroups, TeacherActivities } = client.window.AttendigoClassroomLive;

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

function projectedTeacher(activity) {
  const host = { state: { view: activity.kind, offline: false }, presentationTool: activity.kind,
    renderCalls: 0, render() { this.renderCalls += 1; } };
  const teacher = new TeacherActivities(host, async () => ({}));
  teacher.classKey = JSON.stringify(['7', 'sampaguita']);
  teacher.activities = [activity];
  return { teacher, host };
}

test('new Word Clouds show live by default while older ones retain moderation', () => {
  assert.equal(activitySettings('cloud', { prompt: 'Your ideas' }).displayMode, 'live');
  assert.equal(activitySettings('cloud', { prompt: 'Your ideas', displayMode: 'review' }).displayMode, 'review');
  assert.throws(() => activitySettings('cloud', { prompt: 'Your ideas', displayMode: 'unsafe' }), { status: 400 });
  const row = { kind: 'cloud', activity_id: 'cloud-1', settings: { prompt: 'Your ideas', responseLimit: 3 },
    round: 0, open: true, revealed: false };
  assert.equal(safeActivity(row, { teacher: true }).displayMode, 'review');
  assert.equal(safeActivity({ ...row, settings: { ...row.settings, displayMode: 'live' } }, { teacher: true }).displayMode, 'live');
  assert.equal(safeActivity(row).displayMode, undefined);
});

test('new polls show live results by default; teachers can keep them hidden', () => {
  assert.equal(activitySettings('pulse', { prompt: 'Which?', choices: ['One','Two','Three','Four'] }).liveResults, true);
  assert.equal(activitySettings('confidence', {}).liveResults, true);
  assert.equal(activitySettings('confidence', { liveResults: false }).liveResults, false);
  assert.throws(() => activitySettings('confidence', { liveResults: 'false' }), { status: 400 });
  const row = { kind: 'confidence', activity_id: 'poll-1', settings: { prompt: 'How confident?', choices: ['1','2','3'] },
    round: 0, open: true, revealed: false };
  assert.equal(safeActivity(row, { teacher: true }).liveResults, false);
  assert.equal(safeActivity({ ...row, settings: { ...row.settings, liveResults: true } }, { teacher: true }).liveResults, true);
  assert.equal(safeActivity(row).liveResults, undefined);
});

test('Classroom View shows live poll charts without ending voting', () => {
  const activity = { kind: 'pulse', id: 'poll', prompt: 'Pick your answer', round: 0,
    open: true, revealed: false, liveResults: true, total: 4,
    choices: ['A option','B option','C option','D option'], counts: [2,1,1,0] };
  const { teacher } = projectedTeacher(activity);
  let output = teacher.markup('pulse', true);
  assert.match(output, /Live results/);
  assert.match(output, /<progress /);
  assert.match(output, /Hide live results/);
  teacher.activities[0].counts = [3,1,1,0];
  output = teacher.markup('pulse', true);
  assert.match(output, /<strong>3<\/strong>/);
  teacher.activities[0].liveResults = false;
  output = teacher.markup('pulse', true);
  assert.doesNotMatch(output, /<progress /);
  assert.match(output, /Show live results/);
});

test('Classroom View hides unpublished words until teacher explicitly opens moderation', async () => {
  const activity = { kind: 'cloud', id: 'cloud', prompt: 'Share an idea', round: 0,
    open: true, revealed: false, displayMode: 'live', total: 2,
    responses: [{ id: 'one', answer: 'Learning', approved: true },
      { id: 'two', answer: 'Not yet approved', approved: false }] };
  const { teacher, host } = projectedTeacher(activity);
  let output = teacher.markup('cloud', true);
  assert.match(output, /Learning/);
  assert.doesNotMatch(output, /Not yet approved/);
  assert.match(output, /Pause auto-display/);
  assert.match(output, /Review submissions \(1\)/);
  await teacher.act('review-open', { kind: 'cloud' });
  assert.ok(host.renderCalls > 0);
  output = teacher.markup('cloud', true);
  assert.match(output, /Not yet approved/);
  assert.match(output, /Visible to everyone watching this screen/);
  assert.match(output, /data-action="cla-approve"/);
  await teacher.act('review-close', { kind: 'cloud' });
  assert.doesNotMatch(teacher.markup('cloud', true), /Not yet approved/);
});

test('Live results submit approval is server-controlled and polling refreshes the projected view', () => {
  const routes = readFileSync(join(__dirname, '../classroom-activity-routes.js'), 'utf8');
  const clientScript = readFileSync(join(__dirname, '../public/classroom-live-activities.js'), 'utf8');
  assert.match(routes, /row\.settings\.displayMode === 'live'/);
  assert.match(routes, /action === 'display-mode'/);
  assert.match(routes, /action === 'results-mode'/);
  assert.match(clientScript, /this\.nextActivityRefresh = Date\.now\(\) \+ 2000/);
  assert.match(clientScript, /this\.host\.render\(\)/);
});
