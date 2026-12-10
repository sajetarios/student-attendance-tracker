'use strict';

const SCHOOL_TIMEZONE = 'Asia/Manila';
const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TIMEZONE });
const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHOOL_TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const isUuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function isValidSchoolDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function timestampError(occurredAt, schoolDate, now = Date.now()) {
  if (typeof occurredAt !== 'string' || occurredAt.length > 40 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/i.test(occurredAt) ||
      !isValidSchoolDate(occurredAt.slice(0, 10)) || !Number.isFinite(Date.parse(occurredAt)) ||
      !isValidSchoolDate(schoolDate)) return 'A valid timestamp with timezone and school date are required.';
  if (dateFormatter.format(new Date(occurredAt)) !== schoolDate) return 'School date must match the scan time in Asia/Manila.';
  if (Date.parse(occurredAt) > now + 5 * 60 * 1000) return 'Scan time is in the future. Check the device clock.';
  return null;
}

function validateAttendanceEvent(event, now = Date.now()) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || !isUuid(event.eventId) ||
      typeof event.studentId !== 'string' || !event.studentId.trim() || event.studentId.length > 200 ||
      !['TIME_IN', 'TIME_OUT'].includes(event.eventType) ||
      !['SCHOOL', 'CLASS'].includes(event.attendanceScope) ||
      (event.attendanceScope === 'CLASS' && !isUuid(event.periodId)) ||
      (event.attendanceScope === 'SCHOOL' && event.periodId != null && event.periodId !== '') ||
      (event.deviceId != null && (typeof event.deviceId !== 'string' || event.deviceId.length > 200)) ||
      (event.metadata != null && (typeof event.metadata !== 'object' || Array.isArray(event.metadata) || JSON.stringify(event.metadata).length > 8192))) {
    return 'Invalid or missing event fields.';
  }
  return timestampError(event.occurredAt, event.schoolDate, now);
}

function isLateForPeriod(iso, period) {
  const [h, m, s] = timeFormatter.format(new Date(iso)).split(':').map(Number);
  const [sh, sm, ss = 0] = String(period.start_time).split(':').map(Number);
  return (h * 3600 + m * 60 + s + new Date(iso).getUTCMilliseconds() / 1000) > (sh * 3600 + sm * 60 + ss + Number(period.grace_minutes || 0) * 60);
}

function sameEvent(existing, event, actorUserId, deviceId) {
  return existing.student_id === event.studentId && existing.event_type === event.eventType &&
    existing.attendance_scope === event.attendanceScope && existing.school_date === event.schoolDate &&
    String(existing.period_id || '').toLowerCase() === String(event.periodId || '').toLowerCase() &&
    new Date(existing.occurred_at_device).getTime() === Date.parse(event.occurredAt) &&
    (existing.recorded_by_user_id || null) === (actorUserId || null) && existing.device_id === deviceId;
}

module.exports = { SCHOOL_TIMEZONE, isUuid, isValidSchoolDate, timestampError, validateAttendanceEvent, isLateForPeriod, sameEvent };
