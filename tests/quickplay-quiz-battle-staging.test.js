'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {packs,validate}=require('../quickplay-quiz-staging');
const {settingsFor,publicSession}=require('../quickplay-staging-routes');
const root=path.join(__dirname,'..');

test('ready-made Quiz Battle packs are complete and unambiguous',()=>{
  assert.ok(packs.length>=3);
  for(const pack of packs){
    assert.equal(pack.questions.length,5,pack.id);
    assert.deepEqual(validate(pack.questions),pack.questions,pack.id);
    for(const q of pack.questions){
      assert.equal(q.choices.length,4);
      assert.ok(Number.isInteger(q.correctIndex));
      assert.ok(q.explanation.length>10);
    }
  }
});

test('server rejects incomplete questions, copied answer choices and unauthorized durations',()=>{
  const questions=packs[0].questions.slice(0,3);
  assert.deepEqual(settingsFor('quiz',{questions,durationSeconds:20}).questions,questions);
  assert.throws(()=>settingsFor('quiz',{questions,durationSeconds:999}),/15, 20, 30, 45, or 60/);
  assert.throws(()=>settingsFor('quiz',{questions:[],durationSeconds:20}),/1 to 100/);
  assert.throws(()=>settingsFor('quiz',{questions:[...questions.slice(0,2),{...questions[2],choices:['same','same','same','same']}],durationSeconds:20}),/distinct/);
  assert.throws(()=>settingsFor('quiz',{questions:[...questions.slice(0,2),{...questions[2],correctIndex:4}],durationSeconds:20}),/correct answer/);
});

function row(override={}){
  return {
    session_id:'test-quiz',kind:'quiz',round:0,question_started_at:null,revealed:0,
    settings:{questions:packs[0].questions.slice(0,3),durationSeconds:20},
    expires_at:new Date(Date.now()+120000),score_a:0,score_b:0,...override
  };
}
const stats={
  counts:{'0':5,'1':7,'2':3},responded:15,mine:'1',myTeam:0,myScore:0,teamScores:[0,0]
};

test('waiting student sees no question or answer key before the teacher starts',()=>{
  const student=publicSession(row(),stats,false);
  assert.equal(student.quiz.question,null);
  assert.equal(student.quiz.startedAt,null);
  assert.equal(JSON.stringify(student).includes('correctIndex'),false);
});

test('live student sees choices but not the correct answer or response distribution',()=>{
  const active=row({question_started_at:new Date()});
  const student=publicSession(active,stats,false);
  assert.equal(student.quiz.question.choices.length,4);
  assert.equal(student.quiz.question.correctIndex,undefined);
  assert.equal(student.quiz.question.explanation,undefined);
  assert.deepEqual(student.counts,{});
  assert.deepEqual(student.quiz.counts,{});
  assert.equal(student.quiz.myCorrect,undefined);
  const teacher=publicSession(active,stats,true);
  assert.ok(Number.isInteger(teacher.quiz.question.correctIndex));
});

test('reveal shows correct answer and team points, then final summary',()=>{
  const active=row({revealed:1,question_started_at:new Date()});
  const student=publicSession(active,{...stats,teamScores:[3,2]},false);
  assert.equal(student.quiz.question.correctIndex,packs[0].questions[0].correctIndex);
  assert.deepEqual(student.quiz.scores,[3,2]);
  assert.deepEqual(student.quiz.counts,stats.counts);
  assert.equal(student.quiz.myCorrect,Number(stats.mine)===packs[0].questions[0].correctIndex);
  const final=publicSession(row({round:3,revealed:1}),{...stats,teamScores:[8,7]},false);
  assert.equal(final.quiz.finished,true);
  assert.equal(final.quiz.question,null);
  assert.deepEqual(final.quiz.scores,[8,7]);
});

test('student, teacher, and migration assets are connected in staging',()=>{
  const teacher=fs.readFileSync(path.join(root,'public/portal.html'),'utf8');
  const student=fs.readFileSync(path.join(root,'public/student-portal.html'),'utf8');
  const game=fs.readFileSync(path.join(root,'public/quickplay-staging.js'),'utf8');
  const studentGame=fs.readFileSync(path.join(root,'public/quickplay-student-staging.js'),'utf8');
  const migration=fs.readFileSync(path.join(root,'migrations/111_quickplay_quiz_battle.sql'),'utf8');
  const migrationRunner=fs.readFileSync(path.join(root,'scripts/migrate.js'),'utf8');
  assert.match(teacher,/quickplay-quiz-battle-staging\.js/);
  assert.match(student,/quickplay-student-staging\.js\?v=\d+/);
  assert.match(game,/id:'quiz'/);
  assert.match(studentGame,/function quizMarkup/);
  assert.match(migration,/quickplay_live_sessions_kind_check/);
  assert.match(migration,/question_started_at/);
  assert.match(migrationRunner,/111_quickplay_quiz_battle\.sql/);
});

