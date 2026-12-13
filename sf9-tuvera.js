'use strict';

// Verified MNCHS catalog and enrollment identities for the reviewed 2026–27 report.
const school='e4f0dd17-a6d4-40fc-8a11-8d6b0b797206';
const year='31427fb0-4e75-4945-ba5b-70f04cd837a0';
const spj='7417bb46-3822-4aea-a7e9-9c58e55d4e2c';
const englishId='6d528086-36cc-47ea-a977-8738730310c6';
const subjects=new Map([
 ['5f1214e4-37ba-4778-a933-b922b3dadd4a','Journalism 8'],
 ['ac6023c4-93d4-4c9c-905f-bb5a0c4a27f3','Advanced English']
]);

async function tuveraProgram(client,[schoolId,yearId,grade,section,student]){
 if(schoolId!==school||yearId!==year||grade!=='Grade 8'||section.trim().toUpperCase()!=='SPJ TUVERA')return null;
 const {rows}=await client.query(`SELECT p.program_type_id,
   (p.status='ACTIVE' AND p.start_date <= (now() AT TIME ZONE 'Asia/Manila')::date
   AND (p.end_date IS NULL OR p.end_date >= (now() AT TIME ZONE 'Asia/Manila')::date)) AS current
   FROM student_special_programs p WHERE p.school_id=$1 AND p.school_year_id=$2
   AND p.student_id=$3 AND p.is_primary`,[schoolId,yearId,student]);
 if(!rows.length)return 'regular';
 if(rows.length===1&&rows[0].current&&rows[0].program_type_id===spj)return 'spj';
 return 'review';
}

function tuveraProgress(entries,program,regularProgress){
 const programRows=new Map();
 const ordinary=[];
 const review=[];
 for(const entry of entries){
  const label=subjects.get(entry.catalog_id);
  if(entry.catalog_id===englishId){ordinary.push({...entry,subject:'English'});continue;}
  if(!label){ordinary.push(entry);continue;}
  if(program==='regular'){
   if(entry.terms.some(Number.isInteger))review.push(entry);
   continue;
  }
  if(!programRows.has(label))programRows.set(label,[]);
  programRows.get(label).push(entry);
 }
 const report=regularProgress(ordinary,(label,entry)=>label!=='English'||entry.catalog_id===englishId);
 report.review.push(...review);
 if(program==='spj'){
  const areas=[];
  for(const label of subjects.values()){
   const matches=programRows.get(label)||[];
   if(matches.length>1)report.review.push(...matches);
   // Advanced English stays in the existing ECR and catalog, not as a separate SF9 area.
   if(label==='Advanced English')continue;
   const terms=matches.length===1?matches[0].terms:[null,null,null];
   areas.push({label,terms,final:terms.every(Number.isInteger)?Math.round(terms.reduce((a,b)=>a+b,0)/3):null});
  }
  const tle=report.areas.findIndex(area=>area.label==='TLE');
  if(tle<0)throw new Error('SF9 draft requires the existing TLE learning area.');
  const contextualTle=report.areas[tle];
  // Retain the TLE row; Journalism is a distinct program area. No grade is
  // inferred from another subject while the contextualized TLE policy is pending.
  report.areas.splice(tle+1,0,...areas);
  if(contextualTle.terms.some(Number.isInteger))report.review.push({subject:'TLE',terms:contextualTle.terms});
  report.notice='SPJ report draft. Confirm how contextualized TLE is reported before issuing a general average.';
 }else if(program==='review'){
  for(const matches of programRows.values())report.review.push(...matches);
  report.notice='Review this learner’s program history before issuing or sharing the report.';
 }
 if(report.notice||report.review.length)report.average=null;
 return report;
}
module.exports={tuveraProgram,tuveraProgress};
