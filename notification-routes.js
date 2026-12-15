'use strict';
const { createHash } = require('node:crypto');

// Server-authoritative, tenant-scoped notification inbox.
// No notification reads or writes are authorized from client-supplied user/school IDs.
function registerNotificationRoutes(app, pool, auth) {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function own(req, res, next) {
    const a = req.auth;
    if (a?.type === 'PLATFORM_USER' && req.path.startsWith('/api/platform/notifications')) {
      req.notificationOwner = { kind: 'PLATFORM', id: a.userId, schoolId: null };
    } else if (a?.type === 'STUDENT') {
      req.notificationOwner = { kind: 'STUDENT', id: a.studentAccountId, schoolId: a.schoolId };
    } else if (a?.type === 'SCHOOL_USER') {
      req.notificationOwner = { kind: 'SCHOOL_USER', id: a.userId, schoolId: a.schoolId };
    } else {
      return res.status(403).json({ error: 'Your account cannot access notifications.' });
    }
    return next();
  }
  const scope = owner => [
    owner.kind, owner.id, owner.schoolId
  ];
  const where = "recipient_kind=$1 AND recipient_id=$2 AND school_id IS NOT DISTINCT FROM $3";

  function mount(base, authentication) {
    app.get(base, authentication, own, async (req, res) => {
      const owner = req.notificationOwner;
      const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
      const offset = Math.min(10000, Math.max(0, Number.parseInt(req.query.offset, 10) || 0));
      const filter = String(req.query.filter || 'ALL').toUpperCase();
      const q = String(req.query.q || '').trim().slice(0, 100);
      if (!['ALL', 'UNREAD', 'REQUEST', 'APPROVAL', 'SYSTEM'].includes(filter))
        return res.status(400).json({ error: 'Invalid notification filter.' });
      const args = scope(owner);
      let conditions = where;
      if (filter === 'UNREAD') conditions += ' AND read_at IS NULL';
      else if (filter !== 'ALL') { args.push(filter); conditions += ' AND category=$' + args.length; }
      if (q) {
        args.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%');
        conditions += " AND (title ILIKE $" + args.length + " OR body ILIKE $" + args.length + ")";
      }
      try {
        const [unread, list] = await Promise.all([
          pool.query('SELECT count(*)::int AS count FROM user_notifications WHERE ' + where + ' AND read_at IS NULL', scope(owner)),
          pool.query('SELECT notification_id AS "notificationId",category,title,body,request_type AS "requestType",request_id AS "requestId",status,action_url AS "actionUrl",created_at AS "createdAt",updated_at AS "updatedAt",read_at AS "readAt" FROM user_notifications WHERE ' +
            conditions + ' ORDER BY created_at DESC,notification_id DESC LIMIT $' + (args.length + 1) +
            ' OFFSET $' + (args.length + 2), [...args, limit + 1, offset])
        ]);
        res.setHeader('Cache-Control', 'private, no-store');
        const page = {
          notifications: list.rows.slice(0, limit),
          unreadCount: unread.rows[0]?.count || 0,
          nextOffset: list.rows.length > limit ? offset + limit : null
        };
        // Compare only after live authentication, tenant checks and both reads.
        // The tab retains a validator in memory. No shared inbox is stored.
        const digest = createHash('sha256').update(JSON.stringify([
          scope(owner), filter, q, limit, offset, page
        ])).digest('base64url');
        const tag = 'W/"inbox-' + digest + '"';
        res.setHeader('ETag', tag);
        if (req.headers?.['if-none-match'] === tag) return res.status(304).end();
        res.json(page);
      } catch (error) {
        console.error('Notification inbox:', error.message);
        res.status(503).json({ error: 'Notifications are temporarily unavailable.' });
      }
    });

    app.patch(base + '/:id/read', authentication, own, async (req, res) => {
      if (!UUID.test(req.params.id))
        return res.status(400).json({ error: 'Invalid notification ID.' });
      try {
        const result = await pool.query(
          'UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()),updated_at=NOW() WHERE ' +
          where + ' AND notification_id=$4 RETURNING notification_id',
          [...scope(req.notificationOwner), req.params.id]
        );
        res.setHeader('Cache-Control', 'private, no-store');
        return result.rowCount ? res.json({ success: true }) : res.status(404).json({ error: 'Notification not found.' });
      } catch (error) {
        console.error('Notification read:', error.message);
        return res.status(503).json({ error: 'Unable to update notification.' });
      }
    });

    app.post(base + '/:id/coverage-response', authentication, own, async (req,res) => {
      if(req.auth?.role!=='TEACHER'||req.notificationOwner.kind!=='SCHOOL_USER')return res.status(403).json({error:'Only the assigned teacher can respond.'});
      const decision=String(req.body?.decision||'').toUpperCase();
      if(!UUID.test(String(req.params.id||''))||!['ACCEPT','DECLINE'].includes(decision))return res.status(400).json({error:'Choose Accept or Decline.'});
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),16016)',[req.auth.schoolId]);
        const found=await client.query(`SELECT a.adjustment_id,a.school_id,a.period_id,a.reason_type,a.notes,a.teacher_user_id,p.department_id,p.period_name,p.grade_level,p.section,
          to_char(a.school_date,'YYYY-MM-DD') AS class_date,to_char(COALESCE(a.start_time,p.start_time),'HH24:MI') AS start_time,to_char(COALESCE(a.end_time,p.end_time),'HH24:MI') AS end_time,
          ((a.school_date+COALESCE(a.end_time,p.end_time)) AT TIME ZONE 'Asia/Manila'<=NOW()) AS elapsed
          FROM user_notifications n JOIN schedule_day_adjustments a ON a.school_id=n.school_id AND a.adjustment_id=n.request_id JOIN class_periods p ON p.school_id=a.school_id AND p.period_id=a.period_id
          WHERE n.school_id=$1 AND n.recipient_kind='SCHOOL_USER' AND n.recipient_id=$2 AND n.notification_id=$3 AND n.request_type='CLASS_COVERAGE' AND n.status='AWAITING_ACCEPTANCE'
            AND a.teacher_user_id=$2 AND a.adjustment_type='SUBSTITUTE' AND a.coverage_ack_status='PENDING' FOR UPDATE OF a`,[req.auth.schoolId,req.auth.userId,req.params.id]);
        const a=found.rows[0];
        if(!a||a.elapsed){await client.query('ROLLBACK');return res.status(409).json({error:'This assignment is no longer awaiting a response or the class has ended. Contact your Department Head.'});}
        if(decision==='ACCEPT'){
          const {checkTeacherAvailability}=require('./teacher-availability');
          const available=await checkTeacherAvailability(client,a.school_id,a.teacher_user_id,a.class_date,a.start_time,a.end_time);
          if(!available.available){await client.query('ROLLBACK');return res.status(409).json({error:available.message});}
          await client.query("UPDATE schedule_day_adjustments SET coverage_ack_status='ACCEPTED',coverage_responded_at=NOW() WHERE school_id=$1 AND adjustment_id=$2",[a.school_id,a.adjustment_id]);
        }else{
          const evidence=await client.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=$1 AND e.period_id=$2 AND e.school_date=$3::date)
            OR EXISTS(SELECT 1 FROM manual_attendance_marks m WHERE m.school_id=$1 AND m.period_id=$2 AND m.school_date=$3::date)
            OR EXISTS(SELECT 1 FROM class_qr_sessions q WHERE q.school_id=$1 AND q.period_id=$2 AND q.school_date=$3::date)
            OR EXISTS(SELECT 1 FROM class_attendance_finalizations f WHERE f.school_id=$1 AND f.period_id=$2 AND f.school_date=$3::date AND f.finalized=TRUE)`,[a.school_id,a.period_id,a.class_date]);
          if(evidence.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Attendance already exists. Ask your Department Head to review without changing attendance.'});}
          await client.query("UPDATE schedule_day_adjustments SET coverage_ack_status='DECLINED',coverage_responded_at=NOW() WHERE school_id=$1 AND adjustment_id=$2",[a.school_id,a.adjustment_id]);
          if(a.reason_type==='OFFICIAL_BUSINESS')await client.query(`UPDATE staff_ob_class_coverage SET status='NEEDS_COVERAGE',substitute_user_id=NULL,assigned_by_user_id=NULL,assigned_at=NULL
            WHERE school_id=$1 AND period_id=$2 AND class_date=$3::date AND substitute_user_id=$4 AND status='SUBSTITUTE_ASSIGNED' AND $5='OB coverage '||request_id::text`,[a.school_id,a.period_id,a.class_date,a.teacher_user_id,a.notes]);
          await client.query('DELETE FROM schedule_day_adjustments WHERE school_id=$1 AND adjustment_id=$2',[a.school_id,a.adjustment_id]);
        }
        const status=decision==='ACCEPT'?'ACCEPTED':'DECLINED';
        await client.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details) VALUES($1,'SCHOOL',$2,$3,'schedule_day_adjustment',$4,$5::jsonb)`,[a.school_id,req.auth.userId,'CLASS_COVERAGE_'+status,a.adjustment_id,JSON.stringify({periodId:a.period_id,classDate:a.class_date})]);
        await client.query(`INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
          SELECT $1,'SCHOOL_USER',u.user_id,'cover-response:'||$2::uuid::text||':'||$3,'SYSTEM',CASE WHEN $3='ACCEPTED' THEN 'Class coverage accepted' ELSE 'Class coverage declined — reassignment needed' END,
          t.display_name||' '||lower($3)||' coverage for '||$5||' on '||$6||'.','COVERAGE',$2::uuid,$3,'/portal.html?view=dashboard'
          FROM school_users u JOIN school_users t ON t.school_id=u.school_id AND t.user_id=$4 WHERE u.school_id=$1 AND u.role='DEPARTMENT_HEAD' AND u.active=TRUE AND u.department_id=$7
          ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[a.school_id,a.adjustment_id,status,a.teacher_user_id,[a.grade_level,a.section,a.period_name].filter(Boolean).join(' · '),a.class_date,a.department_id]);
        await client.query('COMMIT');res.setHeader('Cache-Control','private, no-store');return res.json({status});
      }catch(error){await client.query('ROLLBACK').catch(()=>{});console.error('Coverage response:',error.message);return res.status(503).json({error:'Unable to record coverage response. Please retry.'});}finally{client.release();}
    });
    app.post(base + '/read-all', authentication, own, async (req, res) => {
      try {
        const result = await pool.query(
          'UPDATE user_notifications SET read_at=NOW(),updated_at=NOW() WHERE ' + where + ' AND read_at IS NULL',
          scope(req.notificationOwner)
        );
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ success: true, updated: result.rowCount });
      } catch (error) {
        console.error('Notification read-all:', error.message);
        res.status(503).json({ error: 'Unable to update notifications.' });
      }
    });
    // Hard-delete only the signed-in recipient's notification row.
    // Underlying requests, school records, and audit trails are never changed.
    app.delete(base + '/:id', authentication, own, async (req, res) => {
      if (!UUID.test(String(req.params.id || '')))
        return res.status(400).json({ error: 'Invalid notification ID.' });
      try {
        const result = await pool.query(
          'DELETE FROM user_notifications WHERE ' + where + " AND notification_id=$4 AND NOT (request_type IS NOT DISTINCT FROM 'CLASS_COVERAGE' AND status IS NOT DISTINCT FROM 'AWAITING_ACCEPTANCE') AND NOT (request_type IS NOT DISTINCT FROM 'COVERAGE_ACK' AND status IS NOT DISTINCT FROM 'PENDING') RETURNING notification_id",
          [...scope(req.notificationOwner), req.params.id]
        );
        res.setHeader('Cache-Control', 'private, no-store');
        return result.rowCount
          ? res.json({ success: true, deleted: 1 })
          : res.status(404).json({ error: 'Notification not found.' });
      } catch (error) {
        console.error('Notification delete:', error.message);
        return res.status(503).json({ error: 'Unable to delete notification.' });
      }
    });

    // Bulk cleanup is deliberately read-only messages: unread reminders and
    // pending-approval alerts cannot disappear through a one-click cleanup.
    app.post(base + '/delete-read', authentication, own, async (req, res) => {
      try {
        const result = await pool.query(
          'DELETE FROM user_notifications WHERE ' + where + " AND read_at IS NOT NULL AND NOT (request_type IS NOT DISTINCT FROM 'CLASS_COVERAGE' AND status IS NOT DISTINCT FROM 'AWAITING_ACCEPTANCE') AND NOT (request_type IS NOT DISTINCT FROM 'COVERAGE_ACK' AND status IS NOT DISTINCT FROM 'PENDING')",
          scope(req.notificationOwner)
        );
        res.setHeader('Cache-Control', 'private, no-store');
        return res.json({ success: true, deleted: result.rowCount });
      } catch (error) {
        console.error('Notification delete-read:', error.message);
        return res.status(503).json({ error: 'Unable to delete read notifications.' });
      }
    });

  }
  mount('/api/notifications', auth.authenticateSchoolClient);
  mount('/api/platform/notifications', auth.authenticatePlatform);
}
module.exports = { registerNotificationRoutes };
