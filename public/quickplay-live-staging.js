/* AttendiGo QuickPlay staging: teacher-side live Student Portal synchronization. */
(function(){
'use strict';
const BASE='/api/teacher/quickplay/live';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let live=null,loading=false,error='',seen='',polling=false,activeClass='',generation=0;
const currentClass=()=>window.AttendigoClassroomToolkit?.getSelectedClass?.()||null;
const identity=c=>c?JSON.stringify([c.grade,c.section]):'';
function classSelector(state,compact=false){
  const classes=window.AttendigoClassroomToolkit?.getAvailableClasses?.()||[];
  const current=identity(currentClass());
  const inProgress=Boolean(same(state));
  if(!classes.length){
    return '<div class="qp-class-empty" role="status"><strong>No class roster is loaded.</strong> '+
      'Open Teaching &amp; Classes and load your assigned class list first.</div>';
  }
  const options=classes.map(item=>'<option value="'+esc(item.key)+'"'+
    (item.key===current?' selected':'')+'>'+
    esc(item.label)+' ('+Number(item.count||0)+' students)</option>').join('');
  return '<label class="qp-class-field'+(compact?' qp-class-compact':'')+'">'+
   '<span class="qp-class-label">'+(compact?'Choose class':'1. Choose your class')+'</span>'+
   '<select class="qp-input qp-class-select" data-qp-class aria-label="Class for QuickPlay"'+
     (inProgress?' disabled':'')+'>'+
   '<option value="">Select your class…</option>'+options+'</select>'+
   '<small>'+(inProgress?'End the live activity to switch classes.':
     current?'✓ Class ready for this game':'Select a class to enable the live game.')+'</small></label>';
}
function selectClass(key,state,render){
  if(same(state)){error='End the current live game before changing classes.';render();return;}
  const ok=window.AttendigoClassroomToolkit?.selectClass?.(key);
  if(!ok){error='This class is unavailable. Refresh your assigned class list.';render();return;}
  generation++;activeClass='';live=null;seen='';error='';
  render();
  void refresh(state,render);
}
async function api(path,method,body){
  const options={method:method||'GET',credentials:'same-origin',cache:'no-store',headers:{}};
  if(body){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  const response=await fetch(path,options);
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'Could not connect to the classroom game.');
  return data;
}
function same(state){return live&&state.game===live.kind;}
function sync(state){
  if(!same(state))return;
  if(state.game==='vote'){
    state.vote.started=true;
    state.vote.labels=(live.choices||state.vote.labels).slice();
    state.vote.votes=[live.counts?.['0']||0,live.counts?.['1']||0];
    state.vote.revealed=!!live.revealed;
  }
  if(state.game==='sprint'){
    state.sprint.scores=(live.scores||[0,0]).slice();
    state.sprint.round=live.round+1;
  }
  if(state.game==='detective'){
    state.detective.started=true;
    state.detective.secret=live.secret||state.detective.secret;
    state.detective.revealed=Number(live.revealCount||0);
  }
}
function panel(state,game){
  const cls=currentClass();
  const attached=same(state);
  const canStart=!!cls&&(game.id!=='detective'||!!state.detective.secret?.trim())&&
      (game.id!=='vote'||state.vote.labels.every(x=>!!x.trim()))&&
      (game.id!=='quiz'||!!window.AttendigoQuizBattleStaging?.ready());
  const header='<span class="qp-live-eyebrow">STUDENT PORTAL</span>'+
    '<h3>Play together</h3>';
  const classroom=cls?(game.id==='quiz'?'<p class="qp-live-class">✓ '+esc(cls.label)+'</p>':''):
    (game.id==='quiz'?
      '<p class="qp-screen-notice">Choose a class in the quiz setup area to unlock Launch.</p>':
      '<p class="qp-screen-notice">Choose a class above to launch a live game.</p>');
  const status=error?'<p class="qp-live-error" role="status">'+esc(error)+'</p>':'';
  const content=attached?
    '<span class="qp-live-pill">● LIVE FOR STUDENTS</span>'+
    '<p><strong>'+Number(live.responded||0)+'</strong> student'+(live.responded===1?'':'s')+
    ' responded in this round.</p>'+
    (game.id==='quiz'?'<p class="qp-small">Questions, answer checking, and team scores are synchronized automatically.</p>':
    game.id==='vote'?'<p class="qp-small">Votes appear automatically. Use Reveal to show the results.</p>':
    game.id==='sprint'?'<p class="qp-small">Students see the moving race and can tap Ready.</p>':
    game.id==='detective'?'<p class="qp-small">Guesses stay private. Correct guesses: '+
      Number(live.counts?.correct||0)+'</p>':
      '<p class="qp-small">Spin the wheel to publish each challenge.</p>')+
    (game.id==='quiz'&&live.quiz?.finished?'':'<button type="button" class="qp-btn qp-full qp-live-end" data-qp="live-end">End student game</button>'):
    (game.id==='quiz'?'<p>Choose your quiz in the large game area, then tap Launch live Quiz Battle.</p>':'<p>Students join from their own portal.</p>')+
    (live&&live.kind!==game.id?'<p class="qp-small">Another game is still live. Starting this one will replace it.</p>':'')+
    (game.id==='quiz'?'':('<button type="button" class="qp-btn qp-btn-primary qp-full" data-qp="live-start"'+
    (!canStart||loading?' disabled':'')+'>'+
    (loading?'Connecting…':'Start live for students')+'</button>'));
  return '<section class="qp-info qp-live-panel">'+header+
    (game.id==='quiz'?'':classSelector(state,true))+
    classroom+content+status+'</section>';
}
async function refresh(state,render){
  const cls=currentClass();
  if(!cls||!state?.game){if(activeClass){activeClass='';live=null;seen='';}return;}
  const key=identity(cls);
  if(activeClass!==key){activeClass=key;live=null;seen='';generation++;}
  if(polling||loading)return;
  const gen=generation;polling=true;
  try{
    const url=BASE+'?grade='+encodeURIComponent(cls.grade)+'&section='+encodeURIComponent(cls.section);
    const result=await api(url);
    if(gen!==generation||!state.game)return;
    const next=result.session||null;
    const signature=JSON.stringify(next);
    if(signature!==seen){
      seen=signature;live=next;error='';sync(state);render();
    }
  }catch(e){if(gen===generation&&error!==e.message){error=e.message;render();}}
  finally{polling=false;}
}
async function start(state,render){
  const cls=currentClass();
  if(!cls){error='Choose an assigned class before launching a live game.';render();return;}
  const request={operationId:crypto.randomUUID(),grade:cls.grade,section:cls.section,kind:state.game};
  if(state.game==='vote')request.choices=state.vote.labels;
  if(state.game==='detective')request.secret=state.detective.secret;
  if(state.game==='quiz'){
    try{Object.assign(request,window.AttendigoQuizBattleStaging.payload());}
    catch(e){error=e.message;render();return;}
  }
  error='';loading=true;render();
  const gen=++generation;
  activeClass=identity(cls);
  try{
    const result=await api(BASE,'POST',request);
    if(gen!==generation)return;
    live=result.session;seen=JSON.stringify(live);
    sync(state);render();
    if(state.game==='wheel'&&state.wheel.selected>=0)void control('spin',state,render,{index:state.wheel.selected});
  }catch(e){if(gen===generation){error=e.message;render();}}
  finally{if(gen===generation){loading=false;render();}}
}
async function control(action,state,render,extra={}){
  if(!same(state)||!live?.id)return;
  const id=live.id,gen=generation;
  try{
    const result=await api(BASE+'/'+encodeURIComponent(id)+'/action','POST',{action,...extra});
    if(gen!==generation)return;
    if(result.closed){live=null;seen='';}
    else if(result.session){live=result.session;seen=JSON.stringify(live);sync(state);}
    error='';if(state.game)render();
  }catch(e){
    if(gen!==generation)return;
    error=e.message;render();
    void refresh(state,render);
  }
}
async function end(state,render){
  if(!live?.id)return;
  const id=live.id;
  live=null;seen='';generation++;
  if(state?.game)render();
  try{await api(BASE+'/'+encodeURIComponent(id)+'/action','POST',{action:'close'});}
  catch(e){error='Could not end the student session: '+e.message;if(state?.game)render();}
}
function handle(action,state,render){
  if(action==='live-start')void start(state,render);
  if(action==='live-end')void end(state,render);
  if(action==='live-retry')void refresh(state,render);
}
function onRender(state,render){
  // Automatic polling only while the teacher has the games overlay open.
  if(!state?.game)return;
  if(!activeClass&&currentClass())void refresh(state,render);
}
let stateGetter=null,renderer=null;
window.setInterval(()=>{
  const dialog=document.querySelector('dialog.qp-dialog[open]');
  if(dialog&&stateGetter&&renderer)void refresh(stateGetter(),renderer);
},2500);
window.AttendigoQuickPlayLiveStaging={
  panel,handle,control,end,onRender,classSelector,selectClass,
  resetPrivate(){generation++;live=null;seen='';activeClass='';loading=false;polling=false;error='';},
  attach(getState,render){stateGetter=getState;renderer=render;},
  active(state){return !!same(state)},
  session(){return live;}
};
})();
