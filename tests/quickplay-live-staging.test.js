'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const api=require('../quickplay-staging-routes');

test('QuickPlay class selection normalizes teacher and student class keys',()=>{
  assert.deepEqual(api.classKeys({grade:'Grade 7',section:' Sapphire '}),['7','sapphire']);
  assert.throws(()=>api.classKeys({grade:'7',section:''}),/Select an assigned class/);
});

test('QuickPlay supports five games and validates quiz durations and answer sets',()=>{
  assert.deepEqual(api.settingsFor('sprint',{}),{});
  assert.deepEqual(api.settingsFor('vote',{choices:['Agree','Disagree']}),{choices:['Agree','Disagree']});
  assert.deepEqual(api.settingsFor('detective',{secret:'Photosynthesis'}),{secret:'Photosynthesis'});
  assert.throws(()=>api.settingsFor('vote',{choices:['A']}),/two voting choices/);
  assert.throws(()=>api.settingsFor('detective',{secret:'<img>'}),/mystery word/);
  assert.throws(()=>api.settingsFor('quiz',{choices:[]}),/15, 20, 30, 45, or 60-second round/);
  assert.throws(()=>api.settingsFor('unknown-game',{choices:[]}),/supported game/);
});

test('student activity never receives the teacher-only mystery secret',()=>{
  const secret='Photosynthesis';
  const row={session_id:'session',kind:'detective',round:2,settings:{secret},
    revealed:3,score_a:0,score_b:0,expires_at:new Date()};
  const stats={counts:{correct:1,incorrect:1},responded:2,mine:'correct'};
  const student=api.publicSession(row,stats,false);
  assert.equal(student.secret,undefined);
  assert.equal(student.mask.slice(0,3),'Pho');
  assert.equal(student.revealed,false);
  assert.equal(JSON.stringify(student).includes(secret),false);
  const teacher=api.publicSession(row,{...stats,mine:null},true);
  assert.equal(teacher.secret,secret);
});

test('student live poll hides in-progress vote totals until teacher reveal',()=>{
  const row={session_id:'session',kind:'vote',round:0,
    settings:{choices:['Agree','Disagree']},score_a:0,score_b:0,revealed:0,expires_at:new Date()};
  const stats={counts:{0:17,1:12},responded:29,mine:'1'};
  const student=api.publicSession(row,stats,false);
  assert.deepEqual(student.counts,{});
  assert.equal(student.submitted,true);
  const teacher=api.publicSession(row,stats,true);
  assert.deepEqual(teacher.counts,stats.counts);
  row.revealed=1;
  assert.deepEqual(api.publicSession(row,stats,false).counts,stats.counts);
});

test('QuickPlay shell is connected to the teacher and student portals with isolated game tables',()=>{
  const root=path.join(__dirname,'..');
  const teacher=fs.readFileSync(path.join(root,'public','portal.html'),'utf8');
  const student=fs.readFileSync(path.join(root,'public','student-portal.html'),'utf8');
  const server=fs.readFileSync(path.join(root,'server.js'),'utf8');
  const migration=fs.readFileSync(path.join(root,'migrations','110_quickplay_live_games.sql'),'utf8');
  const quick=fs.readFileSync(path.join(root,'public','quickplay-staging.js'),'utf8');
  assert.match(teacher,/quickplay-live-staging\.js/);
  assert.match(student,/quickplay-student-staging\.js/);
  assert.match(server,/registerQuickPlayStagingRoutes/);
  assert.match(migration,/ROW LEVEL SECURITY/);
  assert.match(quick,/AttendigoQuickPlayLiveStaging/);
  assert.doesNotMatch(api.settingsFor.toString(),/pdf.*upload/i);
});
