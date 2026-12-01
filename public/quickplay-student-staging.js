/* AttendiGo Staging QuickPlay: Student Portal participation. Server scopes each game to the authenticated class. */
(function(){
'use strict';
if(window.AttendigoStudentQuickPlayStaging)return;
const BASE='/api/student/quickplay/live';
const names={wheel:'Mystery Wheel',sprint:'Team Sprint',vote:'This or That',detective:'Word Detective'};
const icons={wheel:'🎡',sprint:'🚀',vote:'⚡',detective:'🕵️'};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let sessions=[],signature='',opened='',fetching=false,sending=false,warning='',feedback='',seen=new Set();
const attempts=new Map();
const host=document.querySelector('.student-page');
if(!host)return;
const banner=document.createElement('section');
banner.className='qps-banner';banner.hidden=true;banner.setAttribute('aria-label','Live classroom game');
const heading=host.querySelector('.student-header');
if(heading)heading.insertAdjacentElement('afterend',banner);
else host.prepend(banner);
const dialog=document.createElement('dialog');
dialog.className='qps-dialog';dialog.setAttribute('aria-label','Live game activity');
document.body.append(dialog);
const style=document.createElement('link');
style.rel='stylesheet';style.href='/quickplay-student-staging.css?v=1';document.head.append(style);
function activity(){return sessions.find(s=>s.id===opened)||null;}
async function api(path,method,body){
  const options={method:method||'GET',credentials:'same-origin',cache:'no-store',headers:{}};
  if(body){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  const res=await fetch(path,options);
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw new Error(data.error||'Could not connect to your classroom game.');
  return data;
}
function lastSession(){return sessions[0]||null;}
function renderBanner(){
  const game=lastSession();
  banner.hidden=!game;
  if(!game)return;
  const markup='<span class="qps-banner-icon" aria-hidden="true">'+icons[game.kind]+'</span>'+
    '<div class="qps-banner-copy"><span class="qps-banner-eyebrow">● LIVE NOW · CLASSROOM GAME</span>'+
    '<strong>'+esc(names[game.kind])+'</strong><span>From '+esc(game.teacherName||'your teacher')+
    ' · Tap to join your class.</span></div>'+
    '<button type="button" class="qps-btn qps-btn-primary" data-qps-open="'+esc(game.id)+'">Join game →</button>';
  if(banner.dataset.signature!==markup){
    banner.innerHTML=markup;
    banner.dataset.signature=markup;
    if(!seen.has(game.id)){
      seen.add(game.id);banner.classList.remove('qps-appear');
      void banner.offsetWidth;banner.classList.add('qps-appear');
    }
  }
}
function voteMarkup(s){
  const counts=[Number(s.counts?.['0']||0),Number(s.counts?.['1']||0)];
  const total=counts[0]+counts[1],pct=counts.map(n=>total?Math.round(100*n/total):0);
  const my=s.myAnswer;
  const choices=(s.choices||['A','B']);
  if(s.revealed){
    return '<p class="qps-description">The class has voted! Here are the final results.</p>'+
      '<div class="qps-result-bars">'+choices.map((label,i)=>
      '<div class="qps-result-row"><span>'+esc(label)+'</span><strong>'+pct[i]+'%</strong>'+
      '<div class="qps-track'+(i?' orange':'')+'"><span style="width:'+pct[i]+'%"></span></div></div>').join('')+
      '</div><div class="qps-winner">✨ '+total+' vote'+(total===1?'':'s')+' counted · Discuss your choice!</div>';
  }
  if(s.submitted)return '<div class="qps-success">✓ Vote received! The teacher will reveal the results.</div>';
  return '<p class="qps-description">Pick your answer. Your choice counts automatically!</p>'+
    '<div class="qps-choices">'+choices.map((label,i)=>
    '<button type="button" class="qps-choice" data-qps-choice="'+i+'" data-side="'+i+'"'+
    (sending?' disabled':'')+' aria-pressed="'+(my===String(i))+'">'+
    '<span class="qps-choice-label">OPTION '+(i?'B':'A')+'</span>'+esc(label)+'</button>').join('')+'</div>';
}
function sprintMarkup(s){
  const scores=s.scores||[0,0];
  const lanes='<div class="qps-race">'+scores.map((n,i)=>{
    const pct=8+Math.min(n,5)/5*82;
    return '<div class="qps-lane"><div class="qps-lane-label"><span>'+(i?'🟠 Team Sunset':'🔵 Team Ocean')+
      '</span><strong>'+n+'/5</strong></div><div class="qps-lane-track">'+
      '<span class="qps-lane-runner" style="left:'+pct+'%" aria-hidden="true">'+(i?'🚗':'🚀')+'</span></div></div>';
  }).join('')+'</div>';
  const done=scores.some(n=>n>=5);
  return lanes+(done?'<div class="qps-winner">🏆 Race finished! Great effort, teams.</div>':
    s.submitted?'<div class="qps-success">✓ Participation recorded. Watch your team move!</div>':
    '<p class="qps-description">Answer your teacher aloud, then tap Ready to record participation.</p>'+
    '<button type="button" class="qps-btn qps-btn-primary" data-qps-ready '+(sending?'disabled':'')+'>🙋 I participated</button>');
}
function wheelMarkup(s){
  if(!s.challenge)return '<p class="qps-description">Your teacher is spinning the challenge wheel. Watch the classroom screen for the result.</p>'+
    '<div class="qps-winner">🎡 A challenge is coming!</div>';
  return '<p class="qps-game-prompt">'+esc(s.challenge)+'</p>'+
    (s.submitted?'<div class="qps-success">✓ Ready! Your participation has been counted.</div>':
    '<p class="qps-description">Complete this challenge with your class, then tap Ready.</p>'+
    '<button type="button" class="qps-btn qps-btn-primary" data-qps-ready '+(sending?'disabled':'')+'>✅ Challenge completed</button>');
}
function detectiveMarkup(s){
  const tiles=Array.from(s.mask||'').map(ch=>ch===' '?
    '<span class="qps-word-tile space" aria-label="Space"></span>':
    '<span class="qps-word-tile'+(ch==='□'?'':' revealed')+'">'+esc(ch==='□'?'?':ch)+'</span>').join('');
  const solved=s.revealed;
  let form='';
  if(solved)form='<div class="qps-winner">🔓 Mystery revealed! Well done.</div>';
  else if(s.submitted){
    form='<div class="qps-success">'+(s.myAnswer==='correct'?'🎉 Correct guess!':'✓ Guess received. Look for more clues!')+'</div>';
  }else{
    form='<p class="qps-description">Guess the lesson word. Your answer is private—only the outcome is counted.</p>'+
      '<form data-qps-form><label class="qps-field">Your guess'+
      '<input name="guess" class="qps-input" maxlength="40" required placeholder="Enter your guess" autocomplete="off"></label>'+
      '<button type="submit" class="qps-btn qps-btn-primary" '+(sending?'disabled':'')+'>Submit guess</button></form>';
  }
  return '<div class="qps-word-mask" aria-label="Hidden word">'+tiles+'</div>'+form;
}
function detailMarkup(s){
  const content={wheel:wheelMarkup,sprint:sprintMarkup,vote:voteMarkup,detective:detectiveMarkup}[s.kind](s);
  return '<div class="qps-dialog-header"><div><small>ATTENDIGO · LIVE CLASSROOM GAME</small>'+
    '<h2>'+icons[s.kind]+' '+esc(names[s.kind])+'</h2></div>'+
    '<button type="button" data-qps-close>✕ Close</button></div>'+
    '<div class="qps-content"><span class="qps-status">● LIVE · '+esc(s.teacherName||'Your teacher')+'</span>'+
    content+'<p class="qps-feedback'+(warning?' error':'')+'" aria-live="polite">'+esc(warning||feedback)+'</p></div>'+
    '<div class="qps-footnote">Answers and attendance are separate. This activity does not change your official attendance.</div>';
}
function renderDialog(){
  if(!dialog.open)return;
  const game=activity();
  if(!game){dialog.close();return;}
  const focus=document.activeElement;
  const draft=focus?.name==='guess'?focus.value:null;
  const caret=draft!==null?focus.selectionStart:null;
  dialog.innerHTML=detailMarkup(game);
  if(draft!==null){
    const input=dialog.querySelector('[name="guess"]');
    if(input){input.value=draft;input.focus({preventScroll:true});if(caret!==null)input.setSelectionRange(caret,caret);}
  }
}
function signatureFor(items){
  return JSON.stringify(items.map(s=>[s.id,s.kind,s.round,s.revealed,s.submitted,s.myAnswer,
    s.challenge,s.mask,s.scores,s.choices,s.expiresAt,s.revealed?s.counts:null]));
}
async function refresh(){
  if(fetching||sending||document.hidden)return;
  fetching=true;
  try{
    const result=await api(BASE);
    const list=Array.isArray(result.sessions)?result.sessions:[];
    const newSignature=signatureFor(list);
    if(newSignature!==signature){
      sessions=list;signature=newSignature;warning='';
      renderBanner();renderDialog();
    }
  }catch(e){
    // The regular Student Portal manages authentication and offline session errors.
    if(sessions.length){warning='Connection interrupted. Reconnect to participate.';renderDialog();}
  }finally{fetching=false;}
}
async function submit(answer){
  const game=activity();
  if(!game||sending||game.submitted||game.revealed)return;
  sending=true;warning='';feedback='';
  const key=game.id+':'+game.round;
  const previous=attempts.get(key);
  const request=previous?.answer===answer?previous:{id:crypto.randomUUID(),answer};
  attempts.set(key,request);
  renderDialog();
  try{
    const result=await api(BASE+'/'+encodeURIComponent(game.id)+'/respond','POST',{
      responseId:request.id,round:game.round,answer
    });
    game.submitted=!!result.submitted;
    game.myAnswer=game.kind==='detective'?(result.correct?'correct':'incorrect'):answer;
    feedback=game.kind==='detective'?(result.correct?'Great job! Correct guess.':'Guess recorded. Watch for the next clue.'):'Your response was received.';
    attempts.delete(key);
    signature=signatureFor(sessions);
  }catch(e){warning=e.message;}
  finally{sending=false;renderDialog();void refresh();}
}
banner.addEventListener('click',ev=>{
  const btn=ev.target.closest('[data-qps-open]');
  if(!btn)return;
  const game=sessions.find(s=>s.id===btn.dataset.qpsOpen);
  if(!game)return;
  opened=game.id;feedback='';warning='';if(!dialog.open)dialog.showModal();renderDialog();
});
dialog.addEventListener('click',ev=>{
  if(ev.target.closest('[data-qps-close]')){dialog.close();return;}
  const choice=ev.target.closest('[data-qps-choice]');
  if(choice){void submit(String(choice.dataset.qpsChoice));return;}
  if(ev.target.closest('[data-qps-ready]'))void submit('ready');
});
dialog.addEventListener('submit',ev=>{
  if(!ev.target.matches('[data-qps-form]'))return;
  ev.preventDefault();
  const value=ev.target.elements.guess.value.trim();
  if(value)void submit(value);
});
window.addEventListener('online',()=>void refresh());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
window.setInterval(()=>void refresh(),4000);
void refresh();
window.AttendigoStudentQuickPlayStaging={refresh};
})();
