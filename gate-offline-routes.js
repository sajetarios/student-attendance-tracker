'use strict';
const {createHash}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN=/^(JHS|TCH):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const digest=value=>createHash('sha256').update(value.toLowerCase()).digest('hex');
const manilaDateFormat = new Intl.DateTimeFormat('en-US', {
 timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'
});
const validStamp=value=>{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return false;
 const ms=Date.parse(value);
 if(!Number.isFinite(ms))return false;
 const now=Date.now();
 return ms<=now+5*60000&&(now-ms)<31*86400000;
};
const manilaSchoolDate=value=>{
 const date=new Date(value);if(!Number.isFinite(date.getTime()))return null;
 const p=manilaDateFormat.formatToParts(date);
 const part=k=>p.find(v=>v.type===k)?.value;
 return part('year')+'-'+part('month')+'-'+part('day');
};
function clockWarning(captured,received){
 const delta=Date.parse(received)-Date.parse(captured);
 if(delta< -120000)return 'Device time is ahead of the server; verify the logbook and device clock.';
 if(manilaSchoolDate(captured)!==manilaSchoolDate(received))return 'Received on a different Manila school date; retain original device-claimed date for review.';
 return null;
}
function registerGateOfflineRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const gate=requireSchoolRoles('GATE_KEEPER'),admin=requireSchoolRoles('SCHOOL_ADMIN');
 app.get('/api/gate/offline/prepare',authenticateSchoolClient,gate,(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.type!=='SCHOOL_USER')return res.status(403).json({error:'Gatekeeper school account required.'});
  return res.json({schoolId:req.auth.schoolId,userId:req.auth.userId,role:'GATE_KEEPER',
    validUntil:new Date(Date.now()+12*3600000).toISOString(),
    notice:'Legacy offline observations require review. Native photo-verified captures are validated after reconnection.'});
 });
 app.post('/api/gate/offline/reconcile',authenticateSchoolClient,gate,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  if(req.auth.type!=='SCHOOL_USER')return res.status(403).json({error:'Gatekeeper school account required.'});
  const items=req.body?.events;
  if(!Array.isArray(items)||items.length<1||items.length>50)
   return res.status(400).json({error:'Choose 1–50 offline observations per sync.'});
  const validated=items.map(item=>{
   const qr=String(item?.qr||'').trim(),match=TOKEN.exec(qr);
   if(!UUID.test(String(item?.eventId||''))||!match||!validStamp(item?.capturedAtDevice))
    return null;
   return {eventId:item.eventId,kind:match[1].toUpperCase()==='JHS'?'STUDENT':'STAFF',
     token:match[2],hash:digest(qr),timestamp:new Date(item.capturedAtDevice).toISOString(),original:item};
  });
  if(validated.some(x=>!x)||new Set(validated.map(x=>x.eventId.toLowerCase())).size!==validated.length)
   return res.status(400).json({error:'One or more offline observations are invalid or repeated. No records saved.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const results=[];
   // Serialize retries of the same IDs, including simultaneous browser reconnects.
   for(const id of validated.map(x=>x.eventId.toLowerCase()).sort())await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['offline-gate:'+id]);
   for(const item of validated){
    const existing=await client.query(
     'SELECT school_id,gatekeeper_user_id,subject_kind,badge_sha256,captured_at_device,status,reason FROM offline_gate_observations WHERE event_id=$1',
     [item.eventId]);
    if(existing.rowCount){
     const e=existing.rows[0];
     if(String(e.school_id)!==String(req.auth.schoolId)||String(e.gatekeeper_user_id)!==String(req.auth.userId)||
       e.subject_kind!==item.kind||e.badge_sha256!==item.hash||
       new Date(e.captured_at_device).getTime()!==Date.parse(item.timestamp)){
      await client.query('ROLLBACK');
      return res.status(409).json({error:'An offline event ID was reused or belongs to another school/account. Keep the device copy for review.'});
     }
     const promoted=e.status==='CLOSED_REVIEWED'&&String(e.reason||'').startsWith('VERIFIED_GATE_RECORDED:');
     results.push({eventId:item.eventId,status:promoted?'GATE_RECORDED':'ALREADY_RECEIVED',officialAttendance:promoted,
       ...(promoted?{eventType:String(e.reason).split(':')[1],autoDtr:{status:String(e.reason).split(':')[2]?.split(' — ')[0]||'REVIEW_REQUIRED'}}:{})});
     continue;
    }
    const found=item.kind==='STUDENT'
      ?await client.query('SELECT s.student_id AS id,s.photo_path AS legacy_photo_path,s.full_name,s.grade_level,s.section, '+
        '(s.photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p '+
        "WHERE p.school_id=s.school_id AND p.subject_kind='STUDENT' AND p.subject_id=s.student_id)) AS has_photo "+
        'FROM students s WHERE s.school_id=$1 AND s.qr_token=$2 AND s.active=TRUE LIMIT 1',
        [req.auth.schoolId,item.token])
      :await client.query('SELECT su.user_id::text AS id,su.teacher_photo_path AS legacy_photo_path, '+
        '(su.teacher_photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p '+
        "WHERE p.school_id=su.school_id AND p.subject_kind='STAFF' AND p.subject_id=su.user_id::text)) AS has_photo "+
        "FROM school_users su WHERE su.school_id=$1 AND su.teacher_qr_token=$2 AND "+
        "su.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL') AND su.active=TRUE LIMIT 1",
        [req.auth.schoolId,item.token]);
    const subject=found.rows[0];
    let status=subject?'REVIEW_REQUIRED':'INVALID_BADGE';
    const warning=clockWarning(item.timestamp,new Date().toISOString());
    let reason=(!subject?'Badge was not active or recognized at synchronization.'
      :!subject.has_photo?'Registered photo unavailable; identity cannot be verified.'
      :'Captured offline. Device timestamp and photo match require authorized review.')+(warning?' '+warning:'');
    let outcome=null;
    if(subject?.has_photo&&item.original.proof&&!warning){
      outcome=await require('./verified-offline-gate').promoteGateCapture(client,{item,auth:req.auth,subject,schoolDate:manilaSchoolDate(item.timestamp)});
      if(outcome.status==='GATE_RECORDED'){
        status='CLOSED_REVIEWED';
        reason='VERIFIED_GATE_RECORDED:'+outcome.eventType+':'+outcome.autoDtr.status+' — '+outcome.reason;
      }else reason=outcome.reason;
    }
    await client.query(
      `WITH observation AS (
         INSERT INTO offline_gate_observations(
           event_id,school_id,gatekeeper_user_id,subject_kind,subject_reference,badge_sha256,
           captured_at_device,status,reason
         ) VALUES($1::text::uuid,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING school_id,gatekeeper_user_id
       )
       INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
       SELECT school_id,'SCHOOL',gatekeeper_user_id,'GATE_OFFLINE_OBSERVATION_RECEIVED','offline_gate_observation',$1::text,$10::jsonb
       FROM observation`,
      [item.eventId,req.auth.schoolId,req.auth.userId,item.kind,subject?.id||null,
       item.hash,item.timestamp,status,reason,JSON.stringify({
         kind:item.kind,status,officialAttendance:outcome?.status==='GATE_RECORDED',
         timestampSource:'DEVICE_CAPTURE',autoDtr:outcome?.autoDtr||null
       })]);
    results.push({eventId:item.eventId,status:outcome?.status==='GATE_RECORDED'?'GATE_RECORDED':status,officialAttendance:outcome?.status==='GATE_RECORDED',...(outcome?.status==='GATE_RECORDED'?{eventType:outcome.eventType,autoDtr:outcome.autoDtr}:{})});
   }
   await client.query('COMMIT');
   const officialAttendance=results.some(r=>r.officialAttendance===true);
   return res.json({results,officialAttendance,notice:officialAttendance?'Verified gate movement recorded; consult each outcome for DTR or review.':'Synced for review only. No gate or DTR attendance recorded.'});
  }catch(error){
   await client.query('ROLLBACK').catch(()=>{});
   console.error('Gate offline reconciliation:',error.code||error.message);
   return res.status(503).json({error:'Could not save offline observations for review. Device copies were not acknowledged.'});
  }finally{client.release();}
 });
 app.get('/api/gate/offline/review',authenticateSchoolClient,admin,async(req,res)=>{
  res.set('Cache-Control','no-store, private');
  try{
   const observation=req.query?.observation||null;
   if(observation&&!UUID.test(observation))return res.status(400).json({error:'Invalid observation reference.'});
   const result=await pool.query('SELECT o.event_id AS "eventId",o.subject_kind AS "subjectKind",'+
       'o.subject_reference AS "subjectReference",o.captured_at_device AS "deviceTime",'+
       'o.received_at_server AS "serverReceivedAt",to_char((o.captured_at_device AT TIME ZONE \'Asia/Manila\')::date,\'YYYY-MM-DD\') AS "deviceSchoolDate",o.status,o.reason,'+
       "(SELECT count(*)::int FROM staff_attendance_events e WHERE o.subject_kind='STAFF' AND e.school_id=o.school_id AND e.staff_user_id::text=o.subject_reference AND e.school_date=(o.captured_at_device AT TIME ZONE 'Asia/Manila')::date AND e.event_kind='DTR_SLOT' AND e.verification_status='VERIFIED') AS \"sameDateVerifiedSlots\","+
       "EXISTS(SELECT 1 FROM staff_form48_approved_leaves l WHERE o.subject_kind='STAFF' AND l.school_id=o.school_id AND l.staff_user_id::text=o.subject_reference AND l.revoked_at IS NULL AND l.start_date<=(o.captured_at_device AT TIME ZONE 'Asia/Manila')::date AND l.end_date>=(o.captured_at_device AT TIME ZONE 'Asia/Manila')::date) AS \"hasApprovedLeave\","+
       "EXISTS(SELECT 1 FROM staff_official_business_requests ob WHERE o.subject_kind='STAFF' AND ob.school_id=o.school_id AND ob.staff_user_id::text=o.subject_reference AND ob.status='APPROVED' AND ob.starts_at<(((o.captured_at_device AT TIME ZONE 'Asia/Manila')::date + INTERVAL '1 day') AT TIME ZONE 'Asia/Manila') AND (CASE WHEN ob.completion_status='VERIFIED' THEN GREATEST(ob.ends_at,ob.completion_at) ELSE ob.ends_at END)>(((o.captured_at_device AT TIME ZONE 'Asia/Manila')::date)::timestamp AT TIME ZONE 'Asia/Manila')) AS \"hasApprovedOb\","+
       'keeper.display_name AS "gatekeeper",o.review_note AS "reviewNote" '+
     'FROM offline_gate_observations o '+
     'JOIN school_users keeper ON keeper.school_id=o.school_id AND keeper.user_id=o.gatekeeper_user_id '+
     "WHERE o.school_id=$1 AND ($2::uuid IS NULL OR o.event_id=$2) ORDER BY (o.status IN ('REVIEW_REQUIRED','INVALID_BADGE')) DESC,"+
     'o.received_at_server DESC LIMIT 250',[req.auth.schoolId,observation]);
   return res.json({items:result.rows.map(row=>({...row,clockWarning:clockWarning(row.deviceTime,row.serverReceivedAt),direction:'UNKNOWN'})),notice:'Offline observations are not official gate or DTR attendance.'});
  }catch(error){console.error('Offline gate review list:',error.code||error.message);return res.status(503).json({error:'Could not load offline gate review.'});}
 });
 app.post('/api/gate/offline/review/:id',authenticateSchoolClient,admin,async(req,res)=>{
  const id=req.params.id,status=req.body?.status,note=String(req.body?.note||'').trim();
  if(!UUID.test(id)||!['CLOSED_REVIEWED','DISMISSED'].includes(status)||note.length<8||note.length>500)
   return res.status(400).json({error:'Choose a review outcome and provide an explanation (8–500 characters).'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const result=await client.query('UPDATE offline_gate_observations '+
     'SET status=$3,review_note=$4,reviewed_by_user_id=$5,reviewed_at=NOW() '+
     "WHERE school_id=$1 AND event_id=$2 AND gatekeeper_user_id<>$5 AND (subject_kind<>'STAFF' OR subject_reference IS DISTINCT FROM ($5::uuid)::text) AND status IN ('REVIEW_REQUIRED','INVALID_BADGE') RETURNING event_id",
     [req.auth.schoolId,id,status,note,req.auth.userId]);
   if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Only another authorized reviewer can close an open observation.'});}
   await client.query("INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details) "+
      "VALUES($1,'SCHOOL',$2,'GATE_OFFLINE_OBSERVATION_REVIEWED','offline_gate_observation',$3,$4::jsonb)",
      [req.auth.schoolId,req.auth.userId,id,JSON.stringify({status,note,officialAttendance:false})]);
   await client.query('COMMIT');
   return res.json({status,officialAttendance:false,notice:'Review closed. No official attendance generated.'});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});return res.status(503).json({error:'Could not finish observation review.'});}
  finally{client.release();}
 });
}
module.exports={registerGateOfflineRoutes,validStamp,manilaSchoolDate,clockWarning};
