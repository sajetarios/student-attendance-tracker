'use strict';

// Every whole-day absence confirmation and every CLASS/ADVISORY presence writer
// shares this transaction lock. A class writer must first acquire its existing
// period/date finalization lock; batches acquire each level in sorted order.
function schoolDateKey(value) {
  // node-postgres parses DATE as local midnight. Converting that Date to UTC
  // moves a Manila school date to the previous day and defeats shared locks.
  const date = value instanceof Date
    ? [String(value.getFullYear()).padStart(4, '0'), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
    : String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    throw new TypeError('A valid school date is required for an attendance lock.');
  }
  return date;
}

async function lockLearnerDays(client, schoolId, rows) {
  if (!schoolId || !Array.isArray(rows)) throw new TypeError('Attendance lock scope is required.');
  const keys = new Set(rows.map(row => {
    if (typeof row.studentId !== 'string' || !row.studentId || row.studentId.length > 160) {
      throw new TypeError('A learner is required for an attendance lock.');
    }
    return 'LEARNER_DAY:' + row.studentId + '|' + schoolDateKey(row.schoolDate);
  }));
  for (const key of [...keys].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',
      [String(schoolId), key]);
  }
}

async function hasConfirmedAbsence(client, schoolId, studentId, schoolDate) {
  const result = await client.query(
    `SELECT 1 FROM sf2_daily_overrides
     WHERE school_id=$1 AND student_id=$2 AND school_date=$3::date AND status='ABSENT' LIMIT 1`,
    [schoolId, studentId, schoolDateKey(schoolDate)]);
  return result.rowCount > 0;
}

const manilaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
});
function captureTimeIssue(occurredAt, schoolDate, now = Date.now()) {
  const instant = Date.parse(occurredAt);
  if (!Number.isFinite(instant) || manilaDate.format(new Date(instant)) !== schoolDate) {
    return 'Attendance date does not match the capture time in Asia/Manila.';
  }
  if (instant > now + 5 * 60 * 1000) return 'Capture time is in the future. Check the device clock and preserve this capture for review.';
  return null;
}

async function timeOutIssue(client, schoolId, event, periodId = event.periodId || null) {
  if (event.eventType !== 'TIME_OUT') return null;
  const prior = await client.query(
    `SELECT occurred_at_device FROM attendance_events
     WHERE school_id=$1 AND student_id=$2 AND school_date=$3::date AND attendance_scope=$4
       AND period_id IS NOT DISTINCT FROM $5::uuid AND event_type='TIME_IN' AND sync_status='ACCEPTED'
     LIMIT 1`, [schoolId, event.studentId, event.schoolDate, event.attendanceScope, periodId]);
  return prior.rowCount && new Date(prior.rows[0].occurred_at_device).getTime() < Date.parse(event.occurredAt)
    ? null : 'Record an earlier time-in before this time-out. Preserve this capture for review or retry after the arrival is synchronized.';
}

module.exports = { lockLearnerDays, hasConfirmedAbsence, schoolDateKey, captureTimeIssue, timeOutIssue };
