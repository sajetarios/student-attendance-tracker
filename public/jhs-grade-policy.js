'use strict';
(function(root,factory){const policy=factory();if(typeof module==='object'&&module.exports)module.exports=policy;else root.AttendigoJhsGradePolicy=policy;})(globalThis,function(){
 const components=Object.freeze(['Written or oral work','Product or performance task','Summative test 1','Summative test 2','Term examination']);
// Workbook ROUND(value, 2) for nonnegative percentages, kept in hundredths.
function hundredths(value){
 const scaled=value*100;
 return Math.round(scaled+Number.EPSILON*scaled);
}
function breakdown(activities,id,w,{omitST2=false}={}){
 if(!Array.isArray(w)||w.length!==3||!w.every(n=>Number.isInteger(n)&&n>0)||w.reduce((a,b)=>a+b,0)!==100||!Array.isArray(activities)||omitST2&&activities.some(a=>a?.kind===3))return null;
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
 const examPercent=examParts/(omitST2?70:100);
 const weighted=[hundredths(written*100)/100,hundredths(performance*100)/100,examPercent]
  .map((percent,i)=>hundredths(percent*w[i]/100));
 const initial=weighted.reduce((total,value)=>total+value,0);
 const initialGrade=initial/100;
 const points=weighted.map(value=>value/100);
 const lower=[0,468,935,1401,1868,2335,2801,3268,3734,4201,4667,5134,5601,6067,6534];
 const grade=initial>=7000?Math.min(100,75+Math.floor((initial-7000)/118)):60+lower.filter(x=>initial>=x).length-1;
 return {totals,points,initialGrade,grade};
}
 return Object.freeze({components,breakdown});
});
