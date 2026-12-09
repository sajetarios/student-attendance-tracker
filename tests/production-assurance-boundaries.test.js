'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../server.js'),'utf8');
const sf9=fs.readFileSync(require('node:path').join(__dirname,'../sf9-report.js'),'utf8');
test('GPS document policy allows only the three existing staff location pages',()=>{
 const policy=source.match(/const locationPage = (\[[^\n]+?\])\.includes\(req\.path\);/);
 assert.ok(policy,'explicit document allowlist');
 const paths=JSON.parse(policy[1].replace(/'/g,'"'));
 assert.deepEqual(paths,['/portal.html','/principal.html','/staff-lunch-checkin.html']);
 for(const denied of ['/','/student-portal.html','/parent-portal.html','/api/staff-attendance/lunch','/offline-dashboard.html','/portal.html/other'])assert.equal(paths.includes(denied),false);
 assert.ok(source.includes("geolocation=' + (locationPage ? '(self)' : '()')"));
});
test('SPJ parent sharing never falls back to raw ECR entries when visible grades are missing',()=>{
 assert.match(sf9,/const shareSource=program==='spj'\|\|progress\.areas\.some/);
 assert.match(sf9,/\? progress\.areas\.map\(a=>\(\{subject:a\.label,terms:a\.terms\}\)\)/);
});
