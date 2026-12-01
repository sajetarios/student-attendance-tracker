'use strict';
// Staging-only verified starter packs and optional AI generator. No PDF storage.
const packs=[
{id:'science-ecosystems',title:'Ecosystem Explorers',subject:'Science',questions:[
{prompt:'Which organism makes its own food using sunlight?',choices:['Mushroom','Green plant','Earthworm','Frog'],correctIndex:1,explanation:'Green plants use photosynthesis to make food.'},
{prompt:'In grass → grasshopper → frog, which is the producer?',choices:['Grasshopper','Frog','Grass','All three'],correctIndex:2,explanation:'Grass makes its own food, so it is the producer.'},
{prompt:'Which relationship benefits both organisms?',choices:['Mutualism','Predation','Parasitism','Competition'],correctIndex:0,explanation:'In mutualism, both organisms benefit.'},
{prompt:'What is the main role of decomposers?',choices:['Create sunlight','Hunt herbivores','Break down dead matter','Increase rainfall'],correctIndex:2,explanation:'Decomposers recycle nutrients from dead matter.'},
{prompt:'Which is an abiotic factor in a pond?',choices:['Algae','Fish','Water temperature','Bacteria'],correctIndex:2,explanation:'Water temperature is nonliving.'}
]},
{id:'math-fractions',title:'Fraction Dash',subject:'Mathematics',questions:[
{prompt:'What is 1/2 + 1/4?',choices:['2/6','3/4','1/6','1/8'],correctIndex:1,explanation:'1/2 = 2/4, and 2/4 + 1/4 = 3/4.'},
{prompt:'Which fraction is equivalent to 3/6?',choices:['1/2','1/3','2/3','3/4'],correctIndex:0,explanation:'Simplify 3/6 by dividing both parts by 3.'},
{prompt:'What is 3/4 of 20?',choices:['12','14','15','16'],correctIndex:2,explanation:'20 ÷ 4 × 3 = 15.'},
{prompt:'What is 5/8 − 1/8?',choices:['1/2','1/8','3/4','5/16'],correctIndex:0,explanation:'5/8 − 1/8 = 4/8 = 1/2.'},
{prompt:'Which fraction is the greatest?',choices:['2/5','3/8','1/2','4/9'],correctIndex:2,explanation:'1/2 = 0.5, greater than the other choices.'}
]},
{id:'english-language',title:'Language Lightning',subject:'English',questions:[
{prompt:'Which sentence has correct subject–verb agreement?',choices:['She walk to school.','They walks to school.','He walks to school.','The boys walks to school.'],correctIndex:2,explanation:'A singular he takes walks in the present simple.'},
{prompt:'What is the plural form of child?',choices:['Childs','Childes','Children','Childrens'],correctIndex:2,explanation:'Children is the irregular plural of child.'},
{prompt:'Which word is an adjective in “The bright sun shines”?',choices:['The','Bright','Sun','Shines'],correctIndex:1,explanation:'Bright describes the noun sun.'},
{prompt:'Which punctuation mark finishes a direct question?',choices:['Comma','Period','Question mark','Colon'],correctIndex:2,explanation:'A direct question normally ends with a question mark.'},
{prompt:'Which word means nearly the same as rapid?',choices:['Slow','Fast','Quiet','Weak'],correctIndex:1,explanation:'Rapid means fast or quick.'}
]},
{id:'science-earth',title:'Earth & Space Sprint',subject:'Science',questions:[
{prompt:'What causes day and night on Earth?',choices:['Earth rotating on its axis','Earth orbiting the Sun','The Moon changing shape','Clouds blocking sunlight'],correctIndex:0,explanation:'Earth rotating causes different parts to face sunlight.'},
{prompt:'Which planet is closest to the Sun?',choices:['Venus','Earth','Mercury','Mars'],correctIndex:2,explanation:'Mercury is the closest planet to the Sun.'},
{prompt:'Which is Earth’s outermost solid layer?',choices:['Inner core','Crust','Outer core','Mantle'],correctIndex:1,explanation:'The crust is Earth’s outermost solid layer.'},
{prompt:'Which process changes liquid water to vapor?',choices:['Condensation','Precipitation','Freezing','Evaporation'],correctIndex:3,explanation:'Evaporation changes liquid water into water vapor.'},
{prompt:'Which object produces its own light?',choices:['Moon','Earth','Sun','Asteroid'],correctIndex:2,explanation:'The Sun emits its own light.'}
]}];
const bad=m=>Object.assign(new Error(m),{status:400});
function validate(questions){
 if(!Array.isArray(questions)||questions.length<3||questions.length>5)throw bad('Choose 3 to 5 reviewed questions.');
 return questions.map((q,i)=>{
  if(!q||typeof q!=='object')throw bad('Question '+(i+1)+' is incomplete.');
  const prompt=typeof q.prompt==='string'?q.prompt.trim():'';
  const choices=Array.isArray(q.choices)?q.choices.map(x=>typeof x==='string'?x.trim():''):[];
  const explanation=typeof q.explanation==='string'?q.explanation.trim():'';
  if(prompt.length<12||prompt.length>240)throw bad('Question '+(i+1)+' must be 12–240 characters.');
  if(choices.length!==4||choices.some(x=>x.length<1||x.length>110)||new Set(choices.map(x=>x.toLowerCase())).size!==4)throw bad('Question '+(i+1)+' needs four distinct choices.');
  if(!Number.isInteger(q.correctIndex)||q.correctIndex<0||q.correctIndex>3)throw bad('Select the correct answer for question '+(i+1)+'.');
  if(explanation.length>250)throw bad('The explanation is too long.');
  return {prompt,choices,correctIndex:q.correctIndex,explanation};
 });
}
const limiter=new Map();
const privatePattern=/\b\d{12}\b|\b09\d{9}\b|[a-z0-9.+_-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
async function generate(topic,count,schoolId,userId){
 const key=process.env.ATTENDIGO_QUIZ_AI_API_KEY;
 if(!key)throw Object.assign(new Error('AI generation is not enabled in staging. Choose a ready-made quiz.'),{status:503});
 if(typeof topic!=='string'||topic.trim().length<3||topic.trim().length>100||privatePattern.test(topic))throw bad('Enter a short academic topic without personal information.');
 if(![3,5].includes(count))throw bad('Choose 3 or 5 questions.');
 const limitKey=schoolId+':'+userId,now=Date.now(),r=limiter.get(limitKey);
 if(r&&r.until>now&&r.count>=5)throw Object.assign(new Error('Generation limit reached. Choose a ready-made quiz.'),{status:429});
 limiter.set(limitKey,r&&r.until>now?{count:r.count+1,until:r.until}:{count:1,until:now+300000});
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
 try{
  const response=await fetch('https://api.openai.com/v1/responses',{
   method:'POST',signal:controller.signal,
   headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
   body:JSON.stringify({model:process.env.ATTENDIGO_QUIZ_AI_MODEL||'gpt-4.1-mini',
    store:false,max_output_tokens:1800,
    instructions:'Produce exactly '+count+' accurate, straightforward multiple-choice questions about a school lesson topic. Respond only with a JSON object with a questions array of question objects: prompt as text, choices as an array of four text choices, correctIndex as integer 0-3, explanation as brief text. Vary the correct index. Never request or include personal data. The teacher must review before use.',
    input:[{role:'user',content:'Lesson topic: '+topic.trim()}]})
  });
  if(!response.ok)throw Object.assign(new Error('Quiz generation is unavailable. Use a starter quiz.'),{status:502});
  const data=await response.json();
  const output=(data.output||[]).flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text||'').join('').trim();
  let parsed;try{parsed=JSON.parse(output);}catch{throw Object.assign(new Error('AI returned an invalid quiz. Use a starter quiz.'),{status:502});}
  const questions=validate(parsed.questions);
  if(questions.length!==count)throw Object.assign(new Error('AI returned an incomplete quiz.'),{status:502});
  return questions;
 }finally{clearTimeout(timeout);}
}
module.exports={packs,validate,generate};
