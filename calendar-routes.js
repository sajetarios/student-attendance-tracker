'use strict';

const { isValidSchoolDate } = require('./attendance-domain');
const validMonth = month => typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && !month.startsWith('0000-');

function datesFor(month, overrides = []) {
  if (!validMonth(month)) throw new Error('Invalid reporting month.');
  const overridesByDate = new Map(overrides.map(row => [row.date, row.isInstructional]));
  const last = new Date(`${month}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  const dates = [];
  for (let day = 1; day <= last.getUTCDate(); day++) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (overridesByDate.has(date) ? overridesByDate.get(date) : ![0, 6].includes(weekday)) dates.push(date);
  }
  return dates;
}

async function calendarFor(pool, schoolId, month) {
  const result = await pool.query(
    `SELECT school_date::text AS date, title, is_instructional AS "isInstructional"
     FROM school_calendar_dates WHERE school_id=$1 AND school_date >= $2::date AND school_date < ($2::date + INTERVAL '1 month') ORDER BY school_date`,
    [schoolId, `${month}-01`]
  );
  return result.rows;
}

function registerCalendarRoutes(app, pool, { authenticateSchoolClient, requireSchoolUser, requireSchoolAdmin }) {
  app.get('/api/calendar', authenticateSchoolClient, requireSchoolUser, async (req, res) => {
    if (!validMonth(req.query.month)) return res.status(400).json({ error: 'Select a valid month (YYYY-MM).' });
    const entries = await calendarFor(pool, req.auth.schoolId, req.query.month);
    return res.json({ days: entries, instructionalDates: datesFor(req.query.month, entries), month: req.query.month });
  });

  const save = remove => async (req, res) => {
    if (!isValidSchoolDate(req.params.date)) return res.status(400).json({ error: 'Provide a valid calendar date.' });
    const { title, isInstructional } = req.body || {};
    if (!remove && (typeof title !== 'string' || !title.trim() || title.trim().length > 160 || typeof isInstructional !== 'boolean')) {
      return res.status(400).json({ error: 'Provide a title and choose whether classes are held.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (remove) {
        await client.query('DELETE FROM school_calendar_dates WHERE school_id=$1 AND school_date=$2', [req.auth.schoolId, req.params.date]);
      } else {
        await client.query(
          `INSERT INTO school_calendar_dates(school_id,school_date,title,is_instructional,recorded_by_user_id)
           VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,school_date) DO UPDATE SET title=EXCLUDED.title,
           is_instructional=EXCLUDED.is_instructional, recorded_by_user_id=EXCLUDED.recorded_by_user_id, updated_at=NOW()`,
          [req.auth.schoolId, req.params.date, title.trim(), isInstructional, req.auth.userId]
        );
      }
      await client.query(
        `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
         VALUES($1,'SCHOOL',$2,$3,'school_calendar',$4,$5::jsonb)`,
        [req.auth.schoolId, req.auth.userId, remove ? 'SCHOOL_CALENDAR_REMOVE' : 'SCHOOL_CALENDAR_SAVE', req.params.date,
          JSON.stringify(remove ? {} : { title: title.trim(), isInstructional })]
      );
      await client.query('COMMIT');
      return res.json({ ok: true });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  };
  app.put('/api/calendar/:date', authenticateSchoolClient, requireSchoolAdmin, save(false));
  app.delete('/api/calendar/:date', authenticateSchoolClient, requireSchoolAdmin, save(true));
}

module.exports = { datesFor, validMonth, calendarFor, registerCalendarRoutes };
