'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');

function mountTeacherLive(classes){
  let selected=null;
  const requests=[];
  const toolkit={
    getAvailableClasses:()=>classes,
    getSelectedClass(){
      if(!selected)return null;
      const [grade,section]=JSON.parse(selected);
      return {grade,section,label:classes.find(x=>x.key===selected)?.label||''};
    },
    selectClass(key){
      if(key&&!classes.some(x=>x.key===key))return false;
      selected=key||null;return true;
    }
  };
  const browser={
    AttendigoClassroomToolkit:toolkit,
    setInterval(){}
  };
  vm.runInNewContext(read('public/quickplay-live-staging.js'),{
    window:browser,
    document:{querySelector(){return null;}},
    fetch:async url=>{requests.push(String(url));return {ok:true,json:async()=>({session:null})};},
    crypto:{randomUUID:()=> 'test-id'}
  },{timeout:1500});
  return {live:browser.AttendigoQuickPlayLiveStaging,toolkit,requests};
}

test('Quiz Battle offers a visible in-game class selector with assigned classes',()=>{
  const classes=[
    {key:'["7","sapphire"]',label:'Grade 7 · Sapphire',count:33},
    {key:'["8","emerald"]',label:'Grade 8 · Emerald',count:31}
  ];
  const {live}=mountTeacherLive(classes);
  const markup=live.classSelector({game:'quiz'});
  assert.match(markup,/data-qp-class/);
  assert.match(markup,/Choose your class/);
  assert.match(markup,/Grade 7 · Sapphire/);
  assert.match(markup,/Grade 8 · Emerald/);
  assert.match(markup,/Select a class to enable the live game/);
});

test('in-game class choice synchronizes with the real Classroom Toolkit state',async()=>{
  const key='["7","sapphire"]';
  const {live,toolkit,requests}=mountTeacherLive([{key,label:'Grade 7 · Sapphire',count:33}]);
  let rendered=0;
  live.selectClass(key,{game:'quiz'},()=>{rendered++;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(toolkit.getSelectedClass().grade,'7');
  assert.equal(toolkit.getSelectedClass().section,'sapphire');
  assert.match(live.classSelector({game:'quiz'}),/Class ready for this game/);
  assert.ok(rendered>=1);
  assert.ok(requests.some(url=>url.includes('grade=7')&&url.includes('section=sapphire')));
});

test('unknown class never changes selection',()=>{
  const {live,toolkit}=mountTeacherLive([{key:'["7","sapphire"]',label:'Grade 7',count:20}]);
  live.selectClass('["9","unknown"]',{game:'quiz'},()=>{});
  assert.equal(toolkit.getSelectedClass(),null);
});

test('empty roster gives an actionable explanation rather than a blocked dialog',()=>{
  const {live}=mountTeacherLive([]);
  assert.match(live.classSelector({game:'quiz'}),/No class roster is loaded/);
  assert.match(live.classSelector({game:'quiz'}),/Teaching &amp; Classes/);
});

test('game and portal wire change events to the toolkit and class gating',()=>{
  const toolkit=read('public/classroom-toolkit.js');
  const teacherGame=read('public/quickplay-staging.js');
  const quiz=read('public/quickplay-quiz-battle-staging.js');
  const portal=read('public/portal.html');
  assert.match(toolkit,/getAvailableClasses\(\)/);
  assert.match(toolkit,/selectClass\(key\)/);
  assert.match(teacherGame,/addEventListener\('change'/);
  assert.match(teacherGame,/selectClass\(event\.target\.value,state,render\)/);
  assert.match(quiz,/classSelector\(\{game:'quiz'\}\)/);
  assert.match(quiz,/const canLaunch=classReady&&state\.approved&&validQuestions/);
  assert.match(teacherGame,/Launch the quiz to unlock Classroom View/);
  assert.match(portal,/classroom-toolkit\.js\?v=\d+/);
  assert.match(portal,/quickplay-staging\.js\?v=\d+/);
  assert.match(portal,/quickplay-live-staging\.js\?v=\d+/);
});
