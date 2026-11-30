'use strict';
const crypto = require('node:crypto');
const { lockLearnerDays, schoolDateKey, captureTimeIssue } = require('./attendance-write-integrity');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBMISSION_KEY = '_attendigoSubmission';

function canonical(value, depth = 0) {
  if (depth > 32) throw new TypeError('Attendance metadata is too deeply nested.');
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  }
  return value;
}
function publicMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== SUBMISSION_KEY));
}
function stableJson(value) { return JSON.stringify(canonical(value)); }

function prepareSubmission(input, auth) {
  try {
    if (!input || typeof input !== 'object' || !UUID.test(input.eventId || '') ||
        typeof input.studentId !== 'string' || !input.studentId || input.studentId.length > 160 ||
        !['SCHOOL', 'CLASS', 'ADVISORY'].includes(input.attendanceScope) ||
        (input.attendanceScope === 'CLASS' ? !UUID.test(input.periodId || '') : !!input.periodId)) {
      return { error: 'Invalid or missing event fields.' };
    }
    const automaticGate = input.eventType === 'AUTO' && auth.type === 'SCHOOL_USER' &&
      auth.role === 'GATE_KEEPER' && input.attendanceScope === 'SCHOOL' && input.metadata?.photoVerified === true;
    if (!automaticGate && !['TIME_IN', 'TIME_OUT'].includes(input.eventType)) {
      return { error: 'Invalid or missing event fields.' };
    }
    const event = { ...input, periodId: input.periodId ? input.periodId.toLowerCase() : null };
    let timeIssue = null;
    if (!automaticGate) {
      if (typeof input.occurredAt !== 'string' || !Number.isFinite(Date.parse(input.occurredAt))) {
        return { error: 'Invalid or missing event fields.' };
      }
      event.occurredAt = new Date(input.occurredAt).toISOString();
      event.schoolDate = schoolDateKey(input.schoolDate);
      timeIssue = captureTimeIssue(event.occurredAt, event.schoolDate);
    }
    const rawDeviceId = auth.type === 'DEVICE' ? auth.deviceId :
      (typeof input.deviceId === 'string' && input.deviceId.trim() ? input.deviceId.trim() : `USER-${auth.userId}`);
    if (typeof rawDeviceId !== 'string' || !rawDeviceId || rawDeviceId.length > 160) {
      return { error: 'Invalid recording device.' };
    }
    const actorUserId = auth.type === 'SCHOOL_USER' ? auth.userId : null;
    const metadata = publicMetadata(input.metadata);
    const metadataJson = stableJson(metadata);
    if (Buffer.byteLength(metadataJson) > 65536) return { error: 'Attendance metadata is too large.' };
    const payload = [1, String(auth.schoolId), input.eventId.toLowerCase(), input.studentId,
      input.attendanceScope, event.periodId, input.eventType,
      automaticGate ? null : event.occurredAt, automaticGate ? null : event.schoolDate,
      rawDeviceId, actorUserId ? String(actorUserId).toLowerCase() : null, canonical(metadata)];
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return { event, automaticGate, rawDeviceId, actorUserId, metadata, fingerprint, timeIssue };
  } catch {
    return { error: 'Invalid or missing event fields.' };
  }
}

function submissionMetadata(prepared) {
  return { ...prepared.metadata, [SUBMISSION_KEY]: { version: 1, sha256: prepared.fingerprint } };
}

function sameSubmission(row, prepared, schoolId) {
  const { event, automaticGate, rawDeviceId, actorUserId, metadata, fingerprint } = prepared;
  if (String(row.school_id) !== String(schoolId) || row.student_id !== event.studentId ||
      row.attendance_scope !== event.attendanceScope ||
      String(row.period_id || '').toLowerCase() !== String(event.periodId || '').toLowerCase() ||
      String(row.recorded_by_user_id || '').toLowerCase() !== String(actorUserId || '').toLowerCase() ||
      row.device_id !== rawDeviceId || !['ACCEPTED', 'DUPLICATE'].includes(row.sync_status)) return false;
  if (!automaticGate && (row.event_type !== event.eventType ||
      new Date(row.occurred_at_device).getTime() !== Date.parse(event.occurredAt) ||
      schoolDateKey(row.school_date) !== event.schoolDate)) return false;
  const recorded = row.metadata?.[SUBMISSION_KEY];
  if (recorded) return recorded.version === 1 && recorded.sha256 === fingerprint;
  // Historical rows predate request fingerprints. Compare every retained
  // capture field. AUTO's direction/time were selected by the server and are
  // returned from the existing row; never generate a second movement on retry.
  return (!automaticGate || ['TIME_IN', 'TIME_OUT'].includes(row.event_type)) &&
    stableJson(publicMetadata(row.metadata)) === stableJson(metadata);
}

function canSubmit(prepared, auth) {
  if (prepared.error) return false;
  const scope = prepared.event.attendanceScope;
  if (auth.type === 'DEVICE' || auth.role === 'GATE_KEEPER') return scope === 'SCHOOL';
  return auth.role === 'TEACHER' &&
    ((scope === 'CLASS' && auth.teacherDesignations?.includes('SUBJECT_TEACHER')) ||
     (scope === 'ADVISORY' && auth.teacherDesignations?.includes('CLASS_ADVISER')));
}

async function lockSubmissionBatch(client, schoolId, submissions, auth) {
  const events = submissions.filter(item => canSubmit(item, auth)).map(item => item.event);
  // Global IDs precede class barriers, gate history, then whole-day evidence.
  // Sorting every level prevents reversed offline batches from deadlocking.
  for (const id of [...new Set(events.map(event => event.eventId.toLowerCase()))].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',
      ['ATTENDANCE_EVENT', id]);
  }
  for (const key of [...new Set(events.filter(event => event.attendanceScope === 'CLASS')
    .map(event => event.periodId + '|' + event.schoolDate))].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))', [String(schoolId), key]);
  }
  for (const key of [...new Set(events.filter(event => event.attendanceScope === 'SCHOOL')
    .map(event => 'STUDENT_GATE:' + event.studentId))].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))', [String(schoolId), key]);
  }
  await lockLearnerDays(client, schoolId,
    events.filter(event => ['CLASS', 'ADVISORY'].includes(event.attendanceScope)));
}

module.exports = { prepareSubmission, submissionMetadata, sameSubmission, lockSubmissionBatch };
