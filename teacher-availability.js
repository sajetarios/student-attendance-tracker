'use strict';
// Shared authoritative teacher/substitute availability & coverage-reopen helper.
// Ensures no teacher on approved Leave or approved Official Business is assigned
// as a substitute, and reopens affected substitute coverages if a substitute later
// receives approved Leave or OB.

const { manilaDate } = require('./staff-lunch-routes');

const OB_EFFECTIVE_END = alias =>
  `CASE WHEN ${alias}.completion_status='VERIFIED' THEN GREATEST(${alias}.ends_at, ${alias}.completion_at) ELSE ${alias}.ends_at END`;

/**
 * Checks whether `teacherUserId` is available to teach on `date` during `[startTime, endTime)`.
 * Returns `{ available: true }` or `{ available: false, reason, message }`.
 */
async function checkTeacherAvailability(client, schoolId, teacherUserId, date, startTime, endTime) {
  const user = await client.query(
    `SELECT active, COALESCE(teacher_status, 'ACTIVE') AS teacher_status,
            to_char(leave_start_date, 'YYYY-MM-DD') AS leave_start_date,
            to_char(expected_return_date, 'YYYY-MM-DD') AS expected_return_date
     FROM school_users
     WHERE school_id=$1 AND user_id=$2
     LIMIT 1`,
    [schoolId, teacherUserId]
  );
  if (!user.rowCount || !user.rows[0].active) {
    return { available: false, reason: 'INACTIVE_TEACHER', message: 'Selected teacher account is inactive.' };
  }
  const u = user.rows[0];
  if (u.teacher_status === 'ON_LEAVE' && (!u.leave_start_date || !u.expected_return_date || (date >= u.leave_start_date && date <= u.expected_return_date))) {
    return { available: false, reason: 'TEACHER_ON_LEAVE', message: 'Selected teacher is currently on leave for this date.' };
  }

  const leave = await client.query(
    `SELECT leave_id, leave_session, session_start, session_end, leave_type
     FROM staff_form48_approved_leaves
     WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL
       AND start_date<=$3::date AND end_date>=$3::date
       AND (
         leave_session='FULL'
         OR session_start IS NULL OR session_end IS NULL
         OR ($4::time IS NULL OR $5::time IS NULL)
         OR (session_start < $5::time AND session_end > $4::time)
       )
     LIMIT 1`,
    [schoolId, teacherUserId, date, startTime || null, endTime || null]
  );
  if (leave.rowCount) {
    const sess = leave.rows[0].leave_session;
    return {
      available: false,
      reason: sess && sess !== 'FULL' ? 'APPROVED_PARTIAL_LEAVE' : 'APPROVED_LEAVE',
      message: `Selected teacher has approved ${sess && sess !== 'FULL' ? sess + ' half-day ' : ''}leave overlapping ${date}.`
    };
  }

  const ob = await client.query(
    `SELECT request_id
     FROM staff_official_business_requests o
     WHERE o.school_id=$1 AND o.staff_user_id=$2 AND o.status='APPROVED'
       AND (
         CASE WHEN $4::time IS NOT NULL AND $5::time IS NOT NULL THEN
           o.starts_at < (($3::date + $5::time) AT TIME ZONE 'Asia/Manila')
           AND (${OB_EFFECTIVE_END('o')}) > (($3::date + $4::time) AT TIME ZONE 'Asia/Manila')
         ELSE
           o.starts_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Manila')
           AND (${OB_EFFECTIVE_END('o')}) > ($3::date::timestamp AT TIME ZONE 'Asia/Manila')
         END
       )
     LIMIT 1`,
    [schoolId, teacherUserId, date, startTime || null, endTime || null]
  );
  if (ob.rowCount) {
    return {
      available: false,
      reason: 'APPROVED_OB',
      message: `Selected teacher has approved Official Business overlapping ${date}${startTime && endTime ? ` (${startTime}–${endTime})` : ''}.`
    };
  }

  return { available: true, reason: null, message: null };
}

/**
 * Reopens future/current OB class coverages (and removes unrecorded future SUBSTITUTE
 * schedule_day_adjustments) where `teacherUserId` was assigned as substitute during a
 * newly approved Leave or OB interval, and notifies the responsible Department Head(s).
 */
