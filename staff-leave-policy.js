'use strict';
// Deliberately independent of gate/OB/DTR slot interpretation.
const TYPES=Object.freeze(['VACATION','SICK','MATERNITY','PATERNITY','SPECIAL_PRIVILEGE','WELLNESS','VSC','OTHER']);
const ACCOUNTS=Object.freeze(['NONE','VSC','VL','SL']);
// Both Special Privilege Leave and 2026 Wellness Leave are non-commutable.
const NON_COMMUTABLE=Object.freeze(['SPECIAL_PRIVILEGE','WELLNESS']);
const DAYS=/^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/;
function dateOk(s){if(typeof s!=='string'||!DAYS.test(s))return false;const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;}
function dateSpan(from,to){if(!dateOk(from)||!dateOk(to))return null;const days=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);return days>=0&&days<=366?days+1:null;}
function parseRequest(body){
 const x=body||{},leaveType=String(x.leaveType||'').toUpperCase(),
  account=String(x.creditAccount||'NONE').toUpperCase(),
  startDate=String(x.startDate||''),endDate=String(x.endDate||''),
  reason=String(x.reason||'').trim(),details=String(x.details||'').trim(),
  commutation=x.commutation==='REQUESTED'?'REQUESTED':'NOT_REQUESTED',
  leaveSession=String(x.leaveSession||'FULL').toUpperCase();
 if(!TYPES.includes(leaveType)||!ACCOUNTS.includes(account)||!dateSpan(startDate,endDate)
  ||reason.length<3||reason.length>1000||details.length>1500)return null;
 if(!['FULL','AM','PM'].includes(leaveSession)||
  (leaveSession!=='FULL'&&(startDate!==endDate||!['SICK','VACATION','VSC'].includes(leaveType))))return null;
 if(leaveType==='VSC'&&account!=='VSC')return null;
 if(['MATERNITY','PATERNITY',...NON_COMMUTABLE].includes(leaveType)&&account!=='NONE')return null;
 if(NON_COMMUTABLE.includes(leaveType)&&commutation!=='NOT_REQUESTED')return null;
 return {leaveType,creditAccount:account,startDate,endDate,reason,details,commutation,leaveSession};
}
function positiveDays(n){const x=Number(n);return Number.isFinite(x)&&x>0&&x<=366&&Math.abs(x*1000-Math.round(x*1000))<1e-7?x:null;}
function canView(role,actorId,actorDepartment,request){
 return actorId===request.staff_user_id||role==='SCHOOL_ADMIN'||
  (role==='PRINCIPAL'&&request.requester_role!=='PRINCIPAL'&&['PENDING_ADMIN','PENDING_EXTERNAL','APPROVED','REJECTED','CANCELLED'].includes(request.status))||
  (role==='DEPARTMENT_HEAD'&&actorDepartment&&Boolean(actorDepartment)&&actorDepartment===request.department_id);
}
function nextStatus(role,hasActiveHead){
 if(role==='TEACHER')return 'PENDING_HEAD';
 return ['SCHOOL_ADMIN','PRINCIPAL'].includes(role)?'PENDING_EXTERNAL':
  role==='DEPARTMENT_HEAD'?'PENDING_ADMIN':hasActiveHead?'PENDING_HEAD':'PENDING_ADMIN';
}
function allowReviewer(role,actorId,actorDepartment,request,action){
 if(actorId===request.staff_user_id)return false;
 const pendingFinal=['PENDING_ADMIN','PENDING_EXTERNAL'].includes(request.status);
 const needsRecommendation=request.requester_role==='TEACHER'&&!(request.head_user_id&&request.head_decided_at);
 if(action==='HEAD')return role==='DEPARTMENT_HEAD'&&(request.status==='PENDING_HEAD'||(pendingFinal&&needsRecommendation))
  &&Boolean(actorDepartment)&&actorDepartment===request.department_id;
 if(action==='REVISION')return request.status==='APPROVED'&&
  (request.requester_role==='PRINCIPAL'?role==='SCHOOL_ADMIN':role==='PRINCIPAL');
 if(action==='ADMIN')return false; // Staff leave moves directly from department recommendation to Principal.
 if(action==='EXTERNAL'){
  if(request.requester_role==='PRINCIPAL')return role==='SCHOOL_ADMIN'&&request.status==='PENDING_EXTERNAL';
  return role==='PRINCIPAL'&&pendingFinal&&!needsRecommendation;
 }
 return false;
}
module.exports={TYPES,ACCOUNTS,NON_COMMUTABLE,dateOk,dateSpan,parseRequest,positiveDays,canView,nextStatus,allowReviewer};
