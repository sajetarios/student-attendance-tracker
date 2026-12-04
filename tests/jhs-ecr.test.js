const test=require('node:test');
const assert=require('node:assert/strict');
const {standard,calculate}=require('../jhs-ecr');
const sheet=scores=>scores.map(([score,max],kind)=>({kind,max,scores:score===null?{}:{learner:score}}));
const grade=scores=>calculate(sheet(scores),'learner',standard('English 8'));
test('grades weighted raw scores and three separately weighted exams',()=>assert.equal(grade([[51,60],[77,90],[32,40],[35,40],[48,60]]),87));
test('blank, zero, passing boundary and maximum remain distinct',()=>{
 for(const [score,result] of [[null,null],[0,60],[70,75],[100,100]])assert.equal(grade(Array(5).fill([score,100])),result);
});
test('special subjects require confirmation',()=>assert.equal(standard('Journalism 8'),null));
test('preserves precision below a cutoff and uses both unequal quiz maxima',()=>{
 assert.equal(grade(Array(5).fill([69.999,100])),74);
 const record=sheet([[25,25],[40,50],[13,20],[16,20],[46,50]]);
 record.push({kind:0,max:15,scores:{learner:11}});
 assert.equal(calculate(record,'learner',[20,50,30]),85);
});
