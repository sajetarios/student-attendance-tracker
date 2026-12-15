'use strict';
// Staff lunch QR presenter: privileged assignments and teacher-only self-service.
// All requests use the existing HttpOnly staff session; no tokens enter localStorage.
(() => {
  const $ = id => document.getElementById(id);
  const dateNow = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',
    year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const slotLabel = slot => slot === 'AM_OUT' ? 'AM Out' : 'PM In';
  async function request(path, options = {}) {
    const response = await fetch(path,{credentials:'same-origin',cache:'no-store',
      ...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});
    const data = await response.json().catch(()=>({}));
    if(!response.ok)throw Object.assign(new Error(data.error || ('Request failed ('+response.status+')')),{status:response.status});
    return data;
  }
  function initScanner(user) {
    if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(user?.role)||user.mustChangePassword)return;
    const card=$('staffLunchScannerCard'),view=$('myGateAttendanceView');
    if(!card||card.dataset.ready)return;
    card.dataset.ready='true';card.hidden=false;
    const open=$('staffLunchScannerOpen'),stop=$('staffLunchScannerStop'),panel=$('staffLunchScannerPanel');
    const input=$('staffLunchScannerLink'),paste=$('staffLunchScannerContinue'),status=$('staffLunchScannerStatus');
    let camera=null,startTask=null,stopTask=null,sequence=0,accepting=false;
    const say=(text,error=false)=>{status.textContent=text;status.classList.toggle('is-error',error);};
    const offline=()=>navigator.onLine===false;
    function offlineNotice(){
      say('Offline scanning needs current prepared staff access on this device. Open Attendigo online to prepare it, or ask the Gatekeeper to capture your badge for review.',true);
    }
    async function canCaptureOffline(){
      try{
        const claims=await window.AttendigoOfflineAuthorizationStore?.authorize?.(user.role);
        return !!(claims&&claims.schoolId===String(user.schoolId)&&claims.accountId===String(user.userId));
      }catch{return false;}
    }
    function parseLink(text){
      try{
        const url=new URL(String(text||'').trim(),location.origin);
        const productionHosts=new Set(['attendigo.tech','www.attendigo.tech','student-attendance-tracker-jmp4.onrender.com']);
        const sameProduction=url.protocol==='https:'&&location.protocol==='https:'&&
          !url.port&&!location.port&&productionHosts.has(url.hostname)&&productionHosts.has(location.hostname);
        if((url.origin!==location.origin&&!sameProduction)||url.username||url.password||
          url.pathname!=='/staff-lunch-checkin.html'||url.search)return null;
        const fragment=new URLSearchParams(url.hash.slice(1));
        const id=String(fragment.get('id')||''),token=String(fragment.get('token')||'');
        if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)||!/^[a-zA-Z0-9_-]{43}$/.test(token))return null;
        return '/staff-lunch-checkin.html#'+new URLSearchParams({id,token,...(['AM_OUT','PM_IN'].includes(fragment.get('slot'))?{slot:fragment.get('slot')}:{})}).toString();
      }catch{return null;}
    }
    async function stopCamera(){
      ++sequence;
      if(stopTask)return stopTask;
      const previous=camera,starting=startTask;
      camera=null;startTask=null;panel.hidden=true;open.disabled=true;
      stopTask=(async()=>{
        if(starting)try{await starting;}catch{}
        if(previous){
          try{if(previous.isScanning)await previous.stop();}catch{}
          try{await previous.clear();}catch{}
        }
      })();
      try{await stopTask;}finally{stopTask=null;open.disabled=accepting;}
    }
    async function accept(text){
      if(accepting)return;
      const path=parseLink(text);
      if(!path){say('Use the current Lunch QR from your department. This is not a valid lunch QR link for this Attendigo.',true);return;}
      accepting=true;
      if(offline()&&!await canCaptureOffline()){accepting=false;offlineNotice();return;}
      input.value='';open.disabled=true;paste.disabled=true;
      say('QR read. Opening your staff confirmation in this signed-in Attendigo…');
      await stopCamera();
      location.assign(path);
    }
    open.addEventListener('click',async()=>{
      if(accepting||camera||startTask)return;
      if(offline()&&!await canCaptureOffline()){offlineNotice();return;}
      if(accepting||camera||startTask)return;
      if(stopTask)await stopTask;
      if(typeof window.Html5Qrcode!=='function'){
        say('Camera scanner is unavailable. Paste a lunch QR link below, or reload Attendigo while online.',true);return;
      }
      const attempt=++sequence;
      open.disabled=true;panel.hidden=false;
      say('Allow camera access, then point at your department Lunch QR.');
      const instance=new window.Html5Qrcode('staffLunchScannerReader',{verbose:false,
        ...(window.Html5QrcodeSupportedFormats?{formatsToSupport:[window.Html5QrcodeSupportedFormats.QR_CODE]}:{})});
      camera=instance;
      try{
        startTask=instance.start({facingMode:'environment'},{fps:10,qrbox:{width:220,height:220}},text=>{void accept(text);});
        await startTask;
        if(attempt!==sequence)return;
        startTask=null;
        say('Point at your department Lunch QR. Your existing staff sign-in will be used.');
      }catch(error){
        if(attempt!==sequence)return;
        startTask=null;
        await stopCamera();
        say('Camera could not start. Allow camera access in your browser, or paste the QR link below.',true);
      }
    });
    stop.addEventListener('click',async()=>{await stopCamera();say('Camera stopped. You can open it again or paste a lunch QR link.');});
    paste.addEventListener('click',()=>{void accept(input.value);});
    input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();void accept(input.value);}});
    const pause=()=>{if(camera||startTask)void stopCamera();};
    window.addEventListener('pagehide',pause);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
    if(view&&typeof MutationObserver==='function')new MutationObserver(()=>{if(view.hidden)pause();})
      .observe(view,{attributes:true,attributeFilter:['hidden']});
    window.addEventListener('offline',()=>{say('Offline. Prepared staff can scan and save for review; the server checks attendance after reconnection.');});
    window.addEventListener('online',()=>{
      if(!accepting&&!camera&&!startTask){open.disabled=false;say('Connected. Scan a current Lunch QR or paste its link.');}
    });
    if(offline())say('Offline. Scan using your prepared staff access; saved scans await server verification and independent review.');
  }
  async function init(user) {
    initScanner(user);
    if(!['DEPARTMENT_HEAD','TEACHER'].includes(user?.role))return;
    const admin=user.role==='DEPARTMENT_HEAD';
    const host=$(admin?'staffLunchAdminCard':'staffLunchPresenterCard');
    if(!host)return;
    host.hidden=false;
    const status=$(admin?'staffLunchAdminStatus':'staffLunchPresenterStatus');
    const slot=$(admin?'staffLunchAdminSlot':'staffLunchPresenterSlot');
    const day=$(admin?'staffLunchAdminDay':'staffLunchPresenterDay');
    const action=$(admin?'staffLunchAssign':'staffLunchIssueQr');
    const revoked=admin?$('staffLunchRevoke'):null;
    const output=admin?null:$('staffLunchQrImage');
    const expiry=admin?null:$('staffLunchQrExpiry');
    const teacherSelect=admin?$('staffLunchTeacher'):null;
    const teacherCount=admin?$('staffLunchTeacherCount'):null;
    const selectedTeacherIds=()=>teacherSelect ? [...teacherSelect.querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value) : [];
    function updateSelectionCount(){
      if(teacherCount){const n=selectedTeacherIds().length;teacherCount.textContent=n+' teacher'+(n===1?'':'s')+' selected';}
    }
    teacherSelect?.addEventListener('change',updateSelectionCount);
    const departmentSelect=admin?$('staffLunchDepartment'):null;
    const activeList=admin?$('staffLunchAssignedList'):null;
    const enabledSwitch=$('staffLunchEnabled'),saveEnabled=$('staffLunchSaveEnabled');
    const windowToggle=$('staffLunchWindowsEnabled'),windowFields=$('staffLunchWindows');
    const windowInputs={AM_OUT:[$('staffLunchAMOutStart'),$('staffLunchAMOutEnd')],PM_IN:[$('staffLunchPMInStart'),$('staffLunchPMInEnd')]};
    windowToggle?.addEventListener('change',()=>{if(windowFields)windowFields.hidden=!windowToggle.checked;});
    let eligibleTeachers=[];
    let assigned=false,expiryMonotonicDeadline=0,rotationMonotonicDeadline=0,busy=false;
    let generation=0,retryAt=0;
    let enterOffline;
    let unreachable=false,checking=false,probeAfter=0;
    const disconnected=()=>navigator.onLine===false||unreachable;
    const network=$('lunchNetwork'),gps=$('lunchGps'),clock=$('lunchClock');
    function indicate(label,located=false){
      if(admin)return;
      if(network)network.textContent=label;
      if(gps)gps.textContent=located?'GPS verified':'GPS required';
    }
    function countdown(){
      if(!clock)return;
      clock.hidden=!rotationMonotonicDeadline;
      if(clock.hidden)return;
      const seconds=Math.max(0,Math.ceil((Math.min(rotationMonotonicDeadline,expiryMonotonicDeadline)-performance.now())/1000));
      clock.textContent=seconds+'s';
      clock.setAttribute('aria-label','QR refresh in '+seconds+' seconds');
      clock.style.setProperty('--remaining',Math.min(360,seconds*12)+'deg');
    }
    async function presenterInfo(){
      const options=typeof AbortSignal!=='undefined'&&AbortSignal.timeout?{signal:AbortSignal.timeout(8000)}:{};
      return request('/api/staff-attendance/lunch/presenter?'+new URLSearchParams({slot:slot.value}).toString(),options);
    }
    const outage=error=>error instanceof TypeError||error.name==='TimeoutError'||error.status>=500;
    const snapshots=window.AttendigoOfflineSnapshots;
    let persisted=false,eventsDate='',saving=null;
    const entries=['AM_OUT','PM_IN'];
    let preferred='',selectedByTeacher=false;
    // A remembered choice is a display preference, never permission to issue a QR.
    function restoreChoice(active){
      const available=entries.filter(entry=>active?.[entry]);
      const choice=[preferred,slot.value,...available].find(entry=>available.includes(entry));
      slot.value=choice||[preferred,slot.value,...entries].find(entry=>entries.includes(entry));
    }
    async function remember(){
      const current=pass;
      if(!current||!snapshots?.saveLunch)return;
      try{
        const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
        if(!claims||current!==pass||!matches(current,claims))return;
        const recorded=eventsDate===current.date?knownEvents.map(e=>e.slot):[];
        saving=(saving||Promise.resolve()).catch(()=>{}).then(()=>snapshots.saveLunch(claims,{pass:current,recorded,selectedSlot:preferred||slot.value}));
        await saving;
        if(current===pass)persisted=true;
      }catch{if(current===pass)persisted=false;}
    }
    function matches(data,claims){
      return data&&claims.schoolId===data.schoolId&&claims.accountId===data.accountId&&
        claims.departmentId===data.departmentId&&claims.epoch===data.epoch&&
        claims.schoolId===String(user.schoolId)&&claims.accountId===String(user.userId);
    }
    async function forget(){
      pass=null;persisted=false;
      await saving?.catch(()=>{});
      await snapshots?.clearLunch?.();
    }
    async function restore(){
      if(!snapshots?.readLunch||!user.userId||pass)return;
      const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
      if(!claims)return;
      const saved=await snapshots.readLunch(claims);
      if(pass||!matches(saved?.pass,claims))return;
      if(!selectedByTeacher&&saved.pass.date===new Date(Date.now()+28800000).toISOString().slice(0,10)&&entries.includes(saved.selectedSlot)&&saved.pass.slots[saved.selectedSlot]){
        preferred=saved.selectedSlot;
        slot.value=preferred;
      }
      if(!disconnected())return;
      pass=saved.pass;persisted=true;
      eventsDate=pass.date;
      knownEvents=saved.recorded.map(slot=>({slot}));
    }
    let pass=null,preparing=false,knownEvents=[],readyText='',lastAttempt=0;
    const ownId=entry=>'lunch:'+user.schoolId+':'+user.userId+':'+pass.date+':'+entry;
    const pending=new Set();
    function showReady(text){
      readyText=text;
      const line=$('staffLunchReady');
      if(line)line.textContent=text;
      const center=$('ascReadiness');
      if(center&&!$('ascLunchReady')){
        const row=document.createElement('p');
        row.id='ascLunchReady';row.className='asc-readiness-line';
        center.after(row);
      }
      if($('ascLunchReady'))$('ascLunchReady').textContent=text;
    }
    async function access(){
      const store=window.AttendigoOfflineAuthorizationStore;
      if(!pass||!store?.signLunchCapture||!window.AttendigoOffline?.enqueueForVerifiedClaims||
        !window.AttendigoOfflineQrRender?.renderToCanvas)return null;
      const claims=await store.authorize('TEACHER');
      if(!claims||!matches(pass,claims))return null;
      const at=await store.captureTimestamp('TEACHER'),ms=Date.parse(at);
      if(!pass||!Number.isFinite(ms)||new Date(ms+28800000).toISOString().slice(0,10)!==pass.date)return null;
      const active={};
      for(const [entry,grant] of Object.entries(pass.slots)){
        const code=grant.codes[Math.floor(ms/30000)*30];
        if(code&&ms<grant.until)active[entry]={...code,point:grant.point,until:grant.until};
      }
      return {claims,at,ms,active};
    }
    async function prepare(){
      if(admin||!user.userId||preparing)return;
      preparing=true;
      try{
        if(!disconnected()&&Date.now()-lastAttempt>(pass&&Object.keys(pass.slots).length?900000:60000)){
          lastAttempt=Date.now();
          const data=await request('/api/staff-attendance/lunch/offline-pass');
          if(!Object.keys(data.slots).length)await forget();
          pass=data;persisted=false;
          if(!Object.keys(pass.slots).length){showReady('');return;}
        }
        if(pass&&!Object.keys(pass.slots).length){showReady('');return;}
        if(pass&&!persisted)await remember();
        const ctx=await access();
        const slots=ctx?Object.keys(ctx.active):[];
        showReady(slots.length?'Lunch QR ready offline · '+slots.map(slotLabel).join(' / ')+(persisted?'. Saved on this device.':'. Storage unavailable. Keep this tab open.'):
          'Lunch QR offline unavailable. Check your assignment, operating hours and prepared staff access while online.');
      }catch(error){
        if(error.status===401||error.status===403)await forget().catch(()=>{});
        showReady('Lunch QR preparation unavailable. Reconnect and reopen this page.');
      }finally{preparing=false;}
    }
    async function offlineCode(entry,position){
      const ctx=await access(),code=ctx?.active[entry];
      if(!code)throw Error('No current offline pass for this slot. Reconnect to prepare Lunch QR.');
      const p=code.point,g=position;
      if(!g||![g.latitude,g.longitude,g.accuracyMeters,g.capturedAt,p.latitude,p.longitude,p.radiusMeters].every(Number.isFinite)||
        Math.abs(Date.now()-g.capturedAt)>30000||g.accuracyMeters<=0||g.accuracyMeters>25)
        throw Error('A fresh GPS reading accurate to 25 m or better is required offline.');
      const rad=Math.PI/180;
      const h=Math.sin((p.latitude-g.latitude)*rad/2)**2+Math.cos(p.latitude*rad)*Math.cos(g.latitude*rad)*Math.sin((p.longitude-g.longitude)*rad/2)**2;
      if(!(12742000*Math.asin(Math.sqrt(h))+g.accuracyMeters<=p.radiusMeters))
        throw Error('Move closer to the approved department location and retry.');
      return {...ctx,code};
    }
    async function saveOwn(entry,position){
      const {claims,at,code}=await offlineCode(entry,position);
      const operationId=ownId(entry);
      const payload={operationId,challengeId:code.id,token:code.token,capturedAtDevice:at,location:position,
        expectedSchoolId:claims.schoolId,expectedStaffUserId:claims.accountId};
      payload.proof=await window.AttendigoOfflineAuthorizationStore.signLunchCapture(payload);
      if(!payload.proof)throw Error('Unable to sign your attendance. Check prepared staff access.');
      const result=await window.AttendigoOffline.enqueueForVerifiedClaims(claims,{type:'LUNCH_OFFLINE_QR',operationId,payload});
      if(!result?.committed)throw Error('Storage did not confirm your punch. Check Sync Center.');
      pending.add(operationId);
      if(!disconnected())void window.AttendigoOffline.sync();
    }
    const offlineText='No Lunch QR is available offline right now. Check the time window or reconnect to update your access.';
    const explain=error=>disconnected()?offlineText:error instanceof TypeError?
      'Unable to reach Attendigo. Check your connection and try again.':error.message;
    function setStatus(message,failed=false) {
      status.textContent=message;
      status.classList.toggle('is-error',failed);
    }
    function clearQr(){
      expiryMonotonicDeadline=0;rotationMonotonicDeadline=0;countdown();
      if(gps&&!admin)gps.textContent='GPS required';
      if(output){output.removeAttribute('src');output.hidden=true;}
      if(expiry)expiry.textContent='';
    }
    function setBusy(value) {
      busy=value;
      slot.disabled=value;
      action.disabled=value || (!admin&&(!assigned||!!expiryMonotonicDeadline||!!retryAt));
      if(revoked)revoked.disabled=value||!assigned;
      if(teacherSelect)teacherSelect.querySelectorAll('input[type="checkbox"]').forEach(input=>{input.disabled=value;});
      if(departmentSelect)departmentSelect.disabled=value;
      if(activeList)activeList.querySelectorAll('button').forEach(button=>{button.disabled=value;});
    }
    async function refresh(switched=false) {
      if(busy)return;
      const current=++generation;
      clearQr();
      if(!admin){
        assigned=false;
        retryAt=0;
        setBusy(false);
        if(disconnected()){
          const ctx=await access().catch(()=>null);
          if(current!==generation)return;
          if(!selectedByTeacher||!entries.includes(slot.value))restoreChoice(ctx?.active);
          assigned=!!ctx?.active[slot.value];
          setBusy(false);
          const other=entries.find(entry=>ctx?.active[entry]);
          const unavailable=other?'Choose '+slotLabel(other)+' to generate an offline QR.':offlineText;
          indicate('Offline · review only');
          setStatus(assigned?'Offline · GPS required. Staff scans will need independent review.':unavailable,!assigned);
          return;
        }
        indicate('Checking connection…');setStatus('Checking presenter assignment…');
      }
      if(day)day.textContent=dateNow();
      try {
        const info=await presenterInfo();
        if(current!==generation)return;
        assigned=!!info.assigned;
        if(admin) {
          if(enabledSwitch)enabledSwitch.checked=info.enabled!==false;
          if(windowToggle){windowToggle.checked=!!info.windows;if(windowFields)windowFields.hidden=!windowToggle.checked;for(const [key,inputs] of Object.entries(windowInputs)){if(inputs[0])inputs[0].value=info.windows?.[key]?.start||'';if(inputs[1])inputs[1].value=info.windows?.[key]?.end||'';}}
          const presenters=Array.isArray(info.presenters)?info.presenters:[];
          const filter=departmentSelect.value;
          const shown=presenters.filter(p=>!filter||p.departmentId===filter);
          activeList.replaceChildren();
          if(!shown.length){activeList.textContent='No active presenters for this selection.';}
          for(const presenter of shown){
            const row=document.createElement('div');
            row.className='staff-lunch-presenter-row';
            const caption=document.createElement('span');
            const strong=document.createElement('strong');
            strong.textContent=presenter.presenterName;
            const small=document.createElement('small');
            small.textContent=presenter.departmentName||'No department';
            caption.append(strong,small);
            const remove=document.createElement('button');
            remove.type='button';remove.className='outline-button';
            remove.textContent='Revoke';
            remove.setAttribute('aria-label','Revoke lunch presenter '+presenter.presenterName);
            remove.addEventListener('click',async()=>{
              if(remove.disabled)return;
              remove.disabled=true;
              const selectedSlot=slot.value;
              const message='Revoke lunch QR access for '+presenter.presenterName+'? Only this teacher’s QR will be invalidated.';
              if(!(window.AppDialog ? await window.AppDialog.confirm(message,{title:'Revoke lunch QR access',variant:'danger',confirmText:'Revoke access'}) : window.confirm(message))){remove.disabled=false;return;}
              setBusy(true);
              try{
                await request('/api/staff-attendance/lunch/presenter',{
                  method:'DELETE',body:JSON.stringify({slot:selectedSlot,presenterUserId:presenter.presenterUserId})
                });
                setStatus(presenter.presenterName+' revoked. Other presenters remain active.');
              }catch(error){setStatus(error.message,true);}
              finally{remove.disabled=false;setBusy(false);await refresh();}
            });
            row.append(caption,remove);activeList.append(row);
          }
          setStatus(presenters.length+' active presenter(s) for '+slotLabel(slot.value)+'. Select additional teachers to authorize.');
          revoked.disabled=true;
        }else{
          indicate('Online');
          if(!switched&&!selectedByTeacher&&info.windows){
            const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
            const open=entries.filter(key=>info.windows[key]?.start<=time&&time<=info.windows[key]?.end);
            if(open.length===1&&open[0]!==slot.value){slot.value=open[0];return refresh(true);}
          }
          assigned=info.enabled!==false&&!!info.isCurrentPresenter;
          setStatus(info.enabled===false?'Lunch QR is disabled in your department. Use supervised Gatekeeper scanning.':assigned
            ? 'You are assigned to present the '+slotLabel(slot.value)+' QR today.'
            : info.assigned
              ? slotLabel(slot.value)+' QR is assigned to another teacher.'
              : 'No presenter assigned. Ask your Department Head.');
          action.disabled=!assigned;
        }
      }catch(error){if(current!==generation)return;
        if(!admin&&outage(error)){enterOffline();return;}
        indicate('Access unavailable');assigned=false;action.disabled=true;if(revoked)revoked.disabled=true;setStatus(explain(error),true);}
    }
    slot.addEventListener('change',()=>{
      if(!admin&&entries.includes(slot.value)){
        preferred=slot.value;
        selectedByTeacher=true;
        void remember();
      }
      refresh().catch(()=>{});
    });
    if(admin) {
      if(saveEnabled&&enabledSwitch)saveEnabled.addEventListener('click',async()=>{
        saveEnabled.disabled=true;
        try{await request('/api/staff-attendance/lunch/config',{method:'PUT',body:JSON.stringify({enabled:enabledSwitch.checked,...(windowToggle?{windows:windowToggle.checked?Object.fromEntries(Object.entries(windowInputs).map(([key,inputs])=>[key,{start:inputs[0]?.value||'',end:inputs[1]?.value||''}])):null}:{})})});await refresh();}
        catch(error){setStatus(error.message,true);}
        finally{saveEnabled.disabled=false;}
      });
      try{
        const teachers=(await request('/api/teachers')).teachers||[];
        eligibleTeachers=teachers.filter(t=>t.active===true&&t.teacherStatus!=='ON_LEAVE'&&String(t.departmentId)===String(user.departmentId));
        const departments=new Map();
        eligibleTeachers.forEach(t=>{if(t.departmentId)departments.set(t.departmentId,t.departmentName||'Department');});
        departmentSelect.replaceChildren(new Option(user.departmentName||'My department',user.departmentId||''));
        departmentSelect.hidden=true;
        function updateTeacherOptions(){
          const filter=departmentSelect.value;
          teacherSelect.replaceChildren();
          const shown=eligibleTeachers.filter(t=>t.userId!=null&&(!filter||String(t.departmentId)===String(filter)));
          if(!shown.length)teacherSelect.textContent='No eligible teachers in your department.';
          shown.forEach(t=>{
            const row=document.createElement('label');
            row.className='staff-lunch-teacher-option';
            const checkbox=document.createElement('input');
            checkbox.type='checkbox';checkbox.value=String(t.userId);checkbox.disabled=busy;
            const caption=document.createElement('span');
            caption.textContent=t.displayName;
            row.append(checkbox,caption);teacherSelect.append(row);
          });
          updateSelectionCount();
        }
        const pendingList=$('staffLunchPendingList'),pendingRefresh=$('staffLunchPendingRefresh');
        departmentSelect.addEventListener('change',()=>{
          updateTeacherOptions();refresh().catch(()=>{});
        });
        async function showPending(){
          if(!pendingList)return;
          pendingList.textContent='Loading scans that need checking…';
          try{
            const result=await request('/api/staff-attendance/lunch/pending');
            pendingList.replaceChildren();
            if(!result.items?.length){pendingList.textContent='No pending lunch scans in the past 7 days.';return;}
            for(const item of result.items){
              const row=document.createElement('div');row.className='staff-lunch-presenter-row';
              const label=document.createElement('span');
              const name=document.createElement('strong');name.textContent=item.teacherName+' · '+slotLabel(item.slot);
              const detail=document.createElement('small');
              const stamp=value=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(date):'unavailable';};
              detail.textContent=item.schoolDate+' · '+(item.deviceCaptureAt?'Device capture: '+stamp(item.deviceCaptureAt):'Scan time: '+stamp(item.occurredAt))+
                ' · Server received: '+stamp(item.receivedAt)+' · '+(item.notes||'Review required');
              label.append(name,detail);
              const controls=document.createElement('span');controls.className='staff-lunch-review-actions';
              for(const decision of ['VERIFY','REJECT']){
                const button=document.createElement('button');button.type='button';button.className='outline-button';
                button.textContent=decision==='VERIFY'?'Verify':'Reject';
                button.addEventListener('click',async()=>{
                  if([...controls.querySelectorAll('button')].some(b=>b.disabled))return;
                  const setReviewBusy=busy=>controls.querySelectorAll('button').forEach(b=>b.disabled=busy);
                  setReviewBusy(true);
                  const message='Reason for '+(decision==='VERIFY'?'verifying':'rejecting')+' '+item.teacherName+' on '+item.schoolDate+' (at least 10 characters). Independent evidence is required to verify.';
                  const note=window.AppDialog ? await window.AppDialog.prompt(message,'',{title:'Review lunch scan',label:'Review reason',inputType:'textarea',required:true,validate:value=>value.trim().length>=10||'Enter at least 10 characters.',confirmText:decision==='VERIFY'?'Verify':'Reject',variant:decision==='REJECT'?'danger':undefined}) : window.prompt(message);
                  if(note===null){setReviewBusy(false);return;}
                  if(note.trim().length<10){if(window.AppDialog)await window.AppDialog.alert('Provide a meaningful reason of at least 10 characters.');else window.alert('Provide a meaningful reason of at least 10 characters.');setReviewBusy(false);return;}
                  button.disabled=true;
                  try{
                    await request('/api/staff-attendance/lunch/review',{
                      method:'POST',body:JSON.stringify({eventId:item.eventId,decision,note:note.trim()})
                    });
                    await showPending();
                  }catch(error){if(window.AppDialog)await window.AppDialog.alert(error.message,{title:'Unable to save review'});else window.alert(error.message);}finally{setReviewBusy(false);}
                });
                controls.append(button);
              }
              row.append(label,controls);pendingList.append(row);
            }
          }catch(error){pendingList.textContent='Unable to load pending scans: '+error.message;}
        }
        if(pendingRefresh)pendingRefresh.addEventListener('click',()=>{showPending().catch(()=>{});});
        void showPending();
        updateTeacherOptions();
      }catch(error){setStatus('Unable to load teachers: '+error.message,true);action.disabled=true;return;}
      action.addEventListener('click',async()=>{
        if(busy)return;
        const ids=selectedTeacherIds();
        if(!ids.length){setStatus('Select at least one teacher.',true);return;}
        setBusy(true);
        try{
          let added=0;
          for(const id of ids){
            const result=await request('/api/staff-attendance/lunch/presenter',{
              method:'PUT',body:JSON.stringify({slot:slot.value,presenterUserId:id})
            });
            if(!result.unchanged)added++;
          }
          setStatus(added+' new presenter(s) authorized. Existing presenter QR codes remain active.');
          teacherSelect.querySelectorAll('input[type="checkbox"]').forEach(input=>{input.checked=false;});
          updateSelectionCount();
        }catch(error){setStatus('Some changes may have been saved. '+error.message,true);}
        finally{setBusy(false);await refresh();}
      });
    }else{
      const selfButtons={AM_OUT:$('staffLunchSelfOut'),PM_IN:$('staffLunchSelfIn')};
      const selfStatus=$('staffLunchSelfStatus');
      let selfBusy=false,selfVersion=0,selfUnavailable=true;
      const disableSelf=()=>Object.values(selfButtons).forEach(b=>{if(b)b.disabled=true;});
      const selfMessage=(message,error=false)=>{
        if(!selfStatus)return;
        selfStatus.textContent=message;
        selfStatus.classList.toggle('is-error',error);
      };
      async function refreshSelf(){
        const version=++selfVersion;
        disableSelf();
        selfUnavailable=true;
        if(disconnected()){
          const ctx=await access().catch(()=>null);
          const queue=ctx?await window.AttendigoOffline.pending().catch(()=>null):null;
          if(version!==selfVersion)return;
          if(!queue){selfMessage(ctx?'Cannot check your saved punches. Open Sync Center and retry.':offlineText,true);return;}
          for(const {id} of queue)pending.add(id);
          let saved=false;
          for(const [entry,button] of Object.entries(selfButtons)){
            if(!button)continue;
            const queued=pending.has(ownId(entry));
            saved||=queued;
            button.disabled=selfBusy||!ctx.active[entry]||queued||knownEvents.some(e=>e.slot===entry);
            if(queued){button.textContent=slotLabel(entry)+' · Saved for review';if(button.dataset)button.dataset.result='review';}
            else if(knownEvents.some(e=>e.slot===entry)){
              const savedStatus=knownEvents.find(e=>e.slot===entry).status;
              if(button.dataset)button.dataset.result=savedStatus==='VERIFIED'?'recorded':savedStatus?'review':'';
              button.textContent=slotLabel(entry)+(savedStatus==='VERIFIED'?' · Recorded':savedStatus?' · Pending Review':' · Check status online');
            }else{if(button.dataset)delete button.dataset.result;button.textContent=entry==='AM_OUT'?'Record My Lunch Out':'Record My Lunch In';}
          }
          selfMessage(saved?'Saved on this device. Reconnect to sync for independent review.':'Offline punches are saved for independent review. Your DTR is not confirmed.');
          return;
        }
        try{
          const result=await request('/api/staff-attendance/lunch/self/status');
          if(version!==selfVersion)return;
          selfUnavailable=false;
          const events=Array.isArray(result.events)?result.events:[];
          knownEvents=events;
          eventsDate=result.schoolDate;
          if(pass&&eventsDate===pass.date)void remember();
          const granted=new Set(result.authorizedSlots||[]);
          for(const entry of ['AM_OUT','PM_IN']){
            const button=selfButtons[entry];
            if(!button)continue;
            const found=events.find(e=>e.slot===entry);
            const queued=pass&&pending.has(ownId(entry));
            button.disabled=selfBusy||!granted.has(entry)||!!found||!!queued;
            if(button.dataset)button.dataset.result=found?.status==='VERIFIED'?'recorded':found||queued?'review':'';
            if(queued&&!found){button.textContent=slotLabel(entry)+' · Check Sync Center';continue;}
            button.textContent=found?
              (entry==='AM_OUT'?'Lunch Out':'Lunch In')+' · '+(found.status==='VERIFIED'?'Recorded':'Pending Review'):
              (entry==='AM_OUT'?'Record My Lunch Out':'Record My Lunch In');
          }
          selfMessage(events.some(e=>e.status==='PENDING_VERIFICATION')?'Pending review · Your Department Head must check the entry before it counts toward your DTR.':'Only verified entries count toward your DTR.');
        }catch(error){
          if(version!==selfVersion)return;
          disableSelf();
          selfMessage(explain(error),true);
        }
      }
      for(const [entry,button] of Object.entries(selfButtons)){
        button?.addEventListener('click',async()=>{
          if(selfBusy||button.disabled)return;
          const offlineTap=disconnected();
          let failure='';
          selfBusy=true;
          Object.values(selfButtons).forEach(b=>{if(b)b.disabled=true;});
          selfMessage('Collecting fresh department GPS location for your own '+slotLabel(entry)+'…');
          try{
            if(!window.attendigoPreciseLocation)throw Error('Precise location service unavailable. Refresh AttendiGo.');
            const position=await window.attendigoPreciseLocation.collectPreciseLocation({
              onProgress:quality=>selfMessage('GPS accuracy: about '+quality.accuracyMeters+' m…')
            });
            if(offlineTap&&disconnected()){await saveOwn(entry,position);return;}
            const saved=await request('/api/staff-attendance/lunch/self',{
              method:'POST',body:JSON.stringify({slot:entry,location:position})
            });
            if(saved.status!=='VERIFIED'||saved.slot!==entry)throw Error('Attendance is not verified. Please contact your Department Head.');
            selfMessage(slotLabel(entry)+' recorded successfully in your official DTR.');
           }catch(error){failure=error.message;}
          finally{selfBusy=false;await refreshSelf();if(failure)selfMessage(failure,true);}
        });
      }
      enterOffline=()=>{
        unreachable=true;probeAfter=performance.now()+15000;
        updateConnection();
      };
      async function reconnect(){
        if(!unreachable||navigator.onLine===false||checking||busy||selfBusy)return;
        checking=true;
        const current=generation;
        try{
          const info=await presenterInfo();
          if(typeof info.isCurrentPresenter!=='boolean')return;
        }catch(error){if(outage(error))return;}
        finally{checking=false;probeAfter=performance.now()+15000;}
        if(current!==generation||navigator.onLine===false||busy||selfBusy)return;
        unreachable=false;
        updateConnection();
      }
      let wasOffline=disconnected();
      function updateConnection(){
        const next=disconnected();
        if(next===wasOffline){if(next&&navigator.onLine!==false)void reconnect();return;}
        wasOffline=next;
        ++generation;
        retryAt=0;
        assigned=false;
        clearQr();
        setBusy(false);
        if(next){indicate('Offline · review only');setStatus('Checking saved Lunch QR access…');}
        else lastAttempt=0;
        if(next&&!pass){void bootPresenter();return;}
        void prepare();void refresh();
        if(!selfBusy)void refreshSelf();
      }
      async function bootPresenter(){
        await restore().catch(()=>{});
        void prepare();
        if(disconnected()&&!busy&&!expiryMonotonicDeadline){
          void refresh();
          if(!selfBusy)void refreshSelf();
        }
      }
      window.addEventListener('attendigo:offline-readiness',bootPresenter);
      if(user.userId)await restore().catch(()=>{});
      if(!entries.includes(slot.value))restoreChoice();
      void prepare();
      for(const event of ['online','offline','attendigo:connectivity-change'])window.addEventListener(event,updateConnection);
      window.addEventListener('attendigo-offline-status',({detail})=>{
        if(!detail?.syncing&&!disconnected()&&pending.size&&!selfBusy&&detail?.byType?.LUNCH_OFFLINE_QR===0){
          pending.clear();void refreshSelf();
        }
      });
      slot.addEventListener('change',()=>{if(selfUnavailable&&!selfBusy)void refreshSelf();});
      void refreshSelf();
      action.addEventListener('click',()=>{if(!action.disabled)void issue();});
      async function issue(retried=false){
        if(busy||!assigned||retryAt)return;
        const current=generation;
        setBusy(true);setStatus('Verifying your location before generating the QR…');
        let position=null,gpsError='';
        try{
          if(!window.attendigoPreciseLocation)throw Error('Location service unavailable. Refresh Attendigo.');
          position=await window.attendigoPreciseLocation.collectPreciseLocation({onProgress:quality=>{
            if(current!==generation)return;
            setStatus('Checking department GPS: about '+quality.accuracyMeters+' m accuracy…');
          }});
        }catch(error){
          gpsError=error?.code===1?'Location permission denied. Enable precise location in your phone and browser settings.':
            'Could not capture fresh GPS. Enable location services and retry near your department.';
        }
        try{
          if(current!==generation)return;
          if(disconnected()){
            const {code,ms}=await offlineCode(slot.value,position);
            if(current!==generation)return;
            const url=location.origin+'/staff-lunch-checkin.html#'+new URLSearchParams({id:code.id,token:code.token,slot:slot.value});
            const canvas=document.createElement('canvas');
            if(!window.AttendigoOfflineQrRender.renderToCanvas(canvas,url,{size:360,margin:4}).rendered)
              throw Error('Unable to render QR on this device.');
            output.src=canvas.toDataURL('image/png');output.hidden=false;
            const now=performance.now();
            expiryMonotonicDeadline=now+Math.min(60000-ms%30000,code.until-ms);
            rotationMonotonicDeadline=now+30000-ms%30000;
            indicate('Offline · review only',true);countdown();
            setStatus('Offline · '+slotLabel(slot.value)+' QR ready. All scans require independent review.');
            if(expiry)expiry.textContent='Refreshes every 30 seconds. Staff should use their prepared Attendigo scanner.';
            return;
          }
          const started=performance.now();
          // Report missing GPS too, allowing the server to revoke this presenter's old QR.
          const result=await request('/api/staff-attendance/lunch/challenges',{
            method:'POST',body:JSON.stringify({slot:slot.value,location:position})
          });
          if(current!==generation)return;
          if(result.locationVerified!==true)throw Error('Presenter location was not verified. Refresh Attendigo and try again.');
          if(typeof result.qrImage!=='string'||!result.qrImage.startsWith('data:image/png;base64,'))
            throw Error('QR image unavailable. Please retry.');
          output.src=result.qrImage;
          output.hidden=false;
          if(!Number.isFinite(Number(result.remainingMs))||Number(result.remainingMs)<=performance.now()-started)
            throw Error('Secure lunch QR lifetime unavailable.');
          // Monotonic time does not shift when someone changes the device wall clock.
          expiryMonotonicDeadline=started+Math.max(0,Math.min(60000,Number(result.remainingMs)));
          rotationMonotonicDeadline=performance.now()+30000;
          if(selfUnavailable&&!selfBusy)void refreshSelf();
          indicate('Online',true);countdown();
          setStatus('Location verified — '+slotLabel(slot.value)+' QR ready. Staff scan with their own signed-in phone.');
          if(expiry)expiry.textContent='Changes every 30 seconds. Previous QR remains valid briefly for slow connections.';
        }catch(error){
          if(current!==generation)return;
          if(!disconnected()&&outage(error)){enterOffline();return;}
          if(error.status===429&&!retried&&position&&!disconnected()){
            retryAt=performance.now()+21000;
            setStatus('QR rotation is already in progress. Retrying in 21 seconds…');
            return;
          }
          clearQr();
          setStatus((disconnected()?error.message:explain(error))+(gpsError?' '+gpsError:'')+' Use the Gatekeeper fallback if needed.',true);
        }finally{if(current===generation)setBusy(false);}
      }
      let lastCheck=-15000;
      function tick(){
        if(user.userId&&performance.now()-lastCheck>=15000&&!document.hidden){
          lastCheck=performance.now();void prepare();
          if(disconnected()&&!busy&&!expiryMonotonicDeadline){void refresh();if(!selfBusy)void refreshSelf();}
        }
        if(readyText&&$('ascReadiness')&&!$('ascLunchReady'))showReady(readyText);
        const now=performance.now();
        if(expiryMonotonicDeadline&&now>=expiryMonotonicDeadline){
          clearQr();
          setBusy(busy);
          if(!busy&&!retryAt)setStatus('QR expired. Generate a new code.');
        }
        const view=$('teacherLunchQrView');
        const visible=!document.hidden&&view&&!view.hidden;
        if(visible&&unreachable&&now>=probeAfter)void reconnect();
        if(visible)countdown();
        if(!visible||!assigned||busy)return;
        if(retryAt){
          if(now>=retryAt){retryAt=0;void issue(true);}
          return;
        }
        if(rotationMonotonicDeadline&&now>=rotationMonotonicDeadline)void issue();
      }
      window.setInterval(tick,1000);
      document.addEventListener('visibilitychange',tick);
      window.addEventListener('pageshow',()=>{
        if(!entries.includes(slot.value)&&!busy){
          restoreChoice();
          void refresh();
        }
        tick();
      });
    }
    await refresh();
  }
  window.attendigoStaffIdentity?.then(init).catch(()=>{});
})();
