'use strict';

const { verifyPassword, rollbackTransaction, logSecurityError } = require('./auth-security');

const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const validText = (value, max = 500) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const SEVERITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const STATUSES = new Set(['OPEN', 'CONTAINED', 'NPC_NOTIFIED', 'SUBJECTS_NOTIFIED', 'CLOSED']);

function registerPrivacyComplianceRoutes(app, pool, auth) {
  const { authenticateSchoolClient, requireSchoolRoles, authenticatePlatform, requirePlatformAdmin } = auth;
  const requireSchoolAdmin = requireSchoolRoles('SCHOOL_ADMIN');

  // RA 10173 Data Subject Access Request (DSAR): tenant-scoped export for one learner.
  app.get('/api/privacy/dsar/student/:studentId', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const studentId = String(req.params.studentId || '').trim();
    if (!studentId || studentId.length > 120) {
      return res.status(400).json({ error: 'Valid student ID is required.' });
    }
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const schoolId = req.auth.schoolId;
      const studentRes = await pool.query(
        `SELECT student_id AS "studentId", lrn, full_name AS "fullName", last_name AS "lastName",
                first_name AS "firstName", middle_name AS "middleName", grade_level AS "gradeLevel",
                section, sex, birth_date AS "birthDate", parent_name AS "parentName", parent_mobile AS "parentMobile",
                father_name AS "fatherName", mother_maiden_name AS "motherMaidenName",
                sf1_guardian_name AS "sf1GuardianName", sf1_address AS "sf1Address",
                active, created_at AS "createdAt"
         FROM students WHERE school_id=$1 AND student_id=$2 LIMIT 1`,
        [schoolId, studentId]
      );
      if (!studentRes.rowCount) return res.status(404).json({ error: 'Student not found in this school.' });

      const [enrollments, attendance, parents, consents] = await Promise.all([
        pool.query(
          `SELECT e.enrollment_id AS "enrollmentId", sy.school_year_label AS "schoolYear", e.grade_level AS "gradeLevel",
                  e.section, e.enrollment_status AS "status", e.enrollment_date AS "enrollmentDate"
           FROM student_enrollments e
           JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
           WHERE e.school_id=$1 AND e.student_id=$2 ORDER BY sy.start_date DESC`,
          [schoolId, studentId]
        ),
        pool.query(
          `SELECT school_date AS "schoolDate", attendance_scope AS scope, event_type AS "eventType",
                  late, occurred_at_device AS "occurredAt"
           FROM attendance_events
           WHERE school_id=$1 AND student_id=$2 AND sync_status='ACCEPTED'
           ORDER BY school_date DESC, occurred_at_device DESC LIMIT 500`,
          [schoolId, studentId]
        ),
        pool.query(
          `SELECT l.link_id AS "linkId", l.relationship, l.status, su.display_name AS "parentName", su.mobile
           FROM parent_student_links l
           JOIN school_users su ON su.school_id=l.school_id AND su.user_id=l.parent_user_id
           WHERE l.school_id=$1 AND l.student_id=$2 ORDER BY l.created_at DESC`,
          [schoolId, studentId]
        ),
        pool.query(
          `SELECT consent_id AS "consentId", subject_type AS "subjectType", consent_purpose AS "consentPurpose",
                  policy_version AS "policyVersion", consented_by_name AS "consentedByName",
                  consented_at AS "consentedAt", withdrawn_at AS "withdrawnAt"
           FROM privacy_consents
           WHERE school_id=$1 AND ((subject_type='STUDENT' AND subject_id=$2) OR (metadata->>'studentId')=$2)
           ORDER BY consented_at DESC`,
          [schoolId, studentId]
        )
      ]);

      await pool.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'PRIVACY_DSAR_STUDENT_EXPORT','student',$3,$4::jsonb)`,
        [schoolId, req.auth.userId, studentId, JSON.stringify({ attendanceRows: attendance.rowCount, enrollments: enrollments.rowCount })]
      );

      return res.json({
        policy: 'RA 10173 Data Subject Access Request Export',
        exportedAt: new Date().toISOString(),
        schoolId,
        student: studentRes.rows[0],
        enrollments: enrollments.rows,
        attendanceSummary: { includedRecords: attendance.rowCount, records: attendance.rows },
        parentLinks: parents.rows,
        consents: consents.rows
      });
    } catch (err) {
      logSecurityError('DSAR student export failed', err);
      return res.status(500).json({ error: 'Could not export learner privacy record.' });
    }
  });

  // RA 10173 individual learner PII anonymization (password-confirmed, preserves aggregate audit/DepEd counts).
  app.post('/api/privacy/dsar/student/:studentId/anonymize', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const studentId = String(req.params.studentId || '').trim();
    const { currentPassword, reason } = req.body || {};
    if (!studentId || studentId.length > 120) {
      return res.status(400).json({ error: 'Valid student ID is required.' });
    }
    if (typeof currentPassword !== 'string' || !currentPassword || !validText(reason, 300)) {
      return res.status(400).json({ error: 'Current administrator password and documented erasure reason are required.' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const adminRes = await client.query(
        `SELECT password_hash FROM school_users WHERE school_id=$1 AND user_id=$2 AND active=TRUE FOR UPDATE`,
        [req.auth.schoolId, req.auth.userId]
      );
      if (!adminRes.rowCount || !await verifyPassword(currentPassword, adminRes.rows[0].password_hash)) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Administrator password verification failed.' });
      }
      const studentRes = await client.query(
        `SELECT student_id FROM students WHERE school_id=$1 AND student_id=$2 FOR UPDATE`,
        [req.auth.schoolId, studentId]
      );
      if (!studentRes.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student not found in this school.' });
      }
      const anonymizedLabel = 'ANONYMIZED LEARNER [' + studentId.slice(-6) + ']';
      await client.query(
        `UPDATE students
         SET full_name=$3, last_name=NULL, first_name=NULL, middle_name=NULL, lrn=NULL,
             birth_date=NULL, parent_name=NULL, parent_mobile='',
             father_name=NULL, mother_maiden_name=NULL, sf1_guardian_name=NULL, sf1_address=NULL,
             active=FALSE, archived_at=COALESCE(archived_at, NOW())
         WHERE school_id=$1 AND student_id=$2`,
        [req.auth.schoolId, studentId, anonymizedLabel]
      );
      await client.query(
        `UPDATE student_accounts SET active=FALSE, updated_at=NOW() WHERE school_id=$1 AND student_id=$2`,
        [req.auth.schoolId, studentId]
      );
      await client.query(
        `UPDATE student_sessions ss SET revoked_at=NOW()
         FROM student_accounts sa
         WHERE ss.school_id=sa.school_id AND ss.student_account_id=sa.student_account_id
           AND sa.school_id=$1 AND sa.student_id=$2 AND ss.revoked_at IS NULL`,
        [req.auth.schoolId, studentId]
      );
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'SCHOOL',$2,'PRIVACY_DSAR_STUDENT_ANONYMIZE','student',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, studentId, JSON.stringify({ reason: reason.trim() })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, studentId, anonymized: true });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('DSAR student anonymization failed', err);
      return res.status(500).json({ error: 'Could not anonymize learner record.' });
    } finally {
      client?.release();
    }
  });

  app.get('/api/privacy/consents', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT consent_id AS "consentId", subject_type AS "subjectType", subject_id AS "subjectId",
                consent_purpose AS "consentPurpose", policy_version AS "policyVersion",
                consented_by_name AS "consentedByName", consented_at AS "consentedAt", withdrawn_at AS "withdrawnAt"
         FROM privacy_consents WHERE school_id=$1 ORDER BY consented_at DESC LIMIT 200`,
        [req.auth.schoolId]
      );
      return res.json({ consents: result.rows });
    } catch (err) {
      logSecurityError('Privacy consent list failed', err);
      return res.status(500).json({ error: 'Could not load privacy consent records.' });
    }
  });

  // Super Admin 72-hour NPC Circular 16-03 Breach Register
  app.get('/api/platform/breach-incidents', authenticatePlatform, requirePlatformAdmin, async (_req, res) => {
    try {
      const result = await pool.query(
        `SELECT i.incident_id AS "incidentId", i.school_id AS "schoolId", s.school_code AS "schoolCode",
                i.title, i.severity, i.status, i.discovered_at AS "discoveredAt",
                i.npc_notification_deadline AS "npcNotificationDeadline",
                i.npc_notified_at AS "npcNotifiedAt", i.subjects_notified_at AS "subjectsNotifiedAt",
                i.affected_data_categories AS "affectedDataCategories",
                i.estimated_affected_subjects AS "estimatedAffectedSubjects",
                i.summary, i.containment_actions AS "containmentActions",
                i.created_at AS "createdAt", i.updated_at AS "updatedAt"
         FROM security_breach_incidents i
         LEFT JOIN schools s ON s.school_id=i.school_id
         ORDER BY i.discovered_at DESC LIMIT 200`
      );
      return res.json({ incidents: result.rows });
    } catch (err) {
      logSecurityError('Breach incident list failed', err);
      return res.status(500).json({ error: 'Could not load breach incident register.' });
    }
  });

  app.post('/api/platform/breach-incidents', authenticatePlatform, requirePlatformAdmin, async (req, res) => {
    const { schoolId = null, title, severity = 'HIGH', summary, containmentActions = '', affectedDataCategories = [], estimatedAffectedSubjects = 0, discoveredAt = null } = req.body || {};
    if (!validText(title, 200) || !validText(summary, 4000) || !SEVERITIES.has(String(severity).toUpperCase())) {
      return res.status(400).json({ error: 'Provide a valid title, summary, and severity (LOW, MEDIUM, HIGH, CRITICAL).' });
    }
    if (schoolId !== null && schoolId !== '' && !isUuid(schoolId)) {
      return res.status(400).json({ error: 'Invalid schoolId.' });
    }
    const count = Number(estimatedAffectedSubjects);
    if (!Number.isInteger(count) || count < 0) {
      return res.status(400).json({ error: 'estimatedAffectedSubjects must be a non-negative integer.' });
    }
    const discovered = discoveredAt && Number.isFinite(Date.parse(discoveredAt)) ? new Date(discoveredAt) : new Date();
    const deadline = new Date(discovered.getTime() + 72 * 60 * 60 * 1000);
    const categories = Array.isArray(affectedDataCategories)
      ? affectedDataCategories.filter(v => typeof v === 'string' && v.trim()).slice(0, 20).map(v => v.trim().slice(0, 80))
      : [];
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const created = await client.query(
        `INSERT INTO security_breach_incidents(
           school_id, title, severity, discovered_at, npc_notification_deadline,
           affected_data_categories, estimated_affected_subjects, summary, containment_actions,
           reported_by_user_id, updated_by_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$10)
         RETURNING incident_id AS "incidentId", status, discovered_at AS "discoveredAt",
                   npc_notification_deadline AS "npcNotificationDeadline"`,
        [schoolId || null, title.trim(), String(severity).toUpperCase(), discovered, deadline, JSON.stringify(categories), count, summary.trim(), typeof containmentActions === 'string' ? containmentActions.trim().slice(0, 4000) : '', req.auth.userId]
      );
      const incident = created.rows[0];
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'PLATFORM',$2,'PLATFORM_BREACH_INCIDENT_CREATED','security_breach_incident',$3,$4::jsonb)`,
        [schoolId || null, req.auth.userId, incident.incidentId, JSON.stringify({ severity: String(severity).toUpperCase(), estimatedAffectedSubjects: count })]
      );
      await client.query('COMMIT');
      return res.status(201).json({ incident });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Breach incident creation failed', err);
      return res.status(500).json({ error: 'Could not record breach incident.' });
    } finally {
      client?.release();
    }
  });

  app.patch('/api/platform/breach-incidents/:incidentId', authenticatePlatform, requirePlatformAdmin, async (req, res) => {
    if (!isUuid(req.params.incidentId)) return res.status(400).json({ error: 'Invalid incident ID.' });
    const { status, containmentActions, npcNotifiedAt, subjectsNotifiedAt } = req.body || {};
    const nextStatus = status !== undefined ? String(status).toUpperCase() : null;
    if (nextStatus !== null && !STATUSES.has(nextStatus)) {
      return res.status(400).json({ error: 'Invalid incident status.' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE security_breach_incidents
         SET status = COALESCE($2, status),
             containment_actions = COALESCE($3, containment_actions),
             npc_notified_at = COALESCE($4::timestamptz, npc_notified_at),
             subjects_notified_at = COALESCE($5::timestamptz, subjects_notified_at),
             updated_by_user_id = $6,
             updated_at = NOW()
         WHERE incident_id = $1
         RETURNING incident_id AS "incidentId", school_id AS "schoolId", status,
                   npc_notified_at AS "npcNotifiedAt", subjects_notified_at AS "subjectsNotifiedAt",
                   updated_at AS "updatedAt"`,
        [
          req.params.incidentId,
          nextStatus,
          typeof containmentActions === 'string' ? containmentActions.trim().slice(0, 4000) : null,
          npcNotifiedAt && Number.isFinite(Date.parse(npcNotifiedAt)) ? new Date(npcNotifiedAt).toISOString() : null,
          subjectsNotifiedAt && Number.isFinite(Date.parse(subjectsNotifiedAt)) ? new Date(subjectsNotifiedAt).toISOString() : null,
          req.auth.userId
        ]
      );
      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Breach incident not found.' });
      }
      const row = updated.rows[0];
      await client.query(
        `INSERT INTO audit_logs(school_id, actor_type, actor_user_id, action, entity_type, entity_id, details)
         VALUES($1,'PLATFORM',$2,'PLATFORM_BREACH_INCIDENT_UPDATED','security_breach_incident',$3,$4::jsonb)`,
        [row.schoolId || null, req.auth.userId, row.incidentId, JSON.stringify({ status: row.status })]
      );
      await client.query('COMMIT');
      return res.json({ incident: row });
    } catch (err) {
      client = await rollbackTransaction(client);
      logSecurityError('Breach incident update failed', err);
      return res.status(500).json({ error: 'Could not update breach incident.' });
    } finally {
      client?.release();
    }
  });
}

module.exports = { registerPrivacyComplianceRoutes };
