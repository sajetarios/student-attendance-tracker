'use strict';
// Synthetic representative layouts; no credentials, API calls or personal data.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,webkit}=require('playwright');
const css=fs.readFileSync(path.join(__dirname,'..','public','attendigo-experience.css'),'utf8');
const roles=['SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER','GATEKEEPER','STUDENT','PARENT','PRINCIPAL'];
async function checkBillingPrint(browser) {
 const page=await browser.newPage({viewport:{width:430,height:932}});
 try{
  const read=name=>fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
  await page.context().route('**/assets/attendigo-login-4k.svg',route=>route.fulfill({
   contentType:'image/svg+xml',body:read('assets/attendigo-login-4k.svg')
  }));
  await page.route('**/billing',route=>route.fulfill({contentType:'text/html',body:
   '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>'+
   '<div><div class="platform-welcome"><h1 id="platformOverviewHeading">Platform</h1></div>'+
   '<label>School<select id="platformPlansSchool"><option value="synthetic">Test</option></select></label></div></body></html>'}));
  await page.goto('https://example.invalid/billing');
  await page.evaluate(()=>{
   window.attendigoStaffIdentity=Promise.resolve({role:'SUPER_ADMIN'});
   const request=window.fetch.bind(window);
   window.fetch=async path=>{
    if(path==='/assets/attendigo-login-4k.svg')return request(path);
    if(path==='/api/platform/schools/synthetic/records')return new Response(JSON.stringify({
     profile:{school_name:'Test',school_code:'TEST',active:true},archived:[],
     history:[{action:'SCHOOL_EXPORT',kind:'configuration',created_at:'2026-12-17T00:00:00Z'}]}));
    if(path!=='/api/platform/schools/synthetic/ledger')throw Error('Unexpected request');
    return new Response(JSON.stringify({profile:{as_of:'2027-01-04T10:00:00Z',school_name:'Test <School>',rate:'100.02',active:true},
     invoices:[{invoice_id:'INV-TEST',invoice_no:'81',issued_at:'2026-12-18T01:00:00Z',due_on:'2027-01-15',
      billing_start:'2026-12-01',monthly_php:'50.01',amount_php:'100.02',balance:'90.01',months:2}],
     payments:[{invoice_id:'INV-TEST',payment_id:'PAY-TEST',payment_no:'9',reference:'REF-TEST',recorded_at:'2026-12-31T16:15:00Z',paid_php:'10.01'}],
     history:[]}));
   };
   const open=window.open.bind(window);
   window.open=(...args)=>{
    const w=open(...args);
    if(w)w.print=()=>{w.document.body.dataset.calls=String(Number(w.document.body.dataset.calls||0)+1);};
    return w;
   };
  });
  await page.addStyleTag({content:read('school-services.css')});
  await page.addScriptTag({content:read('school-services.js')});
  await page.getByText('School Data Management').click();
  await page.getByText('Export history').click();
  assert.match(await page.locator('dialog').innerText(),/configuration/);
  assert.equal(await page.locator('dialog [name=billingStart],dialog [name=amount]').count(),0);
  assert.equal(await page.locator('dialog [name=action] option').count(),1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('dialog'));
  await page.getByText('Billing & Subscriptions').click();
  await page.locator('dialog [name=billingStart]').waitFor({state:'attached'});
  assert.equal(await page.locator('dialog [name=currentPassword]').count(),0);
  await page.locator('summary').filter({hasText:'Due '}).click();
  await page.getByText('Create internal invoice').click();
  await page.locator('[name=billingStart]').fill('2026-12');
  await page.locator('[name=months]').fill('2');
  assert.equal(await page.locator('form output').innerText(),'Dec 2026 – Jan 2027 · Total ₱200.04');
  let prior;
  for(const [label,expected] of [['invoice','₱50.01'],['acknowledgment','ACK-2027-000009'],['ledger','REF-TEST']]){
   const [copy]=await Promise.all([page.waitForEvent('popup'),prior?.waitForEvent('close',{timeout:5000}),
    page.getByText('Print '+label+' / PDF').click()]);
   await copy.waitForFunction(()=>document.body.dataset.calls==='1',null,{timeout:5000});
   if(prior)assert.ok(prior.isClosed());
   prior=copy;
   assert.ok(await copy.locator('article img').evaluate(img=>img.complete&&img.naturalWidth>0));
   for(const width of [320,430,768]){
    await copy.setViewportSize({width,height:800});
    assert.ok(await copy.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   }
   await copy.setViewportSize({width:430,height:932});
   await copy.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
   await copy.getByText('Print / Save PDF').click();
   await copy.emulateMedia({media:'print'});
   assert.equal(await copy.locator('nav').isVisible(),false);
   assert.equal(await copy.locator('body').getAttribute('data-calls'),'2');
   const text=await copy.locator('article').innerText();
   assert.ok(text.includes('Test <School>')&&text.includes(expected)&&text.includes('not an official tax receipt'));
   assert.ok(text.includes('INV-2026-000081')&&text.includes('Dec 2026 – Jan 2027'));
   assert.ok(text.includes('PHT'));
   assert.match(text,/Outstanding\s*₱90\.01/);
   assert.doesNotMatch(text,/INV-TEST|PAY-TEST/);
   if(label==='invoice')assert.ok(text.includes('Partially paid')&&!text.includes('REF-TEST'));
   else assert.ok(text.includes('ACK-2027-000009')&&text.includes('REF-TEST')&&text.includes('₱10.01'));
   if(label==='ledger')assert.deepEqual(await copy.locator('tbody td:last-child').allInnerTexts(),['₱100.02','₱90.01']);
   assert.equal(await copy.locator('input,form,script,school').count(),0);
   assert.ok(await copy.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await Promise.all([prior.waitForEvent('close',{timeout:5000}),page.locator('dialog').getByText('Close',{exact:true}).click()]);
  await page.waitForFunction(()=>!document.querySelector('dialog'));
  assert.ok(prior.isClosed());
  await page.evaluate(()=>{
   const request=window.fetch;
   window.fetch=async path=>{
    if(path.startsWith('/assets/'))throw new TypeError('Network interrupted');
    const data=await (await request(path)).json();
    data.invoices[0].billing_start=null;
    return new Response(JSON.stringify(data));
   };
   window.open=()=>null;window.print=()=>{document.body.dataset.printed='true';};
  });
  await page.getByText('Billing & Subscriptions').click();
  await page.getByText('Print ledger / PDF').click();
  await page.waitForFunction(()=>document.body.dataset.printed==='true',null,{timeout:5000});
  await page.emulateMedia({media:'print'});
  assert.ok(await page.locator('.ag-print').isVisible());
  assert.equal(await page.locator('dialog').isVisible(),false);
  assert.match(await page.locator('.ag-print').innerText(),/2 months · Dates not recorded/);
  assert.equal(await page.locator('.bd-brand').innerText(),'Attendigo');
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
  assert.equal(await page.locator('.ag-print').count(),0);
 }finally{await page.close();}
}

async function checkWelcome(browser) {
 const read=name=>fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const html=read('portal-login.html');
  const root=html.slice(html.indexOf('<div class="attendigo-cinema"'),html.indexOf('<main class="login-shell">'));
  await page.route('**/*',route=>route.abort());
  await page.setContent('<body class="login-page attendigo-cinema-ready">'+root+
    '<main class="login-shell"><div class="login-panel"><input></div></main></body>');
  await page.addStyleTag({content:read('attendigo-cinematic.css')});
  // The still must render before any media script runs, even without a network.
  for(const [width,height] of [[390,844],[1908,854]]){
   await page.setViewportSize({width,height});
   const size=await page.locator('#attendigoCinema').evaluate(async node=>{
    const style=getComputedStyle(node);
    const poster=new Image();
    poster.src=style.backgroundImage.slice(5,-2);
    await poster.decode();
    return [poster.naturalWidth,poster.naturalHeight,style.backgroundSize];
   });
   assert.deepEqual(size,width<height?[288,512,'cover']:[512,288,'cover']);
  }
  await page.addScriptTag({content:read('attendigo-cinematic.js')});
  await page.locator('#attendigoCinemaOpen').click({timeout:5000});
  assert.ok(await page.locator('.login-panel input').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#attendigoCinemaOpen').isVisible());
 }finally{await page.close();}
}
(async()=>{
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch({headless:true});
  try{
   await checkBillingPrint(browser);
   await checkWelcome(browser);
   const page=await browser.newPage();
   for(const role of roles)for(const theme of ['light','dark'])for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:720});
    await page.emulateMedia({reducedMotion:'reduce',media:'screen'});
    const principal=role==='PRINCIPAL';
    const heading=principal?'metric-label':'student-profile-item';
    const card=principal?'metric-card':'student-card';
    await page.setContent('<!doctype html><html data-theme="'+theme+'"><body class="'+(principal?'':'portal-page')+'"><main id="main"><div class="'+card+'" style="width:100%;box-sizing:border-box"><div class="'+heading+'">Examplelonguninterruptedlabelthatmustwrapwithoutoverflow</div><button class="primary-button">Open details</button></div></main></body></html>');
    await page.addStyleTag({content:css});
    const result=await page.evaluate(({card,heading})=>{
      const el=document.querySelector('.'+card),label=document.querySelector('.'+heading),button=document.querySelector('button');
      const styles=getComputedStyle(button);
      return {radius:getComputedStyle(el).borderTopLeftRadius,overflow:document.documentElement.scrollWidth>innerWidth,transition:styles.transitionDuration,focus:getComputedStyle(document.documentElement).getPropertyValue('--ax-focus').trim(),label:getComputedStyle(label).overflowWrap};
    },{card,heading});
    assert.equal(result.radius,'14px',role);
    assert.equal(result.transition,'0s',role);
    assert.equal(result.focus,theme==='dark'?'#a6cfff':'#245f9d',role);
    if(principal){assert.equal(result.label,'anywhere');assert.equal(result.overflow,false);}
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('button').evaluate(el=>getComputedStyle(el).outlineWidth),'2px');
    await page.emulateMedia({media:'print'});
    assert.notEqual(await page.locator('.'+card).evaluate(el=>getComputedStyle(el).borderTopLeftRadius),'14px');
   }
   console.log(engine.name()+' shared UI token, focus, theme, reduced-motion and print isolation matrix passed');
  }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
