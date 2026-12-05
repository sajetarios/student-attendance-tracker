'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const portal=fs.readFileSync('public/portal.html','utf8');
const js=fs.readFileSync('public/portal.js','utf8');
const ob=fs.readFileSync('public/staff-ob-ui.js','utf8');
const sw=fs.readFileSync('public/sw.js','utf8');
const server=fs.readFileSync('server.js','utf8');

test('Official Business has a dedicated navigable portal view',()=>{
 assert.match(portal,/id="officialBusinessNav"[^>]*data-view="officialBusiness"/);
 assert.match(portal,/id="officialBusinessView"/);
 assert.match(js,/officialBusinessView/);
 assert.match(js,/official-business:open/);
 assert.match(js,/officialBusinessNav'\)\.hidden = !\(teacher \|\| departmentHead\)/);
});
test('Admin has personal OB only; teachers and heads retain the dedicated module',()=>{
 assert.doesNotMatch(js,/if \(role === 'SCHOOL_ADMIN'\) return \[[^\n]*'officialBusiness'/);
 assert.match(ob,/personalAdmin\?'myGateAttendanceView':'officialBusinessView'/);
 assert.match(js,/if \(role === 'DEPARTMENT_HEAD'\) return \[[^\n]*'officialBusiness'/);
 assert.match(js,/const views = \[[^\n]*'officialBusiness'/);
 assert.match(ob,/\['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'\]/);
});
test('OB endpoints registered and cached without changing student access',()=>{
 assert.match(server,/registerStaffObRoutes\(app, pool, \{ authenticateSchoolClient, requireSchoolRoles \}\)/);
 const obAsset=portal.match(/staff-ob-ui\.js\?v=(\d+)/);
 assert.ok(obAsset&&Number(obAsset[1])>=11);
 assert.ok(sw.includes('/'+obAsset[0]));
 const obCss=portal.match(/staff-ob\.css\?v=(\d+)/);
 assert.ok(obCss&&Number(obCss[1])>=2);
 assert.ok(sw.includes('/'+obCss[0]));
 assert.match(js,/if \(role === 'GATE_KEEPER'\) return \['students'\]/);
});
