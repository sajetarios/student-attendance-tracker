'use strict';
// Unified offline-first server endpoints:
// - GET  /api/offline/reachability       (lightweight DB-backed server availability probe)
// - GET  /api/offline/snapshot           (role-scoped minimum-necessary snapshot for all 7 school roles, ETag/304)
// - GET  /api/offline/receipts/:opId     (durable server-confirmed receipt lookup for interrupted ack recovery)
// - POST /api/class-qr/offline-grant     (server-signed bounded offline Teacher Class QR grant)
// - POST /api/class-qr/offline-check-in  (authoritative Student offline QR check-in with cryptographic & policy checks)
const crypto = require('node:crypto');
const { receiptProof } = require('./offline-receipt');
const {
  issueOfflineClassQrGrant,
  verifyOfflineClassQrToken,
  OfflineQrGrantError
} = require('./offline-qr-grant');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OP_ID = /^[A-Za-z0-9_.:-]{8,160}$/;
const ROLES = new Set(['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'PRINCIPAL', 'TEACHER', 'GATE_KEEPER', 'PARENT', 'STUDENT']);
const OFFLINE_CHECKIN_GRACE_MS = 18 * 60 * 60 * 1000;
const manilaDateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
});
let issuerKeyFingerprint;
let issuerPublicKey = null;

