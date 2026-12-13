'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const js=fs.readFileSync('public/principal-dashboard.js','utf8');
const css=fs.readFileSync('public/principal-dashboard.css','utf8');
test('both suspension workflows use explicit staged personnel selection and confirm/cancel',()=>{
 assert.match(js,/function essentialPicker\(select\)/);
 assert.match(js,/select\.hidden=true/);
 assert.match(js,/draft=new Set\(committed\(\)\.map/);
 assert.match(js,/confirm\.addEventListener\('click',\(\)=>\{for\(const option of select\.options\)option\.selected=draft\.has\(option\.value\)/);
 assert.match(js,/cancel\.addEventListener\('click',\(\)=>close\(\)\)/);
 assert.match(js,/const picker=essentialPicker\(essential\)/);
 assert.match(js,/const picker=essentialPicker\(f\.essential\)/);
 assert.match(js,/staffAffected&&picker\.isOpen\(\)/);
 assert.match(js,/!picker\.isReady\(\)\|\|picker\.isOpen\(\)/);
 assert.match(js,/data\.getAll\('essential'\)\.join/);
 assert.match(css,/essential-picker-field>select\[hidden\]\{display:none!important\}/);
});
