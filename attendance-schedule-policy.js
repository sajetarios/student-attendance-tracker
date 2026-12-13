'use strict';
// Shared authoritative schedule-eligibility policy for class attendance recording,
// register finalization, and offline preventive validation.
// Respects school_operating_days, class_period_days, school_calendar_exceptions
// (CLOSED, CLASS_SUSPENSION, SHORTENED_DAY, OPEN, SPECIAL_CLASS) and
// schedule_day_adjustments without altering existing DTR/OB/Leave rules.

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function weekdayFromIsoDate(isoDate) {
  return new Date(isoDate + 'T00:00:00Z').getUTCDay();
}

function hhmm(value) {
  if (!value) return null;
  return String(value).slice(0, 5);
}

/**
 * Pure schedule eligibility evaluation from normalized database / snapshot fields.
 * Never treats missing learner entries as absences.
 */
function evaluateClassSchedulePolicy({
  date,
  serverDate = null,
  finalized = false,
  effectiveFrom = null,
  effectiveTo = null,
  effectiveStartTime = null,
  effectiveEndTime = null,
  adjustmentType = null,
  hasScheduleAdjustment = false,
  hasPeriodDays = false,
  scheduledWeekday = true,
  scheduledWeekdays = [],
  hasOperatingDays = false,
  isOperatingDay = true,
  calendarException = null,
  exceptionAllowsPeriod = false
}) {
  const weekday = weekdayFromIsoDate(date);
  const dayName = DAY_NAMES[weekday] || 'this day';
  const start = hhmm(effectiveStartTime);
  const end = hhmm(effectiveEndTime);
  const exc = calendarException || null;
  const excType = exc?.type ? String(exc.type).toUpperCase() : null;
  const excTitle = exc?.title ? String(exc.title).trim() : '';

  if (serverDate && date > serverDate) {
    return {
      eligible: false,
      code: 'FUTURE_DATE',
      statusLabel: 'Future date',
      reason: 'Future attendance cannot be recorded or finalized.',
      shortened: false,
      specialClass: false
    };
  }
  if (finalized) {
    return {
      eligible: false,
      code: 'FINALIZED_REGISTER',
      statusLabel: 'Finalized',
      reason: 'Attendance for this class is already finalized. Reopen it online before making changes.',
      shortened: false,
      specialClass: false
    };
  }
  if (String(adjustmentType || '').toUpperCase() === 'CANCEL') {
    return {
      eligible: false,
      code: 'CANCELLED_CLASS',
      statusLabel: 'Cancelled',
      reason: 'This class was cancelled for this date by an authorized schedule adjustment.',
      shortened: false,
      specialClass: false
    };
  }
  if (effectiveFrom && date < String(effectiveFrom).slice(0, 10)) {
    return {
      eligible: false,
      code: 'OUTSIDE_EFFECTIVE_DATES',
      statusLabel: 'Not yet active',
      reason: 'This class schedule is not yet active on this date.',
      shortened: false,
      specialClass: false
    };
  }
  if (effectiveTo && date > String(effectiveTo).slice(0, 10)) {
    return {
      eligible: false,
      code: 'OUTSIDE_EFFECTIVE_DATES',
      statusLabel: 'Schedule ended',
      reason: 'This class schedule has ended before this date.',
      shortened: false,
      specialClass: false
    };
  }

  // Calendar exceptions take precedence over routine weekday rules.
  if (excType === 'CLOSED') {
    const label = excTitle ? `${excTitle} (School Closed / Holiday)` : 'School Holiday / Closure';
    return {
      eligible: false,
      code: 'SCHOOL_CLOSED',
      statusLabel: 'Holiday / Closed',
      reason: `No classes on this date: ${label}. Attendance cannot be recorded or finalized.`,
      shortened: false,
      specialClass: false
    };
  }
  if (excType === 'CLASS_SUSPENSION') {
    const suspTime = hhmm(exc.suspensionTime);
    if ((!exc.resumptionTime||!start||start<exc.resumptionTime)&&(!suspTime || !end || end > suspTime)) {
      const when = suspTime ? ` starting at ${suspTime}` : '';
      const label = excTitle ? `${excTitle}` : 'Class suspension';
      return {
        eligible: false,
        code: 'CLASS_SUSPENDED',
        statusLabel: 'Suspended',
        reason: `This class is suspended (${label}${when}). Earlier verified attendance is preserved; do not record new absences.`,
        shortened: false,
        specialClass: false
      };
    }
  }
  if (excType === 'SHORTENED_DAY') {
    const dismiss = hhmm(exc.dismissalTime);
    if (dismiss && end && end > dismiss) {
      return {
        eligible: false,
        code: 'AFTER_SHORTENED_DISMISSAL',
        statusLabel: 'Dismissed early',
        reason: `Shortened school day${excTitle ? ` (${excTitle})` : ''}: this class ends after the ${dismiss} dismissal time.`,
        shortened: true,
        specialClass: false
      };
    }
  }
  if (excType === 'OPEN' || excType === 'SPECIAL_CLASS') {
    if (exceptionAllowsPeriod || hasScheduleAdjustment) {
      return {
        eligible: true,
        code: 'AUTHORIZED_SPECIAL_CLASS',
        statusLabel: excType === 'SPECIAL_CLASS' ? 'Special class' : 'Special operating day',
        reason: `Authorized ${excTitle || (excType === 'SPECIAL_CLASS' ? 'special class' : 'operating day')} (${start || ''}${start && end ? '–' + end : ''}).`,
        shortened: false,
        specialClass: true
      };
    }
    return {
      eligible: false,
      code: 'NOT_SELECTED_SPECIAL_CLASS',
      statusLabel: 'Not in special schedule',
      reason: `This class is not included in the authorized ${excTitle || 'special class'} schedule for ${date}.`,
      shortened: false,
      specialClass: false
    };
  }

  // Non-cancel day adjustment explicitly authorizes this period on this date.
  if (hasScheduleAdjustment && String(adjustmentType || '').toUpperCase() !== 'CANCEL') {
    const isShortened = excType === 'SHORTENED_DAY' || String(adjustmentType || '').toUpperCase() === 'SHORTENED';
    return {
      eligible: true,
      code: isShortened ? 'SHORTENED_SCHEDULE' : 'AUTHORIZED_ADJUSTMENT',
      statusLabel: isShortened ? 'Shortened schedule' : 'Adjusted schedule',
      reason: isShortened
        ? `Shortened schedule active (${start || ''}${start && end ? '–' + end : ''}).`
        : `Authorized schedule adjustment active (${start || ''}${start && end ? '–' + end : ''}).`,
      shortened: isShortened,
      specialClass: false
    };
  }

  // Regular school operating day & recurring class weekday checks.
  if (hasOperatingDays && isOperatingDay === false) {
    return {
      eligible: false,
      code: 'NON_OPERATING_DAY',
      statusLabel: weekday === 0 || weekday === 6 ? 'Weekend' : 'Non-operating day',
      reason: `${dayName} is not a configured school operating day. Attendance requires an authorized special class or operating-day exception.`,
      shortened: false,
      specialClass: false
    };
  }
  if (!hasOperatingDays && (weekday === 0 || weekday === 6) && !(hasPeriodDays && scheduledWeekday)) {
    return {
      eligible: false,
      code: 'WEEKEND_UNSCHEDULED',
      statusLabel: 'Weekend',
      reason: `No regular class is scheduled on ${dayName}. Attendance requires an authorized special class schedule.`,
      shortened: false,
      specialClass: false
    };
  }
  if (hasPeriodDays && !scheduledWeekday) {
    const daysText = Array.isArray(scheduledWeekdays) && scheduledWeekdays.length
      ? ' Scheduled days: ' + scheduledWeekdays.map(d => (DAY_NAMES[Number(d)] || '').slice(0, 3)).filter(Boolean).join(', ') + '.'
      : '';
    return {
      eligible: false,
      code: 'NOT_SCHEDULED_TODAY',
      statusLabel: 'Not scheduled today',
      reason: `This class is not scheduled on ${dayName}.${daysText}`,
      shortened: false,
      specialClass: false
    };
  }

  const isShortened = excType === 'SHORTENED_DAY';
  return {
    eligible: true,
    code: isShortened ? 'SHORTENED_SCHEDULE' : 'SCHEDULED',
    statusLabel: isShortened ? 'Shortened schedule' : 'Scheduled today',
    reason: isShortened
      ? `Shortened school day${excTitle ? ` (${excTitle})` : ''} — class operates ${start || ''}${start && end ? '–' + end : ''}.`
      : `Scheduled class (${start || ''}${start && end ? '–' + end : ''}).`,
    shortened: isShortened,
    specialClass: false
  };
}

