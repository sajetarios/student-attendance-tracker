'use strict';
const {allowReviewer}=require('./staff-leave-policy');
const FILTERS=Object.freeze(['ACTION','ALL','PENDING','RECOMMENDATION','SCHOOL_REVIEW','EXTERNAL','APPROVED','DISAPPROVED','DECLINED','CANCELLED','CLOSED_DECLINED']);
const STATUS_LABELS=Object.freeze({
 PENDING_HEAD:'Awaiting Department Head Recommendation',
 PENDING_ADMIN:'Awaiting Principal Approval',
 PENDING_EXTERNAL:'Awaiting Official Approval',
 APPROVED:'Approved',
 REJECTED:'Disapproved',
 DECLINED_HEAD:'Declined by Department Head',
 CANCELLED:'Cancelled'
});
// Old pending-final records may still lack the mandatory teacher recommendation.
function statusLabelFor(row){
 const status=row.status;
 if(row.requester_role==='TEACHER'&&['PENDING_ADMIN','PENDING_EXTERNAL'].includes(status)&&!(row.head_user_id&&row.head_decided_at))
  return STATUS_LABELS.PENDING_HEAD;
 if(status==='PENDING_EXTERNAL'&&row.requester_role!=='PRINCIPAL')return STATUS_LABELS.PENDING_ADMIN;
 return STATUS_LABELS[status]||'Under review';
}
function canUseInbox(role){return ['PRINCIPAL','SCHOOL_ADMIN','DEPARTMENT_HEAD'].includes(role);}
function scopeFor(auth){
 const args=[auth.schoolId];
 if(auth.role==='PRINCIPAL')return {where:"r.school_id=$1 AND u.role<>'PRINCIPAL' AND r.status IN ('PENDING_ADMIN','PENDING_EXTERNAL','APPROVED','REJECTED','CANCELLED')",args};
 if(auth.role==='DEPARTMENT_HEAD'){
  args.push(auth.departmentId||null);
  return {where:"r.school_id=$1 AND r.department_id=$2",args};
 }
 if(auth.role==='SCHOOL_ADMIN')return {where:'r.school_id=$1',args};
 throw Error('Leave approval inbox is only available to authorized reviewers.');
}
function actionExpression(auth,args){
 args.push(auth.userId);
 const actorIndex=args.length;
 const missingRecommendation="u.role='TEACHER' AND (r.head_user_id IS NULL OR r.head_decided_at IS NULL)";
 if(auth.role==='PRINCIPAL')
  return "r.staff_user_id<>$"+actorIndex+" AND r.status IN ('PENDING_ADMIN','PENDING_EXTERNAL') AND NOT ("+missingRecommendation+")";
 if(auth.role==='SCHOOL_ADMIN')return "r.staff_user_id<>$"+actorIndex+" AND u.role='PRINCIPAL' AND r.status='PENDING_EXTERNAL'";
 args.push(auth.departmentId||null);
 const deptIndex=args.length;
 return "r.staff_user_id<>$"+actorIndex+
  " AND (r.status='PENDING_HEAD' OR (r.status IN ('PENDING_ADMIN','PENDING_EXTERNAL') AND "+missingRecommendation+")) AND r.department_id=$"+deptIndex;
}
function publicInboxRecord(r,auth){
 const own=String(r.staff_user_id)===String(auth.userId);
 const actions={
  recommend:allowReviewer(auth.role,auth.userId,auth.departmentId,r,'HEAD'),
  schoolReview:allowReviewer(auth.role,auth.userId,auth.departmentId,r,'ADMIN'),
  recordOfficialDecision:allowReviewer(auth.role,auth.userId,auth.departmentId,r,'EXTERNAL'),
  revise:allowReviewer(auth.role,auth.userId,auth.departmentId,r,'REVISION')
 };
 return {
  requestId:r.request_id,
  staffUserId:r.staff_user_id,
  staffName:r.staff_name,
  departmentName:r.department_name||'',
  staffRole:r.requester_role,staffPosition:r.staff_position,calendarDays:r.calendar_days,
   coverageApplicable:r.coverage_applicable!==false,
  ...(auth.role==='PRINCIPAL'||own?{reason:r.reason,details:r.details}:{}),
  routingIssue:r.routing_issue,headName:r.head_name,headPosition:r.head_position,headRecommendation:r.head_decision,
  headNote:r.head_note,officialName:r.external_approver,decisionTimestamp:r.verified_at,
  startDate:r.start_date,
  endDate:r.end_date,leaveSession:r.leave_session||'FULL',revision:r.revision,certifiedWorkingDays:r.certified_working_days,
  leaveType:own||['SCHOOL_ADMIN','PRINCIPAL'].includes(auth.role)?r.leave_type:null,
  creditAccount:own||auth.role==='SCHOOL_ADMIN'?r.credit_account:null,
  status:r.status,
  statusLabel:statusLabelFor(r),
  submittedAt:r.submitted_at,
  headReviewedAt:r.head_decided_at||null,
  schoolReviewedAt:r.admin_reviewed_at||null,
  officialDecisionAt:r.external_approved_on||null,
  officialReference:own||['SCHOOL_ADMIN','PRINCIPAL'].includes(auth.role)?r.external_reference||null:null,
  disapprovalReason:(own||['SCHOOL_ADMIN','PRINCIPAL'].includes(auth.role))&&r.status==='REJECTED'&&!r.external_reference?r.admin_note||'':'',
  own,actions
 };
}
const statusMessage=status=>({
 PENDING_HEAD:'Submitted for department recommendation.',
 PENDING_ADMIN:'Forwarded to the principal for a leave decision.',
 PENDING_EXTERNAL:'Awaiting the authorized official decision; not yet approved.',
 APPROVED:'Official approval was verified and entered into the leave record.',
 REJECTED:'An official disapproval was recorded.',
 DECLINED_HEAD:'Your request was not endorsed by the Department Head and will not proceed to the Principal. This is not an official leave disapproval.',
 CANCELLED:'The application was cancelled.'
}[status]||'Your leave application was updated.');
/**
 * Notification entries share the same DB transaction as the leave transition.
 * Notifications contain no illness, medical reason, leave subtype, salary, or attachment data.
 * They do not give the named recipient approval authority.
 */
