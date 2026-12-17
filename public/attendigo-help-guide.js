/* Attendigo in-app assistant: typed/voice guidance, no record mutations. */
(() => {
  'use strict';
  const library = window.AttendigoHelpTopics;
  if (!library) return;
  const hasSensitiveData = value => /\b\d{12}\b|\b09\d{9}\b|\+63[\s-]?9\d{9}\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(value);
  let user, open = false, busy = false, apiEnabled = false, lastFocus = null;
  let speaking = false, recognition = null, listening = false, abort = null;
  let lastTopic = null, tour = null, policy = null;
  const policyValid=()=>Boolean(policy && Date.now()<policy.expires);
  const topicActive=topic=>Boolean(topic && policyValid() && policy.activeIds.includes(topic.id));
  const policyKey='attendigo.help.verifiedPolicy.v1';
  const identityScope=identity=>{
    const account=identity?.studentAccountId??identity?.userId;
    return identity?.schoolId!=null&&account!=null?JSON.stringify([String(identity.schoolId),String(account),identity.role]):'';
  };
  function clearPolicyCache(){try{sessionStorage.removeItem(policyKey);}catch{}}
  function cachePolicy(){
    const scope=identityScope(user);
    if(!scope||!policyValid())return;
    try{sessionStorage.setItem(policyKey,JSON.stringify({scope,policy}));}catch{}
  }
  function restoreOfflinePolicy(verified=window.__attendigoVerifiedSession){
    const scope=identityScope(user);
    if(!scope||!verified?.offline||!verified.user||
       identityScope(verified.user)!==scope)return;
    try{
      const record=JSON.parse(sessionStorage.getItem(policyKey)||'null');
      const leaseExpires=Date.parse(verified.expiresAt);
      if(record?.scope!==scope||!Number.isFinite(leaseExpires)||leaseExpires<=Date.now())return;
      const saved=record.policy;
      if(!Number.isFinite(saved?.expires)||saved.expires<=Date.now())return;
      policy={...saved,expires:Math.min(saved.expires,leaseExpires),
        activeIds:library.compatibleTopicIds(saved,user.role)};
      apiEnabled=false;
    }catch{clearPolicyCache();}
  }
  function canTourTopic(topic){
    return library.availableTo(topic,user);
  }
  const presenting = () => Boolean(document.fullscreenElement || document.querySelector('.ctk-classroom'));
  const visible = element => Boolean(element?.isConnected && !element.closest('[hidden],[inert],[aria-hidden="true"]') && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
  const $ = id => document.getElementById(id);
  const robotMarkup = () => '<span class="attendigo-help-robot" aria-hidden="true">'+
    '<i class="ah-antenna"></i><i class="ah-head"><i class="ah-face">'+
    '<i class="ah-eye ah-eye-left"></i><i class="ah-eye ah-eye-right"></i><i class="ah-mouth"></i>'+
    '</i></i><i class="ah-body"><i class="ah-book"></i></i><i class="ah-arm"></i></span>';
  const make = (tag, cls, value) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (value !== undefined) element.textContent = value;
    return element;
  };

  function allowedMenu(topic) {
    if (!topic?.nav || !topic.roles.includes(user?.role)) return null;
    const item = $(topic.nav);
    if (!item) return null;
    for (let parent = item; parent && parent !== document.body; parent = parent.parentElement) {
      if (parent.hidden && !parent.matches('.nav-submenu')) return null;
    }
    // Check actual role navigation, not a computed URL or a privileged endpoint.
    const nav = item.matches('.nav-item') ? item : item.querySelector('.nav-item');
    if (!nav && item.matches('.nav-group')) return null;
    if (nav && nav.hidden) return null;
    return nav || item;
  }
  function stopSpeech() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
  function stopListening() {
    if (recognition) {
      try { recognition.abort(); } catch {}
      recognition = null;
    }
    listening = false;
    const mic = $('attendigoHelpMic');
    if (mic) {
      mic.setAttribute('aria-pressed', 'false');
      mic.classList.remove('is-listening');
    }
  }
  function closePicker() {
    const picker=$('attendigoHelpTourPicker');
    if(!picker)return;
    picker.hidden=true;
    $('attendigoHelpTourEntry').setAttribute('aria-expanded','false');
    $('attendigoHelpPanel').classList.remove('ah-picker-open');
  }
  function completionKey(topic){
    const id=user?.studentAccountId||user?.userId;
    return id&&topic?'attendigo.guide.done.'+JSON.stringify([user.schoolId||'platform',id,user.role,topic.id]):'';
  }
  function completed(topic){
    try{return Boolean(completionKey(topic)&&localStorage.getItem(completionKey(topic))==='yes');}catch{return false;}
  }
  function updateContext(){
    const choices=availableTours();
    const active=choices.find(t=>currentFeature(allowedMenu(t),t)&&!t.workspace);
    const initial=choices.find(t=>t.workspace&&!completed(t));
    const topic=active||initial;
    const link=$('agPageGuide');
    if(!link)return;
    link.hidden=!topic;
    if(topic){
      link.textContent=(active?'On this page · ':'Get started · ')+topic.title;
      link.onclick=()=>startTour(topic);
    }
  }
  function togglePanel(force) {
    if (force !== false && presenting()) return;
    if (force !== false && tour) finishTour(false);
    open = typeof force === 'boolean' ? force : !open;
    const panel = $('attendigoHelpPanel'), trigger = $('attendigoHelpLauncher');
    if (!panel || !trigger) return;
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('attendigo-help-open', open);
    if (open) {
      checkAI().then(updateContext);
      lastFocus = document.activeElement === trigger ? trigger : document.activeElement;
      if($('attendigoHelpTourPicker')?.hidden!==false)$('attendigoHelpQuestion').focus({preventScroll:true});
    } else {
      closePicker();
      abort?.abort();
      abort = null;
      stopListening();
      stopSpeech();
      if (lastFocus?.isConnected) lastFocus.focus({preventScroll:true});
      else trigger.focus({preventScroll:true});
    }
  }
  function setStatus(message, error = false) {
    const line = $('attendigoHelpStatus');
    if (line) { line.textContent = message; line.classList.toggle('is-error', error); }
  }
  function addMessage(kind, label) {
    const box = $('attendigoHelpMessages');
    const article = make('article', 'attendigo-help-msg attendigo-help-msg-' + kind);
    article.append(make('span', 'attendigo-help-msg-label', kind === 'user' ? 'You' : 'Attendigo Guide'));
    article.append(make('div', 'attendigo-help-msg-body', label));
    box.append(article);
    box.scrollTop = box.scrollHeight;
    return article;
  }
  function speakText(text) {
    if (!('speechSynthesis' in window)) {
      setStatus('Voice playback is not supported by this browser.');
      return;
    }
    stopSpeech();
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 1150));
    utterance.lang = $('attendigoHelpLanguage').value === 'fil' ? 'fil-PH' : 'en-PH';
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  }

  // Live visual guides use the real authorized DOM, never snapshots of personal data.
  function menuLabel(menu, fallback) {
    return menu?.querySelector('.nav-label')?.textContent?.trim() || menu?.getAttribute('title') || fallback;
  }
  function sf1TourDialog(topic) {
    const modal = topic.id === 'sf1-import' ? $('studentImportModal') : null;
    return visible(modal) ? modal : null;
  }
  function tourDialog(topic){
    const modal=topic.dialog?$(topic.dialog):sf1TourDialog(topic);
    return visible(modal)?modal:null;
  }
  function currentFeature(menu, topic){
    if(menu?.dataset.view){
      if(user?.role==='SUPER_ADMIN')return menu.getAttribute('aria-current')==='page'&&visible($('platformWorkspace'));
      return visible($(menu.dataset.view+'View'))||Boolean(topic?.followView&&visible($(topic.followView+'View')));
    }
    if(menu?.dataset.section)return visible($(menu.dataset.section+'Panel'));
    return false;
  }
  function finishTour(reopen = false) {
    if (!tour) return;
    const old = tour;
    tour = null;
    clearInterval(old.timer);
    old.box.remove();
    old.ring.remove();
    const modal = tourDialog(old.topic);
    if (modal) {
      const target = old.target;
      const focus = modal.contains(target) && visible(target) && !target.disabled
        ? target : $(old.topic.dialogClose||'closeStudentImport');
      focus?.focus({preventScroll:true});
      return;
    }
    if (reopen && !presenting()) togglePanel(true);
    else if (!presenting() && old.focus?.isConnected && visible(old.focus)) old.focus.focus({preventScroll:true});
  }
  function revealMenu(topic) {
    const menu = allowedMenu(topic);
    if (!menu) return null;
    const sidebar = $('sidebar'), toggle = $('sidebarToggle');
    if (sidebar?.contains(menu) && visible(toggle) && !sidebar.classList.contains('open')) toggle.click();
    const group = menu.closest('.nav-group');
    const groupToggle = group?.querySelector('.nav-group-toggle');
    if (groupToggle?.getAttribute('aria-expanded') === 'false' && visible(groupToggle)) groupToggle.click();
    return allowedMenu(topic);
  }
  function renderTour(scroll = false) {
    if (!tour) return;
    const expectedDialog=tourDialog(tour.topic);
    const foreignDialog=[...document.querySelectorAll('dialog[open]')].some(dialog=>dialog!==expectedDialog);
    if (presenting() || !topicActive(tour.topic) || !canTourTopic(tour.topic) || !allowedMenu(tour.topic) || foreignDialog) { finishTour(false); return; }
    const step = tour.steps[tour.index];
    if (!step) { finishTour(true); return; }
    const host = expectedDialog || document.body;
    if (tour.box.parentElement !== host) host.append(tour.ring,tour.box);
    const nav = allowedMenu(tour.topic);
    const view = nav?.dataset.view;
    const inView = (!view&&!nav?.dataset.section)||currentFeature(nav,tour.topic);
    const target = step.nav ? nav : inView ? document.querySelector(step.selector) : null;
    const disclosure = target?.closest('details[data-help-navigation]');
    if (scroll && disclosure) disclosure.open = true;
    const usable = visible(target);
    const changed = tour.target !== target || tour.usable !== usable || tour.renderedIndex !== tour.index;
    if (changed) {
      tour.target = target;
      tour.usable = usable;
      tour.renderedIndex = tour.index;
      tour.count.textContent = 'Step ' + (tour.index+1) + ' of ' + tour.steps.length;
      tour.title.textContent = step.nav ? menuLabel(nav,step.label) : step.label;
      const instruction = step.nav && tour.topic.workspace && !nav.matches('a,button')
        ? 'Start here, then choose Next to follow the highlights.' : step.instruction;
      tour.instruction.textContent = usable
        ? instruction + (target.disabled ? ' This control is currently disabled; check the feature status.' : '')
        : step.instruction + ' This control is not visible yet. Complete the preceding step or check its current state; use Back or exit if unavailable.';
      tour.back.disabled = tour.index===0;
      tour.next.textContent = tour.index===tour.steps.length-1 ? 'Finish' : 'Next';
      tour.next.disabled = Boolean(step.nav && tour.steps.length>1 && !inView);
    }
    if (!usable) { tour.ring.hidden=true; return; }
    if (scroll) target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const rect=target.getBoundingClientRect();
    const width=document.documentElement.clientWidth,height=document.documentElement.clientHeight;
    const left=Math.max(2,rect.left-4),top=Math.max(2,rect.top-4);
    const right=Math.min(width-2,rect.right+4),bottom=Math.min(height-2,rect.bottom+4);
    tour.ring.hidden=right<=left || bottom<=top;
    if (!tour.ring.hidden) Object.assign(tour.ring.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
    // Keep the coachmark on the opposite side of the viewport from its target.
    tour.box.classList.toggle('ah-tour-top',rect.top>height/2);
  }
  function moveTour(delta) {
    if (!tour) return;
    const next = tour.index + delta;
    if (next<0) return;
    if (next>=tour.steps.length) {
      try{const key=completionKey(tour.topic);if(key)localStorage.setItem(key,'yes');}catch{}
      finishTour(true); return;
    }
    tour.index=next;
    if (tour.steps[next].nav) revealMenu(tour.topic);
    renderTour(true);
  }

  // A permanent entry point: users do not need to know the right search phrase
  // or obtain an AI answer in order to launch a verified on-screen walkthrough.
  function availableTours() {
    if(!policyValid())return [];
    const current = new URLSearchParams(location.search).get('view');
    return library.forRole(user.role).filter(topic=>topicActive(topic)&&canTourTopic(topic)&&allowedMenu(topic)&&library.tourPlan(topic.id,user.role).length)
      .sort((a,b)=>Number(currentFeature(allowedMenu(b),b))-Number(currentFeature(allowedMenu(a),a)) || Number(Boolean(b.workflow))-Number(Boolean(a.workflow)));
  }
  function renderTourPicker() {
    const picker=$('attendigoHelpTourPicker');
    if(!picker||picker.hidden)return;
    const list=$('attendigoHelpTourList'), notice=$('attendigoHelpTourNotice');
    const query=library.normalize($('attendigoHelpTourSearch').value);
    list.replaceChildren();
    if(!policyValid()){
      notice.textContent='Unable to verify guides for this release. Reconnect or reload Attendigo, then select Retry.';
      return;
    }
    const tours=availableTours();
    const matches=tours.filter(topic=>!query||library.normalize([topic.title,...topic.keywords,menuLabel(allowedMenu(topic),'')].join(' ')).includes(query));
    notice.textContent=!tours.length?'No active walkthroughs are available for your account. Check with your School Admin.':!matches.length?'No matching guide. Try another feature name.':'Choose a verified guide. Only features available to your account are shown.';
    const current=new URLSearchParams(location.search).get('view');
    for(const topic of matches){
      const button=make('button','ah-tour-choice');button.type='button';button.dataset.tourTopic=topic.id;
      const title=make('strong','',topic.title);
      const detail=make('small','',menuLabel(allowedMenu(topic),topic.title)+(currentFeature(allowedMenu(topic))?' · Current page':''));
      if(completed(topic))detail.textContent+=' · Completed';
      button.append(title,detail,make('span','ah-tour-choice-arrow','›'));
      button.addEventListener('click',()=>startTour(topic));
      list.append(button);
    }
  }
  async function showTourPicker() {
    if(presenting())return;
    if(!open)togglePanel(true);
    const picker=$('attendigoHelpTourPicker');
    picker.hidden=false;
    $('attendigoHelpTourEntry').setAttribute('aria-expanded','true');
    $('attendigoHelpPanel').classList.add('ah-picker-open');
    $('attendigoHelpTourNotice').textContent='Checking verified walkthroughs…';
    $('attendigoHelpTourList').replaceChildren();
    $('attendigoHelpTourHeading').focus({preventScroll:true});
    await checkAI();
    renderTourPicker();
  }

  async function startTour(topic) {
    await checkAI();
    if (!topicActive(topic)) {setStatus('This guide is retired or has not been verified for this release.',true);renderTourPicker();return;}
    if (presenting())return;
    if(!canTourTopic(topic)||!allowedMenu(topic)){setStatus('This feature is not available for your account.',true);renderTourPicker();return;}
    const steps=library.tourPlan(topic.id,user.role);
    if (!steps.length) return;
    finishTour(false);
    togglePanel(false);
    const focus=document.activeElement;
    const menu=allowedMenu(topic),view=menu?.dataset.view;
    const initialIndex=currentFeature(menu,topic)&&steps.length>1?1:0;
    if(initialIndex===0)revealMenu(topic);
    const ring=make('div','ah-tour-ring');
    ring.setAttribute('aria-hidden','true'); ring.hidden=true;
    const box=make('section','ah-tour-coach');
    box.setAttribute('role','region');box.setAttribute('aria-label','Attendigo on-screen guide');
    const top=make('div','ah-tour-topline');
    const count=make('span','ah-tour-count');
    const close=make('button','ah-tour-close','×');close.type='button';close.setAttribute('aria-label','Exit on-screen guide');
    close.addEventListener('click',()=>finishTour(true));
    top.append(count,close);
    const title=make('strong','ah-tour-title'), instruction=make('p','ah-tour-instruction');
    instruction.setAttribute('aria-live','polite');
    const controls=make('div','ah-tour-controls');
    const back=make('button','ah-tour-secondary','Back'), next=make('button','ah-tour-primary','Next');
    back.type=next.type='button';
    back.addEventListener('click',()=>moveTour(-1));next.addEventListener('click',()=>moveTour(1));
    controls.append(back,next);box.append(top,title,instruction,controls);
    document.body.append(ring,box);
    tour={topic,steps,index:initialIndex,box,ring,count,title,instruction,back,next,focus};
    renderTour(true);
    if (!tour) return;
    tour.timer=setInterval(()=>renderTour(false),250);
    close.focus({preventScroll:true});
  }
  function appendIllustration(body,response,menu) {
    if (!topicActive(response.topic)) return;
    const visual=make('section','ah-visual-guide');
    visual.append(make('strong','ah-visual-title','Visual guide'));
    const path=make('div','ah-visual-path');
    if (menu?.matches('a,button')) {
      const group=menu.closest('.nav-group')?.querySelector('.nav-group-toggle .nav-label')?.textContent?.trim();
      if (group) path.append(make('span','ah-visual-parent',group));
      const node=make('span','ah-visual-target',menuLabel(menu,response.topic.title));
      path.append(node);
    } else path.append(make('span','ah-visual-target',response.title));
    visual.append(path);
    const plan=library.tourPlan(response.topic.id,user.role);
    const steps=make('ol','ah-visual-steps');
    (plan.length ? plan.map(step=>step.nav?menuLabel(menu,step.label):step.label) : response.steps).forEach((label,index)=>{
      const row=make('li','ah-visual-step');
      row.append(make('span','ah-visual-number',String(index+1)),make('span','',label));
      steps.append(row);
    });
    visual.append(steps);
    visual.append(make('small','ah-visual-caption','Interface map from the verified guide. No private screenshots.'));
    if (menu && plan.length && canTourTopic(response.topic)) {
      const start=make('button','ah-visual-start','Guide me on my screen');start.type='button';
      start.addEventListener('click',()=>startTour(response.topic));
      visual.append(start);
    }
    body.append(visual);
  }

  function showAnswer(response, spoken = false, aiText = '') {
    const article = addMessage('assistant', response.title);
    const body = article.querySelector('.attendigo-help-msg-body');
    if (aiText) {
      body.textContent = aiText;
    }
    {
      const list = make('ol', 'attendigo-help-steps');
      response.steps.forEach(step => list.append(make('li', '', step)));
      body.append(list);
      if (response.note) body.append(make('p', 'attendigo-help-note', response.note));
    }
    const menu = allowedMenu(response.topic);
    appendIllustration(body,response,menu);
    if (menu) {
      const button = make('button', 'attendigo-help-go', 'Open ' + (menu.querySelector('.nav-label')?.textContent?.trim() || response.topic.title));
      button.type = 'button';
      button.addEventListener('click', async () => {
        await checkAI();
        if(!topicActive(response.topic)){setStatus('This guide is no longer active.',true);return;}
        // Re-evaluate at activation in case role/navigation permissions changed.
        const allowed = allowedMenu(response.topic);
        if (!allowed) { setStatus('This menu is not available for your account.', true); return; }
        togglePanel(false);
        allowed.click();
      });
      body.append(button);
    }
    const read = make('button', 'attendigo-help-read', '🔊 Read answer');
    read.type = 'button';
    read.setAttribute('aria-label', 'Read this answer aloud');
    read.addEventListener('click', () => speakText(aiText || [response.title, ...response.steps, response.note].filter(Boolean).join('. ')));
    body.append(read);
    $('attendigoHelpMessages').scrollTop = $('attendigoHelpMessages').scrollHeight;
    if (spoken) speakText(aiText || [response.title, ...response.steps].join('. '));
  }
  async function ask(raw, spoken = false) {
    const question = String(raw || '').trim().slice(0, 320);
    if (busy || !question) return;
    if (hasSensitiveData(question)) {
      setStatus('Please remove names, LRNs, phone numbers and email addresses before asking.', true);
      return;
    }
    busy=true;
    $('attendigoHelpSend').disabled=true;
    setStatus('Checking current verified guides…');
    await checkAI();
    if(!open){busy=false;$('attendigoHelpSend').disabled=false;return;}
    if(/^(?:guide me(?: on my screen)?|show me on my screen|screen guide|start (?:a |the )?(?:tour|walkthrough))[?.!\s]*$/i.test(question)){
      $('attendigoHelpQuestion').value='';busy=false;$('attendigoHelpSend').disabled=false;
      if(lastTopic&&topicActive(lastTopic)&&allowedMenu(lastTopic)){await startTour(lastTopic);}else{await showTourPicker();}
      return;
    }
    addMessage('user', question);
    $('attendigoHelpQuestion').value = '';
    // Context is session-local; ambiguous new topics are never guessed.
    const followUp = /^(?:what next|what now|next step|how do i do that|show me|explain more|please explain|tell me more)[?.!\s]*$/i.test(question);
    const query = followUp && lastTopic ? lastTopic.keywords[0] : question;
    let response = library.answer(query, user.role);
    // A role may be generally eligible for a topic but lack the particular
    // designation or actual navigation link. Do not describe an unavailable
    // feature as if this account could use it.
    const inactive=Boolean(response.topic && !topicActive(response.topic));
    if(inactive){response={topic:null,title:policyValid()?'Guide awaiting review or unavailable':'Guide verification unavailable',steps:policyValid()?['This guide is not approved for the current release. Other verified walkthroughs are available from Guide me on my screen.','Contact your School Admin or platform support for the current instructions.']:['Reconnect or reload Attendigo to verify the current guides.','A previously verified guide can be used offline only while its verification and account authorization remain valid.'],note:'The guide will not guess outdated steps or bypass permissions.'};}
    const unavailable = Boolean(response.topic?.nav && !allowedMenu(response.topic));
    if (unavailable) {
      response = {
        topic: null,
        title: 'This feature is not available to your account',
        steps: [
          'The requested feature is not visible in your current Attendigo navigation.',
          'Check that you have the required role, teaching designation, assigned class or active school year.',
          'Ask the School Admin to confirm your authorization. The guide cannot enable restricted features.'
        ],
        note: 'Do not try to open another user\'s tools through a direct URL.'
      };
    }
    lastTopic = response.topic || null;
    busy = true;
    $('attendigoHelpSend').disabled = true;
    setStatus('Finding guidance…');
    let aiText = '';
    if (apiEnabled && response.topic && !unavailable && user.role !== 'SUPER_ADMIN' && (followUp || /\b(?:explain|why|troubleshoot|paliwanag|bakit)\b/i.test(question))) {
      abort = new AbortController();
      try {
        const result = await fetch('/api/help/ask', {
          method:'POST', credentials:'same-origin', cache:'no-store',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify({question:query, language:$('attendigoHelpLanguage').value}),
          signal: abort.signal
        });
        const json = await result.json().catch(() => ({}));
        if (result.ok && typeof json.answer === 'string') aiText = json.answer.slice(0,2400);
        else if (result.status === 401) setStatus('Your session expired. Please sign in again.', true);
      } catch (error) {
        if (error.name === 'AbortError') { aiText = ''; }
      } finally { abort = null; }
    }
    if (open) showAnswer(response, spoken, aiText);
    busy = false;
    $('attendigoHelpSend').disabled = false;
    if (open) setStatus(aiText ? 'AI guidance · Always verify before submitting records' : 'Verified feature guide · Read-only help');
  }
  function startVoice() {
    if (listening) { stopListening(); setStatus('Voice input stopped.'); return; }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { setStatus('Voice questions are unavailable in this browser. You can type instead.', true); return; }
    stopSpeech();
    recognition = new SpeechRecognition();
    recognition.lang = $('attendigoHelpLanguage').value === 'fil' ? 'fil-PH' : 'en-PH';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript.trim()) ask(transcript, true);
    };
    recognition.onerror = event => {
      const detail = event.error === 'not-allowed' ? 'Microphone access was denied. Type your question instead.' : 'Voice input could not hear clearly. Please try typing.';
      setStatus(detail, true);
    };
    recognition.onend = () => {
      listening = false;
      recognition = null;
      $('attendigoHelpMic')?.setAttribute('aria-pressed','false');
      $('attendigoHelpMic')?.classList.remove('is-listening');
    };
    try {
      recognition.start();
      listening = true;
      $('attendigoHelpMic').setAttribute('aria-pressed','true');
      $('attendigoHelpMic').classList.add('is-listening');
      setStatus('Listening… Please speak your Attendigo question.');
    } catch {
      stopListening();
      setStatus('Could not start voice input. Please type instead.', true);
    }
  }
  let policyRequest=null;
  function applyPolicy(data) {
    const next={revision:data.revision,topicRevisions:data.topicRevisions,activeIds:library.compatibleTopicIds(data,user.role),version:data.policyVersion,expires:Date.now()+3600000};
    const invalidated=policy&&policy.activeIds.some(id=>!next.activeIds.includes(id));
    policy=next;
    cachePolicy();
    if(invalidated){
      if(lastTopic&&!topicActive(lastTopic))lastTopic=null;
      if(tour&&!topicActive(tour.topic))finishTour(false);
      $('attendigoHelpMessages')?.replaceChildren();
      if($('attendigoHelpMessages'))addMessage('assistant','Help guides have been updated. Ask your question again for the current instructions.');
    }
    document.querySelectorAll('[data-help-topic]').forEach(chip=>{chip.hidden=!policyValid()||!policy.activeIds.includes(chip.dataset.helpTopic);});
    apiEnabled=Boolean(data.aiEnabled)&&policyValid();
    renderTourPicker();
  }
  async function checkAI() {
    if (!user) return;
    if(navigator.onLine===false||document.documentElement.dataset.attendigoOfflineMode==='true'){apiEnabled=false;document.querySelectorAll('[data-help-topic]').forEach(chip=>{chip.hidden=!policyValid()||!policy.activeIds.includes(chip.dataset.helpTopic);});renderTourPicker();return;}
    if(policyRequest)return policyRequest;
    policyRequest=(async()=>{
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),5000);
      try {
        const configPath=user.role==='SUPER_ADMIN'?'/api/platform/help/config':'/api/help/config';
        const res=await fetch(configPath,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        if(!res.ok){
          policy=null;clearPolicyCache();apiEnabled=false;lastTopic=null;finishTour(false);$('attendigoHelpMessages')?.replaceChildren();
          setStatus('Unable to verify current help guides. Try again when the help service is available.',true);
          return;
        }
        const data=await res.json();
        if(data.topicRevisions==null&&data.revision!==library.revision){policy=null;clearPolicyCache();apiEnabled=false;lastTopic=null;finishTour(false);$('attendigoHelpMessages')?.replaceChildren();setStatus('Your guide is from another release. Reload Attendigo when connected.',true);return;}
        applyPolicy(data);
        const disclosure=$('attendigoHelpDisclosure');
        if(disclosure)disclosure.textContent=apiEnabled?'Optional AI explains approved guide content. Do not enter personal information.':'Verified built-in guides. No records are sent to AI.';
      }catch{apiEnabled=false;}
      finally{clearTimeout(timer);if(!policyValid()){apiEnabled=false;document.querySelectorAll('[data-help-topic]').forEach(chip=>{chip.hidden=true;});}renderTourPicker();}
    })();
    try{await policyRequest;}finally{policyRequest=null;}
  }
  function init(identity,verified) {
    if (identity?.mustChangePassword || !library.forRole(identity?.role).length || $('attendigoHelpLauncher')) return;
    user = identity;
    restoreOfflinePolicy(verified);
    const launcher = make('button', 'attendigo-help-launcher');
    launcher.innerHTML = robotMarkup() + '<span class="attendigo-help-label">Ask Attendigo</span>';
    launcher.id = 'attendigoHelpLauncher';
    launcher.type = 'button';
    launcher.setAttribute('aria-controls', 'attendigoHelpPanel');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.setAttribute('aria-haspopup', 'dialog');
    launcher.title = 'Ask Attendigo for help';
    const panel = make('section', 'attendigo-help-panel');
    panel.id = 'attendigoHelpPanel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', 'Attendigo help assistant');
    panel.innerHTML = `
      <div class="attendigo-help-header">
        <div class="attendigo-help-brand">${robotMarkup()}<span><strong>Attendigo Guide</strong><small>Visual help · Interactive guides</small></span></div>
        <button id="attendigoHelpClose" type="button" aria-label="Close help assistant">×</button>
      </div>
      <div class="ah-help-actions"><button id="attendigoHelpTourEntry" class="ah-visual-start ah-main-tour-entry" type="button" aria-controls="attendigoHelpTourPicker" aria-expanded="false"><svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5m-2-15 6 3-3 1-1 3Z"/></svg><span>Guide me on my screen</span><span aria-hidden="true">›</span></button><small>Interactive highlights · No AI required</small></div>
      <section id="attendigoHelpTourPicker" class="ah-tour-picker" hidden aria-label="Choose an on-screen walkthrough">
        <div class="ah-picker-heading"><h3 id="attendigoHelpTourHeading" tabindex="-1">Choose a walkthrough</h3><button id="attendigoHelpTourBack" type="button" class="ah-tour-secondary">Back to chat</button></div>
        <label for="attendigoHelpTourSearch">Find a feature</label><input id="attendigoHelpTourSearch" type="search" autocomplete="off">
        <p id="attendigoHelpTourNotice" role="status" aria-live="polite">Checking verified walkthroughs…</p>
        <div id="attendigoHelpTourList" class="ah-tour-list"></div>
        <button id="attendigoHelpTourRetry" type="button" class="ah-tour-secondary">Retry guide availability</button>
      </section>
      <div class="attendigo-help-messages" id="attendigoHelpMessages" aria-label="Help conversation" aria-live="polite" aria-relevant="additions"></div>
      <div class="attendigo-help-suggestions" id="attendigoHelpSuggestions" aria-label="Suggested questions"></div>
      <form class="attendigo-help-form" id="attendigoHelpForm">
        <label for="attendigoHelpQuestion">Ask how to use Attendigo</label>
        <textarea id="attendigoHelpQuestion" rows="2" maxlength="320" required></textarea>
        <div class="attendigo-help-controls">
          <select id="attendigoHelpLanguage" aria-label="Voice language"><option value="en">English</option><option value="fil">Filipino</option><option value="ceb">Cebuano (AI text)</option></select>
          <button id="attendigoHelpMic" type="button" aria-label="Ask by voice" aria-pressed="false" title="Voice question">🎙</button>
          <button id="attendigoHelpSend" type="submit">Ask</button>
        </div>
      </form>
      <p class="attendigo-help-status" id="attendigoHelpStatus" role="status" aria-live="polite">Guidance only · No records are modified</p>
      <p class="attendigo-help-disclosure" id="attendigoHelpDisclosure">Built-in guide. Do not share personal details, passwords or private codes.</p>`;
    // Keep the primary header uncluttered. Dock Help & Support in the existing
    // sidebar, after the main navigation so it works for every staff role.
    // The dock stays in normal sidebar flow: it never covers dashboard actions.
    const sidebar = $('sidebar') || document.querySelector('[data-help-dock]');
    if (!sidebar) return;
    const dock = make('div', 'attendigo-help-dock');
    dock.id = 'attendigoHelpDock';
    dock.setAttribute('role', 'complementary');
    dock.setAttribute('aria-label', 'Help and Support');
    dock.append(make('span', 'attendigo-help-dock-title', 'HELP & SUPPORT'));
    dock.append(launcher);
    sidebar.append(dock);
    document.body.append(panel);
    const pageGuide=make('button','attendigo-help-chip');pageGuide.type='button';pageGuide.id='agPageGuide';pageGuide.hidden=true;
    $('attendigoHelpSuggestions').prepend(pageGuide);
    window.AttendigoServices?.attach(user,panel,()=>togglePanel(false));
    launcher.addEventListener('click', () => {
      // A phone/tablet sidebar is a temporary drawer. Close it first so the
      // help conversation is visible and its question field receives focus.
      if (sidebar.classList.contains('open')) {
        document.getElementById('sidebarBackdrop')?.click();
      }
      togglePanel();
    });
    $('attendigoHelpTourEntry').addEventListener('click',()=>{$('attendigoHelpTourPicker').hidden?showTourPicker():closePicker();});
    $('attendigoHelpTourBack').addEventListener('click',()=>{closePicker();$('attendigoHelpTourEntry').focus({preventScroll:true});});
    $('attendigoHelpTourRetry').addEventListener('click',showTourPicker);
    $('attendigoHelpTourSearch').addEventListener('input',renderTourPicker);
    $('attendigoHelpClose').addEventListener('click', () => togglePanel(false));
    $('attendigoHelpForm').addEventListener('submit', event => { event.preventDefault(); ask($('attendigoHelpQuestion').value); });
    $('attendigoHelpQuestion').addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        ask($('attendigoHelpQuestion').value);
      }
    });
    $('attendigoHelpMic').addEventListener('click', startVoice);
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      $('attendigoHelpMic').disabled = true;
      $('attendigoHelpMic').title = 'Voice recognition unavailable. Use the text box.';
    }
    document.addEventListener('keydown', event => {
      if (tour && event.key === 'Escape') { event.preventDefault(); finishTour(true); }
      else if(open && event.key==='Escape' && $('attendigoHelpTourPicker')?.hidden===false){event.preventDefault();closePicker();$('attendigoHelpTourEntry').focus({preventScroll:true});}
      else if (open && event.key === 'Escape') { event.preventDefault(); togglePanel(false); }
    });
    document.addEventListener('click', event => {
      if (!tour || !tour.steps[tour.index]?.nav || !tour.target?.matches('a,button') || !tour.target.contains(event.target)) return;
      const active = tour;
      const selectedStep = active.index;
      setTimeout(() => {
        if (tour !== active || tour.index !== selectedStep) return;
        if (tour.steps.length === 1) finishTour(false);
        else moveTour(1);
      }, 160);
    },true);
    const hideDuringPresentation = () => { if (presenting()) { finishTour(false); if (open) togglePanel(false); } };
    document.addEventListener('fullscreenchange',hideDuringPresentation);
    window.addEventListener('attendigo:offline-authorization-expired',()=>{policy=null;clearPolicyCache();apiEnabled=false;lastTopic=null;finishTour(false);if(open)togglePanel(false);});
    const presentationWatch = new MutationObserver(hideDuringPresentation);
    const classroom = $('classroomToolkit');
    if (classroom) presentationWatch.observe(classroom,{childList:true,subtree:true});
    const greeting = user.role === 'TEACHER'
      ? 'Hello! Ask me about class attendance, SF1, schedules, OB, leave or your DTR. I can guide you one step at a time.'
      : 'Hello! Ask me how to find or use Attendigo features available to your role.';
    addMessage('assistant', greeting);
    const suggestions = $('attendigoHelpSuggestions');
    const picks = user.role === 'TEACHER'
      ? ['class-attendance','dtr','classroom-toolkit','lunch-qr-presenter','sf1-import','leave','official-business','schedule']
      : user.role === 'GATE_KEEPER' ? ['gate-scan','technical','navigation']
      : ['schedule','teacher-assignment','sf2','leave','technical'];
    const topics = library.forRole(user.role);
    const suggested = [...topics.filter(topic=>topic.workspace),...picks.map(id=>topics.find(topic=>topic.id===id)).filter(Boolean)];
    suggested.forEach(topic => {
      const chip = make('button', 'attendigo-help-chip', topic.title);
      chip.type = 'button';chip.dataset.helpTopic=topic.id;chip.hidden=true;
      chip.addEventListener('click', () => ask(topic.title));
      suggestions.append(chip);
    });
    document.querySelectorAll('[data-help-topic]').forEach(chip=>{chip.hidden=!policyValid()||!policy.activeIds.includes(chip.dataset.helpTopic);});
    window.addEventListener('online',()=>{void checkAI();});
    window.addEventListener('attendigo:connectivity-restored',()=>{void checkAI();});
    checkAI();
  }
  if(window.attendigoStaffIdentity?.then)window.attendigoStaffIdentity.then(identity=>init(identity)).catch(()=>{});
  else {
    window.addEventListener('attendigo:session-verified',event=>init(event.detail?.user));
    window.addEventListener('attendigo:help-identity-ready',event=>init(event.detail?.user));
    if(window.__attendigoVerifiedSession?.user)init(window.__attendigoVerifiedSession.user);
    const onOffline = context => {
      if (!context?.user || !Number.isFinite(context.claims?.expiresAt)) return;
      init(context.user,{user:context.user,offline:true,expiresAt:new Date(context.claims.expiresAt).toISOString()});
    };
    window.addEventListener('attendigo:native-offline-ready',event=>onOffline(event.detail));
    onOffline(window.__attendigoOfflineContext);
  }
})();
