'use strict';

const crypto = require('node:crypto');
const { rollbackTransaction, logSecurityError } = require('./auth-security');
const {
  SUBJECT_CATEGORIES,
  INTERVENTION_STATUSES,
  INTERVENTION_STAGE_CODES,
  GUIDANCE_RATING_CODES,
  isValidInterventionStatus,
  isValidGuidanceRating,
  computeInterventionSummary
} = require('./public/subject-classification');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isUuid = v => typeof v === 'string' && UUID_RE.test(v);
const isValidDate = v => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const ms = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};
const cleanText = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizeAssessmentPayload(raw, { requireStage = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stage = typeof raw.stage === 'string' ? raw.stage.trim().toUpperCase() : 'PERIODIC';
  if (requireStage && !INTERVENTION_STAGE_CODES.includes(stage)) return null;
  if (!INTERVENTION_STAGE_CODES.includes(stage)) return null;
  const tool = cleanText(raw.tool, 120);
  const label = cleanText(raw.label, 120);
  const proficiencyLevel = cleanText(raw.proficiencyLevel, 80);
  const notes = cleanText(raw.notes, 500);
  const hasScore = raw.score !== undefined && raw.score !== null && raw.score !== '';
  const hasMax = raw.maxScore !== undefined && raw.maxScore !== null && raw.maxScore !== '';
  let score = null, maxScore = null;
  if (hasScore || hasMax) {
    score = Number(raw.score);
    maxScore = Number(raw.maxScore);
    if (!Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 100000 || score < 0 || score > maxScore) {
      return { error: 'Assessment score must be between 0 and the highest possible score.' };
    }
  }
  const assessedDate = raw.assessedDate ? String(raw.assessedDate).trim() : null;
  if (assessedDate && !isValidDate(assessedDate)) {
    return { error: 'Enter a valid assessment date (YYYY-MM-DD).' };
  }
  if (!tool && !label && !proficiencyLevel && score === null && !notes) {
    return { error: 'Enter at least an assessment tool, proficiency level, score, or note.' };
  }
  return {
    id: isUuid(raw.id) ? raw.id : crypto.randomUUID(),
    stage,
    label: label || (stage === 'BASELINE' ? 'Baseline Assessment' : stage === 'MIDLINE' ? 'Midline Assessment' : stage === 'EOSY' ? 'End-of-Year Assessment' : 'Progress Check-in'),
    tool,
    score,
    maxScore,
    proficiencyLevel,
    assessedDate: assessedDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
    notes
  };
}

function registerInterventionProgressRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles }) {
  const readRoles = [authenticateSchoolClient, requireSchoolRoles('TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN', 'PRINCIPAL')];
  const writeRoles = [authenticateSchoolClient, requireSchoolRoles('TEACHER', 'SCHOOL_ADMIN')];

  async function resolveAuthorizedClassScope(client, auth, { yearId, grade, section, subjectId, requiredCategory, write = false }) {
    if (!isUuid(yearId) || !isUuid(subjectId) || !grade || !section) {
      throw Object.assign(new Error('Select an active school year, class section, and subject.'), { status: 400 });
    }
    const yearRes = await client.query(
      `SELECT school_year_id AS id, school_year_label AS label, status,
              to_char(start_date,'YYYY-MM-DD') AS "startDate",
              to_char(end_date,'YYYY-MM-DD') AS "endDate"
       FROM school_years
       WHERE school_id=$1 AND school_year_id=$2`,
      [auth.schoolId, yearId]
    );
    const year = yearRes.rows[0];
    if (!year || (write && year.status !== 'ACTIVE')) {
      throw Object.assign(new Error('Select an active school year.'), { status: 403 });
    }

    const subjRes = await client.query(
      `SELECT s.subject_id AS "subjectId", s.subject_name AS "subjectName",
              s.department_id AS "departmentId", s.subject_category AS "subjectCategory",
              d.department_name AS "departmentName"
       FROM school_subjects s
       JOIN school_departments d ON d.school_id=s.school_id AND d.department_id=s.department_id
       WHERE s.school_id=$1 AND s.subject_id=$2 AND s.active=TRUE`,
      [auth.schoolId, subjectId]
    );
    const subject = subjRes.rows[0];
    if (!subject) {
      throw Object.assign(new Error('Subject not found in this school.'), { status: 404 });
    }
    if (subject.subjectCategory !== requiredCategory) {
      const msg = requiredCategory === SUBJECT_CATEGORIES.LEARNING_INTERVENTION
        ? 'This subject is not classified as a Learning Intervention. Update its classification in Subject Management first.'
        : 'This subject is not classified as a Guidance Program. Update its classification in Subject Management first.';
      throw Object.assign(new Error(msg), { status: 422, code: 'POLICY_CONFLICT' });
    }

    const periodRes = await client.query(
      `SELECT p.period_id AS "periodId", p.period_name AS "periodName",
              p.grade_level AS "gradeLevel", p.section,
              EXISTS(SELECT 1 FROM teacher_period_assignments a
                     WHERE a.school_id=p.school_id AND a.period_id=p.period_id AND a.teacher_user_id=$5) AS teaches,
              EXISTS(SELECT 1 FROM class_adviser_assignments a
                     WHERE a.school_id=p.school_id AND a.grade_level=p.grade_level
                       AND a.section=p.section AND a.adviser_user_id=$5) AS advises
       FROM class_periods p
       WHERE p.school_id=$1 AND p.subject_id=$2 AND p.grade_level=$3 AND p.section=$4 AND p.active=TRUE`,
      [auth.schoolId, subjectId, grade, section, auth.userId]
    );
    const periods = periodRes.rows;
    const teaches = periods.some(p => p.teaches);
    let advises = periods.some(p => p.advises);
    if (!advises && auth.role === 'TEACHER') {
      const advRes = await client.query(
        `SELECT 1 FROM class_adviser_assignments
         WHERE school_id=$1 AND adviser_user_id=$2 AND grade_level=$3 AND section=$4 LIMIT 1`,
        [auth.schoolId, auth.userId, grade, section]
      );
      advises = advRes.rowCount > 0;
    }

    if (auth.role === 'DEPARTMENT_HEAD') {
      if (write) throw Object.assign(new Error('Only assigned teachers or School Admin can record entries.'), { status: 403 });
      if (!auth.departmentId || String(auth.departmentId) !== String(subject.departmentId)) {
        throw Object.assign(new Error('This subject belongs to another department.'), { status: 403 });
      }
    } else if (auth.role === 'TEACHER') {
      if (write) {
        const canWrite = requiredCategory === SUBJECT_CATEGORIES.GUIDANCE_PROGRAM
          ? (teaches || advises)
          : teaches;
        if (!canWrite) {
          throw Object.assign(
            new Error(requiredCategory === SUBJECT_CATEGORIES.GUIDANCE_PROGRAM
              ? 'Only the assigned Homeroom Guidance teacher or class adviser can save guidance assessments.'
              : 'Only the assigned intervention teacher can update learner intervention progress.'),
            { status: 403 }
          );
        }
      } else if (!teaches && !advises) {
        throw Object.assign(new Error('You are not assigned to this class section or subject.'), { status: 403 });
      }
    }

    return { year, subject, periods, teaches, advises };
  }

  async function loadSectionRoster(client, schoolId, yearId, grade, section) {
    const res = await client.query(
      `SELECT s.student_id AS id, s.full_name AS name, s.sex
       FROM student_enrollments e
       JOIN students s USING(school_id, student_id)
       WHERE e.school_id=$1 AND e.school_year_id=$2 AND e.grade_level=$3 AND e.section=$4
         AND e.enrollment_status='ENROLLED' AND s.active=TRUE
       ORDER BY s.full_name, s.student_id`,
      [schoolId, yearId, grade, section]
    );
    return res.rows;
  }

  async function loadInterventionAttendanceStats(client, schoolId, subjectId, grade, section, startDate, endDate) {
    // Aggregates attendance directly from existing authoritative class_periods,
    // manual_attendance_marks, and attendance_events — never a duplicate attendance store.
    const res = await client.query(
      `WITH target_periods AS (
         SELECT period_id FROM class_periods
         WHERE school_id=$1 AND subject_id=$2 AND grade_level=$3 AND section=$4
       ), manual_days AS (
         SELECT m.student_id, m.school_date, m.period_id, m.status
         FROM manual_attendance_marks m
         JOIN target_periods tp ON tp.period_id=m.period_id
         WHERE m.school_id=$1
           AND ($5::date IS NULL OR m.school_date >= $5::date)
           AND ($6::date IS NULL OR m.school_date <= $6::date)
       ), qr_days AS (
         SELECT e.student_id, e.school_date, e.period_id,
                CASE WHEN bool_or(e.late) THEN 'LATE' ELSE 'PRESENT' END AS status
         FROM attendance_events e
         JOIN target_periods tp ON tp.period_id=e.period_id
         WHERE e.school_id=$1 AND e.attendance_scope='CLASS' AND e.event_type='TIME_IN'
           AND e.sync_status='ACCEPTED'
           AND ($5::date IS NULL OR e.school_date >= $5::date)
           AND ($6::date IS NULL OR e.school_date <= $6::date)
         GROUP BY e.student_id, e.school_date, e.period_id
       ), combined AS (
         SELECT COALESCE(m.student_id, q.student_id) AS student_id,
                COALESCE(m.school_date, q.school_date) AS school_date,
                COALESCE(m.period_id, q.period_id) AS period_id,
                COALESCE(q.status, m.status) AS effective_status
         FROM manual_days m
         FULL OUTER JOIN qr_days q
           ON q.student_id=m.student_id AND q.school_date=m.school_date AND q.period_id=m.period_id
       )
       SELECT student_id AS "studentId",
              count(*)::int AS "totalSessions",
              count(*) FILTER (WHERE effective_status='PRESENT')::int AS present,
              count(*) FILTER (WHERE effective_status='LATE')::int AS late,
              count(*) FILTER (WHERE effective_status='ABSENT')::int AS absent,
              count(*) FILTER (WHERE effective_status='EXCUSED')::int AS excused
       FROM combined
       GROUP BY student_id`,
      [schoolId, subjectId, grade, section, startDate || null, endDate || null]
    );
    const map = new Map();
    for (const r of res.rows) {
      const attended = Number(r.present || 0) + Number(r.late || 0);
      const total = Number(r.totalSessions || 0);
      map.set(r.studentId, {
        totalSessions: total,
        present: Number(r.present || 0),
        late: Number(r.late || 0),
        absent: Number(r.absent || 0),
        excused: Number(r.excused || 0),
        attended,
        participationRate: total > 0 ? Math.round((attended / total) * 100) : null
      });
    }
    return map;
  }

  // GET /api/interventions/progress — integrated ARAL / Learning Intervention progress workspace
  app.get('/api/interventions/progress', ...readRoles, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    let client;
    try {
      client = await pool.connect();
      const scope = await resolveAuthorizedClassScope(client, req.auth, {
        yearId: req.query.year,
        grade: cleanText(req.query.grade, 40),
        section: cleanText(req.query.section, 100),
        subjectId: req.query.subjectId,
        requiredCategory: SUBJECT_CATEGORIES.LEARNING_INTERVENTION,
        write: false
      });
      const roster = await loadSectionRoster(client, req.auth.schoolId, scope.year.id, cleanText(req.query.grade, 40), cleanText(req.query.section, 100));
      const recRes = await client.query(
        `SELECT r.intervention_record_id AS "recordId",
                r.student_id AS "studentId",
                r.target_competencies AS "targetCompetencies",
                r.baseline_assessment AS "baselineAssessment",
                r.assessments,
                r.intervention_status AS "interventionStatus",
                r.status_rationale AS "statusRationale",
                r.teacher_notes AS "teacherNotes",
                r.revision,
                r.updated_at AS "updatedAt"
         FROM learner_intervention_records r
         WHERE r.school_id=$1 AND r.school_year_id=$2 AND r.subject_id=$3`,
        [req.auth.schoolId, scope.year.id, scope.subject.subjectId]
      );
      const recByStudent = new Map(recRes.rows.map(r => [r.studentId, r]));
      const attendanceMap = await loadInterventionAttendanceStats(
        client,
        req.auth.schoolId,
        scope.subject.subjectId,
        cleanText(req.query.grade, 40),
        cleanText(req.query.section, 100),
        scope.year.startDate,
        scope.year.endDate
      );

      const learners = roster.map(student => {
        const rec = recByStudent.get(student.id) || null;
        const normalized = {
          recordId: rec?.recordId || null,
          studentId: student.id,
          name: student.name,
          sex: student.sex,
          targetCompetencies: rec?.targetCompetencies || '',
          baselineAssessment: rec?.baselineAssessment || null,
          assessments: Array.isArray(rec?.assessments) ? rec.assessments : [],
          interventionStatus: rec?.interventionStatus || INTERVENTION_STATUSES.CONTINUE_INTERVENTION,
          statusRationale: rec?.statusRationale || '',
          teacherNotes: Array.isArray(rec?.teacherNotes) ? rec.teacherNotes : [],
          revision: rec?.revision || 0,
          updatedAt: rec?.updatedAt || null
        };
        return {
          ...normalized,
          summary: computeInterventionSummary(normalized),
          attendance: attendanceMap.get(student.id) || {
            totalSessions: 0, present: 0, late: 0, absent: 0, excused: 0, attended: 0, participationRate: null
          }
        };
      });

      return res.json({
        year: scope.year,
        subject: scope.subject,
        periods: scope.periods.map(p => ({ periodId: p.periodId, periodName: p.periodName })),
        canEdit: scope.teaches || req.auth.role === 'SCHOOL_ADMIN',
        policy: {
          authority: 'Republic Act No. 12028 / DepEd Order No. 018, s. 2025',
          requiresAcademicGrades: false,
          autoExitDisabled: true,
          note: 'Intervention assessments remain separate from academic grades. Program continuation or exit requires authorized teacher review against approved assessment criteria.'
        },
        learners
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      logSecurityError('Load intervention progress failed', err);
      return res.status(503).json({ error: 'Could not load intervention progress records.' });
    } finally {
      client?.release();
    }
  });

  // POST /api/interventions/progress — record baseline/periodic assessment, notes, competencies, or authorized outcome status
  app.post('/api/interventions/progress', ...writeRoles, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const body = req.body || {};
    const action = typeof body.action === 'string' ? body.action.trim().toUpperCase() : 'UPDATE_LEARNER';
    const grade = cleanText(body.grade, 40);
    const section = cleanText(body.section, 100);
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const scope = await resolveAuthorizedClassScope(client, req.auth, {
        yearId: body.year,
        grade,
        section,
        subjectId: body.subjectId,
        requiredCategory: SUBJECT_CATEGORIES.LEARNING_INTERVENTION,
        write: true
      });
      const roster = await loadSectionRoster(client, req.auth.schoolId, scope.year.id, grade, section);
      const enrolledIds = new Set(roster.map(s => s.id));

      if (action === 'BATCH_ASSESSMENT') {
        const stage = typeof body.stage === 'string' ? body.stage.trim().toUpperCase() : 'PERIODIC';
        if (!INTERVENTION_STAGE_CODES.includes(stage)) {
          throw Object.assign(new Error('Choose a valid assessment stage (Baseline, Periodic, Midline, or EOSY).'), { status: 400 });
        }
        const label = cleanText(body.label, 120);
        const tool = cleanText(body.tool, 120);
        const assessedDate = body.assessedDate ? String(body.assessedDate).trim() : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
        if (!isValidDate(assessedDate)) {
          throw Object.assign(new Error('Enter a valid assessment date (YYYY-MM-DD).'), { status: 400 });
        }
        const rawMax = body.maxScore !== undefined && body.maxScore !== null && body.maxScore !== '' ? Number(body.maxScore) : null;
        if (rawMax !== null && (!Number.isFinite(rawMax) || rawMax <= 0 || rawMax > 100000)) {
          throw Object.assign(new Error('Enter a valid highest possible score.'), { status: 400 });
        }
        const entries = Array.isArray(body.entries) ? body.entries : [];
        if (!entries.length) {
          throw Object.assign(new Error('Enter at least one learner assessment entry.'), { status: 400 });
        }
        let savedCount = 0;
        for (const item of entries) {
          const studentId = cleanText(item?.studentId, 100);
          if (!enrolledIds.has(studentId)) {
            throw Object.assign(new Error('All assessment entries must belong to active enrolled learners in this section.'), { status: 400 });
          }
          const normalized = normalizeAssessmentPayload({
            stage,
            label,
            tool,
            assessedDate,
            score: item.score,
            maxScore: item.maxScore ?? rawMax,
            proficiencyLevel: item.proficiencyLevel,
            notes: item.notes
          }, { requireStage: true });
          if (!normalized || normalized.error) {
            throw Object.assign(new Error(normalized?.error || 'Invalid learner assessment entry.'), { status: 400 });
          }
          const entryRecord = {
            ...normalized,
            recordedBy: req.auth.userId,
            recordedByName: req.auth.displayName || req.auth.username || 'Teacher',
            recordedAt: new Date().toISOString()
          };
          const existingRes = await client.query(
            `SELECT baseline_assessment, assessments, revision
             FROM learner_intervention_records
             WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND student_id=$4
             FOR UPDATE`,
            [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId]
          );
          const existing = existingRes.rows[0] || null;
          let baseline = existing?.baseline_assessment || null;
          let assessments = Array.isArray(existing?.assessments) ? existing.assessments.slice() : [];
          if (stage === 'BASELINE') {
            baseline = entryRecord;
          } else {
            assessments.push(entryRecord);
          }
          if (existing) {
            await client.query(
              `UPDATE learner_intervention_records
               SET baseline_assessment=$5::jsonb, assessments=$6::jsonb,
                   revision=revision+1, updated_by=$7, updated_at=NOW()
               WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND student_id=$4`,
              [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId,
               baseline ? JSON.stringify(baseline) : null, JSON.stringify(assessments), req.auth.userId]
            );
          } else {
            await client.query(
              `INSERT INTO learner_intervention_records(
                 school_id, school_year_id, subject_id, student_id, grade_level, section,
                 baseline_assessment, assessments, updated_by
               ) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
              [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId, grade, section,
               baseline ? JSON.stringify(baseline) : null, JSON.stringify(assessments), req.auth.userId]
            );
          }
          savedCount++;
        }
        await client.query(
          `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
           VALUES($1,'SCHOOL',$2,'INTERVENTION_BATCH_ASSESSMENT_RECORDED','school_subject',$3,$4::jsonb)`,
          [req.auth.schoolId, req.auth.userId, scope.subject.subjectId, JSON.stringify({
            yearId: scope.year.id, grade, section, stage, label, tool, savedCount
          })]
        );
        await client.query('COMMIT');
        return res.json({ saved: true, savedCount });
      }

      // Single-learner update: competencies, baseline, periodic assessment, note, or authorized status
      const studentId = cleanText(body.studentId, 100);
      if (!enrolledIds.has(studentId)) {
        throw Object.assign(new Error('Select an active enrolled learner in this section.'), { status: 400 });
      }
      const expectedRevision = body.revision !== undefined && body.revision !== null ? Number(body.revision) : null;
      if (expectedRevision !== null && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) {
        throw Object.assign(new Error('Invalid record revision.'), { status: 400 });
      }

      const existingRes = await client.query(
        `SELECT intervention_record_id AS "recordId", target_competencies AS "targetCompetencies",
                baseline_assessment AS "baselineAssessment", assessments,
                intervention_status AS "interventionStatus", status_rationale AS "statusRationale",
                teacher_notes AS "teacherNotes", revision
         FROM learner_intervention_records
         WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND student_id=$4
         FOR UPDATE`,
        [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId]
      );
      const existing = existingRes.rows[0] || null;
      const currentRev = existing?.revision || 0;
      if (expectedRevision !== null && expectedRevision !== currentRev) {
        throw Object.assign(new Error('This learner’s intervention record changed. Refresh before saving.'), { status: 409, code: 'REVISION_CONFLICT' });
      }

      let targetCompetencies = existing?.targetCompetencies || '';
      if (Object.hasOwn(body, 'targetCompetencies')) {
        targetCompetencies = cleanText(body.targetCompetencies, 1000);
      }

      let baselineAssessment = existing?.baselineAssessment || null;
      if (body.baselineAssessment) {
        const parsed = normalizeAssessmentPayload({ ...body.baselineAssessment, stage: 'BASELINE' }, { requireStage: true });
        if (!parsed || parsed.error) throw Object.assign(new Error(parsed?.error || 'Invalid baseline assessment.'), { status: 400 });
        baselineAssessment = {
          ...parsed,
          recordedBy: req.auth.userId,
          recordedByName: req.auth.displayName || req.auth.username || 'Teacher',
          recordedAt: new Date().toISOString()
        };
      }

      let assessments = Array.isArray(existing?.assessments) ? existing.assessments.slice() : [];
      if (body.assessment) {
        const parsed = normalizeAssessmentPayload(body.assessment, { requireStage: true });
        if (!parsed || parsed.error) throw Object.assign(new Error(parsed?.error || 'Invalid assessment entry.'), { status: 400 });
        const stamped = {
          ...parsed,
          recordedBy: req.auth.userId,
          recordedByName: req.auth.displayName || req.auth.username || 'Teacher',
          recordedAt: new Date().toISOString()
        };
        if (stamped.stage === 'BASELINE') {
          baselineAssessment = stamped;
        } else {
          const idx = assessments.findIndex(a => a && a.id === stamped.id);
          if (idx >= 0) assessments[idx] = stamped;
          else assessments.push(stamped);
        }
      }

      let interventionStatus = existing?.interventionStatus || INTERVENTION_STATUSES.CONTINUE_INTERVENTION;
      let statusChanged = false;
      if (body.interventionStatus !== undefined && body.interventionStatus !== null && body.interventionStatus !== '') {
        if (!isValidInterventionStatus(body.interventionStatus)) {
          throw Object.assign(new Error('Choose a valid intervention status (Continue, Extended, Eligible for exit, or Exited).'), { status: 400 });
        }
        const nextStatus = String(body.interventionStatus).trim().toUpperCase();
        statusChanged = nextStatus !== interventionStatus;
        interventionStatus = nextStatus;
      }

      let statusRationale = existing?.statusRationale || '';
      if (Object.hasOwn(body, 'statusRationale')) {
        statusRationale = cleanText(body.statusRationale, 600);
      }

      let teacherNotes = Array.isArray(existing?.teacherNotes) ? existing.teacherNotes.slice() : [];
      if (body.note && (cleanText(body.note.observation, 600) || cleanText(body.note.recommendation, 600))) {
        teacherNotes.push({
          id: crypto.randomUUID(),
          observation: cleanText(body.note.observation, 600),
          recommendation: cleanText(body.note.recommendation, 600),
          createdBy: req.auth.userId,
          createdByName: req.auth.displayName || req.auth.username || 'Teacher',
          createdAt: new Date().toISOString()
        });
      }

      let saved;
      if (existing) {
        saved = (await client.query(
          `UPDATE learner_intervention_records
           SET target_competencies=$5, baseline_assessment=$6::jsonb, assessments=$7::jsonb,
               intervention_status=$8, status_rationale=$9, teacher_notes=$10::jsonb,
               revision=revision+1, updated_by=$11, updated_at=NOW()
           WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND student_id=$4
           RETURNING intervention_record_id AS "recordId", revision,
                     target_competencies AS "targetCompetencies",
                     baseline_assessment AS "baselineAssessment", assessments,
                     intervention_status AS "interventionStatus", status_rationale AS "statusRationale",
                     teacher_notes AS "teacherNotes", updated_at AS "updatedAt"`,
          [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId,
           targetCompetencies, baselineAssessment ? JSON.stringify(baselineAssessment) : null,
           JSON.stringify(assessments), interventionStatus, statusRationale,
           JSON.stringify(teacherNotes), req.auth.userId]
        )).rows[0];
      } else {
        saved = (await client.query(
          `INSERT INTO learner_intervention_records(
             school_id, school_year_id, subject_id, student_id, grade_level, section,
             target_competencies, baseline_assessment, assessments,
             intervention_status, status_rationale, teacher_notes, updated_by
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12::jsonb,$13)
           RETURNING intervention_record_id AS "recordId", revision,
                     target_competencies AS "targetCompetencies",
                     baseline_assessment AS "baselineAssessment", assessments,
                     intervention_status AS "interventionStatus", status_rationale AS "statusRationale",
                     teacher_notes AS "teacherNotes", updated_at AS "updatedAt"`,
          [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId, grade, section,
           targetCompetencies, baselineAssessment ? JSON.stringify(baselineAssessment) : null,
           JSON.stringify(assessments), interventionStatus, statusRationale,
           JSON.stringify(teacherNotes), req.auth.userId]
        )).rows[0];
      }

      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,$3,'learner_intervention_record',$4,$5::jsonb)`,
        [req.auth.schoolId, req.auth.userId,
         statusChanged ? 'INTERVENTION_STATUS_UPDATED' : 'INTERVENTION_PROGRESS_UPDATED',
         saved.recordId,
         JSON.stringify({
           subjectId: scope.subject.subjectId,
           yearId: scope.year.id,
           studentId,
           interventionStatus,
           statusChanged,
           revision: saved.revision
         })]
      );

      await client.query('COMMIT');
      return res.json({
        saved: true,
        record: { ...saved, studentId, summary: computeInterventionSummary(saved) }
      });
    } catch (err) {
      if (client) client = await rollbackTransaction(client);
      if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      logSecurityError('Save intervention progress failed', err);
      return res.status(503).json({ error: 'Could not save intervention progress.' });
    } finally {
      client?.release();
    }
  });

  // GET /api/guidance/assessments — Homeroom Guidance non-numerical descriptive assessment
  app.get('/api/guidance/assessments', ...readRoles, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const term = Number(req.query.term || 1);
    if (![1, 2, 3].includes(term)) return res.status(400).json({ error: 'Choose a valid term (1–3).' });
    let client;
    try {
      client = await pool.connect();
      const grade = cleanText(req.query.grade, 40);
      const section = cleanText(req.query.section, 100);
      const scope = await resolveAuthorizedClassScope(client, req.auth, {
        yearId: req.query.year,
        grade,
        section,
        subjectId: req.query.subjectId,
        requiredCategory: SUBJECT_CATEGORIES.GUIDANCE_PROGRAM,
        write: false
      });
      const roster = await loadSectionRoster(client, req.auth.schoolId, scope.year.id, grade, section);
      const rows = (await client.query(
        `SELECT guidance_assessment_id AS "assessmentId", student_id AS "studentId",
                term, overall_rating AS "overallRating", domain_ratings AS "domainRatings",
                observations, revision, updated_at AS "updatedAt"
         FROM learner_guidance_assessments
         WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND term=$4`,
        [req.auth.schoolId, scope.year.id, scope.subject.subjectId, term]
      )).rows;
      const byStudent = new Map(rows.map(r => [r.studentId, r]));
      const learners = roster.map(s => {
        const rec = byStudent.get(s.id) || null;
        return {
          assessmentId: rec?.assessmentId || null,
          studentId: s.id,
          name: s.name,
          sex: s.sex,
          term,
          overallRating: rec?.overallRating || null,
          domainRatings: rec?.domainRatings && typeof rec.domainRatings === 'object' ? rec.domainRatings : {},
          observations: rec?.observations || '',
          revision: rec?.revision || 0,
          updatedAt: rec?.updatedAt || null
        };
      });
      return res.json({
        year: scope.year,
        subject: scope.subject,
        term,
        periods: scope.periods.map(p => ({ periodId: p.periodId, periodName: p.periodName })),
        canEdit: scope.teaches || scope.advises || req.auth.role === 'SCHOOL_ADMIN',
        policy: {
          authority: 'DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021 / DO 012, s. 2024',
          requiresAcademicGrades: false,
          scale: GUIDANCE_RATING_CODES,
          note: 'Homeroom Guidance uses non-numerical descriptive ratings (NO, NI, D, SD, DC) attached separately to SF9. Needs Improvement (NI) is never a failing academic grade.'
        },
        learners
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      logSecurityError('Load guidance assessments failed', err);
      return res.status(503).json({ error: 'Could not load Homeroom Guidance assessments.' });
    } finally {
      client?.release();
    }
  });

  // POST /api/guidance/assessments — save descriptive Homeroom Guidance ratings
  app.post('/api/guidance/assessments', ...writeRoles, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const body = req.body || {};
    const term = Number(body.term);
    if (![1, 2, 3].includes(term)) return res.status(400).json({ error: 'Choose a valid term (1–3).' });
    const grade = cleanText(body.grade, 40);
    const section = cleanText(body.section, 100);
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const scope = await resolveAuthorizedClassScope(client, req.auth, {
        yearId: body.year,
        grade,
        section,
        subjectId: body.subjectId,
        requiredCategory: SUBJECT_CATEGORIES.GUIDANCE_PROGRAM,
        write: true
      });
      const roster = await loadSectionRoster(client, req.auth.schoolId, scope.year.id, grade, section);
      const enrolledIds = new Set(roster.map(s => s.id));
      const entries = Array.isArray(body.entries)
        ? body.entries
        : (body.studentId ? [body] : []);
      if (!entries.length) {
        throw Object.assign(new Error('Select at least one learner to save.'), { status: 400 });
      }
      let savedCount = 0;
      for (const item of entries) {
        const studentId = cleanText(item?.studentId, 100);
        if (!enrolledIds.has(studentId)) {
          throw Object.assign(new Error('All guidance assessments must belong to active enrolled learners in this section.'), { status: 400 });
        }
        const overall = item.overallRating ? String(item.overallRating).trim().toUpperCase() : null;
        if (overall !== null && !isValidGuidanceRating(overall)) {
          throw Object.assign(new Error('Use official Homeroom Guidance ratings: NO, NI, D, SD, or DC.'), { status: 400 });
        }
        const rawDomains = item.domainRatings && typeof item.domainRatings === 'object' && !Array.isArray(item.domainRatings)
          ? item.domainRatings : {};
        const domainRatings = {};
        for (const key of ['personalSocial', 'academic', 'career']) {
          const val = rawDomains[key] ? String(rawDomains[key]).trim().toUpperCase() : null;
          if (val !== null) {
            if (!isValidGuidanceRating(val)) {
              throw Object.assign(new Error('Use official Homeroom Guidance ratings (NO, NI, D, SD, DC) for each domain.'), { status: 400 });
            }
            domainRatings[key] = val;
          }
        }
        const observations = cleanText(item.observations, 600);
        if (item.revision !== undefined && item.revision !== null) {
          const expected = Number(item.revision);
          if (!Number.isInteger(expected) || expected < 0) {
            throw Object.assign(new Error('Invalid assessment revision.'), { status: 400 });
          }
          const current = (await client.query(
            `SELECT revision FROM learner_guidance_assessments
             WHERE school_id=$1 AND school_year_id=$2 AND subject_id=$3 AND student_id=$4 AND term=$5
             FOR UPDATE`,
            [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId, term]
          )).rows[0];
          if ((current?.revision || 0) !== expected) {
            throw Object.assign(new Error('A Homeroom Guidance assessment changed. Refresh before saving.'), { status: 409, code: 'REVISION_CONFLICT' });
          }
        }
        await client.query(
          `INSERT INTO learner_guidance_assessments(
             school_id, school_year_id, subject_id, student_id, grade_level, section,
             term, overall_rating, domain_ratings, observations, updated_by
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
           ON CONFLICT (school_id, school_year_id, subject_id, student_id, term)
           DO UPDATE SET overall_rating=excluded.overall_rating,
                         domain_ratings=excluded.domain_ratings,
                         observations=excluded.observations,
                         revision=learner_guidance_assessments.revision+1,
                         updated_by=excluded.updated_by,
                         updated_at=NOW()`,
          [req.auth.schoolId, scope.year.id, scope.subject.subjectId, studentId, grade, section,
           term, overall, JSON.stringify(domainRatings), observations, req.auth.userId]
        );
        savedCount++;
      }
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,'GUIDANCE_ASSESSMENT_UPDATED','school_subject',$3,$4::jsonb)`,
        [req.auth.schoolId, req.auth.userId, scope.subject.subjectId, JSON.stringify({
          yearId: scope.year.id, grade, section, term, savedCount
        })]
      );
      await client.query('COMMIT');
      return res.json({ saved: true, savedCount });
    } catch (err) {
      if (client) client = await rollbackTransaction(client);
      if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      logSecurityError('Save guidance assessment failed', err);
      return res.status(503).json({ error: 'Could not save Homeroom Guidance assessment.' });
    } finally {
      client?.release();
    }
  });
}

module.exports = { registerInterventionProgressRoutes };
