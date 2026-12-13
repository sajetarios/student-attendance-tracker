'use strict';
const { rolesForOperation } = require('./public/workspace-policy');

const { randomUUID } = require('node:crypto');
const { manilaToday } = require('./sardo-routes');

const KINDS = ['pulse', 'parking', 'flash', 'brain', 'cloud', 'confidence'];
const CONFIDENCE = ['I need help', 'I need more practice', 'I’m ready to move on'];
const BRAIN = {
  stretch: 'Roll your shoulders slowly, reach up, then gently lower your arms.',
  breathe: 'Sit comfortably. Breathe in slowly, then breathe out slowly.',
  reset: 'Look away from the screen. Find three things of the same color around the room.'
};
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const problem = (status, message) => Object.assign(new Error(message), { status });
const gradeKey = "regexp_replace(lower(trim(coalesce(en.grade_level,s.grade_level,''))), '^grade[[:space:]]*', '')";
const sectionKey = "lower(trim(coalesce(en.section,s.section,'')))";
const enrollment = `LEFT JOIN LATERAL (
  SELECT e.grade_level,e.section FROM student_enrollments e
  JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id
  WHERE e.school_id=s.school_id AND e.student_id=s.student_id
    AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED'
  ORDER BY e.created_at DESC LIMIT 1
) en ON TRUE`;
const teacherPeriod = `(EXISTS (
  SELECT 1 FROM teacher_period_assignments ta
  WHERE ta.school_id=p.school_id AND ta.period_id=p.period_id AND ta.teacher_user_id=$2
) OR EXISTS (
  SELECT 1 FROM teacher_period_substitutions ts
  WHERE ts.school_id=p.school_id AND ts.period_id=p.period_id AND ts.substitute_teacher_user_id=$2
    AND ts.status='ACTIVE' AND (now() AT TIME ZONE 'Asia/Manila')::date BETWEEN ts.start_date AND ts.end_date
))`;

function classKeys(source) {
  const grade = text(source?.grade, 100).toLowerCase().replace(/^grade\s*/i, '').trim();
  const section = text(source?.section, 100).toLowerCase();
  if (!grade || !section) throw problem(400, 'Choose a class with a grade and section.');
  return [grade, section];
}

function activitySettings(kind, body) {
  if (!KINDS.includes(kind)) throw problem(400, 'Choose a classroom activity.');
  if (kind === 'brain') {
    const exercise = Object.hasOwn(BRAIN, body.exercise) ? BRAIN[body.exercise] : '';
    if (!exercise || ![30, 60, 90, 120].includes(body.seconds)) throw problem(400, 'Choose an exercise and duration.');
    return { prompt: exercise, seconds: body.seconds };
  }
  if (kind === 'flash') {
    const items = Array.isArray(body.items) && body.items.length <= 10 ? body.items.map((item) => ({
      prompt: text(item?.prompt, 240),
      answer: text(item?.answer, 100),
      mode: item?.mode
    })) : [];
    if (!items.length || items.some((item) => !item.prompt || !item.answer ||
      !['boolean', 'short'].includes(item.mode) ||
      (item.mode === 'boolean' && !['True', 'False'].includes(item.answer)))) {
      throw problem(400, 'Add up to ten review items with a prompt and valid answer for each.');
    }
    return { items, seconds: 120 };
  }
  const prompt = text(body.prompt, 240) || ({
    confidence: 'How confident are you with today’s topic?',
    parking: 'What would you like us to revisit?',
  })[kind];
  if (!prompt) throw problem(400, 'Enter a prompt of up to 240 characters.');
  if (kind === 'pulse') {
    const choices = Array.isArray(body.choices) ? body.choices.map((choice) => text(choice, 120)) : [];
    if (choices.length !== 4 || choices.some((choice) => !choice)) throw problem(400, 'Enter all four choices.');
    if (body.liveResults !== undefined && typeof body.liveResults !== 'boolean') {
      throw problem(400, 'Choose whether poll results appear live.');
    }
    return { prompt, choices, liveResults: body.liveResults !== false };
  }
  if (kind === 'cloud') {
    const responseLimit = body.responseLimit === undefined ? 3 : body.responseLimit;
    if (![1, 3, 5, 'unlimited'].includes(responseLimit)) {
      throw problem(400, 'Choose 1, 3, 5, or unlimited Word Cloud responses.');
    }
    const displayMode = body.displayMode === undefined ? 'review' : body.displayMode;
    if (!['live', 'review'].includes(displayMode)) {
      throw problem(400, 'Choose automatic display or teacher review for Word Cloud.');
    }
    return { prompt, responseLimit, displayMode };
  }
  if (kind === 'confidence') {
    if (body.liveResults !== undefined && typeof body.liveResults !== 'boolean') {
      throw problem(400, 'Choose whether poll results appear live.');
    }
    return { prompt, choices: CONFIDENCE, liveResults: body.liveResults !== false };
  }
  return { prompt };
}

