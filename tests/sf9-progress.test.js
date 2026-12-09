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
 assert.equal(book.getWorksheet('Subject review'),undefined);
});

test('missing component submissions leave the affected term and final pending',()=>{
 const entries=complete();
 entries[8].terms[1]=null;
 const report=learningProgress(entries);
 assert.deepEqual(report.areas[7].terms,[86,null,90]);
 assert.equal(report.areas[7].final,null);
 assert.equal(report.average,null);
});

test('fixed three-term SF9 reference is stable under subject reorder and intervention additions',()=>{
 const entries=complete().map(row=>({...row,terms:[92,94,96]}));
 entries.find(row=>row.subject==='English').terms=[87,75,100];
 entries.find(row=>row.subject==='Mathematics').terms=[81,94,92];
 entries.push(
  {subject:'ARAL Reading',subjectCategory:'LEARNING_INTERVENTION',terms:[60,60,60]},
  {subject:'Homeroom Guidance',subjectCategory:'GUIDANCE_PROGRAM',terms:[60,60,60]}
 );
 const report=learningProgress(entries.toReversed());
 assert.deepEqual(report.areas.slice(0,8).map(area=>area.final),[94,87,89,94,94,94,94,94]);
 assert.equal(report.average,93);
 assert.equal(report.honors.eligible,true);
 assert.equal(report.honors.lowestAcademicGrade,87);
 assert.deepEqual(report.review,[]);
 entries.find(row=>row.subject==='English').terms[1]=null;
 const incomplete=learningProgress(entries);
 assert.deepEqual(incomplete.areas[1].terms,[87,null,100]);
 assert.equal(incomplete.areas[1].final,null);
 assert.equal(incomplete.average,null);
 assert.equal(incomplete.honors.status,'PENDING');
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

test('SPJ draft retains TLE and Journalism, excludes Advanced English and keeps term 3 blank in Excel',async()=>{
 const entries=[...complete().filter(x=>x.subject!=='TLE'),...programCourses];
 const report=tuveraProgress(entries,'spj',learningProgress);
 assert.equal(report.average,null);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},report,[],[{month:6,days:16,present:16,absent:0}],'Adviser'));
 const sheet=book.worksheets[0];
 assert.equal(report.areas[6].label,'TLE');
 assert.deepEqual(report.areas[6].terms,[null,null,null]);
 assert.equal(sheet.getCell('B38').value,'TLE');
 assert.deepEqual(['F','G','H','I'].map(col=>sheet.getCell(col+'38').value),[null,null,null,null]);
 const journalism=report.areas[7];
 assert.equal(journalism.label,'Journalism 8');
 assert.deepEqual(journalism.terms,programCourses[0].terms);
 assert.equal(sheet.getCell('B39').value,journalism.label);
 assert.deepEqual(['F','G','H','I'].map(col=>sheet.getCell(col+'39').value),[...programCourses[0].terms,null]);
 assert.equal(report.areas.some(a=>a.label==='Advanced English'),false);
 for(let row=32;row<=43;row++)assert.notEqual(sheet.getCell('B'+row).value,'Advanced English');
 assert.equal(sheet.getCell('B43').value,'General Average');
 assert.equal(sheet.getCell('I43').value,null);
 assert.equal(sheet.getCell('R9').value,0);
 assert.equal(sheet.getCell('Y9').value,null);
 assert.match(report.notice,/TLE/);
 assert.equal(book.getWorksheet('Subject review'),undefined);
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

test('Tuvera maps the two pilot English courses by catalog identity after a rename',()=>{
 const english={...complete()[1],subject:'Renamed regular course'};
 const advanced={...programCourses[1],subject:'Renamed program course'};
 const entries=[english,advanced,{subject:'English 8',catalog_id:null,terms:[99,null,null]}];
 const report=tuveraProgress(entries,'spj',learningProgress);
 assert.deepEqual(report.areas.find(area=>area.label==='English').terms,english.terms);
 assert.equal(report.areas.some(area=>area.label==='Advanced English'),false);
 assert.deepEqual(advanced.terms,programCourses[1].terms,'the source academic record is not changed');
 assert.deepEqual(report.review,[entries[2]]);
 assert.equal(report.average,null);
});

test('SPJ preview and main Excel sheet show scheduled program subjects before submission',async()=>{
 const scheduled=programCourses.map(course=>({...course,terms:[null,null,null]}));
 const progress=tuveraProgress(scheduled,'spj',learningProgress);
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},progress,[],[],'Adviser'));
 const sheet=book.worksheets[0];
 for(const [index,label] of ['TLE','Journalism 8'].entries()){
  const row=38+index;
  assert.equal(progress.areas[row-32].label,label);
  assert.equal(sheet.getCell('B'+row).value,label);
  for(const col of 'FGHI')assert.equal(sheet.getCell(col+row).value,null);
 }
 assert.deepEqual(progress.review,[]);
 assert.equal(progress.average,null);
});

