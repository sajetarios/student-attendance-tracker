'use strict';
const { randomUUID } = require('node:crypto');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const closed=['GATE_ONLY','AUTHORIZED','REJECTED','DOCUMENTED','DTR_CORRECTED','HEAD_REJECTED','ADMIN_REJECTED'];
// Reuse the append-only attendance ledger. The gate row serializes revisions.
// A linked correction uses the authoritative status, including reconsideration.
const reviewJoins=` LEFT JOIN LATERAL (
  SELECT details FROM staff_attendance_audit a WHERE a.school_id=g.school_id
   AND a.target_type='GATE_EXCEPTION' AND a.target_id=g.event_id AND action='GATE_REVIEW'
   ORDER BY (details->>'revision')::int DESC LIMIT 1
 ) last_action ON TRUE
 LEFT JOIN staff_missing_scan_requests m ON m.school_id=g.school_id AND m.staff_user_id=g.staff_user_id
   AND m.request_id=(last_action.details->>'requestId')::uuid
`;
const source=`
 FROM staff_attendance_events g
 JOIN school_users u ON u.school_id=g.school_id AND u.user_id=g.staff_user_id
 JOIN LATERAL (
  SELECT details FROM staff_attendance_audit a WHERE a.school_id=g.school_id
   AND a.target_type='STAFF_ATTENDANCE_EVENT' AND a.target_id=g.event_id
   AND a.action='GATE_RECORD_CLASSIFIED' AND a.details->>'reviewRequired'='true'
   AND a.details->>'kind'='REVIEW_REQUIRED' AND a.details->>'reason'<>'PERSONNEL_SUSPENSION'
   ORDER BY created_at DESC LIMIT 1
 ) flag ON TRUE
${reviewJoins} WHERE g.school_id=$1 AND g.event_kind='GATE_MOVEMENT' AND g.verification_status='VERIFIED'`;
const state="COALESCE(m.status,last_action.details->>'status','OPEN')";
const fields=`SELECT g.event_id AS id,g.staff_user_id AS "staffId",u.display_name AS name,
 u.department_id,u.role AS requester_role,g.school_date::text AS date,g.gate_direction AS direction,
 to_char(g.occurred_at AT TIME ZONE 'Asia/Manila','HH24:MI') AS time,
 COALESCE(flag.details->>'reason',flag.details->>'kind') AS reason,
 flag.details->>'dtrStatus' AS "dtrStatus",${state} AS status,
 COALESCE((last_action.details->>'revision')::int,0) AS revision,m.request_id AS "requestId" `;
