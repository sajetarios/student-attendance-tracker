'use strict';

const { randomUUID, timingSafeEqual } = require('node:crypto');
const { logSecurityError, rollbackTransaction } = require('./auth-security');
const { createDatabaseBatchQueue } = require('./database-batch-queue');
const { hashLunchChallenge } = require('./staff-lunch-challenge');
const { containsDepartment } = require('./staff-lunch-campus');
const { classifyDepartmentPresence } = require('./staff-lunch-location');
const { localTime, officialScheduleDecisions, withinWindow } = require('./staff-lunch-windows');
const { partialDutySlotAllowed } = require('./staff-leave-sessions');

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha256Hex = /^[0-9a-f]{64}$/i;
const batchSize = 192;
// Avoid holding the tail of a burst for a full frame after authentication.
const batchDelayMs = 6;
const maxQueued = 2048;

const failure = (status, error, details) => ({ status, body: { error, ...details } });
const unavailable = () => failure(503, 'Unable to verify lunch attendance.');
const expired = () => failure(410, 'Lunch QR expired. Scan the currently displayed QR or use the Gatekeeper fallback.');
const presenterUnavailable = () => failure(410, 'Presenter is no longer authorized.');
const duplicate = alreadyRecorded => failure(409, alreadyRecorded
  ? 'This lunch DTR slot has already been recorded.'
  : 'Your lunch scan is pending review. Contact your Department Head.', { alreadyRecorded, status: alreadyRecorded ? 'VERIFIED' : 'PENDING_VERIFICATION' });

async function lockRedemptionBatch(client, schoolId, batch) {
  const ids = [...new Set(batch.map(request => request.challengeId))];
  // Parse typed input directly, without constructing an intermediate JSONB tree.
  const scans = batch.map(({ userId, challengeId, departmentId, challengeHash }) => ({
    user_id: userId, challenge_id: challengeId, department_id: departmentId, challenge_hash: challengeHash
  }));
  // Acquire challenge, slot, and leave locks in that order. The following
  // policy query must start a new statement so it sees a concurrent commit.
  const { rows } = await client.query(`WITH challenges AS MATERIALIZED (
    SELECT c.challenge_id,c.dtr_slot,c.school_date::text AS school_date,c.challenge_hash,
      c.issued_at,c.expires_at,c.presenter_user_id,c.department_id,p.role AS presenter_role,
      clock_timestamp() AS server_now,
      to_char(clock_timestamp() AT TIME ZONE 'Asia/Manila','YYYY-MM-DD') AS server_today,
      EXISTS (SELECT 1 FROM staff_lunch_presenter_assignments a
        WHERE a.school_id=c.school_id AND a.presenter_user_id=c.presenter_user_id
          AND a.school_date=c.school_date AND a.dtr_slot=c.dtr_slot
          AND a.department_id=c.department_id AND a.revoked_at IS NULL) AS presenter_assigned
    FROM staff_attendance_challenges c
    JOIN school_users p ON p.school_id=c.school_id AND p.user_id=c.presenter_user_id
      AND p.active=TRUE AND p.department_id=c.department_id
    JOIN school_departments d ON d.school_id=c.school_id AND d.department_id=c.department_id
      AND d.active=TRUE AND d.department_code<>'UNASSIGNED'
    WHERE c.school_id=$1 AND c.challenge_id=ANY($2::uuid[])
      AND c.issued_at<=NOW() AND c.expires_at>NOW()-INTERVAL '90 seconds' AND c.revoked_at IS NULL
    ORDER BY c.challenge_id
    FOR SHARE OF c
  ), eligible AS MATERIALIZED (
    SELECT scan.user_id,c.school_date,c.dtr_slot
    FROM json_to_recordset($3::json) AS scan(user_id uuid,challenge_id uuid,department_id uuid,challenge_hash text)
    JOIN challenges c USING (challenge_id)
    WHERE c.department_id=scan.department_id AND lower(c.challenge_hash)=scan.challenge_hash
      AND c.presenter_role='TEACHER' AND c.presenter_assigned
  ), slots AS MATERIALIZED (
    SELECT pg_advisory_xact_lock(lock_id)
    FROM (SELECT DISTINCT hashtext($1::text||':lunch:'||user_id||':'||school_date||':'||dtr_slot) AS lock_id
      FROM eligible) locks
    WHERE (SELECT count(*) FROM challenges) > 0
    ORDER BY lock_id
  ), leave_locks AS MATERIALIZED (
    SELECT pg_advisory_xact_lock(lock_id)
    FROM (SELECT DISTINCT hashtext($1::text||':leave:'||user_id) AS lock_id FROM eligible) locks
    WHERE (SELECT count(*) FROM slots) > 0
    ORDER BY lock_id
  )
  SELECT challenges.*, (SELECT count(*) FROM leave_locks) AS locks_taken FROM challenges`,
  [schoolId, ids, JSON.stringify(scans)]);
  // Only reuse immutable challenge data inside this locked transaction.
  for (const row of rows) {
    row.nowMs = new Date(row.server_now).getTime();
    row.issuedMs = new Date(row.issued_at).getTime();
    row.endMs = new Date(row.expires_at).getTime();
    row.expectedHash = sha256Hex.test(row.challenge_hash) ? Buffer.from(row.challenge_hash, 'hex') : null;
  }
  return new Map(rows.map(row => [row.challenge_id, row]));
}

