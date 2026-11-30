'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { schoolApiFixture } = require('./helpers/school-api-fixture');

test('attendance API correctness, concurrency, replay safety, and transactional delivery on PostgreSQL', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for database verification'
}, async t => {
  const f = await schoolApiFixture(t);
  const { pool, sync, event, students, periods, tokens, users, request, faults } = f;
  const statuses = result => {
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.results.map(row => row.status);
  };
  const at = (date, time = '07:35:00') => ({ schoolDate: date, occurredAt: `${date}T${time}+08:00` });
  const accepted = event();

  await t.test('a malformed UUID is rejected without poisoning a valid record in the same batch', async () => {
    const result = await sync([event({ eventId: 'not-a-uuid' }), accepted]);
    assert.deepEqual(statuses(result), ['REJECTED', 'ACCEPTED']);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE school_id=$1', [f.schoolA])).rows[0].n, 1);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id=$1', [accepted.eventId])).rows[0].n, 1);
  });

  await t.test('missing timezone, impossible/mismatched dates, future clocks, and invalid payload shapes do not persist', async () => {
    const future = new Date(Date.now() + 10 * 60 * 1000);
    const futureDate = new Date(future.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const invalid = [
      event({ ...at('2026-01-06'), occurredAt: '2026-01-06T07:35:00' }),
      event({ ...at('2026-01-06'), schoolDate: '2026-01-05' }),
      event({ occurredAt: '2026-02-30T07:35:00+08:00', schoolDate: '2026-02-30' }),
      event({ occurredAt: future.toISOString(), schoolDate: futureDate }),
      event({ ...at('2026-01-06'), attendanceScope: 'SCHOOL', periodId: periods.assigned }),
      event({ ...at('2026-01-06'), attendanceScope: 'CLASS', periodId: 'bad-period' }),
      event({ ...at('2026-01-06'), metadata: { text: 'x'.repeat(8192) } }),
      null, [], 'invalid'
    ];
    assert.deepEqual(statuses(await sync(invalid)), invalid.map(() => 'REJECTED'));
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE school_id=$1', [f.schoolA])).rows[0].n, 1);
    // Manila's date differs from UTC shortly after local midnight.
    const midnight = event({ studentId: students.two, occurredAt: '2026-01-05T16:01:00Z', schoolDate: '2026-01-06' });
    assert.deepEqual(statuses(await sync([midnight])), ['ACCEPTED']);
  });

  await t.test('stable event IDs allow exact retries but reject changed attendance, time, or actor', async () => {
    assert.deepEqual(statuses(await sync([{ ...accepted, eventId: accepted.eventId.toUpperCase() }])), ['ALREADY_SYNCED']);
    assert.deepEqual(statuses(await sync([{ ...accepted, studentId: students.two }])), ['REJECTED']);
    assert.deepEqual(statuses(await sync([{ ...accepted, occurredAt: '2026-01-05T07:35:01+08:00' }])), ['REJECTED']);
    assert.deepEqual(statuses(await sync([accepted], tokens.otherAdmin)), ['REJECTED']);
    assert.deepEqual(statuses(await sync([accepted], tokens.foreignAdmin)), ['REJECTED']);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id=$1', [accepted.eventId])).rows[0].n, 1);
  });

  await t.test('concurrent identical requests create one accepted event and one notification', async () => {
    const punch = event({ studentId: students.two, ...at('2026-01-07') });
    const results = await Promise.all([sync([punch]), sync([punch])]);
    assert.deepEqual(results.flatMap(statuses).sort(), ['ACCEPTED', 'ALREADY_SYNCED']);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM attendance_events WHERE event_id=$1', [punch.eventId])).rows[0].n, 1);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id=$1', [punch.eventId])).rows[0].n, 1);
  });

  await t.test('different IDs for concurrent natural duplicates retain evidence without double counting or texting', async () => {
    const first = event({ studentId: students.three, ...at('2026-01-08') });
    const second = { ...first, eventId: crypto.randomUUID() };
    const results = await Promise.all([sync([first]), sync([second])]);
    assert.deepEqual(results.flatMap(statuses).sort(), ['ACCEPTED', 'DUPLICATE']);
    const stored = await pool.query('SELECT event_id,sync_status,duplicate_of FROM attendance_events WHERE event_id=ANY($1::uuid[])', [[first.eventId, second.eventId]]);
    const original = stored.rows.find(row => row.sync_status === 'ACCEPTED');
    assert.equal(stored.rows.find(row => row.sync_status === 'DUPLICATE').duplicate_of, original.event_id);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id=ANY($1::uuid[])', [[first.eventId, second.eventId]])).rows[0].n, 1);
  });

  await t.test('oppositely ordered concurrent multi-student batches do not deadlock or duplicate accepted counts', async () => {
    const one = event({ studentId: students.one, ...at('2026-01-09') });
    const two = event({ studentId: students.two, ...at('2026-01-09') });
    const result = await Promise.all([
      sync([one, two]),
      sync([{ ...two, eventId: crypto.randomUUID() }, { ...one, eventId: crypto.randomUUID() }])
    ]);
    const all = result.flatMap(statuses);
    assert.equal(all.filter(status => status === 'ACCEPTED').length, 2);
    assert.equal(all.filter(status => status === 'DUPLICATE').length, 2);
  });

  await t.test('school, class, teacher assignment, grade-section, and tenant restrictions are enforced by the API', async () => {
    const classPunch = event({ studentId: students.four, attendanceScope: 'CLASS', periodId: periods.assigned, ...at('2026-01-12') });
    for (const token of [tokens.device, tokens.gate, tokens.unassignedTeacher, tokens.adviserOnly]) {
      assert.deepEqual(statuses(await sync([{ ...classPunch, eventId: crypto.randomUUID() }], token)), ['REJECTED']);
    }
    assert.deepEqual(statuses(await sync([event({ ...at('2026-01-12') })], tokens.teacher)), ['REJECTED']);
    assert.deepEqual(statuses(await sync([{ ...classPunch, studentId: students.otherSection, eventId: crypto.randomUUID() }], tokens.teacher)), ['REJECTED']);
    assert.deepEqual(statuses(await sync([{ ...classPunch, studentId: students.foreign, eventId: crypto.randomUUID() }])), ['REJECTED']);
    assert.deepEqual(statuses(await sync([{ ...classPunch, periodId: periods.foreign, eventId: crypto.randomUUID() }])), ['REJECTED']);
    assert.deepEqual(statuses(await sync([classPunch], tokens.teacher)), ['ACCEPTED']);
    for (const token of [tokens.department, tokens.parent]) assert.equal((await sync([event({ ...at('2026-01-12') })], token)).status, 403);
    const devicePunch = event({ studentId: students.five, ...at('2026-01-12'), deviceId: 'client-cannot-override-device' });
    assert.deepEqual(statuses(await sync([devicePunch], tokens.device)), ['ACCEPTED']);
    assert.equal((await pool.query('SELECT device_id FROM attendance_events WHERE event_id=$1', [devicePunch.eventId])).rows[0].device_id, f.device);
  });

  await t.test('gate recording requires both a registered photo and explicit photo-match confirmation', async () => {
    assert.deepEqual(statuses(await sync([event({ studentId: students.noPhoto, ...at('2026-01-13') })], tokens.gate)), ['REJECTED']);
    assert.deepEqual(statuses(await sync([event({ studentId: students.four, ...at('2026-01-13'), metadata: { photoVerified: false } })], tokens.gate)), ['REJECTED']);
    assert.deepEqual(statuses(await sync([event({ studentId: students.four, ...at('2026-01-13') })], tokens.gate)), ['ACCEPTED']);
  });

  await t.test('time-out requires an earlier accepted time-in in the same scope and school date', async () => {
    const before = event({ studentId: students.five, eventType: 'TIME_OUT', ...at('2026-01-14', '08:00:00') });
    const timeIn = event({ studentId: students.five, ...at('2026-01-14') });
    const equalOut = event({ studentId: students.five, eventType: 'TIME_OUT', ...at('2026-01-14') });
    const reversedOut = event({ studentId: students.five, eventType: 'TIME_OUT', ...at('2026-01-14', '07:34:59') });
    const correctOut = event({ studentId: students.five, eventType: 'TIME_OUT', ...at('2026-01-14', '08:00:00') });
    assert.deepEqual(statuses(await sync([before, timeIn, equalOut, reversedOut, correctOut])), ['REJECTED', 'ACCEPTED', 'REJECTED', 'REJECTED', 'ACCEPTED']);
    assert.deepEqual(statuses(await sync([event({ studentId: students.five, attendanceScope: 'CLASS', periodId: periods.assigned, eventType: 'TIME_OUT', ...at('2026-01-14', '08:00:00') })])), ['REJECTED']);
  });

  await t.test('lateness honors seconds at the exact school and class grace boundaries', async () => {
    for (const scope of ['SCHOOL', 'CLASS']) {
      const punches = [
        event({ studentId: students.one, attendanceScope: scope, periodId: scope === 'CLASS' ? periods.assigned : null, ...at('2026-01-15', '07:35:00') }),
        event({ studentId: students.two, attendanceScope: scope, periodId: scope === 'CLASS' ? periods.assigned : null, ...at('2026-01-15', '07:35:01') })
      ];
      const result = await sync(punches);
      assert.deepEqual(statuses(result), ['ACCEPTED', 'ACCEPTED']);
      assert.deepEqual(result.body.results.map(row => row.late), [false, true]);
    }
  });

  await t.test('notification insertion failure rolls back attendance and a retry can safely succeed', async () => {
    const punch = event({ studentId: students.six, ...at('2026-01-16') });
    faults.outbox = true;
    try {
      assert.equal((await sync([punch])).status, 500);
    } finally { faults.outbox = false; }
    assert.equal((await pool.query('SELECT 1 FROM attendance_events WHERE event_id=$1', [punch.eventId])).rowCount, 0);
    assert.deepEqual(statuses(await sync([punch])), ['ACCEPTED']);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sms_outbox WHERE event_id=$1', [punch.eventId])).rows[0].n, 1);
  });

  await t.test('teacher gate events preserve stable retry IDs, actor checks, ordering, and audit atomicity', async () => {
    const gate = (body, token = tokens.gate) => request('/api/gate/teacher-events', { method: 'POST', token, body });
    const punch = { eventId: crypto.randomUUID(), teacherUserId: users.teacher, eventType: 'TIME_IN', ...at('2026-01-19'), photoVerified: true };
    assert.equal((await gate(punch, tokens.admin)).status, 403);
    assert.equal((await gate({ ...punch, eventId: 'invalid' })).status, 400);
    assert.equal((await gate({ ...punch, eventId: crypto.randomUUID(), eventType: 'TIME_OUT' })).status, 409);
    faults.audit = true;
    try { assert.equal((await gate(punch)).status, 500); } finally { faults.audit = false; }
    assert.equal((await pool.query('SELECT 1 FROM teacher_gate_events WHERE event_id=$1', [punch.eventId])).rowCount, 0);
    assert.equal((await gate(punch)).status, 201);
    const retry = await gate(punch);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.status, 'ALREADY_SYNCED');
    assert.equal((await gate(punch, tokens.otherGate)).status, 409);
    assert.equal((await gate({ ...punch, occurredAt: '2026-01-19T07:35:01+08:00' })).status, 409);
    assert.equal((await gate({ ...punch, eventId: crypto.randomUUID() })).status, 409);
    assert.equal((await gate({ ...punch, eventId: crypto.randomUUID(), eventType: 'TIME_OUT', occurredAt: '2026-01-19T08:00:00+08:00' })).status, 201);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE school_id=$1 AND action='GATE_KEEPER_RECORD_TEACHER_ATTENDANCE' AND entity_id=$2", [f.schoolA, punch.eventId])).rows[0].n, 1);
    const concurrent = { ...punch, eventId: crypto.randomUUID(), ...at('2026-01-20') };
    const both = await Promise.all([gate(concurrent), gate({ ...concurrent, eventId: concurrent.eventId.toUpperCase(), teacherUserId: concurrent.teacherUserId.toUpperCase() })]);
    assert.deepEqual(both.map(r => r.status).sort(), [200, 201]);
  });
});
