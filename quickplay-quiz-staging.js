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
 if(!Array.isArray(questions)||questions.length<1||questions.length>100)throw bad('Choose 1 to 100 reviewed questions.');
 if(questions.reduce((n,x)=>n+(typeof x?.visual?.dataUrl==='string'?x.visual.dataUrl.length:0),0)>7000000)throw bad('This quiz has too many large images. Reduce image count or split the assessment.');
 return questions.map((q,i)=>{
  if(!q||typeof q!=='object')throw bad('Question '+(i+1)+' is incomplete.');
  const prompt=typeof q.prompt==='string'?q.prompt.trim():'';
  const choices=Array.isArray(q.choices)?q.choices.map(x=>typeof x==='string'?x.trim():''):[];
  const explanation=typeof q.explanation==='string'?q.explanation.trim():'';
  if(prompt.length<12||prompt.length>240)throw bad('Question '+(i+1)+' must be 12–240 characters.');
  if(choices.length!==4||choices.some(x=>x.length<1||x.length>110)||new Set(choices.map(x=>x.toLowerCase())).size!==4)throw bad('Question '+(i+1)+' needs four distinct choices.');
  if(!Number.isInteger(q.correctIndex)||q.correctIndex<0||q.correctIndex>3)throw bad('Select the correct answer for question '+(i+1)+'.');
  if(explanation.length>250)throw bad('The explanation is too long.');
  const visual=q.visual===undefined?null:require('./quickplay-cloudflare-visual-staging').validateVisualData(q.visual);
  return {prompt,choices,correctIndex:q.correctIndex,explanation,...(visual?{visual}:{})};
 });
}
// Cloudflare-only. Never invoke a second provider or forward a raw PDF.
const hasAi=()=>require('./quickplay-cloudflare-visual-staging').available();
async function generate(topic,count,schoolId,userId,priorPrompts=[],options={}){
 return require('./quickplay-cloudflare-visual-staging').generateTopic(topic,count,schoolId,userId,fetch,priorPrompts,options);
}
// Local diagnostic tooling retains bounded PDF validation, not provider upload.
const MAX_PDF_BYTES=3*1024*1024;
const fail=(status,message)=>Object.assign(new Error(message),{status});
function validatePdf(filename,pdfBase64){
 if(typeof filename!=='string'||!filename.toLowerCase().endsWith('.pdf')||filename.length<5||filename.length>120)
  throw bad('Choose a PDF file with a .pdf extension.');
 if(typeof pdfBase64!=='string'||pdfBase64.length<100||
    pdfBase64.length>Math.ceil(MAX_PDF_BYTES*4/3)+12||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(pdfBase64))
  throw fail(413,'PDF must be a valid file smaller than 3 MB.');
 const bytes=Buffer.from(pdfBase64,'base64');
 if(bytes.length<90||bytes.length>MAX_PDF_BYTES)throw fail(413,'PDF must be smaller than 3 MB.');
 if(bytes.subarray(0,5).toString('ascii')!=='%PDF-'||
     !bytes.subarray(-2048).toString('latin1').includes('%%EOF'))
  throw bad('The selected file is not a complete PDF document.');
 const safeName=filename.replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,90);
 return {bytes,filename:safeName};
}
module.exports={packs,validate,generate,hasAi,validatePdf,MAX_PDF_BYTES};