function access(actor,row){
 const own=actor.userId===row.staffId;
 const reviewer=!own && ((actor.role==='DEPARTMENT_HEAD' && row.requester_role!=='DEPARTMENT_HEAD' &&
  !!actor.departmentId && actor.departmentId===row.department_id) ||
  (actor.role==='PRINCIPAL'&&row.requester_role==='DEPARTMENT_HEAD'));
 const admin=!own&&actor.role==='SCHOOL_ADMIN';
 return {own,reviewer,admin};
}
function options(actor,row){
 const {own,reviewer,admin}=access(actor,row);
 if(row.requestId||closed.includes(row.status))return [];
 if(own)return ['EXPLAIN',...(row.dtrStatus==='NOT_RECORDED'&&actor.role!=='PRINCIPAL'?['CORRECTION']:[])];
 if(!reviewer&&!admin)return [];
 const actions=['CLARIFY'];
 if(reviewer)actions.push('GATE_ONLY','AUTHORIZED','REJECTED');
 if(row.status!=='ESCALATE')actions.push('ESCALATE');
 return actions;
}
async function notify(c,school,id,status,revision){
 await c.query(`INSERT INTO user_notifications
 (school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
 SELECT g.school_id,'SCHOOL_USER',r.user_id,'gate-review:'||g.event_id::text||':'||$4::text,
 'SYSTEM',CASE WHEN $3::text='OPEN' THEN 'Gate scan needs review' ELSE 'Attendance review updated' END,
 CASE WHEN r.user_id=u.user_id THEN 'Your' ELSE u.display_name||' •' END||' '||
 to_char(g.occurred_at AT TIME ZONE 'Asia/Manila','Mon DD, YYYY HH24:MI')||
 CASE WHEN g.gate_direction='IN' THEN ' entry' ELSE ' exit' END||
 CASE $3 WHEN 'OPEN' THEN ' needs review. Check the scan and explain any schedule difference.'
 WHEN 'CLARIFY' THEN ' needs an explanation.' ELSE ' • '||lower(replace($3,'_',' ')) END,
 'GATE_EXCEPTION',g.event_id,$3,CASE WHEN r.role='PRINCIPAL' THEN '/principal.html' ELSE '/portal.html' END
 FROM staff_attendance_events g JOIN school_users u ON u.school_id=g.school_id AND u.user_id=g.staff_user_id
 JOIN school_users r ON r.school_id=u.school_id AND r.active AND
 (r.user_id=u.user_id OR r.role='SCHOOL_ADMIN' OR
 (u.role='DEPARTMENT_HEAD' AND r.role='PRINCIPAL') OR
 (u.role<>'DEPARTMENT_HEAD' AND r.role='DEPARTMENT_HEAD' AND r.department_id=u.department_id))
 WHERE g.school_id=$1 AND g.event_id=$2 AND u.role IN ('TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL')
 ON CONFLICT(recipient_kind,recipient_id,event_key) DO NOTHING`,[school,id,status,revision]);
}
async function initialAlert(c,school,id){
 await c.query('SAVEPOINT gate_alert');
 try{await notify(c,school,id,'OPEN',0);}
 catch(e){
  await c.query('ROLLBACK TO SAVEPOINT gate_alert');
  console.warn('Gate alert unavailable',e.code||e.name);
 }
 await c.query('RELEASE SAVEPOINT gate_alert');
}
async function overview(c,school,date){
 return (await c.query(`SELECT g.event_id AS id,${state} AS status ${source} AND g.school_date=$2::date`,[school,date])).rows;
}
// Match only this school, employee and school day, independent of the inbox page limit.
async function evidenceReviews(c,school,staff,date){
 const result=await c.query(`SELECT g.event_id AS id,${state} AS status,
  to_char(g.occurred_at AT TIME ZONE 'Asia/Manila','HH24:MI') AS time,
  g.gate_direction AS direction,
  EXISTS(SELECT 1 FROM user_notifications n WHERE n.school_id=g.school_id
   AND n.request_type='GATE_EXCEPTION' AND n.request_id=g.event_id
   AND n.recipient_kind='SCHOOL_USER' AND n.recipient_id=g.staff_user_id) AS notified
  ${source} AND g.staff_user_id=$2 AND g.school_date=$3::date ORDER BY g.occurred_at,g.event_id`,
  [school,staff,date]);
 return result.rows.map(row=>({...row,closed:closed.includes(row.status)}));
}
function register(app,pool,auth,recentDate){
 const base='/api/missing-scans/gate-exceptions';
 app.get(base,...auth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const a=req.auth,id=req.query.id||null;
  if(id&&!uuid.test(id))return res.sendStatus(400);
  try{
   const result=await pool.query(`${fields} ${source}
    AND ($2::uuid IS NULL OR g.event_id=$2)
    AND (g.staff_user_id=$3 OR $4='SCHOOL_ADMIN' OR
     ($4='DEPARTMENT_HEAD' AND u.department_id=$5 AND u.role<>'DEPARTMENT_HEAD') OR
     ($4='PRINCIPAL' AND u.role='DEPARTMENT_HEAD'))
    AND ($2 IS NOT NULL OR ${state} <> ALL($6::text[]))
    ORDER BY g.occurred_at DESC,g.event_id LIMIT 101`,
   [a.schoolId,id,a.userId,a.role,a.departmentId||null,closed]);
   const rows=result.rows;
   if(id&&rows.length){
    rows[0].history=(await pool.query(`SELECT a.created_at AS at,u.display_name AS actor,a.details
     FROM staff_attendance_audit a JOIN school_users u ON u.school_id=a.school_id AND u.user_id=a.actor_user_id
     WHERE a.school_id=$1 AND target_id=$2 AND target_type='GATE_EXCEPTION' AND action='GATE_REVIEW'
     ORDER BY (details->>'revision')::int`,[a.schoolId,id])).rows;
   }
   res.json({rows:rows.map(r=>({...r,closed:closed.includes(r.status),actions:options(a,r),own:r.staffId===a.userId}))});
  }catch(e){console.warn('Gate review list',e.code||e.name);res.status(503).json({error:'Unable to load gate reviews.'});}
 });
 app.post(base+'/:id',...auth,async(req,res)=>{
  const a=req.auth,id=req.params.id,{action,revision,slot}=req.body||{};
  const note=String(req.body?.note||'').trim(),reference=String(req.body?.reference||'').trim();
  if(!uuid.test(id)||note.length<10||note.length>1000||reference.length>180||
   (action==='AUTHORIZED'&&reference.length<2))return res.status(400).json({error:'Include a reason (10–1000 characters) and a reference for authorized movement.'});
  let c;
  try{
   c=await pool.connect();
   await c.query('BEGIN');
   const fail=async(error,code=409)=>{await c.query('ROLLBACK');return res.status(code).json({error});};
   await c.query('SELECT event_id FROM staff_attendance_events WHERE school_id=$1 AND event_id=$2 FOR UPDATE',[a.schoolId,id]);
   const row=(await c.query(fields+source+' AND g.event_id=$2',[a.schoolId,id])).rows[0];
   if(!row||!options(a,row).includes(action))return await fail('This action is unavailable. Refresh the review.',403);
   if(revision!==row.revision)return await fail('Another reviewer updated this scan. Reopen it first.');
   const details={status:action,note,reference,revision:revision+1};
   if(action==='CORRECTION'){
    if(!recentDate(row.date)||!['AM_'+row.direction,'PM_'+row.direction].includes(slot))
     return await fail('Select a matching slot within the last 90 days.');
    const department=await c.query(`SELECT 1 FROM school_departments WHERE school_id=$1 AND department_id=$2 AND department_code<>'UNASSIGNED'`,[a.schoolId,row.department_id]);
    if(!department.rowCount)return await fail('Ask your administrator to assign an active department.');
    const exists=await c.query(`SELECT 1 FROM staff_attendance_events WHERE school_id=$1 AND staff_user_id=$2 AND school_date=$3
     AND event_kind='DTR_SLOT' AND verification_status='VERIFIED' AND dtr_slot=$4`,[a.schoolId,a.userId,row.date,slot]);
    if(exists.rowCount)return await fail('That slot already has a verified time.');
    details.requestId=randomUUID();details.slot=slot;details.status='PENDING_HEAD';
    await c.query(`INSERT INTO staff_missing_scan_requests(request_id,school_id,staff_user_id,department_id,school_date,slot,claimed_time,explanation)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[details.requestId,a.schoolId,a.userId,row.department_id,row.date,slot,row.time,note]);
    await c.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details)
     VALUES($1,$2,'MISSING_SCAN_REQUESTED','MISSING_SCAN_REQUEST',$3,$4)`,[a.schoolId,a.userId,details.requestId,JSON.stringify({date:row.date,slot,claimedTime:row.time,gateEventId:id,departmentId:row.department_id})]);
   }
   await c.query(`INSERT INTO staff_attendance_audit(school_id,actor_user_id,action,target_type,target_id,details)
    VALUES($1,$2,'GATE_REVIEW','GATE_EXCEPTION',$3,$4)`,[a.schoolId,a.userId,id,JSON.stringify(details)]);
   await notify(c,a.schoolId,id,details.status,details.revision);
   await c.query('COMMIT');res.json(details);
  }catch(e){
   if(c)await c.query('ROLLBACK').catch(()=>{});
   console.warn('Gate review action',e.code||e.name);
   res.status(e.code==='23505'?409:503).json({error:e.code==='23505'?'A request already exists for this slot. Open Missing Scan Requests.':'Unable to save this review. Refresh before retrying.'});
  }finally{c?.release();}
 });
}
module.exports={reviewJoins,reviewStatus:state,evidenceReviews,register,options,overview,closed,initialAlert,notify};
