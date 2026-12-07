'use strict';
const { isValidCategory, normalizeCategory, detectPolicyClassification, SUBJECT_CATEGORIES } = require('./public/subject-classification');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function registerSubjectManagementRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles }) {
  const authorize = [authenticateSchoolClient, requireSchoolRoles('SCHOOL_ADMIN', 'DEPARTMENT_HEAD')];
  const adminOnly = [authenticateSchoolClient, requireSchoolRoles('SCHOOL_ADMIN')];

  app.get('/api/subjects/classification-review', ...authorize, async (req, res) => {
    if (req.auth.role === 'DEPARTMENT_HEAD' && (!uuid(req.auth.departmentId) || req.auth.departmentCode === 'UNASSIGNED')) {
      return res.status(403).json({ error: 'An assigned department is required.' });
    }
    try {
      const result = await pool.query(
        `SELECT s.subject_id AS "subjectId",
                s.department_id AS "departmentId",
                d.department_name AS "departmentName",
                s.subject_name AS "subjectName",
                s.subject_category AS "subjectCategory",
                s.active,
                (SELECT count(*)::int FROM class_periods p
                 WHERE p.school_id=s.school_id AND p.subject_id=s.subject_id AND p.active=TRUE) AS "activeSchedules",
                (SELECT count(*)::int FROM jhs_class_records r
                 WHERE r.school_id=s.school_id AND r.department_id=s.department_id
                   AND lower(btrim(r.subject))=lower(btrim(s.subject_name))) AS "historicalAcademicRecords",
                (SELECT count(*)::int FROM jhs_grading_rules g
                 WHERE g.school_id=s.school_id AND g.department_id=s.department_id
                   AND lower(btrim(g.subject))=lower(btrim(s.subject_name))) AS "historicalGradingRules"
         FROM school_subjects s
         JOIN school_departments d ON d.school_id=s.school_id AND d.department_id=s.department_id
         WHERE s.school_id=$1 AND s.active=TRUE AND d.active=TRUE
           AND ($2::boolean OR s.department_id=$3::uuid)
         ORDER BY d.department_name, s.subject_name`,
        [req.auth.schoolId, req.auth.role === 'SCHOOL_ADMIN', req.auth.departmentId || null]
      );
      const subjects = result.rows.map(row => {
        const policy = detectPolicyClassification(row.subjectName);
        const mismatch = policy.confidence === 'VERIFIED' && policy.category && row.subjectCategory !== policy.category;
        return {
          ...row,
          detectedPolicy: policy,
          reconciliationRecommended: mismatch,
          ambiguousForReview: policy.reviewRequired === true && row.subjectCategory === SUBJECT_CATEGORIES.ACADEMIC_SUBJECT
        };
      });
      return res.json({
        subjects,
        summary: {
          total: subjects.length,
          academic: subjects.filter(s => s.subjectCategory === SUBJECT_CATEGORIES.ACADEMIC_SUBJECT).length,
          learningIntervention: subjects.filter(s => s.subjectCategory === SUBJECT_CATEGORIES.LEARNING_INTERVENTION).length,
          guidanceProgram: subjects.filter(s => s.subjectCategory === SUBJECT_CATEGORIES.GUIDANCE_PROGRAM).length,
          reconciliationRecommended: subjects.filter(s => s.reconciliationRecommended).length,
          ambiguousForReview: subjects.filter(s => s.ambiguousForReview).length
        }
      });
    } catch (error) {
      console.error('Subject classification review failed:', error.message);
      return res.status(503).json({ error: 'Could not load subject classification review.' });
    }
  });

  app.post('/api/subjects/reconcile-classifications', ...adminOnly, async (req, res) => {
    const rawOverrides = Array.isArray(req.body?.overrides) ? req.body.overrides : [];
    const overrideMap = new Map();
    for (const item of rawOverrides) {
      if (!item || !uuid(item.subjectId) || !isValidCategory(item.subjectCategory)) {
        return res.status(400).json({ error: 'Each override must include a valid subjectId and subjectCategory.' });
      }
      overrideMap.set(item.subjectId, normalizeCategory(item.subjectCategory));
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        `SELECT s.subject_id AS "subjectId", s.department_id AS "departmentId",
                s.subject_name AS "subjectName", s.subject_category AS "subjectCategory"
         FROM school_subjects s
         WHERE s.school_id=$1 AND s.active=TRUE
         ORDER BY s.subject_name
         FOR UPDATE OF s`,
        [req.auth.schoolId]
      );
      const updated = [];
      const ambiguous = [];
      for (const row of current.rows) {
        let nextCategory = null;
        let reason = null;
        if (overrideMap.has(row.subjectId)) {
          nextCategory = overrideMap.get(row.subjectId);
          reason = 'Authorized School Admin classification override';
        } else {
          const policy = detectPolicyClassification(row.subjectName);
          if (policy.confidence === 'VERIFIED' && policy.category && row.subjectCategory !== policy.category) {
            nextCategory = policy.category;
            reason = policy.policyReference;
          } else if (policy.reviewRequired && row.subjectCategory === SUBJECT_CATEGORIES.ACADEMIC_SUBJECT) {
            ambiguous.push({
              subjectId: row.subjectId,
              subjectName: row.subjectName,
              subjectCategory: row.subjectCategory,
              reason: policy.reason
            });
          }
        }
        if (nextCategory && nextCategory !== row.subjectCategory) {
          const afterRes = await client.query(
            `UPDATE school_subjects SET subject_category=$3, updated_at=NOW()
             WHERE school_id=$1 AND subject_id=$2
             RETURNING subject_id AS "subjectId", department_id AS "departmentId",
                       subject_name AS "subjectName", subject_category AS "subjectCategory"`,
            [req.auth.schoolId, row.subjectId, nextCategory]
          );
          const after = afterRes.rows[0];
          await client.query(
            `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
             VALUES($1,'SCHOOL',$2,'SUBJECT_CATEGORY_RECONCILED','school_subject',$3,$4::jsonb)`,
            [req.auth.schoolId, req.auth.userId, row.subjectId, JSON.stringify({ before: row, after, reason })]
          );
          updated.push(after);
        }
      }
      await client.query('COMMIT');
      return res.json({ reconciledCount: updated.length, updated, ambiguous });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Subject classification reconciliation failed:', error.message);
      return res.status(503).json({ error: 'Could not reconcile subject classifications.' });
    } finally {
      client.release();
    }
  });

  app.patch('/api/subjects/:subjectId', ...authorize, async (req, res) => {
    if (!uuid(req.params.subjectId)) return res.status(400).json({ error: 'Invalid subject.' });
    const hasName = req.body && Object.hasOwn(req.body, 'subjectName');
    const name = typeof req.body?.subjectName === 'string' ? req.body.subjectName.trim().replace(/\s+/g, ' ') : '';
    const hasCategory = req.body && Object.hasOwn(req.body, 'subjectCategory') && req.body.subjectCategory !== undefined && req.body.subjectCategory !== null && req.body.subjectCategory !== '';
    if (hasName && (!name || name.length > 120)) return res.status(400).json({ error: 'Subject name must be 1–120 characters.' });
    if (hasCategory && !isValidCategory(req.body.subjectCategory)) {
      return res.status(400).json({ error: 'Choose Academic Subject, Learning Intervention, or Guidance Program.' });
    }
    if (!hasName && !hasCategory) return res.status(400).json({ error: 'Enter a subject name or classification to update.' });
    if (req.auth.role === 'DEPARTMENT_HEAD' && (!uuid(req.auth.departmentId) || req.auth.departmentCode === 'UNASSIGNED'))
      return res.status(403).json({ error: 'An assigned department is required.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const previous = await client.query(
        `SELECT s.subject_id AS "subjectId",s.department_id AS "departmentId",s.subject_name AS "subjectName",s.subject_category AS "subjectCategory"
         FROM school_subjects s JOIN school_departments d ON d.school_id=s.school_id AND d.department_id=s.department_id
         WHERE s.school_id=$1 AND s.subject_id=$2 AND s.active=TRUE AND d.active=TRUE
           AND ($3::boolean OR s.department_id=$4::uuid) FOR UPDATE OF s`,
        [req.auth.schoolId, req.params.subjectId, req.auth.role === 'SCHOOL_ADMIN', req.auth.departmentId || null]);
      if (!previous.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Subject not found in your department.' }); }
      const before = previous.rows[0];
      const nextName = hasName ? name : before.subjectName;
      const nextCategory = hasCategory ? normalizeCategory(req.body.subjectCategory) : before.subjectCategory;
      const nameChanged = before.subjectName !== nextName;
      const categoryChanged = before.subjectCategory !== nextCategory;
      if (!nameChanged && !categoryChanged) { await client.query('COMMIT'); return res.json({ subject: before, unchanged: true }); }
      const updated = await client.query(
        `UPDATE school_subjects SET subject_name=$3,subject_category=$4,updated_at=NOW()
         WHERE school_id=$1 AND subject_id=$2
         RETURNING subject_id AS "subjectId",department_id AS "departmentId",subject_name AS "subjectName",subject_category AS "subjectCategory"`,
        [req.auth.schoolId, req.params.subjectId, nextName, nextCategory]);
      // Keep currently active schedules consistent with the renamed canonical subject.
      // Inactive schedules and attendance history remain untouched.
      const schedules = nameChanged
        ? await client.query(
            `UPDATE class_periods SET subject_name=$3
             WHERE school_id=$1 AND subject_id=$2 AND active=TRUE
             RETURNING period_id`,
            [req.auth.schoolId, req.params.subjectId, nextName])
        : { rowCount: 0 };

      if (nameChanged) {
        await client.query(
          `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
           VALUES($1,'SCHOOL',$2,'SUBJECT_RENAMED','school_subject',$3,$4::jsonb)`,
          [req.auth.schoolId,req.auth.userId,req.params.subjectId,JSON.stringify({before,after:updated.rows[0],activeSchedulesUpdated:schedules.rowCount})]);
      }
      if (categoryChanged) {
        await client.query(
          `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
           VALUES($1,'SCHOOL',$2,'SUBJECT_CATEGORY_UPDATED','school_subject',$3,$4::jsonb)`,
          [req.auth.schoolId,req.auth.userId,req.params.subjectId,JSON.stringify({before,after:updated.rows[0]})]);
      }
      await client.query('COMMIT');
      return res.json({ subject: updated.rows[0] });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') return res.status(409).json({ error: 'That subject name already exists in this department.' });
      console.error('Subject update failed:', error.message);
      return res.status(503).json({ error: 'Could not update subject.' });
    } finally { client.release(); }
  });
}
module.exports = { registerSubjectManagementRoutes };