// Activities created before this setting was introduced keep their original one-response limit.
const cloudLimit = (settings) => settings?.responseLimit === 'unlimited' ? 'unlimited'
  : [1, 3, 5].includes(settings?.responseLimit) ? settings.responseLimit : 1;

function safeActivity(row, { teacher = false, submitted = false, responseCount = 0 } = {}) {
  const { activity_id: id, kind, settings, round, revealed, open, ends_at: endsAt, teacher_name: teacherName } = row;
  const item = settings.items?.[round];
  const choices = item?.mode === 'boolean' ? ['True', 'False'] : settings.choices;
  return {
    id, kind, round, open, revealed, endsAt, teacherName, submitted,
    responseLimit: kind === 'cloud' ? cloudLimit(settings) : undefined,
    responseCount: kind === 'cloud' ? responseCount : undefined,
    displayMode: teacher && kind === 'cloud' ? (settings.displayMode === 'live' ? 'live' : 'review') : undefined,
    liveResults: teacher && ['pulse', 'confidence'].includes(kind) ? settings.liveResults === true : undefined,
    questions: kind === 'parking' && !teacher ? (row.questions || []) : undefined,
    prompt: item?.prompt || settings.prompt, choices,
    answer: revealed ? item?.answer : undefined,
    hasNext: teacher && Boolean(settings.items?.[round + 1])
  };
}

// Standard teacher/classroom polling must not deliver unpublished free text.
function teacherActivityView(row, responseRows, reviewActivity) {
  const activity = safeActivity(row, { teacher: true });
  const allResponses = responseRows.filter((response) => response.activity_id === activity.id);
  const responses = allResponses.filter((response) => response.round === activity.round);
  const counts = activity.choices?.map((_, index) => responses.filter((response) => response.answer === String(index)).length);
  const moderated = ['cloud', 'parking'].includes(activity.kind);
  const visible = moderated && reviewActivity !== activity.id ? responses.filter((response) => response.approved) : responses;
  return { ...activity, counts, total: responses.length,
    canDelete: !activity.open && allResponses.length === 0,
    pendingCount: moderated ? responses.filter((response) => !response.approved).length : undefined,
    responses: counts ? undefined : visible.map(({ response_id: id, answer, approved, answered }) => ({ id, answer, approved, answered }))
  };
}

const activityOpen = (alias) => `${alias}.closed_at IS NULL AND ${alias}.ends_at > now()`;
const responseAnswer = (row, value) => {
  const activity = safeActivity(row);
  const limit = { cloud: 48, parking: 240, flash: 100 }[row.kind] || 5;
  const answer = text(value, limit);
  if (!answer || row.kind === 'brain' || (activity.choices && !activity.choices.some((_, index) => String(index) === answer))) {
    throw problem(400, 'Enter a valid response.');
  }
  return answer;
};

