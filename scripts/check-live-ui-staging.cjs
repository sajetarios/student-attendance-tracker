'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium,webkit}=require('playwright');
const origin='https://attendigo-staging.onrender.com';
const worker=fs.readFileSync('public/sw.js','utf8');
const cache=worker.match(/const CACHE = "([^"]+)"/)[1];
const version=fs.readFileSync('public/portal-login.html','utf8').match(/href="(\/attendigo-experience\.css\?v=\d+)"/)[1];
async function waitCandidate(){
 let lastDetail='no response';
 for(let i=0;i<50;i++){
  try{
   const res=await fetch(origin+'/sw.js?release='+encodeURIComponent(cache),{cache:'no-store',signal:AbortSignal.timeout(15000)});
   const text=await res.text();
   const seen=(text.match(/const CACHE = "([^"]+)"/)||[])[1]||'none';
   lastDetail='HTTP '+res.status+' observedCache='+seen;
   if(res.ok&&text===worker)return;
   if(res.ok&&seen===cache)lastDetail+=' (worker content differs from the candidate)';
  }catch(e){lastDetail=String(e?.message||e);}
  await new Promise(resolve=>setTimeout(resolve,6000));
 }
 throw new Error('Exact candidate service worker ('+cache+') not available on staging; last='+lastDetail);
}
(async()=>{
 await waitCandidate();
 const css=await fetch(origin+version,{cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.equal(css.status,200);
 assert.ok((await css.text()).includes('--ax-card-radius'));
 const reach=await fetch(origin+'/api/offline/reachability',{cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.equal(reach.status,200,'staging /api/offline/reachability must return 200');
 const reachJson=await reach.json();
 assert.equal(reachJson.ok,true);
 assert.equal(reachJson.dbAvailable,true);
 console.log('staging reachability ok=true dbAvailable=true offlineSigningConfigured='+String(reachJson.offlineSigningConfigured));
 assert.equal(reachJson.offlineSigningConfigured,true,'Staging ATTENDIGO_OFFLINE_SIGNING_KEY must be configured with a valid base64 PKCS#8 DER EC prime256v1 private key');
 const obCss=await fetch(origin+'/attendigo-form-overlap-guard.css?v=2',{cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.equal(obCss.status,200);
 assert.ok((await obCss.text()).includes('OB completion: isolate the native iOS date picker'),'staging must include reconciled production commit de9de13e');
 const shell=await fetch(origin+'/offline-dashboard.html',{cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.equal(shell.status,200);
 assert.ok((await shell.text()).includes('attendigo-public-shell'));
 for(const [method,endpoint] of [
  ['GET','/api/auth/offline-context'],
  ['POST','/api/auth/offline-lease'],
  ['GET','/api/offline/snapshot'],
  ['POST','/api/class-qr/offline-grant'],
  ['POST','/api/class-qr/offline-check-in']
 ]){
  const r=await fetch(origin+endpoint,{method,cache:'no-store',headers:method==='POST'?{'Content-Type':'application/json'}:{},body:method==='POST'?'{}':undefined,signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,401,'unauthenticated '+method+' '+endpoint+' must return 401');
 }
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch({headless:true});
  try{
   for(const width of [320,390,768,1440]){
    const context=await browser.newContext({viewport:{width,height:width===1440?900:720}});
    try{
     const page=await context.newPage();
     await page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:90000});
     await page.waitForURL(url=>url.origin===origin&&url.pathname==='/portal-login.html',{timeout:30000});
     const openCinema=page.locator('#attendigoCinemaOpen');
     if(await openCinema.count()&&await openCinema.isVisible()){await openCinema.click();}
     await page.locator('#loginForm').waitFor({state:'visible'});
     assert.equal(await page.locator('link[href="'+version+'"]').count(),1);
     for(const selector of ['#schoolCode','#username','#password','#signInButton','#studentMode','#schoolMode'])assert.ok(await page.locator(selector).isVisible(),selector+' '+width);
     await page.locator('#studentMode').click();
     assert.equal(await page.locator('#studentMode').getAttribute('aria-pressed'),'true');
     await page.locator('#schoolMode').click();
     assert.equal(await page.locator('#schoolMode').getAttribute('aria-pressed'),'true');
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'horizontal overflow '+width);
     assert.equal((await context.request.get(origin+'/api/auth/me')).status(),401);
     assert.equal((await context.request.get(origin+'/api/offline/snapshot')).status(),401);
     console.log(engine.name()+' staging public login, offline shell and session boundary '+width+'px passed');
    }finally{await context.close();}
   }
  }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
