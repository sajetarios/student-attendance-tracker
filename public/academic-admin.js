window.attendigoStaffIdentity.then(user => {

  const nav=document.getElementById('academicAdminNav'), panel=document.getElementById('academicAdminWorkspace');
  if(!nav||!panel)return;
  // Role visibility is controlled by the main portal after session validation.
  // Do not permanently disable the module because a cached session object was not yet ready.
  if(user.role!=='SCHOOL_ADMIN'){nav.hidden=true;return;}
  nav.hidden=false;
  const $=id=>document.getElementById(id), headers={'Content-Type':'application/json'};
  async function api(url,options={}){const r=await fetch(url,{...options,headers:{...headers,...options.headers},cache:'no-store'});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Request failed');return d;}
  function message(id,text,error=false){const el=$(id);el.textContent=text;el.className='inline-feedback '+(error?'error':'');}
  function show(){
    if(window.__attendigoVerifiedSession?.offline||!navigator.onLine)return;
    const params=new URLSearchParams(location.search);
    filteredYear=params.get('year');
    enrollmentStatus=params.get('status')==='ENROLLED';
    $('academicEnrollmentStatus').value=enrollmentStatus?'ENROLLED':'';
    document.querySelectorAll('#schoolWorkspace .view-panel').forEach(el=>{el.hidden=true;});
    panel.hidden=false;
    document.querySelectorAll('#sidebar .nav-item').forEach(item=>{
      item.classList.toggle('active',item===nav);
      if(item===nav)item.setAttribute('aria-current','page');
      else item.removeAttribute('aria-current');
    });
    const crumb=$('breadcrumbCurrent');
    if(crumb)crumb.textContent='School Years & Programs';
    $('schoolWorkspace').hidden=false;
    loadAll();
  }
  document.addEventListener('attendigo:open-academic',show);
  let filteredYear, enrollmentStatus, enrollmentRequest = 0;
  async function loadYears(){const d=await api('/api/school-years');const list=$('academicYearList'),select=$('academicSelectedYear'),old=select.value;list.replaceChildren();select.innerHTML='<option value="">Select a school year</option>';d.schoolYears.forEach(y=>{const o=document.createElement('option');o.value=y.schoolYearId;o.textContent=y.label+' · '+y.status;select.append(o);const row=document.createElement('div');row.className='academic-year-row';const info=document.createElement('div');const strong=document.createElement('strong');strong.textContent=y.label;const small=document.createElement('small');small.textContent=y.startDate+' to '+y.endDate+' · '+y.status;info.append(strong,small);row.append(info);if(y.status!=='ACTIVE'){const b=document.createElement('button');b.type='button';b.className='outline-button';b.textContent='Activate';b.addEventListener('click',()=>changeStatus(y.schoolYearId,'ACTIVE'));row.append(b);}else{const b=document.createElement('button');b.type='button';b.className='outline-button';b.textContent='Close year';b.addEventListener('click',()=>changeStatus(y.schoolYearId,'CLOSED'));row.append(b);}list.append(row);});if(filteredYear&&d.schoolYears.some(y=>y.schoolYearId===filteredYear))select.value=filteredYear;else if(old&&d.schoolYears.some(y=>y.schoolYearId===old))select.value=old;else{const active=d.schoolYears.find(y=>y.status==='ACTIVE');if(active)select.value=active.schoolYearId;}await loadEnrollments();}
  async function changeStatus(id,status){if(status==='CLOSED'&&!await AppDialog.confirm('Close this school year? Its enrollment records will become read-only.',{title:'Close school year',confirmText:'Close school year',variant:'danger'}))return;try{await api('/api/school-years/'+id+'/status',{method:'PATCH',body:JSON.stringify({status})});await loadYears();}catch(e){message('academicYearFeedback',e.message,true);}}
  async function loadPrograms(){const d=await api('/api/special-programs'),host=$('academicProgramList');programCatalog=d.programs;host.replaceChildren();d.programs.forEach(p=>{const row=document.createElement('div');row.className='academic-year-row';const label=document.createElement('strong');label.textContent=p.code+' · '+p.name;row.append(label);host.append(row);});}
  async function loadEnrollments(){const request=++enrollmentRequest,id=$('academicSelectedYear').value,host=$('academicEnrollmentRows');host.replaceChildren();if(!id){host.innerHTML='<tr><td colspan="5" class="empty-cell">Select a school year.</td></tr>';return;}const d=await api('/api/school-years/'+id+'/enrollments'+(enrollmentStatus?'?status=ENROLLED':''));if(request!==enrollmentRequest||id!==$('academicSelectedYear').value)return;if(!d.enrollments.length){host.innerHTML='<tr><td colspan="5" class="empty-cell">No learners enrolled for this year.</td></tr>';return;}d.enrollments.forEach(e=>{const tr=document.createElement('tr');[e.studentId,e.fullName,e.gradeLevel,e.section,e.status].forEach((v,i)=>{const td=document.createElement('td');td.dataset.axField=['id','name','grade','section','status'][i];td.textContent=v??'';tr.append(td);});const programs=document.createElement('td');programs.dataset.axField='program';programs.textContent=(e.programs||[]).map(p=>(p.primary?'★ ':'')+p.code).join(', ')||'None';tr.append(programs);const action=document.createElement('td');action.dataset.axField='action';const select=document.createElement('select');select.setAttribute('aria-label','Special program');const empty=document.createElement('option');empty.value='';empty.textContent='Select program';select.append(empty);programCatalog.filter(p=>p.active).forEach(p=>{const o=document.createElement('option');o.value=p.programTypeId;o.textContent=p.code+' · '+p.name;select.append(o);});const btn=document.createElement('button');btn.type='button';btn.className='outline-button';btn.textContent='Set primary';btn.addEventListener('click',async()=>{if(!select.value)return message('academicEnrollmentFeedback','Select a program first.',true);try{const outcome=await api('/api/special-programs/assignments/bulk',{method:'POST',body:JSON.stringify({action:'ASSIGN',enrollmentIds:[e.enrollmentId],programTypeId:select.value})});message('academicEnrollmentFeedback',outcome.count?'Primary program updated.':'This learner already has that primary program.');await loadEnrollments();document.dispatchEvent(new Event('attendigo:requests-changed'));}catch(err){message('academicEnrollmentFeedback',err.message,true);}});action.append(select,btn);tr.append(action);host.append(tr);});}
  async function loadAll(){try{await loadPrograms();await loadYears();}catch(e){message('academicYearFeedback',e.message,true);}}
  $('academicYearForm').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form);try{await api('/api/school-years',{method:'POST',body:JSON.stringify({label:f.get('label'),startDate:f.get('startDate'),endDate:f.get('endDate')})});form.reset();message('academicYearFeedback','School year created.');await loadYears();}catch(err){message('academicYearFeedback',err.message,true);}});
  $('academicProgramForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    const submit=form.querySelector('[type="submit"]');
    const values=new FormData(form);
    const code=String(values.get('code')||'').trim().toUpperCase();
    const name=String(values.get('name')||'').trim();
    if(submit)submit.disabled=true;
    try{
      await api('/api/special-programs',{method:'POST',body:JSON.stringify({code,name,description:values.get('description')})});
    }catch(err){
      message('academicProgramFeedback',err.message,true);
      if(submit)submit.disabled=false;
      return;
    }
    form.reset();
    message('academicProgramFeedback','');
    try{await loadPrograms();}
    catch(err){message('academicProgramFeedback','Program saved, but the list could not refresh: '+err.message,true);}
    if(submit)submit.disabled=false;
    if(window.AppDialog?.alert)await window.AppDialog.alert(code+' · '+name+' has been added successfully.',{title:'Program successfully added',eyebrow:'SUCCESS',confirmText:'Done'});
  });
  $('academicSelectedYear').addEventListener('change',()=>{
    filteredYear=undefined;
    loadEnrollments().catch(e=>message('academicEnrollmentFeedback',e.message,true));
  });
  $('academicEnrollmentStatus').addEventListener('change',event=>{
    enrollmentStatus=event.currentTarget.value==='ENROLLED';
    loadEnrollments().catch(e=>message('academicEnrollmentFeedback',e.message,true));
  });
  $('academicEnrollmentForm').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;const f=new FormData(form),id=$('academicSelectedYear').value;if(!id)return message('academicEnrollmentFeedback','Select a school year first.',true);try{await api('/api/school-years/'+id+'/enrollments',{method:'POST',body:JSON.stringify({studentId:f.get('studentId'),gradeLevel:f.get('gradeLevel'),section:f.get('section'),enrollmentDate:f.get('enrollmentDate')})});form.reset();message('academicEnrollmentFeedback','Learner enrolled.');await loadEnrollments();}catch(err){message('academicEnrollmentFeedback',err.message,true);}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!panel.hidden)loadAll();});
  // The portal may have resolved this deep link before the deferred module loaded.
  if(document.querySelector('.portal-layout')?.dataset.schoolAdminView==='academic')show();
});