function challengeDenial(request, challenge) {
  if (!challenge) return expired();
  const { nowMs: now, issuedMs: issued, endMs: end } = challenge;
  if (challenge.school_date !== challenge.server_today || !Number.isFinite(now) ||
      !Number.isFinite(issued) || !Number.isFinite(end) || end <= issued ||
      end - issued > 5 * 60_000 || now < issued || now >= end + 90_000) return expired();
  const expected = challenge.expectedHash;
  const received = request.hashBytes;
  if (!expected || expected.length !== 32 || !timingSafeEqual(expected, received)) return failure(403, 'Invalid lunch QR.');
  if (challenge.presenter_role !== 'TEACHER') return presenterUnavailable();
  if (!request.departmentId || challenge.department_id !== request.departmentId) {
    return failure(403, 'Use your own department QR or Gatekeeper scanning.');
  }
  return challenge.presenter_assigned ? null : presenterUnavailable();
}

async function readScanContext(client, schoolId, inputs) {
  // Resolve date-wide conditions once. A possible memo still goes through the
  // canonical personnel policy for each employee and the exact cutoff time.
  const { rows } = await client.query(`WITH scan AS MATERIALIZED (
    WITH input AS MATERIALIZED (
        SELECT * FROM json_to_recordset($2::json) AS i(user_id uuid,school_date date,slot text,challenge_id uuid,department_id uuid)
      ), departments AS MATERIALIZED (
        SELECT d.department_id,config.setting_value AS config,point.setting_value AS point
        FROM (SELECT DISTINCT department_id FROM input) d
        LEFT JOIN school_settings config ON config.school_id=$1
          AND config.setting_key='staff_lunch_config_'||d.department_id::text
        LEFT JOIN school_settings point ON point.school_id=$1
          AND point.setting_key='staff_lunch_geo_'||d.department_id::text
    )
    SELECT input.user_id,input.school_date,input.slot,
    day_slots.existing_status,day_slots.chronology_conflict,
    -- Use the exact redemption primary key. A hashed EXISTS can otherwise
    -- read the school's whole redemption history for each incoming batch.
    COALESCE((SELECT TRUE FROM staff_attendance_challenge_redemptions r
      WHERE r.school_id=$1 AND r.challenge_id=input.challenge_id AND r.staff_user_id=input.user_id),FALSE) AS prior_redemption,
    departments.config,departments.point
    FROM input JOIN departments USING(department_id)
    CROSS JOIN LATERAL (
      SELECT CASE WHEN bool_or(e.dtr_slot=input.slot AND e.verification_status='VERIFIED') THEN 'VERIFIED'
        WHEN bool_or(e.dtr_slot=input.slot AND e.verification_status='PENDING_VERIFICATION') THEN 'PENDING_VERIFICATION'
        END AS existing_status,
        bool_or(e.verification_status='VERIFIED' AND
          ((input.slot='AM_OUT' AND e.dtr_slot IN ('PM_IN','PM_OUT'))
            OR (input.slot='PM_IN' AND e.dtr_slot='PM_OUT'))) AS chronology_conflict
      FROM staff_attendance_events e
      WHERE e.school_id=$1 AND e.staff_user_id=input.user_id AND e.school_date=input.school_date
        AND e.event_kind='DTR_SLOT' AND e.verification_status IN ('VERIFIED','PENDING_VERIFICATION')
    ) day_slots),
    date_policy AS MATERIALIZED (
      SELECT dates.school_date,
        EXISTS (SELECT 1 FROM school_calendar_exceptions e
          WHERE e.school_id=$1 AND e.calendar_date=dates.school_date AND e.exception_type='CLOSED') AS closed,
        EXISTS (SELECT 1 FROM school_memoranda m
          WHERE m.school_id=$1 AND m.suspension_scope IN ('PERSONNEL','COMBINED')
            AND m.effective_date<=dates.school_date
            AND (m.end_date IS NULL OR m.end_date>=dates.school_date)) AS possible_suspension
      FROM (SELECT DISTINCT school_date FROM scan) dates
    ),
    needed_campuses AS (
      SELECT DISTINCT CASE WHEN point->>'campusId' ~* '${uuid.source}' THEN (point->>'campusId')::uuid END AS campus_id
      FROM scan WHERE existing_status IS NULL AND config->'enabled' IS DISTINCT FROM 'false'::jsonb
    ), campus AS MATERIALIZED (
      SELECT c.campus_id,jsonb_build_object('latitude',c.latitude,'longitude',c.longitude,
        'radiusMeters',c.radius_meters) AS point
      FROM staff_lunch_campuses c JOIN needed_campuses n USING(campus_id)
      WHERE c.school_id=$1 AND c.active=TRUE
      ORDER BY c.campus_id FOR SHARE OF c
    )
    SELECT scan.user_id,scan.existing_status,scan.chronology_conflict,scan.prior_redemption,scan.config,scan.point,campus.point AS campus,policy.*
    FROM scan JOIN date_policy USING (school_date)
    LEFT JOIN campus ON campus.campus_id::text=lower(scan.point->>'campusId')
    LEFT JOIN LATERAL (SELECT
    (SELECT leave_session FROM staff_form48_approved_leaves
      WHERE school_id=$1 AND staff_user_id=scan.user_id AND revoked_at IS NULL
        AND start_date<=scan.school_date AND end_date>=scan.school_date
      UNION ALL SELECT 'FULL' FROM school_users WHERE school_id=$1 AND user_id=scan.user_id
        AND teacher_status='ON_LEAVE' AND leave_start_date<=scan.school_date
        AND expected_return_date>=scan.school_date LIMIT 1) AS leave_session,
    EXISTS (SELECT 1 FROM staff_official_business_requests
      WHERE school_id=$1 AND staff_user_id=scan.user_id AND status='APPROVED' AND starts_at<=NOW()
        AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END)>NOW()) AS on_ob,
    date_policy.closed,
    CASE WHEN date_policy.possible_suspension THEN
      EXISTS (SELECT 1 FROM personnel_suspension($1,scan.user_id,scan.school_date)
        WHERE (cutoff IS NULL OR cutoff<=(NOW() AT TIME ZONE 'Asia/Manila')::time)
          AND (resumption IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila')::time<resumption))
      ELSE FALSE END AS suspended,
    (SELECT day_reviews->>scan.school_date::text FROM staff_form48_monthly_reviews
      WHERE school_id=$1 AND staff_user_id=scan.user_id
        AND report_month=date_trunc('month',scan.school_date)::date) AS review_status
    WHERE scan.existing_status IS NULL AND NOT scan.prior_redemption
      AND scan.config->'enabled' IS DISTINCT FROM 'false'::jsonb
    ) policy ON TRUE`, [schoolId, JSON.stringify(inputs)]);
  return new Map(rows.map(row => [row.user_id, row]));
}

