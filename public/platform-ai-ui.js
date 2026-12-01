window.attendigoStaffIdentity.then(user=>{
  'use strict';
  if(user?.role!=='SUPER_ADMIN')return;
  const section=document.getElementById('platformAiCenter');
  if(!section)return;
  const $=id=>document.getElementById(id);
  let config=null,busy=false;
  const message=(text,error=false)=>{const el=$('platformAiFeedback');el.textContent=text;el.className='inline-feedback'+(error?' error':'');};
  const controls=['platformAiEnabled','platformAiMonthlyLimit','platformAiPrimaryProvider','platformAiPrimaryModel','platformAiPrimaryKey','platformAiPrimaryAccount','platformAiFallbackProvider','platformAiFallbackModel','platformAiFallbackKey','platformAiFallbackAccount','platformAiSave','platformAiTestPrimary','platformAiTestFallback','platformAiReload'];
  function lock(value){busy=value;controls.forEach(id=>{$(id).disabled=value;});}
  async function api(path,method='GET',body){
    const response=await fetch(path,{method,cache:'no-store',credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(result.error||'AI configuration request failed.');
    return result;
  }
  function slot(prefix){
    const provider=$(prefix+'Provider').value;
    if(!provider)return null;
    return {provider,model:$(prefix+'Model').value.trim(),apiKey:$(prefix+'Key').value.trim(),...(provider==='cloudflare'?{accountId:$(prefix+'Account').value.trim()}:{})};
  }
  function showSlot(prefix,value){
    $(prefix+'Provider').replaceChildren(new Option(prefix==='platformAiPrimary'?'Use existing OpenAI environment (if configured)':'No automatic fallback',''),...config.providers.map(p=>new Option(p.name+(p.pdfSupported?' • PDF-capable':' • text only'),p.id)));
    $(prefix+'Provider').value=value?.provider||'';
    $(prefix+'Model').value=value?.model||'';
    $(prefix+'Account').value=value?.accountId||'';
    $(prefix+'AccountWrap').hidden=value?.provider!=='cloudflare';
    $(prefix+'Key').value='';
    $(prefix+'Key').placeholder=value?.hasKey?'Stored securely — leave blank to retain':'Enter API key';
    $(prefix+'Note').textContent=value?.hasKey?'Credential source: '+value.keySource+'. Key is never displayed.':'A new provider needs a credential. Model support must be verified.';
  }
  function display(data){
    config=data;
    $('platformAiEnabled').checked=data.enabled;
    $('platformAiMonthlyLimit').value=String(data.monthlyLimit);
    $('platformAiUsage').textContent=data.attempts+' / '+data.monthlyLimit+' monthly provider requests used';
    $('platformAiActive').textContent=data.effective?data.effective.provider+' · '+data.effective.model:'Not active';
    $('platformAiVault').textContent=data.vaultReady?'Credential vault ready.':'Credential vault requires a deployment encryption secret before new keys can be stored. Existing environment key remains available.';
    showSlot('platformAiPrimary',data.primary);
    showSlot('platformAiFallback',data.fallback);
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
  async function load(){
    if(busy)return;
    lock(true);message('Loading AI configuration…');
    try{display(await api('/api/platform/ai/configuration'));message('Configuration loaded.');}
    catch(e){message(e.message,true);}
    finally{lock(false);}
  }
  async function test(target){
    if(busy||!config)return;
    const prefix=target==='fallback'?'platformAiFallback':'platformAiPrimary';
    const value=slot(prefix);
    if(!value){message('Select a provider and model to test.',true);return;}
    lock(true);message('Testing with a small synthetic text request; this may consume API quota…');
    try{
      const result=await api('/api/platform/ai/test','POST',{target,slot:value});
      message('Connection test passed. '+(result.pdfSupported?'Provider adapter supports PDF; selected model PDF compatibility still needs verification.':'Text-only adapter.'));
    }catch(e){message(e.message,true);}
    finally{lock(false);}
  }
  $('platformAiTestPrimary').addEventListener('click',()=>test('primary'));
  $('platformAiTestFallback').addEventListener('click',()=>test('fallback'));
  $('platformAiReload').addEventListener('click',load);
  for(const prefix of ['platformAiPrimary','platformAiFallback']){
    $(prefix+'Provider').addEventListener('change',()=>{
      $(prefix+'Model').value='';$(prefix+'Key').value='';$(prefix+'Account').value='';
      $(prefix+'AccountWrap').hidden=$(prefix+'Provider').value!=='cloudflare';
      const selected=config?.providers.find(p=>p.id===$(prefix+'Provider').value);
      $(prefix+'Note').textContent=selected?.pdfSupported?'PDF-capable adapter; verify the selected model.':'Text-only adapter; no PDF data will be sent.';
    });
  }
  $('platformAiForm').addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!config)return;
    const enabled=$('platformAiEnabled').checked,primary=slot('platformAiPrimary'),fallback=slot('platformAiFallback');
    if(enabled&&fallback&&!primary){message('Choose a primary provider before adding fallback.',true);return;}
    lock(true);message(enabled?'Validating changed providers and saving securely…':'Disabling AI Question Maker…');
    try{
      await api('/api/platform/ai/configuration','PUT',{version:config.version,enabled,primary,fallback,monthlyLimit:Number($('platformAiMonthlyLimit').value)});
      $('platformAiPrimaryKey').value='';$('platformAiFallbackKey').value='';
      display(await api('/api/platform/ai/configuration'));message('Configuration saved. New question-generation requests use the updated settings.');
    }catch(e){message(e.message,true);}
    finally{lock(false);}
  });
  // Load when this existing platform security panel first becomes visible.
  const panel=section.closest('.platform-tab-panel');
  const observer=new MutationObserver(()=>{if(panel.hidden){$('platformAiPrimaryKey').value='';$('platformAiFallbackKey').value='';}else if(!config)load();});
  observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
  if(!panel.hidden)load();
}).catch(()=>{});