/**
 * Authoritative PostgreSQL query evaluating class schedule eligibility for a
 * single (schoolId, periodId, date). Returns null only when the query yields
 * zero rows (e.g., minimal unit-test mock pools that stub unrelated SQL).
 */
async function checkServerClassSchedulePolicy(db, schoolId, periodId, date) {
  const weekday = weekdayFromIsoDate(date);
  const res = await db.query(
    `SELECT
       to_char(cp.effective_from, 'YYYY-MM-DD') AS "effectiveFrom",
       to_char(cp.effective_to, 'YYYY-MM-DD') AS "effectiveTo",
       to_char(COALESCE(a.start_time, cp.start_time), 'HH24:MI') AS "effectiveStartTime",
       to_char(COALESCE(a.end_time, cp.end_time), 'HH24:MI') AS "effectiveEndTime",
       a.adjustment_type AS "adjustmentType",
       (a.adjustment_id IS NOT NULL) AS "hasScheduleAdjustment",
       EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=cp.school_id AND d.period_id=cp.period_id) AS "hasPeriodDays",
       EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=cp.school_id AND d.period_id=cp.period_id AND d.weekday=$4) AS "scheduledWeekday",
       COALESCE((SELECT array_agg(d.weekday ORDER BY d.weekday) FROM class_period_days d WHERE d.school_id=cp.school_id AND d.period_id=cp.period_id), '{}') AS "scheduledWeekdays",
       EXISTS(SELECT 1 FROM school_operating_days od WHERE od.school_id=cp.school_id) AS "hasOperatingDays",
       COALESCE((SELECT od.is_operating_day FROM school_operating_days od WHERE od.school_id=cp.school_id AND od.weekday=$4 LIMIT 1), TRUE) AS "isOperatingDay",
       ce.exception_type AS "exceptionType",
       ce.title AS "exceptionTitle",
       to_char(ce.resumption_time,'HH24:MI') AS "resumptionTime", to_char(ce.suspension_time, 'HH24:MI') AS "suspensionTime",
       to_char(ce.dismissal_time, 'HH24:MI') AS "dismissalTime",
       (ce.exception_id IS NOT NULL AND EXISTS(
         SELECT 1 FROM school_calendar_exception_periods ep
         WHERE ep.school_id=cp.school_id AND ep.exception_id=ce.exception_id AND ep.period_id=cp.period_id
       )) AS "exceptionAllowsPeriod"
     FROM class_periods cp
     LEFT JOIN schedule_day_adjustments a
       ON a.school_id=cp.school_id AND a.period_id=cp.period_id AND a.school_date=$3::date
     LEFT JOIN LATERAL (
       SELECT exception_id, exception_type, title, resumption_time, suspension_time, dismissal_time
       FROM school_calendar_exceptions
       WHERE school_id=cp.school_id AND calendar_date=$3::date
       ORDER BY created_at DESC LIMIT 1
     ) ce ON TRUE
     WHERE cp.school_id=$1 AND cp.period_id=$2 AND cp.active=TRUE
     LIMIT 1`,
    [schoolId, periodId, date, weekday]
  );
  if (!res || !res.rowCount) return null;
  const row = res.rows[0];
  const manilaParts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date())
      .map(p => [p.type, p.value])
  );
  const serverDate = `${manilaParts.year}-${manilaParts.month}-${manilaParts.day}`;
  return evaluateClassSchedulePolicy({
    date,
    serverDate,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    effectiveStartTime: row.effectiveStartTime,
    effectiveEndTime: row.effectiveEndTime,
    adjustmentType: row.adjustmentType,
    hasScheduleAdjustment: Boolean(row.hasScheduleAdjustment),
    hasPeriodDays: Boolean(row.hasPeriodDays),
    scheduledWeekday: Boolean(row.scheduledWeekday),
    scheduledWeekdays: Array.isArray(row.scheduledWeekdays) ? row.scheduledWeekdays : [],
    hasOperatingDays: Boolean(row.hasOperatingDays),
    isOperatingDay: row.isOperatingDay !== false,
    calendarException: row.exceptionType ? {
      type: row.exceptionType,
      title: row.exceptionTitle,
      suspensionTime: row.suspensionTime, resumptionTime:row.resumptionTime,
      dismissalTime: row.dismissalTime
    } : null,
    exceptionAllowsPeriod: Boolean(row.exceptionAllowsPeriod)
  });
}

module.exports = {
  DAY_NAMES,
  weekdayFromIsoDate,
  evaluateClassSchedulePolicy,
  checkServerClassSchedulePolicy
};
