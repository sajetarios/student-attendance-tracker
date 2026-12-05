'use strict';

// Verified MNCHS catalog and enrollment identities for the reviewed 2026–27 report.
const {scope}=require('./sf9-tle-policy');
const englishId='6d528086-36cc-47ea-a977-8738730310c6';
const subjects=new Map([
 ['5f1214e4-37ba-4778-a933-b922b3dadd4a','Journalism 8'],
 ['ac6023c4-93d4-4c9c-905f-bb5a0c4a27f3','Advanced English']
]);

async function tuveraProgram(client,[schoolId,yearId,grade,section,student]){
 if(schoolId!==scope.school||yearId!==scope.year||grade!==scope.grade||section.trim().toUpperCase()!==scope.section)return null;
 const {rows}=await client.query(`SELECT p.program_type_id,
   (p.status='ACTIVE' AND p.start_date <= (now() AT TIME ZONE 'Asia/Manila')::date
   AND (p.end_date IS NULL OR p.end_date >= (now() AT TIME ZONE 'Asia/Manila')::date)) AS current
   FROM student_special_programs p WHERE p.school_id=$1 AND p.school_year_id=$2
   AND p.student_id=$3 AND p.is_primary`,[schoolId,yearId,student]);
 if(!rows.length)return 'regular';
 if(rows.length===1&&rows[0].current&&rows[0].program_type_id===scope.program)return 'spj';
 return 'review';
}

function tuveraProgress(entries,program,regularProgress,rules=[null,null,null]){
 const programRows=new Map();
 const ordinary=[];
 const review=[];
 for(const entry of entries){
  const label=subjects.get(entry.catalog_id);
  if(entry.catalog_id===englishId){
   ordinary.push({...entry,subject:'English'});
   continue;
  }
  if(!label){ordinary.push(entry);continue;}
  if(program==='regular'){
   if(entry.terms.some(Number.isInteger))review.push(entry);
   continue;
  }
  if(!programRows.has(label))programRows.set(label,[]);
  programRows.get(label).push(entry);
 }
 const hasRule=program==='spj'&&rules.some(Boolean);
 const tleTerms=[null,null,null];
 const mapped=hasRule?ordinary.filter(entry=>rules.some(rule=>rule&&rule.subjectId===entry.catalog_id)):[];
 if(hasRule){
  for(const [i,rule] of rules.entries()){
   if(!rule)continue;
   const matches=mapped.filter(entry=>entry.catalog_id===rule.subjectId);
   if(matches.length===1)tleTerms[i]=matches[0].terms[i];
   else if(matches.length>1)review.push(...matches);
  }
  for(const entry of mapped){
   const outside=entry.terms.map((value,i)=>rules[i]?.subjectId===entry.catalog_id?null:value);
   if(outside.some(Number.isInteger))review.push({...entry,terms:outside});
  }
 }
 const report=regularProgress(ordinary.filter(entry=>!mapped.includes(entry)),
  (label,entry)=>label!=='English'||entry.catalog_id===englishId);
 report.review.push(...review);
 if(program==='spj'){
  const areas=[];
  for(const label of subjects.values()){
   const matches=programRows.get(label)||[];
   if(matches.length>1)report.review.push(...matches);
   const terms=matches.length===1?matches[0].terms:[null,null,null];
   areas.push({label,terms,final:terms.every(Number.isInteger)?Math.round(terms.reduce((a,b)=>a+b,0)/3):null});
  }
  const tle=report.areas.findIndex(area=>area.label==='TLE');
  const [contextualTle]=report.areas.splice(tle,1,...areas);
  if(contextualTle.terms.some(Number.isInteger))report.review.push({subject:'TLE',terms:contextualTle.terms});
  if(hasRule){
   const final=tleTerms.every(Number.isInteger)?Math.round(tleTerms.reduce((a,b)=>a+b,0)/3):null;
   report.areas.splice(tle+areas.length,0,{label:'TLE',terms:tleTerms,final});
   const annual=rules.every(rule=>rule?.allAreas===true);
   const required=report.areas.filter(area=>!['Music and Arts','Physical Education and Health'].includes(area.label));
   report.average=annual&&!report.review.length&&report.areas.every(a=>Number.isInteger(a.final))
    ?Math.round(required.reduce((sum,a)=>sum+a.final,0)/required.length):null;
   report.policy=rules.flatMap((rule,i)=>rule?['Term '+(i+1)+' · '+rule.memo]:[]).join('; ');
   if(!annual)report.notice='TLE applies in the confirmed terms. The annual general average is pending the approved full-year calculation.';
  }else report.notice='SPJ report draft. Confirm how contextualized TLE is reported before issuing a general average.';
 }else if(program==='review'){
  for(const matches of programRows.values())report.review.push(...matches);
  report.notice='Review this learner’s program history before issuing or sharing the report.';
 }
 if(report.notice||report.review.length)report.average=null;
 return report;
}
module.exports={tuveraProgram,tuveraProgress,hasFixedReportArea:id=>id===englishId||subjects.has(id)};