async function recordScans(client, schoolId, scans) {
  const { rows } = await client.query(`WITH input AS (
      SELECT * FROM json_to_recordset($2::json) AS scanned(
        event_id uuid,user_id uuid,challenge_id uuid,school_date date,slot text,
        verification text,method text,client_key uuid,notes text,action text,details jsonb
      )
    ), event AS (INSERT INTO staff_attendance_events
      (event_id,school_id,staff_user_id,event_kind,dtr_slot,school_date,occurred_at,
       source,verification_status,verification_method,actor_user_id,client_event_key,notes)
     SELECT i.event_id,$1,i.user_id,'DTR_SLOT',i.slot,i.school_date,NOW(),
       'SELF_SERVICE',i.verification,i.method,i.user_id,i.client_key,i.notes
     FROM input i
     ON CONFLICT DO NOTHING RETURNING event_id,occurred_at),
    redemption AS (INSERT INTO staff_attendance_challenge_redemptions
      (school_id,challenge_id,staff_user_id,event_id)
      SELECT $1,i.challenge_id,i.user_id,e.event_id FROM event e JOIN input i USING(event_id)),
    audit AS (INSERT INTO staff_attendance_audit
      (school_id,actor_user_id,action,target_type,target_id,details)
      SELECT $1,i.user_id,i.action,'STAFF_ATTENDANCE_EVENT',e.event_id,i.details FROM event e JOIN input i USING(event_id))
    SELECT event_id,occurred_at FROM event`, [schoolId, JSON.stringify(scans)]);
  return new Map(rows.map(row => [row.event_id, row.occurred_at]));
}

