'use strict';
// A physical gate movement and an official DTR slot are distinct evidence.
// Classification is informational: it never creates, overwrites, or revokes a
// DTR punch, leave approval, or OB authorization.
function classifyGateRecord({autoDtr,obContext,leaveContext}={}){
 const verified=autoDtr?.status==='AUTO_RECORDED'&&
   ['AM_IN','AM_OUT','PM_IN','PM_OUT'].includes(autoDtr.slot)&&!!autoDtr.eventId;
 const base={gateStatus:'VERIFIED',dtrStatus:verified?'VERIFIED':'NOT_RECORDED'};
 if(verified){
  return {...base,kind:'DTR_VERIFIED',slot:autoDtr.slot,dtrEventId:autoDtr.eventId,
   reviewRequired:!!(obContext||leaveContext)};
 }
 if(obContext&&leaveContext)return {...base,kind:'REVIEW_REQUIRED',reason:'CONFLICTING_AUTHORIZATIONS',reviewRequired:true};
 if(obContext&&['OB_EXIT','OB_RETURN'].includes(obContext.movement))
  return {...base,kind:'OB_REMARK',movement:obContext.movement,
   reviewRequired:!!obContext.reviewRequired};
 if(leaveContext?.approved===true)
  return {...base,kind:'LEAVE_REMARK',session:leaveContext.session,reviewRequired:true};
 return {...base,kind:'REVIEW_REQUIRED',reason:autoDtr?.reason||'CLASSIFICATION_UNAVAILABLE',reviewRequired:true};
}
async function loadLeaveGateContext(client,{schoolId,staffUserId,schoolDate,occurredAt}){
 // Only a current, officially recorded leave covering the exact observed
 // moment may produce a leave remark. Pending and legacy leave flags cannot.
 const r=await client.query(`SELECT COALESCE(leave_session,'FULL') AS session
 FROM staff_form48_approved_leaves
 WHERE school_id=$1 AND staff_user_id=$2 AND revoked_at IS NULL
 AND start_date<=$3::date AND end_date>=$3::date
 AND ($4::timestamptz AT TIME ZONE 'Asia/Manila')::date=$3::date
 AND (COALESCE(leave_session,'FULL')='FULL' OR
   (leave_session IN ('AM','PM') AND session_start IS NOT NULL AND session_end IS NOT NULL
   AND ($4::timestamptz AT TIME ZONE 'Asia/Manila')::time>=session_start
   AND ($4::timestamptz AT TIME ZONE 'Asia/Manila')::time<session_end))
 LIMIT 2`,[schoolId,staffUserId,schoolDate,occurredAt]);
 return r.rows.length===1?{approved:true,session:r.rows[0].session}:null;
}
async function saveGateClassification(client,{schoolId,actorUserId,gateEventId,classification}){
 await client.query(`INSERT INTO staff_attendance_audit
 (school_id,actor_user_id,action,target_type,target_id,details)
 VALUES($1,$2,'GATE_RECORD_CLASSIFIED','STAFF_ATTENDANCE_EVENT',$3,$4::jsonb)`,
 [schoolId,actorUserId,gateEventId,JSON.stringify(classification)]);
 if(classification.reviewRequired && classification.kind==='REVIEW_REQUIRED' && classification.reason!=='PERSONNEL_SUSPENSION')
  await require('./gate-exceptions').initialAlert(client,schoolId,gateEventId);
}
async function loadSavedGateClassification(client,{schoolId,gateEventId}){
 const r=await client.query(`SELECT details FROM staff_attendance_audit
 WHERE school_id=$1 AND target_id=$2 AND target_type='STAFF_ATTENDANCE_EVENT'
 AND action='GATE_RECORD_CLASSIFIED' ORDER BY created_at DESC LIMIT 1`,[schoolId,gateEventId]);
 return r.rows[0]?.details||null;
}
module.exports={classifyGateRecord,loadLeaveGateContext,saveGateClassification,loadSavedGateClassification};
