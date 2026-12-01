(() => {
'use strict';
if(!window.attendigoStaffIdentity)return;
window.attendigoStaffIdentity.then(identity=>{
 if(identity?.role!=='SUPER_ADMIN')return;
 const root=document.getElementById('platformHelpCenter');if(!root)return;
 root.hidden=false;
 const $=id=>document.getElementById(id);
 const status=(message,error=false)=>{const el=$('platformHelpStatus');el.textContent=message;el.classList.toggle('error',error);};
 const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
 let state=null,busy=false;
 // Super Admin's actual screen, not a simulated teacher portal or impersonation.
 let adminTour=null;
 function stopAdminTour(){
  if(!adminTour)return;
  clearInterval(adminTour.timer);adminTour.ring.remove();adminTour.box.remove();adminTour=null;
 }
 const adminSteps=[
  ['platformHelpMode','Automation mode','Choose how reviewed help topics become active. Unverified guides remain excluded.'],
  ['platformHelpAi','AI assistance','Enable or disable AI explanations. Verified walkthroughs do not require AI.'],
  ['platformHelpProvider','AI provider','Select an available server-configured provider or built-in guides only.'],
  ['platformHelpLimit','Daily AI attempts','Set a daily request cap. Provider billing and quota rules still apply.'],
  ['platformHelpTopics','Current guides and review queue','Review, approve or retire current guide revisions. No action is taken by the walkthrough.'],
  ['platformHelpAudit','Governance audit','Review the history of saved governance changes.']
 ];
 function isShown(target){return Boolean(target?.isConnected&&!target.closest('[hidden],[inert],[aria-hidden="true"]')&&target.getClientRects().length);}
 function adminPosition(scroll=false){
  if(!adminTour)return;
  if(!isShown(root)||document.fullscreenElement||document.querySelector('dialog[open]')){stopAdminTour();return;}
  const step=adminSteps[adminTour.index],target=$(step[0]);
  if(scroll&&target){const details=target.closest('details');if(details)details.open=true;target.scrollIntoView({block:'center',behavior:'instant'});}
  const visible=isShown(target);
  adminTour.title.textContent=step[1];
  adminTour.copy.textContent=visible?step[2]:'This control is not visible. Open its section or choose another step.';
  adminTour.count.textContent='Step '+(adminTour.index+1)+' of '+adminSteps.length;
  adminTour.back.disabled=adminTour.index===0;adminTour.next.textContent=adminTour.index===adminSteps.length-1?'Finish':'Next';
  adminTour.ring.hidden=!visible;
  if(!visible)return;
  const b=target.getBoundingClientRect(),w=document.documentElement.clientWidth,h=document.documentElement.clientHeight;
  const l=Math.max(2,b.left-4),t=Math.max(2,b.top-4),r=Math.min(w-2,b.right+4),bottom=Math.min(h-2,b.bottom+4);
  adminTour.ring.hidden=r<=l||bottom<=t;
  if(!adminTour.ring.hidden)Object.assign(adminTour.ring.style,{left:l+'px',top:t+'px',width:(r-l)+'px',height:(bottom-t)+'px'});
  adminTour.box.classList.toggle('ah-tour-top',b.top>h/2);
 }
 function startAdminTour(){
  if(!state){status('Refresh Help Intelligence Center before starting the walkthrough.',true);return;}
  if(!isShown(root)||document.fullscreenElement)return;
  stopAdminTour();
  const ring=el('div',undefined,'ah-tour-ring');ring.setAttribute('aria-hidden','true');
  const box=el('section',undefined,'ah-tour-coach');box.setAttribute('role','region');box.setAttribute('aria-label','Attendigo on-screen guide');
  const top=el('div',undefined,'ah-tour-topline'),count=el('span',undefined,'ah-tour-count');
  const close=el('button','×','ah-tour-close');close.type='button';close.setAttribute('aria-label','Exit on-screen guide');
  close.addEventListener('click',()=>{stopAdminTour();$('platformHelpTourEntry').focus({preventScroll:true});});top.append(count,close);
  const title=el('strong',undefined,'ah-tour-title'),copy=el('p',undefined,'ah-tour-instruction');
  const controls=el('div',undefined,'ah-tour-controls'),back=el('button','Back','ah-tour-secondary'),next=el('button','Next','ah-tour-primary');
  back.type=next.type='button';
  back.addEventListener('click',()=>{if(adminTour?.index>0){adminTour.index--;adminPosition(true);}});
  next.addEventListener('click',()=>{if(!adminTour)return;if(adminTour.index===adminSteps.length-1){stopAdminTour();$('platformHelpTourEntry').focus({preventScroll:true});}else{adminTour.index++;adminPosition(true);}});
  controls.append(back,next);box.append(top,title,copy,controls);document.body.append(ring,box);
  adminTour={index:0,ring,box,count,title,copy,back,next};
  adminPosition(true);if(adminTour){adminTour.timer=setInterval(()=>adminPosition(false),250);close.focus({preventScroll:true});}
 }

 async function request(options={}){
  const response=await fetch('/api/platform/help-center',{credentials:'same-origin',cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||'Help settings unavailable.');
  return data;
 }
 function render(){
  const p=state.policy;
  $('platformHelpMode').value=p.mode;$('platformHelpAi').checked=p.aiEnabled;
  $('platformHelpProvider').value=p.provider;$('platformHelpModel').value=p.model;
  $('platformHelpLimit').value=p.dailyLimit;
  const counts=state.topics.reduce((a,t)=>(a[t.status]=(a[t.status]||0)+1,a),{});
  $('platformHelpSummary').textContent='Release '+state.revision+' · '+(counts.active||0)+' active · '+(counts.review||0)+' pending review · '+(counts.invalid||0)+' invalid · '+(counts.retired||0)+' retired · '+state.usage+'/'+p.dailyLimit+' AI attempts today (UTC). '+(state.providerConfigured?'Provider configured.':'AI provider not configured or disabled.');
  const list=$('platformHelpTopics');list.replaceChildren();
  for(const t of state.topics){
   const row=el('details',undefined,'platform-help-topic');
   const title=el('summary',t.title+' — '+t.status.toUpperCase());row.append(title);
   row.append(el('p','Roles: '+t.roles.join(', ')));
   if(t.changed.length)row.append(el('p','Changed sources: '+t.changed.join(', ')));
   const steps=el('ol');t.steps.forEach(step=>steps.append(el('li',step)));row.append(steps,el('p',t.note));
   const controls=el('div',undefined,'toolbar-actions');
   if(t.status!=='retired'){
    const retire=el('button','Retire guide','outline-button');retire.type='button';
    retire.addEventListener('click',async()=>{if(busy||!window.AppDialog)return;if(await window.AppDialog.confirm('Retire this guide for all staff?',{title:'Retire help guide',confirmText:'Retire',variant:'danger'}))save({action:'retire',topicId:t.id,fingerprint:t.fingerprint});});
    controls.append(retire);
   }
   if(t.status==='retired'){
    const restore=el('button','Restore for validation','outline-button');restore.type='button';
    restore.addEventListener('click',()=>save({action:'restore',topicId:t.id,fingerprint:t.fingerprint}));controls.append(restore);
   }
   if(t.status==='review'&&t.valid){
    const approve=el('button','Approve this verified revision','primary-button');approve.type='button';
    approve.addEventListener('click',async()=>{if(busy||!window.AppDialog)return;if(await window.AppDialog.confirm('Have you personally checked these instructions against the current deployed interface and permissions?',{title:'Approve current guide revision',confirmText:'Approve'}))save({action:'approve',topicId:t.id,fingerprint:t.fingerprint,reviewed:true});});
    controls.append(approve);
   }
   if(t.status==='invalid')row.append(el('p','Missing or unsupported UI anchor. A source-code correction and review are required.'));
   row.append(controls);list.append(row);
  }
  $('platformHelpCandidates').textContent=state.candidateMenus.length?state.candidateMenus.map(m=>m.view+' ('+m.id+')').join(' · '):'No unmatched static navigation candidates.';
  $('platformHelpArchived').textContent=state.archived.length?state.archived.join(' · '):'No removed baseline topics.';
  const audit=$('platformHelpAudit');audit.replaceChildren();
  for(const a of state.history)audit.append(el('li',a.action+(a.topic_id?' · '+a.topic_id:'')+' · '+new Date(a.created_at).toLocaleString()));
 }
 async function load(){if(busy)return;busy=true;try{state=await request();render();status('Current release and policy loaded.');}catch(e){status(e.message,true);}finally{busy=false;}}
 async function save(change){if(busy||!state)return;busy=true;try{await request({method:'PUT',body:JSON.stringify({...change,version:state.version})});state=await request();render();status('Help policy saved.');}catch(e){status(e.message,true);}finally{busy=false;}}
 const tourEntry=el('button','Guide me on my screen','primary-button');tourEntry.type='button';tourEntry.id='platformHelpTourEntry';
 $('platformHelpReload').before(tourEntry);
 tourEntry.addEventListener('click',startAdminTour);
 document.addEventListener('keydown',event=>{if(adminTour&&event.key==='Escape'){event.preventDefault();stopAdminTour();tourEntry.focus({preventScroll:true});}});
 $('platformHelpReload').addEventListener('click',load);
 $('platformHelpSettings').addEventListener('submit',event=>{event.preventDefault();save({action:'settings',mode:$('platformHelpMode').value,aiEnabled:$('platformHelpAi').checked,provider:$('platformHelpProvider').value,model:$('platformHelpModel').value,dailyLimit:Number($('platformHelpLimit').value)});});
 load();
}).catch(()=>{});
})();