async function notifyLeaveTransition(client,{schoolId,requestId,staffUserId,departmentId,requesterRole,status,decisionReasonAvailable=false}){
 if(!STATUS_LABELS[status])return;
 const baseKey='leave:'+requestId+':'+status;
 const url=requesterRole==='PRINCIPAL'?'/principal.html':'/portal.html#leaveManagement';
 const title=status==='PENDING_HEAD'?'Leave request submitted':
  status==='PENDING_ADMIN'?'Leave request awaiting Principal decision':
  status==='PENDING_EXTERNAL'?'Leave request awaiting official decision':
  status==='APPROVED'?'Leave request approved':
  status==='REJECTED'?'Leave request disapproved':
  status==='DECLINED_HEAD'?'Leave request not endorsed by department':'Leave request updated';
 await client.query(
  "SELECT attendigo_notify($1,'SCHOOL_USER',$2,$3,'REQUEST',$4,$5,'Leave',$6,$7,$8,TRUE)",
  [schoolId,staffUserId,baseKey+':requester',title,decisionReasonAvailable&&status==='REJECTED'?'Your leave request was disapproved. Open your application to view the reason.':statusMessage(status),requestId,status,url]
 );
 if(!status.startsWith('PENDING_'))return;
 let filter;
 if(status==='PENDING_HEAD'){
  filter="u.role='DEPARTMENT_HEAD' AND u.department_id=$9";
 }else{
  filter=requesterRole==='PRINCIPAL'?"u.role='SCHOOL_ADMIN'":"u.role='PRINCIPAL'";
 }
 const reviewerUrl=status!=='PENDING_HEAD'&&requesterRole!=='PRINCIPAL'
  ?'/principal.html#leaveApprovals':'/portal.html#leaveManagement';
 const reviewTitle=status==='PENDING_HEAD'?'Leave recommendation requested':
  status==='PENDING_ADMIN'?'Principal leave decision requested':
  'Official leave decision requires documentation';
 await client.query(
  "SELECT attendigo_notify($1,'SCHOOL_USER',u.user_id,$2,'APPROVAL',$3,$4,'Leave',$5,$6,$7,TRUE) "+
  "FROM school_users u WHERE u.school_id=$1 AND u.active=TRUE AND u.user_id<>$8 AND "+filter,
  status==='PENDING_HEAD'
   ?[schoolId,baseKey+':reviewer',reviewTitle,'A school leave application needs review in your authorized scope.',requestId,status,reviewerUrl,staffUserId,departmentId]
   :[schoolId,baseKey+':reviewer',reviewTitle,'A school leave application needs review in your authorized scope.',requestId,status,reviewerUrl,staffUserId]
 );
}
module.exports={FILTERS,STATUS_LABELS,statusLabelFor,canUseInbox,scopeFor,actionExpression,publicInboxRecord,notifyLeaveTransition};
