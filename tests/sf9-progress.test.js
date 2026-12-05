'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const {learningProgress,workbook}=require('../sf9-report');

const curriculum=['Filipino','English','Mathematics','Science','Araling Panlipunan','Values Education','TLE','Music and Arts','Physical Education and Health'];
function complete(){return curriculum.map(subject=>({subject,catalog_id:subject==='English'?'6d528086-36cc-47ea-a977-8738730310c6':null,terms:[86,88,90]}));}

test('export preserves every preview grade, MAPEH consolidation and general average',async()=>{
 const subjects=complete();
 subjects[7].terms=[80,82,84];
 const report=learningProgress(subjects);
 assert.deepEqual(report.areas[7].terms,[83,85,87]);
 assert.equal(report.average,88);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},report,[],[],'Adviser'));
 const sheet=book.worksheets[0];
 for(const [index,area] of report.areas.entries()){
  const row=index+32;
  assert.deepEqual(['F','G','H','I'].map(column=>sheet.getCell(column+row).value),[...area.terms,area.final]);
 }
 assert.equal(sheet.getCell('I42').value,report.average);
});

test('an unmapped program, duplicate English or competing MAPEH grade holds the average',async()=>{
 const entries=[...complete(),{subject:'Advance English',terms:[99,null,null]},
  {subject:'English 8',terms:[80,80,80]},{subject:'MAPEH',terms:[90,90,90]}];
 const report=learningProgress(entries);
 assert.deepEqual(report.areas[1].terms,[null,null,null]);
 assert.deepEqual(report.review.map(row=>row.subject),['Advance English','English','English 8','MAPEH']);
 assert.equal(report.average,null);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},report,[],[],'Adviser'));
 assert.equal(book.worksheets[0].getCell('I42').value,null);
 assert.equal(book.getWorksheet('Subject review').getCell('A2').value,'Advance English');
});

test('missing component submissions leave the affected term and final pending',()=>{
 const entries=complete();
 entries[8].terms[1]=null;
 const report=learningProgress(entries);
 assert.deepEqual(report.areas[7].terms,[86,null,90]);
 assert.equal(report.areas[7].final,null);
 assert.equal(report.average,null);
});

const {tuveraProgram,tuveraProgress}=require('../sf9-tuvera');
const programCourses=[
 {subject:'Journalism 8',catalog_id:'5f1214e4-37ba-4778-a933-b922b3dadd4a',terms:[84,80,null]},
 {subject:'Advance English',catalog_id:'ac6023c4-93d4-4c9c-905f-bb5a0c4a27f3',terms:[85,88,null]}
];

test('mixed Tuvera advisory uses the learner program for the specified school year',async()=>{
 const args=['e4f0dd17-a6d4-40fc-8a11-8d6b0b797206','31427fb0-4e75-4945-ba5b-70f04cd837a0','Grade 8','SPJ TUVERA','sample'];
 const current={program_type_id:'7417bb46-3822-4aea-a7e9-9c58e55d4e2c',current:true};
 let rows=[];
 const client={query:async(sql,params)=>{assert.deepEqual(params,[args[0],args[1],args[4]]);return {rows};}};
 assert.equal(await tuveraProgram(client,args),'regular');
 rows=[current];
 assert.equal(await tuveraProgram(client,args),'spj');
 rows=[{...current,current:false},current];
 assert.equal(await tuveraProgram(client,args),'review');
 assert.equal(await tuveraProgram(client,['another school',...args.slice(1)]),null);
});

