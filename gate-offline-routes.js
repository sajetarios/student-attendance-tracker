'use strict';
const {createHash}=require('node:crypto');
const {logSecurityError,rollbackTransaction}=require('./auth-security');
const {createDatabaseBatchQueue}=require('./database-batch-queue');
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

const reconcileUnavailable=()=>({status:503,body:{error:'Could not save offline observations for review. Device copies were not acknowledged.'}});

async function storeGateObservations(client,auth,observations){
 await client.query(
  `WITH input AS (SELECT * FROM jsonb_to_recordset($3::jsonb) AS row(
      event_id text,kind text,subject_id text,badge_hash text,stamp timestamptz,status text,reason text,audit jsonb
    )), observation AS (
      INSERT INTO offline_gate_observations(
        event_id,school_id,gatekeeper_user_id,subject_kind,subject_reference,badge_sha256,captured_at_device,status,reason
      )
      SELECT event_id::uuid,$1,$2,kind,subject_id,badge_hash,stamp,status,reason FROM input
      RETURNING event_id,school_id,gatekeeper_user_id
    )
    INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
    SELECT o.school_id,'SCHOOL',o.gatekeeper_user_id,'GATE_OFFLINE_OBSERVATION_RECEIVED',
      'offline_gate_observation',i.event_id,i.audit
    FROM observation o JOIN input i ON i.event_id::uuid=o.event_id`,
  [auth.schoolId,auth.userId,JSON.stringify(observations)]);
}

