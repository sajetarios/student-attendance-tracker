window.attendigoStaffIdentity.then(user=>{
  'use strict';
  if(user?.role!=='SUPER_ADMIN')return;
  const section=document.getElementById('platformAiCenter');
  if(!section)return;
  const $=id=>document.getElementById(id);
  const primary='platformAiPrimary',fallback='platformAiFallback';
  const prefixes=[primary,fallback];
  let config=null,busy=false,sessionCheck=null;
  const controls=['platformAiEnabled','platformAiMonthlyLimit','platformAiSave','platformAiReload',...prefixes.flatMap(p=>['Provider','Model','ModelPreset','Key','Account'].map(s=>p+s)), 'platformAiTestPrimary','platformAiTestFallback'];
  const message=(text,error=false)=>{const el=$('platformAiFeedback');el.textContent=text;el.className='inline-feedback'+(error?' error':'');};
  const selected=p=>config?.providers.find(x=>x.id===$(p+'Provider').value);
  const models=p=>selected(p)?.models||[];
  const saved=p=>p===primary?config?.primary:config?.fallback;
  const setHidden=(id,hidden)=>{$(id).hidden=hidden;};
  const status=text=>{$('platformAiConnection').textContent=text;};
  function lock(value){
    busy=value;
    controls.forEach(id=>{$(id).disabled=value||(!config&&id!=='platformAiReload');});
  }
  async function api(path,method='GET',body){
    const response=await fetch(path,{method,cache:'no-store',credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(result.error||'AI configuration request failed.');
    return result;
  }
  function slot(p){
    const provider=$(p+'Provider').value;
    if(!provider)return null;
    return {provider,model:$(p+'Model').value.trim(),apiKey:$(p+'Key').value.trim(),...(provider==='cloudflare'?{accountId:$(p+'Account').value.trim()}:{})};
  }
  function capability(p){
    const info=selected(p);
    if(!info)return '';
    if(info.id==='cloudflare')return 'QuickPlay uses its own Cloudflare visual model for selected PDF pages, graphs and illustrations. This connection test uses synthetic text only; visual generation is tested separately.';
    return info.pdfSupported?'Native PDF adapter available; selected model compatibility must still be verified.':'Text adapter only; this provider does not receive native PDFs.';
  }
  function updateSlotVisibility(p){
    const provider=$(p+'Provider').value,has=Boolean(provider),catalog=models(p);
    setHidden(p+'Fields',!has);
    setHidden(p+'AccountWrap',provider!=='cloudflare');
    setHidden(p+'ModelPresetWrap',!catalog.length);
    setHidden(p+'ModelWrap',catalog.length>0&&$(p+'ModelPreset').value!=='custom');
    $(p+'Capability').textContent=capability(p);
    const previous=saved(p);
    const canRetain=previous?.provider===provider&&(provider!=='cloudflare'||previous.accountId===$(p+'Account').value.trim().toLowerCase())&&previous.hasKey;
    $(p+'Key').placeholder=canRetain?'Stored securely — leave blank to retain':'Enter API token or key';
    $(p+'Note').textContent=canRetain?'Stored credential ('+previous.keySource+'). Leave blank to retain it.':provider==='cloudflare'?'Use a Workers AI token for this account. Blank can use an existing matching deployment credential.':'Enter the selected provider credential or use its configured deployment key.';
  }
  function setModel(p,value){
    const catalog=models(p),recommended=selected(p)?.recommendedModel||'';
    const model=value||recommended;
    const preset=$(p+'ModelPreset');
    preset.replaceChildren(...catalog.map(m=>new Option(m.label,m.id)),new Option('Other model (advanced)','custom'));
    preset.value=catalog.some(m=>m.id===model)?model:'custom';
    $(p+'Model').value=model;
    updateSlotVisibility(p);
  }
  function showSlot(p,value){
    const isPrimary=p===primary;
    $(p+'Provider').replaceChildren(new Option(isPrimary?'No explicit provider (retain existing deployment behavior)':'No automatic fallback',''),...config.providers.map(info=>new Option(info.name+(info.id==='cloudflare'?' • QuickPlay visual AI':info.pdfSupported?' • native PDF adapter':' • text adapter'),info.id)));
    $(p+'Provider').value=value?.provider||(!value&&isPrimary&&!config.effective&&config.providers.some(x=>x.id==='cloudflare')?'cloudflare':'');
    $(p+'Account').value=value?.accountId||'';
    $(p+'Key').value='';
    setModel(p,value?.model||'');
  }
  function display(data){
    config=data;sessionCheck=null;
    $('platformAiEnabled').checked=data.enabled;
    $('platformAiMonthlyLimit').value=String(data.monthlyLimit);
    $('platformAiUsage').textContent=data.attempts+' / '+data.monthlyLimit;
    $('platformAiActive').textContent=data.effective?data.providers.find(p=>p.id===data.effective.provider)?.name||data.effective.provider:'Not configured';
    $('platformAiVault').textContent=data.vaultReady?'Credential vault ready. Credentials are never displayed.':'Credential vault requires a deployment encryption secret before new keys can be stored. Existing deployment credentials may still be available.';
    status(!data.enabled?'AI disabled':data.effective?.hasKey?'Configured • live connection not checked':data.effective?'Credential required':'Setup required');
    showSlot(primary,data.primary);
    showSlot(fallback,data.fallback);
    $('platformAiAdvanced').open=Boolean(data.fallback);
    const rows=$('platformAiHistory');rows.replaceChildren();
    for(const entry of data.history){
      const row=document.createElement('tr');
      for(const value of [new Date(entry.created_at).toLocaleString('en-PH'),entry.action,entry.provider||'—',entry.model||'—',entry.outcome,entry.input_tokens??'—',entry.output_tokens??'—']){
        const td=document.createElement('td');td.textContent=String(value);row.append(td);
      }
      rows.append(row);
    }
    if(!rows.children.length){const row=document.createElement('tr'),td=document.createElement('td');td.colSpan=7;td.textContent='No activity yet.';row.append(td);rows.append(row);}
  }
  function validate(p,value){
    if(!value)return true;
    if(!value.model){message('Choose or enter a model for the '+(p===primary?'primary':'fallback')+' provider.',true);$(p+'Model').focus();return false;}
    if(value.provider==='cloudflare'&&value.accountId&&!/^[a-f0-9]{32}$/i.test(value.accountId)){
      message('Cloudflare account ID must contain 32 hexadecimal characters, or be blank to use the deployment account.',true);$(p+'Account').focus();return false;
    }
    return true;
  }
  function changed(){sessionCheck=null;status('Unsaved changes • not verified');}
  async function load(){
    if(busy)return;
    lock(true);message('Loading AI configuration…');
    try{display(await api('/api/platform/ai/configuration'));message('Choose a model and use Test & save to validate changed settings.');}
    catch(e){status('Configuration unavailable');message(e.message,true);}
    finally{lock(false);}
  }
  async function test(target){
    if(busy||!config)return;
    const p=target==='fallback'?fallback:primary,value=slot(p);
    if(!value){message('Select a provider and model to test.',true);return;}
    if(!validate(p,value))return;
    lock(true);status('Checking connection…');message('Testing a small synthetic text request; this uses API quota…');
    try{
      await api('/api/platform/ai/test','POST',{target,slot:value});
      sessionCheck=target;
      status((target==='fallback'?'Fallback':'Primary')+' text connection verified • not saved');
      message('Connection passed. This test does not save changes or verify PDF illustrations. Allow at least 10 seconds before another test or saving changed credentials.');
    }catch(e){sessionCheck=null;status('Connection check failed');message(e.message,true);}
    finally{lock(false);}
  }
  $('platformAiTestPrimary').addEventListener('click',()=>test('primary'));
  $('platformAiTestFallback').addEventListener('click',()=>test('fallback'));
  $('platformAiReload').addEventListener('click',load);
  for(const p of prefixes){
    $(p+'Provider').addEventListener('change',()=>{
      const previous=saved(p),same=previous?.provider===$(p+'Provider').value;
      $(p+'Key').value='';$(p+'Account').value=same?previous.accountId||'':'';
      setModel(p,same?previous.model:'');changed();
    });
    $(p+'ModelPreset').addEventListener('change',()=>{
      $(p+'Model').value=$(p+'ModelPreset').value==='custom'?'':$(p+'ModelPreset').value;
      updateSlotVisibility(p);changed();
    });
    for(const suffix of ['Model','Key','Account'])$(p+suffix).addEventListener('input',()=>{if(suffix==='Account')updateSlotVisibility(p);changed();});
  }
  for(const id of ['platformAiEnabled','platformAiMonthlyLimit'])$(id).addEventListener('change',changed);
  $('platformAiForm').addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!config)return;
    const enabled=$('platformAiEnabled').checked,first=slot(primary),second=slot(fallback);
    if(enabled&&second&&!first){message('Choose a primary provider before adding fallback.',true);return;}
    if(enabled&&(!validate(primary,first)||!validate(fallback,second)))return;
    // Only the server decides whether changed credentials require a paid/request-limited test.
    lock(true);status(enabled?'Validating and saving…':'Saving disabled state…');
    message(enabled?'Validating changed providers and saving securely…':'Disabling AI Question Maker without deleting stored credentials…');
    try{
      await api('/api/platform/ai/configuration','PUT',{version:config.version,enabled,primary:first,fallback:second,monthlyLimit:Number($('platformAiMonthlyLimit').value)});
      $(primary+'Key').value='';$(fallback+'Key').value='';
      try{display(await api('/api/platform/ai/configuration'));message('Configuration saved. Changed provider connections were tested before saving; unchanged connections were not retested.');}
      catch{config=null;status('Saved • refresh to confirm');message('Settings were saved, but the refreshed configuration could not be loaded. Select Refresh.');}
    }catch(e){status('Not saved • check configuration');message(e.message,true);}
    finally{lock(false);}
  });
  const panel=section.closest('.platform-tab-panel');
  const observer=new MutationObserver(()=>{if(panel.hidden){$(primary+'Key').value='';$(fallback+'Key').value='';sessionCheck=null;status('Connection not checked in this view');}else if(!config)load();});
  observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
  lock(false);
  if(!panel.hidden)load();
}).catch(()=>{});
