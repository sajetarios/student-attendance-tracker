'use strict';
const {dateOk,positiveDays,dateSpan}=require('./staff-leave-policy');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function parseRevision(body){
 const x=body||{},decision=String(x.decision||''),reference=String(x.approvalReference||'').trim(),reason=String(x.reason||'').trim(),documentId=String(x.documentId||''),approvedOn=String(x.approvedOn||''),approverName=String(x.approverName||'').trim(),approverPosition=String(x.approverPosition||'').trim();
 if(!['CANCEL','SHORTEN'].includes(decision)||!UUID.test(documentId)||!Number.isInteger(x.revision)||x.revision<1||
  reference.length<3||reference.length>120||reason.length<3||reason.length>1000||!dateOk(approvedOn)||
  approverName.length<3||approverName.length>120||approverPosition.length<3||approverPosition.length>120||x.evidenceVerified!==true)return null;
 const endDate=decision==='SHORTEN'?String(x.endDate||''):null,days=decision==='SHORTEN'?positiveDays(x.certifiedWorkingDays):0;
 if(decision==='SHORTEN'&&(!dateOk(endDate)||!days))return null;
 return {decision,reference,reason,documentId,revision:x.revision,approvedOn,approverName,approverPosition,endDate,days};
}
const milli=n=>Math.round(Number(n)*1000);
function planRevision(row,input,_ledger=[]){
 if(row.status!=='APPROVED'||row.revision!==input.revision)return null;
 const oldDays=positiveDays(row.certified_working_days),account=row.credit_account||'NONE';
 if(!oldDays||!['VSC','VL','SL','NONE'].includes(account))return null;
 if(input.decision==='SHORTEN'&&((row.leave_session||'FULL')!=='FULL'||input.endDate<row.start_date||input.endDate>=row.end_date||input.days>oldDays||input.days>dateSpan(row.start_date,input.endDate)))return null;
 if(milli(oldDays)-milli(input.days)<0)return null;
 // Attendigo documents leave dates/duration for HR reference only;
 // leave credit balances and restorations are managed exclusively by HR.
 return {newDays:input.days,restoredDays:0,account};
}
module.exports={parseRevision,planRevision};