function scanRecord(request, challenge, presence, reasons) {
  const needsReview = reasons.length > 0;
  return {
    event_id: randomUUID(), user_id: request.userId, challenge_id: request.challengeId,
    school_date: challenge.school_date, slot: challenge.dtr_slot,
    verification: needsReview ? 'PENDING_VERIFICATION' : 'VERIFIED',
    method: needsReview ? null : 'ROTATING_QR', client_key: randomUUID(),
    notes: needsReview ? 'QR scan requires review: ' + reasons.join(', ') : null,
    action: needsReview ? 'LUNCH_SCAN_REVIEW_REQUIRED' : 'LUNCH_DTR_VERIFIED',
    details: {
      slot: challenge.dtr_slot, schoolDate: challenge.school_date, challengeId: request.challengeId,
      presenterUserId: challenge.presenter_user_id, departmentId: challenge.department_id,
      presence: presence.reason, distanceMeters: presence.distanceMeters ?? null,
      accuracyMeters: presence.accuracyMeters ?? null, sampleCount: presence.sampleCount ?? null,
      locationConfidence: presence.confidence ?? null, flags: reasons
    }
  };
}

async function redeemBatch(pool, schoolId, batch) {
  const results = new Map();
  const hashes = new Map();
  const hashed = batch.map(request => {
    let digest = hashes.get(request.token);
    if (!digest) {
      const challengeHash = hashLunchChallenge(request.token);
      digest = { challengeHash, hashBytes: Buffer.from(challengeHash, 'hex') };
      hashes.set(request.token, digest);
    }
    return { ...request, challengeHash: digest.challengeHash, hashBytes: digest.hashBytes };
  });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const challenges = await lockRedemptionBatch(client, schoolId, hashed);
    const allowed = [];
    for (const request of hashed) {
      const challenge = challenges.get(request.challengeId);
      const denial = challengeDenial(request, challenge);
      if (denial) results.set(request.userId, denial);
      else allowed.push({ request, challenge });
    }
    if (!allowed.length) {
      await client.query('ROLLBACK');
      return results;
    }

    const context = await readScanContext(client, schoolId, allowed.map(({ request, challenge }) => ({
      user_id: request.userId, school_date: challenge.school_date, slot: challenge.dtr_slot,
      challenge_id: request.challengeId, department_id: challenge.department_id
    })));
    const ready = [];
    const scheduled = [];
    for (const entry of allowed) {
      const { request, challenge } = entry;
      const scan = context.get(request.userId);
      if (scan.existing_status) {
        results.set(request.userId, duplicate(scan.existing_status === 'VERIFIED'));
        continue;
      }
      if (scan.config?.enabled === false) {
        results.set(request.userId, failure(410, 'Lunch QR is disabled. Use Gatekeeper scanning.'));
        continue;
      }
      const { config, point, campus, prior_redemption } = scan;
      if (point?.relocationPending || (point?.campusId &&
          !containsDepartment(campus, point))) {
        results.set(request.userId, failure(410, 'The authorized campus is unavailable. Use supervised Gatekeeper scanning.'));
        continue;
      }
      if (prior_redemption) {
        results.set(request.userId, failure(409, 'This DTR slot was already recorded.', { alreadyRecorded: true }));
        continue;
      }
      const now = challenge.nowMs;
      const presence = classifyDepartmentPresence(point, request.location, now);
      const reasons = [];
      if (now >= challenge.endMs) reasons.push('LATE_DELIVERY');
      if (!presence.verified) reasons.push(presence.reason);
      if (challenge.presenter_user_id === request.userId) reasons.push('SELF_SCAN_BY_PRESENTER');
      if (config?.windows != null) {
        const time = localTime(new Date(now));
        if (!withinWindow(config.windows, challenge.dtr_slot, time)) reasons.push('OUTSIDE_DEPARTMENT_QR_WINDOW');
        scheduled.push({ staffUserId: request.userId, date: challenge.school_date, slot: challenge.dtr_slot, time });
      }
      ready.push({ request, challenge, presence, reasons, policy: scan });
    }
    if (!ready.length) {
      await client.query('ROLLBACK');
      return results;
    }

    const scheduleDecisions = await officialScheduleDecisions(client, schoolId, scheduled);
    const records = [];
    for (const { request, challenge, presence, reasons, policy } of ready) {
      const scheduleReason = scheduleDecisions.get(request.userId);
      if (scheduleReason) reasons.push(scheduleReason);
      if (policy.chronology_conflict) reasons.push('SLOT_CHRONOLOGY_CONFLICT');
      if (policy.leave_session && !(['AM', 'PM'].includes(policy.leave_session) &&
          await partialDutySlotAllowed(client, schoolId, request.userId, challenge.school_date, challenge.dtr_slot))) {
        reasons.push('APPROVED_LEAVE_CONFLICT');
      }
      if (policy.on_ob) reasons.push('APPROVED_OB_CONFLICT');
      if (policy.closed) reasons.push('CLOSED_SCHOOL_DAY');
      if (policy.suspended) reasons.push('PERSONNEL_SUSPENSION');
      if (['ABSENT', 'EXCUSED'].includes(policy.review_status)) reasons.push('DAY_ALREADY_REVIEWED');
      records.push(scanRecord(request, challenge, presence, reasons));
    }

    // Each record uses the date and slot from a validated challenge. The
    // challenge rows are still share-locked, so revocation or deletion must
    // wait for this transaction. The lock query already checked the NOW()
    // expiry bound against the same transaction timestamp.
    const committed = await recordScans(client, schoolId, records);
    await client.query('COMMIT');
    for (const record of records) {
      const occurredAt = committed.get(record.event_id);
      if (!occurredAt) {
        results.set(record.user_id, failure(409, 'QR expired or this DTR slot was already recorded.', { alreadyRecorded: false }));
        continue;
      }
      results.set(record.user_id, { status: 201, body: {
        eventId: record.event_id, slot: record.slot, schoolDate: record.school_date, occurredAt,
        status: record.verification,
        ...(record.notes ? { reviewCategory: record.details.flags.includes('SELF_SCAN_BY_PRESENTER') ? 'SELF'
          : record.details.flags.includes('LATE_DELIVERY') ? 'LATE'
          : record.details.flags.includes(record.details.presence) ? 'LOCATION' : 'SCHEDULE' } : {}),
        message: record.notes
          ? 'Scan received; Independent attendance review is required. This is not yet a verified DTR entry.'
          : 'Lunch DTR verified.'
      } });
    }
    return results;
  } catch (error) {
    client = await rollbackTransaction(client);
    logSecurityError('Staff lunch redemption failed:', error);
    return new Map();
  } finally {
    client?.release();
  }
}

function createLunchRedemption(pool) {
  return createDatabaseBatchQueue({
    pool, batchSize, maxQueued, delayMs: batchDelayMs,
    // Leave pool capacity for session validation during a burst of redemptions.
    reservedConnections: 1,
    groupKey: request => request.schoolId,
    memberKey: request => request.schoolId + ':' + request.userId,
    async execute(batch) {
      const results = await redeemBatch(pool, batch[0].schoolId, batch);
      return batch.map(request => results.get(request.userId));
    },
    unavailable, operation: 'Staff lunch batch failed:'
  });
}

module.exports = { createLunchRedemption };
