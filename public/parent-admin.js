(() => {

  const $ = id => document.getElementById(id); const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  async function api(url, options={}) { const headers = new Headers(options.headers||{});  if(options.body) headers.set('Content-Type','application/json'); const r=await fetch(url,{...options,headers,cache:'no-store'}); const d=await r.json().catch(()=>({})); if(r.status===401){location.replace('/portal-login.html');throw Error('Session expired.');}if(!r.ok) throw new Error(d.error||`Request failed (${r.status})`); return d; }
  async function init(){ const me=await api('/api/auth/me'); if(me.user.role!=='SCHOOL_ADMIN'){ location.replace('/portal.html'); return; } await Promise.all([load(),loadParentSubjectNotices()]); }

  async function loadParentSubjectNotices(){
    const feedback=$('parentSubjectNoticeFeedback');
    try{
      const data=await api('/api/parent/subject-notifications/settings');
      $('parentSubjectNoticeEnable').checked=Boolean(data.enabled);
      feedback.textContent=data.enabled?'Subject alerts are enabled for this school.':'Subject alerts are disabled for this school.';
    }catch(error){feedback.textContent=error.message;$('parentSubjectNoticeSave').disabled=true;}
  }
  $('parentSubjectNoticeSave').addEventListener('click',async()=>{
    const enabled=$('parentSubjectNoticeEnable').checked;
    const feedback=$('parentSubjectNoticeFeedback');
    if(enabled&&!(await AppDialog.confirm('Enable in-app notifications after every finalized subject register for all verified parent-child links? Check your parent contact permissions and approved relationships first.',{
      title:'Enable guardian subject alerts',confirmText:'Enable alerts'
    }))){$('parentSubjectNoticeEnable').checked=false;return;}
    $('parentSubjectNoticeSave').disabled=true;feedback.textContent='Saving…';
    try{
      await api('/api/parent/subject-notifications/settings',{method:'PUT',body:JSON.stringify({enabled})});
      feedback.textContent=enabled?'Subject alerts enabled. Only future finalizations will trigger notifications.':'Subject alerts disabled.';
    }catch(error){feedback.textContent=error.message;await loadParentSubjectNotices();}
    finally{$('parentSubjectNoticeSave').disabled=false;}
  });
  let currentTab='all', lastParents=[], lastRegistrations=[];
  const count = n => Number(n||0).toLocaleString('en-PH');
  function decorate(){
    const parents=lastParents, registrations=lastRegistrations;
    const verified=parents.filter(x=>x.active && (x.children||[]).some(c=>c.status==='APPROVED')).length;
    const inactive=parents.filter(x=>!x.active).length;
    [['statTotal',parents.length],['statVerified',verified],['statPending',registrations.length],['statInactive',inactive],['tabAll',parents.length],['tabVerified',verified],['tabPending',registrations.length],['tabInactive',inactive]].forEach(([id,n])=>{const el=$(id);if(el)el.textContent=count(n)});
    const q=($('parentSearch')?.value||'').toLowerCase().trim();const status=$('parentStatusFilter')?.value||'all';
    document.querySelectorAll('#parentRows tr').forEach((tr,i)=>{const x=parents[i];if(!x)return;const verified=x.active&&(x.children||[]).some(c=>c.status==='APPROVED');const match=[x.displayName,x.username,x.mobile,...(x.children||[]).flatMap(c=>[c.fullName,c.studentId])].join(' ').toLowerCase().includes(q);tr.hidden=!(match&&(currentTab==='all'||currentTab==='verified'&&verified||currentTab==='inactive'&&!x.active)&&(status==='all'||status==='verified'&&verified||status==='inactive'&&!x.active));tr.querySelectorAll('td').forEach((td,j)=>td.dataset.label=['Parent','Mobile','Linked students','Status','Actions'][j]);});
    document.querySelectorAll('#pendingRows tr').forEach((tr,i)=>{const x=registrations[i];if(!x)return;tr.hidden=!([x.displayName,x.username,x.mobile,x.studentName,x.studentId].join(' ').toLowerCase().includes(q));tr.querySelectorAll('td').forEach((td,j)=>td.dataset.label=['Parent','Student','Submitted','Decision'][j]);});
    $('pendingPanel').hidden=currentTab!=='pending';$('accountsPanel').hidden=currentTab==='pending';document.querySelectorAll('.parent-tab').forEach(b=>{const active=b.dataset.tab===currentTab;b.classList.toggle('selected',active);b.setAttribute('aria-selected',String(active));});
  }
  async function load(){ try { const [p,r]=await Promise.all([api('/api/parents'),api('/api/parents/registrations')]);
    lastParents=p.parents||[];lastRegistrations=r.registrations||[];
    $('pendingRows').innerHTML=r.registrations.length?r.registrations.map(x=>`<tr><td><strong>${esc(x.displayName)}</strong><small class="table-subtext">${esc(x.username)} · ${esc(x.mobile)}</small></td><td>${esc(x.studentName)}<small class="table-subtext">${esc(x.studentId)} · ${esc(x.gradeLevel)} ${esc(x.section)}</small></td><td>${new Date(x.createdAt).toLocaleDateString('en-PH')}</td><td><div class="action-row"><button class="primary-button small-btn" data-approve="${esc(x.userId)}">Approve</button><button class="outline-button small-btn" data-reject="${esc(x.userId)}">Reject</button></div></td></tr>`).join(''):'<tr><td colspan="4" class="empty-cell">No pending registrations.</td></tr>';
    $('parentRows').innerHTML=p.parents.length?p.parents.map(x=>`<tr><td><strong>${esc(x.displayName)}</strong><small class="table-subtext">${esc(x.username)}</small></td><td>${esc(x.mobile||'—')}</td><td>${(x.children||[]).map(c=>`<div><strong>${esc(c.fullName||c.studentId)}</strong><small class="table-subtext">${esc(c.studentId)} · ${esc(c.relationship)} · ${esc(c.status)}</small>${c.status==='APPROVED'?`<button class="outline-button small-btn" data-unlink="${esc(x.userId)}" data-student="${esc(c.studentId)}">Revoke link</button>`:''}</div>`).join('')||'No linked children'}</td><td><span class="account-status ${x.active?'active':'inactive'}">${x.active?'Active':'Inactive'}</span></td><td><div class="action-row"><button class="outline-button small-btn" data-toggle="${esc(x.userId)}" data-active="${x.active?'false':'true'}">${x.active?'Deactivate':'Reactivate'}</button>${x.active?`<button class="outline-button small-btn" data-link="${esc(x.userId)}">Link another child</button>`:'' }</div></td></tr>`).join(''):'<tr><td colspan="5" class="empty-cell">No parent accounts yet.</td></tr>';
    decorate();
  }catch(e){$('pageFeedback').textContent=e.message;$('pageFeedback').className='form-feedback error';}}
  $('createForm').addEventListener('submit',async e=>{e.preventDefault();$('createButton').disabled=true;$('createFeedback').className='form-feedback';try{await api('/api/parents',{method:'POST',body:JSON.stringify({username:$('username').value.trim(),displayName:$('displayName').value.trim(),mobile:$('mobile').value.trim(),studentId:$('studentId').value.trim(),relationship:$('relationship').value,password:$('password').value})});$('createForm').reset();$('createFeedback').textContent='Parent account created and child relationship approved.';$('createFeedback').className='form-feedback';await load();}catch(err){$('createFeedback').textContent=err.message;$('createFeedback').className='form-feedback error';}finally{$('createButton').disabled=false;}});
  document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;try{if(b.dataset.approve){if(!await AppDialog.confirm('Approve this parent account and the pending child relationship?',{title:'Approve parent registration',confirmText:'Approve account'}))return;await api(`/api/parents/${b.dataset.approve}/approve`,{method:'POST',body:'{}'});}else if(b.dataset.reject){if(!await AppDialog.confirm('Reject this registration? The parent will not be able to sign in.',{title:'Reject parent registration',confirmText:'Reject registration',variant:'danger'}))return;await api(`/api/parents/${b.dataset.reject}/reject`,{method:'POST',body:'{}'});}else if(b.dataset.toggle){const active=b.dataset.active==='true';if(!await AppDialog.confirm(`${active?'Reactivate':'Deactivate'} this parent account?`,{title:active?'Reactivate parent account':'Deactivate parent account',confirmText:active?'Reactivate account':'Deactivate account',variant:active?'primary':'danger'}))return;await api(`/api/parents/${b.dataset.toggle}`,{method:'PATCH',body:JSON.stringify({active})});}else if(b.dataset.unlink){if(!await AppDialog.confirm('Revoke this parent-child relationship? Attendance history will remain.',{title:'Revoke parent-child link',confirmText:'Revoke link',variant:'danger'}))return;await api(`/api/parents/${b.dataset.unlink}/links/${encodeURIComponent(b.dataset.student)}`,{method:'DELETE'});}else if(b.dataset.link){if(!lastParents.some(parent=>String(parent.userId)===b.dataset.link&&parent.active))throw new Error('Reactivate the parent account before linking a child.');const studentId=await AppDialog.prompt('Enter the student ID to link to this parent account.', '', {title:'Link a student',label:'Student ID',placeholder:'Enter student ID',maxLength:100,required:true});if(!studentId)return;const relationship=await AppDialog.prompt('Choose the relationship to the student.', '', {title:'Set parent relationship',label:'Relationship',placeholder:'Choose relationship',selectOptions:['Mother','Father','Guardian','Other authorized caregiver'],required:true});if(!relationship)return;await api(`/api/parents/${b.dataset.link}/links`,{method:'POST',body:JSON.stringify({studentId,relationship})});}else return;await load();}catch(err){$('pageFeedback').textContent=err.message;$('pageFeedback').className='form-feedback error';}});
  $('openCreate').addEventListener('click',()=>{const panel=$('createPanel');panel.hidden=false;panel.scrollIntoView({behavior:'smooth',block:'start'});$('username').focus({preventScroll:true});});
  $('closeCreate').addEventListener('click',()=>{$('createPanel').hidden=true;});
  document.querySelectorAll('.parent-tab').forEach(b=>b.addEventListener('click',()=>{currentTab=b.dataset.tab;decorate();}));
  $('parentSearch').addEventListener('input',decorate);$('parentStatusFilter').addEventListener('change',decorate);
  $('backButton').addEventListener('click',()=>location.assign('/portal.html'));$('refreshButton').addEventListener('click',load);init().catch(e=>{ $('pageFeedback').textContent=e.message; $('pageFeedback').className='form-feedback error'; });
})();