test('anonymous leaderboard ranks ties, hides student identifiers, and retains personal rank',()=>{
 const {rankQuizPlayers,publicSession}=require('../quickplay-staging-routes');
 const summary=rankQuizPlayers([{student_id:'private-a',points:4,answered:4},{student_id:'private-b',points:4,answered:4},{student_id:'private-c',points:2,answered:4}],'session','private-c');
 assert.deepEqual(summary.leaderboard.map(p=>p.rank),[1,1,3]);
 assert.equal(summary.myRank,3);
 assert.ok(!JSON.stringify(summary).includes('private-'));
 const hidden=publicSession(row({question_started_at:new Date()}),{...stats,...summary},false);
 assert.deepEqual(hidden.quiz.leaderboard,[]);
 const revealed=publicSession(row({question_started_at:new Date(),revealed:1}),{...stats,...summary},false);
 assert.equal(revealed.quiz.leaderboard.length,3);
});
test('quiz settings accept ten questions and sixty seconds',()=>{
 const items=Array.from({length:10},(_,i)=>({...packs[0].questions[i%5]}));
 assert.equal(settingsFor('quiz',{questions:items,durationSeconds:60}).questions.length,10);
});

test('long assessments accept 100 items, reject 101 and retain expanded question timers',()=>{
 const items=Array.from({length:100},(_,i)=>({...packs[0].questions[0],prompt:'Assessment item '+(i+1)}));
 assert.equal(validate(items).length,100);
 assert.throws(()=>validate([...items,items[0]]),/1 to 100/);
 assert.equal(settingsFor('quiz',{questions:items,durationSeconds:120}).durationSeconds,120);
});

test('Quiz Studio has an adaptive workspace, private answer cards, and multi-page batching controls',()=>{
 const script=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.js'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../public/quickplay-quiz-battle-staging.css'),'utf8');
 assert.match(script,/qb-studio-layout/);
 assert.match(script,/qb-studio-overview/);
 assert.match(script,/quiz-pdf-all/);
 assert.match(script,/engine\.smartGroups\(analysis,mode\)/);
 assert.match(script,/group\.kind==='text'\?10:5/);
 assert.match(script,/state\.review\?'qb-private-choices':'qb-option-preview'/);
 assert.match(script,/state\.review\?' data-correct=/);
 assert.match(css,/grid-template-areas:"workspace summary" "review review"/);
});

test('PDF question count is visible from upload onward and fresh online assets bypass stale cache',()=>{
 const read=p=>fs.readFileSync(path.join(root,p),'utf8');
 const script=read('public/quickplay-quiz-battle-staging.js'),portal=read('public/portal.html'),sw=read('public/sw.js');
 assert.match(script,/steps\+\(step<4\?settings:''\)/);
 assert.match(script,/Cloudflare · One-click generation/);
 assert.match(script,/data-qb-count/);
 assert.ok(Number(portal.match(/quickplay-visual-pdf-staging\.js\?v=(\d+)/)?.[1])>=10,'load the smart-crop engine or newer');
 assert.ok(Number(portal.match(/quickplay-quiz-battle-staging\.js\?v=(\d+)/)?.[1])>=24,'load the smart-crop review interface or newer');
 assert.match(script,/quickplay-quiz-battle-staging\.css\?v=17/);
 const cacheRelease=sw.match(/const CACHE = "attendigo-v(\d+)-[a-z0-9-]+";/);
 assert.ok(cacheRelease&&Number(cacheRelease[1])>=538,"QuickPlay requires a versioned cache at release 538 or newer");
 const gate=sw.indexOf('if (/^\\/quickplay-');
 const fallback=sw.indexOf('caches.match(request).then(cached');
 assert.ok(gate>=0&&fallback>gate,'QuickPlay refresh must run before generic cache-first handler');
 const section=sw.slice(gate,sw.indexOf('// Native iOS form styling',gate));
 assert.match(section,/fetch\(request, \{ cache: "no-store" \}\)/);
 assert.match(section,/caches\.match\(request\)/);
 assert.doesNotMatch(section,/ignoreSearch/);
 assert.match(sw,/classroom-toolkit\.js\?v=8/);
});
