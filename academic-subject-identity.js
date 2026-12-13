'use strict';
// The existing catalog, linked schedules and audited renames are the sole
// identity evidence. No new catalog or destructive rewrite of historical keys.
const { normalizeCategory, resolveEffectiveCategory } = require('./public/subject-classification');
const normalizeName=value=>String(value??'').trim().replace(/\s+/g,' ').toLowerCase();
const indexKey=(department,value)=>JSON.stringify([String(department??''),String(value)]);
function indexEvidence(rows){
 const byName=new Map(),byId=new Map();
 for(const row of rows){
  const dept=row.department_id,id=row.subject_id,name=String(row.name??'').trim();
  if(!dept||!id||!name)continue;
  const key=indexKey(dept,id);
  if(!byId.has(key))byId.set(key,{id,departmentId:dept,name:null,subjectCategory:null,names:new Set()});
  const item=byId.get(key);item.names.add(name);
  if(row.canonical){
   item.name=name;
   if(row.subject_category)item.subjectCategory=normalizeCategory(row.subject_category);
  }else if(!item.subjectCategory&&row.subject_category){
   item.subjectCategory=normalizeCategory(row.subject_category);
  }
  const alias=indexKey(dept,normalizeName(name));
  if(!byName.has(alias))byName.set(alias,new Set());
  byName.get(alias).add(id);
 }
 return {
  candidates:(dept,name)=>[...(byName.get(indexKey(dept,normalizeName(name)))||[])],
  subject:(dept,id)=>byId.get(indexKey(dept,id))
 };
}
async function loadSubjectEvidence(client,schoolId,departmentId=null){
 const {rows}=await client.query(`WITH catalog AS (
   SELECT subject_id,school_id,department_id,subject_name,subject_category FROM school_subjects
   WHERE school_id=$1 AND ($2::uuid IS NULL OR department_id=$2)
 )
 SELECT department_id,subject_id::text,subject_name AS name,subject_category,true AS canonical FROM catalog
 UNION
 SELECT s.department_id,s.subject_id::text,p.subject_name,s.subject_category,false FROM catalog s JOIN class_periods p
 ON p.school_id=s.school_id AND p.department_id=s.department_id AND p.subject_id=s.subject_id
 WHERE p.subject_name IS NOT NULL
 UNION
 SELECT s.department_id,s.subject_id::text,a.details #>> '{before,subjectName}',s.subject_category,false FROM catalog s JOIN audit_logs a
 ON a.school_id=s.school_id AND a.entity_id::text=s.subject_id::text
 WHERE a.action='SUBJECT_RENAMED' AND a.entity_type='school_subject'`,[schoolId,departmentId]);
 return indexEvidence(rows);
}
const conflict=()=>Object.assign(Error('This subject has conflicting or duplicate academic identities. Ask the School Admin to review the existing subject and class record before saving or submitting grades.'),{status:409});
function resolveIdentity(index,{dept,subject,subjectId}){
 const ids=index.candidates(dept,subject);
 if(ids.length>1)throw conflict();
 if(subjectId&&(!index.subject(dept,subjectId)||ids.length&&ids[0]!==subjectId))throw conflict();
 const id=subjectId||ids[0]||null;
 return {id,canonical:id?index.subject(dept,id):null};
}
// Select the old ledger row, not a newly manufactured name-keyed record.
// Historical records with a reused alias are never assigned by guesswork.
function resolveLedgerKey(index,scope,rows){
 const {id,canonical}=resolveIdentity(index,scope);
 const matches=[];
 for(const row of rows){
  const ids=index.candidates(scope.dept,row.subject);
  const same=normalizeName(row.subject)===normalizeName(scope.subject);
  const related=id?ids.includes(id)||same:same;
  if(!related)continue;
  if(ids.length>1||id&&ids.length===1&&ids[0]!==id)throw conflict();
  matches.push(row);
 }
 if(matches.length>1)throw conflict();
 const row=matches[0]||null;
 const subjectCategory=resolveEffectiveCategory({
  subjectCategory:canonical?.subjectCategory||scope.subjectCategory||null,
  subjectName:canonical?.name||scope.subject,
  hasAuthoritativeCatalog:Boolean(canonical?.subjectCategory)
 });
 return {id,subject:row?.subject||canonical?.name||scope.subject,subjectCategory,row,names:[...new Set([scope.subject,...(canonical?.names||[])])]};
}
// Historical names linked to one catalog ID can be combined only when there
// is at most one submitted value for each term. Keep conflicts visible.
function reconcileReportEntries(index,entries){
 const groups=new Map(),review=[];
 for(const entry of entries){
  const dept=entry.department_id;
  let resolved;
  try{resolved=resolveIdentity(index,{dept,subject:entry.subject,subjectId:entry.subject_id||null});}catch{
   review.push(entry);continue;
  }
  const {id,canonical}=resolved;
  const groupKey=JSON.stringify([dept,id?'catalog':'legacy',id||normalizeName(entry.subject)]);
  if(!groups.has(groupKey))groups.set(groupKey,{id,canonical,entries:[]});
  groups.get(groupKey).entries.push(entry);
 }
 const merged=[];
 for(const {id,canonical,entries:group} of groups.values()){
  const terms=[0,1,2].map(i=>{
   const values=group.map(row=>row.terms[i]).filter(Number.isInteger);
   if(values.length>1){review.push(...group.filter(row=>Number.isInteger(row.terms[i])));return null;}
   return values[0]??null;
  });
  const subject=canonical?.name||group[0].subject;
  const rowCategory=group.map(row=>row.subject_category||row.subjectCategory).find(Boolean)||null;
  const subjectCategory=resolveEffectiveCategory({
   subjectCategory:canonical?.subjectCategory||rowCategory,
   subjectName:subject,
   hasAuthoritativeCatalog:Boolean(canonical?.subjectCategory||rowCategory)
  });
  merged.push({subject,department_id:group[0].department_id,catalog_id:id,subjectCategory,terms,
   aliases:[...new Set([subject,...(canonical?.names||[]),...group.map(row=>row.subject)])]});
 }
 return {entries:merged,review:[...new Set(review)]};
}
module.exports={normalizeName,indexEvidence,loadSubjectEvidence,resolveIdentity,resolveLedgerKey,reconcileReportEntries};