test('program draft keeps term 3 blank and uses independent subject grades in Excel',async()=>{
 const entries=[...complete().filter(x=>x.subject!=='TLE'),...programCourses];
 const report=tuveraProgress(entries,'spj',learningProgress);
 assert.equal(report.average,null);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},report,[],[{month:6,days:16,present:16,absent:0}],'Adviser'));
 const sheet=book.worksheets[0];
 for(const [index,course] of programCourses.entries()){
  const row=38+index;
  const area=report.areas[row-32];
  assert.deepEqual(area.terms,course.terms);
  assert.equal(sheet.getCell('B'+row).value,area.label);
  assert.deepEqual(['F','G','H','I'].map(col=>sheet.getCell(col+row).value),[...course.terms,null]);
 }
 assert.equal(sheet.getCell('B43').value,'General Average');
 assert.equal(sheet.getCell('I43').value,null);
 assert.equal(sheet.getCell('R9').value,0);
 assert.equal(sheet.getCell('Y9').value,null);
 assert.match(book.getWorksheet('Subject review').getCell('A1').value,/TLE/);
});

test('regular learners require TLE and scheduled SPJ subjects do not block their average',()=>{
 const scheduled=programCourses.map(course=>({...course,terms:[null,null,null]}));
 const report=tuveraProgress([...complete(),...scheduled],'regular',learningProgress);
 assert.equal(report.average,88);
 assert.equal(report.areas[6].label,'TLE');
 assert.deepEqual(report.review,[]);
 const conflicting=tuveraProgress([...complete(),...programCourses],'regular',learningProgress);
 assert.equal(conflicting.average,null);
 assert.equal(conflicting.review.length,2);
});

test('contextualized TLE follows covered terms and never substitutes a projected annual grade',async()=>{
 const entry={catalog_id:'school-tle',subject:'ICT for journalists',terms:[null,88,92]};
 const records=[...complete().filter(c=>c.subject!=='TLE'),...programCourses,entry];
 const issued={subjectId:'school-tle',memo:'Synthetic test memo',allAreas:true};
 const report=tuveraProgress(records,'spj',learningProgress,[null,issued,issued]);
 assert.deepEqual(report.areas.find(a=>a.label==='TLE'),{label:'TLE',terms:[null,88,92],final:null});
 assert.equal(report.average,null);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},report,[],[],'Adviser'));
 const sheet=book.worksheets[0];
 assert.equal(sheet.getCell('B40').value,'TLE');
 assert.deepEqual(['F40','G40','H40','I40'].map(c=>sheet.getCell(c).value),[null,88,92,null]);
 assert.equal(sheet.getCell('B44').value,'General Average');
 assert.equal(sheet.getCell('I44').value,null);
 assert.equal(sheet.getCell('B45').value,'PERFORMANCE DESCRIPTORS');
});

test('full-year average requires explicit approval, complete components and all course finals',()=>{
 const issued={subjectId:'school-tle',memo:'Synthetic test memo',allAreas:true};
 const base=complete().filter(c=>c.subject!=='TLE');
 const entries=[...base,...programCourses.map(c=>({...c,terms:[98,98,98]})),{catalog_id:'school-tle',subject:'ICT for journalists',terms:[88,88,88]}];
 const report=tuveraProgress(entries,'spj',learningProgress,[issued,issued,issued]);
 assert.equal(report.average,90);
 assert.equal(tuveraProgress(entries,'spj',learningProgress,[issued,issued,{...issued,allAreas:false}]).average,null);
 entries[0].terms[1]=null;
 assert.equal(tuveraProgress(entries,'spj',learningProgress,[issued,issued,issued]).average,null);
});

test('Tuvera maps the two pilot English courses by catalog identity after a rename',()=>{
 const english={...complete()[1],subject:'Renamed regular course'};
 const advanced={...programCourses[1],subject:'Renamed program course'};
 const entries=[english,advanced,{subject:'English 8',catalog_id:null,terms:[99,null,null]}];
 const report=tuveraProgress(entries,'spj',learningProgress);
 assert.deepEqual(report.areas.find(area=>area.label==='English').terms,english.terms);
 assert.deepEqual(report.areas.find(area=>area.label==='Advanced English').terms,advanced.terms);
 assert.deepEqual(report.review,[entries[2]]);
 assert.equal(report.average,null);
});
