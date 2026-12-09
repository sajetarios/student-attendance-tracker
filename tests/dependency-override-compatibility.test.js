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
 assert.equal(p.overrides.exceljs.unzipper,'0.12.5');
 assert.equal(p.overrides.exceljs.rimraf,undefined);
 assert.ok(!Object.keys(lock.packages).some(k=>/(^|\/)node_modules\/(rimraf|fstream)$/.test(k)));
});