function manilaDate(date = new Date()) {
  const parts = manilaDateFormat.formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function dayOfWeek(isoDate) {
  return new Date(isoDate + 'T00:00:00Z').getUTCDay();
}

function manilaTime(isoDate, hhmm) {
  return new Date(isoDate + 'T' + String(hhmm).slice(0, 5) + ':00+08:00');
}

function issuerPublicKeyJwk() {
  const encoded = process.env.ATTENDIGO_OFFLINE_SIGNING_KEY;
  const validLength = typeof encoded === 'string' && encoded.length > 0 && encoded.length <= 4096;
  const fingerprint = validLength ? crypto.createHash('sha256').update(encoded).digest('hex') : null;
  if (fingerprint === issuerKeyFingerprint) return issuerPublicKey;
  issuerKeyFingerprint = fingerprint;
  issuerPublicKey = null;
  if (!validLength) return null;
  try {
    const priv = crypto.createPrivateKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'pkcs8' });
    if (priv.asymmetricKeyType !== 'ec' || priv.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    const jwk = crypto.createPublicKey(priv).export({ format: 'jwk' });
    issuerPublicKey = { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
    return issuerPublicKey;
  } catch {
    return null;
  }
}

async function findOfflineQrReceipt(db, schoolId, operationId) {
  const found = await db.query(
    'SELECT receipt_id, actor_type, actor_id, operation_type, payload_sha256, outcome, details, received_at FROM offline_sync_receipts WHERE school_id=$1 AND operation_id=$2',
    [schoolId, operationId]
  );
  return found.rows[0];
}

function sendOfflineQrReplay(res, receipt, auth, operationId, payloadHash) {
  if (receipt.actor_type !== 'STUDENT' || receipt.actor_id !== String(auth.studentAccountId) ||
      receipt.operation_type !== 'STUDENT_OFFLINE_QR' || receipt.payload_sha256 !== payloadHash ||
      !['ACCEPTED', 'DUPLICATE'].includes(receipt.outcome)) {
    return res.status(409).json({ error: 'Operation ID was reused for different attendance data.' });
  }
  return res.json({
    ok: true,
    alreadyRecorded: true,
    receiptId: receipt.receipt_id,
    outcome: receipt.outcome,
    status: receipt.details?.attendanceStatus || 'ACCEPTED',
    receivedAt: receipt.received_at,
    receipt: receiptProof(auth.schoolId, auth.studentAccountId, operationId,
      'STUDENT_OFFLINE_QR', receipt.receipt_id, receipt.outcome, payloadHash)
  });
}

async function isClassCalendarSuspended(db, schoolId, date) {
  const found = await db.query(
    `SELECT 1 FROM school_calendar_exceptions
     WHERE school_id=$1 AND calendar_date=$2::date
       AND (exception_type='CLOSED' OR (exception_type='CLASS_SUSPENSION'
         AND (resumption_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila') < calendar_date+resumption_time) AND (suspension_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila') >= (calendar_date + suspension_time))))
     LIMIT 1`,
    [schoolId, date]
  );
  return found.rowCount > 0;
}

async function isHistoricalClassQrSuspended(db, schoolId, date, referenceEpochMs) {
  const found = await db.query(
    `SELECT exception_type, to_char(suspension_time, 'HH24:MI') AS suspension_time,to_char(resumption_time,'HH24:MI') AS resumption_time,updated_at
     FROM school_calendar_exceptions
     WHERE school_id=$1 AND calendar_date=$2::date
       AND exception_type IN ('CLOSED', 'CLASS_SUSPENSION')
     ORDER BY created_at DESC LIMIT 1`,
    [schoolId, date]
  );
  if (!found.rowCount) return false;
  const row = found.rows[0];
  if (row.exception_type==='CLASS_SUSPENSION' && row.updated_at && referenceEpochMs < new Date(row.updated_at).getTime()) return false;
  if (row.exception_type === 'CLOSED') return true;
  if(row.resumption_time && referenceEpochMs>=manilaTime(date,row.resumption_time).getTime())return false;
  if (!row.suspension_time) return true;
  const cutMs = manilaTime(date, row.suspension_time).getTime();
  const refMs = Number.isFinite(referenceEpochMs) ? referenceEpochMs : Date.now();
  return refMs >= cutMs;
}

function actorIdentity(auth) {
  if (!auth || auth.mustChangePassword) return null;
  if (auth.type === 'STUDENT' && auth.schoolId && auth.studentAccountId) {
    return {
      role: 'STUDENT',
      actorType: 'STUDENT',
      schoolId: String(auth.schoolId),
      accountId: String(auth.studentAccountId),
      studentId: String(auth.studentId),
      departmentId: null
    };
  }
  if (auth.type === 'SCHOOL_USER' && ROLES.has(auth.role) && auth.role !== 'STUDENT' && auth.schoolId && auth.userId) {
    return {
      role: auth.role,
      actorType: 'SCHOOL_USER',
      schoolId: String(auth.schoolId),
      accountId: String(auth.userId),
      departmentId: auth.departmentId == null ? null : String(auth.departmentId)
    };
  }
  return null;
}

function registerOfflineSyncRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles }) {
  const snapshotRead = require('./snapshot-reads').snapshotReads(pool);
  const teacherOnly = requireSchoolRoles('TEACHER');

  let pendingProbe;
  function checkDatabase() {
    if (!pendingProbe) {
      let timeout;
      pendingProbe = Promise.race([
        pool.query('SELECT 1'),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Database probe timed out')), 3500);
        })
      ]).finally(() => {
        clearTimeout(timeout);
        pendingProbe = null;
      });
    }
    return pendingProbe;
  }

  // Lightweight, public, uncached server + database reachability probe.
  app.get('/api/offline/reachability', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const offlineSigningConfigured = Boolean(issuerPublicKeyJwk());
    try {
      await checkDatabase();
      return res.json({
        ok: true,
        dbAvailable: true,
        offlineSigningConfigured,
        serverTime: new Date().toISOString(),
        serverDate: manilaDate()
      });
    } catch {
      return res.status(503).json({
        ok: false,
        dbAvailable: false,
        offlineSigningConfigured,
        serverTime: new Date().toISOString()
      });
    }
  });

  // Share simultaneous reads of identical school context. Each request still
  // authenticates independently and loads its account-scoped snapshot.
  const pendingSchoolContexts = new Map();

  // Coalesce only overlapping requests with the same freshly authenticated
  // identity and projection inputs. Never retain a completed snapshot.
  const pendingSnapshots = new Map();
  const pendingQrReceiptLookups = new Map();

  // Role-scoped minimum-necessary read-only offline snapshot for all seven school roles.
  app.get('/api/offline/snapshot', authenticateSchoolClient, async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    const actor = actorIdentity(req.auth);
    if (!actor) {
      return res.status(403).json({ error: 'This account is not eligible for offline snapshots.' });
    }
    const today = manilaDate();
    const { displayName, username, teacherDesignations, gradeLevel, section } = req.auth;
    const projection = { displayName, username, teacherDesignations, gradeLevel, section };
    const key = JSON.stringify([actor, today, projection]);

    async function buildSnapshot(auth) {
      const audience = ['STUDENT', 'PARENT'].includes(actor.role) ? ['ALL_USERS'] : ['ALL_USERS', 'SCHOOL_STAFF'];
      const schoolContextSql = includeMemoranda =>
        `SELECT s.school_id AS "schoolId", s.school_code AS "schoolCode", s.school_name AS "schoolName",
                s.brand_color AS "brandColor", (s.logo_data IS NOT NULL) AS "hasLogo",
                (
                  SELECT row_to_json(calendar)
                  FROM (
                    SELECT e.exception_type AS type, e.title,
                           to_char(e.dismissal_time, 'HH24:MI') AS "dismissalTime",
                           to_char(e.resumption_time, 'HH24:MI') AS "resumptionTime",
                           to_char(e.suspension_time, 'HH24:MI') AS "suspensionTime",
                           COALESCE(array_agg(ep.period_id) FILTER (WHERE ep.period_id IS NOT NULL), '{}') AS "periodIds"
                    FROM school_calendar_exceptions e
                    LEFT JOIN school_calendar_exception_periods ep
                      ON ep.school_id=e.school_id AND ep.exception_id=e.exception_id
                    WHERE e.school_id=s.school_id AND e.calendar_date=$2::date
                    GROUP BY e.exception_id, e.exception_type, e.title, e.dismissal_time, e.suspension_time, e.resumption_time
                    ORDER BY e.created_at DESC LIMIT 1
                  ) calendar
                ) AS "calendarException",
                COALESCE((
                  SELECT json_agg(days ORDER BY days.weekday)
                  FROM (
                    SELECT weekday, is_operating_day AS "isOperatingDay"
                    FROM school_operating_days WHERE school_id=s.school_id
                  ) days
                ), '[]'::json) AS "operatingDays"${includeMemoranda ? `,
                COALESCE((
                  SELECT json_agg(memo)
                  FROM (
                    SELECT m.memo_id AS "memoId", m.title, m.summary, m.category, m.audience,
                           to_char(m.effective_date, 'YYYY-MM-DD') AS "effectiveDate",
                           to_char(m.end_date, 'YYYY-MM-DD') AS "endDate",
                           m.dtr_hours AS "dtrHours", m.class_period_minutes AS "classPeriodMinutes",
                           to_char(m.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "publishedAt"
                    FROM school_memoranda m
                    WHERE m.school_id=s.school_id AND m.archived_at IS NULL
                      AND m.audience=ANY($3::text[]) AND (m.end_date IS NULL OR m.end_date >= $2::date)
                    ORDER BY m.published_at DESC, m.memo_id LIMIT 20
                  ) memo
                ), '[]'::json) AS "activeMemoranda"` : ''}
         FROM schools s WHERE s.school_id=$1 AND s.active=TRUE LIMIT 1`;
      const contextKey = JSON.stringify([actor.schoolId, today, audience]);
      let contextRequest = pendingSchoolContexts.get(contextKey);
      if (!contextRequest) {
        contextRequest = pool.query(schoolContextSql(true), [actor.schoolId, today, audience]).catch(error => {
          // Core scheduling remains available on older schemas without the memorandum projection.
          if (!['42P01', '42703', '42501'].includes(error.code)) throw error;
          return pool.query(schoolContextSql(false), [actor.schoolId, today]);
        }).finally(() => pendingSchoolContexts.delete(contextKey));
        pendingSchoolContexts.set(contextKey, contextRequest);
      }
      const schoolContext = await contextRequest;
      if (!schoolContext.rowCount) return null;
      const { calendarException, operatingDays, activeMemoranda = [], ...school } = schoolContext.rows[0];
      const todayWeekday = dayOfWeek(today);
      const opDayRow = operatingDays.find(d => Number(d.weekday) === todayWeekday);
      const hasOperatingDays = operatingDays.length > 0;
      const isOperatingDay = opDayRow ? Boolean(opDayRow.isOperatingDay) : true;
      const exceptionPeriodSet = new Set((calendarException?.periodIds || []).map(String));
      const { evaluateClassSchedulePolicy } = require('./attendance-schedule-policy');

      const data = {
        school,
        serverDate: today,
        calendarException,
        operatingDays,
        activeMemoranda,
        readOnly: !['GATE_KEEPER', 'TEACHER', 'STUDENT'].includes(actor.role)
      };

      if (actor.role === 'GATE_KEEPER') {
        const { deriveLeaveStatus, gateVisibleLeave } = require('./staff-approved-leave-status');
        const learners = await pool.query(
          `SELECT s.student_id AS "studentId", s.full_name AS "fullName", s.grade_level AS "gradeLevel",
                  s.section, s.qr_token AS "qrToken", s.photo_path AS "legacyPhotoPath",
                  (s.photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p
                    WHERE p.school_id=s.school_id AND p.subject_kind='STUDENT' AND p.subject_id=s.student_id)) AS "hasPhoto"
           FROM students s
           WHERE s.school_id=$1 AND s.active=TRUE AND s.qr_token IS NOT NULL
           ORDER BY s.grade_level, s.section, s.full_name LIMIT 4000`,
          [actor.schoolId]
        );
        const staff = await pool.query(
          `SELECT su.user_id AS "userId", su.display_name AS "displayName", su.role,
                  su.teacher_designations AS "teacherDesignations",
                  (SELECT d.department_name FROM school_departments d
                    WHERE d.school_id=su.school_id AND d.department_id=su.department_id) AS department,
                  su.teacher_status AS "legacyStatus",
                  to_char(su.leave_start_date, 'YYYY-MM-DD') AS "legacyStart",
                  to_char(su.expected_return_date, 'YYYY-MM-DD') AS "legacyEnd",
                  su.teacher_qr_token AS "qrToken", su.teacher_photo_path AS "legacyPhotoPath",
                  (su.teacher_photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p
                    WHERE p.school_id=su.school_id AND p.subject_kind='STAFF' AND p.subject_id=su.user_id::text)) AS "hasPhoto"
           FROM school_users su
           WHERE su.school_id=$1 AND su.active=TRUE AND su.teacher_qr_token IS NOT NULL
             AND su.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL')
           ORDER BY su.display_name LIMIT 1000`,
          [actor.schoolId]
        );
        // Same-day APPROVED OB/OOO authorizations only (strictly gate-visible projection).
        const obRes = await pool.query(
          `SELECT staff_user_id::text AS "staffUserId", request_id AS "requestId",
                  starts_at AS "startsAt",
                  CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at, completion_at) ELSE ends_at END AS "endsAt",
                  status, purpose, destination
           FROM staff_official_business_requests
           WHERE school_id=$1 AND status='APPROVED'
             AND starts_at < (($2::date + INTERVAL '1 day') AT TIME ZONE 'Asia/Manila')
             AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at, completion_at) ELSE ends_at END) > ($2::date::timestamp AT TIME ZONE 'Asia/Manila')
           ORDER BY starts_at, request_id`,
          [actor.schoolId, today]
        ).catch(() => null);
        // Same-day active approved leaves (strictly gate-safe fields only; never medical/reason).
        const leaveRes = await pool.query(
          `SELECT staff_user_id::text AS "staffUserId",
                  to_char(start_date, 'YYYY-MM-DD') AS "startDate",
                  to_char(end_date, 'YYYY-MM-DD') AS "endDate",
                  leave_session AS "leaveSession",
                  approval_reference AS "approvalReference"
           FROM staff_form48_approved_leaves
           WHERE school_id=$1 AND revoked_at IS NULL
             AND start_date <= $2::date AND end_date >= $2::date
           ORDER BY start_date, end_date`,
          [actor.schoolId, today]
        ).catch(() => null);
        // Same-day baseline verified physical gate movements for offline movement guidance.
        const staffMovesRes = await pool.query(
          `SELECT "staffUserId", "eventType", "occurredAt" FROM (
             SELECT staff_user_id::text AS "staffUserId",
                    CASE WHEN gate_direction='IN' THEN 'TIME_IN' ELSE 'TIME_OUT' END AS "eventType",
                    occurred_at AS "occurredAt", event_id
             FROM staff_attendance_events
             WHERE school_id=$1 AND school_date=$2::date
               AND event_kind='GATE_MOVEMENT' AND verification_status='VERIFIED'
             UNION ALL
             SELECT t.teacher_user_id::text AS "staffUserId",
                    t.event_type AS "eventType", t.occurred_at AS "occurredAt", t.event_id
             FROM teacher_gate_events t
             WHERE t.school_id=$1 AND t.school_date=$2::date AND t.photo_verified=TRUE
               AND NOT EXISTS (
                 SELECT 1 FROM staff_attendance_events e
                 WHERE e.school_id=t.school_id AND e.legacy_gate_event_id=t.event_id
               )
           ) movements ORDER BY "occurredAt", event_id`,
          [actor.schoolId, today]
        ).catch(() => null);
        const learnerMovesRes = await pool.query(
          `SELECT student_id AS "studentId", event_type AS "eventType", occurred_at_device AS "occurredAt"
           FROM attendance_events
           WHERE school_id=$1 AND school_date=$2::date
             AND attendance_scope='SCHOOL' AND sync_status='ACCEPTED'
           ORDER BY occurred_at_device, event_id`,
          [actor.schoolId, today]
        ).catch(() => null);

        const obByStaff = new Map();
        for (const row of obRes?.rows || []) {
          if (row.status !== 'APPROVED') continue;
          const key = String(row.staffUserId);
          if (!obByStaff.has(key)) obByStaff.set(key, []);
          obByStaff.get(key).push({
            requestId: row.requestId,
            startsAt: row.startsAt instanceof Date ? row.startsAt.toISOString() : row.startsAt,
            endsAt: row.endsAt instanceof Date ? row.endsAt.toISOString() : row.endsAt,
            status: 'APPROVED',
            purpose: row.purpose || null,
            destination: row.destination || null
          });
        }
        const leaveByStaff = new Map();
        for (const row of leaveRes?.rows || []) {
          const key = String(row.staffUserId);
          if (!leaveByStaff.has(key)) leaveByStaff.set(key, row);
        }
        const staffMovesById = new Map();
        for (const row of staffMovesRes?.rows || []) {
          const key = String(row.staffUserId);
          if (!staffMovesById.has(key)) staffMovesById.set(key, []);
          staffMovesById.get(key).push({
            eventType: row.eventType,
            occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt
          });
        }
        const learnerMovesById = new Map();
        for (const row of learnerMovesRes?.rows || []) {
          const key = String(row.studentId);
          if (!learnerMovesById.has(key)) learnerMovesById.set(key, []);
          learnerMovesById.get(key).push({
            eventType: row.eventType,
            occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt
          });
        }

        data.directory = {
          schoolDate: today,
          authorizationCoverage: {
            obIncluded: obRes !== null,
            leaveIncluded: leaveRes !== null,
            movementsIncluded: staffMovesRes !== null && learnerMovesRes !== null
          },
          learners: learners.rows.map(r => {
            const moves = learnerMovesById.get(String(r.studentId)) || [];
            return {
              kind: 'STUDENT', id: r.studentId, name: r.fullName,
              gradeLevel: r.gradeLevel, section: r.section,
              badge: 'JHS:' + r.qrToken, hasPhoto: Boolean(r.hasPhoto),
              ...(moves.length ? { todayMovements: moves } : {})
            };
          }),
          staff: staff.rows.map(r => {
            const id = String(r.userId);
            const ob = obByStaff.get(id) || [];
            const officialLeave = leaveByStaff.get(id) || null;
            const leave = leaveRes !== null
              ? gateVisibleLeave(deriveLeaveStatus({
                  schoolDate: today,
                  startDate: officialLeave?.startDate || null,
                  endDate: officialLeave?.endDate || null,
                  leaveSession: officialLeave?.leaveSession || null,
                  approvalReference: officialLeave?.approvalReference || null,
                  legacyStatus: r.legacyStatus || null,
                  legacyStart: r.legacyStart || null,
                  legacyEnd: r.legacyEnd || null
                }))
              : null;
            const activeLeave = leave && ['ACTIVE', 'ON_LEAVE_REVIEW'].includes(leave.status) ? leave : null;
            const moves = staffMovesById.get(id) || [];
            return {
              kind: 'STAFF', id, name: r.displayName, role: r.role,
              ...(r.department ? { department: r.department } : {}),
              ...(Array.isArray(r.teacherDesignations) && r.teacherDesignations.length ? { teacherDesignations: r.teacherDesignations } : {}),
              badge: 'TCH:' + r.qrToken, hasPhoto: Boolean(r.hasPhoto),
              ...(ob.length ? { obAuthorizations: ob } : {}),
              ...(activeLeave ? { leaveStatus: activeLeave } : {}),
              ...(moves.length ? { todayMovements: moves } : {})
            };
          })
        };
        await require('./verified-offline-gate').addGatePhotos(pool,actor.schoolId,data.directory,learners.rows,staff.rows);
      } else if (actor.role === 'TEACHER') {
        const periods = await snapshotRead(
          `SELECT p.period_id AS "periodId", p.grade_level AS "gradeLevel", p.section,
                  COALESCE(sub.subject_name, p.subject_name) AS "subjectName",
                  COALESCE(sub.subject_category, psub.subject_category, 'ACADEMIC_SUBJECT') AS "subjectCategory",
                  p.period_name AS "periodName",
                  p.classroom,
                  to_char(p.effective_from, 'YYYY-MM-DD') AS "effectiveFrom",
                  to_char(p.effective_to, 'YYYY-MM-DD') AS "effectiveTo",
                  to_char(COALESCE(a.start_time, p.start_time), 'HH24:MI') AS "startTime",
                  to_char(COALESCE(a.end_time, p.end_time), 'HH24:MI') AS "endTime",
                  a.adjustment_type AS "adjustmentType",
                  (a.adjustment_id IS NOT NULL) AS "hasScheduleAdjustment",
                  EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=p.school_id AND d.period_id=p.period_id) AS "hasPeriodDays",
                  EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=p.school_id AND d.period_id=p.period_id AND d.weekday=$3) AS "scheduledToday",
                  COALESCE((SELECT array_agg(d.weekday ORDER BY d.weekday) FROM class_period_days d WHERE d.school_id=p.school_id AND d.period_id=p.period_id), '{}') AS "scheduledWeekdays",
                  COALESCE(a.teacher_user_id, cover.substitute_teacher_user_id, regular.teacher_user_id) AS "assignedTeacherUserId",
                  (COALESCE(a.teacher_user_id, cover.substitute_teacher_user_id, regular.teacher_user_id) = $4::uuid) AS "isAssignedTeacher",
                  (
                    EXISTS(SELECT 1 FROM teacher_period_assignments t WHERE t.school_id=p.school_id AND t.period_id=p.period_id AND t.teacher_user_id=$4)
                    OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$4 AND ts.status='ACTIVE' AND $2::date BETWEEN ts.start_date AND ts.end_date)
                    OR COALESCE(a.teacher_user_id=$4, FALSE)
                    OR EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=p.school_id AND ca.adviser_user_id=$4 AND LOWER(BTRIM(ca.grade_level))=LOWER(BTRIM(p.grade_level)) AND LOWER(BTRIM(ca.section))=LOWER(BTRIM(p.section)))
                  ) AS "authorizedToday"
           FROM class_periods p
           LEFT JOIN school_subjects psub ON psub.school_id=p.school_id AND psub.subject_id=p.subject_id
           LEFT JOIN LATERAL (SELECT teacher_user_id FROM teacher_period_assignments t
             WHERE t.school_id=p.school_id AND t.period_id=p.period_id ORDER BY assignment_id LIMIT 1) regular ON TRUE
           LEFT JOIN LATERAL (SELECT substitute_teacher_user_id FROM teacher_period_substitutions t
             WHERE t.school_id=p.school_id AND t.period_id=p.period_id
             AND t.original_teacher_user_id=regular.teacher_user_id AND t.status='ACTIVE'
             AND $2::date BETWEEN t.start_date AND t.end_date ORDER BY created_at DESC LIMIT 1) cover ON TRUE
           LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$2::date
           LEFT JOIN school_subjects sub ON sub.school_id=a.school_id AND sub.subject_id=a.subject_id
           WHERE p.school_id=$1 AND p.active=TRUE
             AND (
               EXISTS(SELECT 1 FROM teacher_period_assignments t WHERE t.school_id=p.school_id AND t.period_id=p.period_id AND t.teacher_user_id=$4)
               OR EXISTS(SELECT 1 FROM teacher_period_substitutions ts WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$4 AND ts.status='ACTIVE' AND $2::date BETWEEN ts.start_date AND ts.end_date)
               OR EXISTS(SELECT 1 FROM schedule_day_adjustments wa WHERE wa.school_id=p.school_id AND wa.period_id=p.period_id AND wa.teacher_user_id=$4 AND wa.school_date BETWEEN date_trunc('week',$2::date)::date AND (date_trunc('week',$2::date)::date + 6))
               OR EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=p.school_id AND ca.adviser_user_id=$4 AND LOWER(BTRIM(ca.grade_level))=LOWER(BTRIM(p.grade_level)) AND LOWER(BTRIM(ca.section))=LOWER(BTRIM(p.section)))
             )
           ORDER BY COALESCE(a.start_time, p.start_time), p.grade_level, p.section, p.period_id`,
          [actor.schoolId, today, todayWeekday, actor.accountId]
        );
        const adviserRes = await pool.query(
          `SELECT grade_level AS "gradeLevel", section
           FROM class_adviser_assignments
           WHERE school_id=$1 AND adviser_user_id=$2
           ORDER BY grade_level, section`,
          [actor.schoolId, actor.accountId]
        ).catch(() => ({ rows: [] }));
        const adviserAssignments = adviserRes.rows;
        const teacherDesignations = Array.isArray(auth.teacherDesignations) ? auth.teacherDesignations : [];
        const canIncludeQrToken = teacherDesignations.includes('SUBJECT_TEACHER') || teacherDesignations.includes('CLASS_ADVISER');

        // Provision learner rosters for EVERY active assigned period AND every
        // Class Adviser section so switching classes, viewing weekly schedules,
        // or opening advisory sections offline never reports missing rosters.
        const attendancePeriods = periods.rows.filter(p => p.authorizedToday === true &&
          (!p.effectiveFrom || p.effectiveFrom <= today) &&
          (!p.effectiveTo || p.effectiveTo >= today));
        const periodIds = attendancePeriods.map(p => p.periodId);

        const sectionEntries = new Map();
        const addSectionEntry = (gradeLevel, section) => {
          const gl = String(gradeLevel ?? '').trim();
          const sec = section == null ? '' : String(section).trim();
          if (!gl) return;
          const rawKey = `${gradeLevel ?? ''}||${section ?? ''}`;
          if (!sectionEntries.has(rawKey)) sectionEntries.set(rawKey, { gradeLevel: gl, section: sec, rawKey });
        };
        for (const p of attendancePeriods) addSectionEntry(p.gradeLevel, p.section);
        for (const adv of adviserAssignments) addSectionEntry(adv.gradeLevel, adv.section);

        const rosters = {};
        const rosterMeta = {};
        const uniqueLearnerIds = new Set();
        const qrSelect = canIncludeQrToken ? ', s.qr_token AS "qrToken"' : '';
        if (sectionEntries.size) {
          const studentsBySection = await snapshotRead(
            `WITH learners AS MATERIALIZED (
               SELECT s.student_id AS "studentId", s.full_name AS "fullName",
                    s.last_name AS "lastName", s.first_name AS "firstName", s.middle_name AS "middleName",
                    COALESCE(ae.grade_level, s.grade_level) AS "gradeLevel",
                    COALESCE(ae.section, s.section) AS section,
                    s.sex, s.active, (s.photo_path IS NOT NULL) AS "hasPhoto"${qrSelect}
             FROM students s
             LEFT JOIN LATERAL (
               SELECT en.grade_level, en.section FROM student_enrollments en
               JOIN school_years sy ON sy.school_id=en.school_id AND sy.school_year_id=en.school_year_id
               WHERE en.school_id=s.school_id AND en.student_id=s.student_id
                 AND sy.status='ACTIVE' AND en.enrollment_status='ENROLLED'
               ORDER BY en.created_at DESC LIMIT 1
             ) ae ON TRUE
             WHERE s.school_id=$1 AND s.active=TRUE AND s.archived_at IS NULL
             )
             SELECT wanted."rawKey", COALESCE(roster.students, '[]'::json) AS students
             FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS ("rawKey" text, "gradeLevel" text, section text))
             WITH ORDINALITY AS wanted
             CROSS JOIN LATERAL (
               SELECT json_agg(member) AS students FROM (
                 SELECT learner.* FROM learners learner
                 WHERE regexp_replace(LOWER(BTRIM(learner."gradeLevel")), '^grade\\s*', '') =
                       regexp_replace(LOWER(BTRIM(wanted."gradeLevel")), '^grade\\s*', '')
                   AND (wanted.section='' OR
                        regexp_replace(LOWER(BTRIM(learner.section)), '[\\s._-]+', '', 'g') =
                        regexp_replace(LOWER(BTRIM(wanted.section)), '[\\s._-]+', '', 'g'))
                 ORDER BY COALESCE(NULLIF(learner."lastName",''), learner."fullName"),
                          COALESCE(NULLIF(learner."firstName",''), learner."fullName"), learner."studentId"
                 LIMIT 1000
               ) member
             ) roster
             ORDER BY wanted.ordinality`,
            [actor.schoolId, JSON.stringify([...sectionEntries.values()])]
          );
          for (const { rawKey, students } of studentsBySection.rows) {
            rosters[rawKey] = students;
            rosterMeta[rawKey] = {
              provisioned: true,
              enrolledCount: students.length,
              genuinelyEmpty: students.length === 0,
              gradeWide: !sectionEntries.get(rawKey).section
            };
            for (const st of students) uniqueLearnerIds.add(st.studentId);
          }
        }
        let marks = [], finalizations = [], qrMarks = [];
        if (periodIds.length) {
          const attendance = await pool.query(
            `WITH marks AS (
               SELECT period_id AS "periodId", student_id AS "studentId", status, note, revision::int AS revision
               FROM manual_attendance_marks
               WHERE school_id=$1 AND school_date=$2::date AND period_id = ANY($3::uuid[])
               ORDER BY period_id, student_id
             ), finalizations AS (
               SELECT period_id AS "periodId", finalized, roster_count AS "rosterCount",
                      to_char(finalized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "finalizedAt"
               FROM class_attendance_finalizations
               WHERE school_id=$1 AND school_date=$2::date AND period_id = ANY($3::uuid[])
               ORDER BY period_id
             ), qr_marks AS (
               SELECT DISTINCT ON (e.period_id, e.student_id)
                      e.period_id AS "periodId", e.student_id AS "studentId",
                      CASE WHEN e.late THEN 'LATE' ELSE 'PRESENT' END AS status
               FROM attendance_events e
               WHERE e.school_id=$1 AND e.school_date=$2::date AND e.period_id = ANY($3::uuid[])
                 AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
                 AND COALESCE(e.sync_status, 'ACCEPTED')='ACCEPTED'
               ORDER BY e.period_id, e.student_id, e.occurred_at_device ASC, e.event_id ASC
             )
             SELECT COALESCE((SELECT json_agg(marks) FROM marks), '[]'::json) AS marks,
                    COALESCE((SELECT json_agg(finalizations) FROM finalizations), '[]'::json) AS finalizations,
                    COALESCE((SELECT json_agg(qr_marks) FROM qr_marks), '[]'::json) AS "qrMarks"`,
            [actor.schoolId, today, periodIds]
          );
          ({ marks, finalizations, qrMarks } = attendance.rows[0] || { marks, finalizations, qrMarks });
        }
        const finalizedMap = new Set(finalizations.filter(f => f.finalized).map(f => String(f.periodId)));
        const enrichedPeriods = periods.rows.map(p => ({
          ...p,
          weekdays: Array.isArray(p.scheduledWeekdays) ? p.scheduledWeekdays : [],
          schedulePolicy: p.authorizedToday !== true ? {
            eligible: false, code: 'NOT_ASSIGNED_TODAY',
            statusLabel: 'Not assigned today',
            reason: 'This class is visible in your weekly schedule, but you are not assigned to record attendance for it today.',
            shortened: false, specialClass: false
          } : evaluateClassSchedulePolicy({
            date: today,
            serverDate: today,
            finalized: finalizedMap.has(String(p.periodId)),
            effectiveFrom: p.effectiveFrom,
            effectiveTo: p.effectiveTo,
            effectiveStartTime: p.startTime,
            effectiveEndTime: p.endTime,
            adjustmentType: p.adjustmentType,
            hasScheduleAdjustment: Boolean(p.hasScheduleAdjustment),
            hasPeriodDays: Boolean(p.hasPeriodDays),
            scheduledWeekday: Boolean(p.scheduledToday),
            scheduledWeekdays: Array.isArray(p.scheduledWeekdays) ? p.scheduledWeekdays : [],
            hasOperatingDays,
            isOperatingDay,
            calendarException,
            exceptionAllowsPeriod: exceptionPeriodSet.has(String(p.periodId))
          })
        }));
        // Provision role-scoped JHS ECR snapshot (read-only cache for encrypted
        // offline draft encoding; official grade submission remains strictly online).
        let jhsEcr = null;
        try {
          const syRes = await pool.query(
            "SELECT school_year_id AS id, school_year_label AS label, extract(year from start_date)::int AS start FROM school_years WHERE school_id=$1 AND status='ACTIVE' LIMIT 1",
            [actor.schoolId]
          );
          const activeYear = syRes.rows[0] || null;
          if (activeYear) {
            const { loadSubjectEvidence, resolveLedgerKey } = require('./academic-subject-identity');
            const { standard } = require('./jhs-ecr');
            const { components } = require('./public/jhs-grade-policy');
            const { resolveEffectiveCategory, isAcademicSubject } = require('./public/subject-classification');
            const ecrClassRes = await pool.query(
              `SELECT DISTINCT scoped.* FROM (
                 SELECT p.grade_level AS grade, p.section,
                      trim(coalesce(nullif(trim(p.subject_name),''), p.period_name)) AS subject,
                      p.department_id AS dept, p.subject_id::text AS "subjectId",
                      d.department_name AS "departmentName",
                      s.subject_category AS "catalogSubjectCategory",
                      EXISTS(SELECT 1 FROM teacher_period_assignments a WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$2) AS teaches,
                      EXISTS(SELECT 1 FROM class_adviser_assignments a WHERE a.school_id=p.school_id AND a.grade_level=p.grade_level AND a.section=p.section AND a.adviser_user_id=$2) AS advises
               FROM class_periods p
               LEFT JOIN school_departments d ON d.school_id=p.school_id AND d.department_id=p.department_id
               LEFT JOIN school_subjects s ON s.school_id=p.school_id AND s.subject_id=p.subject_id
               WHERE p.school_id=$1 AND p.active=TRUE AND p.department_id IS NOT NULL
                 AND p.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'
               ) scoped
               WHERE scoped.teaches OR scoped.advises
               ORDER BY scoped.grade, scoped.section, scoped.subject`,
              [actor.schoolId, actor.accountId]
            );
            const dedupedClasses = [];
            for (const row of ecrClassRes.rows) {
              if (!row.teaches && !row.advises) continue;
              const subjectCategory = resolveEffectiveCategory({
                subjectCategory: row.catalogSubjectCategory || row.subjectCategory || null,
                subjectName: row.subject,
                hasAuthoritativeCatalog: Boolean(row.subjectId && (row.catalogSubjectCategory || row.subjectCategory))
              });
              const prev = dedupedClasses.find(x =>
                x.grade === row.grade && x.section === row.section && x.subject === row.subject &&
                x.dept === row.dept && x.subjectId === row.subjectId
              );
              if (prev) {
                prev.teaches ||= Boolean(row.teaches);
                prev.advises ||= Boolean(row.advises);
              } else {
                dedupedClasses.push({ ...row, subjectCategory, teaches: Boolean(row.teaches), advises: Boolean(row.advises) });
              }
            }
            const policyVersion = activeYear.start >= 2026 ? 'DO-015-2026' : null;
            const ecrRosters = {};
            const ecrRecords = {};
            const ecrClasses = [];
            if (dedupedClasses.length) {
              const uniqueSecPairs = [...new Map(dedupedClasses.map(c => [`${c.grade}||${c.section}`, c])).values()];
              const academicClasses = dedupedClasses.filter(c => isAcademicSubject(c.subjectCategory));
              const uniqueRuleScopes = [...new Map(academicClasses.filter(c => c.dept).map(c => [JSON.stringify([c.grade, c.dept]), c])).values()];
              const uniqueRecScopes = [...new Map(academicClasses.filter(c => c.dept).map(c => [JSON.stringify([c.grade, c.section, c.dept]), c])).values()];
              const [evidence, rosterEntries, ruleEntries, recordEntries] = await Promise.all([
                loadSubjectEvidence(pool, actor.schoolId),
                Promise.all(uniqueSecPairs.map(async c => {
                  const secKey = `${c.grade}||${c.section}`;
                  const rRes = await pool.query(
                    `SELECT s.student_id AS id, s.full_name AS name, s.sex
                     FROM student_enrollments e JOIN students s USING(school_id, student_id)
                     WHERE e.school_id=$1 AND e.school_year_id=$2 AND e.grade_level=$3 AND e.section=$4
                       AND e.enrollment_status='ENROLLED' AND s.active=TRUE
                     ORDER BY s.full_name, s.student_id LIMIT 500`,
                    [actor.schoolId, activeYear.id, c.grade, c.section]
                  );
                  return [secKey, rRes.rows];
                })),
                Promise.all(uniqueRuleScopes.map(async c => {
                  const ruleScope = JSON.stringify([c.grade, c.dept]);
                  const ruleRes = await pool.query(
                    'SELECT subject, weights, rule_name, guideline FROM jhs_grading_rules WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND department_id=$4',
                    [actor.schoolId, activeYear.id, c.grade, c.dept]
                  );
                  return [ruleScope, ruleRes.rows];
                })),
                Promise.all(uniqueRecScopes.map(async c => {
                  const recScope = JSON.stringify([c.grade, c.section, c.dept]);
                  const recRes = await pool.query(
                    'SELECT subject, term, activities, revision, submitted FROM jhs_class_records WHERE school_id=$1 AND year_id=$2 AND grade=$3 AND section=$4 AND department_id=$5',
                    [actor.schoolId, activeYear.id, c.grade, c.section, c.dept]
                  );
                  return [recScope, recRes.rows];
                }))
              ]);
              const rostersBySec = new Map(rosterEntries);
              const rulesByGradeDepartment = new Map(ruleEntries);
              const recordsBySectionDepartment = new Map(recordEntries);
              for (const cls of dedupedClasses) {
                const secKey = `${cls.grade}||${cls.section}`;
                if (!ecrRosters[secKey]) {
                  ecrRosters[secKey] = rostersBySec.get(secKey) || [];
                }
                if (!isAcademicSubject(cls.subjectCategory)) {
                  for (const term of [1, 2, 3]) {
                    const recKey = `${activeYear.id}|${cls.grade}|${cls.section}|${cls.dept}|${cls.subjectId || cls.subject}|${term}`;
                    ecrRecords[recKey] = {
                      revision: 0,
                      activities: [],
                      submitted: null,
                      weights: null,
                      requiresAcademicGrades: false,
                      subjectCategory: cls.subjectCategory,
                      catalogSubjectId: cls.subjectId || null,
                      canonicalSubjectName: cls.subject,
                      policyVersion
                    };
                  }
                  ecrClasses.push({ ...cls, weights: null, requiresAcademicGrades: false, catalogSubjectId: cls.subjectId || null, canonicalSubjectName: cls.subject, policyVersion });
                  continue;
                }
                let weights = null, catalogSubjectId = cls.subjectId || null, canonicalSubjectName = cls.subject;
                try {
                  const ruleScope = JSON.stringify([cls.grade, cls.dept]);
                  const ruleRows = rulesByGradeDepartment.get(ruleScope) || [];
                  const rm = resolveLedgerKey(evidence, cls, ruleRows);
                  catalogSubjectId = rm.id || catalogSubjectId;
                  canonicalSubjectName = rm.subject || canonicalSubjectName;
                  if (!isAcademicSubject(rm.subjectCategory || cls.subjectCategory)) {
                    ecrClasses.push({ ...cls, subjectCategory: rm.subjectCategory || cls.subjectCategory, weights: null, requiresAcademicGrades: false, catalogSubjectId, canonicalSubjectName, policyVersion });
                    continue;
                  }
                  const stdWeights = [...new Map(rm.names.map(n => standard(n)).filter(Boolean).map(w => [JSON.stringify(w), w])).values()];
                  weights = activeYear.start >= 2026 ? (rm.row?.weights || (stdWeights.length === 1 ? stdWeights[0] : null)) : null;
                  const recordScope = JSON.stringify([cls.grade, cls.section, cls.dept]);
                  const recRows = recordsBySectionDepartment.get(recordScope) || [];
                  for (const term of [1, 2, 3]) {
                    const termRows = recRows.filter(x => Number(x.term) === term);
                    const recMatch = resolveLedgerKey(evidence, cls, termRows);
                    const rec = recMatch.row || { activities: [], revision: 0, submitted: null };
                    const recKey = `${activeYear.id}|${cls.grade}|${cls.section}|${cls.dept}|${cls.subjectId || cls.subject}|${term}`;
                    ecrRecords[recKey] = {
                      revision: rec.revision,
                      // Privacy boundary: advisory-only rows never expose another teacher's draft activities.
                      activities: cls.teaches ? (rec.activities || []) : [],
                      submitted: rec.submitted || null,
                      weights,
                      requiresAcademicGrades: true,
                      subjectCategory: cls.subjectCategory,
                      catalogSubjectId: recMatch.id || catalogSubjectId,
                      canonicalSubjectName: recMatch.subject || canonicalSubjectName,
                      policyVersion
                    };
                  }
                } catch {
                  // Conflicting subject identity stays online-only for review.
                  continue;
                }
                ecrClasses.push({ ...cls, weights, requiresAcademicGrades: true, catalogSubjectId, canonicalSubjectName, policyVersion });
              }
            }
            jhsEcr = { year: activeYear, policyVersion, components: [...components], classes: ecrClasses, rosters: ecrRosters, records: ecrRecords };
          }
        } catch {
          jhsEcr = null;
        }

        const expectedKeys = [...sectionEntries.keys()];
        data.teacher = {
          displayName: auth.displayName || auth.username || 'Teacher',
          teacherDesignations,
          adviserAssignments,
          periods: enrichedPeriods,
          rosters,
          rosterMeta,
          provisioningSummary: {
            totalPeriods: enrichedPeriods.length,
            expectedRosterKeys: expectedKeys.length,
            provisionedRosterKeys: Object.keys(rosters).length,
            totalCachedLearners: uniqueLearnerIds.size,
            complete: expectedKeys.every(k => rosterMeta[k]?.provisioned === true && Array.isArray(rosters[k]))
          },
          todayMarks: marks,
          todayQrMarks: qrMarks,
          finalizations,
          jhsEcr
        };
      } else if (actor.role === 'STUDENT') {
        const st = await pool.query(
          `SELECT s.student_id AS "studentId", s.full_name AS "fullName",
                  COALESCE(ae.grade_level, s.grade_level) AS "gradeLevel",
                  COALESCE(ae.section, s.section) AS section,
                  prog.program_code AS "specialProgramCode",
                  prog.program_name AS "specialProgramName"
           FROM students s
           LEFT JOIN LATERAL (
             SELECT en.enrollment_id, en.grade_level, en.section FROM student_enrollments en
             JOIN school_years sy ON sy.school_id=en.school_id AND sy.school_year_id=en.school_year_id
             WHERE en.school_id=s.school_id AND en.student_id=s.student_id
               AND sy.status='ACTIVE' AND en.enrollment_status='ENROLLED'
             ORDER BY en.created_at DESC LIMIT 1
           ) ae ON TRUE
           LEFT JOIN LATERAL (
             SELECT pt.program_code, pt.program_name
             FROM student_special_programs sp
             JOIN special_program_types pt ON pt.school_id=sp.school_id AND pt.program_type_id=sp.program_type_id
             WHERE sp.school_id=s.school_id AND sp.enrollment_id=ae.enrollment_id
               AND sp.is_primary=TRUE AND sp.status='ACTIVE'
             LIMIT 1
           ) prog ON TRUE
           WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE LIMIT 1`,
          [actor.schoolId, actor.studentId]
        );
        const profile = st.rows[0] || {
          studentId: actor.studentId,
          fullName: auth.displayName || 'Learner',
          gradeLevel: auth.gradeLevel || null,
          section: auth.section || null
        };
        const history = await pool.query(
          `SELECT e.event_id AS "eventId", e.attendance_scope AS scope, e.event_type AS "eventType",
                  e.school_date::text AS "schoolDate", e.occurred_at_device AS "occurredAt",
                  e.late, p.subject_name AS "subjectName", p.period_name AS "periodName"
           FROM attendance_events e
           LEFT JOIN class_periods p ON p.school_id=e.school_id AND p.period_id=e.period_id
           WHERE e.school_id=$1 AND e.student_id=$2 AND e.sync_status='ACCEPTED'
           ORDER BY e.occurred_at_device DESC LIMIT 40`,
          [actor.schoolId, actor.studentId]
        );
        data.student = {
          profile,
          recentAttendance: history.rows,
          offlineQrIssuerPublicKey: issuerPublicKeyJwk()
        };
      } else if (actor.role === 'PARENT') {
        // Use one statement snapshot for the approved links and their attendance.
        // A concurrently revoked link must never be used for a second read.
        const parent = await pool.query(
          `WITH children AS (
             SELECT s.student_id AS "studentId", s.full_name AS "fullName",
                  COALESCE(ae.grade_level, s.grade_level) AS "gradeLevel",
                  COALESCE(ae.section, s.section) AS section,
                  l.relationship,
                  (SELECT COUNT(*)::int FROM attendance_events te
                   WHERE te.school_id=s.school_id AND te.student_id=s.student_id
                     AND te.school_date=$3::date AND te.event_type='TIME_IN' AND te.sync_status='ACCEPTED') AS "todayTimeIns"
           FROM parent_student_links l
           JOIN students s ON s.school_id=l.school_id AND s.student_id=l.student_id AND s.active=TRUE
           LEFT JOIN LATERAL (
             SELECT en.grade_level, en.section FROM student_enrollments en
             JOIN school_years sy ON sy.school_id=en.school_id AND sy.school_year_id=en.school_year_id
             WHERE en.school_id=s.school_id AND en.student_id=s.student_id
               AND sy.status='ACTIVE' AND en.enrollment_status='ENROLLED'
             ORDER BY en.created_at DESC LIMIT 1
           ) ae ON TRUE
           WHERE l.school_id=$1 AND l.parent_user_id=$2 AND l.status='APPROVED'
           ORDER BY s.full_name, s.student_id LIMIT 20
           ), events AS (
             SELECT e.student_id AS "studentId", e.attendance_scope AS scope, e.event_type AS "eventType",
                    e.school_date::text AS "schoolDate", e.occurred_at_device AS "occurredAt",
                    e.late, p.subject_name AS "subjectName", p.period_name AS "periodName"
             FROM attendance_events e
             JOIN children c ON c."studentId"=e.student_id
             LEFT JOIN class_periods p ON p.school_id=e.school_id AND p.period_id=e.period_id
             WHERE e.school_id=$1 AND e.sync_status='ACCEPTED'
             ORDER BY e.occurred_at_device DESC, e.event_id LIMIT 60
           )
           SELECT COALESCE((SELECT json_agg(children) FROM children), '[]'::json) AS children,
                  COALESCE((SELECT json_agg(events) FROM events), '[]'::json) AS events`,
          [actor.schoolId, actor.accountId, today]
        );
        const { children, events } = parent.rows[0];
        data.parent = {
          displayName: auth.displayName || 'Parent',
          children,
          recentEvents: events.map(event => ({
            ...event,
            occurredAt: new Date(event.occurredAt)
          }))
        };
      } else if (actor.role === 'DEPARTMENT_HEAD') {
        const dept = actor.departmentId ? await pool.query(
          'SELECT department_id AS "departmentId", department_name AS "departmentName", department_code AS "departmentCode" FROM school_departments WHERE school_id=$1 AND department_id=$2 LIMIT 1',
          [actor.schoolId, actor.departmentId]
        ) : { rows: [] };
        const staff = actor.departmentId ? await pool.query(
          `SELECT user_id AS "userId", display_name AS "displayName", role, teacher_status AS "teacherStatus"
           FROM school_users
           WHERE school_id=$1 AND department_id=$2 AND active=TRUE
           ORDER BY display_name LIMIT 200`,
          [actor.schoolId, actor.departmentId]
        ) : { rows: [] };
        const todayPresent = actor.departmentId ? await pool.query(
          `SELECT COUNT(DISTINCT e.staff_user_id)::int AS count
           FROM staff_attendance_events e
           JOIN school_users su ON su.school_id=e.school_id AND su.user_id=e.staff_user_id
           WHERE e.school_id=$1 AND su.department_id=$2 AND e.school_date=$3::date AND e.verification_status='VERIFIED'`,
          [actor.schoolId, actor.departmentId, today]
        ).catch(() => ({ rows: [{ count: 0 }] })) : { rows: [{ count: 0 }] };
        let deptJhsEcr = null;
        if (actor.departmentId) {
          try {
            const syRes = await pool.query(
              "SELECT school_year_id AS id, school_year_label AS label, extract(year from start_date)::int AS start FROM school_years WHERE school_id=$1 AND status='ACTIVE' LIMIT 1",
              [actor.schoolId]
            );
            const activeYear = syRes.rows[0] || null;
            if (activeYear) {
              const { loadSubjectEvidence, resolveLedgerKey } = require('./academic-subject-identity');
              const { standard, learningAreas } = require('./jhs-ecr');
              const { components } = require('./public/jhs-grade-policy');
              const { resolveEffectiveCategory, isAcademicSubject } = require('./public/subject-classification');
              const clsRes = await pool.query(
                `SELECT DISTINCT p.grade_level AS grade, p.section,
                        trim(coalesce(nullif(trim(p.subject_name),''), p.period_name)) AS subject,
                        p.department_id AS dept, p.subject_id::text AS "subjectId",
                        d.department_name AS "departmentName",
                        s.subject_category AS "catalogSubjectCategory"
                 FROM class_periods p
                 LEFT JOIN school_departments d ON d.school_id=p.school_id AND d.department_id=p.department_id
                 LEFT JOIN school_subjects s ON s.school_id=p.school_id AND s.subject_id=p.subject_id
                 WHERE p.school_id=$1 AND p.active=TRUE AND p.department_id=$2
                   AND p.grade_level ~* '^(Grade *|G)?(7|8|9|10)$'
                 ORDER BY p.grade_level, p.section, subject`,
                [actor.schoolId, actor.departmentId]
              );
              const evidence = clsRes.rows.length ? await loadSubjectEvidence(pool, actor.schoolId, actor.departmentId) : null;
              const allRuleRows = clsRes.rows.length ? (await pool.query(
                'SELECT grade, subject, weights, rule_name, guideline FROM jhs_grading_rules WHERE school_id=$1 AND year_id=$2 AND department_id=$3',
                [actor.schoolId, activeYear.id, actor.departmentId]
              )).rows : [];
              const rulesByGrade = new Map();
              for (const r of allRuleRows) {
                if (!rulesByGrade.has(r.grade)) rulesByGrade.set(r.grade, []);
                rulesByGrade.get(r.grade).push(r);
              }
              const ecrClasses = [];
              const ecrRecords = {};
              for (const cls of clsRes.rows) {
                const subjectCategory = resolveEffectiveCategory({
                  subjectCategory: cls.catalogSubjectCategory || cls.subjectCategory || null,
                  subjectName: cls.subject,
                  hasAuthoritativeCatalog: Boolean(cls.subjectId && (cls.catalogSubjectCategory || cls.subjectCategory))
                });
                if (!isAcademicSubject(subjectCategory)) {
                  for (const term of [1, 2, 3]) {
                    const recKey = `${activeYear.id}|${cls.grade}|${cls.section}|${cls.dept}|${cls.subjectId || cls.subject}|${term}`;
                    ecrRecords[recKey] = { weights: null, ruleName: null, guideline: null, subjectCategory, requiresAcademicGrades: false };
                  }
                  ecrClasses.push({ ...cls, subjectCategory, requiresAcademicGrades: false, teaches: false, advises: false });
                  continue;
                }
                try {
                  const ruleRows = rulesByGrade.get(cls.grade) || [];
                  const rm = resolveLedgerKey(evidence, cls, ruleRows);
                  const stdAreas = [...new Map(rm.names.map(n => {
                    const w = standard(n);
                    if (!w) return null;
                    const found = learningAreas.find(a => JSON.stringify(a.weights) === JSON.stringify(w) && [a.name, ...(a.aliases || [])].some(al => al.toLowerCase() === n.trim().toLowerCase().replace(/\s*(?:grade\s*|g)?(?:7|8|9|10)$/, '').replace(/\s+/g, ' ').trim()));
                    return found ? [found.name, found] : null;
                  }).filter(Boolean)).values()];
                  const defaultArea = stdAreas.length === 1 ? stdAreas[0] : null;
                  const rule = rm.row;
                  const weights = activeYear.start >= 2026 ? (rule?.weights || defaultArea?.weights || null) : null;
                  const ruleName = rule ? (rule.rule_name || 'Previously confirmed rule') : defaultArea?.name;
                  const guideline = rule ? rule.guideline : (defaultArea ? 'DepEd Order No. 015, s. 2026' : null);
                  for (const term of [1, 2, 3]) {
                    const recKey = `${activeYear.id}|${cls.grade}|${cls.section}|${cls.dept}|${cls.subjectId || cls.subject}|${term}`;
                    ecrRecords[recKey] = { weights, ruleName, guideline, subjectCategory, requiresAcademicGrades: true };
                  }
                  ecrClasses.push({ ...cls, subjectCategory, requiresAcademicGrades: true, teaches: false, advises: false });
                } catch {
                  continue;
                }
              }
              deptJhsEcr = {
                year: activeYear,
                head: true,
                components: [...components],
                learningAreas: learningAreas.map(({ name, weights }) => ({ name, weights })),
                classes: ecrClasses,
                records: ecrRecords
              };
            }
          } catch {
            deptJhsEcr = null;
          }
        }
        data.departmentHead = {
          displayName: auth.displayName || 'Department Head',
          department: dept.rows[0] || null,
          staffCount: staff.rows.length,
          verifiedStaffToday: todayPresent.rows[0]?.count || 0,
          staff: staff.rows,
          jhsEcr: deptJhsEcr
        };
      } else if (actor.role === 'SCHOOL_ADMIN') {
        const summary = await pool.query(
          `SELECT
             (SELECT COUNT(*)::int FROM students WHERE school_id=$1 AND active=TRUE) AS "activeStudents",
             (SELECT COUNT(*)::int FROM school_users WHERE school_id=$1 AND active=TRUE AND role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL','GATE_KEEPER')) AS "activeStaff",
             (SELECT COUNT(*)::int FROM offline_gate_observations WHERE school_id=$1 AND status IN ('REVIEW_REQUIRED','INVALID_BADGE')) AS "pendingGateReviews",
             (SELECT COUNT(DISTINCT student_id)::int FROM attendance_events WHERE school_id=$1 AND school_date=$2::date AND sync_status='ACCEPTED') AS "learnersSeenToday"`,
          [actor.schoolId, today]
        );
        data.schoolAdmin = {
          displayName: auth.displayName || 'School Administrator',
          ...summary.rows[0]
        };
      } else if (actor.role === 'PRINCIPAL') {
        const summary = await pool.query(
          `SELECT
             (SELECT COUNT(*)::int FROM students WHERE school_id=$1 AND active=TRUE) AS "activeStudents",
             (SELECT COUNT(*)::int FROM school_users WHERE school_id=$1 AND active=TRUE AND role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL','GATE_KEEPER')) AS "activeStaff",
             (SELECT COUNT(DISTINCT student_id)::int FROM attendance_events WHERE school_id=$1 AND school_date=$2::date AND sync_status='ACCEPTED') AS "learnersSeenToday",
             (SELECT COUNT(*)::int FROM school_departments WHERE school_id=$1 AND active=TRUE) AS "activeDepartments",
             COALESCE((SELECT json_agg(departments) FROM (
               SELECT d.department_id AS "departmentId", d.department_name AS "departmentName",
                      COUNT(su.user_id)::int AS "staffCount"
               FROM school_departments d
               LEFT JOIN school_users su ON su.school_id=d.school_id AND su.department_id=d.department_id AND su.active=TRUE
               WHERE d.school_id=$1 AND d.active=TRUE
               GROUP BY d.department_id, d.department_name
               ORDER BY d.department_name, d.department_id LIMIT 100
             ) departments), '[]'::json) AS departments`,
          [actor.schoolId, today]
        );
        data.principal = {
          displayName: auth.displayName || 'Principal',
          ...summary.rows[0]
        };
      }

      const contentHash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('base64url');
      const etag = `"snap-v2-${contentHash.slice(0, 24)}"`;
      return { data, etag };
    }

    try {
      let pending = pendingSnapshots.get(key);
      if (!pending) {
        pending = buildSnapshot(projection).finally(() => pendingSnapshots.delete(key));
        pendingSnapshots.set(key, pending);
      }
      const snapshot = await pending;
      if (!snapshot) return res.status(403).json({ error: 'School account is inactive.' });
      const { data, etag } = snapshot;
      res.set('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }
      return res.json({
        snapshotVersion: 2,
        role: actor.role,
        schoolId: actor.schoolId,
        accountId: actor.accountId,
        departmentId: actor.departmentId,
        generatedAt: new Date().toISOString(),
        serverDate: today,
        etag,
        data
      });
    } catch (error) {
      console.error('Offline snapshot error:', error.code || error.message);
      return res.status(503).json({ error: 'The school server could not prepare your offline data. Reconnect and try again.' });
    }
  });

  // Durable receipt lookup for interrupted ack recovery.
  app.get('/api/offline/receipts/:operationId', authenticateSchoolClient, async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    const actor = actorIdentity(req.auth);
    if (!actor) return res.status(403).json({ error: 'Not authorized to query sync receipts.' });
    const operationId = String(req.params.operationId || '').trim();
    if (!OP_ID.test(operationId)) return res.status(400).json({ error: 'Invalid operation ID.' });
    try {
      const found = await pool.query(
        `SELECT receipt_id AS "receiptId", operation_id AS "operationId", operation_type AS "operationType",
                CASE operation_type WHEN 'STUDENT_OFFLINE_QR' THEN payload_sha256
                  WHEN 'LUNCH_OFFLINE_QR' THEN payload_sha256
                  WHEN 'JHS_ECR_ACTIVITY' THEN details->>'requestSha256' END AS "payloadSha256",
                outcome, details, received_at AS "receivedAt"
         FROM offline_sync_receipts
         WHERE school_id=$1 AND operation_id=$2 AND actor_type=$3 AND actor_id=$4
         LIMIT 1`,
        [actor.schoolId, operationId, actor.actorType, actor.accountId]
      );
      if (!found.rowCount) return res.json({ confirmed: false });
      return res.json({ confirmed: true, receipt: {
        ...found.rows[0], schoolId: actor.schoolId, accountId: actor.accountId
      } });
    } catch (error) {
      console.error('Offline receipt lookup:', error.code || error.message);
      return res.status(503).json({ error: 'Unable to check server sync receipt.' });
    }
  });

  // Bounded server-signed offline Teacher Class QR grant issuance.
  const qrFeature = require('./school-feature-guard').requireSchoolFeature(pool, 'qr_attendance');
  app.post('/api/class-qr/offline-grant', authenticateSchoolClient, qrFeature, teacherOnly, async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    if (req.auth.type !== 'SCHOOL_USER' || req.auth.mustChangePassword) {
      return res.status(403).json({ error: 'Verified teacher account required.' });
    }
    const { periodId, devicePublicKey } = req.body || {};
    const date = typeof req.body?.schoolDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.schoolDate)
      ? req.body.schoolDate : manilaDate();
    const today = manilaDate();
    if (!UUID.test(String(periodId || ''))) {
      return res.status(400).json({ error: 'Valid class period required.' });
    }
    if (date !== today) {
      return res.status(400).json({ error: 'Offline QR grants can only be issued for the current Manila school date.' });
    }
    try {
      if (await isClassCalendarSuspended(pool, req.auth.schoolId, date)) {
        return res.status(409).json({ error: 'Classes are suspended today. Offline QR grants are disabled.', code: 'CLASSES_SUSPENDED' });
      }
      const finalized = await pool.query(
        'SELECT 1 FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date AND finalized=TRUE LIMIT 1',
        [req.auth.schoolId, periodId, date]
      );
      if (finalized.rowCount) {
        return res.status(409).json({ error: 'Class register is already finalized for today.', code: 'FINALIZED_REGISTER' });
      }
      const { checkServerClassSchedulePolicy } = require('./attendance-schedule-policy');
      const schedulePolicy = await checkServerClassSchedulePolicy(pool, req.auth.schoolId, periodId, date);
      if (schedulePolicy && !schedulePolicy.eligible) {
        return res.status(409).json({ error: schedulePolicy.reason, code: schedulePolicy.code });
      }
      const pRes = await pool.query(
        `SELECT p.period_id, p.grade_level, p.section,
                COALESCE(a.teacher_user_id, cover.substitute_teacher_user_id, regular.teacher_user_id) AS teacher_user_id,
                COALESCE(a.start_time, p.start_time) AS effective_start,
                COALESCE(a.end_time, p.end_time) AS effective_end,
                COALESCE(sub.subject_name, p.subject_name) AS effective_subject,
                a.adjustment_type
         FROM class_periods p
         LEFT JOIN LATERAL (SELECT teacher_user_id FROM teacher_period_assignments t
           WHERE t.school_id=p.school_id AND t.period_id=p.period_id ORDER BY assignment_id LIMIT 1) regular ON TRUE
         LEFT JOIN LATERAL (SELECT substitute_teacher_user_id FROM teacher_period_substitutions t
           WHERE t.school_id=p.school_id AND t.period_id=p.period_id
           AND t.original_teacher_user_id=regular.teacher_user_id AND t.status='ACTIVE'
           AND $3::date BETWEEN t.start_date AND t.end_date ORDER BY created_at DESC LIMIT 1) cover ON TRUE
         LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$3::date
         LEFT JOIN school_subjects sub ON sub.school_id=a.school_id AND sub.subject_id=a.subject_id
         WHERE p.school_id=$1 AND p.period_id=$2 AND p.active=TRUE
           AND (p.effective_from IS NULL OR p.effective_from<=$3::date)
           AND (p.effective_to IS NULL OR p.effective_to>=$3::date)`,
        [req.auth.schoolId, periodId, date]
      );
      const p = pRes.rows[0];
      if (!p || p.adjustment_type === 'CANCEL' || !p.teacher_user_id || !p.section || !p.effective_subject) {
        return res.status(404).json({ error: 'No active scheduled class found for today.', code: 'NOT_SCHEDULED_TODAY' });
      }
      if (String(p.teacher_user_id) !== String(req.auth.userId)) {
        return res.status(403).json({ error: 'Only the assigned teacher may request an offline QR grant for this class.', code: 'NOT_ASSIGNED_TEACHER' });
      }
      const start = manilaTime(date, p.effective_start);
      const end = manilaTime(date, p.effective_end);
      const close = new Date(end.getTime() - 300000);
      if (!(end > start) || close <= start || Date.now() >= close.getTime()) {
        return res.status(409).json({ error: 'The scheduled class QR window has already ended.', code: 'WINDOW_ENDED' });
      }
      const grant = issueOfflineClassQrGrant({
        schoolId: req.auth.schoolId,
        periodId: p.period_id,
        schoolDate: date,
        teacherUserId: req.auth.userId,
        gradeLevel: p.grade_level,
        section: p.section,
        subjectName: p.effective_subject,
        startsAt: start.getTime(),
        closesAt: close.getTime(),
        devicePublicKey,
        privateKey: process.env.ATTENDIGO_OFFLINE_SIGNING_KEY
      });
      return res.json({
        payload: grant.payload,
        signature: grant.signature,
        issuerPublicKey: grant.issuerPublicKey,
        startsAt: start.toISOString(),
        expiresAt: new Date(grant.claims.expiresAt).toISOString(),
        closesAt: close.toISOString()
      });
    } catch (error) {
      if (error instanceof OfflineQrGrantError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('Offline QR grant error:', error.code || error.message);
      return res.status(503).json({ error: 'Offline QR grant is temporarily unavailable.' });
    }
  });

  // Authoritative server verification & idempotent recording of an offline Student QR scan.
  app.post('/api/class-qr/offline-check-in', authenticateSchoolClient, async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    if (req.auth?.type !== 'STUDENT' || req.auth.mustChangePassword) {
      return res.status(403).json({ error: 'Student login and password setup required.' });
    }
    const {
      operationId, grantPayload, grantSignature, tokenPayload, tokenSignature,
      capturedAtDevice, expectedStudentAccountId, expectedSchoolId
    } = req.body || {};
    if ((expectedStudentAccountId && String(expectedStudentAccountId) !== String(req.auth.studentAccountId)) ||
        (expectedSchoolId && String(expectedSchoolId) !== String(req.auth.schoolId))) {
      return res.status(409).json({ error: 'Different student account is active.' });
    }
    if (!OP_ID.test(String(operationId || ''))) {
      return res.status(400).json({ error: 'Valid operation ID is required.' });
    }
    const trustedIssuer = issuerPublicKeyJwk();
    if (!trustedIssuer) {
      return res.status(503).json({ error: 'Offline QR verification is not configured.' });
    }
    const verified = verifyOfflineClassQrToken({
      grantPayload, grantSignature, tokenPayload, tokenSignature,
      trustedIssuer, expectedSchoolId: req.auth.schoolId,
      now: Date.now(), allowPostWindowGraceMs: OFFLINE_CHECKIN_GRACE_MS
    });
    if (!verified) {
      return res.status(400).json({ error: 'Offline class QR grant or signature is invalid, tampered, or expired.' });
    }
    const { grant, token } = verified;
    const payloadHash = crypto.createHash('sha256')
      .update(JSON.stringify({ grantPayload, grantSignature, tokenPayload, tokenSignature }))
      .digest('hex');

    let client;
    try {
      // A committed receipt can be returned without taking the class write lock.
      const receiptKey = JSON.stringify([req.auth.schoolId, req.auth.studentAccountId, operationId]);
      let receiptLookup = pendingQrReceiptLookups.get(receiptKey);
      if (!receiptLookup) {
        receiptLookup = findOfflineQrReceipt(pool, req.auth.schoolId, operationId)
          .finally(() => pendingQrReceiptLookups.delete(receiptKey));
        pendingQrReceiptLookups.set(receiptKey, receiptLookup);
      }
      const committedReceipt = await receiptLookup;
      if (committedReceipt) return sendOfflineQrReplay(res, committedReceipt, req.auth, operationId, payloadHash);

      client = await pool.connect();
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',
        [String(req.auth.schoolId), grant.periodId + '|' + grant.schoolDate]);
      // Another transaction may have committed after the first read.
      const priorReceipt = await findOfflineQrReceipt(client, req.auth.schoolId, operationId);
      if (priorReceipt) {
        await client.query('COMMIT');
        return sendOfflineQrReplay(res, priorReceipt, req.auth, operationId, payloadHash);
      }

      // Enforce finalized register barrier (never overwrite finalized registers).
      const finalized = await client.query(
        'SELECT 1 FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date AND finalized=TRUE',
        [req.auth.schoolId, grant.periodId, grant.schoolDate]
      );
      if (finalized.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Class register is already finalized. Show this pending scan to your teacher for review.',
          code: 'FINALIZED_REGISTER'
        });
      }

      // Enforce school calendar suspension policy against the signed token issuance time
      // so morning check-ins remain valid if classes are suspended later in the afternoon.
      if (await isHistoricalClassQrSuspended(client, req.auth.schoolId, grant.schoolDate, token.issuedAt)) {
        await client.query('ROLLBACK');
        return res.status(410).json({ error: 'Classes were suspended for this class time.' });
      }

      // Enforce period cancellation adjustments for this date.
      const cancelledAdj = await client.query(
        `SELECT 1 FROM schedule_day_adjustments
         WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date AND adjustment_type='CANCEL' LIMIT 1`,
        [req.auth.schoolId, grant.periodId, grant.schoolDate]
      );
      if (cancelledAdj.rowCount) {
        await client.query('ROLLBACK');
        return res.status(410).json({ error: 'This class period was cancelled for this date.' });
      }

      // Enforce active enrollment in the exact class grade/section (with legacy students table fallback).
      const eligible = await client.query(
        `SELECT 1 FROM students st
         LEFT JOIN LATERAL (
           SELECT e.grade_level, e.section FROM student_enrollments e
           JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
           WHERE e.school_id=st.school_id AND e.student_id=st.student_id
             AND e.enrollment_status='ENROLLED' AND sy.status='ACTIVE'
           ORDER BY e.created_at DESC LIMIT 1
         ) ae ON TRUE
         WHERE st.school_id=$1 AND st.student_id=$2 AND st.active=TRUE
           AND (
             LOWER(BTRIM(COALESCE(ae.grade_level, st.grade_level))) = LOWER(BTRIM($3))
             OR regexp_replace(LOWER(BTRIM(COALESCE(ae.grade_level, st.grade_level))), '^grade\\s*', '') = regexp_replace(LOWER(BTRIM($3)), '^grade\\s*', '')
           )
           AND (
             LOWER(BTRIM(COALESCE(ae.section, st.section))) = LOWER(BTRIM($4))
             OR regexp_replace(LOWER(BTRIM(COALESCE(ae.section, st.section))), '[\\s._-]+', '', 'g') = regexp_replace(LOWER(BTRIM($4)), '[\\s._-]+', '', 'g')
           )`,
        [req.auth.schoolId, req.auth.studentId, grant.gradeLevel, grant.section]
      );
      if (!eligible.rowCount) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Student is not enrolled in this class.' });
      }

      // Ensure class_qr_sessions row exists for the preauthorized class period/date.
      const startDate = new Date(grant.startsAt);
      const closeDate = new Date(grant.closesAt);
      const endDate = new Date(grant.closesAt + 300000);
      await client.query(
        `INSERT INTO class_qr_sessions
           (school_id, period_id, school_date, teacher_user_id, grade_level, section, subject_name, starts_at, ends_at, closes_at, secret)
         VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT(school_id, period_id, school_date) DO NOTHING`,
        [
          req.auth.schoolId, grant.periodId, grant.schoolDate, grant.teacherUserId,
          grant.gradeLevel, grant.section, grant.subjectName,
          startDate, endDate, closeDate, crypto.randomBytes(32).toString('hex')
        ]
      );
      const sess = await client.query(
        'SELECT session_id, starts_at, school_date, period_id, closed_at FROM class_qr_sessions WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date',
        [req.auth.schoolId, grant.periodId, grant.schoolDate]
      );
      const session = sess.rows[0];
      if (session?.closed_at && token.issuedAt >= new Date(session.closed_at).getTime()) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'This class QR session was already closed before this offline QR code was issued.',
          code: 'CLASS_QR_SESSION_CLOSED'
        });
      }

      // Determine attendance status from the signed teacher token issuance time (not unverified client clock).
      const attendanceStatus = token.issuedAt <= grant.startsAt + 600000 ? 'PRESENT' : 'LATE';
      const existingCheckin = await client.query(
        'SELECT attendance_status, checked_in_at FROM class_qr_checkins WHERE school_id=$1 AND session_id=$2 AND student_id=$3 LIMIT 1',
        [req.auth.schoolId, session.session_id, req.auth.studentId]
      );
      let outcome = 'ACCEPTED';
      let finalStatus = attendanceStatus;
      let checkedInAt = new Date().toISOString();

      if (existingCheckin.rowCount) {
        outcome = 'DUPLICATE';
        finalStatus = existingCheckin.rows[0].attendance_status;
        checkedInAt = existingCheckin.rows[0].checked_in_at;
      } else {
        const inserted = await client.query(
          `INSERT INTO class_qr_checkins
             (session_id, school_id, student_id, attendance_status, method, recorded_by_user_id, reason)
           VALUES($1,$2,$3,$4,'QR',$5,$6)
           ON CONFLICT(session_id, student_id) DO NOTHING RETURNING checkin_id, checked_in_at`,
          [session.session_id, req.auth.schoolId, req.auth.studentId, attendanceStatus, grant.teacherUserId, 'OFFLINE_SIGNED_GRANT']
        );
        if (inserted.rowCount) {
          checkedInAt = inserted.rows[0].checked_in_at;
          const eventId = crypto.randomUUID();
          const event = await client.query(
            `INSERT INTO attendance_events
               (event_id, school_id, device_id, student_id, attendance_scope, period_id, event_type,
                occurred_at_device, school_date, late, sync_status, metadata)
             VALUES($1,$2,'OFFLINE_CLASS_QR',$3,'CLASS',$4,'TIME_IN',$5,$6::date,$7,'ACCEPTED',$8::jsonb)
             ON CONFLICT DO NOTHING RETURNING event_id`,
            [
              eventId, req.auth.schoolId, req.auth.studentId, grant.periodId,
              new Date(token.issuedAt), grant.schoolDate, attendanceStatus === 'LATE',
              JSON.stringify({
                source: 'OFFLINE_CLASS_QR',
                sessionId: session.session_id,
                operationId,
                teacherUserId: grant.teacherUserId,
                tokenNonce: token.nonce,
                capturedAtDevice: typeof capturedAtDevice === 'string' ? capturedAtDevice.slice(0, 40) : null
              })
            ]
          );
          if (!event.rowCount) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              error: 'A different attendance entry already exists. Show this pending scan to your teacher for review.',
              code: 'POLICY_CONFLICT'
            });
          }
        } else {
          outcome = 'DUPLICATE';
        }
      }

      const receipt = await client.query(
        `INSERT INTO offline_sync_receipts
           (school_id, operation_id, actor_type, actor_id, operation_type, payload_sha256, outcome, details)
         VALUES($1,$2,'STUDENT',$3,'STUDENT_OFFLINE_QR',$4,$5,$6::jsonb)
         RETURNING receipt_id, received_at`,
        [
          req.auth.schoolId, operationId, String(req.auth.studentAccountId), payloadHash, outcome,
          JSON.stringify({ sessionId: session.session_id, periodId: grant.periodId, schoolDate: grant.schoolDate, attendanceStatus: finalStatus })
        ]
      );
      await client.query('COMMIT');
      return res.status(outcome === 'ACCEPTED' ? 201 : 200).json({
        ok: true,
        alreadyRecorded: outcome === 'DUPLICATE',
        outcome,
        status: finalStatus,
        checkedInAt,
        receiptId: receipt.rows[0].receipt_id,
        receivedAt: receipt.rows[0].received_at,
        receipt: receiptProof(req.auth.schoolId, req.auth.studentAccountId, operationId,
          'STUDENT_OFFLINE_QR', receipt.rows[0].receipt_id, outcome, payloadHash)
      });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Offline QR check-in error:', error.code || error.message);
      return res.status(503).json({ error: 'Unable to record offline check-in right now. Keep the pending scan on device.' });
    } finally {
      client?.release();
    }
  });
}

module.exports = { registerOfflineSyncRoutes, manilaDate, actorIdentity };