async function reopenAffectedSubstituteCoverages(client, {
  schoolId,
  teacherUserId,
  fromDate,
  toDate,
  sessionStart = null,
  sessionEnd = null,
  obStartsAt = null,
  obEndsAt = null,
  causeLabel = 'approved leave or Official Business'
}) {
  const today = manilaDate();
  const effectiveFrom = fromDate && fromDate > today ? fromDate : today;
  if (toDate && toDate < effectiveFrom) return { reopenedCoverages: 0, clearedAdjustments: 0 };

  const obTimeFilter = (periodAlias, dateExpr) => obStartsAt && obEndsAt
    ? `AND (${dateExpr} + ${periodAlias}.start_time) AT TIME ZONE 'Asia/Manila' < $6::timestamptz
       AND (${dateExpr} + ${periodAlias}.end_time) AT TIME ZONE 'Asia/Manila' > $5::timestamptz`
    : (sessionStart && sessionEnd
      ? `AND ${periodAlias}.start_time < $6::time AND ${periodAlias}.end_time > $5::time`
      : '');

  const timeParams = obStartsAt && obEndsAt
    ? [obStartsAt, obEndsAt]
    : (sessionStart && sessionEnd ? [sessionStart, sessionEnd] : []);

  // 1. Reopen OB class coverages where this teacher was the assigned substitute.
  const reopened = await client.query(
    `UPDATE staff_ob_class_coverage c
     SET status='NEEDS_COVERAGE', substitute_user_id=NULL, assigned_by_user_id=NULL, assigned_at=NULL
     FROM class_periods p, staff_official_business_requests o
     WHERE c.school_id=$1 AND c.substitute_user_id=$2 AND c.status='SUBSTITUTE_ASSIGNED'
       AND c.class_date >= $3::date AND c.class_date <= $4::date
       AND p.school_id=c.school_id AND p.period_id=c.period_id
       AND o.school_id=c.school_id AND o.request_id=c.request_id
       ${obTimeFilter('p', 'c.class_date')}
     RETURNING c.coverage_id, c.request_id, c.period_id, to_char(c.class_date,'YYYY-MM-DD') AS class_date, o.department_id`,
    [schoolId, teacherUserId, effectiveFrom, toDate, ...timeParams]
  );

  // 2. Remove unrecorded future/today SUBSTITUTE schedule_day_adjustments for this teacher.
  const cleared = await client.query(
    `DELETE FROM schedule_day_adjustments a
     USING class_periods p
     WHERE a.school_id=$1 AND a.teacher_user_id=$2 AND a.adjustment_type='SUBSTITUTE'
       AND a.school_date >= $3::date AND a.school_date <= $4::date
       AND p.school_id=a.school_id AND p.period_id=a.period_id
       ${obTimeFilter('p', 'a.school_date')}
       AND NOT EXISTS (SELECT 1 FROM attendance_events e WHERE e.school_id=a.school_id AND e.period_id=a.period_id AND e.school_date=a.school_date AND e.sync_status='ACCEPTED')
       AND NOT EXISTS (SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=a.school_id AND m.period_id=a.period_id AND m.school_date=a.school_date)
       AND NOT EXISTS (SELECT 1 FROM class_qr_sessions q WHERE q.school_id=a.school_id AND q.period_id=a.period_id AND q.school_date=a.school_date)
       AND NOT EXISTS (SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=a.school_id AND f.period_id=a.period_id AND f.school_date=a.school_date AND f.finalized=TRUE)
     RETURNING a.adjustment_id, a.period_id, to_char(a.school_date,'YYYY-MM-DD') AS school_date, p.department_id`,
    [schoolId, teacherUserId, effectiveFrom, toDate, ...timeParams]
  );

  const affectedDepts = new Set([
    ...reopened.rows.map(r => r.department_id).filter(Boolean),
    ...cleared.rows.map(r => r.department_id).filter(Boolean)
  ]);

  if (affectedDepts.size > 0) {
    const count = reopened.rowCount + cleared.rowCount;
    for (const deptId of affectedDepts) {
      await client.query(
        `INSERT INTO user_notifications
           (school_id, recipient_kind, recipient_id, event_key, category, title, body, request_type, status, action_url)
         SELECT $1, 'SCHOOL_USER', u.user_id,
                'sub-reopen:' || $2::text || ':' || $3::text || ':' || $4::text,
                'SYSTEM',
                'Substitute coverage needs reassignment',
                $5,
                'COVERAGE',
                'NEEDS_COVERAGE',
                '/portal.html'
         FROM school_users u
         WHERE u.school_id=$1 AND u.department_id=$2 AND u.role='DEPARTMENT_HEAD' AND u.active=TRUE
         ON CONFLICT (recipient_kind, recipient_id, event_key) DO NOTHING`,
        [
          schoolId,
          deptId,
          teacherUserId,
          effectiveFrom + '_' + toDate,
          `${count} substitute class assignment(s) between ${effectiveFrom} and ${toDate} were reopened because the assigned substitute has ${causeLabel}.`
        ]
      );
    }
  }

  return { reopenedCoverages: reopened.rowCount, clearedAdjustments: cleared.rowCount };
}

module.exports = {
  OB_EFFECTIVE_END,
  checkTeacherAvailability,
  reopenAffectedSubstituteCoverages
};
