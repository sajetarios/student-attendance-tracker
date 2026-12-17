'use strict';
const { rolesForOperation } = require('./public/workspace-policy');
const crypto=require('node:crypto');
const QRCode=require('qrcode');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const localDate=()=>{const p=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const x=Object.fromEntries(p.map(v=>[v.type,v.value]));return x.year+'-'+x.month+'-'+x.day;};
const dayOfWeek=d=>new Date(d+'T00:00:00Z').getUTCDay();
const at=(date,time)=>new Date(date+'T'+String(time).slice(0,5)+':00+08:00');
const sign=(secret,id,bucket)=>crypto.createHmac('sha256',secret).update(id+':'+bucket).digest('hex');
const {registerQrPinCheckin,currentQrTokenMatches,QR_ROTATION_MS,QR_ACCEPTED_BUCKETS}=require('./class-qr-pin-checkin');
const bucket=()=>Math.floor(Date.now()/QR_ROTATION_MS);
function classQrOrigin(configured,environment){
 if(!configured)return environment==='production'?'https://attendigo.tech':'http://localhost:3000';
 const url=new URL(configured);
 if(environment==='production'&&['student-attendance-tracker-jmp4.onrender.com','www.attendigo.tech','attendigo.tech'].includes(url.hostname))return 'https://attendigo.tech';
 return url.origin;
}
// The existing school calendar is the authority for learner suspensions.
// A learner-only suspension never changes personnel DTR or historical QR check-ins.
const classCalendarException=(schoolId,date)=>`SELECT 1 FROM school_calendar_exceptions
   WHERE school_id=${schoolId} AND calendar_date=${date}
     AND (exception_type='CLOSED' OR (exception_type='CLASS_SUSPENSION'
       AND (resumption_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila') < calendar_date+resumption_time) AND (suspension_time IS NULL OR
        (NOW() AT TIME ZONE 'Asia/Manila') >= (calendar_date+suspension_time))))`;
