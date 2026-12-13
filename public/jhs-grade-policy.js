'use strict';
(function(root,factory){const policy=factory();if(typeof module==='object'&&module.exports)module.exports=policy;else root.AttendigoJhsGradePolicy=policy;})(globalThis,function(){
 const components=Object.freeze(['Written or oral work','Product or performance task','Summative test 1','Summative test 2','Term examination']);
// Workbook ROUND(value, 2) for nonnegative percentages, kept in hundredths.
function hundredths(value){
 const scaled=value*100;
 return Math.round(scaled+Number.EPSILON*scaled);
}
function validWeights(w){
 return Array.isArray(w)&&w.length===3&&w.every(n=>Number.isInteger(n)&&n>0)&&w.reduce((a,b)=>a+b,0)===100;
}
function breakdown(activities,id,w,{omitST2=false}={}){
 if(!validWeights(w)||!Array.isArray(activities)||omitST2&&activities.some(a=>a?.kind===3))return null;
 const totals=components.map(()=>[0,0]);
 for(const a of activities){
  if(!a||!Number.isInteger(a.kind)||!components[a.kind]||!Number.isFinite(a.max)||a.max<=0||!a.scores||typeof a.scores!=='object'||Array.isArray(a.scores)||!Object.hasOwn(a.scores,id))return null;
  const score=a.scores[id];
  if(!Number.isFinite(score)||score<0||score>a.max)return null;
  totals[a.kind][0]+=score;
  totals[a.kind][1]+=a.max;
 }
 if(totals.some((t,i)=>!Number.isFinite(t[0])||!Number.isFinite(t[1])||(!t[1]&&!(omitST2&&i===3))))return null;
 const [written,performance,s1,s2,exam]=totals.map(([n,d])=>d?n/d:0);
 const examParts=hundredths(s1*30)+hundredths(exam*40)+(omitST2?0:hundredths(s2*30));
 const examPercent=omitST2?hundredths(examParts/70)/100:examParts/100;
 const weighted=[hundredths(written*100)/100,hundredths(performance*100)/100,examPercent]
  .map((percent,i)=>hundredths(percent*w[i]/100));
 const initial=weighted.reduce((total,value)=>total+value,0);
 const initialGrade=initial/100;
 const points=weighted.map(value=>value/100);
 const lower=[0,468,935,1401,1868,2335,2801,3268,3734,4201,4667,5134,5601,6067,6534];
 const grade=initial>=7000?Math.min(100,75+Math.floor((initial-7000)/118)):60+lower.filter(x=>initial>=x).length-1;
 return {totals,points,initialGrade,grade};
}
// Shared authoritative submission-readiness validator used by both backend (jhs-ecr.js) and frontend (jhs-ecr-ui.js).
// Legitimate zero scores (0) are valid completed entries and are never treated as missing.
function evaluateSubmissionReadiness({roster=[],activities=[],weights=null,submitted=null}={}){
 const learners=Array.isArray(roster)?roster:[];
 const acts=Array.isArray(activities)?activities:[];
 const hasRoster=learners.length>0;
 const hasWeights=validWeights(weights);
 const missingKinds=components
  .map((name,kind)=>({kind,name}))
  .filter(({kind})=>!acts.some(a=>a&&a.kind===kind));
 const invalidMaxActivities=acts.filter(a=>!a||!Number.isFinite(a.max)||a.max<=0||a.max>100000);
 const scoreGaps=[];
 if(hasRoster&&acts.length){
  for(const a of acts){
   let missingCount=0,invalidCount=0;
   const map=a&&a.scores&&typeof a.scores==='object'&&!Array.isArray(a.scores)?a.scores:null;
   for(const s of learners){
    if(!map||!Object.hasOwn(map,s.id)){missingCount++;continue;}
    const score=map[s.id];
    if(!Number.isFinite(score)||score<0||(Number.isFinite(a.max)&&a.max>0&&score>a.max))invalidCount++;
   }
   if(missingCount||invalidCount){
    scoreGaps.push({id:a.id??null,title:a.title||components[a.kind]||'Assessment',kind:a.kind,missingCount,invalidCount});
   }
  }
 }
 const scoresApplicable=hasRoster&&acts.length>0;
 const gradesApplicable=hasRoster&&hasWeights&&missingKinds.length===0&&invalidMaxActivities.length===0&&scoreGaps.length===0;
 const ungradedIds=gradesApplicable
  ?learners.filter(s=>breakdown(acts,s.id,weights)?.grade==null).map(s=>s.id)
  :[];
 const checks=[
  {
   key:'enrollment',
   label:'Enrolled learners',
   category:'enrollment',
   status:hasRoster?'complete':'incomplete',
   count:learners.length
  },
  {
   key:'grading_rule',
   label:'Approved grading configuration',
   category:'restriction',
   status:hasWeights?'complete':'incomplete'
  },
  {
   key:'assessments',
   label:'Required assessments',
   category:'assessments',
   status:missingKinds.length===0?'complete':'incomplete',
   missingKinds
  },
  {
   key:'max_scores',
   label:'Valid maximum scores',
   category:'assessments',
   status:acts.length===0?'inapplicable':invalidMaxActivities.length===0?'complete':'incomplete',
   invalidCount:invalidMaxActivities.length
  },
  {
   key:'learner_scores',
   label:'Learner score entries',
   category:'scores',
   status:!scoresApplicable?'inapplicable':scoreGaps.length===0?'complete':'incomplete',
   gaps:scoreGaps
  },
  {
   key:'term_grades',
   label:'Calculated term grades',
   category:'restriction',
   status:!gradesApplicable?'inapplicable':ungradedIds.length===0?'complete':'incomplete',
   ungradedCount:ungradedIds.length
  }
 ];
 const applicable=checks.filter(c=>c.status!=='inapplicable');
 const completedCount=applicable.filter(c=>c.status==='complete').length;
 const applicableCount=applicable.length;
 const incompleteCount=checks.filter(c=>c.status==='incomplete').length;
 const progressPercent=applicableCount?Math.round((completedCount/applicableCount)*100):0;
 const isSubmitted=Boolean(submitted);
 const ready=!isSubmitted&&hasRoster&&hasWeights&&incompleteCount===0;
 const status=isSubmitted?'SUBMITTED':ready?'READY':'DRAFT';
 return {
  status,
  ready,
  submitted:isSubmitted,
  completedCount,
  applicableCount,
  incompleteCount,
  progressPercent,
  checks
 };
}
// DepEd Order No. 015, s. 2026 Academic Excellence Award evaluator.
// Uses ONLY graded academic learning areas and verified general average;
// learning interventions (ARAL), guidance programs, and MAPEH subcomponents
// (when composite MAPEH is evaluated) are excluded from the minimum-grade floor.
const MAPEH_SUBCOMPONENT_LABELS=new Set([
 'music and arts','physical education and health','music','arts','physical education','health'
]);
function evaluateAcademicHonors(progress){
 if(!progress||!Array.isArray(progress.areas)||!Number.isInteger(progress.average)){
  return {eligible:false,status:'PENDING',generalAverage:progress?.average??null,lowestAcademicGrade:null,policy:'DepEd Order No. 015, s. 2026'};
 }
 const hasCompositeMapeh=progress.areas.some(a=>String(a?.label||'').trim().toLowerCase()==='mapeh'&&Number.isInteger(a.final));
 const academicFinals=progress.areas
  .filter(a=>!a.subjectCategory||a.subjectCategory==='ACADEMIC_SUBJECT')
  .filter(a=>!(hasCompositeMapeh&&MAPEH_SUBCOMPONENT_LABELS.has(String(a?.label||'').trim().toLowerCase())))
  .map(a=>a.final)
  .filter(Number.isInteger);
 if(!academicFinals.length){
  return {eligible:false,status:'PENDING',generalAverage:progress.average,lowestAcademicGrade:null,policy:'DepEd Order No. 015, s. 2026'};
 }
 const lowestAcademicGrade=Math.min(...academicFinals);
 const eligible=progress.average>=90&&lowestAcademicGrade>=80;
 return {
  eligible,
  status:eligible?'ACADEMIC_EXCELLENCE':'NOT_ELIGIBLE',
  label:eligible?'Academic Excellence Award':null,
  generalAverage:progress.average,
  lowestAcademicGrade,
  policy:'DepEd Order No. 015, s. 2026'
 };
}
 return Object.freeze({components,breakdown,evaluateSubmissionReadiness,evaluateAcademicHonors});
});
