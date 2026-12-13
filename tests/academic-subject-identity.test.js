'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {indexEvidence,resolveLedgerKey,reconcileReportEntries,loadSubjectEvidence}=require('../academic-subject-identity');
const {breakdown}=require('../public/jhs-grade-policy');
const row=(department_id,subject_id,name,canonical=false)=>({department_id,subject_id,name,canonical});
const evidence=[row('dept-a','english','English Language',true),row('dept-a','english','English 8'),row('dept-b','other','English 8',true),row('dept-a','math','Mathematics',true)];
const scope={dept:'dept-a',subject:'English Language',subjectId:'english'};
test('existing record and rule keep the historical subject key after catalog rename',()=>{
 const index=indexEvidence(evidence);
 const original={subject:'English 8',revision:4,submitted:{learner:91}};
 const found=resolveLedgerKey(index,scope,[original,{subject:'Mathematics'}]);
 assert.equal(found.subject,'English 8');
 assert.equal(found.row,original);
 assert.equal(found.id,'english');
 assert.equal(resolveLedgerKey(index,scope,[]).subject,'English Language');
 assert.equal(resolveLedgerKey(index,{dept:'dept-b',subject:'English 8'},[{subject:'English 8'}]).id,'other');
});
test('legacy unlinked exact subject remains accessible without guessing a catalog identity',()=>{
 const found=resolveLedgerKey(indexEvidence(evidence),{dept:'dept-a',subject:'Local program'},[{subject:' Local   Program '}]);
 assert.equal(found.id,null);assert.equal(found.subject,' Local   Program ');
});
test('duplicate ledger keys and reused aliases fail closed',()=>{
 const index=indexEvidence(evidence);
 assert.throws(()=>resolveLedgerKey(index,scope,[{subject:'English 8'},{subject:'English Language'}]),{status:409});
 const ambiguous=indexEvidence([...evidence,row('dept-a','new-course','English 8',true)]);
 assert.throws(()=>resolveLedgerKey(ambiguous,scope,[{subject:'English 8'}]),{status:409});
 assert.throws(()=>resolveLedgerKey(index,{...scope,subjectId:'math'},[]),{status:409});
});
test('SF9 combines unique historical term grades without duplicating the catalog subject',()=>{
 const index=indexEvidence(evidence);
 const entry=(subject,terms,department_id='dept-a')=>({subject,terms,department_id});
 const merged=reconcileReportEntries(index,[entry('English 8',[90,null,null]),entry('English Language',[null,92,null]),entry('English 8',[77,null,null],'dept-b')]);
 assert.equal(merged.entries.length,2);
 assert.deepEqual(merged.entries[0].terms,[90,92,null]);
 assert.equal(merged.entries[0].catalog_id,'english');
 assert.equal(merged.entries[1].catalog_id,'other');
 assert.deepEqual(merged.review,[]);
});
test('SF9 never selects between duplicate submitted values',()=>{
 const index=indexEvidence(evidence);
 const a={subject:'English 8',department_id:'dept-a',terms:[90,null,null]};
 const b={subject:'English Language',department_id:'dept-a',terms:[91,92,null]};
 const merged=reconcileReportEntries(index,[a,b]);
 assert.deepEqual(merged.entries[0].terms,[null,92,null]);
 assert.deepEqual(merged.review,[a,b]);
});
test('catalog evidence SQL scopes current names, linked schedules and audited renames to the same school and department',async()=>{
 const c={query:async(sql,args)=>{
  assert.deepEqual(args,['school','dept-a']);
  assert.match(sql,/WHERE school_id=\$1 AND \(\$2::uuid IS NULL OR department_id=\$2\)/);
  assert.match(sql,/p.school_id=s.school_id AND p.department_id=s.department_id/);
  assert.match(sql,/a.school_id=s.school_id AND a.entity_id::text=s.subject_id::text/);
  return {rows:evidence};
 }};
 const index=await loadSubjectEvidence(c,'school','dept-a');
 assert.deepEqual(index.candidates('dept-a',' ENGLISH   8 '),['english']);
});
test('shared grade engine rejects invalid historical scores and percentages rather than computing false grades',()=>{
 const sample=Array.from({length:5},(_,kind)=>({kind,max:100,scores:{learner:90}}));
 assert.equal(breakdown(sample,'learner',[20,50,30]).grade,91);
 for(const invalid of [NaN,Infinity,-1,101,'90']){
  const copy=structuredClone(sample);copy[0].scores.learner=invalid;
  assert.equal(breakdown(copy,'learner',[20,50,30]),null);
 }
 assert.equal(breakdown(sample,'learner',[20,50,40]),null);
 assert.equal(breakdown([...sample,{kind:9,max:100,scores:{learner:90}}],'learner',[20,50,30]),null);
});