async function classCalendarSuspended(db,schoolId,date){
 const found=await db.query(`${classCalendarException('$1','$2::date')} LIMIT 1`,[schoolId,date]);
 return found.rowCount>0;
}
// Batch the lookup. Each request still verifies its own rotating token
// and commits under the existing period/date lock with a fresh policy check.
function createCheckinLookup(pool){
 return require('./database-batch-queue').createDatabaseBatchQueue({
  pool,batchSize:64,maxQueued:2048,overflowWaiters:4096,delayMs:4,reservedConnections:1,
  groupKey:r=>r.schoolId,memberKey:r=>JSON.stringify([r.schoolId,r.studentId]),
  operation:'Class QR context lookup failed:',unavailable:()=>null,
  async execute(batch){
   const {rows}=await pool.query(`SELECT input.ordinal,s.session_id,s.school_id,s.period_id,s.school_date,
    s.closed_at,s.starts_at,s.closes_at,s.secret,
    saved.attendance_status AS saved_status,saved.checked_in_at AS saved_at,
    EXISTS(${classCalendarException('s.school_id','s.school_date')}) AS suspended,
    EXISTS(SELECT 1 FROM students st
      JOIN student_enrollments e ON e.school_id=st.school_id AND e.student_id=st.student_id
        AND e.grade_level=s.grade_level AND lower(e.section)=lower(s.section) AND e.enrollment_status='ENROLLED'
      JOIN school_years sy ON sy.school_id=e.school_id AND sy.school_year_id=e.school_year_id AND sy.status='ACTIVE'
      WHERE st.school_id=input.school_id AND st.student_id=input.student_id AND st.active=TRUE) AS eligible
   FROM (SELECT $1::uuid AS school_id,scans.* FROM
     unnest($2::uuid[],$3::text[]) WITH ORDINALITY AS scans(session_id,student_id,ordinal)) input
   LEFT JOIN class_qr_sessions s ON s.school_id=input.school_id AND s.session_id=input.session_id
   LEFT JOIN class_qr_checkins saved ON saved.school_id=input.school_id AND saved.session_id=input.session_id
     AND saved.student_id=input.student_id ORDER BY input.ordinal`,
    [batch[0].schoolId,batch.map(r=>r.sessionId),batch.map(r=>r.studentId)]);
   if(rows.length!==batch.length||rows.some((row,i)=>Number(row.ordinal)!==i+1))
    throw new Error('Class QR lookup identity mismatch');
   return rows;
  }
 });
}
async function saveAttendance(pool,s,studentId,method,actor,reason,verificationMethod=null){
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text),
    hashtext($2::text || '|' || to_char($3::date,'YYYY-MM-DD')))`,[s.school_id,s.period_id,s.school_date]);
  // Take a fresh statement snapshot *after* acquiring the register lock.
  // Evaluate both guards in the write statement, including on duplicate scans.
  const status=Date.now()<=new Date(s.starts_at).getTime()+600000?'PRESENT':'LATE';
  const id=crypto.randomUUID();
  const event=await client.query(`WITH policy AS MATERIALIZED (
    SELECT EXISTS(SELECT 1 FROM class_attendance_finalizations
      WHERE school_id=$2 AND period_id=$9 AND school_date=$10::date AND finalized=TRUE) AS finalized,
      EXISTS(${classCalendarException('$2','$10::date')}) AS suspended
   ), checkin AS (
    INSERT INTO class_qr_checkins
      (session_id,school_id,student_id,attendance_status,method,recorded_by_user_id,reason)
    SELECT $1,$2,$3,$4,$5,$6,$7 FROM policy WHERE NOT finalized AND NOT suspended
    ON CONFLICT(session_id,student_id) DO NOTHING RETURNING checked_in_at
   ), accepted AS (
    INSERT INTO attendance_events
      (event_id,school_id,device_id,student_id,attendance_scope,period_id,event_type,
       occurred_at_device,school_date,late,sync_status,metadata)
    SELECT $8,$2,'CLASS_QR',$3,'CLASS',$9,'TIME_IN',checked_in_at,$10,$4='LATE','ACCEPTED',$11::jsonb
    FROM checkin ON CONFLICT DO NOTHING RETURNING event_id
   )
   SELECT policy.finalized,policy.suspended,checkin.checked_in_at,accepted.event_id
   FROM policy LEFT JOIN checkin ON TRUE LEFT JOIN accepted ON TRUE`,
   [s.session_id,s.school_id,studentId,status,method,actor||null,reason||null,id,s.period_id,
    s.school_date,JSON.stringify({source:'CLASS_QR',sessionId:s.session_id,method,actor:actor||null,verificationMethod:verificationMethod||null})]);
  const result=event.rows[0];
  if(result.finalized||result.suspended||!result.event_id){
   await client.query('ROLLBACK');
   if(result.finalized)return {finalized:true};
   if(result.suspended)return {suspended:true};
   return {duplicate:true};
  }
  await client.query('COMMIT');
  return {status,checkedInAt:event.rows[0].checked_in_at,eventId:id};
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
// Only authenticated student scans enter this queue, after per-request token
// and enrollment validation. A batch never spans a school or a school date.
function createStudentWriter(pool){
 const single=({session,studentId})=>saveAttendance(pool,session,studentId,'QR',null,null);
 return require('./database-batch-queue').createDatabaseBatchQueue({
  pool,batchSize:32,maxQueued:2048,delayMs:3,reservedConnections:1,
  groupKey:r=>JSON.stringify([r.session.school_id,r.session.school_date]),
  memberKey:r=>JSON.stringify([r.session.school_id,r.studentId]),
  operation:'Class QR write failed:',unavailable:()=>null,
  async execute(batch){
   if(batch.length===1)return [await single(batch[0])];
   const {school_id:school,school_date:day}=batch[0].session;
   let client=await pool.connect();
   try{
    await client.query('BEGIN');
    // The same two-part register locks as saveAttendance, in stable order.
    // Read finalizations in a new statement after all waits complete.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text),lock_id)
      FROM (SELECT DISTINCT hashtext(period_id::text||'|'||to_char($2::date,'YYYY-MM-DD')) AS lock_id
        FROM unnest($3::uuid[]) AS periods(period_id)) locks ORDER BY lock_id`,
      [school,day,batch.map(r=>r.session.period_id)]);
    const now=Date.now();
    const inputs=batch.map(({session:s,studentId})=>({
     student_id:studentId,session_id:s.session_id,period_id:s.period_id,event_id:crypto.randomUUID(),
     status:now<=new Date(s.starts_at).getTime()+600000?'PRESENT':'LATE'
    }));
    const {rows}=await client.query(`WITH scans AS MATERIALIZED (
      SELECT * FROM json_to_recordset($3::json) AS i(student_id text,session_id uuid,period_id uuid,event_id uuid,status text)
     ), checkins AS (
      INSERT INTO class_qr_checkins(session_id,school_id,student_id,attendance_status,method)
      SELECT i.session_id,$1,i.student_id,i.status,'QR' FROM scans i
      WHERE NOT EXISTS(${classCalendarException('$1','$2::date')})
        AND NOT EXISTS(SELECT 1 FROM class_attendance_finalizations f
          WHERE f.school_id=$1 AND f.period_id=i.period_id AND f.school_date=$2::date AND f.finalized=TRUE)
      ON CONFLICT(session_id,student_id) DO NOTHING RETURNING session_id,student_id,checked_in_at
     ), accepted AS (
      INSERT INTO attendance_events(event_id,school_id,device_id,student_id,attendance_scope,period_id,event_type,
       occurred_at_device,school_date,late,sync_status,metadata)
      SELECT i.event_id,$1,'CLASS_QR',i.student_id,'CLASS',i.period_id,'TIME_IN',
       c.checked_in_at,$2::date,i.status='LATE','ACCEPTED',
       jsonb_build_object('source','CLASS_QR','sessionId',i.session_id,'method','QR','actor',NULL,'verificationMethod',NULL)
      FROM checkins c JOIN scans i USING(session_id,student_id)
      ON CONFLICT DO NOTHING RETURNING event_id,student_id,occurred_at_device
     ) SELECT * FROM accepted`,[school,day,JSON.stringify(inputs)]);
    const byId=new Map(rows.map(row=>[row.event_id,row]));
    if(inputs.every(i=>byId.get(i.event_id)?.student_id===i.student_id)){
     await client.query('COMMIT');
     return inputs.map(i=>({status:i.status,eventId:i.event_id,checkedInAt:byId.get(i.event_id).occurred_at_device}));
    }
    // A denied or conflicting row must never leave an unpaired check-in.
    // Only retry after a confirmed rollback and after releasing the connection.
    await client.query('ROLLBACK');
   }catch(error){
    client=await require('./auth-security').rollbackTransaction(client);
    throw error;
   }finally{client?.release();}
   return Promise.all(batch.map(r=>single(r).catch(error=>{
    require('./auth-security').logSecurityError('Individual Class QR retry failed',error);
    return null;
   })));
  }
 });
}
function registerClassQrRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const lookupCheckin=createCheckinLookup(pool);
 const recordStudent=createStudentWriter(pool);
 const staff=requireSchoolRoles('SCHOOL_ADMIN','TEACHER');
 const teacher=requireSchoolRoles(...rolesForOperation('classQr.present'));
 const admin=requireSchoolRoles(...rolesForOperation('classQr.monitor'));
 const emergencyClose=requireSchoolRoles(...rolesForOperation('classQr.emergencyClose'));
 const MAX_CHECKIN_LIMIT_KEYS=10000;
 const checkinAttempts=new Map();
 function checkinLimit(req,res,next){
  if(req.auth?.type!=='STUDENT'||req.auth.mustChangePassword)return next();
  const key=String(req.auth.schoolId)+':'+String(req.auth.studentId);
  const now=performance.now();
  // Fixed windows have the same duration, so insertion order is expiration order.
  for(const [id,attempt] of checkinAttempts){
   if(attempt.until>now)break;
   checkinAttempts.delete(id);
  }
  const entry=checkinAttempts.get(key);
  if(entry?.count>=12)return res.status(429).json({error:'Too many check-in attempts. Try again shortly.'});
  if(entry)entry.count++;
  else {
   while(checkinAttempts.size>=MAX_CHECKIN_LIMIT_KEYS){
    const oldest=checkinAttempts.keys().next().value;
    if(oldest===undefined)break;
    checkinAttempts.delete(oldest);
   }
   checkinAttempts.set(key,{count:1,until:now+60000});
  }
  next();
 }
 // Keep student portal and passwordless QR identity separate.
 // A live student session AND their existing portal password are required to
 // establish/reset a QR PIN. Student passwords are never used at QR check-in.
 app.post('/api/class-qr/attendance-pin',authenticateSchoolClient,async(req,res)=>{
  if(req.auth?.type!=='STUDENT'||req.auth.mustChangePassword)
   return res.status(403).json({error:'Complete student account setup before creating an attendance PIN.'});
  const {validAttendancePin,hashAttendancePin}=require('./attendance-pin-security');
  const {verifyPassword}=require('./auth-security');
  const pin=req.body?.pin,password=req.body?.currentPassword;
  if(!validAttendancePin(pin))return res.status(400).json({error:'Attendance PIN must contain exactly six digits.'});
  if(typeof password!=='string'||password.length<12||password.length>256)
   return res.status(400).json({error:'Current account password is required.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const account=await client.query(`SELECT password_hash,failed_login_attempts,locked_until
    FROM student_accounts WHERE school_id=$1 AND student_id=$2 AND active=TRUE
    FOR UPDATE`,[req.auth.schoolId,req.auth.studentId]);
   if(!account.rowCount){await client.query('ROLLBACK');return res.sendStatus(403);}
   const row=account.rows[0];
   if(row.locked_until&&new Date(row.locked_until).getTime()>Date.now()){
    await client.query('ROLLBACK');return res.status(429).json({error:'Account temporarily locked. Try again later.'});
   }
   if(!await verifyPassword(password,row.password_hash)){
    await client.query(`UPDATE student_accounts SET failed_login_attempts=LEAST(
      CASE WHEN locked_until IS NOT NULL AND locked_until<=NOW() THEN 0 ELSE failed_login_attempts END+1,5),
      locked_until=CASE WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until<=NOW() THEN 0 ELSE failed_login_attempts END)+1>=5
      THEN NOW()+INTERVAL '15 minutes' ELSE NULL END WHERE school_id=$1 AND student_id=$2`,[req.auth.schoolId,req.auth.studentId]);
    await client.query('COMMIT');
    return res.status(403).json({error:'Unable to verify student account password.'});
   }
   const old=await client.query('SELECT 1 FROM student_attendance_pins WHERE school_id=$1 AND student_id=$2',[req.auth.schoolId,req.auth.studentId]);
   const hash=await hashAttendancePin(pin);
   await client.query(`INSERT INTO student_attendance_pins(school_id,student_id,pin_hash) VALUES($1,$2,$3)
    ON CONFLICT(school_id,student_id) DO UPDATE SET pin_hash=EXCLUDED.pin_hash,
      failed_attempts=0,locked_until=NULL,updated_at=NOW()`,[req.auth.schoolId,req.auth.studentId,hash]);
   await client.query('UPDATE student_accounts SET failed_login_attempts=0,locked_until=NULL WHERE school_id=$1 AND student_id=$2',[req.auth.schoolId,req.auth.studentId]);
   await client.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
    VALUES($1,'SYSTEM',NULL,$2,'student_attendance_pin',$3,$4::jsonb)`,
    [req.auth.schoolId,old.rowCount?'STUDENT_ATTENDANCE_PIN_RESET':'STUDENT_ATTENDANCE_PIN_ENROLLED',
     req.auth.studentId,JSON.stringify({studentId:req.auth.studentId,verification:'STUDENT_PORTAL_PASSWORD'})]);
   await client.query('COMMIT');
   res.set('Cache-Control','no-store');return res.status(204).end();
  }catch(e){
   await client.query('ROLLBACK').catch(()=>{});
   console.error('Attendance PIN enrollment:',e.message);
   return res.status(500).json({error:'Unable to save attendance PIN.'});
  }finally{client.release();}
 });
 registerQrPinCheckin(app,pool,{saveAttendance});
 const read=async(schoolId,periodId,date)=>{
  const r=await pool.query(`SELECT p.period_id,p.grade_level,p.section,p.subject_name,p.start_time,p.end_time,
    COALESCE(a.teacher_user_id,cover.substitute_teacher_user_id,regular.teacher_user_id) AS teacher_user_id,
    COALESCE(a.start_time,p.start_time) AS effective_start,
    COALESCE(a.end_time,p.end_time) AS effective_end,
    COALESCE(sub.subject_name,p.subject_name) AS effective_subject,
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
     AND (p.effective_to IS NULL OR p.effective_to>=$3::date)
     AND (EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=p.school_id
       AND d.period_id=p.period_id AND d.weekday=$4)
       OR EXISTS(SELECT 1 FROM school_calendar_exceptions ce
         JOIN school_calendar_exception_periods cep ON cep.school_id=ce.school_id AND cep.exception_id=ce.exception_id
         WHERE ce.school_id=p.school_id AND ce.calendar_date=$3::date
           AND ce.exception_type IN ('OPEN','SPECIAL_CLASS') AND cep.period_id=p.period_id))
     AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions ce WHERE ce.school_id=p.school_id AND ce.calendar_date=$3::date AND (ce.exception_type='CLOSED' OR (ce.exception_type='CLASS_SUSPENSION' AND (ce.resumption_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila')<ce.calendar_date+ce.resumption_time) AND (ce.suspension_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila')>=ce.calendar_date+ce.suspension_time))) )`,[schoolId,periodId,date,dayOfWeek(date)]);
  return r.rows[0];
 };
 app.post('/api/class-qr/sessions',authenticateSchoolClient,teacher,async(req,res)=>{
  const {periodId}=req.body||{},date=localDate();
  if(!uuid.test(String(periodId||'')))return res.status(400).json({error:'Valid class period required.'});
  try{
   const fin=await pool.query('SELECT 1 FROM class_attendance_finalizations WHERE school_id=$1 AND period_id=$2 AND school_date=$3::date AND finalized=TRUE LIMIT 1',[req.auth.schoolId,periodId,date]);
   if(fin.rowCount)return res.status(409).json({error:'This class attendance register is already finalized.'});
   const p=await read(req.auth.schoolId,periodId,date);
   if(!p||p.adjustment_type==='CANCEL'||!p.teacher_user_id||!p.section||!p.effective_subject||await classCalendarSuspended(pool,req.auth.schoolId,date))return res.status(404).json({error:'No active class on this date or classes have been suspended.'});
   if(String(p.teacher_user_id)!==String(req.auth.userId))
    return res.status(403).json({error:'Only the assigned teacher may start this session.'});
   const start=at(date,p.effective_start),end=at(date,p.effective_end),close=new Date(end.getTime()-300000);
   if(!(end>start)||close<=start||Date.now()<start.getTime()||Date.now()>=close.getTime())
    return res.status(409).json({error:'QR attendance is available only during the scheduled class, ending five minutes early.'});
   const r=await pool.query(`INSERT INTO class_qr_sessions
     (school_id,period_id,school_date,teacher_user_id,grade_level,section,subject_name,starts_at,ends_at,closes_at,secret)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT(school_id,period_id,school_date) DO NOTHING RETURNING session_id`,
     [req.auth.schoolId,periodId,date,p.teacher_user_id,p.grade_level,p.section,p.effective_subject,start,end,close,crypto.randomBytes(32).toString('hex')]);
   const found=r.rows[0]|| (await pool.query('SELECT session_id FROM class_qr_sessions WHERE school_id=$1 AND period_id=$2 AND school_date=$3',[req.auth.schoolId,periodId,date])).rows[0];
   const current=await pool.query('SELECT closed_at,closes_at,teacher_user_id FROM class_qr_sessions WHERE session_id=$1 AND school_id=$2',[found.session_id,req.auth.schoolId]);
   if(String(current.rows[0]?.teacher_user_id)!==String(req.auth.userId))return res.sendStatus(403);
   if(Date.now()>=new Date(current.rows[0]?.closes_at).getTime())return res.status(410).json({error:'The scheduled QR attendance window has ended.'});
   if(current.rows[0]?.closed_at){
    if(req.body?.reopen!==true)return res.status(410).json({error:'This class QR session was already closed.',canReopen:true});
    // Reuse the same session ID to preserve check-ins and rotate the signing
    // secret so QR codes issued before closure cannot be used after reopening.
    const reopened=await pool.query(`UPDATE class_qr_sessions
      SET closed_at=NULL,secret=$3
      WHERE session_id=$1 AND school_id=$2 AND closed_at IS NOT NULL
        AND closes_at>NOW() RETURNING session_id,closes_at`,
      [found.session_id,req.auth.schoolId,crypto.randomBytes(32).toString('hex')]);
    if(reopened.rowCount)return res.json({sessionId:found.session_id,closesAt:reopened.rows[0].closes_at,onTimeGraceMinutes:10,rotationSeconds:QR_ROTATION_MS/1000,reopened:true});
    const latest=await pool.query('SELECT closed_at FROM class_qr_sessions WHERE session_id=$1 AND school_id=$2',[found.session_id,req.auth.schoolId]);
    if(latest.rows[0]?.closed_at)return res.status(410).json({error:'The session could not be reopened within its scheduled window.'});
   }
   res.json({sessionId:found.session_id,closesAt:current.rows[0].closes_at,onTimeGraceMinutes:10,rotationSeconds:QR_ROTATION_MS/1000});
  }catch(e){console.error('QR session:',e.message);res.status(500).json({error:'Unable to start QR attendance.'});}
 });
 app.get('/api/class-qr/sessions/:id/qr',authenticateSchoolClient,teacher,async(req,res)=>{
  if(!uuid.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid class QR session.'});
  try{
   const r=await pool.query('SELECT * FROM class_qr_sessions WHERE school_id=$1 AND session_id=$2',[req.auth.schoolId,req.params.id]),s=r.rows[0];
   if(!s)return res.status(404).json({error:'Session not found.'});
   if(String(s.teacher_user_id)!==String(req.auth.userId))return res.sendStatus(403);
   if(await classCalendarSuspended(pool,s.school_id,s.school_date))return res.status(410).json({error:'Classes are suspended. Classroom QR attendance is closed.'});
   if(s.closed_at||Date.now()<new Date(s.starts_at).getTime()||Date.now()>=new Date(s.closes_at).getTime())return res.status(410).json({error:'QR attendance closed.'});
   const generatedAt=Date.now(),b=Math.floor(generatedAt/QR_ROTATION_MS);
   const token=sign(s.secret,s.session_id,b);
   // QR links must share the canonical student-login origin for persistent cookies.
   const origin=classQrOrigin(process.env.PUBLIC_BASE_URL,process.env.NODE_ENV);
   const url=new URL('/class-qr-checkin.html',origin);
   url.searchParams.set('sessionId',String(s.session_id));url.searchParams.set('token',token);
   const qrImage=await QRCode.toDataURL(url.toString(),{margin:2,width:320});
   res.set('Cache-Control','no-store, private');
   res.json({sessionId:s.session_id,token,qrImage,rotationSeconds:QR_ROTATION_MS/1000,serverTime:new Date(generatedAt).toISOString(),validUntil:new Date((b+1)*QR_ROTATION_MS).toISOString(),acceptUntil:new Date(Math.min((b+QR_ACCEPTED_BUCKETS)*QR_ROTATION_MS,new Date(s.closes_at).getTime())).toISOString(),closesAt:s.closes_at});
  }catch(e){console.error('QR read:',e.message);res.sendStatus(500);}
 });
 app.get('/api/class-qr/check-in/status',authenticateSchoolClient,async(req,res)=>{
  if(req.auth?.type!=='STUDENT')return res.status(403).json({error:'Student authentication required.'});
  if((req.query.expectedStudentAccountId&&String(req.query.expectedStudentAccountId)!==String(req.auth.studentAccountId))||(req.query.expectedSchoolId&&String(req.query.expectedSchoolId)!==String(req.auth.schoolId)))return res.status(409).json({error:'Different student account is active.',code:'ACCOUNT_CHANGED'});
  const sessionId=String(req.query.sessionId||'');
  if(!uuid.test(sessionId))return res.status(400).json({error:'Invalid class QR session.'});
  try{
   const session=await pool.query('SELECT session_id,school_date,subject_name,section FROM class_qr_sessions WHERE school_id=$1 AND session_id=$2',[req.auth.schoolId,sessionId]);
   if(!session.rowCount)return res.status(404).json({error:'Class QR session not found.'});
   const existing=await pool.query('SELECT attendance_status,checked_in_at FROM class_qr_checkins WHERE school_id=$1 AND session_id=$2 AND student_id=$3 LIMIT 1',[req.auth.schoolId,sessionId,req.auth.studentId]);
   res.set('Cache-Control','no-store');
   return res.json({recorded:!!existing.rowCount,status:existing.rows[0]?.attendance_status||null,checkedInAt:existing.rows[0]?.checked_in_at||null,class:session.rows[0]});
  }catch(e){console.error('QR status:',e.message);res.status(500).json({error:'Could not verify attendance status.'});}
 });
 app.post('/api/class-qr/check-in',authenticateSchoolClient,checkinLimit,async(req,res)=>{
  if(req.auth?.type!=='STUDENT'||req.auth.mustChangePassword)return res.status(403).json({error:'Student login and password update required.'});
  const {sessionId,token,expectedStudentAccountId,expectedSchoolId}=req.body||{};
  if((expectedStudentAccountId&&String(expectedStudentAccountId)!==String(req.auth.studentAccountId))||(expectedSchoolId&&String(expectedSchoolId)!==String(req.auth.schoolId)))return res.status(409).json({error:'Different student account is active.',code:'ACCOUNT_CHANGED'});
  if(!uuid.test(String(sessionId||''))||!(/^[a-f0-9]{64}$/i).test(String(token||'')))return res.status(400).json({error:'Invalid QR.'});
  try{
   const s=await lookupCheckin({schoolId:req.auth.schoolId,sessionId,studentId:req.auth.studentId});
   if(!s)return res.status(503).json({error:'Unable to verify attendance. Please retry.'});
   if(s.saved_status)return res.status(409).json({error:'Attendance already recorded for this class.',alreadyRecorded:true,status:s.saved_status,checkedInAt:s.saved_at});
   if(!s.session_id||s.closed_at||Date.now()>=new Date(s.closes_at).getTime()||Date.now()<new Date(s.starts_at).getTime())
    return res.status(410).json({error:'QR attendance is closed.'});
   if(s.suspended)return res.status(410).json({error:'Classes are suspended. Attendance already recorded is preserved.'});
   const matches=currentQrTokenMatches(s.secret,s.session_id,token);
   if(!matches)return res.status(410).json({error:'QR expired. Scan the latest code.'});
   if(!s.eligible)return res.status(403).json({error:'Student is not enrolled in this class.'});
   const result=await recordStudent({session:s,studentId:req.auth.studentId});
   if(!result)return res.status(503).json({error:'Unable to confirm attendance. Please retry.'});
   if(result.finalized)return res.status(409).json({error:'This class attendance register is already finalized.',code:'FINALIZED_REGISTER'});
   if(result.suspended)return res.status(410).json({error:'Classes are suspended. Check-in has closed.'});
   if(result.duplicate){
    const saved=await pool.query('SELECT attendance_status,checked_in_at FROM class_qr_checkins WHERE school_id=$1 AND session_id=$2 AND student_id=$3',[req.auth.schoolId,sessionId,req.auth.studentId]);
    if(saved.rowCount)return res.status(409).json({error:'Attendance already recorded for this class.',alreadyRecorded:true,status:saved.rows[0].attendance_status,checkedInAt:saved.rows[0].checked_in_at});
    return res.status(409).json({error:'Ask your teacher to check this attendance entry before trying again.',code:'ATTENDANCE_CONFLICT'});
   }
   // A private POST acknowledgment never needs an entity tag or a freshness check.
   res.statusCode=201;
   res.setHeader('Content-Type','application/json; charset=utf-8');
   res.setHeader('Cache-Control','private, no-store');
   res.end(JSON.stringify({ok:true,status:result.status,checkedInAt:result.checkedInAt}));
  }catch(e){console.error('QR check-in:',e.message);res.status(500).json({error:'Unable to record attendance. Please retry.'});}
 });

 app.get('/api/class-qr/today',authenticateSchoolClient,staff,async(req,res)=>{
  const today=localDate();
  const date=typeof req.query.date==='string'?req.query.date:today;
  const max=new Date(today+'T00:00:00Z');max.setUTCDate(max.getUTCDate()+7);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<today||date>max.toISOString().slice(0,10))return res.status(400).json({error:'Choose a date within the next seven days.'});
  try{
   const result=await pool.query(`SELECT p.period_id,p.grade_level,p.section,
    COALESCE(sub.subject_name,p.subject_name) AS subject_name,
    COALESCE(a.start_time,p.start_time) AS start_time,
    COALESCE(a.end_time,p.end_time) AS end_time,
    COALESCE(a.teacher_user_id,cover.substitute_teacher_user_id,regular.teacher_user_id) AS teacher_user_id,
    COALESCE(f.finalized,FALSE) AS finalized,
    $2::date+COALESCE(a.end_time,p.end_time) <= NOW() AT TIME ZONE 'Asia/Manila' AS ended
    FROM class_periods p
    LEFT JOIN class_attendance_finalizations f ON $4='SCHOOL_ADMIN'
      AND f.school_id=p.school_id AND f.period_id=p.period_id AND f.school_date=$2::date
    LEFT JOIN LATERAL(SELECT teacher_user_id FROM teacher_period_assignments t
      WHERE t.school_id=p.school_id AND t.period_id=p.period_id ORDER BY assignment_id LIMIT 1) regular ON TRUE
    LEFT JOIN LATERAL(SELECT substitute_teacher_user_id FROM teacher_period_substitutions t
      WHERE t.school_id=p.school_id AND t.period_id=p.period_id AND t.original_teacher_user_id=regular.teacher_user_id
      AND t.status='ACTIVE' AND $2::date BETWEEN t.start_date AND t.end_date
      ORDER BY created_at DESC LIMIT 1) cover ON TRUE
    LEFT JOIN schedule_day_adjustments a ON a.school_id=p.school_id AND a.period_id=p.period_id AND a.school_date=$2::date
    LEFT JOIN school_subjects sub ON sub.school_id=a.school_id AND sub.subject_id=a.subject_id
    LEFT JOIN school_calendar_exceptions calendar ON calendar.school_id=p.school_id AND calendar.calendar_date=$2::date
    WHERE p.school_id=$1 AND p.active=TRUE AND COALESCE(a.adjustment_type,'')<>'CANCEL'
      AND (p.effective_from IS NULL OR p.effective_from<=$2::date)
      AND (p.effective_to IS NULL OR p.effective_to>=$2::date)
      AND (
        (calendar.exception_type IN ('OPEN','SPECIAL_CLASS') AND EXISTS(
          SELECT 1 FROM school_calendar_exception_periods cep
          WHERE cep.school_id=p.school_id AND cep.exception_id=calendar.exception_id AND cep.period_id=p.period_id))
        OR ($4='SCHOOL_ADMIN' AND a.period_id IS NOT NULL)
        OR (EXISTS(SELECT 1 FROM class_period_days d WHERE d.school_id=p.school_id AND d.period_id=p.period_id AND d.weekday=$3)
          AND ($4<>'SCHOOL_ADMIN' OR (
            COALESCE(calendar.exception_type,'') NOT IN ('OPEN','SPECIAL_CLASS') AND NOT EXISTS(
              SELECT 1 FROM school_operating_days d WHERE d.school_id=p.school_id AND d.weekday=$3 AND d.is_operating_day=FALSE))))
      )
      AND ($4<>'SCHOOL_ADMIN' OR p.schedule_type IN ('CLASS','ADVISORY'))
      AND NOT EXISTS(
        SELECT 1 FROM school_calendar_exceptions ce
        WHERE ce.school_id=p.school_id AND ce.calendar_date=$2::date AND (
          ce.exception_type='CLOSED'
          OR (ce.exception_type='CLASS_SUSPENSION' AND CASE WHEN $4='SCHOOL_ADMIN' THEN
            (ce.suspension_time IS NULL OR COALESCE(a.end_time,p.end_time)>ce.suspension_time)
            AND (ce.resumption_time IS NULL OR COALESCE(a.start_time,p.start_time)<ce.resumption_time)
          ELSE
            (ce.resumption_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila')<ce.calendar_date+ce.resumption_time)
            AND (ce.suspension_time IS NULL OR (NOW() AT TIME ZONE 'Asia/Manila')>=ce.calendar_date+ce.suspension_time)
          END)
          OR ($4='SCHOOL_ADMIN' AND ce.exception_type='SHORTENED_DAY'
            AND COALESCE(a.end_time,p.end_time)>ce.dismissal_time)
        )
      )
      AND ($4='SCHOOL_ADMIN' OR COALESCE(a.teacher_user_id,cover.substitute_teacher_user_id,regular.teacher_user_id)=$5)
    ORDER BY start_time`,[req.auth.schoolId,date,dayOfWeek(date),req.auth.role,req.auth.userId]);
   res.json({date,today,classes:result.rows.map(p=>({
    periodId:p.period_id,gradeLevel:p.grade_level,section:p.section,subjectName:p.subject_name,
    startTime:String(p.start_time).slice(0,5),endTime:String(p.end_time).slice(0,5),
    ...(req.auth.role==='SCHOOL_ADMIN' ? {
     registerStatus:p.finalized ? 'FINALIZED' : p.ended ? 'PENDING' : 'NOT_DUE',
     unassigned:p.teacher_user_id==null
    } : {})
   }))});
  }catch(e){console.error('QR today:',e.message);res.status(500).json({error:'Could not load classes.'});}
 });

 // School-wide oversight is read-only; this endpoint never exposes QR tokens or secrets.
 app.get('/api/class-qr/monitor',authenticateSchoolClient,admin,async(req,res)=>{
  try{
   const date=localDate();
   const result=await pool.query(`SELECT s.session_id,s.period_id,s.grade_level,s.section,
     s.subject_name,s.starts_at,s.closes_at,s.closed_at,
     COUNT(c.checkin_id)::int AS checked_in_count,
     COUNT(c.checkin_id) FILTER (WHERE c.attendance_status='PRESENT')::int AS present_count,
     COUNT(c.checkin_id) FILTER (WHERE c.attendance_status='LATE')::int AS late_count
    FROM class_qr_sessions s
    LEFT JOIN class_qr_checkins c ON c.school_id=s.school_id AND c.session_id=s.session_id
    WHERE s.school_id=$1 AND s.school_date=$2::date
    GROUP BY s.session_id
    ORDER BY s.starts_at,s.section`,[req.auth.schoolId,date]);
   res.set('Cache-Control','no-store, private');
   res.json({date,sessions:result.rows.map(s=>({
    sessionId:s.session_id,periodId:s.period_id,gradeLevel:s.grade_level,
    section:s.section,subjectName:s.subject_name,startsAt:s.starts_at,
    closesAt:s.closes_at,closedAt:s.closed_at,
    checkedIn:Number(s.checked_in_count)||0,present:Number(s.present_count)||0,
    late:Number(s.late_count)||0
   }))});
  }catch(e){console.error('Class QR monitoring:',e.message);res.status(500).json({error:'Unable to load class QR monitoring.'});}
 });

 // A separately authorized, reason-required administrator emergency action.
 // This does not issue QR codes, create sessions, or modify checked-in students.
 app.post('/api/class-qr/admin-override/sessions/:id/close',authenticateSchoolClient,emergencyClose,async(req,res)=>{
  const sessionId=String(req.params.id||'');
  const reason=typeof req.body?.reason==='string'?req.body.reason.trim():'';
  if(!uuid.test(sessionId))return res.status(400).json({error:'Valid session required.'});
  if(reason.length<12||reason.length>500)return res.status(400).json({error:'Provide an emergency reason of 12–500 characters.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query(`SELECT session_id,period_id,teacher_user_id,school_date,closed_at
     FROM class_qr_sessions WHERE school_id=$1 AND session_id=$2 FOR UPDATE`,[req.auth.schoolId,sessionId]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Session not found.'});}
   const record=found.rows[0];
   if(record.closed_at){await client.query('ROLLBACK');return res.status(409).json({error:'Session already closed.'});}
   await client.query(`UPDATE class_qr_sessions SET closed_at=NOW()
     WHERE school_id=$1 AND session_id=$2`,[req.auth.schoolId,sessionId]);
   await client.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
     VALUES($1,'SCHOOL',$2,'CLASS_QR_ADMIN_EMERGENCY_CLOSE','class_qr_session',$3,$4::jsonb)`,
     [req.auth.schoolId,req.auth.userId,sessionId,JSON.stringify({
      reason,periodId:record.period_id,teacherUserId:record.teacher_user_id,
      schoolDate:record.school_date
     })]);
   await client.query('COMMIT');
   res.set('Cache-Control','no-store');
   res.json({ok:true});
  }catch(e){
   await client.query('ROLLBACK').catch(()=>{});
   console.error('Class QR emergency override:',e.message);
   res.status(500).json({error:'Could not close session. No change was saved.'});
  }finally{client.release();}
 });

 app.post('/api/class-qr/sessions/:id/manual',authenticateSchoolClient,teacher,async(req,res)=>{
  if(!uuid.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid class QR session.'});
  const studentId=String(req.body?.studentId||'').trim(),reason=String(req.body?.reason||'').trim();
  if(!studentId||studentId.length>160||reason.length<8||reason.length>500)
   return res.status(400).json({error:'Student ID and a reason of 8–500 characters are required.'});
  try{
   const s=(await pool.query('SELECT * FROM class_qr_sessions WHERE school_id=$1 AND session_id=$2',[req.auth.schoolId,req.params.id])).rows[0];
   if(!s)return res.sendStatus(404);
   if(s.closed_at||Date.now()<new Date(s.starts_at).getTime()||Date.now()>=new Date(s.closes_at).getTime()||await classCalendarSuspended(pool,s.school_id,s.school_date))return res.status(410).json({error:'Class attendance session is closed or suspended.'});
   if(String(s.teacher_user_id)!==String(req.auth.userId))return res.sendStatus(403);
   const e=await pool.query(`SELECT 1 FROM students st WHERE st.school_id=$1 AND st.student_id=$2 AND st.active=TRUE
     AND EXISTS(SELECT 1 FROM student_enrollments en JOIN school_years sy ON sy.school_id=en.school_id
       AND sy.school_year_id=en.school_year_id WHERE en.school_id=st.school_id AND en.student_id=st.student_id
       AND en.grade_level=$3 AND lower(en.section)=lower($4)
       AND en.enrollment_status='ENROLLED' AND sy.status='ACTIVE')`,
    [req.auth.schoolId,studentId,s.grade_level,s.section]);
   if(!e.rowCount)return res.status(403).json({error:'Student is not enrolled in this class.'});
   const result=await saveAttendance(pool,s,studentId,'MANUAL',req.auth.userId,reason);
   if(result.finalized)return res.status(409).json({error:'This class attendance register is already finalized.'});
   if(result.suspended)return res.status(410).json({error:'Class attendance is closed due to suspension.'});
   if(result.duplicate)return res.status(409).json({error:'Attendance already recorded.'});
   res.status(201).json({ok:true,status:result.status});
  }catch(e){console.error('Manual QR attendance:',e.message);res.status(500).json({error:'Manual attendance failed.'});}
 });
 app.post('/api/class-qr/sessions/:id/close',authenticateSchoolClient,teacher,async(req,res)=>{
  if(!uuid.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid class QR session.'});
  try{
   const r=await pool.query(`UPDATE class_qr_sessions SET closed_at=NOW()
    WHERE school_id=$1 AND session_id=$2 AND closed_at IS NULL
    AND teacher_user_id=$3 RETURNING session_id`,
    [req.auth.schoolId,req.params.id,req.auth.userId]);
   if(!r.rowCount)return res.status(404).json({error:'Session unavailable or already closed.'});
   res.json({ok:true});
  }catch(e){res.status(500).json({error:'Unable to close session.'});}
 });
}
module.exports={registerClassQrRoutes,localDate,dayOfWeek,at,sign,classQrOrigin};
