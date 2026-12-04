'use strict';
(function(root,factory){const policy=factory();if(typeof module==='object'&&module.exports)module.exports=policy;else root.AttendigoJhsGradePolicy=policy;})(globalThis,function(){
 const components=Object.freeze(['Written or oral work','Product or performance task','Summative test 1','Summative test 2','Term examination']);
function breakdown(activities,id,w,{omitST2=false}={}){
 if(!w||omitST2&&activities.some(a=>a.kind===3))return null;
 const totals=components.map(()=>[0,0]);
 for(const a of activities){
  if(!Object.hasOwn(a.scores,id))return null;
  totals[a.kind][0]+=a.scores[id];
  totals[a.kind][1]+=a.max;
 }
 if(totals.some((t,i)=>!t[1]&&!(omitST2&&i===3)))return null;
 const [written,performance,s1,s2,exam]=totals.map(([n,d])=>d?n/d:0);
 const points=[written*w[0],performance*w[1],(omitST2?(s1*.3+exam*.4)/.7:s1*.3+s2*.3+exam*.4)*w[2]];
 const initialGrade=points.reduce((total,value)=>total+value,0);
 const initial=Math.floor(initialGrade*100+1e-9);
 const lower=[0,468,935,1401,1868,2335,2801,3268,3734,4201,4667,5134,5601,6067,6534];
 const grade=initial>=7000?Math.min(100,75+Math.floor((initial-7000)/118)):60+lower.filter(x=>initial>=x).length-1;
 return {totals,points,initialGrade,grade};
}
 return Object.freeze({components,breakdown});
});
