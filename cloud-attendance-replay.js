'use strict';

const crypto = require('node:crypto');
const { schoolDateKey, captureTimeIssue } = require('./attendance-write-integrity');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RECEIPT_KEY = '_attendigoCloudReceipt';

function canonical(value, depth = 0) {
  if (depth > 32) throw new TypeError('Cloud attendance payload is too deeply nested.');
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  }
  return value;
}
const stableJson = value => JSON.stringify(canonical(value));
function captureMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  // These are receiver-owned fields. A forwarded request cannot choose its
  // own receipt, rewrite its source school, or label itself cloud-confirmed.
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    ![RECEIPT_KEY, 'cloudSynced', 'sourceSchoolCode'].includes(key)));
}
function timeKey(value) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/.exec(String(value || ''));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] || 0) > 59) return null;
  return match[1] + ':' + match[2] + ':' + (match[3] || '00') + '.' + (match[4] || '').padEnd(6, '0');
}

function prepareCloudEvent(input, schoolId, schoolCode) {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !UUID.test(input.eventId || '') ||
        !['SCHOOL', 'CLASS', 'ADVISORY'].includes(input.attendanceScope) ||
        !['TIME_IN', 'TIME_OUT'].includes(input.eventType) ||
        typeof input.occurredAt !== 'string' || !Number.isFinite(Date.parse(input.occurredAt)) ||
        typeof input.schoolDate !== 'string' ||
        !input.student || typeof input.student !== 'object' || Array.isArray(input.student) ||
        typeof input.student.studentId !== 'string' || !input.student.studentId.trim() || input.student.studentId.length > 160 ||
        typeof input.student.fullName !== 'string' || !input.student.fullName.trim() ||
        typeof input.student.gradeLevel !== 'string' || typeof input.student.section !== 'string' ||
        (input.studentId !== undefined && input.studentId !== input.student.studentId) ||
        (input.late !== undefined && typeof input.late !== 'boolean') ||
        (input.metadata != null && (typeof input.metadata !== 'object' || Array.isArray(input.metadata)))) {
      return { error: 'Invalid event or learner details.' };
    }
    if (input.attendanceScope === 'CLASS') {
      const period = input.period;
      if (!period || typeof period !== 'object' || Array.isArray(period) ||
          typeof period.periodName !== 'string' || !period.periodName || period.periodName.length > 100 ||
          (period.subjectName != null && (typeof period.subjectName !== 'string' || period.subjectName.length > 120)) ||
          !timeKey(period.startTime) || !timeKey(period.endTime)) {
        return { error: 'Invalid event or learner details.' };
      }
    } else if (input.period != null) return { error: 'Invalid event or learner details.' };
    const event = { ...input, eventId: input.eventId.toLowerCase(),
      studentId: input.student.studentId.trim(),
      student: { ...input.student, studentId: input.student.studentId.trim(),
        gradeLevel: input.student.gradeLevel.trim(), section: input.student.section.trim() },
      occurredAt: new Date(input.occurredAt).toISOString(), schoolDate: schoolDateKey(input.schoolDate),
      late: input.late === true, period: input.period || null, metadata: captureMetadata(input.metadata) };
    const sourceCode = String(schoolCode).trim();
    const payload = stableJson([1, String(schoolId), sourceCode.toLowerCase(), event]);
    if (Buffer.byteLength(payload) > 262144) return { error: 'Cloud attendance payload is too large.' };
    // A capture that predates the current validation rules may already have a
    // durable receipt. Keep its identity available for exact replay first;
    // the receiver enforces this issue before accepting any new event.
    return { event, sourceCode, fingerprint: crypto.createHash('sha256').update(payload).digest('hex'),
      timeIssue: captureTimeIssue(event.occurredAt, event.schoolDate) };
  } catch { return { error: 'Invalid event or learner details.' }; }
}

function cloudMetadata(prepared, periodId) {
  return { ...prepared.event.metadata, cloudSynced: true, sourceSchoolCode: prepared.sourceCode,
    [RECEIPT_KEY]: { version: 1, sha256: prepared.fingerprint, periodId: periodId || null } };
}

function sameCloudEvent(row, prepared, schoolId) {
  try {
    const { event, sourceCode, fingerprint } = prepared;
    if (String(row.event_id).toLowerCase() !== event.eventId ||
        String(row.school_id) !== String(schoolId) || row.student_id !== event.studentId ||
        row.attendance_scope !== event.attendanceScope || row.event_type !== event.eventType ||
        (event.attendanceScope === 'CLASS' ? !row.period_id : row.period_id != null) ||
        new Date(row.occurred_at_device).getTime() !== Date.parse(event.occurredAt) ||
        schoolDateKey(row.school_date) !== event.schoolDate || Boolean(row.late) !== event.late ||
        !['ACCEPTED', 'DUPLICATE'].includes(row.sync_status) || row.recorded_by_user_id != null ||
        row.metadata?.cloudSynced !== true ||
        String(row.metadata?.sourceSchoolCode || '').toLowerCase() !== sourceCode.toLowerCase() ||
        row.device_id !== 'CLOUD-' + String(row.metadata.sourceSchoolCode).slice(0, 70) ||
        stableJson(captureMetadata(row.metadata)) !== stableJson(event.metadata)) return false;
    const receipt = row.metadata[RECEIPT_KEY];
    if (receipt) return receipt.version === 1 && receipt.sha256 === fingerprint &&
      String(receipt.periodId || '').toLowerCase() === String(row.period_id || '').toLowerCase();
    // Old rows retained capture metadata and the resolved period, but not the
    // original learner name/grade snapshot. Compare every retained field; do
    // not invent a fingerprint or rewrite history from today's master record.
    if (event.attendanceScope !== 'CLASS') return row.period_id == null;
    return Boolean(row.period_id) && row.period_name === event.period.periodName &&
      String(row.subject_name || '') === String(event.period.subjectName || '') &&
      row.period_grade_level === event.student.gradeLevel && row.period_section === event.student.section &&
      timeKey(row.period_start_time) === timeKey(event.period.startTime) &&
      timeKey(row.period_end_time) === timeKey(event.period.endTime);
  } catch { return false; }
}

function replayResult(row, eventId) {
  return { eventId, status: row.sync_status === 'DUPLICATE' ? 'DUPLICATE' : 'ALREADY_SYNCED',
    ...(row.duplicate_of ? { duplicateOf: row.duplicate_of } : {}) };
}

module.exports = { prepareCloudEvent, cloudMetadata, sameCloudEvent, replayResult, stableJson };
