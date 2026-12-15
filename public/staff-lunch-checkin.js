'use strict';
(async () => {
  const $=id=>document.getElementById(id);
  const params=new URLSearchParams(location.hash.slice(1));
  const challengeId=String(params.get('id')||''),token=String(params.get('token')||'');
  // Keep the short-lived QR credential only in memory. Cookies remain the
  // authority for the staff account; no browser profile or local stamp can log in.
  history.replaceState(null,'',location.pathname);
  const hybrid=challengeId[14]==='8';
  // An optional fragment label is a preview only. Redemption uses the server's slot.
  const label=value=>value==='AM_OUT'?'Lunch Out':value==='PM_IN'?'Lunch In':'';
  const hint=p=>label(p.get('slot'))?{slot:p.get('slot')}:{};
  const entry=$('lunchEntry'),identity=$('lunchIdentity');
  function resetIdentity(){
    if(identity)identity.hidden=true;
    $('lunchName').hidden=true;
  }
  function showIdentity(me){
    if(!identity)return;
    const name=me.displayName||me.username||'School staff';
    const photo=$('lunchPhoto'),initial=$('lunchInitial');
    initial.hidden=false;initial.textContent=name.trim().charAt(0).toUpperCase();
    $('lunchStaff').textContent='Signed in: '+name;
    photo.hidden=true;identity.hidden=false;
    photo.onload=()=>{if(!identity.hidden&&knownUser===me){photo.hidden=false;initial.hidden=true;}};
    photo.src='/api/photos/me';
  }
  const valid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(challengeId) &&
              /^[a-zA-Z0-9_-]{43}$/.test(token);
  const status=$('lunchStatus'),confirm=$('lunchConfirm'),retry=$('lunchRetry');
  const login=$('lunchLogin'),copy=$('lunchCopyLink');
  let completed=false,submitting=false,verifying=false,verified=false;
  let offlineClaims=null,knownUser=null,authDenied=false,scanDenied=false,pendingCapture=null,queuedOffline=false;
  let superseded=false;
  const activeRequests=new Set();
  function message(text,kind){
    if(superseded)return;
    status.textContent=text;
    status.dataset.review=String(kind==='review');
    status.dataset.kind=kind==='review'?'info':kind||'info';
  }
  // Phone camera apps may reuse this tab and change only its fragment. Retire
  // this in-memory QR before opening the new one so an old async response cannot
  // confirm the wrong scan. The public shell is available in the offline cache.
  window.addEventListener('hashchange',()=>{
    const next=new URLSearchParams(location.hash.slice(1));
    const id=String(next.get('id')||''),nextToken=String(next.get('token')||'');
    const nextValid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)&&/^[a-zA-Z0-9_-]{43}$/.test(nextToken);
    superseded=true;verified=false;offlineClaims=null;
    for(const controller of activeRequests)controller.abort();
    confirm.hidden=true;confirm.disabled=true;retry.hidden=true;login.hidden=true;
    if(copy)copy.hidden=true;
    resetIdentity();
    const transfer=$('lunchTransferLink');if(transfer){transfer.value='';transfer.hidden=true;}
    if(nextValid){
      status.textContent='Opening the new Lunch QR…';status.dataset.kind='info';
      history.replaceState(null,'',location.pathname+'#'+new URLSearchParams({id,token:nextToken,...hint(next)}).toString());
      location.reload();
    }else{
      history.replaceState(null,'',location.pathname);
      status.textContent='This new lunch QR link is invalid. Open a fresh QR from the authorized presenter. No new scan was confirmed.';status.dataset.kind='error';
    }
  });
  if(!valid) {
    message('This lunch QR link no longer contains an active scan. Open a fresh QR from the authorized presenter. Your staff login may still be active.','error');
    return;
  }
  if(entry&&label(params.get('slot')))entry.textContent=label(params.get('slot'))+' · QR preview. Confirm with your own account.';
  const scanPath='/staff-lunch-checkin.html#'+new URLSearchParams({id:challengeId,token,...hint(params)}).toString();
  const loginFragment=new URLSearchParams({lunchId:challengeId,lunchToken:token}).toString();
  login.href='/portal-login.html#'+loginFragment;
  copy?.addEventListener('click',async()=>{
    if(superseded)return;
    const link=location.origin+scanPath;
    try{
      await navigator.clipboard.writeText(link);
      message('QR link copied. Return to your signed-in Attendigo, open My Attendance → Scan lunch QR, and paste the link while it is valid.');
    }catch{
      if(superseded)return;
      const transfer=$('lunchTransferLink');
      transfer.value=link;transfer.hidden=false;transfer.focus();transfer.select();
      message('Copy the selected link, return to your signed-in Attendigo, and paste it in My Attendance → Scan lunch QR.');
    }
  });
  async function request(path,options={}){
    const controller=new AbortController();
    activeRequests.add(controller);
    const timer=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch(path,{credentials:'same-origin',cache:'no-store',...options,signal:controller.signal});
      const body=await response.json().catch(()=>null);
      return {response,body};
    }finally{clearTimeout(timer);activeRequests.delete(controller);}
  }
  async function denySession(){
    authDenied=true;offlineClaims=null;
    // The cookie session is shared by this browser. Persist the denial so a
    // fresh offline tab cannot revive it; the attendance queue is preserved.
    try{await window.AttendigoOfflineAuthorizationStore?.revokeAll?.(knownUser?.role||'TEACHER');}catch{}
  }
  async function preparedClaims(){
    if(superseded||authDenied||scanDenied)return null;
    const store=window.AttendigoOfflineAuthorizationStore;
    if(!store?.authorize||!store.signLunchCapture||!window.AttendigoOffline?.enqueueForVerifiedClaims)return null;
    for(const role of knownUser?[knownUser.role]:['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN']){
      if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(role))continue;
      const claims=await store.authorize(role);
      if(superseded)return null;
      if(!claims)continue;
      if(knownUser&&(claims.accountId!==String(knownUser.userId)||claims.schoolId!==String(knownUser.schoolId)))return null;
      return claims;
    }
    return null;
  }
  async function unavailable(){
    if(superseded)return;
    resetIdentity();verified=false;offlineClaims=null;confirm.disabled=true;confirm.hidden=true;login.hidden=true;retry.hidden=false;
    message(navigator.onLine===false
      ? 'You are offline. Checking whether this device is prepared to save your scan for review…'
      : 'Session verification unavailable. Checking your prepared offline access; your account has not been signed out…','error');
    try{offlineClaims=await preparedClaims();}catch{}
    if(superseded)return;
    if(offlineClaims){
      confirm.textContent='Save this scan on my device for review';confirm.hidden=false;confirm.disabled=false;
      $('lunchName').textContent=knownUser?'Staff account: '+(knownUser.displayName||knownUser.username||'School staff'):'Prepared staff account verified on this device';
      $('lunchName').hidden=false;
      message('You can save this scan on your device for independent review. The QR, department and capture time will be checked when you reconnect. It is not a confirmed DTR entry.');
    }else{
      message(navigator.onLine===false
        ? 'You are offline and this browser has no current prepared staff authorization. Return to your previously prepared Attendigo app, or ask the Gatekeeper to capture your badge for review. Nothing has been saved here.'
        : 'Session verification unavailable. Retry your connection or open your previously prepared Attendigo app. Nothing has been saved here.','error');
    }
  }
  async function saveOfflineCapture(capturedAtDevice,position){
    const claims=await preparedClaims();
    if(superseded)return;
    if(!claims)throw Error('Current prepared staff authorization is unavailable.');
    if(!pendingCapture){
      pendingCapture={operationId:crypto.randomUUID(),challengeId,token,capturedAtDevice,location:position??null,
        expectedSchoolId:String(claims.schoolId),expectedStaffUserId:String(claims.accountId)};
      try{
        const proof=await window.AttendigoOfflineAuthorizationStore.signLunchCapture(pendingCapture);
        if(superseded)return;
        if(!proof)throw Error('This scan could not be signed by your prepared staff account.');
        pendingCapture.proof=proof;
      }catch(error){pendingCapture=null;throw error;}
    }
    const saved=await window.AttendigoOffline.enqueueForVerifiedClaims(claims,{
      type:'LUNCH_OFFLINE_QR',operationId:pendingCapture.operationId,payload:pendingCapture
    });
    if(superseded)return;
    if(saved?.committed!==true)throw Error('Device storage did not confirm this scan.');
    completed=true;queuedOffline=true;confirm.hidden=true;retry.hidden=true;if(copy)copy.hidden=true;
    message('Saved on this device for review. Your DTR is not confirmed. Reconnect and open My Attendance in this same Attendigo; the scan stays queued until the school server acknowledges it.');
    if(navigator.onLine!==false&&verified)void synchronizeSavedScan();
  }
  async function synchronizeSavedScan({manual=false}={}){
    if(superseded)return;
    try{
      const result=await window.AttendigoOffline?.sync?.({manual});
      const confirmation=result?.confirmations?.[pendingCapture?.operationId];
      if(superseded||!queuedOffline)return;
      if(!confirmation){
        let queued;
        try{queued=await window.AttendigoOffline?.inspect?.(pendingCapture?.operationId);}catch{}
        if(superseded||!queuedOffline)return;
        if(queued?.status==='REVIEW'){
          message('Your saved scan needs attendance review. '+(queued.reason||'Open My Attendance to review the school server response.')+' This scan has not confirmed a DTR entry.','error');
          retry.hidden=true;
        }else{
          message(queued?.status==='PENDING'
            ? 'Your saved scan is still waiting for a complete school server acknowledgment. Retry your connection or open My Attendance to synchronize it. Your DTR is not confirmed.'
            : 'This page has not received confirmation for your saved scan. Open My Attendance to check its status, or retry your connection. This page has not confirmed a DTR entry.');
          retry.hidden=false;
        }
        return;
      }
      queuedOffline=false;
      retry.hidden=true;
      if(confirmation.result?.status==='VERIFIED'){
        message('The server confirms your lunch entry was already recorded. No duplicate DTR entry was created.','success');
      }else{
        message('The school server received your saved scan. Check My Attendance for independent review; the offline capture alone does not confirm a DTR entry.');
      }
    }catch{
      if(!superseded&&queuedOffline){
        message('Your saved scan has not been confirmed on this page. Retry your connection or open My Attendance to check its status. Your DTR is not confirmed.');
        retry.hidden=false;
      }
    } // The encrypted queue retains any scan without a durable receipt.
  }
  async function verifySession({manual=false}={}){
    if(superseded||verifying||submitting||scanDenied||(completed&&!queuedOffline))return;
    if(navigator.onLine===false){verifying=true;try{if(!completed)await unavailable();}finally{verifying=false;}return;}
    resetIdentity();
    verifying=true;verified=false;offlineClaims=null;confirm.disabled=true;confirm.hidden=true;login.hidden=true;retry.hidden=true;
    $('lunchName').hidden=true;if(copy)copy.hidden=true;
    message('Checking your signed-in staff account…');
    try{
      const {response,body}=await request('/api/auth/me');
      if(superseded)return;
      if(response.status===401){
        await denySession();
        if(superseded)return;
        message('No active session was found in this browser. If you already signed in, return to that Attendigo browser or installed app and use My Attendance → Scan lunch QR. You can copy this QR link there, or sign in here to continue.','error');
        login.hidden=false;retry.hidden=false;if(copy)copy.hidden=false;return;
      }
      if(response.status===403||response.status===428){
        await denySession();
        if(superseded)return;
        message('Your staff access needs attention before attendance can be captured. Open Attendigo to complete the required account check, then retry this scan. Attendance has not been saved.','error');
        retry.hidden=false;return;
      }
      if(!response.ok||!body?.user)throw Error('verification unavailable');
      const me=body.user;
      if(!['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(me.role)){
        authDenied=true;
        message('This account cannot confirm staff lunch attendance. Open your signed-in staff Attendigo or switch to an authorized staff account.','error');
        login.hidden=false;if(copy)copy.hidden=false;return;
      }
      if(me.mustChangePassword){
        authDenied=true;
        message('Open Attendigo and update your initial password, then scan a fresh lunch QR. Attendance has not been recorded.','error');return;
      }
      if(pendingCapture&&(pendingCapture.expectedStaffUserId!==String(me.userId)||pendingCapture.expectedSchoolId!==String(me.schoolId))){
        authDenied=true;message('Your saved scan belongs to a different staff account. Sign in to the original account in Attendigo to synchronize it. The saved scan is retained.','error');return;
      }
      verified=true;authDenied=false;knownUser=me;
      // Bootstrap the same identity stamp as the existing cookie-restored portal.
      // No access token, QR token or proof is written to browser session storage.
      window.__attendigoVerifiedSession={user:me,expiresAt:body.expiresAt};
      try{sessionStorage.setItem('schoolAttendance.user',JSON.stringify(me));}catch{}
      confirm.textContent='Confirm my attendance';
      if(queuedOffline){
        message('Connected. Synchronizing your saved scan for independent review…');
        await synchronizeSavedScan({manual});return;
      }
      void synchronizeSavedScan();
      $('lunchName').textContent='Signed in: '+(me.displayName||me.username||'School staff');
      $('lunchName').hidden=false;
      showIdentity(me);
      if(identity)$('lunchName').hidden=true;
      confirm.hidden=false;confirm.disabled=false;
      if(hybrid){
        confirm.textContent='Save for independent review';
        message('Connected · This QR was generated offline. Save it for independent review on a prepared device, or scan a fresh online QR for immediate checks.','review');
        return;
      }
      message('Connected · Confirm to check the QR, your department and GPS location.');
    }catch{
      if(superseded)return;
      if(!completed)await unavailable();
      else{message('Your saved scan has not been confirmed on this page. Retry your connection or open My Attendance to check its status.');retry.hidden=false;}
    }
    finally{verifying=false;}
  }
  retry.addEventListener('click',()=>verifySession({manual:true}));
  // Back/forward restore and a reconnect recheck the cookie in the same page,
  // retaining the in-memory QR rather than erasing it in a second navigation.
  window.addEventListener('pageshow',event=>{
    if(event.persisted && valid && (!completed||queuedOffline))void verifySession();
  });
  window.addEventListener('online',()=>{if((!verified&&!completed)||queuedOffline)void verifySession();});
  window.addEventListener('offline',()=>{if(!submitting&&!completed&&!verifying)void verifySession();});
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&(!completed||queuedOffline))void verifySession();
  });
  async function currentPosition(){
    if(!window.attendigoPreciseLocation)return null;
    try{
      return await window.attendigoPreciseLocation.collectPreciseLocation({
        onProgress:quality=>message('Checking GPS near your department: reported accuracy about '+
          quality.accuracyMeters+' m ('+quality.sampleCount+' reading(s))…')
      });
    }catch{return null;} // Missing GPS requires review; it never certifies attendance.
  }
  confirm.addEventListener('click',async()=>{
    if(superseded||submitting||completed||scanDenied||(!verified&&!offlineClaims))return;
    submitting=true;confirm.disabled=true;retry.hidden=true;
    message('Collecting fresh GPS readings, then checking your department location…');
    let recheckSession=false,triedOffline=false,missingClock=false;
    let capturedAtDevice=pendingCapture?.capturedAtDevice||new Date().toISOString();
    let position=pendingCapture?.location??null;
    try{
      if(!pendingCapture){
        const captureClaims=await preparedClaims();
        if(captureClaims&&window.AttendigoOfflineAuthorizationStore.captureTimestamp){
          const timestamp=await window.AttendigoOfflineAuthorizationStore.captureTimestamp(captureClaims.role);
          missingClock=!timestamp;
          if(timestamp)capturedAtDevice=timestamp;
        }
      }
      if(!pendingCapture)position=await currentPosition();
      if(superseded)return;
      if(hybrid||offlineClaims||navigator.onLine===false||pendingCapture){
        triedOffline=true;
        if(missingClock)throw Error('Prepared capture time is unavailable.');
        await saveOfflineCapture(capturedAtDevice,position);return;
      }
      message('Checking your QR, location and attendance with Attendigo…');
      const {response,body}=await request('/api/staff-attendance/lunch/redeem',{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({challengeId,token,location:position})
      });
      if(superseded)return;
      if(entry)entry.textContent=label(body?.slot)||'Lunch attendance';
      if(response.status===401){resetIdentity();verified=false;await denySession();recheckSession=true;return;}
      if(response.status===409 && body?.alreadyRecorded===true){
        message('Your lunch DTR entry is already recorded. No duplicate entry was created.','success');
        completed=true;
      }else if(response.status===409 && body?.status==='PENDING_VERIFICATION'){
        message('Your lunch scan is already saved for independent review. It is not yet a verified DTR entry. No duplicate scan was created.');
        completed=true;
      }else if(!response.ok){
        if(response.status>=500||response.status===408||response.status===429)throw Error('temporary');
        // A definitive server denial belongs to this QR, including after the
        // device disconnects. Only a fresh scan may try a new challenge.
        scanDenied=true;offlineClaims=null;
        message((body?.error||'This QR could not be confirmed.')+' Ask for a current QR or use supervised Gatekeeper scanning.','error');
        confirm.hidden=true;return;
      }else if(body?.status==='VERIFIED'&&label(body.slot)){
        message((body.slot==='AM_OUT'?'Lunch Time-Out':'Lunch Return')+
          ' verified. Your official DTR entry was recorded.','success');
        completed=true;
      }else if(body?.status==='PENDING_VERIFICATION'){
        const reasons={SELF:'The presenter scanned their own QR.',LATE:'The scan arrived after the QR expired.',LOCATION:'GPS could not confirm your department location.',SCHEDULE:'Your schedule or existing attendance needs a check.'};
        message('Scan received for independent attendance review. '+(reasons[body.reviewCategory]||'Please contact your Department Head.')+' It is not yet a verified DTR entry.','review');
        completed=true;
      }else{throw Error('confirmation unavailable');}
      if(completed){confirm.hidden=true;retry.hidden=true;if(copy)copy.hidden=true;}
    }catch{
      if(superseded)return;
      if(!triedOffline&&!missingClock)try{await saveOfflineCapture(capturedAtDevice,position);return;}catch{}
      if(triedOffline){
        message('This scan could not be saved on your device. Keep this page open and retry. If device storage or prepared staff access is unavailable, ask the Gatekeeper to capture your badge. Nothing has been confirmed.','error');
        confirm.disabled=false;return;
      }
      message('Confirmation could not be received. The server may already have saved your scan. Reconnect and retry promptly; a repeated scan will not create another entry. You can also check My Attendance or ask the Gatekeeper.','error');
      confirm.disabled=false;
    }finally{
      submitting=false;
      if(recheckSession)void verifySession();
    }
  });
  await verifySession();
})();