test('SPJ draft preserves a submitted TLE grade while withholding an unresolved general average',()=>{
 const entries=[...complete(),...programCourses];
 const report=tuveraProgress(entries,'spj',learningProgress);
 assert.deepEqual(report.areas.find(a=>a.label==='TLE').terms,[86,88,90]);
 assert.equal(report.areas.find(a=>a.label==='TLE').final,88);
 assert.ok(report.review.some(a=>a.subject==='TLE'));
 assert.equal(report.areas.some(a=>a.label==='Advanced English'),false);
 assert.equal(report.average,null);
 assert.match(report.notice,/TLE/);
});

test('SF9 workbook uses the verified printed adviser and school-head fields without changing draft status',async()=>{
 const book=new Excel.Workbook();
 await book.xlsx.load(await workbook({},learningProgress(complete()),[],[],'Sample Adviser','Sample Principal','Principal II'));
 const s=book.worksheets[0];
 for(const cell of ['H27','X40'])assert.equal(s.getCell(cell).value,'Sample Adviser');
 for(const cell of ['B27','Q41']){assert.equal(s.getCell(cell).value,'Sample Principal — Principal II');assert.equal(s.getCell(cell).alignment.shrinkToFit,true);}
 assert.match(s.getCell('B14').value,/DRAFT/);
 const missing=new Excel.Workbook();
 await missing.xlsx.load(await workbook({},learningProgress(complete()),[],[],'Sample Adviser'));
 assert.equal(missing.worksheets[0].getCell('B27').value,null);
 assert.equal(missing.worksheets[0].getCell('Q41').value,null);
});

test('SF9 reuses the school-wide signatory pair only with a unique active Principal',async()=>{
 const {reportSignatories}=require('../sf9-report');
 let rows=[{display_name:'School Principal'}],defaults=[{approvedBy:'Sample Principal',approvedPosition:'Principal II'}],calls=0;
 const client={query:async(sql,params)=>{
  assert.deepEqual(params,['fictional-school']);
  if(sql.includes('FROM school_users')){assert.match(sql,/school_id=\$1 AND role='PRINCIPAL' AND active=TRUE/);return {rows};}
  assert.match(sql,/FROM staff_form48_school_defaults WHERE school_id=\$1/);
  calls++;
  return {rows:defaults};
 }};
 const read=()=>reportSignatories(client,'fictional-school','Sample Adviser');
 const expected={adviser:'Sample Adviser',schoolHead:'Sample Principal',schoolHeadPosition:'Principal II',schoolHeadStatus:'assigned'};
 assert.deepEqual(await read(),expected);
 rows=[{display_name:'Sample Principal'}];assert.deepEqual(await read(),expected);
 rows=[{display_name:'Different Principal'}];assert.deepEqual(await read(),{...expected,schoolHead:null,schoolHeadPosition:null,schoolHeadStatus:'conflict'});
 defaults=[];rows=[{display_name:'School Principal'}];assert.deepEqual(await read(),{...expected,schoolHead:null,schoolHeadPosition:null,schoolHeadStatus:'missing_identity'});
 rows=[{display_name:'Sample Principal'}];assert.deepEqual(await read(),{...expected,schoolHeadPosition:null,schoolHeadStatus:'missing_position'});
 defaults=[{approvedBy:'School Principal',approvedPosition:'Principal II'}];rows=[{display_name:'School Principal'}];assert.equal((await read()).schoolHeadStatus,'missing_identity');
 const priorCalls=calls;
 rows=[];assert.equal((await read()).schoolHeadStatus,'missing');
 rows=[{display_name:'A'},{display_name:'B'}];assert.deepEqual(await read(),{...expected,schoolHead:null,schoolHeadPosition:null,schoolHeadStatus:'ambiguous'});
 assert.equal(calls,priorCalls);
});
