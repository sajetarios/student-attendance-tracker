(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const panel=$('pushNotifications');
  if(!panel)return;
  const enable=$('pushEnable'),disable=$('pushDisable'),test=$('pushTest');
  const status=$('pushStatus'),help=$('pushInstructions'),steps=$('pushSetupSteps');
  const iosGuide=$('pushIosGuide'),link=$('pushCopyLink'),stateBadge=$('pushStateBadge');
  const settings=$('pushSettings'),toggle=$('pushSettingsToggle'),summary=$('pushSummary');
  const OPT_IN='attendigo.parentPush.consent.v1';
  const CONSENT_SCOPE=OPT_IN+'.scope';
  const SYNC_INTERVAL=300000;
  const isIOS=/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const installed=()=>window.matchMedia?.('(display-mode: standalone)')?.matches||navigator.standalone===true;
  const supported=()=>('serviceWorker' in navigator)&&('PushManager' in window)&&('Notification' in window);
  let config=null,working=false,opted=false,consentScope='',syncedEndpoint=null,lastSync=0;
  let controlState={allow:false,active:false,install:false};
  let activeLayout=false,settingsOpen=false,healthy=false;
  function renderSettings(){
    if(!settings||!toggle||!summary)return;
    settings.hidden=activeLayout&&!settingsOpen;
    toggle.hidden=!activeLayout;
    toggle.setAttribute('aria-expanded',String(activeLayout&&settingsOpen));
    toggle.textContent=settingsOpen?'Close settings':'Notification settings';
    panel.dataset.compact=String(activeLayout&&!settingsOpen);
    summary.textContent=activeLayout?(healthy?'Connected on this device. Confirmed subject attendance alerts can arrive automatically when enabled by your school.':'Phone alerts need attention. Open notification settings to reconnect or turn them off.'):'Receive a private alert on your phone after a teacher finalizes a subject attendance record. In-app notifications will continue to work.';
  }
  function setActiveLayout(active){
    if(active!==activeLayout){settingsOpen=false;activeLayout=active;}
    renderSettings();
  }
  if(toggle)toggle.addEventListener('click',()=>{settingsOpen=!settingsOpen;renderSettings();});
  const setOptIn=value=>{
    opted=value;
    consentScope=value?(config?.consentScope||''):'';
    try {
      if(value){localStorage.setItem(OPT_IN,'yes');if(consentScope)localStorage.setItem(CONSENT_SCOPE,consentScope);}
      else {localStorage.removeItem(OPT_IN);localStorage.removeItem(CONSENT_SCOPE);}
    } catch {}
  };
  try{opted=localStorage.getItem(OPT_IN)==='yes';consentScope=localStorage.getItem(CONSENT_SCOPE)||''}catch{}
  function message(text,{error=false}={}){
    status.textContent=text;status.dataset.error=String(error);
    if(error&&activeLayout){settingsOpen=true;renderSettings();}
  }
  function state(label){
    if(stateBadge)stateBadge.textContent=label;
  }
  function busy(value){
    working=value;
    controls(controlState);
    if(link)link.disabled=value;
  }
  async function api(path,options={}){
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch(path,{
        credentials:'same-origin',cache:'no-store',...options,signal:controller.signal,
        headers:{'Content-Type':'application/json',...(options.headers||{})}
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok){const error=Error(data.error||'Phone notification setup could not be completed.');error.status=response.status;error.code=data.code;throw error;}
      return data;
    }finally{clearTimeout(timeout);}
  }
  function keyBytes(base64url){
    const binary=atob(base64url.replace(/-/g,'+').replace(/_/g,'/')+
      '='.repeat((4-base64url.length%4)%4));
    return Uint8Array.from(binary,char=>char.charCodeAt(0));
  }
  async function registration(){
    const existing=await navigator.serviceWorker.getRegistration('/');
    const registered=existing||await navigator.serviceWorker.register('/sw.js',{scope:'/'});
    if(registered.active)return registered;
    let timeout;
    try{return await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('The app is still preparing. Reopen Attendigo and try again.')),12000);})]);}
    finally{clearTimeout(timeout);}
  }
  async function subscription(){
    const current=await navigator.serviceWorker.getRegistration('/');
    return current?.pushManager?.getSubscription()||null;
  }
  function stage(step){
    if(steps){
      steps.hidden=false;
      for(const item of steps.querySelectorAll('[data-push-step]')){
        const n=Number(item.dataset.pushStep);
        item.dataset.state=n<step?'complete':n===step?'current':'pending';
      }
    }
  }
  function controls({allow=false,active=false,install=false}={}){
    controlState={allow,active,install};
    setActiveLayout(active);
    enable.hidden=!allow;
    disable.hidden=!active;
    test.hidden=!active;
    if(link)link.hidden=!install;
    if(iosGuide)iosGuide.hidden=!install;
    enable.disabled=working||!allow;
    disable.disabled=working||!active;
    test.disabled=working||!active;
  }
  async function registerExisting(current){
    if(!current)return false;
    await api('/api/parent/push/subscribe',{
      method:'POST',body:JSON.stringify({subscription:current.toJSON()})
    });
    syncedEndpoint=current.endpoint;lastSync=Date.now();
    return true;
  }
  function needsNewSubscription(current){
    if(!current)return true;
    if(current.expirationTime!=null&&current.expirationTime<=Date.now())return true;
    const key=current.options?.applicationServerKey;
    if(!key)return false; // Some browsers do not expose the original key.
    const old=new Uint8Array(key),expected=keyBytes(config.publicKey);
    return old.length!==expected.length||old.some((byte,i)=>byte!==expected[i]);
  }
  function consentMatches(current){
    // Legacy consent is only recoverable when the account already has a
    // registration; otherwise ask for explicit activation on this origin.
    return opted&&(consentScope?consentScope===config?.consentScope:!!current&&config?.subscribedDevices>0);
  }
  async function reconcile(sw,current,{force=false}={}){
    if(!config?.publicKey)throw Error('School notification configuration is unavailable.');
    let expired=false;
    if(current){
      // Check server ownership before modifying a browser subscription. A 409
      // must never unsubscribe or transfer another parent's endpoint.
      if(force||syncedEndpoint!==current.endpoint||Date.now()-lastSync>=SYNC_INTERVAL||needsNewSubscription(current)||config.subscribedDevices===0){
        try{await registerExisting(current)}catch(error){if(error.status!==410)throw error;expired=true;}
      }
      if(expired||needsNewSubscription(current)){
        if(!expired)await api('/api/parent/push/unsubscribe',{method:'POST',body:JSON.stringify({endpoint:current.endpoint})});
        await current.unsubscribe();
        const remaining=await sw.pushManager.getSubscription();
        if(remaining)throw Error('The old device subscription could not be removed. Try reconnecting phone alerts.');
        current=null;syncedEndpoint=null;lastSync=0;
      }
    }
    if(!current){
      current=await sw.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.publicKey)});
      // Keep a newly issued subscription on transient server failures so a
      // consented device can reconnect on the next foreground/online event.
      await registerExisting(current);
    }
    return current;
  }
  function connected(){
    healthy=true;state('Connected');stage(3);controls({active:true});
    message(config?.subjectAlertsEnabled===false?'Phone connected. Your school has not enabled confirmed subject attendance alerts. You can still send a test.':'Phone connected. Send a test to confirm alerts appear in your phone notification center.');
  }
  function needsAttention(error,prefix='Phone alerts need attention: '){
    syncedEndpoint=null;lastSync=0;healthy=false;
    state('Needs attention');stage(2);controls({allow:true,active:opted&&Notification.permission==='granted'&&!!consentScope&&consentScope===config?.consentScope});
    message(prefix+error.message,{error:true});
  }
  async function refresh(){
    if(working||navigator.onLine===false)return;
    busy(true);
    try{
      config=await api('/api/parent/push/config');
      if(!config.available){
        state('Unavailable');
        stage(1);controls();
        message('Phone notifications are not configured by your school. Your Attendigo notification bell still works.');
        return;
      }
      if(isIOS&&!installed()){
        state('One-time setup');
        stage(1);controls({install:true});
        help.hidden=false;
        help.textContent='For iPhone: open Attendigo in Safari, tap Share (the square with an arrow), choose Add to Home Screen, then open Attendigo from its new icon. You only do this once.';
        message('First, add Attendigo to your Home Screen to receive alerts even when Safari is closed.');
        return;
      }
      if(!supported()){
        state('Unavailable');stage(1);controls();
        help.hidden=false;help.textContent='Phone push is not supported in this browser. In-app notifications remain available.';
        message('This browser does not support phone notifications.');
        return;
      }
      help.hidden=true;
      // Register the existing service worker silently. This does not request
      // permission or create a new subscription without the parent's consent.
      if(Notification.permission==='denied'){
        state('Blocked');stage(2);controls();
        help.hidden=false;
        help.textContent='Notifications were blocked in your phone settings. Open Settings → Notifications → Attendigo, turn on Allow Notifications, then return to this page.';
        message('Your device has blocked notifications. Attendigo cannot override your phone’s choice.',{error:true});
        return;
      }
      const sw=await registration();
      const current=await sw.pushManager.getSubscription();
      if(Notification.permission==='granted'&&consentMatches(current)){
        try{
          await reconcile(sw,current);
          setOptIn(true);
          connected();
        }catch(error){
          needsAttention(error,'This phone needs to reconnect: ');
        }
        return;
      }
      state('Not enabled');stage(2);controls({allow:true});
      if(Notification.permission==='granted'&&current){
        message('Your phone allows notifications. Tap “Activate phone alerts” once to link this parent account.');
      }else{
        message('Tap “Activate phone alerts” once. Attendigo will set up this phone and send a test automatically.');
      }
    }catch(error){
      healthy=false;state('Needs attention');stage(2);controls({allow:true});
      message('Setup check failed: '+error.message,{error:true});
    }finally{busy(false);}
  }
  async function sendTest(current){
    return api('/api/parent/push/test',{
      method:'POST',body:JSON.stringify({endpoint:current.endpoint})
    });
  }
  async function testWithRecovery(sw,current){
    try{return await sendTest(current)}catch(error){
      if(error.status!==410&&error.code!=='PUSH_NOT_REGISTERED')throw error;
      // Repair an expired or missing server-side registration once, never
      // loop or replace a subscription because of rate limits/provider auth.
      syncedEndpoint=null;lastSync=0;
      const repaired=await reconcile(sw,current,{force:true});
      return sendTest(repaired);
    }
  }
  function testAccepted(){
    healthy=true;state('Test accepted');stage(4);controls({active:true});
    message('The push service accepted your test. Check the Lock Screen or Notification Center. If it does not appear, check your device notification settings, Focus mode and connectivity.',{error:false});
  }
  enable.addEventListener('click',async()=>{
    if(working)return;
    if((isIOS&&!installed())||!supported()){await refresh();return;}
    busy(true);state('Setting up');
    try{
      // Keep the permission request inside a direct user gesture.
      const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
      if(permission!=='granted'){
        state(permission==='denied'?'Blocked':'Not enabled');stage(2);controls({allow:permission!=='denied'});
        message('Notifications were not allowed. You can change this in your phone settings.',{error:true});
        return;
      }
      if(!config?.publicKey)config=await api('/api/parent/push/config');
      const sw=await registration();
      const current=await reconcile(sw,await sw.pushManager.getSubscription(),{force:true});
      setOptIn(true);connected();
      message('Phone connected. Sending a test…');
      try{await testWithRecovery(sw,current);testAccepted();}
      catch(error){needsAttention(error,'Phone setup completed, but the test needs attention: ');}
    }catch(error){needsAttention(error,'Setup could not finish: ');}
    finally{busy(false);}
  });
  disable.addEventListener('click',async()=>{
    if(working)return;
    busy(true);
    // Explicit opt-out must stop automatic reconnection even if the network fails.
    setOptIn(false);syncedEndpoint=null;lastSync=0;healthy=false;
    try{
      const current=await subscription();
      if(current){
        try{
          await api('/api/parent/push/unsubscribe',{
            method:'POST',body:JSON.stringify({endpoint:current.endpoint})
          });
        }finally{
          // Stop local delivery even if the server is temporarily unreachable.
          await current.unsubscribe();
        }
      }
      state('Disabled');stage(2);controls({allow:true});
      message('Phone notifications are off for this device. In-app alerts still work.');
    }catch(error){
      state('Needs attention');controls({allow:true,active:true});
      message('Could not confirm server-side opt-out: '+error.message+'. You can also turn off Attendigo notifications in your phone settings.',{error:true});
    }finally{busy(false);}
  });
  test.addEventListener('click',async()=>{
    if(working)return;
    busy(true);
    try{
      if(Notification.permission!=='granted')throw Error('Allow notifications in your phone settings first.');
      config=await api('/api/parent/push/config');
      const sw=await registration(),current=await sw.pushManager.getSubscription();
      if(!consentMatches(current))throw Error('Activate phone alerts for this parent account first.');
      const repaired=await reconcile(sw,current,{force:true});
      setOptIn(true);
      await testWithRecovery(sw,repaired);
      testAccepted();
    }catch(error){needsAttention(error,'Test failed: ');}
    finally{busy(false);}
  });
  if(link)link.addEventListener('click',async()=>{
    try{
      await navigator.clipboard.writeText(location.origin+'/parent-portal.html');
      message('Attendigo link copied. Open Safari, paste it, and follow the Add to Home Screen steps.');
    }catch{message('Open this address in Safari: '+location.origin+'/parent-portal.html');}
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!working)void refresh();});
  window.addEventListener('pageshow',()=>{if(!working)void refresh();});
  window.addEventListener('online',()=>{if(!working)void refresh();});
  window.addEventListener('attendigo:connectivity-restored',()=>{if(!working)void refresh();});
  navigator.serviceWorker?.addEventListener('controllerchange',()=>{if(!working){syncedEndpoint=null;lastSync=0;void refresh();}});
  // Revalidate an opted-in device while the parent is actively using the app.
  setInterval(()=>{if(opted&&!document.hidden&&!working)void refresh();},SYNC_INTERVAL);
  void refresh();
  if(location.hash.startsWith('#pushNotifications'))panel.scrollIntoView({block:'start'});
})();
