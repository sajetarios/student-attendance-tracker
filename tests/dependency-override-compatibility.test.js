'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../package.json'),lock=require('../package-lock.json');
test('retain the audited Excel dependency fixes and eliminate the old ZIP dependency chain',()=>{
 for(const name of ['glob','unzipper']){
  const version=p.overrides.exceljs[name];
  assert.equal(typeof version,'string');
  const copies=Object.entries(lock.packages).filter(([key])=>key.endsWith('/node_modules/'+name)||key==='node_modules/'+name);
  assert.ok(copies.length>0);
  for(const [key,info] of copies)assert.equal(info.version,version,key+' must match its audited override');
 }
 assert.equal(p.overrides.exceljs.glob,'14.0.6');
 // GHSA-2756-j7rr-9464: the vulnerable <=0.12.3 release must not return.
 assert.equal(p.overrides.exceljs.unzipper,'0.12.5');
 assert.equal(lock.packages['node_modules/unzipper'].dependencies['fs-extra'],'11.3.1');
 assert.equal(lock.packages['node_modules/fs-extra'].version,'11.3.1');
 assert.equal(p.overrides.exceljs.rimraf,undefined);
 assert.ok(!Object.keys(lock.packages).some(k=>/(^|\/)node_modules\/(rimraf|fstream)$/.test(k)));
});

test('ExcelJS streaming reader remains compatible with the patched ZIP dependency',async()=>{
 const Excel=require('exceljs');
 const {Readable}=require('node:stream');
 const workbook=new Excel.Workbook();
 const sheet=workbook.addWorksheet('Synthetic grades');
 sheet.addRow(['Learner','Grade']);
 sheet.addRow(['Synthetic learner',91]);
 const bytes=Buffer.from(await workbook.xlsx.writeBuffer());
 const reader=new Excel.stream.xlsx.WorkbookReader(Readable.from([bytes]),{sharedStrings:'cache',styles:'cache',worksheets:'emit'});
 const values=[];
 for await(const worksheet of reader){for await(const row of worksheet)values.push(row.values.slice(1));}
 assert.deepEqual(values,[['Learner','Grade'],['Synthetic learner',91]]);
});
