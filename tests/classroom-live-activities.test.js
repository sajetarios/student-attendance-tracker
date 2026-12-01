'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { activitySettings, safeActivity, teacherActivityView, registerClassroomActivityRoutes } = require('../classroom-activity-routes');

const client = { URLSearchParams, window: { matchMedia: () => ({ matches: false }) } };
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

test('new Word Clouds require review by default; live display is an explicit choice', () => {
  assert.equal(activitySettings('cloud', { prompt: 'Your ideas' }).displayMode, 'review');
  assert.equal(activitySettings('cloud', { prompt: 'Your ideas', displayMode: 'live' }).displayMode, 'live');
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

for (const kind of ['cloud', 'parking']) {
  test(kind + ': classroom payload contains approved text and a pending count, never pending text', () => {
    const row = { activity_id: 'activity', kind, settings: { prompt: 'Share an idea', displayMode: 'review' }, round: 0, open: true };
    const responses = [
      { activity_id: 'activity', round: 0, response_id: 'one', answer: 'Learning', approved: true },
      { activity_id: 'activity', round: 0, response_id: 'two', answer: 'PRIVATE_PENDING_TEXT', approved: false },
      { activity_id: 'other', round: 0, response_id: 'three', answer: 'OTHER_CLASS_TEXT', approved: false }
    ];
    const normal = teacherActivityView(row, responses, '');
    assert.equal(normal.pendingCount, 1);
    assert.equal(normal.total, 2);
    assert.match(JSON.stringify(normal), /Learning/);
    assert.doesNotMatch(JSON.stringify(normal), /PRIVATE_PENDING_TEXT|OTHER_CLASS_TEXT/);
    assert.doesNotMatch(JSON.stringify(teacherActivityView(row, responses, 'different')), /PRIVATE_PENDING_TEXT/);
    const privateView = teacherActivityView(row, responses, 'activity');
    assert.match(JSON.stringify(privateView), /PRIVATE_PENDING_TEXT/);
    assert.doesNotMatch(JSON.stringify(privateView), /OTHER_CLASS_TEXT/);
  });

  test(kind + ': opening review is blocked in Classroom View and pending text stays out of projection', async () => {
    const activity = { kind, id: 'activity', prompt: 'Share an idea', round: 0, open: true,
      revealed: false, displayMode: 'review', total: 2, pendingCount: 1,
      responses: [{ id: 'one', answer: 'Learning', approved: true }, { id: 'two', answer: 'PRIVATE_PENDING_TEXT', approved: false }] };
    const { teacher, host } = projectedTeacher(activity);
    const output = teacher.markup(kind, true);
    assert.match(output, /Learning/);
    assert.match(output, /1 awaiting review/);
    assert.doesNotMatch(output, /PRIVATE_PENDING_TEXT|cla-review-open|cla-approve|cla-hide/);
    await teacher.act('review-open', { kind });
    assert.equal(teacher.reviewOpen, false);
    assert.equal(host.renderCalls, 0);
    assert.doesNotMatch(teacher.markup(kind, true), /PRIVATE_PENDING_TEXT|cla-review-open/);
    assert.doesNotMatch(teacher.markup(kind, false), /PRIVATE_PENDING_TEXT/);
  });

  test(kind + ': teacher can open private review on another device, and closing it discards private text', async () => {
    const activity = { kind, id: 'activity', prompt: 'Share an idea', round: 0, open: true,
      displayMode: 'review', total: 2, pendingCount: 1,
      responses: [{ id: 'one', answer: 'Learning', approved: true }] };
    const pending = { id: 'two', answer: 'PRIVATE_PENDING_TEXT', approved: false };
    const { teacher, host } = projectedTeacher(activity);
    host.presentationTool = null;
    host.visible = true;
    const paths = [];
    teacher.api = async path => {
      paths.push(path);
      return { activities: [{ ...activity, responses: path.includes('reviewActivity=activity') ? [...activity.responses, pending] : activity.responses }] };
    };
    assert.doesNotMatch(teacher.markup(kind), /PRIVATE_PENDING_TEXT/);
    assert.match(teacher.markup(kind), /Open private review/);
    await teacher.act('review-open', { kind });
    assert.ok(paths.some(path => path.includes('reviewActivity=activity')));
    assert.match(teacher.markup(kind), /PRIVATE_PENDING_TEXT/);
    assert.match(teacher.markup(kind), /Approve &amp; publish/);
    assert.doesNotMatch(JSON.stringify(teacher.activities), /PRIVATE_PENDING_TEXT/);
    host.presentationTool = kind;
    assert.doesNotMatch(teacher.markup(kind, true), /PRIVATE_PENDING_TEXT/);
    assert.equal(teacher.privateResponses, null);
    assert.equal(teacher.reviewOpen, false);
    host.presentationTool = null;
    assert.doesNotMatch(teacher.markup(kind), /PRIVATE_PENDING_TEXT/);
  });
}

test('an in-flight private queue is ignored when presentation starts', async () => {
  const activity = { kind: 'cloud', id: 'activity', prompt: 'Share an idea', round: 0, open: true,
    displayMode: 'review', total: 1, pendingCount: 1, responses: [] };
  const { teacher, host } = projectedTeacher(activity);
  host.presentationTool = null;
  host.visible = true;
  let resolve;
  teacher.api = () => new Promise(r => { resolve = r; });
  const request = teacher.act('review-open', { kind: 'cloud' });
  host.presentationTool = 'cloud';
  teacher.resetPrivateReview();
  resolve({ activities: [{ ...activity, responses: [{ id: 'two', answer: 'PRIVATE_PENDING_TEXT', approved: false }] }] });
  await request;
  assert.equal(teacher.privateResponses, null);
  assert.doesNotMatch(teacher.markup('cloud', true), /PRIVATE_PENDING_TEXT/);
  assert.doesNotMatch(JSON.stringify(teacher.activities), /PRIVATE_PENDING_TEXT/);
});

test('projector can pause live Word Cloud but cannot enable unreviewed display', async () => {
  const activity = { kind: 'cloud', id: 'activity', prompt: 'Share an idea', round: 0, open: true,
    displayMode: 'live', total: 0, pendingCount: 0, responses: [] };
  const { teacher } = projectedTeacher(activity);
  assert.match(teacher.markup('cloud', true), /Pause auto-display/);
  teacher.activities[0].displayMode = 'review';
  assert.doesNotMatch(teacher.markup('cloud', true), /Enable unreviewed|Auto-display new words/);
  teacher.api = () => { throw Error('Unsafe mode request must not be made from projection'); };
  await teacher.act('display-mode', { kind: 'cloud', mode: 'live' });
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

test('private teacher approval becomes visible to a separate projector on its next refresh', async () => {
  const row = { activity_id: 'activity', kind: 'cloud', settings: { prompt: 'Ideas', displayMode: 'review' }, round: 0, open: true };
  const responses = [{ activity_id: 'activity', round: 0, response_id: 'one', answer: 'Approved from phone', approved: false }];
  const initial = teacherActivityView(row, responses, '');
  const projector = projectedTeacher(initial);
  const phone = projectedTeacher(initial);
  phone.host.presentationTool = null;
  phone.host.visible = projector.host.visible = true;
  phone.host.captureFocus = () => null;
  phone.host.restoreFocus = () => {};
  const api = async (path, options) => {
    if (options?.method === 'POST') {
      const payload = JSON.parse(options.body);
      assert.equal(payload.action, 'approve');
      assert.equal(payload.responseId, 'one');
      responses[0].approved = true;
      return {};
    }
    return { activities: [teacherActivityView(row, responses, path.includes('reviewActivity=activity') ? 'activity' : '')] };
  };
  phone.teacher.api = projector.teacher.api = api;
  assert.doesNotMatch(projector.teacher.markup('cloud', true), /Approved from phone/);
  await phone.teacher.act('review-open', { kind: 'cloud' });
  assert.match(phone.teacher.markup('cloud'), /Approved from phone/);
  await phone.teacher.act('approve', { kind: 'cloud', response: 'one' });
  assert.equal(phone.teacher.error, '');
  await projector.teacher.refresh('activities');
  assert.match(projector.teacher.markup('cloud', true), /Approved from phone/);
  assert.match(projector.teacher.markup('cloud', true), /0 awaiting review/);
});


test('only closed activities without responses in any round can be deleted', () => {
  const row = { activity_id: 'activity', kind: 'flash', settings: { items: [
    { mode: 'boolean', prompt: 'First?', answer: 'True' }, { mode: 'boolean', prompt: 'Second?', answer: 'False' }
  ] }, round: 1, open: false, revealed: true };
  assert.equal(teacherActivityView(row, []).canDelete, true);
  assert.equal(teacherActivityView({ ...row, open: true }, []).canDelete, false);
  const earlier = { activity_id: 'activity', round: 0, answer: '0', approved: true };
  const prior = teacherActivityView(row, [earlier]);
  assert.equal(prior.total, 0);
  assert.equal(prior.canDelete, false);
  assert.equal(teacherActivityView(row, [{ ...earlier, activity_id: 'other' }]).canDelete, true);
});

test('delete activity is teacher-only in the editor and requires confirmation for the exact card', async () => {
  const row = { activity_id: 'poll', kind: 'pulse', settings: { prompt: 'Which one?', choices: ['A','B','C','D'] },
    round: 0, open: false, revealed: true };
  const activity = teacherActivityView(row, []);
  const { teacher, host } = projectedTeacher(activity);
  assert.doesNotMatch(teacher.markup('pulse', true), /cla-delete/);
  host.presentationTool = '';
  assert.match(teacher.markup('pulse'), /data-action="cla-delete"[^>]+data-activity-id="poll"/);
  teacher.activities = [{ ...activity, canDelete: false }];
  assert.doesNotMatch(teacher.markup('pulse'), /cla-delete/);
  teacher.activities = [activity];
  let confirmed = 0, posted = 0;
  const oldDialog = client.window.AppDialog;
  client.window.AppDialog = { confirm: async (message, options) => {
    confirmed++;
    assert.match(message, /cannot be undone/);
    assert.equal(options.variant, 'danger');
    assert.equal(options.confirmText, 'Delete activity');
    return false;
  } };
  teacher.api = async () => { posted++; return { activities: [] }; };
  try {
    await teacher.act('delete', { kind: 'pulse', activityId: 'different-poll' });
    assert.equal(confirmed, 0);
    await teacher.act('delete', { kind: 'pulse', activityId: 'poll' });
    assert.equal(confirmed, 1);
    assert.equal(posted, 0);
    host.presentationTool = 'pulse';
    await teacher.act('delete', { kind: 'pulse', activityId: 'poll' });
    assert.equal(confirmed, 1);
    host.presentationTool = '';
    client.window.AppDialog = { confirm: async () => true };
    host.captureFocus = () => null;
    host.restoreFocus = () => {};
    teacher.api = async (path, options) => {
      if (options) {
        posted++;
        assert.match(path, /activities\/poll\/action$/);
        assert.equal(JSON.parse(options.body).action, 'delete');
        return { saved: true, deleted: true };
      }
      return { activities: [] };
    };
    await teacher.act('delete', { kind: 'pulse', activityId: 'poll' });
    assert.equal(posted, 1);
    assert.equal(teacher.current('pulse'), undefined);
  } finally { client.window.AppDialog = oldDialog; }
});

test('delete route locks the owned activity, rechecks the class and refuses live or answered activities', async () => {
  const activityId = '00000000-0000-4000-8000-000000000001';
  async function attempt({ open = false, removed = 1, owned = true, assigned = true } = {}) {
    let actionHandler, deleteQueries = 0, released = false;
    const calls = [];
    const app = { get() {}, post(path, ...handlers) {
      if (path.endsWith('/activities/:id/action')) actionHandler = handlers.at(-1);
    } };
    const db = { async query(sql, params) {
      calls.push(sql);
      if (sql.includes('FOR UPDATE')) {
        assert.deepEqual(params, ['school', 'teacher', activityId]);
        return { rows: owned ? [{ open, round: 0, grade_key: '7', section_key: 'a' }] : [] };
      }
      if (sql.includes('SELECT 1 FROM students')) return { rowCount: assigned ? 1 : 0 };
      if (sql.includes('DELETE FROM classroom_activities')) {
        deleteQueries++;
        assert.match(sql, /NOT EXISTS \(SELECT 1 FROM classroom_activity_responses/);
        assert.match(sql, /a.school_id=\$2 AND a.teacher_user_id=\$3/);
        assert.match(sql, /NOT \(a.closed_at IS NULL AND a.ends_at > now\(\)\)/);
        assert.deepEqual(params, [activityId, 'school', 'teacher']);
        return { rowCount: removed };
      }
      return {};
    }, release() { released = true; } };
    registerClassroomActivityRoutes(app, { connect: async () => db }, {
      authenticateSchoolClient() {}, requireSchoolRoles: () => () => {}, teacherStudentScope: 'TRUE'
    });
    const response = { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await actionHandler({ auth: { schoolId: 'school', userId: 'teacher' }, params: { id: activityId },
      body: { action: 'delete', round: 0 } }, response);
    assert.equal(released, true);
    return { response, deleteQueries, calls };
  }
  const empty = await attempt();
  assert.equal(empty.response.body.deleted, true);
  assert.equal(empty.deleteQueries, 1);
  assert.ok(empty.calls.includes('COMMIT'));
  for (const [options, status, deleteQueries] of [
    [{ open: true }, 409, 0], [{ removed: 0 }, 409, 1], [{ owned: false }, 404, 0], [{ assigned: false }, 403, 0]
  ]) {
    const result = await attempt(options);
    assert.equal(result.response.statusCode, status);
    assert.equal(result.deleteQueries, deleteQueries);
    assert.ok(result.calls.includes('ROLLBACK'));
  }
});


test('deletion confirmation is single-flight and cannot delete a replacement activity after switching class', async () => {
  const row = { activity_id: 'poll', kind: 'pulse', settings: { prompt: 'Which one?', choices: ['A','B','C','D'] },
    round: 0, open: false, revealed: true };
  const { teacher, host } = projectedTeacher(teacherActivityView(row, []));
  host.presentationTool = '';
  let finish, calls = 0, writes = 0;
  const oldDialog = client.window.AppDialog;
  client.window.AppDialog = { confirm: () => { calls++; return new Promise(resolve => { finish = resolve; }); } };
  teacher.api = async () => { writes++; return {}; };
  try {
    const pending = teacher.act('delete', { kind: 'pulse', activityId: 'poll' });
    await teacher.act('delete', { kind: 'pulse', activityId: 'poll' });
    assert.equal(calls, 1);
    teacher.classKey = JSON.stringify(['8', 'different']);
    teacher.activities = [teacherActivityView({ ...row, activity_id: 'replacement' }, [])];
    finish(true);
    await pending;
    assert.equal(writes, 0);
    assert.equal(teacher.waiting, false);
  } finally { client.window.AppDialog = oldDialog; }
});
