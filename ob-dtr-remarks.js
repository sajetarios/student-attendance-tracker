'use strict';
const ZONE='Asia/Manila';
const dateFmt=new Intl.DateTimeFormat('en-CA',{timeZone:ZONE,year:'numeric',month:'2-digit',day:'2-digit'});
const timeFmt=new Intl.DateTimeFormat('en-GB',{timeZone:ZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function dateInManila(value){const d=new Date(value);if(!Number.isFinite(d.getTime()))return null;const p=Object.fromEntries(dateFmt.formatToParts(d).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
function localTime(value){const d=new Date(value);return Number.isFinite(d.getTime())?timeFmt.format(d):null;}
function lateBy(endAt,gateAt){
 const endMs=typeof endAt==='number'?endAt:Date.parse(endAt);
 const minutes=Math.floor((Date.parse(gateAt)-endMs)/60000);
 if(!Number.isFinite(minutes)||minutes<0)return null;
 const hours=Math.floor(minutes/60),mins=minutes%60;
 return hours?hours+'h '+String(mins).padStart(2,'0')+'m':minutes+'m';
}
// A missing-return exit override must not replace a possible OB return.
 // Unknown authorization data or overlapping approved requests fail closed for
 // the override, but do not prevent the ordinary verified return.
function effectiveObEndAt(o){
 if(o?.completionStatus==='VERIFIED'){
  const orig=Date.parse(o.endsAt),ext=Date.parse(o.coverageEndsAt||o.completionAt||'');
  if(Number.isFinite(ext)&&(!Number.isFinite(orig)||ext>orig))return o.coverageEndsAt||o.completionAt;
 }
 return o?.endsAt;
}
function canConfirmMissingReturnExit(history,approvedOb){
 if(!Array.isArray(history)||history.length!==2||
    history[0]?.eventType!=='TIME_IN'||history[1]?.eventType!=='TIME_OUT'||
    !Array.isArray(approvedOb))return false;
 const at=Date.parse(history[1].occurredAt);
 if(!Number.isFinite(at))return false;
 return !approvedOb.some(o=>{
  if(o.status!=null&&o.status!=='APPROVED')return false;
  const start=Date.parse(o.startsAt),end=Date.parse(effectiveObEndAt(o));
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return true;
  return at>=start-15*60000&&at<end;
 });
}
// Pair only observed departures with their immediate observed re-entry. A gate
// arrival alone is not proof of a completed OB trip. One pair belongs to one
// request; ambiguous intervals or competing early departures remain unpaired.
function pairObGateMovements(approvedOb=[],physicalGate=[]){
 const requests=approvedOb.filter(o=>o.status==null||o.status==='APPROVED').map(o=>{
  const effectiveEnd=effectiveObEndAt(o);
  return {ob:o,effectiveEnd,start:Date.parse(o.startsAt),end:Date.parse(effectiveEnd)};
 }).filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.start<x.end);
 const events=physicalGate.filter(g=>['TIME_IN','TIME_OUT'].includes(g.eventType)&&
  Number.isFinite(Date.parse(g.occurredAt))&&g.schoolDate===dateInManila(g.occurredAt))
  .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
 const byRequest=new Map();
 let previousTrip=null;
 for(let i=0;i<events.length;i++){
  const exit=events[i];
  if(exit.eventType!=='TIME_OUT'){previousTrip=null;continue;}
  const previous=events[i-1];
  if(previous?.eventType==='TIME_OUT'&&previous.schoolDate===exit.schoolDate){
   // Consecutive exits cannot establish two OB trips without a verified return.
   // Keep the raw scan as an anomaly, never infer that it was actually an entry.
   if(previousTrip)(previousTrip.unmatchedExits??=[]).push(exit.occurredAt);
   continue;
  }
  previousTrip=null;
  const at=Date.parse(exit.occurredAt);
  const exact=requests.filter(x=>x.start<=at&&at<x.end);
  const options=exact.length?exact:requests.filter(x=>at<x.start&&x.start-at<=15*60000);
  if(options.length!==1)continue;
  const request=options[0];
  const next=events[i+1];
  // Do not call a next-day ordinary arrival an OB return for a same-day trip.
  const returnEvent=next?.eventType==='TIME_IN'&&Date.parse(next.occurredAt)>at&&
   dateInManila(next.occurredAt)<=dateInManila(request.effectiveEnd)&&
   // A later calendar day's arrival after OB ended cannot establish its return.
   (dateInManila(next.occurredAt)===dateInManila(exit.occurredAt)||Date.parse(next.occurredAt)<=request.end)?next:null;
  const entry={exit:exit.occurredAt,return:returnEvent?.occurredAt||null,
   earlyExit:at<request.start,lateReturn:!!returnEvent&&Date.parse(returnEvent.occurredAt)>request.end};
  if(!byRequest.has(request.ob.requestId))byRequest.set(request.ob.requestId,[]);
  byRequest.get(request.ob.requestId).push(entry);
  previousTrip=entry;
 }
 return byRequest;
}
function buildObDtrRemarks(date,approvedOb=[],physicalGate=[],now=Date.now()){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return [];
 const dayStart=Date.parse(date+'T00:00:00+08:00'),dayEnd=dayStart+86400000;
 if(!Number.isFinite(dayStart))return [];
 const paired=pairObGateMovements(approvedOb,physicalGate);
 return approvedOb.filter(ob=>{
  if(ob.status&&ob.status!=='APPROVED')return false;
  const start=Date.parse(ob.startsAt),end=Date.parse(effectiveObEndAt(ob));
  return Number.isFinite(start)&&Number.isFinite(end)&&start<dayEnd&&end>dayStart;
 }).map(ob=>{
  const effectiveEnd=effectiveObEndAt(ob);
  const start=Date.parse(ob.startsAt),end=Date.parse(effectiveEnd);
  const startDate=dateInManila(ob.startsAt),endDate=dateInManila(effectiveEnd);
  const sameDay=startDate===date&&endDate===date;
  const isFinalDay=endDate===date;
  // A later gate arrival is a verified movement, not proof of OB completion.
  const trips=(paired.get(ob.requestId)||[]).filter(t=>dateInManila(t.exit)===date||
   (t.return&&dateInManila(t.return)===date));
  // A matched in-window return is meaningful; a later unrelated gate entry is not.
  const matched=trips.find(t=>t.return&&dateInManila(t.return)===date);
  const returnEvent=matched?{occurredAt:matched.return}:null;
  // A next-date arrival is independent attendance, not a historical logout.
  // Require a verified departure near the authorized start and no later
  // arrival through the OB end date before suggesting a completion review.
  const sameDayEvents=physicalGate.filter(g=>g.schoolDate===date&&dateInManila(g.occurredAt)===date)
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
  const departure=sameDayEvents[sameDayEvents.length-1];
  const startDayEvents=sameDay?sameDayEvents:physicalGate.filter(g=>g.schoolDate===startDate&&dateInManila(g.occurredAt)===startDate)
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
  const startDeparture=startDayEvents[startDayEvents.length-1];
  const hasLaterArrivalBeforeEnd=!sameDay&&physicalGate.some(g=>g.eventType==='TIME_IN'&&Date.parse(g.occurredAt)>start&&Date.parse(g.occurredAt)<=dayEnd);
  const hasUnreturnedDeparture=(sameDay&&departure?.eventType==='TIME_OUT'&&
    Math.abs(Date.parse(departure.occurredAt)-start)<=15*60000&&Number(now)>=dayEnd) ||
    (!sameDay&&isFinalDay&&startDeparture?.eventType==='TIME_OUT'&&
    Math.abs(Date.parse(startDeparture.occurredAt)-start)<=15*60000&&!hasLaterArrivalBeforeEnd&&Number(now)>=dayEnd);
  const nextDate=dateInManila(dayEnd);
  const nextEvents=physicalGate.filter(g=>g.schoolDate===nextDate&&dateInManila(g.occurredAt)===nextDate)
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
  const nextArrival=hasUnreturnedDeparture&&nextEvents[0]?.eventType==='TIME_IN'?nextEvents[0]:null;
  const noReturnReview=!returnEvent&&(hasUnreturnedDeparture||trips.some(t=>!t.return&&Number(now)>=dayEnd));
  const completionVerified=ob.completionStatus==='VERIFIED'&&Number.isFinite(Date.parse(ob.completionAt));
  const completionText=completionVerified?' · Verified OB completion '+dateInManila(ob.completionAt)+' '+localTime(ob.completionAt):'';
  const evidenceText=trips.map(t=>{
   const out=dateInManila(t.exit)===date?' · OB exit '+localTime(t.exit):'';
   const back=t.return&&dateInManila(t.return)===date?' · OB return '+localTime(t.return):'';
   return out+back;
  }).join('');
  const unmatchedExits=trips.flatMap(t=>t.unmatchedExits||[]).filter(at=>dateInManila(at)===date);
  const early=trips.some(t=>t.earlyExit&&dateInManila(t.exit)===date);
  const late=trips.find(t=>t.lateReturn&&dateInManila(t.return)===date);
  const pairedExit=trips.find(t=>dateInManila(t.exit)===date);
  return {
   type:'APPROVED_OB',requestId:ob.requestId,
   approvedStart:ob.startsAt,approvedEnd:ob.endsAt,
   purpose:ob.purpose,destination:ob.destination,
   remark:(sameDay?`Approved OB ${localTime(ob.startsAt)}–${localTime(ob.endsAt)}`:'Approved OB (spans reporting date)')+completionText+evidenceText,
   ...(trips.length?{gateMovements:trips}:{}),
   ...(pairedExit?{actualGateExit:pairedExit.exit}:{}),
   ...(matched?{actualGateReturn:matched.return}:{}),
   ...(completionVerified?{completionAt:ob.completionAt,completionStatus:'VERIFIED'}:{}),
   ...(unmatchedExits.length?{exception:'OB_GATE_SEQUENCE_REVIEW',exceptionRemark:'Additional exit '+unmatchedExits.map(localTime).join(', ')+' without an intervening verified return. Request an authorized gate correction; original scans are retained.'}:completionVerified?{}:ob.completionStatus?{completionStatus:ob.completionStatus,exception:'OB_COMPLETION_REVIEW',exceptionRemark:'OB completion '+String(ob.completionStatus).replaceAll('_',' ').toLowerCase()+'; reported completion is not an official DTR punch.'}:early?{exception:'EARLY_OB_DEPARTURE_REVIEW',
     exceptionRemark:'Verified gate departure before authorized OB start; review the uncovered interval.'}:late?{
     exception:'RETURN_AFTER_APPROVED_END_REVIEW',
     exceptionRemark:'Gate re-entry '+localTime(late.return)+' ('+lateBy(end,late.return)+' after OB end).'
   }:noReturnReview?{
     exception:'OB_NO_SAME_DAY_RETURN_REVIEW',
     exceptionRemark:nextArrival?`No same-day gate return. ${nextDate} ${localTime(nextArrival.occurredAt)} is a separate gate entry; verify OB completion for ${date}.`:'No same-day gate return recorded; verify OB completion. Do not infer a PM Out.',
     ...(nextArrival?{nextDayGateEntry:nextArrival.occurredAt}:{})
   }:{})
  };
 });
}
// Determine a unique OB context for the proposed or just-recorded physical scan.
function describeObGateMovement(approvedOb=[],history=[],movement){
 if(!movement||!['TIME_IN','TIME_OUT'].includes(movement.eventType))return null;
 const at=Date.parse(movement.occurredAt),schoolDate=movement.schoolDate||dateInManila(movement.occurredAt);
 if(!Number.isFinite(at)||!schoolDate)return null;
 const rows=history.map(g=>({...g,schoolDate:g.schoolDate||dateInManila(g.occurredAt)}));
 const current={...movement,schoolDate};
 const paired=pairObGateMovements(approvedOb,[...rows,current]);
 const matches=[];
 for(const [requestId,trips] of paired){
  for(const t of trips){
   if((current.eventType==='TIME_OUT'&&Date.parse(t.exit)===at)||(current.eventType==='TIME_IN'&&t.return&&Date.parse(t.return)===at)){
    matches.push({requestId,movement:current.eventType==='TIME_OUT'?'OB_EXIT':'OB_RETURN',
     reviewRequired:!!(t.earlyExit||t.lateReturn),earlyExit:t.earlyExit,lateReturn:t.lateReturn});
   }
  }
 }
 return matches.length===1?matches[0]:null;
}
async function loadObGateContext(client,{schoolId,staffUserId,schoolDate,history,movement}){
 const result=await client.query(`SELECT request_id AS "requestId",starts_at AS "startsAt",
   CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END AS "endsAt",status
  FROM staff_official_business_requests WHERE school_id=$1 AND staff_user_id=$2 AND status='APPROVED'
   AND starts_at < (($3::date + INTERVAL '1 day') AT TIME ZONE 'Asia/Manila')
   AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END) > ($3::date::timestamp AT TIME ZONE 'Asia/Manila')`,[schoolId,staffUserId,schoolDate]);
 return describeObGateMovement(result.rows,history,{...movement,schoolDate});
}
// Gatekeeper-only, read-only context for the compact identity dialog.
 // Keep display separate from attendance writes; a schedule alone never proves a departure.
async function loadGateObDisplay(client,{schoolId,staffUserId,schoolDate,history,movement}){
 const result=await client.query(`SELECT request_id AS "requestId",starts_at AS "startsAt",
   CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END AS "endsAt",status,purpose,destination
  FROM staff_official_business_requests WHERE school_id=$1 AND staff_user_id=$2 AND status='APPROVED'
   AND starts_at < (($3::date + INTERVAL '1 day') AT TIME ZONE 'Asia/Manila')
   AND (CASE WHEN completion_status='VERIFIED' THEN GREATEST(ends_at,completion_at) ELSE ends_at END) > ($3::date::timestamp AT TIME ZONE 'Asia/Manila')
  ORDER BY starts_at,request_id`,[schoolId,staffUserId,schoolDate]);
 const requests=result.rows.filter(o=>o.status==='APPROVED');
 const context=describeObGateMovement(requests,history,{...movement,schoolDate});
 const at=Date.parse(movement.occurredAt);
 // A return context requires the verified departure/return pairing, not merely an approved schedule.
 const display=requests.map(o=>({
   requestId:o.requestId,startsAt:o.startsAt,endsAt:o.endsAt,purpose:o.purpose,destination:o.destination,
   status:'APPROVED',
   movement:context?.requestId===o.requestId?context.movement:null,
   reviewRequired:context?.requestId===o.requestId&&context.reviewRequired===true,
   lateReturn:context?.requestId===o.requestId&&context.lateReturn===true
 }));
 const rank=o=>o.movement?0:Date.parse(o.startsAt)<=at&&at<Date.parse(o.endsAt)?1:at<Date.parse(o.startsAt)?2:3;
 display.sort((a,b)=>rank(a)-rank(b)||Date.parse(a.startsAt)-Date.parse(b.startsAt));
 return {context,requests:display};
}
module.exports={buildObDtrRemarks,pairObGateMovements,describeObGateMovement,loadObGateContext,loadGateObDisplay,canConfirmMissingReturnExit};
