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
