/* AttendiGo QuickPlay v2: staging only, zero-prep teacher-led classroom games. */
(function quickPlayStaging() {
  'use strict';
  if (window.AttendigoQuickPlayStaging) return;
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/quickplay-staging.css?v=4';
  document.head.appendChild(style);
  const brandStyle = document.createElement('link');
  brandStyle.rel = 'stylesheet'; brandStyle.href = '/quickplay-brand-staging.css?v=2';
  document.head.appendChild(brandStyle);
  const games = [
    { id:'quiz',title:'Quiz Battle',icon:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 21h8m-4-4v4M7 4h10v7a5 5 0 0 1-10 0V4ZM7 6H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4"/></svg>',note:'Real A–D quiz battles with live team scores.',short:'Questions ready. Classmates compete.',how:['Pick a ready-to-play quiz or review AI-generated questions.','Start live, then begin the first question after students join.','Reveal the answer and advance until a winning team is announced.'] },
    { id:'wheel', title:'Mystery Wheel', icon:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>', note:'Spin a real wheel. Discover a challenge.', short:'Spin. Surprise. Share.', how:['Spin to pick a classroom challenge.','Let a learner or team respond.','Spin again for a fresh prompt.'] },
    { id:'sprint', title:'Team Sprint', icon:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20V4m0 1c3-3 5 3 8 0s5-2 8 0v10c-3-2-5-1-8 1s-5-3-8-1"/><path d="M12 5v10m-4-7h8"/></svg>', note:'Race across the screen as teams earn points.', short:'Two teams. One finish line.', how:['Ask a question aloud or set a task.','Award a point for a thoughtful response.','The first team to reach five points wins.'] },
    { id:'vote', title:'This or That', icon:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="5" width="8" height="14" rx="2"/><rect x="13" y="5" width="8" height="14" rx="2"/><path d="m5 12 1.5 1.5L9 11m7 1h2"/></svg>', note:'Put two choices head-to-head.', short:'Two choices. Instant discussion.', how:['Enter two options before the round.','Students vote by raising hands.','Tap the matching choice to tally, then reveal the result.'] },
    { id:'detective', title:'Word Detective', icon:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15 15 5 5m-11-11 2-1 2 1v2l-2 1v1"/><circle cx="11" cy="15" r=".6" fill="currentColor" stroke="none"/></svg>', note:'Unlock a mystery word, letter by letter.', short:'Clues. Guesses. The big reveal.', how:['Type one word before you present.','Switch to the puzzle screen; the word stays hidden.','Reveal letters as students guess.'] }
  ];
  const challenges = [
    { short:'EXPLAIN', prompt:'Explain an idea in 20 seconds.', icon:'💡' },
    { short:'EXAMPLE', prompt:'Give one example from today’s lesson.', icon:'🎯' },
    { short:'SUMMARIZE', prompt:'Sum up the topic in just five words.', icon:'🧠' },
    { short:'CONNECT', prompt:'Connect today’s lesson to real life.', icon:'🔗' },
    { short:'QUESTION', prompt:'Ask a useful question about the lesson.', icon:'❓' },
    { short:'COMPARE', prompt:'Name one similarity or difference.', icon:'⚖️' }
  ];
  const html = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fresh = () => ({
    game:null, duration:180, remaining:180, running:false, deadline:0, done:false, project:false,
    wheel:{angle:0,selected:-1,spinning:false,turn:0},
    sprint:{scores:[0,0],round:1},
    vote:{labels:['Option A','Option B'],votes:[0,0],started:false,revealed:false},
    detective:{secret:'',started:false,revealed:0}
  });
  let state = fresh();
  const dialog = document.createElement('dialog');
  dialog.className = 'qp-dialog';
  dialog.setAttribute('aria-label','AttendiGo QuickPlay Game Arena');
  document.body.appendChild(dialog);
  const view = () => games.find(g => g.id === state.game);
  const button = (label, action, extra, primary) =>
    '<button type="button" class="qp-btn'+(primary?' qp-btn-primary':'')+'" data-qp="'+action+'"'+
    (extra || '')+'>'+html(label)+'</button>';
  const fixedTime = secs => {
    const s = Math.max(0,Math.ceil(secs));
    return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
  };
  const durationButtons = () => '<div class="qp-duration" role="group" aria-label="Session time">'+[60,180,300].map(n =>
    '<button type="button" data-qp="duration" data-value="'+n+'" aria-pressed="'+(n===state.duration)+'">'+(n/60)+' min</button>').join('')+'</div>';
  const timerView = () => '<div class="qp-timer" data-timer data-done="'+state.done+'"><span aria-hidden="true">⏱</span><strong>'+fixedTime(state.remaining)+'</strong></div>';
  function resetTimer() {
    state.running=false; state.done=false; state.remaining=state.duration; state.deadline=0;
  }
  function openGame(kind) {
    if (!games.some(g => g.id===kind)) return;
    if(state.game&&state.game!==kind){window.AttendigoQuizBattleStaging?.resetPrivateFile?.();void window.AttendigoQuickPlayLiveStaging?.end(state,render);}
    state.game=kind; state.project=false; resetTimer(); render();
    if(kind==='quiz')window.AttendigoQuizBattleStaging?.enter(render);
  }
  function gameLauncher() {
    return '<div class="qp-intro"><div><h2>Choose your classroom game.</h2>'+
      '<p>Ready-to-play quizzes and short classroom challenges. Choose a game to get started.</p></div>'+ 
      '<span class="qp-chip">✦ Ready in seconds</span></div>'+
      '<div class="qp-game-grid">'+games.map((game,i) =>
      '<button type="button" class="qp-game-card" data-game="'+game.id+'" data-qp="game">'+
      '<span class="qp-game-icon" aria-hidden="true">'+game.icon+'</span><span>'+
      '<span class="qp-game-number">GAME '+String(i+1).padStart(2,'0')+'</span>'+
      '<span class="qp-game-name">'+html(game.title)+'</span>'+
      '<span class="qp-game-desc">'+html(game.note)+'</span></span>'+
      '<span class="qp-game-arrow" aria-hidden="true">↗</span></button>').join('')+'</div>'+
      '<p class="qp-project-note">'+(/(?:staging|localhost|127\.0\.0\.1)/i.test(String(window.location?.hostname||''))?'Staging preview · ':'')+'Teacher-led activities for the shared classroom screen</p>';
  }
  function wheelBoard() {
    const labels = challenges.map((item,i) =>
      '<span class="qp-wheel-label" style="transform:rotate('+(i*60)+'deg) translateY(var(--qp-wheel-label-radius,-118px)) rotate('+(-i*60)+'deg)">'+html(item.short)+'</span>').join('');
    const chosen = state.wheel.selected >= 0 ? challenges[state.wheel.selected] : null;
    return '<span class="qp-playtitle">THE SURPRISE ROUND</span>'+
      '<div class="qp-board-heading">What will the wheel choose?</div>'+
      '<div class="qp-wheel-wrap"><span class="qp-pointer" aria-hidden="true"></span>'+
      '<div class="qp-wheel" style="transform:rotate('+state.wheel.angle+'deg)" role="img" aria-label="Six-color spinning challenge wheel">'+
      labels+'<span class="qp-wheel-center">✦</span></div></div>'+
      '<div class="qp-result" role="status" data-wheel-result data-new="'+Boolean(chosen)+'">'+
      (state.wheel.spinning ? 'Spinning… ✨' : chosen ? chosen.icon+' '+html(chosen.prompt) : 'Ready for a surprise?')+
      '</div><div class="qp-actions">'+button(state.wheel.spinning?'Spinning…':'Spin the wheel','spin',
        state.wheel.spinning?' disabled':'',true)+'</div>';
  }
  const pct = n => 8+Math.min(5,n)/5*83;
  function sprintBoard() {
    const scores = state.sprint.scores;
    const winner = scores.findIndex(n => n>=5);
    return '<span class="qp-playtitle">TEAM CHALLENGE · ROUND '+state.sprint.round+'</span>'+
      '<div class="qp-board-heading">Race to the finish!</div>'+
      '<div class="qp-lanes">'+scores.map((count,i)=>{
        const progress=pct(count);
        return '<div class="qp-lane"><div class="qp-lane-top"><span class="qp-lane-name">'+(i?'Team Sunset':'Team Ocean')+
          '</span><strong>'+count+' / 5</strong></div>'+
          '<div class="qp-track"><div class="qp-track-progress" data-progress="'+i+'" style="width:'+progress+'%"></div>'+
          '<span class="qp-racer" data-racer="'+i+'" style="left:'+progress+'%" aria-hidden="true">'+(i?'<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 26l4-10a5 5 0 0 1 5-3h18a5 5 0 0 1 5 3l5 10v10H5z" fill="currentColor" fill-opacity=".18"/><path d="M9 26h30M12 32h3m18 0h3M10 36v4m28-4v4M15 18h17"/><circle cx="12" cy="36" r="2" fill="currentColor"/><circle cx="36" cy="36" r="2" fill="currentColor"/></svg>':'<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 29C13 15 25 7 41 7c0 16-8 28-22 28z" fill="currentColor" fill-opacity=".18"/><circle cx="30" cy="18" r="5"/><path d="M13 25H8l-5 10 13-2m6 3v5l-10 5 2-11M8 40l-4 4"/></svg>')+'</span></div>'+
          '<div class="qp-actions">'+button('Award point','point',' data-value="'+i+'"'+(winner>=0?' disabled':''),true)+'</div></div>';
      }).join('')+'</div>'+
      (winner>=0?'<div class="qp-win" role="status">🎉 '+(winner?'Team Sunset':'Team Ocean')+' wins the race! 🎉</div>':'')+
      '<div class="qp-actions">'+button('Next challenge →','round','')+button('↺ New race','reset-sprint','')+'</div>';
  }
  function votePrep() {
    return '<span class="qp-playtitle">READY IN ONE STEP</span><div class="qp-board-heading">Which side will win?</div>'+
      '<p class="qp-small">Give the class two choices, then start the showdown.</p>'+
      '<div class="qp-actions" style="display:grid;grid-template-columns:1fr 1fr;margin:18px 0">'+
      [0,1].map(i=>'<label class="qp-field">'+(i?'Choice B':'Choice A')+
        '<input class="qp-input" data-qp-label="'+i+'" maxlength="45" value="'+html(state.vote.labels[i])+'"></label>').join('')+
      '</div>'+button('Start the showdown','start-vote','',true);
  }
  function voteBoard() {
    if(!state.vote.started) return votePrep();
    const counts=state.vote.votes, total=counts[0]+counts[1], a=total?Math.round(100*counts[0]/total):0, b=total?100-a:0;
    const liveVote=window.AttendigoQuickPlayLiveStaging?.active(state);
    return '<span class="qp-playtitle">LIVE CLASSROOM SHOWDOWN</span>'+
      '<div class="qp-board-heading">This <em>or</em> That?</div>'+
      '<div class="qp-vote-choices">'+state.vote.labels.map((label,i) =>
        '<button class="qp-vote-card" type="button" data-side="'+(i?'b':'a')+'" data-qp="cast" data-value="'+i+'"'+
        ((state.vote.revealed||liveVote)?' disabled':'')+'><span class="qp-vote-label">'+html(label)+'</span>'+
        '<span class="qp-vote-count">'+(state.vote.revealed?(i?b:a)+'%':counts[i])+'</span>'+
        '<small>'+(state.vote.revealed?'FINAL RESULT':liveVote?'Students vote on phones':'Tap to count one vote')+'</small></button>'
      ).join('')+'</div>'+
      '<div class="qp-vote-chart" aria-label="Vote distribution"><span style="width:'+
       (state.vote.revealed?a:50)+'%"></span><span style="width:'+(state.vote.revealed?b:50)+'%"></span></div>'+
      '<p class="qp-vote-hint">'+(state.vote.revealed? total+' votes counted. Ask: Why did you choose that side?':
          liveVote?'Live votes arrive automatically from the Student Portal.':'Students raise their hands. The teacher taps each side to tally votes.')+'</p>'+
      '<div class="qp-actions">'+(state.vote.revealed?'':button('Reveal results','reveal-votes','',true))+
      button('↺ New showdown','reset-votes','')+'</div>';
  }
  function detectiveBoard() {
    const word=state.detective;
    if(!word.started) return '<span class="qp-playtitle">TEACHER SETUP</span>'+
      '<div class="qp-board-heading">Set a secret word</div>'+
      '<p class="qp-small">Enter one lesson keyword or phrase. When you start, the word is hidden from the classroom display.</p>'+
      '<label class="qp-field" style="margin:25px 0">Mystery word or phrase'+
      '<input type="text" class="qp-input" data-qp-secret maxlength="40" autocomplete="off" spellcheck="false"'+
      ' value="'+html(word.secret)+'" placeholder="e.g. Photosynthesis"></label>'+
      '<div class="qp-actions">'+button('Hide word & start','start-detective','',true)+'</div>'+
      '<p class="qp-screen-notice" style="margin-top:19px">If your computer is already being projected, students can see what you type. Prepare the word before showing the screen.</p>';
    const chars=Array.from(word.secret.toUpperCase());
    let index=0;
    const tiles=chars.map(ch => {
      if(ch===' ') return '<span class="qp-tile qp-space" aria-label="Space"></span>';
      const shown=index++<word.revealed;
      return '<span class="qp-tile" data-open="'+shown+'" aria-label="'+(shown?html(ch):'Hidden letter')+'">'+(shown?html(ch):'?')+'</span>';
    }).join('');
    const done=word.revealed>=index;
    return '<span class="qp-playtitle">MYSTERY WORD · '+index+' LETTERS</span>'+
      '<div class="qp-board-heading">Can your class solve it?</div>'+
      '<div class="qp-board-word" aria-live="polite">'+tiles+'</div>'+
      '<p class="qp-word-counter">'+word.revealed+' of '+index+' letters uncovered</p>'+
      (done?'<div class="qp-win" role="status" style="margin-top:19px">🔓 Mystery solved! Great teamwork! 🎉</div>':'')+
      '<div class="qp-actions">'+button('Reveal next letter','reveal-letter',done?' disabled':'',true)+
      button('↺ Start over','reset-letters','')+button('Change word','change-word','')+'</div>';
  }
  function stage() {
    const game=view();
    if(!game) return gameLauncher();
    const board = {wheel:wheelBoard,sprint:sprintBoard,vote:voteBoard,detective:detectiveBoard,quiz:()=>window.AttendigoQuizBattleStaging?.board()||'<p>Quiz module unavailable.</p>'}[game.id]();
    const livePanel=window.AttendigoQuickPlayLiveStaging?.panel(state,game)||'';
    const timerActions='<div class="qp-info qp-timer-panel"><h3>Round timer</h3><p>Choose a duration or pause the round.</p>'+
      durationButtons()+'<div class="qp-actions">'+
      button(state.running?'Pause timer':state.done?'Restart timer':state.remaining<state.duration?'Resume timer':'Start timer',
        'timer-toggle','',true)+button('↺','timer-reset',' aria-label="Reset timer"')+'</div></div>';
    const how='<details class="qp-info qp-instructions"><summary>How to play</summary><ol class="qp-how">'+game.how.map(s=>'<li>'+html(s)+'</li>').join('')+'</ol></details>';
    const canPresent=!(game.id==='detective'&&!state.detective.started)&&
      !(game.id==='quiz'&&!window.AttendigoQuickPlayLiveStaging?.active(state));
    return '<div class="qp-stage-header">'+
      '<button type="button" class="qp-stage-back" data-qp="home">← All games</button>'+
      '<span class="qp-stage-name">'+game.icon+' '+html(game.title)+'</span>'+
      (game.id==='quiz'?'<span class="qp-chip">⚡ Quick Battle</span>':timerView())+'</div>'+
      '<div class="qp-gameplay"><section class="qp-playboard" data-mode="'+game.id+'">'+board+'</section>'+
      '<aside class="qp-sidebar">'+livePanel+(game.id==='quiz'?'':timerActions)+'<div class="qp-info qp-classroom-panel">'+
      '<h3>Classroom display</h3><p>Present the game without the teacher sidebar.</p>'+
      button(state.project?'Exit Classroom View':'▶ Classroom View', 'present',
        (canPresent?'':' disabled')+' data-variant="accent" data-full="true"')+
      (canPresent?'':'<p class="qp-progress-note">'+(game.id==='quiz'?
    'Launch the quiz to unlock Classroom View.':'Set the secret word first.')+'</p>')+
      '</div>'+how+'</aside></div>';
  }
  function render() {
    // Keep asynchronous question batches from remounting the scrolling workspace.
    // A visible question is a more reliable anchor than pixels when configuration
    // collapses at the final batch or generation status text changes height.
    const quizStudio=state.game==='quiz'&&!window.AttendigoQuickPlayLiveStaging?.active(state);
    const generating=quizStudio&&!!window.AttendigoQuizBattleStaging?.getPrep?.()?.generating;
    const previousPage=dialog.querySelector('.qp-page');
    const preserveGeneration=dialog.open&&quizStudio&&dialog.dataset.quizStudio==='true'&&
      previousPage?.querySelector('.qb-studio-shell')&&(generating||dialog.dataset.quizGenerating==='true');
    const generationScroll=preserveGeneration?previousPage.scrollTop:0;
    let questionAnchor=null;
    if(preserveGeneration){
      const viewport=previousPage.getBoundingClientRect();
      const visible=Array.from(previousPage.querySelectorAll('.qb-preview-item[id]')).find(item=>{
        const bounds=item.getBoundingClientRect();
        return bounds.bottom>viewport.top&&bounds.top<viewport.bottom;
      });
      if(visible)questionAnchor={id:visible.id,offset:visible.getBoundingClientRect().top-viewport.top};
    }
    // Keep existing gallery behavior; intentional navigation still starts at the top.
    const galleryScroll=dialog.open&&state.game==='quiz'&&dialog.querySelector('.qb-gallery')
      ?previousPage?.scrollTop:null;
    dialog.dataset.project = state.project?'true':'false';
    dialog.dataset.stage = state.game || 'home';
    dialog.dataset.phase = (state.game==='detective'&&!state.detective.started)||(state.game==='vote'&&!state.vote.started)?'setup':'play';
    dialog.dataset.quizStudio=String(quizStudio);
    dialog.dataset.quizGenerating=String(generating);
    const game=view();
    if(preserveGeneration){
      previousPage.innerHTML=stage();
      previousPage.scrollTop=generationScroll;
      if(questionAnchor){
        const item=previousPage.querySelector('#'+questionAnchor.id);
        if(item)previousPage.scrollTop+=item.getBoundingClientRect().top-
          previousPage.getBoundingClientRect().top-questionAnchor.offset;
      }
    }else{
    dialog.innerHTML='<div class="qp-shell"><header class="qp-topbar"><div class="qp-brand">'+
      '<div class="qp-mark" aria-hidden="true"><img src="/assets/attendigo-official-emblem.svg?v=5" alt="" width="31" height="31"></div><div><span class="qp-eyebrow">ATTENDIGO · CLASSROOM TOOLKIT</span>'+
      '<h1 class="qp-title">'+(state.project&&game?html(game.title):'QuickPlay Game Arena')+'</h1></div></div>'+
      '<div class="qp-top-actions">'+(state.project?'<button type="button" data-qp="present" class="qp-exit">Exit Classroom View</button>':'')+
      '<button type="button" data-qp="close" aria-label="Close QuickPlay">✕ Close</button></div></header>'+
      '<main class="qp-page">'+(game?stage():gameLauncher())+'</main></div>';
    if(galleryScroll!=null&&dialog.querySelector('.qb-gallery')){
      const page=dialog.querySelector('.qp-page');
      if(page)page.scrollTop=galleryScroll;
    }
    }
    window.AttendigoQuickPlayLiveStaging?.onRender(state,render);
  }
  function spin() {
    if(state.wheel.spinning) return;
    const i=Math.floor(Math.random()*challenges.length);
    const wheel=dialog.querySelector('.qp-wheel');
    state.wheel.spinning=true;
    state.wheel.selected=-1;
    const landing=((challenges.length-i)%challenges.length)*(360/challenges.length);
    state.wheel.angle=(Math.floor(state.wheel.angle/360)+5)*360+landing;
    const result=dialog.querySelector('[data-wheel-result]');
    if(result) result.textContent='Spinning… ✨';
    const spinButton=dialog.querySelector('[data-qp="spin"]');
    if(spinButton) { spinButton.disabled=true; spinButton.textContent='Spinning…'; }
    if(wheel) wheel.style.transform='rotate('+state.wheel.angle+'deg)';
    const turn=++state.wheel.turn;
    window.setTimeout(()=>{
      if(state.wheel.turn!==turn) return;
      state.wheel.spinning=false;state.wheel.selected=i;
      if(dialog.open&&state.game==='wheel'){
        render();
        void window.AttendigoQuickPlayLiveStaging?.control('spin',state,render,{index:i});
      }
    }, 4050);
  }
  function updateScore(which) {
    const scores=state.sprint.scores;
    if(scores.some(n=>n>=5)) return;
    const from=pct(scores[which]);
    scores[which]=Math.min(scores[which]+1,5);
    const to=pct(scores[which]);
    render();
    const runner=dialog.querySelector('[data-racer="'+which+'"]');
    const progress=dialog.querySelector('[data-progress="'+which+'"]');
    if(runner&&progress){
      runner.style.left=from+'%';progress.style.width=from+'%';
      requestAnimationFrame(()=>requestAnimationFrame(()=>{runner.style.left=to+'%';progress.style.width=to+'%';}));
    }
  }
  function tick() {
    if(!state.running||!dialog.open) return;
    state.remaining=Math.max(0,Math.ceil((state.deadline-Date.now())/1000));
    if(state.remaining===0){state.running=false;state.done=true;
      void window.AttendigoQuickPlayLiveStaging?.end(state,render);
    }
    const node=dialog.querySelector('[data-timer]');
    if(node){
      const text=node.querySelector('strong');if(text)text.textContent=fixedTime(state.remaining);
      node.dataset.done=String(state.done);
    }
    if(state.done){
      const toggle=dialog.querySelector('[data-qp="timer-toggle"]');
      if(toggle)toggle.textContent='Restart timer';
    }
  }
  dialog.addEventListener('click',event=>{
    const el=event.target.closest('[data-qp]');
    if(!el||!dialog.contains(el))return;
    const act=el.dataset.qp;
    const v=el.dataset.value;
    if(act.startsWith('live-')){window.AttendigoQuickPlayLiveStaging?.handle(act,state,render);return;}
    if(act.startsWith('quiz-')){window.AttendigoQuizBattleStaging?.handle(act,event,state,render);return;}
    if(act==='close'){dialog.close();return;}
    if(act==='game'){openGame(el.closest('[data-game]')?.dataset.game);return;}
    if(act==='home'){
      window.AttendigoQuizBattleStaging?.resetPrivateFile?.();
      void window.AttendigoQuickPlayLiveStaging?.end(state,render);
      state.project=false;state.game=null;resetTimer();render();return;}
    if(act==='present'){
      if(state.game==='detective'&&!state.detective.started)return;
      state.project=!state.project;render();return;
    }
    if(act==='duration'&&!state.running){
      state.duration=Number(v);resetTimer();render();return;
    }
    if(act==='timer-reset'){resetTimer();render();return;}
    if(act==='timer-toggle'){
      if(state.running){state.remaining=Math.max(0,Math.ceil((state.deadline-Date.now())/1000));state.running=false;}
      else{
        if(state.done||state.remaining<=0)resetTimer();
        state.deadline=Date.now()+state.remaining*1000;state.running=true;
      }
      render();return;
    }
    if(act==='spin'){spin();return;}
    if(act==='point'&&['0','1'].includes(v)){
      updateScore(Number(v));
      void window.AttendigoQuickPlayLiveStaging?.control('point',state,render,{team:Number(v)});
      return;}
    if(act==='round'){state.sprint.round++;render();
      void window.AttendigoQuickPlayLiveStaging?.control('next',state,render);return;}
    if(act==='reset-sprint'){state.sprint={scores:[0,0],round:1};render();
      void window.AttendigoQuickPlayLiveStaging?.control('reset',state,render);return;}
    if(act==='start-vote'){
      if(state.vote.labels.some(x=>!x.trim()))return;
      state.vote.started=true;state.vote.revealed=false;state.vote.votes=[0,0];render();return;
    }
    if(act==='cast'&&['0','1'].includes(v)&&!state.vote.revealed&&!window.AttendigoQuickPlayLiveStaging?.active(state)){
      state.vote.votes[Number(v)]++;render();return;
    }
    if(act==='reveal-votes'){state.vote.revealed=true;render();
      void window.AttendigoQuickPlayLiveStaging?.control('reveal',state,render);return;}
    if(act==='reset-votes'){
      void window.AttendigoQuickPlayLiveStaging?.end(state,render);
      state.vote.started=false;state.vote.revealed=false;state.vote.votes=[0,0];render();return;}
    if(act==='start-detective'){
      if(!state.detective.secret.trim())return;
      state.detective.secret=state.detective.secret.trim();
      state.detective.revealed=0;state.detective.started=true;render();return;
    }
    if(act==='reveal-letter'){
      const total=Array.from(state.detective.secret).filter(c=>c!==' ').length;
      state.detective.revealed=Math.min(total,state.detective.revealed+1);render();
      void window.AttendigoQuickPlayLiveStaging?.control('reveal',state,render);return;
    }
    if(act==='reset-letters'){state.detective.revealed=0;render();
      void window.AttendigoQuickPlayLiveStaging?.control('reset',state,render);return;}
    if(act==='change-word'){
      void window.AttendigoQuickPlayLiveStaging?.end(state,render);
      state.project=false;state.detective.started=false;state.detective.revealed=0;render();}
  });
  dialog.addEventListener('change',event=>{
    window.AttendigoQuizBattleStaging?.change?.(event,render);
    if(event.target.matches('[data-qp-class]')){
      window.AttendigoQuickPlayLiveStaging?.selectClass(event.target.value,state,render);
    }
  });
  dialog.addEventListener('input',event=>{
    window.AttendigoQuizBattleStaging?.input(event);
    const label=event.target.dataset.qpLabel;
    if(['0','1'].includes(label))state.vote.labels[Number(label)]=event.target.value.slice(0,45);
    if(event.target.matches('[data-qp-secret]'))state.detective.secret=event.target.value.slice(0,40);
  });
  let resettingPrivate=false;
  function resetPrivate(){
    window.AttendigoQuizBattleStaging?.resetPrivate?.();
    window.AttendigoQuickPlayLiveStaging?.resetPrivate?.();
    state.wheel.turn++;state=fresh();
    dialog.replaceChildren();dialog.dataset.project='false';
    if(dialog.open){resettingPrivate=true;dialog.close();}
  }
  dialog.addEventListener('close',()=>{
    if(resettingPrivate){resettingPrivate=false;return;}
    window.AttendigoQuizBattleStaging?.resetPrivateFile?.();
    void window.AttendigoQuickPlayLiveStaging?.end(state,render);
    state.wheel.turn++;state=fresh();
    dialog.dataset.project='false';
  });
  const clock=window.setInterval(tick,350);
  function mount() {
    const grid=document.querySelector('.ctk-shell .ctk-grid');
    if(!grid||grid.querySelector('.qp-card'))return;
    const card=document.createElement('article');
    card.className='ctk-card qp-card';card.dataset.accent='one';card.dataset.kind='engage';
    card.innerHTML='<button type="button" class="ctk-card-main" aria-label="Open QuickPlay Game Arena">'+
      '<span class="ctk-preview" aria-hidden="true"><span style="display:grid;place-items:center;min-height:112px;font-size:48px">🎡 🏁</span></span>'+
      '<span class="ctk-card-copy"><span class="ctk-card-meta">NEW · 1–5 minute games</span>'+
      '<span class="ctk-card-title">QuickPlay Game Arena</span>'+
      '<span class="ctk-card-description">Animated, teacher-led games. No questions to prepare.</span>'+
      '<span class="ctk-open">Choose a game ↗</span></span></button>';
    card.querySelector('button').addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      state=fresh();render();
      if(!dialog.open)dialog.showModal();
    });
    grid.appendChild(card);
  }
  new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});
  mount();
  window.AttendigoQuickPlayLiveStaging?.attach(()=>state,render);
  window.AttendigoQuickPlayStaging={version:4,resetPrivate,open(){state=fresh();render();if(!dialog.open)dialog.showModal();}};
})();