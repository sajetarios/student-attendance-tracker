'use strict';

const crypto = require('node:crypto');
const {receiveCloudOperation,NeedsReview} = require('./cloud-mixed-operations');
const {lockLearnerDays,hasConfirmedAbsence,timeOutIssue} = require('./attendance-write-integrity');
const {prepareCloudEvent,cloudMetadata,sameCloudEvent,replayResult} = require('./cloud-attendance-replay');

async function findCloudEvent(client,eventId) {
  const result=await client.query(`SELECT e.*,e.school_date::text AS school_date,p.period_name,p.subject_name,
      p.grade_level AS period_grade_level,p.section AS period_section,
      p.start_time AS period_start_time,p.end_time AS period_end_time
    FROM attendance_events e LEFT JOIN class_periods p
      ON p.school_id=e.school_id AND p.period_id=e.period_id WHERE e.event_id=$1`,[eventId]);
  return result.rows[0]||null;
}

const SECRET = () => process.env.CLOUD_SYNC_SHARED_SECRET || '';
function secretForSchool(schoolCode = '') {
  const code = String(schoolCode || '').trim();
  if (code) {
    try {
      const map = JSON.parse(process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON || '{}');
      const found = Object.entries(map).find(([key]) => key.toLowerCase() === code.toLowerCase())?.[1];
      if (typeof found === 'string' && found.length >= 32) return found;
    } catch { /* fallback to global secret if configured */ }
  }
  return SECRET();
}
const secretReady = (schoolCode = '') => secretForSchool(schoolCode).length >= 32;
const sign = (secret, timestamp, nonce, body) => crypto.createHmac('sha256', secret)
  .update(`${timestamp}.${nonce}.`).update(body).digest('hex');
