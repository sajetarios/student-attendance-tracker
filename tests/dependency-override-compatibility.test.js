'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../package.json'),lock=require('../package-lock.json');
test('security overrides are explicit at the root and all installed copies match the patched versions',()=>{
 for(const name of ['glob','rimraf']){
  const version=p.overrides[name];
  assert.equal(typeof version,'string');
  assert.equal(p.overrides.exceljs?.[name],undefined,'avoid scoped overrides that differed between npm 10 and 11');
  const copies=Object.entries(lock.packages).filter(([key])=>key.endsWith('/node_modules/'+name)||key==='node_modules/'+name);
  assert.ok(copies.length>0);
  for(const [key,info] of copies)assert.equal(info.version,version,key+' must resolve to the security-patched version');
 }
 assert.equal(p.overrides.glob,'14.0.6');
 assert.equal(p.overrides.rimraf,'6.1.4');
});
