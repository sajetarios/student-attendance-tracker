'use strict';
// School-scoped, read-only exception triage. No new punches, absence flags or OB approvals.
const {effectiveStaffSchedule,evaluateGateSchedule}=require('./staff-attendance-schedule');
const {reconcileGateDay}=require('./gate-dtr-reconciliation');
const slots=new Set(['AM_IN','AM_OUT','PM_IN','PM_OUT']);
const needsHumanReview=new Set([
 'GATE_HISTORY_AMBIGUOUS','OB_INTERVAL_AMBIGUOUS','OB_RETURN_AFTER_APPROVED_END_REVIEW',
 'POST_OB_RETURN_MOVEMENT_REVIEW','DUPLICATE_SLOT_CANDIDATES',
 'AMBIGUOUS_SCHEDULE_SLOT','OUTSIDE_SCHEDULE_WINDOW',
 'CALENDAR_EXCEPTION_REQUIRES_REVIEW','CONFLICTING_DTR_MEMORANDA'
]);
function buildSmartOverview({date,staff=[],schedules=[],defaults=null,gate=[],dtr=[],ob=[],calendarExceptions=[],memoranda=[],offline=[],documentedExceptions=[]}={}){
 const weekday=new Date(date+'T12:00:00Z').getUTCDay();
 const scheduleMap=new Map(schedules.map(x=>[String(x.staffUserId),x]));
 const collect=rows=>{
  const map=new Map();for(const r of rows){
   const id=String(r.staffUserId);if(!map.has(id))map.set(id,[]);
   map.get(id).push(r);
  }return map;
 };
 const observations=collect(offline);
 const gates=collect(gate),dtrs=collect(dtr),obs=collect(ob),documented=collect(documentedExceptions);
 let verifiedGateEvents=0,scannedStaff=0,officialDtrStaff=0;
 const items=[];const health={review:0,pending:0,info:0};
 const scheduleNotSet=new Set();
 for(const person of staff){
  const id=String(person.userId),gateRows=gates.get(id)||[],dtrRows=dtrs.get(id)||[],obRows=obs.get(id)||[];
  const pendingOffline=observations.get(id)||[];
  if(!gateRows.length&&!dtrRows.length&&!obRows.length&&!pendingOffline.length)continue;
  verifiedGateEvents+=gateRows.length;
  if(gateRows.length)scannedStaff++;
  const verified=Object.fromEntries(dtrRows.filter(x=>slots.has(x.slot)).map(x=>[x.slot,x.time]));
  const count=Object.keys(verified).length;
  if(count)officialDtrStaff++;
  const effective=effectiveStaffSchedule(scheduleMap.get(id)||null,defaults);
  const schedule=effective.schedule;
  // Exclude only the exact audited historical direction error from fresh gate
  // matching; keep the raw scan in counts and leave other evidence under review.
  const [first,lunch,last]=gateRows;
  const reviewedExit=!obRows.length&&gateRows.length===3&&first.eventType==='TIME_IN'&&
   lunch.eventType==='TIME_OUT'&&last.eventType==='TIME_IN'&&last.reviewedActualExit===true&&
   first.time===verified.AM_IN&&lunch.time===verified.AM_OUT&&last.time===verified.PM_OUT;
  const matchingGateRows=(reviewedExit?gateRows.slice(0,2):gateRows).filter(x=>!x.reviewClosed);
  const openReviews=gateRows.filter(x=>x.reviewId).map(x=>({id:x.reviewId,time:x.time}));
  let result={review:[],suggestions:{},safeToApply:false};
  const policy=evaluateGateSchedule(schedule,weekday,calendarExceptions,memoranda);
  if(policy.reason){
   result.review=[policy.reason==='CALENDAR_EXCEPTION'?'CALENDAR_EXCEPTION_REQUIRES_REVIEW':policy.reason];
   if(!schedule)scheduleNotSet.add(id);
  }
  // Crossing midnight is valid authorization coverage, not an attendance error.
  // Reconcile the clipped interval normally; malformed intervals and genuine
  // conflicting scans still require review. Never create or approve a punch here.
  else result=reconcileGateDay({movements:matchingGateRows.map(x=>({eventType:x.eventType,time:x.time,confirmedMissingReturnExit:x.confirmedMissingReturnExit})),
   existingSlots:verified,hours:policy.hours,
   approvedOb:obRows.map(x=>({start:x.start,end:x.end}))});
  const reasons=(result.review||[]).filter(reason=>reason!=='SLOT_ALREADY_VERIFIED');
  const documentedSlots=new Set((documented.get(id)||[]).filter(r=>slots.has(r.slot)&&r.time).map(r=>r.slot));
  const unresolvedSlots=[...slots].filter(slot=>!verified[slot]&&!documentedSlots.has(slot)&&(!person.waivedFrom||policy.hours?.[slot]<person.waivedFrom||person.resumption&&policy.hours?.[slot]>=person.resumption));
  // An off-day scan does not prove a missed attendance duty or warrant an
  // automatic DTR entry. It remains visible for authorized special-duty review.
  let status='ok',message='Verified attendance evidence is available.';
  if(reasons.includes('SCHEDULE_UNAVAILABLE')){
   status='info';message='Working hours are not set. Set school hours once to enable matching.';
  }else if(reasons.includes('NOT_SCHEDULED_WORKDAY')){
   status='info';message='Gate activity on a day outside this employee’s regular work schedule.';
  }else if(reasons.some(x=>needsHumanReview.has(x))){
   status='review';message='Unusual or conflicting gate / OB movements need checking.';
  }else if(gateRows.length&&unresolvedSlots.length){
   status='pending';message='Some official DTR slots still need verification: '+unresolvedSlots.map(x=>x.replace('_',' ')).join(', ')+'.';
  }else if(obRows.length){
   status='info';message='Approved OB is recorded. Follow up on completion separately when required.';
  }else if(documentedSlots.size&&count<4){
   status='info';message='Missing scan reviewed and documented; official DTR stays blank for the documented slot under school policy.';
  }
  if(openReviews.length){
   status='review';message='A gate scan needs a decision. Review the original movement and any explanation.';
  }else if(gateRows.length&&!matchingGateRows.length&&!obRows.length&&gateRows.every(x=>x.reviewClosed)){
   status='info';message='Gate review completed. Check official DTR entries separately.';
  }
  if(pendingOffline.length){
   status='review';
   message='Offline attendance is awaiting verification. Compare the original capture with the logbook.';
  }
  if(status==='ok')continue;
  health[status]++;
  items.push({staffUserId:id,name:String(person.displayName||'Staff member'),role:person.role,
   status,message,gateCount:gateRows.length,dtrCount:count,documentedCount:[...documentedSlots].filter(slot=>!verified[slot]).length,approvedObCount:obRows.length,
   openReviews,review:reasons,offlineObservations:pendingOffline,
   crossDayObIntervals:obRows.filter(x=>x.crossDay).map(x=>({startLocal:x.startLocal,endLocal:x.endLocal,start:x.start,end:x.end,completionStatus:x.completionStatus||null})),
   obFollowUp:obRows.filter(x=>x.crossDay||['PENDING_HEAD','PENDING_PRINCIPAL','REJECTED'].includes(x.completionStatus))
    .map(x=>({startLocal:x.startLocal,endLocal:x.endLocal,crossDay:Boolean(x.crossDay),completionStatus:x.completionStatus||null})),
   suggestions:Object.keys(result.suggestions||{}).length});
 }
 const order={review:0,pending:1,info:2};
 items.sort((a,b)=>order[a.status]-order[b.status]||a.name.localeCompare(b.name));
 return {date,scannedStaff,verifiedGateEvents,officialDtrStaff,
  reviewCount:health.review,pendingCount:health.pending,infoCount:health.info,
  schoolHoursConfigured:Boolean(effectiveStaffSchedule(null,defaults).schedule),
  items,notEvaluated:'No scan or DTR entry is not treated as an absence.',
  safeToApply:false};
}
module.exports={buildSmartOverview};