async function transaction(pool, callback) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await callback(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

function registerClassroomActivityRoutes(app, pool, { authenticateSchoolClient, requireSchoolRoles, teacherStudentScope }) {
  const teacher = requireSchoolRoles(...rolesForOperation('classroom.manage'));
  const student = (req, res, next) => req.auth?.type === 'STUDENT'
    ? next() : res.status(403).json({ error: 'A Student Portal session is required.' });
  const teach = '/api/teacher/classroom-toolkit';
  const learn = '/api/student/live-activities';

  function route(method, path, role, run) {
    app[method](path, authenticateSchoolClient, role, async (req, res) => {
      // Classroom responses and teacher review queues must not be cached.
      res.set('Cache-Control', 'no-store');
      try {
        const result = await run(req);
        return res.json(result);
      } catch (error) {
        if (!error.status) console.error('Classroom toolkit request failed:', error.message);
        return res.status(error.status || 500).json({ error: error.status ? error.message : 'Classroom activity could not be loaded or saved.' });
      }
    });
  }

  const classRoster = `s.school_id=$1 AND s.active=TRUE AND s.archived_at IS NULL
    AND ${gradeKey}=$3 AND ${sectionKey}=$4 AND ${teacherStudentScope}`;
  async function authorizedClass(db, auth, source) {
    const keys = [auth.schoolId, auth.userId, ...classKeys(source)];
    const result = await db.query(`SELECT 1 FROM students s ${enrollment} WHERE ${classRoster} LIMIT 1`, keys);
    if (!result.rowCount) throw problem(403, 'This class is not assigned to you.');
    return keys;
  }

  const studentMembership = `EXISTS (
    SELECT 1 FROM students s ${enrollment}
    WHERE s.school_id=activity.school_id AND s.student_id=$2 AND s.active=TRUE AND s.archived_at IS NULL
      AND ${gradeKey}=activity.grade_key AND ${sectionKey}=activity.section_key
      AND ${teacherStudentScope.replace(/\$2\b/g, 'activity.teacher_user_id')}
  )`;

  async function listMeetings(db, keys) {
    const result = await db.query(`
      SELECT 'advisory' AS id, 'Advisory / homeroom' AS label
      FROM class_adviser_assignments ca WHERE ca.school_id=$1 AND ca.adviser_user_id=$2
        AND regexp_replace(lower(trim(ca.grade_level)), '^grade[[:space:]]*', '')=$3 AND lower(trim(ca.section))=$4
      UNION
      SELECT p.period_id::text, coalesce(nullif(concat_ws(' · ',nullif(p.subject_name,''),nullif(p.period_name,'')),''),'Subject class')
      FROM class_periods p WHERE p.school_id=$1 AND p.active=TRUE
        AND regexp_replace(lower(trim(p.grade_level)), '^grade[[:space:]]*', '')=$3
        AND (p.section IS NULL OR lower(trim(p.section))=$4) AND ${teacherPeriod}
      ORDER BY 2,1`, keys);
    return result.rows;
  }

  route('get', teach + '/roster', teacher, async (req) => {
    const keys = await authorizedClass(pool, req.auth, req.query);
    const meetings = await listMeetings(pool, keys);
    const date = manilaToday();
    if (req.query.meeting && !meetings.some(({ id }) => id === req.query.meeting)) {
      throw problem(403, 'Select an assigned class meeting.');
    }
    const meeting = req.query.meeting || (meetings.length === 1 ? meetings[0].id : '');
    if (!meeting) return { meetings, rows: [], date };
    const { rows } = await pool.query(`
      SELECT s.student_id AS "studentId", CASE
        WHEN mark.status IN ('ABSENT','EXCUSED') OR ($5='advisory' AND EXISTS (
          SELECT 1 FROM sf2_daily_overrides o WHERE o.school_id=s.school_id AND o.student_id=s.student_id
            AND o.school_date=$6::date AND o.status='ABSENT'
        )) THEN 'ABSENT'
        WHEN mark.status IN ('PRESENT','LATE') OR EXISTS (
          SELECT 1 FROM attendance_events e WHERE e.school_id=s.school_id AND e.student_id=s.student_id
            AND e.school_date=$6::date AND e.event_type='TIME_IN' AND coalesce(e.sync_status,'ACCEPTED')='ACCEPTED'
            AND (($5='advisory' AND e.attendance_scope='ADVISORY')
              OR (e.attendance_scope='CLASS' AND e.period_id=NULLIF($5::text,'advisory')::uuid))
        ) THEN 'PRESENT'
        ELSE 'UNRECORDED' END AS attendance,
        coalesce(tally.count,0)::int AS count, tally.last_id AS "lastId"
      FROM students s ${enrollment}
      LEFT JOIN manual_attendance_marks mark ON mark.school_id=s.school_id AND mark.student_id=s.student_id
        AND mark.school_date=$6::date AND mark.period_id=NULLIF($5::text,'advisory')::uuid
      LEFT JOIN LATERAL (
        SELECT count(*) AS count, (array_agg(operation_id ORDER BY created_at DESC,operation_id DESC))[1] AS last_id
        FROM classroom_participation_events
        WHERE school_id=$1 AND teacher_user_id=$2 AND school_date=$6::date AND grade_key=$3 AND section_key=$4
          AND meeting=$5 AND student_id=s.student_id AND undone_at IS NULL
      ) tally ON TRUE
      WHERE ${classRoster} ORDER BY s.student_id`, [...keys, meeting, date]);
    return { meetings, meeting, date, rows };
  });

  route('post', teach + '/participation', teacher, async (req) => {
    const { meeting, date, studentId, operationId, undo } = req.body || {};
    if (!UUID.test(operationId || '') || !text(studentId, 200) || typeof undo !== 'boolean') {
      throw problem(400, 'Select a student and a valid tally action.');
    }
    const keys = await authorizedClass(pool, req.auth, req.body);
    if (!(await listMeetings(pool, keys)).some(({ id }) => id === meeting)) throw problem(403, 'Select an assigned class meeting.');
    if (date !== manilaToday()) throw problem(409, 'The school date changed. Refresh the class register.');
    const values = [...keys, meeting, date, studentId, operationId];
    const { rowCount } = undo ? await pool.query(`
      UPDATE classroom_participation_events SET undone_at=coalesce(undone_at,now())
      WHERE school_id=$1 AND teacher_user_id=$2 AND grade_key=$3 AND section_key=$4 AND meeting=$5
        AND school_date=$6::date AND student_id=$7 AND operation_id=$8
      RETURNING operation_id`, values) : await pool.query(`
      INSERT INTO classroom_participation_events
        (school_id,teacher_user_id,grade_key,section_key,meeting,school_date,student_id,operation_id)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8 FROM students s ${enrollment}
      WHERE s.student_id=$7 AND ${classRoster}
      ON CONFLICT (operation_id) DO UPDATE SET operation_id=EXCLUDED.operation_id
      WHERE classroom_participation_events.school_id=EXCLUDED.school_id
        AND classroom_participation_events.teacher_user_id=EXCLUDED.teacher_user_id
        AND classroom_participation_events.grade_key=EXCLUDED.grade_key
        AND classroom_participation_events.section_key=EXCLUDED.section_key
        AND classroom_participation_events.meeting=EXCLUDED.meeting
        AND classroom_participation_events.school_date=EXCLUDED.school_date
        AND classroom_participation_events.student_id=EXCLUDED.student_id
      RETURNING operation_id`, values);
    if (!rowCount) throw problem(409, 'This tally action is no longer available.');
    return { saved: true };
  });

  route('get', teach + '/activities', teacher, async (req) => {
    const keys = await authorizedClass(pool, req.auth, req.query);
    const { rows } = await pool.query(`
      SELECT DISTINCT ON (a.kind) a.*, (${activityOpen('a')}) AS open
      FROM classroom_activities a WHERE school_id=$1 AND teacher_user_id=$2 AND grade_key=$3 AND section_key=$4
        AND (a.created_at AT TIME ZONE 'Asia/Manila')::date=(now() AT TIME ZONE 'Asia/Manila')::date
      ORDER BY a.kind,a.created_at DESC`, keys);
    const result = await pool.query(`
      SELECT response_id,activity_id,round,answer,approved,answered
      FROM classroom_activity_responses WHERE activity_id=ANY($1::uuid[])
      ORDER BY created_at,response_id`, [rows.map((row) => row.activity_id)]);
    const reviewActivity = typeof req.query.reviewActivity === 'string' && UUID.test(req.query.reviewActivity)
      ? req.query.reviewActivity : '';
    return { activities: rows.map((row) => teacherActivityView(row, result.rows, reviewActivity)) };
  });

  route('post', teach + '/activities', teacher, (req) => transaction(pool, async (db) => {
    const { kind, operationId } = req.body || {};
    if (!UUID.test(operationId || '')) throw problem(400, 'A valid activity request ID is required.');
    const settings = activitySettings(kind, req.body);
    const keys = await authorizedClass(db, req.auth, req.body);
    const seconds = settings.seconds || 7200;
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [keys[0], [...keys.slice(1), kind].join('|')]);
    const existing = await db.query(`
      SELECT activity_id FROM classroom_activities
      WHERE activity_id=$5 AND school_id=$1 AND teacher_user_id=$2 AND grade_key=$3 AND section_key=$4 AND kind=$6`,
    [...keys, operationId, kind]);
    if (existing.rowCount) return { id: operationId };
    await db.query(`
      UPDATE classroom_activities SET closed_at=now()
      WHERE school_id=$1 AND teacher_user_id=$2 AND grade_key=$3 AND section_key=$4 AND kind=$5 AND closed_at IS NULL`, [...keys, kind]);
    const created = await db.query(`
      INSERT INTO classroom_activities (activity_id,school_id,teacher_user_id,grade_key,section_key,kind,settings,ends_at)
      VALUES ($5,$1,$2,$3,$4,$6,$7,now()+$8::int*interval '1 second')
      ON CONFLICT DO NOTHING RETURNING activity_id`, [...keys, operationId, kind, JSON.stringify(settings), seconds]);
    if (!created.rowCount) throw problem(409, 'This activity request ID was already used.');
    return { id: operationId };
  }));

  route('post', teach + '/activities/:id/action', teacher, (req) => transaction(pool, async (db) => {
    const { id } = req.params;
    if (!UUID.test(id)) throw problem(404, 'Activity not found.');
    const { action, round, responseId, answer, mode } = req.body || {};
    const { rows: [row] } = await db.query(`
      SELECT a.*, (${activityOpen('a')}) AS open FROM classroom_activities a
      WHERE a.school_id=$1 AND a.teacher_user_id=$2 AND a.activity_id=$3 FOR UPDATE`,
    [req.auth.schoolId, req.auth.userId, id]);
    if (!row) throw problem(404, 'Activity not found.');
    await authorizedClass(db, req.auth, { grade: row.grade_key, section: row.section_key });
    if (round !== row.round) throw problem(409, 'The activity moved to another round. Refresh and try again.');
    if (action === 'delete') {
      if (row.open) throw problem(409, 'Close the activity before deleting it.');
      // The locked activity row also serializes student submissions. Check every round, not just the current one.
      const removed = await db.query(`DELETE FROM classroom_activities a
        WHERE a.activity_id=$1 AND a.school_id=$2 AND a.teacher_user_id=$3
          AND NOT (${activityOpen('a')})
          AND NOT EXISTS (SELECT 1 FROM classroom_activity_responses r WHERE r.activity_id=a.activity_id)
        RETURNING a.activity_id`, [id, req.auth.schoolId, req.auth.userId]);
      if (!removed.rowCount) throw problem(409, 'Activities with responses cannot be deleted.');
      return { saved: true, deleted: true };
    } else if (action === 'close') {
      await db.query("UPDATE classroom_activities SET closed_at=coalesce(closed_at,now()), revealed=(revealed OR kind IN ('pulse','confidence','flash')) WHERE activity_id=$1", [id]);
    } else if (row.kind === 'cloud' && action === 'display-mode' && row.open &&
        ['live', 'review'].includes(mode)) {
      await db.query(`UPDATE classroom_activities SET settings=jsonb_set(settings,'{displayMode}',to_jsonb($2::text),true)
        WHERE activity_id=$1`, [id, mode]);
    } else if (['pulse', 'confidence'].includes(row.kind) && action === 'results-mode' && row.open &&
        ['live', 'hidden'].includes(mode)) {
      await db.query(`UPDATE classroom_activities SET settings=jsonb_set(settings,'{liveResults}',to_jsonb($2::boolean),true)
        WHERE activity_id=$1`, [id, mode === 'live']);
    } else if (row.kind === 'flash' && action === 'reveal') {
      await db.query('UPDATE classroom_activities SET revealed=true WHERE activity_id=$1', [id]);
    } else if (row.kind === 'flash' && action === 'next' && row.open && row.revealed && row.settings.items[round + 1]) {
      await db.query('UPDATE classroom_activities SET round=round+1,revealed=false WHERE activity_id=$1', [id]);
    } else if (row.kind === 'parking' && action === 'add' && row.open && text(answer, 240) && UUID.test(responseId || '')) {
      await db.query(`INSERT INTO classroom_activity_responses (response_id,activity_id,responder_id,round,answer)
        VALUES ($1,$2,NULL,0,$3) ON CONFLICT DO NOTHING`, [responseId, id, text(answer, 240)]);
    } else if (['parking','cloud'].includes(row.kind) && ['approve','hide','answered'].includes(action) &&
        (action !== 'answered' || row.kind === 'parking') && UUID.test(responseId || '')) {
      const setClause = { approve: 'approved=true', hide: 'approved=false', answered: 'answered=true' }[action];
      const result = await db.query(`UPDATE classroom_activity_responses SET ${setClause} WHERE activity_id=$1 AND response_id=$2`, [id, responseId]);
      if (!result.rowCount) throw problem(404, 'Response not found.');
    } else {
      throw problem(409, 'This activity action is no longer available.');
    }
    return { saved: true };
  }));

  route('get', learn, student, async (req) => {
    const { rows } = await pool.query(`
      SELECT activity.*, (${activityOpen('activity')}) AS open, u.display_name AS teacher_name, (
        SELECT count(*)::int FROM classroom_activity_responses r WHERE r.activity_id=activity.activity_id
          AND r.round=activity.round AND r.responder_id=$2
      ) AS response_count,
        CASE WHEN activity.kind='parking' THEN (
          SELECT json_agg(json_build_object('answer',r.answer,'answered',r.answered) ORDER BY r.created_at,r.response_id)
          FROM classroom_activity_responses r WHERE r.activity_id=activity.activity_id AND r.round=activity.round AND r.approved
        ) END AS questions
      FROM classroom_activities activity JOIN school_users u ON u.user_id=activity.teacher_user_id AND u.school_id=activity.school_id
      WHERE activity.school_id=$1 AND u.active=TRUE AND u.role='TEACHER'
        AND ((${activityOpen('activity')}) OR (activity.kind='flash' AND activity.revealed AND coalesce(activity.closed_at,activity.ends_at)>now()-interval '5 minutes'))
        AND ${studentMembership}
      ORDER BY activity.created_at DESC LIMIT 30`, [req.auth.schoolId, req.auth.studentId]);
    return { activities: rows.map((row) => safeActivity(row, { submitted: row.response_count > 0, responseCount: row.response_count })) };
  });

  route('post', learn + '/:id/response', student, (req) => transaction(pool, async (db) => {
    const { id } = req.params;
    const { responseId, answer, round } = req.body || {};
    if (!UUID.test(id) || !UUID.test(responseId || '') || !Number.isInteger(round) || round < 0 || round > 9) throw problem(400, 'Select a valid classroom activity.');
    const { rows: [row] } = await db.query(`
      SELECT activity.*, (${activityOpen('activity')}) AS open FROM classroom_activities activity
      JOIN school_users u ON u.user_id=activity.teacher_user_id AND u.school_id=activity.school_id
      WHERE activity.school_id=$1 AND activity.activity_id=$3 AND u.active=TRUE AND u.role='TEACHER' AND ${studentMembership} FOR UPDATE OF activity`,
    [req.auth.schoolId, req.auth.studentId, id]);
    if (!row) throw problem(404, 'Activity not found.');
    const values = [id, req.auth.studentId, round, responseId];
    const { rows: [prior] } = await db.query(`
      SELECT response_id,answer,created_at,count(*) OVER ()::int AS count
      FROM classroom_activity_responses WHERE activity_id=$1 AND responder_id=$2 AND round=$3
      ORDER BY (response_id=$4) DESC, created_at DESC LIMIT 1`, values);
    if (prior?.response_id === responseId && prior.answer === answer) {
      return { saved: true, ...(row.kind === 'cloud' ? { responseCount: prior.count } : {}) };
    }
    if (round !== row.round || !row.open || row.revealed) throw problem(409, 'This round is closed.');
    const maxResponses = row.kind === 'parking' ? 5 : row.kind === 'cloud' ? cloudLimit(row.settings) : 1;
    if (prior && maxResponses !== 'unlimited' && prior.count >= maxResponses) {
      throw problem(409, 'You already submitted the maximum responses for this activity.');
    }
    const cleanAnswer = responseAnswer(row, answer);
    if (row.kind === 'cloud') {
      // Block repeated words from the same learner even if case or spacing differs.
      const normalized = cleanAnswer.toLocaleLowerCase().replace(/\s+/g, ' ');
      const duplicate = await db.query(`
        SELECT 1 FROM classroom_activity_responses
        WHERE activity_id=$1 AND responder_id=$2 AND round=$3
          AND lower(regexp_replace(btrim(answer), '[[:space:]]+', ' ', 'g'))=$4
        LIMIT 1`, [id, req.auth.studentId, round, normalized]);
      if (duplicate.rowCount) throw problem(409, 'You already shared that word. Try a different idea.');
      // Unlimited mode still requires a short pause to prevent rapid-fire spam.
      if (maxResponses === 'unlimited' && prior &&
          Date.now() - new Date(prior.created_at).getTime() < 2000) {
        throw problem(429, 'Wait two seconds before sharing another word.');
      }
    }
    const result = await db.query(`
      INSERT INTO classroom_activity_responses (activity_id,responder_id,round,response_id,answer,approved)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [...values, cleanAnswer, row.kind === 'cloud' && row.settings.displayMode === 'live']);
    if (!result.rowCount) throw problem(409, 'This response request ID was already used.');
    return { saved: true, ...(row.kind === 'cloud' ? { responseCount: Number(prior?.count || 0) + 1 } : {}) };
  }));
}

module.exports = { registerClassroomActivityRoutes, activitySettings, safeActivity, teacherActivityView };
