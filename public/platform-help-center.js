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
 $('platformHelpReload').addEventListener('click',load);
 $('platformHelpSettings').addEventListener('submit',event=>{event.preventDefault();save({action:'settings',mode:$('platformHelpMode').value,aiEnabled:$('platformHelpAi').checked,provider:$('platformHelpProvider').value,model:$('platformHelpModel').value,dailyLimit:Number($('platformHelpLimit').value)});});
 load();
}).catch(()=>{});
})();