async function reconcileGateBatch(pool,requests){
 const auth=requests[0].auth;
 const allItems=requests.flatMap(request=>request.items);
 const eventIds=allItems.map(item=>item.eventId.toLowerCase());
 let client;
 try{
  client=await pool.connect();
  await client.query('BEGIN');
  // Keep event lock order consistent with individual requests and take the
  // receipt snapshot after locking so a retry can see a just-committed result.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('offline-gate:'||event_id))
    FROM unnest($1::text[]) AS ids(event_id) ORDER BY event_id`,[eventIds]);
  const {rows}=await client.query(`SELECT input.event_id, observation.school_id,
      observation.gatekeeper_user_id, observation.subject_kind, observation.badge_sha256,
      observation.captured_at_device, observation.status, observation.reason,
      COALESCE(learner.subject, staff.subject) AS subject
    FROM jsonb_to_recordset($2::jsonb) AS input(event_id uuid, kind text, token uuid)
    LEFT JOIN offline_gate_observations observation USING (event_id)
    LEFT JOIN LATERAL (
      SELECT json_build_object('id',s.student_id,'legacy_photo_path',s.photo_path,
        'full_name',s.full_name,'grade_level',s.grade_level,'section',s.section,
        'has_photo',s.photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p
          WHERE p.school_id=s.school_id AND p.subject_kind='STUDENT' AND p.subject_id=s.student_id)) AS subject
      FROM students s WHERE observation.event_id IS NULL AND input.kind='STUDENT'
        AND s.school_id=$1 AND s.qr_token=input.token AND s.active=TRUE LIMIT 1
    ) learner ON TRUE
    LEFT JOIN LATERAL (
      SELECT json_build_object('id',su.user_id::text,'legacy_photo_path',su.teacher_photo_path,
        'has_photo',su.teacher_photo_path IS NOT NULL OR EXISTS(SELECT 1 FROM official_profile_photos p
          WHERE p.school_id=su.school_id AND p.subject_kind='STAFF' AND p.subject_id=su.user_id::text)) AS subject
      FROM school_users su WHERE observation.event_id IS NULL AND input.kind='STAFF'
        AND su.school_id=$1 AND su.teacher_qr_token=input.token AND su.active=TRUE
        AND su.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL') LIMIT 1
    ) staff ON TRUE`,[auth.schoolId,JSON.stringify(allItems.map((item,index)=>({
     event_id:eventIds[index],kind:item.kind,token:item.token
    })))]);
  const rowsById=new Map(rows.map(row=>[row.event_id,row]));
  const observations=[];
  const replies=[];
  for(const {items} of requests){
   const conflict=items.some(item=>{
    const row=rowsById.get(item.eventId.toLowerCase());
    return row.school_id&&(String(row.school_id)!==String(auth.schoolId)||
     String(row.gatekeeper_user_id)!==String(auth.userId)||row.subject_kind!==item.kind||
     row.badge_sha256!==item.hash||new Date(row.captured_at_device).getTime()!==Date.parse(item.timestamp));
   });
   if(conflict){
    replies.push({status:409,body:{error:'An offline event ID was reused or belongs to another school/account. Keep the device copy for review.'}});
    continue;
   }

   const results=[];
   for(const item of items){
    const row=rowsById.get(item.eventId.toLowerCase());
    if(row.school_id){
     const promoted=row.status==='CLOSED_REVIEWED'&&String(row.reason||'').startsWith('VERIFIED_GATE_RECORDED:');
     results.push({eventId:item.eventId,status:promoted?'GATE_RECORDED':'ALREADY_RECEIVED',officialAttendance:promoted,
      ...(promoted?{eventType:String(row.reason).split(':')[1],autoDtr:{status:String(row.reason).split(':')[2]?.split(' — ')[0]||'REVIEW_REQUIRED'}}:{})});
     continue;
    }
    const subject=row.subject;
    let status=subject?'REVIEW_REQUIRED':'INVALID_BADGE';
    const warning=clockWarning(item.timestamp,new Date().toISOString());
    let reason=(!subject?'Badge was not active or recognized at synchronization.'
     :!subject.has_photo?'Registered photo unavailable; identity cannot be verified.'
     :'Captured offline. Device timestamp and photo match require authorized review.')+(warning?' '+warning:'');
    let outcome=null;
    if(subject?.has_photo&&item.original.proof&&!warning){
     outcome=await require('./verified-offline-gate').promoteGateCapture(client,{item,auth,subject,schoolDate:manilaSchoolDate(item.timestamp)});
     if(outcome.status==='GATE_RECORDED'){
      status='CLOSED_REVIEWED';
      reason='VERIFIED_GATE_RECORDED:'+outcome.eventType+':'+outcome.autoDtr.status+' — '+outcome.reason;
     }else reason=outcome.reason;
    }
    const recorded=outcome?.status==='GATE_RECORDED';
    observations.push({event_id:item.eventId,kind:item.kind,subject_id:subject?.id||null,
     badge_hash:item.hash,stamp:item.timestamp,status,reason,
     audit:{kind:item.kind,status,officialAttendance:recorded,timestampSource:'DEVICE_CAPTURE',autoDtr:outcome?.autoDtr||null}});
    results.push({eventId:item.eventId,status:recorded?'GATE_RECORDED':status,officialAttendance:recorded,
     ...(recorded?{eventType:outcome.eventType,autoDtr:outcome.autoDtr}:{})});
   }
   const officialAttendance=results.some(result=>result.officialAttendance);
   replies.push({status:200,body:{results,officialAttendance,
    notice:officialAttendance?'Verified gate movement recorded; consult each outcome for DTR or review.':'Synced for review only. No gate or DTR attendance recorded.'}});
  }
  if(observations.length)await storeGateObservations(client,auth,observations);
  await client.query(replies.some(reply=>reply.status===200)?'COMMIT':'ROLLBACK');
  return replies;
 }catch(error){
  client=await rollbackTransaction(client);
  logSecurityError('Gate offline reconciliation:',error);
  return requests.map(reconcileUnavailable);
 }finally{client?.release();}
}
function registerGateOfflineRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
 const gate=requireSchoolRoles('GATE_KEEPER'),admin=requireSchoolRoles('SCHOOL_ADMIN');
 const reconcileReviewOnly=createDatabaseBatchQueue({
  pool,batchSize:36,maxQueued:1024,delayMs:6,
  groupKey:({auth})=>String(auth.schoolId)+':'+String(auth.userId),
  memberKey:({items})=>items[0].eventId.toLowerCase(),
  execute:requests=>reconcileGateBatch(pool,requests),
  unavailable:reconcileUnavailable,operation:'Gate offline batch failed:'
 });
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
  const request={auth:req.auth,items:validated};
  const result=validated.length===1&&!validated[0].original.proof
   ?await reconcileReviewOnly(request)
   :(await reconcileGateBatch(pool,[request]))[0];
  return res.status(result.status).json(result.body);
 });
 app.get('/api/gate/offline/review/:id/photo',authenticateSchoolClient,admin,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(!UUID.test(req.params.id))return res.status(400).end();
  try{
   const {rows:[staff]}=await pool.query(`SELECT u.user_id,u.teacher_photo_path
    FROM offline_gate_observations o JOIN school_users u
      ON u.school_id=o.school_id AND u.user_id::text=o.subject_reference
    WHERE o.school_id=$1 AND o.event_id=$2 AND o.subject_kind='STAFF'`,[req.auth.schoolId,req.params.id]);
   if(!staff)return res.status(404).end();
   const photo=await require('./verified-offline-gate').registeredPhoto(pool,req.auth.schoolId,'STAFF',staff.user_id,staff.teacher_photo_path);
   if(!photo)return res.status(404).end();
   const [header,bytes]=photo.photoDataUrl.split(',');
   res.set('Content-Type',header.slice(5,-7));
   return res.end(Buffer.from(bytes,'base64'));
  }catch(error){
   logSecurityError('Offline review profile photo:',error);
   return res.status(503).end();
  }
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
       `staff.display_name AS "staffName",
       CASE WHEN o.status='CLOSED_REVIEWED' AND o.reason LIKE 'VERIFIED_GATE_RECORDED:%'
         THEN COALESCE(CASE movement.gate_direction WHEN 'IN' THEN 'TIME_IN' WHEN 'OUT' THEN 'TIME_OUT' END,
                       accepted.event_type::text,'UNKNOWN')
         ELSE 'UNKNOWN' END AS direction, `+
       'keeper.display_name AS "gatekeeper",o.review_note AS "reviewNote" '+
     'FROM offline_gate_observations o '+
     `LEFT JOIN school_users staff ON o.subject_kind='STAFF' AND staff.school_id=o.school_id AND staff.user_id::text=o.subject_reference
      LEFT JOIN staff_attendance_events movement ON o.subject_kind='STAFF' AND movement.school_id=o.school_id
        AND movement.event_id=o.event_id AND movement.staff_user_id::text=o.subject_reference
        AND movement.event_kind='GATE_MOVEMENT' AND movement.verification_status='VERIFIED'
      LEFT JOIN attendance_events accepted ON o.subject_kind='STUDENT' AND accepted.school_id=o.school_id
        AND accepted.event_id=o.event_id AND accepted.student_id::text=o.subject_reference
        AND accepted.attendance_scope='SCHOOL' AND accepted.sync_status='ACCEPTED'
        AND accepted.event_type IN ('TIME_IN','TIME_OUT') `+
     'JOIN school_users keeper ON keeper.school_id=o.school_id AND keeper.user_id=o.gatekeeper_user_id '+
     "WHERE o.school_id=$1 AND ($2::uuid IS NULL OR o.event_id=$2) ORDER BY (o.status IN ('REVIEW_REQUIRED','INVALID_BADGE')) DESC,"+
     'o.received_at_server DESC LIMIT 250',[req.auth.schoolId,observation]);
   return res.json({items:result.rows.map(row=>({...row,clockWarning:clockWarning(row.deviceTime,row.serverReceivedAt)})),notice:'Closing a review does not change attendance or DTR records.'});
  }catch(error){logSecurityError('Offline gate review list:',error);return res.status(503).json({error:'Could not load offline gate review.'});}
 });
 app.post('/api/gate/offline/review/:id',authenticateSchoolClient,admin,async(req,res)=>{
  const id=req.params.id,status=req.body?.status,note=String(req.body?.note||'').trim();
  if(!UUID.test(id)||!['CLOSED_REVIEWED','DISMISSED'].includes(status)||note.length<8||note.length>500)
   return res.status(400).json({error:'Choose a review outcome and provide an explanation (8–500 characters).'});
  let client;
  try{
   client=await pool.connect();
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
  }catch(error){
   client=await rollbackTransaction(client);
   logSecurityError('Offline gate observation review:',error);
   return res.status(503).json({error:'Could not finish observation review.'});
  }finally{client?.release();}
 });
}
module.exports={registerGateOfflineRoutes,validStamp,manilaSchoolDate,clockWarning};
