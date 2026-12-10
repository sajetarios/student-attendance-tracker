'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const { createAsyncApp } = require('../async-app');
const { validateAttendanceEvent, isLateForPeriod, isValidSchoolDate, sameEvent } = require('../attendance-domain');
const { datesFor } = require('../calendar-routes');

test('attendance dates reject invalid days and ambiguous timestamps, and respect Manila midnight', () => {
  const event = { eventId: randomUUID(), studentId: 'TEST', attendanceScope: 'SCHOOL', eventType: 'TIME_IN', occurredAt: '2026-01-01T16:00:00.000Z', schoolDate: '2026-01-02' };
  assert.equal(validateAttendanceEvent(event, Date.parse('2026-01-02T00:00:00Z')), null);
  assert.match(validateAttendanceEvent({ ...event, schoolDate: '2026-01-01' }), /Asia\/Manila/);
  assert.match(validateAttendanceEvent({ ...event, occurredAt: '2026-01-02T00:00:00' }), /timezone/);
  assert.match(validateAttendanceEvent({ ...event, eventId: 'broken' }), /Invalid/);
  assert.equal(isValidSchoolDate('2024-02-29'), true);
  assert.equal(isValidSchoolDate('2026-02-29'), false);
  assert.equal(isValidSchoolDate('0000-01-01'), false);
  assert.match(validateAttendanceEvent(event, Date.parse('2025-01-01')), /future/);
});

test('lateness respects seconds at the configured grace boundary', () => {
  const period = { start_time: '07:00:00', grace_minutes: 5 };
  assert.equal(isLateForPeriod('2026-01-01T23:05:00Z', period), false);
  assert.equal(isLateForPeriod('2026-01-01T23:05:01Z', period), true);
  assert.equal(isLateForPeriod('2026-01-01T23:05:00.001Z', period), true);
  assert.equal(isLateForPeriod('2026-01-01T22:59:59Z', period), false);
});

test('event replay preserves millisecond precision from PostgreSQL Date objects', () => {
  const event = { studentId: 'S1', eventType: 'TIME_IN', attendanceScope: 'SCHOOL', periodId: null, schoolDate: '2026-01-02', occurredAt: '2026-01-02T00:00:00.731Z' };
  const row = { student_id: 'S1', event_type: 'TIME_IN', attendance_scope: 'SCHOOL', period_id: null, school_date: '2026-01-02', occurred_at_device: new Date(event.occurredAt), recorded_by_user_id: 'USER', device_id: 'DEVICE' };
  assert(sameEvent(row, event, 'USER', 'DEVICE'));
  assert(!sameEvent(row, { ...event, occurredAt: '2026-01-02T00:00:00.732Z' }, 'USER', 'DEVICE'));
});

test('school calendar removes suspended weekdays and includes explicit weekend classes', () => {
  const dates = datesFor('2026-11', [{ date: '2026-11-02', isInstructional: false }, { date: '2026-11-07', isInstructional: true }]);
  assert(!dates.includes('2026-11-02'));
  assert(dates.includes('2026-11-07'));
  assert(!dates.includes('2026-11-08'));
  assert.equal(datesFor('2024-02').at(-1), '2024-02-29');
});

test('Express 4 adapter turns rejected asynchronous work into an HTTP error response', async t => {
  const app = createAsyncApp(express);
  app.get('/failure', async () => { throw new Error('private internal detail'); });
  app.use((error, req, res, next) => res.status(503).json({ error: 'Service unavailable.' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/failure`, { signal: AbortSignal.timeout(2000) });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Service unavailable.' });
});