const safeEqualHex = (left, right) => {
  if (!/^[a-f0-9]{64}$/i.test(left || '') || !/^[a-f0-9]{64}$/i.test(right || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
};

function signedHeaders(body = '', schoolCode = '') {
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID();
  return { 'X-Cloud-Timestamp': timestamp, 'X-Cloud-Nonce': nonce,
    'X-Cloud-Signature': sign(secretForSchool(schoolCode), timestamp, nonce, body) };
}

function verifyCloudSignature(req, res, next) {
  if (!secretReady()) return res.status(503).json({ error: 'Cloud sync is not configured on this server.' });
  const timestamp = req.get('X-Cloud-Timestamp') || '';
  const nonce = req.get('X-Cloud-Nonce') || '';
  const supplied = req.get('X-Cloud-Signature') || '';
  const body = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.alloc(0);
  if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000 ||
      !/^[0-9a-f-]{36}$/i.test(nonce) || !safeEqualHex(sign(SECRET(), timestamp, nonce, body), supplied)) {
    return res.status(401).json({ error: 'Cloud sync request signature is invalid or expired.' });
  }
  req.cloudSyncNonce = nonce;
  return next();
}

// New mixed-type relay requires one separate HMAC secret per school. A global
// cloud secret must not let one local school impersonate another tenant.
function verifySchoolCloudSignature(req,res,next) {
  const code=typeof req.body?.schoolCode==='string'?req.body.schoolCode.trim():'';
  let map={};
  try { map=JSON.parse(process.env.CLOUD_SYNC_SCHOOL_SECRETS_JSON||'{}'); }
  catch { return res.status(503).json({error:'Cloud school secrets are misconfigured.'}); }
  const secret=Object.entries(map).find(([key])=>key.toLowerCase()===code.toLowerCase())?.[1];
  if(!code || typeof secret!=='string' || secret.length<32)
    return res.status(503).json({error:'Per-school cloud synchronization credentials are not configured.'});
  const timestamp=req.get('X-Cloud-Timestamp')||'';
  const nonce=req.get('X-Cloud-Nonce')||'';
  const supplied=req.get('X-Cloud-Signature')||'';
  const body=Buffer.isBuffer(req.rawBody)?req.rawBody:Buffer.alloc(0);
  if(!/^\d{13}$/.test(timestamp)||Math.abs(Date.now()-Number(timestamp))>5*60*1000||
     !/^[0-9a-f-]{36}$/i.test(nonce)||!safeEqualHex(sign(secret,timestamp,nonce,body),supplied))
    return res.status(401).json({error:'School cloud request signature is invalid or expired.'});
  req.cloudSyncNonce=nonce;
  return next();
}

// Environment settings are applied at process startup. Share this gate between
// startup scheduling and manual outbox processing; never log credential values.
function cloudSyncConfigured(env = process.env) {
  if (typeof env.CLOUD_SYNC_SHARED_SECRET === 'string' && env.CLOUD_SYNC_SHARED_SECRET.length >= 32) return true;
  try {
    const map = JSON.parse(env.CLOUD_SYNC_SCHOOL_SECRETS_JSON || '{}');
    return Object.values(map).some(v => typeof v === 'string' && v.length >= 32);
  } catch { return false; }
}
let processingCloudOutbox = false;
async function processCloudSyncOutbox(pool, { schoolId = null } = {}) {
  if(!cloudSyncConfigured())return {sent:0,failed:0,review:0,skipped:true};
  if(processingCloudOutbox)return {sent:0,failed:0,review:0,skipped:true};
  processingCloudOutbox=true;
  try {
    // Recovery after a server restart never discards an unacknowledged operation.
    for(const table of ['school_cloud_sync_outbox','school_cloud_sync_operations']){
      await pool.query(`UPDATE ${table} SET status='RETRY',next_attempt_at=NOW(),updated_at=NOW()
        WHERE status='PROCESSING' AND updated_at<NOW()-INTERVAL '15 minutes'`);
    }
    // Select only actionable rows (PENDING/RETRY/PROCESSING) for schools that do NOT
    // have an earlier unresolved REVIEW row, so one school's REVIEW items never fill
    // the global LIMIT 100 and starve other schools.
    const selected=await pool.query(`
      SELECT q.kind,q."rowId",q."operationId",q."schoolId",
        s.school_code AS "schoolCode",c.cloud_base_url AS "cloudBaseUrl",
        q.payload,q.status,q."nextAttemptAt",q."createdAt"
      FROM (
        SELECT 'QR_SCAN'::text AS kind,outbox_id::text AS "rowId",
          event_id AS "operationId",school_id AS "schoolId",payload,
          status,next_attempt_at AS "nextAttemptAt",created_at AS "createdAt"
        FROM school_cloud_sync_outbox WHERE status IN ('PENDING','RETRY','PROCESSING')
        UNION ALL
        SELECT operation_type AS kind,operation_id::text AS "rowId",
          operation_id AS "operationId",school_id AS "schoolId",payload,
          status,next_attempt_at AS "nextAttemptAt",created_at AS "createdAt"
        FROM school_cloud_sync_operations WHERE status IN ('PENDING','RETRY','PROCESSING')
      ) q
      JOIN school_cloud_sync_settings c ON c.school_id=q."schoolId"
        AND c.enabled=TRUE AND c.cloud_base_url IS NOT NULL
      JOIN schools s ON s.school_id=q."schoolId" AND s.active=TRUE
      WHERE ($1::uuid IS NULL OR q."schoolId"=$1::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM school_cloud_sync_outbox r WHERE r.school_id=q."schoolId" AND r.status IN ('REVIEW') AND r.created_at <= q."createdAt"
        )
        AND NOT EXISTS (
          SELECT 1 FROM school_cloud_sync_operations r WHERE r.school_id=q."schoolId" AND r.status IN ('REVIEW') AND r.created_at <= q."createdAt"
        )
      ORDER BY q."createdAt" ASC,q.kind ASC,q."rowId" ASC LIMIT 100`, [schoolId]);
    let sent=0,failed=0,review=0;
    const blockedSchools=new Set();
    for(const row of selected.rows){
      if(blockedSchools.has(String(row.schoolId)))continue;
      if(!secretReady(row.schoolCode)){blockedSchools.add(String(row.schoolId));continue;}
      const due=new Date(row.nextAttemptAt).getTime()<=Date.now();
      if(row.status==='REVIEW' || row.status==='PROCESSING' || !due){
        blockedSchools.add(String(row.schoolId));
        continue;
      }
      const legacy=row.kind==='QR_SCAN';
      const table=legacy?'school_cloud_sync_outbox':'school_cloud_sync_operations';
      const column=legacy?'outbox_id':'operation_id';
      const claimed=await pool.query(`
        UPDATE ${table} SET status='PROCESSING',attempts=attempts+1,updated_at=NOW()
        WHERE ${column}=$1 AND status IN ('PENDING','RETRY') RETURNING attempts`,
        [row.rowId]);
      if(!claimed.rowCount){blockedSchools.add(String(row.schoolId));continue;}
      try {
        const body=JSON.stringify(legacy
          ? {schoolCode:row.schoolCode,events:[row.payload]}
          : {schoolCode:row.schoolCode,operation:row.payload});
        const endpoint=legacy?'/api/cloud-sync/receive':'/api/cloud-sync/receive-operations';
        const response=await fetch(row.cloudBaseUrl.replace(/\/+$/,'')+endpoint,{
          method:'POST',headers:{'Content-Type':'application/json',...signedHeaders(body, row.schoolCode)},
          body,signal:AbortSignal.timeout(15000)
        });
        const data=await response.json().catch(()=>({}));
        const item=data.results?.[0]||{};
        const echoed=legacy?item.eventId:item.operationId;
        if(!response.ok)throw new Error(data.error||'Cloud returned HTTP '+response.status);
        if(String(echoed)!==String(row.operationId))
          throw new Error('Cloud response did not acknowledge the expected operation ID.');
        const accepted=legacy?['ACCEPTED','ALREADY_SYNCED','DUPLICATE'] : ['ACCEPTED','ALREADY_SYNCED'];
        if(accepted.includes(item.status)){
          await pool.query(`UPDATE ${table} SET status='SENT',last_error=NULL,
            sent_at=NOW(),updated_at=NOW() WHERE ${column}=$1`,[row.rowId]);
          await pool.query(`UPDATE school_cloud_sync_settings
            SET last_success_at=NOW(),last_error=NULL,updated_at=NOW() WHERE school_id=$1`,
            [row.schoolId]);
          sent++;
          continue;
        }
        if(['REJECTED','NEEDS_REVIEW'].includes(item.status)){
          const reason=String(item.reason||item.code||'Cloud rejected this record for review.').slice(0,500);
          await pool.query(`UPDATE ${table} SET status='REVIEW',
            last_error=$2,updated_at=NOW() WHERE ${column}=$1`,[row.rowId,reason]);
          await pool.query('UPDATE school_cloud_sync_settings SET last_error=$2 WHERE school_id=$1',
            [row.schoolId,reason]);
          review++;
          blockedSchools.add(String(row.schoolId));
          continue;
        }
        throw new Error('Cloud returned an unexpected synchronization result.');
      }catch(error){
        const attempts=claimed.rows[0].attempts;
        const delaySeconds=Math.min(3600,15*(2**Math.min(attempts-1,8)));
        const reason=String(error.message||'Cloud forwarding failed.').slice(0,500);
        await pool.query(`UPDATE ${table} SET status='RETRY',last_error=$2,updated_at=NOW(),
          next_attempt_at=NOW()+($3::text || ' seconds')::interval WHERE ${column}=$1`,
          [row.rowId,reason,delaySeconds]);
        await pool.query('UPDATE school_cloud_sync_settings SET last_error=$2 WHERE school_id=$1',
          [row.schoolId,reason]);
        failed++;
        blockedSchools.add(String(row.schoolId));
      }
    }
    return {sent,failed,review,skipped:false};
  }finally{processingCloudOutbox=false;}
}

function registerCloudSyncRoutes(app, pool, { authenticateSchoolClient, requireSchoolAdmin }) {
  app.post('/api/cloud-sync/receive-operations',verifySchoolCloudSignature,async(req,res)=>{
    const schoolCode=typeof req.body?.schoolCode==='string'?req.body.schoolCode.trim():'';
    const operation=req.body?.operation;
    if(!schoolCode || !operation || typeof operation!=='object'||Array.isArray(operation))
      return res.status(400).json({error:'Provide an authorized school code and one typed operation.'});
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("DELETE FROM cloud_sync_nonces WHERE received_at<NOW()-INTERVAL '1 day'");
      await client.query('INSERT INTO cloud_sync_nonces(nonce) VALUES($1)',[req.cloudSyncNonce]);
      const school=await client.query(
        'SELECT school_id FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE',[schoolCode]);
      if(!school.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Cloud school is not registered or active.'});}
      // Keep a successfully authenticated request nonce, even when a mark or
      // register conflicts. Rolling back the entire transaction on a logical
      // conflict would make the same signed nonce reusable for five minutes.
      await client.query('SAVEPOINT cloud_apply');
      let result;
      try {
        result=await receiveCloudOperation(client,school.rows[0].school_id,operation);
      } catch (error) {
        if(!(error instanceof NeedsReview))throw error;
        await client.query('ROLLBACK TO SAVEPOINT cloud_apply');
        await client.query('COMMIT'); // nonce persists, rejected data does not
        return res.json({results:[{operationId:operation?.operationId||null,
          status:'NEEDS_REVIEW',code:error.code,reason:error.message}]});
      }
      await client.query('COMMIT');
      return res.json({results:[result],serverTime:new Date().toISOString()});
    }catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      if(error.code==='23505')
        return res.status(409).json({error:'Duplicate request nonce or concurrent operation. Retry with a fresh signed request.'});
      console.error('Cloud typed attendance synchronization failed:',error.message);
      return res.status(500).json({error:'Unable to apply cloud attendance operation.'});
    }finally {client.release();}
  });

  app.post('/api/cloud-sync/health-school',verifySchoolCloudSignature,async(req,res)=>{
    try{
      await pool.query("DELETE FROM cloud_sync_nonces WHERE received_at<NOW()-INTERVAL '1 day'");
      await pool.query('INSERT INTO cloud_sync_nonces(nonce) VALUES($1)',[req.cloudSyncNonce]);
      const school=await pool.query(
        'SELECT 1 FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE',
        [req.body.schoolCode]);
      if(!school.rowCount)return res.status(404).json({error:'Cloud school is not registered.'});
      return res.json({ok:true,service:'attendigo-school-cloud-sync',timestamp:new Date().toISOString()});
    }catch(error){
      return res.status(error.code==='23505'?409:500).json({
        error:error.code==='23505'?'Cloud request nonce was already used.':'Cloud school health check failed.'});
    }
  });

  app.get('/api/cloud-sync/health', verifyCloudSignature, async (req, res) => {
    try {
      await pool.query('DELETE FROM cloud_sync_nonces WHERE received_at<NOW()-INTERVAL \'1 day\'');
      await pool.query('INSERT INTO cloud_sync_nonces(nonce) VALUES($1)', [req.cloudSyncNonce]);
      return res.json({ ok: true, service: 'school-attendance-cloud-sync', timestamp: new Date().toISOString() });
    } catch (err) {
      return res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'Cloud sync request was already used.' : 'Cloud sync health check failed.' });
    }
  });

  app.post('/api/cloud-sync/receive', verifySchoolCloudSignature, async (req, res) => {
    const schoolCode = typeof req.body?.schoolCode === 'string' ? req.body.schoolCode.trim() : '';
    const events = req.body?.events;
    if (!schoolCode || !Array.isArray(events) || events.length < 1 || events.length > 100) {
      return res.status(400).json({ error: 'Provide a school code and 1 to 100 attendance events.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM cloud_sync_nonces WHERE received_at<NOW()-INTERVAL \'1 day\'');
      await client.query('INSERT INTO cloud_sync_nonces(nonce) VALUES($1)', [req.cloudSyncNonce]);
      const school = await client.query('SELECT school_id,school_code FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE', [schoolCode]);
      if (!school.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'The destination school code is not registered.' }); }
      const schoolId = school.rows[0].school_id;
      const sourceCode=school.rows[0].school_code||schoolCode;
      const results=Array(events.length);
      const prepared=events.map((event,index)=>({index,...prepareCloudEvent(event,schoolId,sourceCode)}));
      const reject=(item,reason,code)=>{results[item.index]={eventId:events[item.index]?.eventId||null,
        status:'REJECTED',reason,...(code?{code}:{})};};
      const replay=(item,row)=>{
        if(sameCloudEvent(row,item,schoolId))results[item.index]=replayResult(row,item.event.eventId);
        else reject(item,'Event ID belongs to a different school, source, or attendance payload.');
      };
      for(const item of prepared)if(item.error)reject(item,item.error);
      // Every global UUID is claimed before any class or learner lock. The
      // entire batch is prepared before taking the next lock level, so reverse
      // batches cannot hold learner A while waiting for another class barrier.
      for(const id of [...new Set(prepared.filter(item=>!item.error).map(item=>item.event.eventId))].sort()){
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',
          ['ATTENDANCE_EVENT',id]);
      }
      const ready=[];
      for (const item of prepared) {
        if(item.error)continue;
        const event=item.event;
        // A signed QR record is proof of an observed scan, NOT authorization to
        // create/reassign a learner. Master records and school-year enrollment
        // must be independently provisioned on the receiving cloud school.
        // The latest active-year enrollment wins over old QR snapshot fields.
        const priorEvent=await findCloudEvent(client,event.eventId);
        if(priorEvent){replay(item,priorEvent);continue;}
        if(item.timeIssue){reject(item,item.timeIssue);continue;}
        const student = await client.query(
          `SELECT s.student_id,COALESCE(en.grade_level,s.grade_level) AS grade_level,
             COALESCE(en.section,s.section) AS section,
             (en.student_id IS NOT NULL) AS current_enrollment
           FROM students s
           LEFT JOIN LATERAL (
             SELECT e.student_id,e.grade_level,e.section
             FROM student_enrollments e
             JOIN school_years sy ON sy.school_id=e.school_id
               AND sy.school_year_id=e.school_year_id
             WHERE e.school_id=s.school_id AND e.student_id=s.student_id
               AND sy.status='ACTIVE' AND e.enrollment_status='ENROLLED'
             ORDER BY e.created_at DESC LIMIT 1
           ) en ON TRUE
           WHERE s.school_id=$1 AND s.student_id=$2
             AND s.active=TRUE AND s.archived_at IS NULL`,
          [schoolId,event.student.studentId.trim()]
        );
        if (!student.rowCount) {
          reject(item,'Learner is missing, archived, inactive, or belongs to another school. Provision the cloud learner before retrying.');
          continue;
        }
        let periodId = null;
        if (event.attendanceScope === 'CLASS') {
          const periodName=String(event.period.periodName).slice(0,100);
          const subjectName=String(event.period.subjectName||'').slice(0,120);
          const enrolled=student.rows[0];
          if(!enrolled.current_enrollment ||
             enrolled.grade_level!==event.student.gradeLevel.trim() ||
             enrolled.section!==event.student.section.trim()){
            reject(item,'Cloud learner enrollment differs from this scan. Verify the current school-year section before retrying.');
            continue;
          }
          const period=await client.query(`SELECT period_id FROM class_periods WHERE school_id=$1 AND period_name=$2
            AND grade_level=$3 AND section=$4 AND COALESCE(subject_name,'')=$5 AND active=TRUE
            AND start_time=$6::time AND end_time=$7::time LIMIT 2`,
            [schoolId,periodName,enrolled.grade_level,enrolled.section,subjectName,event.period.startTime,event.period.endTime]);
          if(period.rowCount!==1){
            reject(item,'Cloud class period is missing or ambiguous. Map one exact class schedule before retrying.');
            continue;
          }
          periodId = period.rows[0].period_id;
        }
        ready.push({...item,periodId});
      }
      for(const key of [...new Set(ready.filter(item=>item.periodId)
        .map(item=>String(item.periodId)+'|'+item.event.schoolDate))].sort()){
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',[String(schoolId),key]);
      }
      for(const key of [...new Set(ready.filter(item=>item.event.attendanceScope==='SCHOOL')
        .map(item=>'STUDENT_GATE:'+item.event.studentId))].sort()){
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',[String(schoolId),key]);
      }
      await lockLearnerDays(client,schoolId,ready.filter(item=>['CLASS','ADVISORY'].includes(item.event.attendanceScope))
        .map(item=>({studentId:item.event.studentId,schoolDate:item.event.schoolDate})));

      for(const item of ready){
        const {event,periodId}=item;
        // An earlier entry in this same batch may already have claimed the ID.
        const priorEvent=await findCloudEvent(client,event.eventId);
        if(priorEvent){replay(item,priorEvent);continue;}
        if(periodId){
          const locked=await client.query(
            'SELECT 1 FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3 AND finalized=TRUE',
            [schoolId,periodId,event.schoolDate]);
          if(locked.rowCount){
            reject(item,'Cloud class register is finalized; late QR scan needs review.');
            continue;
          }
        }
        if(event.eventType==='TIME_IN' && ['CLASS','ADVISORY'].includes(event.attendanceScope) &&
           await hasConfirmedAbsence(client,schoolId,event.studentId,event.schoolDate)){
          reject(item,'A confirmed whole-day absence exists; review it before accepting class or advisory presence.');
          continue;
        }
        const chronologyIssue=await timeOutIssue(client,schoolId,event,periodId);
        if(chronologyIssue){reject(item,chronologyIssue,'MISSING_EARLIER_TIME_IN');continue;}
        const duplicate=await client.query(`SELECT event_id FROM attendance_events WHERE school_id=$1 AND student_id=$2
          AND attendance_scope=$3 AND period_id IS NOT DISTINCT FROM $4::uuid AND school_date=$5::date
          AND event_type=$6 AND sync_status='ACCEPTED' ORDER BY received_at_server,event_id LIMIT 1`,
          [schoolId,event.studentId,event.attendanceScope,periodId,event.schoolDate,event.eventType]);
        const duplicateOf=duplicate.rows[0]?.event_id||null;
        const status=duplicateOf?'DUPLICATE':'ACCEPTED';
        const deviceId = `CLOUD-${sourceCode.slice(0,70)}`;
        const save=duplicateId=>client.query(
          `INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,period_id,event_type,
             occurred_at_device,school_date,late,metadata,sync_status,duplicate_of)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11::jsonb,$12,$13)
           ON CONFLICT DO NOTHING RETURNING event_id`,
          [event.eventId,schoolId,deviceId,event.student.studentId,event.attendanceScope,periodId,event.eventType,event.occurredAt,event.schoolDate,
            event.late,JSON.stringify(cloudMetadata(item,periodId)),duplicateId?'DUPLICATE':'ACCEPTED',duplicateId]
        );
        const inserted=await save(duplicateOf);
        if(inserted.rowCount){
          results[item.index]={eventId:event.eventId,status,...(duplicateOf?{duplicateOf}:{})};
          continue;
        }
        // Non-cooperating historical writers may still race a unique index.
        // Never acknowledge DO NOTHING without locating a durable exact row.
        const raced=await findCloudEvent(client,event.eventId);
        if(raced){replay(item,raced);continue;}
        const accepted=await client.query(`SELECT event_id FROM attendance_events WHERE school_id=$1 AND student_id=$2
          AND attendance_scope=$3 AND period_id IS NOT DISTINCT FROM $4::uuid AND school_date=$5::date
          AND event_type=$6 AND sync_status='ACCEPTED' ORDER BY received_at_server,event_id LIMIT 1`,
          [schoolId,event.studentId,event.attendanceScope,periodId,event.schoolDate,event.eventType]);
        if(!accepted.rowCount)throw Error('Cloud attendance could not verify a durable conflict receipt.');
        const recorded=await save(accepted.rows[0].event_id);
        if(recorded.rowCount)results[item.index]={eventId:event.eventId,status:'DUPLICATE',duplicateOf:accepted.rows[0].event_id};
        else {
          const receipt=await findCloudEvent(client,event.eventId);
          if(!receipt)throw Error('Cloud attendance could not verify a durable duplicate receipt.');
          replay(item,receipt);
        }
      }
      await client.query('COMMIT');
      return res.json({ results, serverTime:new Date().toISOString() });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Cloud attendance receive failed:', err.message);
      return res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'This cloud sync request was already processed.' : 'Could not receive cloud attendance.' });
    } finally { client.release(); }
  });

  // School-wide cloud destination, last-error and queue counts are
  // administration diagnostics, not individual teacher/device sync status.
  app.get('/api/cloud-sync/status', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT c.cloud_base_url AS "cloudBaseUrl",c.enabled,c.last_success_at AS "lastSuccessAt",c.last_error AS "lastError",
           ((SELECT COUNT(*)::int FROM school_cloud_sync_outbox o WHERE o.school_id=c.school_id AND o.status IN ('PENDING','RETRY','PROCESSING'))
            + (SELECT COUNT(*)::int FROM school_cloud_sync_operations o WHERE o.school_id=c.school_id AND o.status IN ('PENDING','RETRY','PROCESSING'))) AS "pendingCount",
           ((SELECT COUNT(*)::int FROM school_cloud_sync_outbox o WHERE o.school_id=c.school_id AND o.status='REVIEW')
            + (SELECT COUNT(*)::int FROM school_cloud_sync_operations o WHERE o.school_id=c.school_id AND o.status='REVIEW')) AS "needsReviewCount"
         FROM school_cloud_sync_settings c WHERE c.school_id=$1`, [req.auth.schoolId]
      );
      const row = result.rows[0] || {};
      const configured = Boolean(row.cloudBaseUrl) && secretReady();
      const recent = row.lastSuccessAt && Date.now() - new Date(row.lastSuccessAt).getTime() < 5 * 60 * 1000;
      return res.json({ configured, enabled:Boolean(row.enabled), connectionStatus:recent?'CONNECTED':row.enabled?'WAITING':'NOT_CONNECTED',
        pendingCount:row.pendingCount||0,needsReviewCount:row.needsReviewCount||0,
        lastSuccessAt:row.lastSuccessAt||null,lastError:row.lastError||null,
        message:!secretReady()?'Set CLOUD_SYNC_SHARED_SECRET on both servers (at least 32 characters) to enable secure forwarding.':
          !row.cloudBaseUrl?'Cloud destination is not configured.':row.enabled?'Attendance sync is enabled; pending records retry automatically.':'Cloud destination is saved. Enable forwarding to start automatic sync.' });
    } catch (err) {
      console.error('Cloud sync status failed:', err.message);
      return res.status(500).json({ error: 'Could not check cloud sync status.' });
    }
  });

  app.get('/api/cloud-sync/review',authenticateSchoolClient,requireSchoolAdmin,async(req,res)=>{
    try{
      const result=await pool.query(`
        SELECT 'QR_SCAN' AS type,event_id::text AS "operationId",created_at AS "createdAt",
          last_error AS reason FROM school_cloud_sync_outbox
          WHERE school_id=$1 AND status='REVIEW'
        UNION ALL
        SELECT operation_type AS type,operation_id::text AS "operationId",
          created_at AS "createdAt",last_error AS reason FROM school_cloud_sync_operations
          WHERE school_id=$1 AND status='REVIEW'
        ORDER BY "createdAt" ASC LIMIT 100`,[req.auth.schoolId]);
      return res.json({records:result.rows});
    }catch(error){console.error('Cloud review list:',error.message);
      return res.status(500).json({error:'Cannot load cloud synchronization review records.'});}
  });
  app.post('/api/cloud-sync/retry',authenticateSchoolClient,requireSchoolAdmin,async(req,res)=>{
    const {type,operationId}=req.body||{};
    if(!['QR_SCAN','MANUAL_MARKS','REGISTER_SIGNOFF'].includes(type)||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(operationId||'')))
      return res.status(400).json({error:'Choose a valid cloud review record.'});
    const table=type==='QR_SCAN'?'school_cloud_sync_outbox':'school_cloud_sync_operations';
    const id=type==='QR_SCAN'?'event_id':'operation_id';
    try{
      const changed=await pool.query(`UPDATE ${table} SET status='PENDING',
        next_attempt_at=NOW(),updated_at=NOW(),last_error=NULL
        WHERE school_id=$1 AND ${id}=$2 AND status='REVIEW'
        ${type==='QR_SCAN'?'':"AND operation_type=$3"} RETURNING 1`,
        type==='QR_SCAN'?[req.auth.schoolId,operationId]:[req.auth.schoolId,operationId,type]);
      if(!changed.rowCount)return res.status(404).json({error:'Review record not found or already retried.'});
      await pool.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,
        entity_type,entity_id,details) VALUES($1,'SCHOOL',$2,'RETRY_CLOUD_SYNC_OPERATION',
          'cloud_sync_operation',$3,$4::jsonb)`,
        [req.auth.schoolId,req.auth.userId,operationId,JSON.stringify({type})]);
      return res.json({queued:true,operationId});
    }catch(error){console.error('Cloud retry failed:',error.message);
      return res.status(500).json({error:'Cannot requeue the reviewed cloud attendance operation.'});}
  });

  app.get('/api/cloud-sync/settings', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    try {
      const result = await pool.query('SELECT cloud_base_url AS "cloudBaseUrl",enabled,updated_at AS "updatedAt" FROM school_cloud_sync_settings WHERE school_id=$1',[req.auth.schoolId]);
      const row=result.rows[0]||{};
      return res.json({cloudBaseUrl:row.cloudBaseUrl||'',enabled:Boolean(row.enabled),configured:Boolean(row.cloudBaseUrl)&&secretReady(),secretConfigured:secretReady(),updatedAt:row.updatedAt||null});
    } catch(err) { console.error('Cloud sync settings load failed:',err.message); return res.status(500).json({error:'Could not load cloud sync settings.'}); }
  });

  app.put('/api/cloud-sync/settings', authenticateSchoolClient, requireSchoolAdmin, async (req, res) => {
    const rawUrl=typeof req.body?.cloudBaseUrl==='string'?req.body.cloudBaseUrl.trim():'';
    const enabled=req.body?.enabled===true;
    let normalizedUrl=null;
    if(rawUrl){
      if(rawUrl.length>500)return res.status(400).json({error:'Cloud address must be 500 characters or fewer.'});
      let parsed;try{parsed=new URL(rawUrl);}catch{return res.status(400).json({error:'Enter a valid cloud server address.'});}
      const host = parsed.hostname.toLowerCase();
      const localHost=['localhost','127.0.0.1','[::1]'].includes(host);
      const privateOrMeta = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|::1$|fc|fd|fe80)/i.test(host.replace(/^\[|\]$/g,''));
      if(process.env.NODE_ENV==='production' && (localHost || privateOrMeta))
        return res.status(400).json({error:'Private, loopback, and metadata addresses are not allowed for cloud forwarding in production.'});
      if(!(parsed.protocol==='https:'||(parsed.protocol==='http:'&&localHost))||parsed.username||parsed.password||parsed.search||parsed.hash)return res.status(400).json({error:'Use HTTPS for remote servers. Credentials, query strings, and fragments are not allowed.'});
      normalizedUrl=parsed.toString().replace(/\/+$/,'');
    }
    try{
      const codeRow=await pool.query('SELECT school_code FROM schools WHERE school_id=$1',[req.auth.schoolId]);
      const sc=codeRow.rows[0]?.school_code||'';
      if(enabled&&(!normalizedUrl||!secretReady(sc)))return res.status(400).json({error:'Set the cloud address and configure a cloud sync secret on both servers before enabling forwarding.'});
      await pool.query(`INSERT INTO school_cloud_sync_settings(school_id,cloud_base_url,enabled,updated_by_user_id,updated_at)
        VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(school_id) DO UPDATE SET cloud_base_url=EXCLUDED.cloud_base_url,
        enabled=EXCLUDED.enabled,updated_by_user_id=EXCLUDED.updated_by_user_id,updated_at=NOW()`,[req.auth.schoolId,normalizedUrl,enabled,req.auth.userId]);
      await pool.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
        VALUES($1,'SCHOOL',$2,'SCHOOL_ADMIN_UPDATE_CLOUD_SYNC_SETTINGS','cloud_sync_settings',$1::text,$3::jsonb)`,
        [req.auth.schoolId,req.auth.userId,JSON.stringify({cloudBaseUrl:normalizedUrl,enabled})]);
      return res.json({ok:true,cloudBaseUrl:normalizedUrl||'',enabled,configured:Boolean(normalizedUrl)&&secretReady(sc),message:enabled?'Cloud attendance forwarding is enabled. New accepted attendance events will sync automatically.':'Cloud destination saved; forwarding is paused.'});
    }catch(err){console.error('Cloud sync settings save failed:',err.message);return res.status(500).json({error:'Could not save cloud sync settings.'});}
  });

  app.post('/api/cloud-sync/test', authenticateSchoolClient, requireSchoolAdmin, async (req,res)=>{
    try{
      const config=await pool.query('SELECT cloud_base_url AS url FROM school_cloud_sync_settings WHERE school_id=$1 AND enabled=TRUE',[req.auth.schoolId]);
      const code=await pool.query('SELECT school_code FROM schools WHERE school_id=$1',[req.auth.schoolId]);
      if(!code.rowCount)return res.status(404).json({error:'School is unavailable.'});
      const sc=code.rows[0].school_code;
      if(!config.rowCount||!secretReady(sc))return res.status(400).json({error:'Configure a destination, shared secret, and enable cloud forwarding first.'});
      const payload=JSON.stringify({schoolCode:sc});
      const response=await fetch(`${config.rows[0].url.replace(/\/+$/,'')}/api/cloud-sync/health-school`,{
        method:'POST',headers:{'Content-Type':'application/json',...signedHeaders(payload, sc)},
        body:payload,signal:AbortSignal.timeout(10000)
      });
      const body=await response.json().catch(()=>({}));
      if(!response.ok||!body.ok)return res.status(502).json({error:body.error||`Cloud server returned ${response.status}.`});
      await pool.query('UPDATE school_cloud_sync_settings SET last_success_at=NOW(),last_error=NULL WHERE school_id=$1',[req.auth.schoolId]);
      return res.json({ok:true,message:'School-scoped cloud signature verified and destination reachable.'});
    }catch(err){return res.status(502).json({error:err.message||'Could not reach the cloud server.'});}
  });

  app.post('/api/cloud-sync/run', authenticateSchoolClient, requireSchoolAdmin, async (req,res)=>{
    try{return res.json(await processCloudSyncOutbox(pool, { schoolId: req.auth.schoolId }));}
    catch(err){console.error('Cloud sync run failed:',err.message);return res.status(500).json({error:'Could not run cloud sync.'});}
  });
}

module.exports = registerCloudSyncRoutes;
module.exports.processCloudSyncOutbox = processCloudSyncOutbox;
module.exports.cloudSyncConfigured = cloudSyncConfigured;
module.exports.verifySchoolCloudSignature = verifySchoolCloudSignature;
