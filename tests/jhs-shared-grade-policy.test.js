'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {breakdown}=require('../public/jhs-grade-policy'),{calculate}=require('../jhs-ecr');
const activity=(kind,score,max=100)=>({kind,max,scores:{learner:score}});
test('official preview and submission use the same calculation and preserve thresholds',()=>{
 for(const score of [0,60,69.999,70,84.5,100]){
  const rows=[0,1,2,3,4].map(k=>activity(k,score));
  assert.equal(breakdown(rows,'learner',[20,50,30]).grade,calculate(rows,'learner',[20,50,30]));
 }
 assert.equal(calculate([0,1,2,4].map(k=>activity(k,85)),'learner',[20,50,30]),null);
});
test('omitting an uncreated ST2 is a local scenario, never official submission',()=>{
 const rows=[0,1,2,4].map(k=>activity(k,85)),original=JSON.stringify(rows),w=[20,50,30];
 assert.ok(breakdown(rows,'learner',w,{omitST2:true}).grade>=85);
 assert.equal(JSON.stringify(rows),original);
 assert.equal(calculate(rows,'learner',w),null);
 assert.equal(breakdown([...rows,activity(3,85)],'learner',w,{omitST2:true}),null);
 assert.equal(breakdown(rows.map(r=>r.kind===0?{...r,scores:{}}:r),'learner',w,{omitST2:true}),null);
});
test('grade calculator is loaded before ECR and both are network-fresh',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/portal.html'),'utf8');
 const sw=fs.readFileSync(path.join(__dirname,'../public/sw.js'),'utf8');
 const policyMatch=html.match(/\/jhs-grade-policy\.js\?v=[A-Za-z0-9._-]+/);
 const ecrMatch=html.match(/\/jhs-ecr-ui\.js\?v=[A-Za-z0-9._-]+/);
 assert.ok(policyMatch&&ecrMatch&&policyMatch.index<ecrMatch.index,'versioned jhs-grade-policy.js must load before versioned jhs-ecr-ui.js');
 assert.match(sw,/'\/jhs-grade-policy.js'/);
});

test('workbook rounds percentages and weighted components before transmutation',()=>{
 const rows=[[34,45],[52,60],[23,40],[34,40],[39,40]].map(([score,max],kind)=>activity(kind,score,max));
 const result=breakdown(rows,'learner',[20,50,30]);
 assert.deepEqual(result.points,[15.11,43.34,24.53]);
 assert.equal(result.initialGrade,82.98);
 assert.equal(result.grade,86);
});

test('three independent 20/50/30 workbook examples produce the expected term grades',()=>{
 const weights=[20,50,30];
 const terms=[
  {scores:[[17,20],[53,60],[25,40],[30,40],[45,50]],points:[17,44.17,23.18],initial:84.35,grade:87},
  {scores:[[7,10],[21,30],[14,20],[35,50],[28,40]],points:[14,35,21],initial:70,grade:75},
  {scores:[[10,10],[30,30],[20,20],[50,50],[40,40]],points:[20,50,30],initial:100,grade:100},
  {scores:[[0,10],[0,30],[0,20],[0,50],[0,40]],points:[0,0,0],initial:0,grade:60}
 ];
 for(const {scores,points,initial,grade} of terms){
  const rows=scores.map(([score,max],kind)=>activity(kind,score,max));
  const result=breakdown(rows.toReversed(),'learner',weights);
  assert.deepEqual(result.points,points);
  assert.equal(result.initialGrade,initial);
  assert.equal(result.grade,grade);
  assert.equal(breakdown(rows.map(row=>row.kind===3?{...row,scores:{}}:row),'learner',weights),null);
 }
});
