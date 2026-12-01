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
    if(!response.ok)throw new Error(data.error || ('Request failed ('+response.status+')'));
    return data;
  }
  const timeNowManila = (ms = Date.now()) => {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(ms));
      return parts.find(p => p.type === 'hour').value + ':' + parts.find(p => p.type === 'minute').value;
    } catch { return new Date(ms + 8 * 3600000).toISOString().slice(11, 16); }
  };
  const withinLocalWindow = (windows, slotName, hhmm) => {
    if (!windows || !windows[slotName]) return true;
    const w = windows[slotName];
    return Boolean(w.start && w.end && hhmm >= w.start && hhmm <= w.end);
  };
  const isNetworkOnline = () => {
    if (navigator.onLine === false) return false;
    if (window.AttendigoConnectivity?.isOnline) return Boolean(window.AttendigoConnectivity.isOnline());
    return true;
  };
  function reportTelemetry(metric) {
    if (!isNetworkOnline() || typeof fetch !== 'function') return;
    void fetch('/api/staff-attendance/lunch/telemetry', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metric })
    }).catch(() => {});
  }
  async function readOfflinePresenterContext() {
    try {
      const inlineCtx = window.AttendigoInlineOffline?.getContext?.();
      const store = window.AttendigoOfflineAuthorizationStore;
      const snaps = window.AttendigoOfflineSnapshots;
      let claims = inlineCtx?.claims?.role === 'TEACHER' ? inlineCtx.claims : null;
      if (store?.authorize) {
        const verified = await store.authorize('TEACHER');
        if (verified && verified.role === 'TEACHER') claims = verified;
        else if (!verified) claims = null;
      }
      if (!claims) return null;
      let snapshot = inlineCtx?.snapshot?.data?.lunchQr ? inlineCtx.snapshot : null;
      if (!snapshot && snaps?.read) snapshot = await snaps.read(claims);
      const clockOffsetMs = store?.getClockOffsetMs ? await store.getClockOffsetMs('TEACHER') : 0;
      return { claims, snapshot, lunchQr: snapshot?.data?.lunchQr || null, clockOffsetMs };
    } catch { return null; }
  }
  let initialized = false;
  async function init(user) {
    if(!['DEPARTMENT_HEAD','TEACHER'].includes(user?.role) || initialized)return;
    initialized = true;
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
    const modePill=admin?null:$('staffLunchPresenterModePill');
    const offlineCodeBox=admin?null:$('staffLunchOfflineCodeWrap');
    const offlineCodeInput=admin?null:$('staffLunchOfflineCodeText');
    const offlineCopyBtn=admin?null:$('staffLunchOfflineCopyBtn');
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
    let assigned=false,expiryMonotonicDeadline=0,rotationMonotonicDeadline=0,busy=false,rotationIndex=0;
    function setModePill(text, tone) {
      if (!modePill) return;
      modePill.hidden = !text;
      modePill.textContent = text || '';
      if (tone) modePill.dataset.tone = tone;
      else delete modePill.dataset.tone;
    }
    function setStatus(message,failed=false) {
      status.textContent=message;
      status.classList.toggle('is-error',failed);
    }
    function clearQr(){
      expiryMonotonicDeadline=0;rotationMonotonicDeadline=0;
      if(output){output.removeAttribute('src');output.hidden=true;}
      if(expiry)expiry.textContent='';
      if(offlineCodeBox)offlineCodeBox.hidden=true;
      if(offlineCodeInput)offlineCodeInput.value='';
    }
    function setBusy(value) {
      busy=value;
      slot.disabled=value;
      action.disabled=value || (!admin&&!assigned);
      if(revoked)revoked.disabled=value||!assigned;
      if(teacherSelect)teacherSelect.querySelectorAll('input[type="checkbox"]').forEach(input=>{input.disabled=value;});
      if(departmentSelect)departmentSelect.disabled=value;
      if(activeList)activeList.querySelectorAll('button').forEach(button=>{button.disabled=value;});
    }
    if (offlineCopyBtn && offlineCodeInput) {
      offlineCopyBtn.addEventListener('click', async () => {
        if (!offlineCodeInput.value) return;
        try {
          await navigator.clipboard.writeText(offlineCodeInput.value);
          offlineCopyBtn.textContent = 'Copied';
          setTimeout(() => { offlineCopyBtn.textContent = 'Copy code'; }, 1800);
        } catch {
          offlineCodeInput.select();
        }
      });
    }
    async function refreshTeacherFromOffline(reasonPrefix = '') {
      const ctx = await readOfflinePresenterContext();
      const lunch = ctx?.lunchQr || null;
      const grant = lunch?.offlineGrants?.[slot.value] || null;
      const grantValid = Boolean(grant?.payload && grant?.signature && grant?.schoolDate === dateNow() && (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now() + (ctx?.clockOffsetMs || 0)));
      const slotAssigned = Boolean(lunch?.presenterAssignments?.[slot.value] === true || grantValid);
      if (!ctx?.claims || !lunch) {
        assigned = false;
        action.disabled = true;
        setModePill('Offline unavailable', 'warning');
        setStatus((reasonPrefix ? reasonPrefix + ' ' : '') + 'Offline presenter authorization is not cached on this device. Reconnect while signed in or use Gatekeeper scanning.', true);
        return;
      }
      if (lunch.enabled === false) {
        assigned = false;
        action.disabled = true;
        setModePill('Disabled', 'warning');
        setStatus('Lunch QR is disabled in your department. Use supervised Gatekeeper scanning.', false);
        return;
      }
      assigned = slotAssigned && grantValid;
      action.disabled = !assigned;
      if (assigned) {
        setModePill('Offline-ready', 'offline');
        setStatus('Offline mode — you are authorized to present the ' + slotLabel(slot.value) + ' QR for ' + (lunch.departmentName || 'your department') + '. Fresh GPS is still required.');
      } else if (slotAssigned && !grantValid) {
        setModePill('Grant expired', 'warning');
        setStatus('Your offline ' + slotLabel(slot.value) + ' presenter grant expired or is not cached yet. Reconnect briefly to renew, or use Gatekeeper scanning.', true);
      } else {
        setModePill('Not assigned', 'neutral');
        setStatus('You are not assigned to present the ' + slotLabel(slot.value) + ' QR today. Ask your Department Head.');
      }
    }
    async function refresh() {
      if(busy)return;
      clearQr();
      if(day)day.textContent=dateNow();
      if(!admin && !isNetworkOnline()) {
        await refreshTeacherFromOffline();
        return;
      }
      try {
        const info=await request('/api/staff-attendance/lunch/presenter?'+
          new URLSearchParams({slot:slot.value}).toString());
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
          assigned=!!info.isCurrentPresenter;
          const offlineCtx = await readOfflinePresenterContext();
          const hasOfflineGrant = Boolean(offlineCtx?.lunchQr?.offlineGrants?.[slot.value]?.payload);
          setModePill(assigned ? (hasOfflineGrant ? 'Online · Offline-ready' : 'Online') : 'Not assigned', assigned ? 'online' : 'neutral');
          setStatus(info.enabled===false?'Lunch QR is disabled in your department. Use supervised Gatekeeper scanning.':assigned
            ? 'You are assigned to present the '+slotLabel(slot.value)+' QR today.'+(hasOfflineGrant?' Offline backup is ready.':'')
            : info.assigned
              ? slotLabel(slot.value)+' QR is assigned to another teacher.'
              : 'No presenter assigned. Ask your Department Head.');
          action.disabled=!assigned;
        }
      }catch(error){
        if(!admin){
          await refreshTeacherFromOffline();
          return;
        }
        assigned=false;action.disabled=true;if(revoked)revoked.disabled=true;setStatus(error.message,true);
      }
    }
    slot.addEventListener('change',()=>{refresh().catch(()=>{});});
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
              const detail=document.createElement('small');detail.textContent=item.schoolDate+' · '+(item.notes||'Review required');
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
      let selfBusy=false;
      const selfMessage=(message,error=false)=>{
        if(!selfStatus)return;
        selfStatus.textContent=message;
        selfStatus.classList.toggle('is-error',error);
      };
      function disableSelfOffline(){
        Object.values(selfButtons).forEach(button=>{if(button)button.disabled=true;});
        selfMessage('Personal lunch punches require a server connection. Your assigned presenter QR can still work offline.');
      }
      async function refreshSelf(){
        if(!isNetworkOnline()){disableSelfOffline();return;}
        try{
          const result=await request('/api/staff-attendance/lunch/self/status');
          if(!isNetworkOnline()){disableSelfOffline();return;}
          const events=Array.isArray(result.events)?result.events:[];
          const granted=new Set(result.authorizedSlots||[]);
          for(const entry of ['AM_OUT','PM_IN']){
            const button=selfButtons[entry];
            if(!button)continue;
            const found=events.find(e=>e.slot===entry);
            button.disabled=selfBusy||!granted.has(entry)||!!found;
            button.textContent=found?
              (entry==='AM_OUT'?'Lunch Out':'Lunch In')+' · '+(found.status==='VERIFIED'?'Recorded':'Pending Review'):
              (entry==='AM_OUT'?'Record My Lunch Out':'Record My Lunch In');
          }
          selfMessage('Only authorized presenter slots can be recorded. Times are assigned by the server.');
        }catch(error){
          Object.values(selfButtons).forEach(button=>{if(button)button.disabled=true;});
          selfMessage(error.message,true);
        }
      }
      for(const [entry,button] of Object.entries(selfButtons)){
        button?.addEventListener('click',async()=>{
          if(selfBusy||button.disabled)return;
          if(!isNetworkOnline()){disableSelfOffline();return;}
          selfBusy=true;
          Object.values(selfButtons).forEach(b=>{if(b)b.disabled=true;});
          selfMessage('Collecting fresh department GPS location for your own '+slotLabel(entry)+'…');
          try{
            if(!window.attendigoPreciseLocation)throw Error('Precise location service unavailable. Refresh AttendiGo.');
            const position=await window.attendigoPreciseLocation.collectPreciseLocation({
              onProgress:quality=>selfMessage('GPS accuracy: about '+quality.accuracyMeters+' m…')
            });
            const saved=await request('/api/staff-attendance/lunch/self',{
              method:'POST',body:JSON.stringify({slot:entry,location:position})
            });
            if(saved.status!=='VERIFIED')throw Error('Attendance is not verified. Please contact your Department Head.');
            selfMessage(slotLabel(entry)+' recorded successfully in your official DTR.');
          }catch(error){selfMessage(error.message,true);}
          finally{selfBusy=false;await refreshSelf();}
        });
      }
      void refreshSelf();
      window.addEventListener?.('attendigo:connectivity-change',()=>{if(!selfBusy)void refreshSelf();});
      async function signOfflineTokenForSlot(slotName, position) {
        const ctx = await readOfflinePresenterContext();
        if (!ctx?.claims) {
          reportTelemetry('AUTH_EXPIRED');
          throw Error('Offline presenter authorization expired or unavailable.');
        }
        const lunch = ctx.lunchQr;
        if (!lunch || lunch.enabled === false) {
          throw Error('Lunch QR is disabled in your department.');
        }
        const grant = lunch.offlineGrants?.[slotName];
        const today = dateNow();
        const effectiveNow = Date.now() + (ctx.clockOffsetMs || 0);
        if (!grant?.payload || !grant?.signature || grant.schoolDate !== today ||
            (grant.expiresAt && effectiveNow >= Date.parse(grant.expiresAt))) {
          reportTelemetry('AUTH_EXPIRED');
          throw Error('No valid offline presenter grant for ' + slotLabel(slotName) + ' today.');
        }
        if (!withinLocalWindow(grant.windows || lunch.windows, slotName, timeNowManila(effectiveNow))) {
          throw Error('This department QR slot is outside its configured operating window.');
        }
        const deptPoint = grant.departmentPoint || lunch.locationPolicy;
        const qrClient = window.AttendigoOfflineQrClient;
        if (!qrClient?.assessLunchLocationLocally || !qrClient?.signOfflineLunchQrToken) {
          throw Error('Offline Lunch QR security module unavailable. Refresh Attendigo.');
        }
        const presence = qrClient.assessLunchLocationLocally(deptPoint, position, Date.now(), { maxAgeMs: 30000 });
        if (!presence.verified) {
          const messages = {
            DEPARTMENT_LOCATION_NOT_CONFIGURED: 'Your department has no active attendance location. Ask your Department Head.',
            OUTSIDE_DEPARTMENT_AREA: 'You are outside the approved department attendance area.',
            DEPARTMENT_BOUNDARY_UNCERTAIN: 'Your GPS accuracy overlaps the department boundary. Move closer to the approved point and retry.',
            LOCATION_NOT_AVAILABLE: 'Location is unavailable. Enable precise location and try again.',
            LOCATION_SAMPLE_STALE: 'Your GPS reading is too old. Request a fresh location and retry.'
          };
          throw Error(messages[presence.reason] || 'GPS evidence is not precise or consistent enough near your department.');
        }
        rotationIndex += 1;
        return qrClient.signOfflineLunchQrToken({
          grantPayload: grant.payload,
          grantSignature: grant.signature,
          signBytes: bytes => window.AttendigoOfflineAuthorizationStore.signWithDeviceKey('TEACHER', bytes),
          slot: slotName,
          schoolDate: today,
          presenterLocation: position,
          rotationIndex,
          ttlMs: 60000,
          now: effectiveNow
        });
      }

      async function renderLocalQrDataUrl(text) {
        if (!window.AttendigoQRCode?.toDataURL) return null;
        return window.AttendigoQRCode.toDataURL(text, { width: 360, margin: 2, errorCorrectionLevel: 'L' });
      }

      action.addEventListener('click',()=>issue().catch(()=>{}));
      async function issue(){
        if(busy||!assigned)return;
        setBusy(true);clearQr();setStatus('Verifying your location before generating the QR…');
        let position=null,gpsError='';
        try{
          if(!window.attendigoPreciseLocation)throw Error('Location service unavailable. Refresh Attendigo.');
          position=await window.attendigoPreciseLocation.collectPreciseLocation({onProgress:quality=>{
            setStatus('Checking department GPS: about '+quality.accuracyMeters+' m accuracy…');
          }});
        }catch(error){
          gpsError=error?.code===1?'Location permission denied. Enable precise location in your phone and browser settings.':
            'Could not capture fresh GPS. Enable location services and retry near your department.';
        }

        async function issueOffline(fallbackNotice = '') {
          const signed = await signOfflineTokenForSlot(slot.value, position);
          const dataUrl = await renderLocalQrDataUrl(signed.raw);
          if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
            reportTelemetry('QR_GEN_FAILED');
            throw Error('Local QR image renderer unavailable.');
          }
          output.src = dataUrl;
          output.hidden = false;
          if (offlineCodeBox && offlineCodeInput) {
            offlineCodeInput.value = signed.raw;
            offlineCodeBox.hidden = false;
          }
          expiryMonotonicDeadline = performance.now() + 60000;
          rotationMonotonicDeadline = performance.now() + 30000;
          setModePill('Offline QR active', 'offline');
          setStatus((fallbackNotice ? fallbackNotice + ' ' : '') + 'Location verified (offline) — ' + slotLabel(slot.value) + ' signed QR ready. Staff scan inside Attendigo.');
          if (expiry) expiry.textContent = 'Offline signed QR · Rotates every 30 seconds (60s validity). Syncs automatically when devices reconnect.';
        }

        if (!isNetworkOnline()) {
          try {
            await issueOffline();
          } catch (error) {
            clearQr();
            setStatus(error.message + (gpsError ? ' ' + gpsError : '') + ' QR stopped. Use the Gatekeeper fallback if needed.', true);
          } finally { setBusy(false); }
          return;
        }

        try{
          // Report missing GPS too, allowing the server to revoke this presenter's old QR.
          const result=await request('/api/staff-attendance/lunch/challenges',{
            method:'POST',body:JSON.stringify({slot:slot.value,location:position})
          });
          if(result.locationVerified!==true)throw Error('Presenter location was not verified. Refresh Attendigo and try again.');
          if(typeof result.qrImage!=='string'||!result.qrImage.startsWith('data:image/png;base64,'))
            throw Error('QR image unavailable. Please retry.');
          let displayedImage = result.qrImage;
          let unifiedRaw = 'https://attendigo.tech/staff-lunch-checkin.html#' + new URLSearchParams({ id: result.challengeId, token: result.token }).toString();
          let dualReady = false;
          // Embed signed offline proof in fragment so offline scanning teachers can also scan an online presenter's QR.
          try {
            const signed = await signOfflineTokenForSlot(slot.value, position);
            const dualUrl = 'https://attendigo.tech/staff-lunch-checkin.html#' +
              new URLSearchParams({ id: result.challengeId, token: result.token, olq: signed.compactBundle }).toString();
            const dualImg = await renderLocalQrDataUrl(dualUrl);
            if (dualImg && dualImg.startsWith('data:image/png;base64,')) {
              displayedImage = dualImg;
              unifiedRaw = dualUrl;
              dualReady = true;
            }
          } catch {}
          output.src=displayedImage;
          output.hidden=false;
          if (offlineCodeBox && offlineCodeInput) {
            offlineCodeInput.value = unifiedRaw;
            offlineCodeBox.hidden = false;
          }
          if(!Number.isFinite(Number(result.remainingMs)))
            throw Error('Secure lunch QR lifetime unavailable.');
          // Monotonic time does not shift when someone changes the device wall clock.
          expiryMonotonicDeadline=performance.now()+Math.max(0,Math.min(60000,Number(result.remainingMs)));
          rotationMonotonicDeadline=performance.now()+30000;
          setModePill(dualReady ? 'Online · Offline-scannable' : 'Online', 'online');
          setStatus('Location verified — '+slotLabel(slot.value)+' QR ready. Staff scan with their own signed-in phone.');
          if(expiry)expiry.textContent=dualReady
            ? 'Changes every 30 seconds. Works for both online and offline staff scanners inside Attendigo.'
            : 'Changes every 30 seconds. Previous QR remains valid briefly for slow connections.';
        }catch(error){
          // If connectivity dropped or server became temporarily unreachable during QR generation,
          // seamlessly transition to local cryptographically signed offline QR generation.
          const isTransportFailure = error instanceof TypeError || /Failed to fetch|NetworkError|Load failed|503|502|504|unavailable/i.test(String(error?.message || ''));
          if (isTransportFailure) {
            try {
              await issueOffline('Connection lost — switched to offline mode.');
              return;
            } catch (offlineErr) {
              clearQr();
              setStatus(offlineErr.message + (gpsError ? ' ' + gpsError : '') + ' QR stopped. Use the Gatekeeper fallback if needed.', true);
              return;
            }
          }
          clearQr();setStatus(error.message+(gpsError?' '+gpsError:'')+' QR stopped. Use the Gatekeeper fallback if needed.',true);
        }finally{setBusy(false);}
      }
      // Rotations happen only in the visible presenter view. The backend
      // overlaps at most a short 60-second validity window for slow networks.
      window.setInterval(()=>{
        const view=$('teacherLunchQrView');
        if(!document.hidden && view&&!view.hidden && assigned && expiryMonotonicDeadline &&
           performance.now()>=rotationMonotonicDeadline && !busy)issue().catch(()=>{});
      },5000);
      window.addEventListener?.('attendigo:offline-snapshot-updated',()=>{if(!busy)refresh().catch(()=>{});});
      window.addEventListener?.('attendigo:connectivity-change',()=>{if(!busy&&!expiryMonotonicDeadline)refresh().catch(()=>{});});
    }
    await refresh();
  }
  window.attendigoStaffIdentity?.then(init).catch(()=>{});
  window.addEventListener?.('attendigo:native-offline-ready',ev=>{
    if(ev?.detail?.user)void init(ev.detail.user);
  });
})();
