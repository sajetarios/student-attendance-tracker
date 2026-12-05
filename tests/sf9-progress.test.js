'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Excel=require('exceljs');
const {learningProgress,workbook}=require('../sf9-report');

const curriculum=['Filipino','English','Mathematics','Science','Araling Panlipunan','Values Education','TLE','Music and Arts','Physical Education and Health'];
function complete(){return curriculum.map(subject=>({subject,terms:[86,88,90]}));}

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
