'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');
const {receiveCloudOperation,NeedsReview} = require('./cloud-mixed-operations');

function isPrivateOrReservedIp(ip) {
  const addr = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!addr) return true;
  if (addr.startsWith('::ffff:')) {
    const mapped = addr.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    return true;
  }
  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // multicast & reserved
    return false;
  }
  if (net.isIPv6(addr)) {
    if (addr === '::' || addr === '::1') return true;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(addr)) return true;
    return false;
  }
  return true;
}

async function validateCloudSyncUrl(rawUrl, { resolveDns = true } = {}) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return { ok: false, error: 'Enter a valid cloud server address.' }; }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const allowLocalTest = process.env.ALLOW_LOCAL_CLOUD_SYNC_TEST === 'true';
  const privateHost = (net.isIP(bareHost) ? isPrivateOrReservedIp(bareHost) : false)
    || /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|::1$|::$|::ffff:|fc|fd|fe[89ab]|ff)/i.test(bareHost)
    || /\.(internal|local|localhost)$/i.test(bareHost);
  if (!allowLocalTest && (localHost || privateHost)) {
    return { ok: false, error: 'Private, loopback, and metadata addresses are not allowed for cloud forwarding.' };
  }
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && localHost && allowLocalTest)) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: 'Use HTTPS for remote servers. Credentials, query strings, and fragments are not allowed.' };
  }
  if (resolveDns && !allowLocalTest && !net.isIP(bareHost)) {
    try {
      const records = await dns.lookup(bareHost, { all: true, verbatim: true });
      if (!records.length || records.some(rec => isPrivateOrReservedIp(rec.address))) {
        return { ok: false, error: 'Cloud destination resolves to a private, loopback, or reserved network address.' };
      }
    } catch {
      if (process.env.NODE_ENV === 'production') {
        return { ok: false, error: 'Could not verify the cloud destination address.' };
      }
    }
  }
  return { ok: true, normalizedUrl: parsed.toString().replace(/\/+$/, '') };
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
    let recovered=0;
    for(const table of ['school_cloud_sync_outbox','school_cloud_sync_operations']){
      const reset=await pool.query(`UPDATE ${table} SET status='RETRY',next_attempt_at=NOW(),updated_at=NOW()
        WHERE status='PROCESSING' AND updated_at<NOW()-INTERVAL '15 minutes'
          AND ($1::uuid IS NULL OR school_id=$1) AND sent_at IS NULL`,[schoolId]);
      recovered+=reset.rowCount||0;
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
        WHERE ${column}=$1 AND school_id=$2 AND status IN ('PENDING','RETRY')
          AND sent_at IS NULL AND next_attempt_at<=NOW() RETURNING attempts`,
        [row.rowId,row.schoolId]);
      if(!claimed.rowCount){blockedSchools.add(String(row.schoolId));continue;}
      // Fence completions by the school and claim generation, including after lease recovery.
      const attempts=claimed.rows[0].attempts;
      const finish=async (changes,values=[])=>{
        const result=await pool.query(`UPDATE ${table} SET ${changes},updated_at=NOW()
          WHERE ${column}=$1 AND school_id=$2 AND attempts=$3 AND status='PROCESSING'`,
          [row.rowId,row.schoolId,attempts,...values]);
        if(!result.rowCount)blockedSchools.add(String(row.schoolId));
        return result.rowCount;
      };
      let needsReview=false;
      try {
        const checkedUrl = await validateCloudSyncUrl(row.cloudBaseUrl, { resolveDns: true });
        if (!checkedUrl.ok) throw new Error(checkedUrl.error || 'Blocked cloud destination address.');
        const body=JSON.stringify(legacy
          ? {schoolCode:row.schoolCode,events:[row.payload]}
          : {schoolCode:row.schoolCode,operation:row.payload});
        const endpoint=legacy?'/api/cloud-sync/receive':'/api/cloud-sync/receive-operations';
        const response=await fetch(checkedUrl.normalizedUrl+endpoint,{
          method:'POST',headers:{'Content-Type':'application/json',...signedHeaders(body, row.schoolCode)},
          body,redirect:'error',signal:AbortSignal.timeout(15000)
        });
        const data=await response.json().catch(()=>({}));
        const item=data?.results?.[0]||{};
        const echoed=legacy?item.eventId:item.operationId;
        if(!response.ok){
          needsReview=response.status>=400&&response.status<500&&![408,425,429].includes(response.status);
          throw new Error('Cloud returned HTTP '+response.status);
        }
        needsReview=true;
        if(String(echoed)!==String(row.operationId))
          throw new Error('Cloud response did not acknowledge the expected operation ID.');
        const accepted=legacy?['ACCEPTED','ALREADY_SYNCED','DUPLICATE'] : ['ACCEPTED','ALREADY_SYNCED'];
        if(accepted.includes(item.status)){
          needsReview=false;
          if(!await finish("status='SENT',last_error=NULL,sent_at=NOW()"))continue;
          sent++;
          await pool.query(`UPDATE school_cloud_sync_settings
            SET last_success_at=NOW(),last_error=NULL,updated_at=NOW() WHERE school_id=$1`,
            [row.schoolId]);
          continue;
        }
        if(['REJECTED','NEEDS_REVIEW'].includes(item.status)){
          throw new Error(String(item.reason||item.code||'Cloud rejected this record for review.').slice(0,500));
        }
        throw new Error('Cloud returned an unexpected synchronization result.');
      }catch(error){
        const delaySeconds=Math.min(3600,15*(2**Math.min(attempts-1,8)));
        const reason=String(error.message||'Cloud forwarding failed.').slice(0,500);
        if(needsReview){
          if(!await finish("status='REVIEW',last_error=$4",[reason]))continue;
          review++;
        }else{
          if(!await finish("status='RETRY',last_error=$4,next_attempt_at=NOW()+($5::int * interval '1 second')",[reason,delaySeconds]))continue;
          failed++;
        }
        await pool.query('UPDATE school_cloud_sync_settings SET last_error=$2 WHERE school_id=$1',
          [row.schoolId,reason]);
        blockedSchools.add(String(row.schoolId));
      }
    }
    return {sent,failed,review,recovered,skipped:false};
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
      const school = await client.query('SELECT school_id FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE', [schoolCode]);
      if (!school.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'The destination school code is not registered.' }); }
      const schoolId = school.rows[0].school_id;
      const results = [];
      for (const event of events) {
        if (!event || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(event.eventId || '')) ||
            !['SCHOOL','CLASS','ADVISORY'].includes(event.attendanceScope) || !['TIME_IN','TIME_OUT'].includes(event.eventType) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(event.schoolDate || '') || !Number.isFinite(Date.parse(event.occurredAt || '')) ||
            !event.student || typeof event.student.studentId !== 'string' || !event.student.studentId.trim() ||
            typeof event.student.fullName !== 'string' || !event.student.fullName.trim() ||
            typeof event.student.gradeLevel !== 'string' || typeof event.student.section !== 'string' ||
            (event.attendanceScope === 'CLASS' && (!event.period || !event.period.periodName || !event.period.startTime || !event.period.endTime))) {
          results.push({ eventId: event?.eventId || null, status: 'REJECTED', reason: 'Invalid event or learner details.' });
          continue;
        }
        // A signed QR record is proof of an observed scan, NOT authorization to
        // create/reassign a learner. Master records and school-year enrollment
        // must be independently provisioned on the receiving cloud school.
        // The latest active-year enrollment wins over old QR snapshot fields.
        const priorEvent = await client.query(
          'SELECT school_id FROM attendance_events WHERE event_id=$1',[event.eventId]);
        if(priorEvent.rowCount) {
          results.push({eventId:event.eventId,
            status:String(priorEvent.rows[0].school_id)===String(schoolId)?'ALREADY_SYNCED':'REJECTED',
            ...(String(priorEvent.rows[0].school_id)!==String(schoolId)?{reason:'Event ID belongs to another school.'}:{})});
          continue;
        }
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
          results.push({eventId:event.eventId,status:'REJECTED',
            reason:'Learner is missing, archived, inactive, or belongs to another school. Provision the cloud learner before retrying.'});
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
            results.push({eventId:event.eventId,status:'REJECTED',
              reason:'Cloud learner enrollment differs from this scan. Verify the current school-year section before retrying.'});
            continue;
          }
          const period=await client.query(`SELECT period_id FROM class_periods WHERE school_id=$1 AND period_name=$2
            AND grade_level=$3 AND section=$4 AND COALESCE(subject_name,'')=$5 AND active=TRUE
            AND start_time=$6::time AND end_time=$7::time LIMIT 2`,
            [schoolId,periodName,enrolled.grade_level,enrolled.section,subjectName,event.period.startTime,event.period.endTime]);
          if(period.rowCount!==1){
            results.push({eventId:event.eventId,status:'REJECTED',
              reason:'Cloud class period is missing or ambiguous. Map one exact class schedule before retrying.'});
            continue;
          }
          periodId = period.rows[0].period_id;
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))',
            [schoolId,String(periodId)+'|'+event.schoolDate]);
          const locked=await client.query(
            'SELECT 1 FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3 AND finalized=TRUE',
            [schoolId,periodId,event.schoolDate]);
          if(locked.rowCount){
            results.push({eventId:event.eventId,status:'REJECTED',
              reason:'Cloud class register is finalized; late QR scan needs review.'});
            continue;
          }
        }
        const existing = await client.query('SELECT school_id FROM attendance_events WHERE event_id=$1', [event.eventId]);
        if (existing.rowCount) {
          results.push({eventId:event.eventId,status:String(existing.rows[0].school_id)===String(schoolId)?'ALREADY_SYNCED':'REJECTED',
            ...(String(existing.rows[0].school_id)!==String(schoolId)?{reason:'Event ID belongs to another school.'}:{})});
          continue;
        }
        const deviceId = `CLOUD-${schoolCode.slice(0,70)}`;
        const inserted = await client.query(
          `INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,period_id,event_type,
             occurred_at_device,school_date,late,metadata)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11::jsonb)
           ON CONFLICT DO NOTHING RETURNING event_id`,
          [event.eventId,schoolId,deviceId,event.student.studentId,event.attendanceScope,periodId,event.eventType,event.occurredAt,event.schoolDate,
            Boolean(event.late),JSON.stringify({ ...(event.metadata&&typeof event.metadata==='object'?event.metadata:{}), cloudSynced:true, sourceSchoolCode:schoolCode })]
        );
        results.push({ eventId:event.eventId,status:inserted.rowCount?'ACCEPTED':'DUPLICATE' });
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
      const checked=await validateCloudSyncUrl(rawUrl,{resolveDns:true});
      if(!checked.ok)return res.status(400).json({error:checked.error});
      normalizedUrl=checked.normalizedUrl;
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
      const checked=await validateCloudSyncUrl(config.rows[0].url,{resolveDns:true});
      if(!checked.ok)return res.status(400).json({error:checked.error});
      const payload=JSON.stringify({schoolCode:sc});
      const response=await fetch(`${checked.normalizedUrl}/api/cloud-sync/health-school`,{
        method:'POST',headers:{'Content-Type':'application/json',...signedHeaders(payload, sc)},
        body:payload,redirect:'error',signal:AbortSignal.timeout(10000)
      });
      const body=await response.json().catch(()=>({}));
      if(!response.ok||!body.ok)return res.status(502).json({error:'Cloud destination rejected the health verification check.'});
      await pool.query('UPDATE school_cloud_sync_settings SET last_success_at=NOW(),last_error=NULL WHERE school_id=$1',[req.auth.schoolId]);
      return res.json({ok:true,message:'School-scoped cloud signature verified and destination reachable.'});
    }catch(err){console.error('Cloud sync connectivity test failed:',err.message);return res.status(502).json({error:'Could not reach the configured cloud server.'});}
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
module.exports.isPrivateOrReservedIp = isPrivateOrReservedIp;
module.exports.validateCloudSyncUrl = validateCloudSyncUrl;
