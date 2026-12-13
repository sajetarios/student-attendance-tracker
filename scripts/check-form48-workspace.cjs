'use strict';
// Shipped Form 48 markup and styles, rendered in Chromium and WebKit. Synthetic personnel only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,webkit}=require('playwright');
const publicDir=path.resolve(__dirname,'../public');
const html=fs.readFileSync(path.join(publicDir,'portal.html'),'utf8');
const section=html.slice(html.indexOf('<section id="form48ReportsView"'),html.indexOf('<section id="teachersView"')).replace('class="view-panel" hidden','class="view-panel"');
const cssLinks=[...html.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]).filter(s=>/rel=["']stylesheet["']/i.test(s)).map(s=>s.match(/href=["']([^"']+)["']/i)?.[1]).filter(s=>s&&s.startsWith('/')&&!s.startsWith('//'));
const styles=cssLinks.map(href=>path.join(publicDir,href.split('?')[0])).filter(p=>fs.existsSync(p)).map(p=>fs.readFileSync(p,'utf8').replace(/@import\s+[^;]+;/g,''));
const out=path.resolve('test-artifacts/form48-workspace');
fs.mkdirSync(out,{recursive:true});
const roster=Array.from({length:6},(_,i)=>({userId:'staff-'+i,displayName:'Sample employee '+(i+1),role:i===0?'SCHOOL_ADMIN':'TEACHER'}));
async function run(engine,name){
 const browser=await engine.launch();
 try{
  for(const [label,width,height,sidebar] of [['desktop',1440,900,252],['tablet-landscape',1180,820,252],['tablet-portrait',820,1180,230],['phone',390,844,0]]){
   for(const theme of ['light','dark']){
    const page=await browser.newPage({viewport:{width,height},hasTouch:label!=='desktop',isMobile:label!=='desktop'});
    try{
     await page.route('**/*',route=>route.abort());
     await page.setContent('<!doctype html><html data-ui-theme="'+theme+'" data-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="portal-page"><main style="margin-left:'+sidebar+'px;width:calc(100% - '+sidebar+'px);box-sizing:border-box;padding:12px;min-width:0">'+section+'</main><input type="hidden" id="form48ApprovedBy"><input type="hidden" id="form48ApprovedPosition"></body></html>');
     for(const content of styles)await page.addStyleTag({content});
     await page.evaluate(staff=>{
      window.attendigoStaffIdentity=Promise.resolve({role:'SCHOOL_ADMIN'});
      window.attendigoForm48Staff=staff;
      window.fetch=async url=>({ok:true,json:async()=>{
       const address=String(url);
       if(address.includes('/leaves'))return {leaves:[]};
       if(address.includes('/analysis?'))return {summary:{hasUnreviewed:false,configured:true,tardyMinutes:0}};
       if(address.includes('/form48?'))return {displayName:'Sample employee'};
       return {defaults:{revision:1,verifiedBy:'Example',verifiedPosition:'Officer'}};
      }});
      window.attendigoForm48RenderCopy=(data,analysis,copy)=>'<div class="form48-copy"><span class="form48-copy-type">'+copy+'</span><strong class="form48-employee">Sample employee</strong></div>';
      document.getElementById('form48Month').value='2026-12';
      document.getElementById('form48ReportSettings').hidden=false;
      document.getElementById('smartHoursWorkdaysLabel').hidden=false;
      document.querySelectorAll('#form48ReportCard input[type=time]').forEach((x,i)=>x.value=['07:00','11:30','13:00','16:30'][i%4]);
      document.querySelectorAll('#form48ReportCard input[type=date]').forEach(x=>x.value='2026-12-02');
     },roster);
     await page.addScriptTag({path:path.join(publicDir,'form48-bulk-ui.js')});
     await page.locator('#form48WorkspaceNav').waitFor({state:'visible'});
     for(const tab of ['reports','review','leave','config']){
      await page.locator('#form48WorkspaceNav button[data-form48-tab="'+tab+'"]').click();
      if(tab==='leave'){
       assert.equal(await page.locator('#form48BatchEntry').isVisible(),false,'Leave form must initially be collapsed');
       await page.locator('#form48LeaveEntryToggle').click();
      }
      if(tab==='review')await page.evaluate(()=>{document.getElementById('form48GateIntelligence').open=true;});
      if(tab==='config'){
       assert.equal(await page.locator('#smartAttendanceHours').isVisible(),true);
       assert.equal(await page.locator('#form48FilterForm').isVisible(),false);
       assert.equal(await page.locator('#form48SchoolSignatories').isVisible(),false);
       await page.locator('#form48SettingsNav button[data-form48-setting="employee"]').click();
       assert.equal(await page.locator('#form48FilterForm').isVisible(),true);
       assert.equal(await page.locator('#smartAttendanceHours').isVisible(),false);
       assert.equal(await page.locator('#form48Month').isVisible(),false);
       assert.equal(await page.locator('#form48SaveSchoolDefaults').isVisible(),false);
       await page.locator('#form48SettingsNav button[data-form48-setting="verifier"]').click();
       assert.equal(await page.locator('#form48SchoolSignatories').isVisible(),true);
       assert.equal(await page.locator('#form48FilterForm').isVisible(),false);
       await page.locator('#form48SettingsNav button[data-form48-setting="school"]').click();
      }
      const result=await page.evaluate(()=>{
       const root=document.getElementById('form48ReportCard'),r=root.getBoundingClientRect();
       const shown=x=>x.getClientRects().length&&getComputedStyle(x).visibility!=='hidden'&&x.getBoundingClientRect().width>0&&x.getBoundingClientRect().height>0;
       const controls=[...root.querySelectorAll('input:not([type=checkbox],[type=radio],[type=hidden]),select,button')].filter(shown);
       const issues=[];
       for(const x of controls){
        const a=x.getBoundingClientRect(),p=x.closest('label')||x.parentElement,b=p.getBoundingClientRect(),n=x.id||x.textContent||x.getAttribute('type');
        if(a.left<r.left-1||a.right>r.right+1||a.left<b.left-1||a.right>b.right+1)issues.push('Outside parent: '+n);
        if(x.matches('input[type=date],input[type=time],input[type=month]')&&(a.height<43||parseFloat(getComputedStyle(x).fontSize)<16))issues.push('Native field size: '+n);
       }
       for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
        const a=controls[i].getBoundingClientRect(),b=controls[j].getBoundingClientRect();
        if(a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1)issues.push('Overlap: '+(controls[i].id||controls[i].textContent)+' / '+(controls[j].id||controls[j].textContent));
       }
       if(document.documentElement.scrollWidth>innerWidth+2)issues.push('Page horizontal overflow');
       return {issues,controls:controls.length,rootWidth:r.width,viewport:innerWidth};
      });
      const key=name+'-'+label+'-'+theme+'-'+tab;
      fs.writeFileSync(path.join(out,key+'.json'),JSON.stringify(result,null,2));
      if(theme==='light'||result.issues.length)await page.locator('#form48ReportCard').screenshot({path:path.join(out,key+'.png'),animations:'disabled',timeout:10000});
      assert.deepEqual(result.issues,[],key+' '+JSON.stringify(result));
      assert.ok(result.controls>0,key+' has visible controls');
      if(tab==='reports'&&label==='desktop'&&theme==='light'){
       await page.locator('#form48BatchSelectVisible').click();
       await page.locator('#form48BatchPrint').click();
       await page.locator('#form48BatchPrintPrepared').waitFor({state:'visible'});
       await page.waitForFunction(()=>document.querySelectorAll('#form48PrintArea .form48-batch-sheet').length===6&&!document.getElementById('form48BatchPrintPrepared').disabled);
       assert.equal(await page.locator('#form48PrintArea .form48-batch-sheet:visible').count(),1,'Only one employee is shown in screen preview');
       await page.locator('#form48PreviewNext').click();
       assert.match(await page.locator('#form48PreviewPosition').textContent(),/^2 \/ 6/);
       await page.emulateMedia({media:'print'});
       assert.equal(await page.locator('#form48PrintArea .form48-batch-sheet').count(),6,'All employee sheets remain in print DOM');
       assert.equal(await page.locator('#form48PrintArea .form48-copy').count(),12,'Both copies remain for every employee');
       await page.emulateMedia({media:'screen'});
       await page.locator('#form48BatchClear').click();
       assert.equal(await page.locator('#form48BatchPrintPrepared').isDisabled(),true,'Stale batch cannot be printed');
      }
      console.log(key+' passed');
     }
    }finally{await page.close();}
   }
  }
 }finally{await browser.close();}
 console.log(name+' Form 48: 32 responsive tab/theme/viewport scenarios passed.');
}
(async()=>{await run(chromium,'chromium');await run(webkit,'webkit');})().catch(error=>{console.error(error);process.exitCode=1;});
