'use strict';
// Browser-level layout regression on representative, synthetic portal markup.
// No user accounts, personal records, backend requests or production credentials.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium,webkit}=require('playwright');
const dir=path.join(__dirname,'..','public');
const read=name=>fs.readFileSync(path.join(dir,name),'utf8');
function styles(name){
 const head=read(name).split('</head>')[0];
 return [...head.matchAll(/<link\b[^>]*href="\/([^"?]+\.css)(?:\?[^"]*)?"[^>]*>|<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
  .map(m=>m[1]?read(m[1]):m[2]);
}
const metric='<div class="admin-command-metric"><span class="admin-metric-icon" aria-hidden="true">🎓</span><span>Active student records</span><strong>28</strong><small>Current authorized school roster</small></div>';
const action='<details class="student-actions-dropdown"><summary>Actions</summary><div class="student-row-actions"><button class="outline-button">Learner &amp; family details</button><button class="outline-button">View QR</button></div></details>';
const roster='<section id="studentsView"><div id="studentRosterPanel"><div class="table-scroll"><table id="studentRosterTable" class="roster-mobile-compact"><thead><tr><th>Select</th><th>Photo</th><th>Full name</th><th>Student ID</th><th>Actions</th></tr></thead><tbody><tr data-student-enrollment="fixture"><td data-label="Select"><input type="checkbox" aria-label="Select learner"></td><td data-label="Photo"><span class="student-initials-avatar">AB</span></td><td data-label="Full name"><span class="student-roster-name-block"><strong>Long Compound Surname</strong><span>Sample Learner Name</span></span><div class="roster-mobile-summary"><span class="roster-mobile-class">Grade 10 · A long section name</span><span class="roster-mobile-status">Active</span><details class="roster-mobile-details"><summary>Details</summary><dl><dt>Student ID</dt><dd>26-00001</dd><dt>Special program</dt><dd>Special Program in Journalism</dd></dl></details></div></td><td data-label="Student ID">26-00001</td><td data-label="Actions">'+action+'</td></tr></tbody></table></div></div></section>';
const form='<section class="surface-card"><div class="section-toolbar"><div><h3>Attendance review</h3><p>Review attendance for the selected date.</p></div><button class="primary-button">Apply changes to attendance</button></div><form class="form-grid"><div class="field-group"><label for="day">Attendance date</label><input id="day" type="date"></div><div class="field-group"><label for="choice">Department</label><select id="choice"><option>A long department name</option></select></div><div class="form-actions"><button type="button" class="primary-button">Save attendance changes</button><button type="button" class="outline-button">Cancel and return</button></div></form></section>';
async function box(page,selector){const b=await page.locator(selector).first().boundingBox();assert.ok(b,selector+' is visible');return b;}
function overlap(a,b){return a.x<b.x+b.width-.5&&b.x<a.x+a.width-.5&&a.y<b.y+b.height-.5&&b.y<a.y+a.height-.5;}
async function contained(page,child,parent){const a=await box(page,child),b=await box(page,parent);assert.ok(a.x>=b.x-1&&a.x+a.width<=b.x+b.width+1,child+' exceeds '+parent);}
async function setup(page,name,body,attrs='',classes='portal-page'){
 await page.setContent('<!doctype html><html '+attrs+'><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="'+classes+'"><main class="content-wrap" style="width:100%;max-width:100%;margin:0;box-sizing:border-box;padding:12px">'+body+'</main></body></html>');
 for(const css of styles(name)) await page.addStyleTag({content:css});
}
async function checkPrincipalAuthenticator(page,nav,toggle,mobile){
 const link=nav.getByRole('link',{name:'Two-step sign-in'});
 const panel=page.getByRole('region',{name:'Two-step verification'});
 const filters=page.locator('.controls');
 await page.evaluate(template=>{
  window.fetch=async url=>{
   if(url==='/account-authenticator.html')return new Response(template);
   if(url==='/api/auth/me')return Response.json({user:{role:'PRINCIPAL'}});
   if(url==='/api/auth/school/mfa')return Response.json({available:true,enrolled:false});
   throw new Error('Unexpected request: '+url);
  };
 },read('account-authenticator.html'));
 await page.addScriptTag({content:read('account-authenticator.js')});
 await link.click();
 await panel.getByLabel('Current password',{exact:true}).first().waitFor({state:'visible'});
 assert.equal(await nav.isVisible(),!mobile,'Two-step sign-in must keep desktop navigation visible');
 assert.equal(await filters.isVisible(),false,'Two-step sign-in must hide the dashboard');
 await panel.getByRole('button',{name:'Close settings'}).click();
 assert.equal(await panel.count(),0,'Close settings must remove the authenticator');
 assert.equal(await nav.isVisible(),!mobile,'Closing Two-step sign-in must leave the navigation usable');
 const returnFocus=mobile?toggle:link;
 assert.ok(await returnFocus.evaluate(el=>el===document.activeElement),'Focus returns to a visible menu control');
 assert.ok(await filters.isVisible(),'Closing Two-step sign-in must bring the dashboard back');
 assert.equal(await page.locator('#departmentFilter').inputValue(),'long');
 if(mobile)await toggle.press('Enter');
 await nav.waitFor({state:'visible'});
}
async function checkPrincipalHeaderGeometry(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  const source=read('principal.html');
  const start=source.indexOf('<section class="controls" aria-label="Leadership report filters">');
  const controlsEnd=source.indexOf('</section>',start);
  const navStart=source.indexOf('<details class="principal-sidebar"');
  const navEnd=source.indexOf('</details>',navStart)+10;
  const contentOpen=source.indexOf('<div class="principal-content"');
  const helpStart=source.indexOf('<section id="assistantPanel"');
  const helpEnd=source.indexOf('</section>',helpStart);
  const helpPosition=source.indexOf('<div data-help-dock></div>');
  assert.ok(navStart>=0&&navStart<navEnd&&navEnd<contentOpen&&contentOpen<start&&controlsEnd>start,
   'Actual Principal sidebar and report filters');
  assert.ok(helpStart>controlsEnd&&helpPosition>helpStart&&helpPosition<helpEnd,
   'The Help dock belongs inside the Principal Help & Support panel');
  assert.equal((source.match(/data-help-dock/g)||[]).length,1);
  const markup=source.slice(navStart,navEnd)+'<div class="principal-content" id="principalContent">'+source.slice(start,controlsEnd+10)+'</div>';
  for(const theme of ['light','dark']){
   for(const width of [320,390,768,820,1024,1194,1366,1440]){
    const touch=width<=1366;
    const page=await browser.newPage({viewport:{width,height:900},hasTouch:touch,isMobile:touch});
    try{
     await page.setContent('<!doctype html><html data-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="shell"><main id="main">'+markup+'</main></div></body></html>');
     await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles('principal.html').map(css=>css.replace(/@import\s+[^;]+;/g,'')));
     await page.evaluate(mobile=>{
      document.querySelector('#reportDate').value='2026-11-24';
      const dept=document.querySelector('#departmentFilter');
      dept.add(new Option('Special Program in Journalism and a very long department name','long'));
      dept.value='long';
      document.querySelector('#principalSidebar').open=!mobile;
     },width<=860);
     const toggle=page.locator('#principalMenuToggle');
     const nav=page.getByRole('navigation',{name:'Principal navigation'});
     if(width<=860){
      assert.ok(await toggle.isVisible(),'Principal menu control at '+width);
      assert.ok(!(await nav.isVisible()),'Menu should collapse at '+width);
      await toggle.press('Enter');
     }else assert.ok(!(await toggle.isVisible()),'Desktop rail is always available');
     await nav.waitFor({state:'visible'});
     assert.deepEqual(await nav.locator('.principal-nav-group-label').allTextContents(),
      ['Daily work','People & departments','School operations','My account','Help & reference']);
     assert.equal(await nav.getByRole('button').count(),15);
     assert.ok(await nav.getByRole('group',{name:'Daily work'}).getByRole('button',{name:'School memoranda'}).isVisible());
     assert.equal(await nav.getByRole('link',{name:'Two-step sign-in'}).getAttribute('href'),'/account-authenticator.html');
     await nav.getByRole('button',{name:'Report definitions'}).scrollIntoViewIfNeeded();
     const result=await page.evaluate(()=>{
      const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      const fields=[...document.querySelectorAll('.controls input,.controls select')]
       .map(e=>({id:e.id,control:rect(e),label:rect(e.closest('label'))}));
      const get=sel=>rect(document.querySelector(sel));
      const items=[...document.querySelectorAll('.principal-nav-item')].map(rect);
      const navigation=document.querySelector('.principal-navigation');
      return {fields,items,refresh:get('#refreshDashboard'),filters:get('.controls'),content:get('.principal-content'),
       sidebar:get('.principal-sidebar'),navigation:rect(navigation),navFits:navigation.scrollWidth<=navigation.clientWidth+1,
       overflow:document.documentElement.scrollWidth>innerWidth+1};
     });
     const detail=engineName+' '+theme+' '+width+'px '+JSON.stringify(result);
     const inside=(a,b)=>a.x>=b.x-1&&a.x+a.width<=b.x+b.width+1&&a.y>=b.y-1&&a.y+a.height<=b.y+b.height+1;
     for(const x of result.fields){
      assert.ok(x.control.height>=43&&x.control.width>0,detail);
      assert.ok(inside(x.control,x.label),x.id+' outside label '+detail);
     }
     const controls=result.fields.map(x=>x.control).concat(result.refresh);
     for(const a of controls)assert.ok(inside(a,result.filters),detail);
     for(const item of result.items)assert.ok(item.x>=result.navigation.x&&item.x+item.width<=result.navigation.x+result.navigation.width&&item.height>=43,detail);
     for(const list of [controls,result.items]){
      for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)assert.ok(!overlap(list[i],list[j]),detail);
     }
     if(width>=861){
      assert.ok(result.content.x>=result.sidebar.x+result.sidebar.width,detail);
      assert.ok(result.content.y>=result.sidebar.y-1,detail);
     }
     assert.ok(result.navFits,detail);
     assert.ok(!result.overflow,detail);
     if(theme==='light'&&(width===390||width===1440))await checkPrincipalAuthenticator(page,nav,toggle,width<=860);
    }finally{await page.close();}
   }
  }
  console.log(engineName+' actual principal report filter and navigation: 16 geometry checks passed');
 }finally{await browser.close();}
}
async function checkMemoLauncher(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  const page=await browser.newPage();
  const source=read('school-memo-banner.js');
  const fragment=source.slice(source.indexOf(' function currentList('),source.indexOf(' function setStatus('));
  for(const [name,role] of [['principal.html','PRINCIPAL'],['portal.html','TEACHER'],['student-portal.html','STUDENT'],['parent-portal.html','PARENT']]){
   for(const theme of ['light','dark']){
    for(const width of [320,390,768,1280]){
     await page.setViewportSize({width,height:844});
     await page.setContent('<!doctype html><html data-theme="'+theme+'" data-ui-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="'+(name==='portal.html'?'portal-page':'')+'"><main style="width:100%;min-width:0;max-width:100%;box-sizing:border-box;padding:12px"><aside class="attendigo-memo-banner"></aside></main></body></html>');
     await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles(name).map(css=>css.replace(/@import\s+[^;]+;/g,'')));
     await page.evaluate(({fragment,role})=>{
      const state={role,open:false,memos:[{acknowledgedAt:null}]};
      const strip=document.querySelector('aside');
      const make=(tag,cls,value)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(value!==undefined)el.textContent=String(value);return el;};
      const render=new Function('state','strip','make','document','open','close',fragment+'\nbanner();');
      window.memoOpened=false;
      render(state,strip,make,document,()=>{window.memoOpened=true},()=>{});
     },{fragment,role});
     const geometry=await page.evaluate(()=>{
      const rect=sel=>{const r=document.querySelector(sel).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      return {card:rect('.attendigo-memo-launcher'),icon:rect('.attendigo-memo-icon'),copy:rect('.attendigo-memo-copy'),arrow:rect('.attendigo-memo-launcher-arrow'),parent:rect('main'),count:document.querySelectorAll('aside button').length,display:getComputedStyle(document.querySelector('.attendigo-memo-launcher')).display};
     });
     const detail=engineName+' '+name+' '+theme+' '+width+' '+JSON.stringify(geometry);
     assert.equal(geometry.count,1,detail);
     assert.equal(geometry.display,'grid',detail);
     assert.ok(geometry.card.height>=44,detail);
     for(const a of [geometry.icon,geometry.copy,geometry.arrow]){
      const b=geometry.card;
      assert.ok(a.width>0&&a.height>0&&a.x>=b.x-1&&a.x+a.width<=b.x+b.width+1&&a.y>=b.y-1&&a.y+a.height<=b.y+b.height+1,detail);
     }
     for(const [a,b] of [[geometry.icon,geometry.copy],[geometry.copy,geometry.arrow],[geometry.icon,geometry.arrow]])assert.ok(!overlap(a,b),detail);
     assert.ok(geometry.card.x>=geometry.parent.x-1&&geometry.card.x+geometry.card.width<=geometry.parent.x+geometry.parent.width+1,detail);
     await page.locator('.attendigo-memo-launcher').click();
     assert.equal(await page.evaluate(()=>window.memoOpened),true,detail);
    }
   }
  }
  console.log(engineName+' shared memo launcher: 32 role/theme/viewport checks passed');
 }finally{await browser.close();}
}
async function checkMemoGeometry(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  for(const theme of ['light','dark']){
   for(const width of [320,390,768,820,1024,1194,1366]){
    const touch=width<=1194;
    const page=await browser.newPage({viewport:{width,height:900},hasTouch:touch,isMobile:touch});
    try{
     const source=read('principal.html'),start=source.indexOf('<section id="principalMemoPublishPanel"'),end=source.indexOf('</section>',start);
     assert.ok(start>=0&&end>start,'actual publisher fixture found');
     const publisher=source.slice(start,end+10).replace('class="surface principal-memo-publish" hidden','class="surface principal-memo-publish attendigo-memo-embedded-publisher"');
     await page.setContent('<!doctype html><html data-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="shell"><main style="width:100%;min-width:0"><section id="attendigoSchoolMemoPanel" class="attendigo-memo-workspace attendigo-memo-management"><div class="attendigo-memo-toolbar"><div class="attendigo-memo-counters"><span class="attendigo-memo-counter">Published</span></div><div class="attendigo-memo-manager-actions"><button class="attendigo-memo-create">Hide publication form</button><button class="attendigo-memo-refresh">Refresh</button></div></div><div class="attendigo-memo-composer">'+publisher+'</div></section></main></div></body></html>');
     // WebKit can reject addStyleTag when a stylesheet's remote font import fails.
     // Load the same local CSS in order without waiting on third-party font requests.
     await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles('principal.html').map(css=>css.replace(/@import\s+[^;]+;/g,'')));
     assert.equal(await page.locator('#principalMemoForm').evaluate(e=>getComputedStyle(e).display),'grid');
     // Run the production field synchronizer against the actual form, rather than
     // forcing all mutually exclusive controls to appear simultaneously.
     const dashboard=read('principal-dashboard.js');
     const picker=dashboard.slice(dashboard.indexOf(' const essentialPickers=new WeakMap();'),dashboard.indexOf(' function appendCorrectionAction(actions,memo){'));
     const sync=picker+dashboard.slice(dashboard.indexOf(' let personnelOptions;'),dashboard.indexOf(' async function publishPrincipalMemo(){'));
     await page.evaluate(code=>{
      const form=document.getElementById('principalMemoForm');
      const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=String(text);return el;};
      const mockFetch=async()=>({ok:true,json:async()=>({personnel:[{id:'staff-a',name:'Administrator'},{id:'staff-b',name:'Gate Keeper'},{id:'staff-c',name:'Teacher'}]})});
      const apply=new Function('$','make','fetch','status','errorText',code+';return syncPrincipalMemoOptions;')(id=>document.getElementById(id),make,mockFetch,()=>{},e=>String(e));
      for(const name of ['category','scope','duration'])form.elements.namedItem(name).addEventListener('change',apply);
      return apply();
     },sync);
     const timeFields=['dismissalTime','dtrAmIn','dtrAmOut','dtrPmIn','dtrPmOut'];
     for(const [kind,expected] of Object.entries({
      GENERAL:[],SCHOOL_ADVISORY:[],SCHEDULE_NOTICE:['effectiveDate','endDate'],
      CLASS_SUSPENSION:['effectiveDate'],
      SHORTENED_PERIODS:['effectiveDate','endDate','originalMinutes','adjustedMinutes'],
      EARLY_DISMISSAL:['effectiveDate','endDate','dismissalTime'],
      TEMPORARY_DTR:['effectiveDate','endDate',...timeFields.slice(1)]
     })){
      await page.locator('select[name=category]').selectOption(kind);
      for(const name of ['effectiveDate','endDate','originalMinutes','adjustedMinutes',...timeFields]){
       const field=page.locator('input[name='+name+']');
       assert.equal(await field.isVisible(),expected.includes(name),kind+' '+name+' visibility');
       assert.equal(await field.isEnabled(),expected.includes(name),kind+' '+name+' enabled');
       if(expected.includes(name)&&['effectiveDate','endDate'].includes(name))await field.fill('2026-11-24');
       if(expected.includes(name)&&timeFields.includes(name))await field.fill('08:00');
      }
      assert.equal(await page.locator('input[name=document]').evaluate(e=>e.required),false);
     const geometry=await page.evaluate(()=>{
      const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      const form=document.getElementById('principalMemoForm');
      const fields=[...form.querySelectorAll('input:not([type=checkbox]),select,textarea')].filter(e=>e.getClientRects().length>0).map(e=>({name:e.name,control:rect(e),label:rect(e.closest('label'))}));
      return {fields,form:rect(form),panel:rect(document.getElementById('attendigoSchoolMemoPanel')),touch:matchMedia('(pointer:coarse)').matches};
     });
     for(const f of geometry.fields){
      const a=f.control,b=f.label;
      assert.ok(a.width>0&&a.height>=43,f.name+' visible touch target');
      assert.ok(a.x>=b.x-1&&a.x+a.width<=b.x+b.width+1,f.name+' exceeds label at '+width);
      assert.ok(a.x>=geometry.form.x-1&&a.x+a.width<=geometry.form.x+geometry.form.width+1,f.name+' exceeds form at '+width);
     }
     for(let i=0;i<geometry.fields.length;i++)for(let j=i+1;j<geometry.fields.length;j++){
      const a=geometry.fields[i],b=geometry.fields[j];
      assert.ok(!overlap(a.control,b.control),a.name+' overlaps '+b.name+' at '+width);
     }
     const dates=geometry.fields.filter(f=>['effectiveDate','endDate'].includes(f.name));
     if(dates.length===2&&(geometry.touch||width<=800))assert.ok(dates[1].control.y>=dates[0].control.y+dates[0].control.height+8,'native dates must stack');
     }
     await page.locator('select[name=category]').selectOption('GENERAL');
     for(const name of ['effectiveDate','endDate',...timeFields])assert.equal(await page.locator('input[name='+name+']').inputValue(),'');
     await page.locator('select[name=category]').selectOption('CLASS_SUSPENSION');
     await page.locator('select[name=scope]').selectOption('COMBINED');
     const pickerTrigger=page.locator('.essential-picker-trigger');
     await pickerTrigger.click();
     await page.locator('.essential-picker-option').filter({hasText:'Administrator'}).locator('input').check();
     await page.locator('.essential-picker-option').filter({hasText:'Gate Keeper'}).locator('input').check();
     const savedPersonnel=()=>page.locator('#principalMemoForm').evaluate(form=>new FormData(form).getAll('essential'));
     assert.deepEqual(await savedPersonnel(),[],'Unconfirmed selections must not be submitted');
     await page.getByRole('button',{name:'Confirm selection',exact:true}).click();
     assert.deepEqual(await savedPersonnel(),['staff-a','staff-b'],'Both exemptions must serialize');
     await pickerTrigger.click();
     await page.getByRole('searchbox',{name:'Search essential personnel'}).fill('Teacher');
     await page.locator('.essential-picker-option input').check();
     await page.getByRole('button',{name:'Cancel',exact:true}).click();
     assert.deepEqual(await savedPersonnel(),['staff-a','staff-b'],'Cancel must retain confirmed exemptions');
     await pickerTrigger.click();
     await page.getByRole('button',{name:'Clear all',exact:true}).click();
     await page.getByRole('button',{name:'Confirm selection',exact:true}).click();
     assert.deepEqual(await savedPersonnel(),[],'Confirm clear must remove exemptions');
     assert.equal(await page.locator('select[name=essential]').isVisible(),false,'Native picker stays hidden');
     await page.locator('select[name=category]').selectOption('GENERAL');
     await contained(page,'#principalMemoPublish','#principalMemoForm');
     // Measure all three rectangles in the same browser/layout snapshot.
     // Native input focus can scroll or zoom the mobile WebKit viewport between
     // separate Playwright boundingBox calls; keep the actual overlap and
     // containment assertions, and report geometry on failure.
     const toolbar=await page.evaluate(()=>{
      const rect=selector=>{const e=document.querySelector(selector),r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      return {create:rect('.attendigo-memo-create'),refresh:rect('.attendigo-memo-refresh'),parent:rect('.attendigo-memo-toolbar'),viewport:window.innerWidth,actionDisplay:getComputedStyle(document.querySelector('.attendigo-memo-manager-actions')).display};
     });
     const detail=engineName+' '+theme+' '+width+'px '+JSON.stringify(toolbar);
     assert.ok(toolbar.create.width>0&&toolbar.create.height>=43&&toolbar.refresh.width>0&&toolbar.refresh.height>=43,'memo toolbar visible touch targets: '+detail);
     assert.ok(!overlap(toolbar.create,toolbar.refresh),'memo toolbar buttons overlap: '+detail);
     for(const a of [toolbar.create,toolbar.refresh]){
      const b=toolbar.parent;
      assert.ok(a.x>=b.x-1&&a.x+a.width<=b.x+b.width+1&&a.y>=b.y-1&&a.y+a.height<=b.y+b.height+1,'memo toolbar containment: '+detail);
     }
     console.log('Principal memo native control geometry: '+engineName+' '+theme+' '+width+'px passed');
    }finally{await page.close();}
   }
  }
 }finally{await browser.close();}
}

async function checkMemoRepository(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  for(const [name,role] of [['principal.html','PRINCIPAL'],['portal.html','TEACHER'],['student-portal.html','STUDENT'],['parent-portal.html','PARENT']]){
   for(const theme of ['light','dark'])for(const width of [320,1280]){
    const page=await browser.newPage({viewport:{width,height:844},hasTouch:width<400,isMobile:width<400});
    try{
     await page.setContent('<!doctype html><html data-theme="'+theme+'" data-ui-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main style="width:100%;min-width:0"><section data-school-memo-dashboard></section>'+(role==='PRINCIPAL'?'<section id="principalMemoPublishPanel"><form><input name="title"></form></section>':'')+'</main></body></html>');
     await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles(name).map(css=>css.replace(/@import\s+[^;]+;/g,'')));
     await page.evaluate(role=>{
      const rows=Array.from({length:18},(_,i)=>({memoId:'11111111-1111-4111-8111-'+String(i).padStart(12,'0'),title:'Notice '+i,category:'GENERAL',summary:'Fictional school memo',audience:'ALL_USERS',publishedAt:'2026-11-25T03:00:00Z',publisher:'School principal',acknowledgedAt:null}));
      window.memoFixture=rows;
      window.fetch=async path=>{
       const url=new URL(path,'https://fixture.invalid');
       if(url.pathname==='/api/auth/me')return new Response(JSON.stringify({user:{role}}),{headers:{'Content-Type':'application/json'}});
       const p=url.searchParams,limit=Number(p.get('limit')||50),offset=Number(p.get('offset')||0),q=p.get('q')||'';
       let matching=window.memoFixture.filter(r=>(!p.get('id')||p.get('id')===r.memoId)&&(!q||r.title.includes(q)));
       if(p.get('status')==='archived')matching=matching.filter(r=>r.archivedAt);
       return new Response(JSON.stringify({memoranda:matching.slice(offset,offset+limit),hasMore:matching.length>offset+limit}),{headers:{'Content-Type':'application/json'}});
      };
     },role);
     await page.addScriptTag({content:read('school-memo-banner.js')});
     await page.waitForFunction(role=>document.querySelector('.attendigo-memo-launcher-action')?.textContent===(role==='PRINCIPAL'?'Manage memoranda':'Read memoranda'),role);
     await page.locator('.attendigo-memo-launcher').click();
     const panel=page.locator('#attendigoSchoolMemoPanel');
     await page.locator('.attendigo-memo-record').waitFor();
     assert.equal(await panel.evaluate(e=>e.open),true);
     assert.equal(await page.locator('.attendigo-memo-record').count(),1);
     assert.equal(await page.locator('.attendigo-memo-search-input').first().isVisible(),false);
     assert.equal(await page.locator('.attendigo-memo-create').count(),role==='PRINCIPAL'?1:0);
     assert.equal(await page.getByRole('button',{name:'Read receipts',exact:true}).count(),role==='PRINCIPAL'?1:0);
     const bounds=await panel.boundingBox();assert.ok(bounds.x>=-1&&bounds.x+bounds.width<=width+1,engineName+' dialog overflow '+width);
     await page.getByRole('button',{name:/View All Memoranda/}).click();
     await page.waitForFunction(()=>document.querySelectorAll('.attendigo-memo-repository-row').length===15);
     assert.equal(await page.locator('select option[value=archived]').count(),role==='PRINCIPAL'?1:0);
     await page.getByRole('button',{name:'Next',exact:true}).click();
     await page.waitForFunction(()=>document.querySelectorAll('.attendigo-memo-repository-row').length===3);
     await page.locator('input[type=search]').fill('Notice 17');
     await page.waitForFunction(()=>document.querySelectorAll('.attendigo-memo-repository-row').length===1);
     await page.locator('.attendigo-memo-repository-row').click();
     assert.equal(await page.locator('#attendigoMemoTitle').textContent(),'Memorandum details');
     assert.equal(await page.locator('.attendigo-memo-record h3').textContent(),'Notice 17');
     await page.getByRole('button',{name:/Back/}).click();
     assert.equal(await page.locator('input[type=search]').inputValue(),'Notice 17');
     await page.getByRole('button',{name:/Back/}).click();
     await page.locator('.attendigo-memo-record').waitFor();
     assert.equal(await page.locator('.attendigo-memo-record').count(),1);
     if(role==='PRINCIPAL'){
      await page.getByRole('button',{name:/Create memorandum/}).click();
      assert.equal(await page.locator('#principalMemoPublishPanel').isVisible(),true);
      assert.equal(await page.locator('.attendigo-memo-record').count(),0);
      await page.getByRole('button',{name:/Back/}).click();
     }
     await page.getByRole('button',{name:'Close School Memoranda'}).click();
     assert.equal(await panel.isVisible(),false);
     if(role==='PRINCIPAL'||role==='TEACHER'){
      const dashboard=page.locator('[data-school-memo-dashboard]');
      const launcher=dashboard.locator('.attendigo-memo-launcher');
      await launcher.waitFor();
      await dashboard.evaluate(el=>{el.hidden=true;});
      await launcher.waitFor({state:'hidden'});
      await page.evaluate(()=>window.AttendigoSchoolMemos.open(window.memoFixture[17].memoId));
      assert.equal(await panel.locator('.attendigo-memo-record h3').textContent(),'Notice 17');
      await page.getByRole('button',{name:'Close School Memoranda'}).click();
      await launcher.waitFor({state:'hidden'});
      await dashboard.evaluate(el=>{el.hidden=false;});
      await launcher.waitFor();
     }
    }finally{await page.close();}
   }
  }
  console.log(engineName+' connected memo repository: 16 role/theme/viewport scenarios passed');
 }finally{await browser.close();}
}

async function checkSchoolIdentity(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  const source=read('portal.html'),start=source.indexOf('<section id="schoolBrandingView"'),end=source.indexOf('<section id="teacherLunchQrView"',start);
  assert.ok(start>=0&&end>start,'complete School Identity markup');
  const markup=source.slice(start,end).replace('class="view-panel school-identity-workspace" hidden','class="view-panel school-identity-workspace"');
  for(const theme of ['light','dark'])for(const width of [320,360,375,390,430,768,1024,1280]){
   const page=await browser.newPage({viewport:{width,height:900},hasTouch:width<800,isMobile:width<800});
   try{
    await page.route('https://identity-fixture.invalid/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html data-theme="'+theme+'" data-ui-theme="'+theme+'" data-simple-workspace-role="SCHOOL_ADMIN"><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body class="portal-page"><main class="content-wrap" style="width:100%;max-width:100%;min-width:0;margin:0;padding:12px">'+markup+'</main></body></html>'}));
    await page.goto('https://identity-fixture.invalid/');
    await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles('portal.html').map(css=>css.replace(/@import\s+[^;]+;/g,'')));
    await page.evaluate(()=>{
     document.getElementById('documentBrandingFields').disabled=false;
     document.getElementById('schoolHeadSaveSignatory').disabled=false;
     document.getElementById('schoolBrandingName').value='Fictional National Comprehensive High School With a Long Name';
     document.getElementById('documentPreviewSchool').textContent='Fictional National Comprehensive High School With a Long Name';
     document.getElementById('documentPreviewAddress').textContent='Fictional long street and barangay address for mobile wrapping';
     document.getElementById('documentPreviewDivision').textContent='Division Office of a Fictional City With a Long Name';
     const request=document.getElementById('locatorLibraryRequest');request.hidden=false;request.open=true;
     window.attendigoStaffIdentity=Promise.resolve({role:'SCHOOL_ADMIN'});
     const templates=[{templateId:'one',division:'Division Office of a Fictional City With a Long Name',publishedAt:'2026-11-25T00:00:00Z'},{templateId:'two',division:'Another verified template with a long name',publishedAt:'2026-11-24T00:00:00Z'}];
     window.fetch=async()=>new Response(JSON.stringify({templates,selected:'one'}),{headers:{'Content-Type':'application/json'}});
    });
    await page.addScriptTag({content:read('central-locator-ui.js')});
    await page.getByRole('button',{name:'Change template',exact:true}).waitFor();
    await page.getByRole('button',{name:'Change template',exact:true}).click();
    await page.locator('#locator-school-template-select').selectOption('two');
    const check=async stage=>{
     const geometry=await page.evaluate(()=>{
      const root=document.getElementById('schoolBrandingView'),rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      const controls=[...root.querySelectorAll('input,select,button,a.outline-button')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden').map(e=>({name:e.id||e.name||e.textContent.trim(),r:rect(e),parent:rect(e.closest('.surface-card')||root),check:e.type==='checkbox'}));
      return {controls,root:rect(root),viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth};
     });
     const detail=engineName+' '+theme+' '+width+' '+stage;
     assert.ok(geometry.scrollWidth<=geometry.viewport+1,detail+' page overflow '+JSON.stringify(geometry));
     for(const a of geometry.controls){assert.ok(a.r.width>0&&a.r.height>=(a.check?19:43),detail+' touch target '+a.name);assert.ok(a.r.x>=a.parent.x-1&&a.r.x+a.r.width<=a.parent.x+a.parent.width+1,detail+' outside card '+a.name);}
     for(let i=0;i<geometry.controls.length;i++)for(let j=i+1;j<geometry.controls.length;j++)assert.ok(!overlap(geometry.controls[i].r,geometry.controls[j].r),detail+' overlap '+geometry.controls[i].name+' / '+geometry.controls[j].name);
    };
    await check('change and request expanded');
    await page.getByRole('button',{name:'Restore default layout',exact:true}).click();
    await check('restore confirmation expanded');
   }finally{await page.close();}
  }
  console.log(engineName+' School Identity: 32 light/dark mobile and desktop geometry scenarios passed');
 }finally{await browser.close();}
}

async function checkDashboardMetricIcons(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  const page=await browser.newPage();
  const svg='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h20"/></svg>';
  const tile=(cls,icon,label)=>'<article class="'+cls+'"><span class="'+icon+'" aria-hidden="true">'+svg+'</span><span>'+label+'</span><strong>28</strong><small>Recorded substitute assignments</small></article>';
  const dh=tile('dh-command-metric','dh-metric-icon','Classes Needing Coverage');
  const admin=tile('admin-command-metric','admin-metric-icon','Active student records');
  const teacher=tile('learner-metric','teacher-v3-metric-icon','Present learners').replace('<small>Recorded substitute assignments</small>','');
  const student=tile('student-summary-item','student-summary-icon','Recent accepted records').replace('<small>Recorded substitute assignments</small>','');
  const principal=tile('metric-card','metric-icon','Staff with verified DTR punch').replace('<span>Staff','<span class="metric-label">Staff');
  for(const theme of ['light','dark'])for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   const attrs='data-ui-theme="'+theme+'" data-theme="'+theme+'"';
   const fixture=[
    ['portal.html','<div id="dashboardView"><div id="departmentHeadOverview"><div class="dh-command-metrics">'+dh+dh+dh+dh+'</div></div><div id="adminDashboardCard"><div class="admin-command-metrics">'+admin+admin+admin+'</div></div></div>',attrs+' class="attendigo-dh-v2"','portal-page',['.dh-command-metric','.admin-command-metric']],
    // Production places .main-area in the desktop content column; a direct dashboard child occupies the sidebar track.
    ['portal.html','<div class="portal-layout" data-attendigo-role="TEACHER"><div class="main-area"><div id="dashboardView" data-ax-teaching-day><div id="learnerSummaryCard"><div class="learner-summary-grid">'+teacher+teacher+teacher+teacher+'</div></div></div></div></div>',attrs+' class="attendigo-teacher-v3"','portal-page',['.learner-metric']],
    ['student-portal.html','<div class="student-summary-grid">'+student+student+student+'</div>',attrs,'portal-page student-portal-body',['.student-summary-item']],
    ['principal.html','<div id="main"><div id="overviewPanel"><div class="metric-grid">'+principal+principal+principal+principal+'</div></div></div>',attrs,'',['.metric-card']]
   ];
   for(const [name,markup,htmlAttrs,bodyClasses,selectors] of fixture){
    await page.setContent('<!doctype html><html '+htmlAttrs+'><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="'+bodyClasses+'"><main class="content-wrap" style="width:100%;max-width:100%;margin:0;box-sizing:border-box;padding:12px">'+markup+'</main></body></html>');
    // Same local stylesheet injection as the existing cross-engine Principal fixtures:
    // do not depend on external font imports resolving on WebKit's synthetic origin.
    await page.evaluate(sheets=>{for(const css of sheets){const node=document.createElement('style');node.textContent=css;document.head.append(node);}},styles(name).map(css=>css.replace(/@import\s+[^;]+;/g,'')));
    for(const selector of selectors){
     const results=await page.locator(selector).evaluateAll(cards=>cards.map(card=>{
      const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      const icon=card.querySelector('span[aria-hidden]'),value=card.querySelector('strong'),label=[...card.querySelectorAll(':scope > span')].find(s=>s!==icon);
      return {card:rect(card),icon:rect(icon),value:rect(value),label:rect(label),position:getComputedStyle(icon).position};
     }));
     for(const x of results){
      const detail=engineName+' '+theme+' '+width+' '+selector+' '+JSON.stringify(x);
      assert.equal(x.position,'static',detail);
      assert.ok(x.icon.width>=30&&x.icon.height>=30,detail);
      assert.ok(Math.abs(x.icon.y-x.value.y)<=1,detail);
      assert.ok(x.icon.x+x.icon.width<=x.card.x+x.card.width+1&&x.card.x+x.card.width-(x.icon.x+x.icon.width)<=16,detail);
      assert.ok(!overlap(x.icon,x.value)&&!overlap(x.icon,x.label),detail);
      assert.ok(x.label.x>=x.card.x-1&&x.label.x+x.label.width<=x.card.x+x.card.width+1,detail);
      assert.ok(x.label.y>=x.icon.y+x.icon.height-1,detail);
     }
    }
   }
  }
  console.log(engineName+' dashboard metric icon placement: light/dark mobile and desktop passed');
 }finally{await browser.close();}
}

async function checkDepartmentOverviewLayout(engine,engineName){
 const browser=await engine.launch({headless:true});
 const report=[];
 const artifactDir=process.env.ATTENDIGO_UI_ARTIFACT_DIR
  ?path.join(process.env.ATTENDIGO_UI_ARTIFACT_DIR,engineName.toLowerCase(),'DEPARTMENT_HEAD','overview-layout'):null;
 if(artifactDir)fs.mkdirSync(artifactDir,{recursive:true});
 const saveReport=()=>{if(artifactDir)fs.writeFileSync(path.join(artifactDir,'geometry.json'),JSON.stringify(report,null,2));};
 try{
  const source=read('portal.html');
  const start=source.indexOf('<section id="departmentHeadOverview"'),end=source.indexOf('<section id="teacherCoverageCard"',start);
  const headerStart=source.indexOf('<header class="topbar">'),headerEnd=source.indexOf('</header>',headerStart);
  assert.ok(start>=0&&end>start&&headerStart>=0&&headerEnd>headerStart,'actual Department Overview and sticky header markup');
  const overview=source.slice(start,end),topbar=source.slice(headerStart,headerEnd+9);
  const sheets=styles('portal.html').map(css=>css.replace(/@import\s+[^;]+;/g,''));
  const revamp=read('attendigo-revamp.css').replace(/@import\s+[^;]+;/g,'');
  const revampIndex=sheets.indexOf(revamp);
  assert.ok(revampIndex>=0,'actual shared presentation stylesheet');
  const baselineRef=process.env.ATTENDIGO_DH_BASELINE_REF;
  const baseline=baselineRef?execFileSync('git',['show',baselineRef+':public/attendigo-revamp.css'],
   {cwd:path.join(__dirname,'..'),encoding:'utf8',maxBuffer:4*1024*1024}).replace(/@import\s+[^;]+;/g,''):null;
  // Capture the reported 430px below-fold state before any new geometry assertion.
  for(const theme of ['light','dark'])for(const width of [430,320,390,640,641,768,1024,1440]){
   const page=await browser.newPage({viewport:{width,height:900},hasTouch:width<=1024,isMobile:width<=640});
   const row={engineName,theme,width,baselineRef:baselineRef||null};
   report.push(row);
   try{
    await page.setContent('<!doctype html><html data-theme="'+theme+'" data-ui-theme="'+theme+'" class="attendigo-simple-workspace" data-simple-workspace-role="DEPARTMENT_HEAD"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="portal-page"><div class="portal-layout" data-attendigo-role="DEPARTMENT_HEAD"><main class="main-area">'+topbar+'<div class="content-wrap"><section id="schoolWorkspace"><div id="dashboardView" class="view-panel">'+overview+'</div></section></div></main></div></body></html>');
    await page.evaluate(sheets=>{sheets.forEach((css,index)=>{const node=document.createElement('style');node.dataset.departmentFixtureStyle=index;node.textContent=css;document.head.append(node);});},sheets);
    await page.evaluate(()=>{
     document.getElementById('departmentHeadOverview').hidden=false;
     document.getElementById('breadcrumbCurrent').textContent='Department Head Dashboard';
     window.departmentFixtureWorkbench=document.querySelector('.department-workbench');
     window.attendigoStaffIdentity=Promise.resolve({role:'DEPARTMENT_HEAD'});
     for(const [id,value] of Object.entries({dhTeacherTotal:14,dhTeacherActive:13,dhTeacherCovers:2,dhUncoveredClasses:3,dhCoverageAlerts:1,dhTeacherLeave:0}))document.getElementById(id).textContent=value;
    });
    await page.addScriptTag({content:read('department-dashboard-v2.js')});
    await page.locator('.dh-command-intro .dh-v2-collapse').waitFor();
    await page.evaluate(()=>{document.getElementById('dhCoverageDate').textContent='Class coverage on 2026-12-13 · Philippine time';});
    await page.addScriptTag({content:read('dashboard-icons.js')});
    const measure=async stage=>{
     await page.locator('.dh-command-intro').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     const geometry=await page.evaluate(()=>{
      const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      const root=document.getElementById('departmentHeadOverview'),header=root.querySelector('.dh-command-intro');
      const copy=header.querySelector(':scope > div'),action=header.querySelector('[data-dh-go="schedules"]'),collapse=header.querySelector('.dh-v2-collapse');
      const content=[...copy.children].map(rect),contentTop=Math.min(...content.map(r=>r.y)),contentBottom=Math.max(...content.map(r=>r.y+r.height));
      const metrics=[...root.querySelectorAll('.dh-command-metric')].map(card=>{
       const r=rect(card),css=getComputedStyle(card),children=[...card.children].filter(el=>el.getClientRects().length).map(rect);
       const contentBottom=Math.max(...children.map(r=>r.y+r.height));
       return {id:card.querySelector('strong').id,rect:r,contentBottom,unusedBottom:r.y+r.height-parseFloat(css.paddingBottom)-parseFloat(css.borderBottomWidth)-contentBottom};
      });
      const controls=[...root.querySelectorAll('button,[role="button"]')].map(el=>({name:el.getAttribute('aria-label')||el.textContent.trim(),rect:rect(el),
       owner:rect(el.closest('.dh-command-intro,.dh-command-metric,.dh-command-panel')||root),collapse:el===collapse,visible:el.getClientRects().length>0&&getComputedStyle(el).visibility==='visible'}));
      return {header:rect(header),copy:rect(copy),copyContentHeight:contentBottom-contentTop,contentActionGap:rect(action).y-contentBottom,
       action:rect(action),collapse:rect(collapse),metrics,controls,viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,scrollY};
     });
     row[stage]=geometry;
     saveReport();
     if(artifactDir)await page.screenshot({path:path.join(artifactDir,theme+'-'+width+'-'+stage+'.png'),animations:'disabled',scale:'css'});
     return geometry;
    };
    if(baseline!==null){
     await page.evaluate(({index,css})=>{document.querySelector('[data-department-fixture-style="'+index+'"]').textContent=css;},{index:revampIndex,css:baseline});
     await measure('before');
     await page.evaluate(({index,css})=>{document.querySelector('[data-department-fixture-style="'+index+'"]').textContent=css;},{index:revampIndex,css:revamp});
    }
    const geometry=await measure('after');
    const detail=engineName+' Department Overview '+theme+' '+width+'px '+JSON.stringify(geometry);
    const inside=(a,b)=>a.x>=b.x-1&&a.y>=b.y-1&&a.x+a.width<=b.x+b.width+1&&a.y+a.height<=b.y+b.height+1;
    assert.ok(geometry.scrollWidth<=geometry.viewport+1,detail);
    if(width<=640){
     assert.ok(geometry.copy.height<=geometry.copyContentHeight+12,'Overview copy reserves unused vertical space: '+detail);
     assert.ok(geometry.contentActionGap>=0&&geometry.contentActionGap<=24,'Overview action has excessive blank space above it: '+detail);
     assert.ok(!overlap(geometry.copy,geometry.collapse)&&!overlap(geometry.action,geometry.collapse),detail);
     for(const metric of geometry.metrics)assert.ok(metric.unusedBottom<=14,'Metric stretches beyond its own content: '+detail);
     const covers=geometry.metrics.find(metric=>metric.id==='dhTeacherCovers'),uncovered=geometry.metrics.find(metric=>metric.id==='dhUncoveredClasses');
     assert.ok(covers.rect.height+1<uncovered.rect.height,'Temporary Covers must not inherit the taller actionable card height: '+detail);
    }
    for(const control of geometry.controls){
     assert.ok(control.visible&&inside(control.rect,control.owner),'Overview control outside its visible owner: '+detail);
     const minimumControlSize=width<=640?44:32;
     assert.ok(control.rect.height>=minimumControlSize&&control.rect.width>=minimumControlSize,'Overview control is too small: '+detail);
    }
    const controls=page.locator('#departmentHeadOverview button,#departmentHeadOverview [role="button"]');
    for(let index=0;index<await controls.count();index++){
     const control=controls.nth(index);
     await control.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
     await control.click({trial:true,timeout:3000});
     assert.equal(await control.evaluate(el=>{const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return el===hit||el.contains(hit);}),true,'Overview control must be hittable: '+detail);
    }
    const toggle=page.locator('.dh-command-intro .dh-v2-collapse'),workbench=page.locator('.department-workbench');
    const target=await toggle.getAttribute('aria-controls');
    assert.ok(target&&await page.locator('#'+target).count()===1,'Collapse control identifies one existing workbench owner');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert.equal(await workbench.isVisible(),false);
    assert.equal(await page.locator('.dh-command-metrics').isVisible(),true,'Collapsing details retains department metrics');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    assert.equal(await workbench.isVisible(),true);
    assert.equal(await page.evaluate(()=>window.departmentFixtureWorkbench===document.querySelector('.department-workbench')),true,'Collapse preserves the original workbench and handlers');
    row.passed=true;
   }catch(error){row.error=error.message;throw error;}
   finally{saveReport();await page.close();}
  }
  console.log(engineName+' actual Department Overview: 16 theme/viewport spacing, content-height and collapse scenarios passed');
 }finally{saveReport();await browser.close();}
}


async function checkObCompletionDialog(engine,engineName){
 const browser=await engine.launch({headless:true});
 try{
  for(const [width,height,touch] of [[390,650,true],[1024,620,true],[1366,768,false]]){
   const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch});
   try{
    await setup(page,'portal.html','<button id="origin">Complete OB</button>');
    await page.addScriptTag({content:read('app-dialog.js')});
    await page.evaluate(()=>{
     window.obResult=null;
     window.AppDialog.form('Report when your official transaction actually ended. This is not a gate logout. Supporting evidence must still be verified before approval.',[
      {name:'date',label:'Actual completion date',inputType:'date',defaultValue:'2026-12-02',required:true},
      {name:'time',label:'Actual completion time',inputType:'time',required:true,helpText:'Select the actual time in Philippine time.'},
      {name:'returnDisposition',label:'After completing official business',fullWidth:true,required:true,selectOptions:[{value:'HOME',label:'Returned home'}]},
      {name:'evidenceStatus',label:'Supporting document',fullWidth:true,required:true,selectOptions:[{value:'AVAILABLE',label:'Available'}],helpText:'The Department Head and Principal still need to verify the original evidence.'},
      {name:'reference',label:'Document reference (optional)',fullWidth:true},
      {name:'reason',label:'Reason or additional remarks',fullWidth:true,inputType:'textarea',rows:2}
     ],{title:'Complete Official Business',eyebrow:'OB COMPLETION',layout:'ob-completion',confirmText:'Submit for verification'}).then(value=>{window.obResult=value;});
    });
    await page.locator('.app-dialog-ob-completion .app-dialog-card').waitFor();
    await page.locator('input[name="date"]').focus();
    const time=page.locator('input[name="time"]');
    assert.equal(await time.getAttribute('type'),'time');
    assert.equal(await time.inputValue(),'');
    assert.ok(await page.locator('.app-dialog-time-cue').isVisible(),'empty native time must have a visible cue');
    await contained(page,'input[name="date"]','.app-dialog-card');
    await contained(page,'input[name="time"]','.app-dialog-card');
    const dateBox=await box(page,'input[name="date"]'),timeBox=await box(page,'input[name="time"]');
    assert.ok(dateBox.y+dateBox.height<=timeBox.y+1,'native controls must not overlap');
    await time.fill('09:29');
    assert.equal(await time.inputValue(),'09:29');
    assert.equal(await page.locator('.app-dialog-time-control').getAttribute('data-empty'),'false');
    assert.equal(await page.locator('.app-dialog-time-cue').isVisible(),false);
    await page.locator('select[name="returnDisposition"]').selectOption('HOME');
    await page.locator('select[name="evidenceStatus"]').selectOption('AVAILABLE');
    const reason=page.locator('textarea[name="reason"]');
    await reason.fill('Verified synthetic completion');
    await reason.scrollIntoViewIfNeeded();
    const remarksBox=await box(page,'textarea[name="reason"]'),footerBox=await box(page,'.app-dialog-actions');
    assert.ok(!overlap(remarksBox,footerBox),'footer must not obscure the remarks field');
    assert.equal(await page.locator('.app-dialog-actions').evaluate(el=>getComputedStyle(el).position),'static');
    await page.getByRole('button',{name:'Submit for verification',exact:true}).click();
    await page.waitForFunction(()=>window.obResult!==null);
    const result=await page.evaluate(()=>window.obResult);
    assert.equal(result.time,'09:29');
    assert.equal(result.date,'2026-12-02');
    assert.equal(result.returnDisposition,'HOME');
    assert.equal(result.evidenceStatus,'AVAILABLE');
    assert.equal(result.reason,'Verified synthetic completion');
    console.log('OB native time and dialog layout: '+engineName+' '+width+'x'+height+' passed');
   }finally{await page.close();}
  }
 }finally{await browser.close();}
}

async function checkGateEvidence(engine){
 const b=await engine.launch({headless:true});
 try{
 for(const width of [1024,390]){
 const page=await b.newPage({viewport:{width,height:768}});page.setDefaultTimeout(10000);
 page.on('pageerror',e=>console.error(e.message));const posts=[];
 const item={id:'12345678-1234-1234-1234-123456789abc',date:'2026-12-15',staffId:'emp',time:'09:58',direction:'IN',name:'Sample Teacher',reason:'OUTSIDE_SCHEDULE_WINDOW',revision:0,status:'OPEN',notified:false,actions:['CLARIFY','ESCALATE']};
 await page.route('**/*',async r=>{
 const url=new URL(r.request().url());
 if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<body><button id="form48MissingScanAudit"></button><select id="form48Employee"><option selected value="emp">Sample Teacher</option></select><input id="form48Month" value="2026-12"><div id="form48GateIntelligence" class="form48-gate-intelligence"><input type="date" id="form48GateReviewDate"><button id="form48GateReviewButton">Review evidence</button><p id="form48GateReviewStatus"></p><div id="form48GateReviewResult"></div></div></body>'});
 if(r.request().method()==='POST'){posts.push([url.pathname,r.request().postDataJSON()]);item.status='CLARIFY';item.notified=true;return r.fulfill({json:{status:'CLARIFY'}})}
 if(url.pathname.endsWith('preview'))return r.fulfill({json:{safeToApply:false,review:[item.reason],gateEventCount:1,date:item.date}});
 if(url.pathname.endsWith('options'))return r.fulfill({json:{gateEvents:[{time:item.time,eventType:'TIME_IN'}],gateReviews:[item],status:'REVIEW_REQUIRED',reason:item.reason}});
 if(url.pathname.endsWith('gate-exceptions'))return r.fulfill({json:{rows:url.search&&url.searchParams.get('id')!==item.id?[]:[item]}});
 return r.abort();
 });
 await page.goto('https://test.invalid/');await page.clock.setFixedTime(new Date('2026-12-15T03:00Z'));
 await page.evaluate(()=>window.attendigoStaffIdentity=Promise.resolve({role:'SCHOOL_ADMIN',userId:'admin'}));
 for(const path of ['public/form48-report.css','public/missing-scan-ui.css'])await page.addStyleTag({path});
 for(const path of ['public/form48-intelligence.js','public/missing-scan-ui.js'])await page.addScriptTag({path});
 await page.fill('#form48GateReviewDate',item.date);await page.click('#form48GateReviewButton');
 const action=page.getByText('Review 09:58 movement');await action.waitFor();let rect=await action.boundingBox();assert.ok(rect.x+rect.width<=width);
 await action.click();await page.locator('#gateReviewDialog select[name=action]').selectOption('CLARIFY');
 assert.equal(posts.length,0);
 await page.fill('#gateReviewDialog textarea','Please confirm this time.');
 await page.click('#gateReviewDialog button[type=submit]');
 await page.locator('#form48GateReviewResult').getByText(/Explanation requested/).waitFor({state:'attached'});
 assert.equal(posts.length,1);assert.equal(posts[0][0],'/api/missing-scans/gate-exceptions/'+item.id);assert.equal(posts[0][1].action,'CLARIFY');
 await page.locator('#gateReviewDialog .ms-close').click();
 // The Department Head can reject the scan while Form 48 is open on a different device.
 await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
  '<form id="form48FilterForm"><button type="submit">Preview</button></form><button id="form48Print" disabled>Print</button>'+
  '<div id="form48ReportSettings"></div><div id="form48Feedback"></div><div id="form48ReviewDays"></div><div id="form48PrintArea" hidden></div>'));
 let unreachable=false;
 await page.route(/\/admin\/form48(?:[/?]|$)/,r=>{
  const url=new URL(r.request().url());
  if(url.pathname.endsWith('/employees'))return r.fulfill({json:{staff:[{userId:'emp',role:'TEACHER',displayName:item.name}]}});
  if(url.pathname.endsWith('/analysis'))return r.fulfill({json:{summary:{configured:true,tardyMinutes:23,undertimeMinutes:0}}});
  if(!url.pathname.endsWith('/form48'))return r.fulfill({json:{}});
  if(unreachable)return r.abort();
  return r.fulfill({json:{month:'2026-12',staffUserId:'emp',displayName:item.name,records:[{date:item.date,day:15,
   slots:{AM_OUT:'11:32',PM_IN:'11:52'},gateEvidence:item.closed?[]:[{direction:'IN',time:item.time}]}]}});
 });
 await page.addScriptTag({path:'public/form48-report.js'});
 await page.waitForFunction(()=>document.getElementById('form48Employee').options.length===2);
 await page.selectOption('#form48Employee','emp');
 await page.click('#form48FilterForm button');
 await page.waitForFunction(()=>document.querySelectorAll('.form48-gate-evidence').length===2);
 Object.assign(item,{closed:true,status:'REJECTED',actions:[]});
 await page.evaluate(()=>document.dispatchEvent(new Event('attendigo:notifications-updated')));
 await page.waitForFunction(()=>!document.getElementById('form48Print').disabled&&!document.querySelector('.form48-gate-note'));
 const copies=page.locator('#form48PrintArea .form48-copy');
 assert.equal(await copies.count(),2);
 for(const copy of await copies.all()){
  assert.deepEqual(await copy.locator('tbody td').allTextContents(),['15','','11:32 AM','11:52 AM','','','']);
  assert.deepEqual(await copy.locator('tfoot td').allTextContents(),['0','23']);
 }
 await page.click('#form48GateReviewButton');
 await page.getByText('View review history').click();
 await page.locator('#gateReviewDialog .ms-status').filter({hasText:'Rejected — No DTR credit'}).waitFor();
 assert.equal(await page.locator('#gateReviewDialog form').count(),0);
 await page.locator('#gateReviewDialog .ms-close').click();
 await page.waitForFunction(()=>!document.getElementById('form48Print').disabled);
 unreachable=true;
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('attendigo:gate-review-saved',{detail:{staffId:'emp',date:'2026-12-15'}})));
 await page.locator('#form48Feedback.is-error').waitFor({state:'attached'});
 assert.equal(await copies.count(),0);
 assert.ok(await page.isDisabled('#form48Print'));
 assert.equal(posts.length,1);
 console.log('Gate evidence review, closed case and Form 48 refresh verified',width);await page.close();
 }
 }finally{await b.close();}
}
(async()=>{
 await checkGateEvidence(chromium);
 await checkGateEvidence(webkit);
 await checkObCompletionDialog(chromium,'Chromium');
 await checkObCompletionDialog(webkit,'WebKit');
 await checkDashboardMetricIcons(chromium,'Chromium');
 await checkDashboardMetricIcons(webkit,'WebKit');
 await checkDepartmentOverviewLayout(chromium,'Chromium');
 await checkDepartmentOverviewLayout(webkit,'WebKit');
 await checkSchoolIdentity(chromium,'Chromium');
 await checkSchoolIdentity(webkit,'WebKit');
 await checkPrincipalHeaderGeometry(chromium,'Chromium');
 await checkPrincipalHeaderGeometry(webkit,'WebKit');
 await checkMemoLauncher(chromium,'Chromium');
 await checkMemoLauncher(webkit,'WebKit');
 await checkMemoGeometry(chromium,'Chromium');
 await checkMemoGeometry(webkit,'WebKit');
 await checkMemoRepository(chromium,'Chromium');
 await checkMemoRepository(webkit,'WebKit');
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  // Verify the real cascade, including the formerly smaller School Admin rules.
  for(const width of [320,390,768,1280]){
   for(const role of ['SCHOOL_ADMIN','TEACHER']){
    await page.setViewportSize({width,height:844});
    await setup(page,'portal.html','<div class="portal-layout" data-attendigo-role="'+role+'"><aside class="sidebar open" id="sidebar"><nav class="side-nav"><a class="nav-item" href="#dashboard"><span class="nav-icon">▦</span><span class="nav-label">Dashboard</span></a><div class="nav-group"><button class="nav-group-toggle"><span class="nav-icon">▣</span><span class="nav-label">Student Records and Management</span><span class="nav-chevron">⌄</span></button><div class="nav-submenu"><a class="nav-item" href="#learners"><span class="nav-icon">▦</span><span class="nav-label">Requests and Approvals</span></a><a class="nav-item" hidden href="#restricted">Restricted</a></div></div></nav></aside><div class="main-area"></div></div>');
    const sizes=await page.evaluate(()=>{
     const main=document.querySelector('.nav-group-toggle .nav-label'),child=document.querySelector('.nav-submenu .nav-label'),row=main.parentElement;
     return {main:getComputedStyle(main).fontSize,child:getComputedStyle(child).fontSize,height:row.getBoundingClientRect().height,hidden:getComputedStyle(document.querySelector('.nav-item[hidden]')).display};
    });
    assert.equal(sizes.main,'17px',role+' main label at '+width);
    assert.equal(sizes.child,'16px',role+' submenu label at '+width);
    assert.ok(sizes.height>=44,role+' tap target at '+width);
    assert.equal(sizes.hidden,'none',role+' hidden nav remains hidden');
    console.log('Sidebar type and role visibility: '+role+' '+width+'px passed');
   }
  }

  for(const width of [320,375,390,430,768,1280]){
   await page.setViewportSize({width,height:900});
   await setup(page,'portal.html','<div id="adminDashboardCard" class="admin-command-center"><div class="admin-command-metrics">'+metric+metric+metric+'</div></div>'+roster+form,'data-simple-workspace-role="SCHOOL_ADMIN"');
   const label=await box(page,'.admin-command-metric > span:not(.admin-metric-icon)');
   const icon=await box(page,'.admin-metric-icon');
   assert.ok(!overlap(label,icon),'Admin metric label and icon overlap at '+width);
   await contained(page,'.admin-metric-icon','.admin-command-metric');
   await contained(page,'.section-toolbar > button','.section-toolbar');
   await contained(page,'.field-group input','.field-group');
   if(width<=700){
    assert.equal(await page.locator('.roster-mobile-summary').isVisible(),true);
    assert.equal(await page.locator('td[data-label="Student ID"]').isVisible(),false);
    await page.locator('.roster-mobile-details > summary').click();
    assert.equal(await page.locator('.roster-mobile-details dl').isVisible(),true);
    await page.locator('.roster-mobile-details > summary').click();
    await page.locator('.student-actions-dropdown > summary').click();
    await contained(page,'.student-row-actions','tr[data-student-enrollment]');
   }else{
    assert.equal(await page.locator('.roster-mobile-summary').isVisible(),false);
    assert.equal(await page.locator('td[data-label="Student ID"]').isVisible(),true);
   }
   console.log('Admin metrics, learner roster, form: '+width+'px passed');
  }
  for(const [name,classes] of [['student-portal.html','portal-page student-portal-body'],['parent-portal.html','portal-page parent-portal-body'],['principal.html',''],['gate-offline.html','offline-workspace'],['offline-sheet.html','offline-workspace'],['student-qr-offline.html','offline-workspace']]){
   await page.setViewportSize({width:390,height:844});
   await setup(page,name,form,'',classes);
   await contained(page,'.field-group input','.field-group');
   await contained(page,'.section-toolbar > button','.section-toolbar');
   console.log(name+' representative form containment passed');
  }

  // Exercise the real shared dialog component, including native top-layer nesting,
  // focus, dirty dismissal, validation, actual computed colors and narrow layouts.
  const luminance=rgb=>{
   const n=rgb.match(/[\d.]+/g).slice(0,3).map(Number).map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});
   return .2126*n[0]+.7152*n[1]+.0722*n[2];
  };
  const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  for(const theme of ['light','dark']){
   for(const width of [320,390,768,1280]){
    await page.setViewportSize({width,height:width<700?540:900});
    await setup(page,'portal.html','<button id="origin">Open review</button><dialog id="underlying"><button id="nested">Nested review</button></dialog>','data-ui-theme="'+theme+'"');
    await page.addScriptTag({content:read('app-dialog.js')});
    await page.evaluate(()=>{document.querySelector('#underlying').showModal();document.querySelector('#nested').focus();window.pendingDialog=window.AppDialog.prompt('A detailed review reason is required. Original records remain unchanged.','',{title:'Review attendance correction',inputType:'textarea',required:true,confirmText:'Save review'});});
    const panel=page.locator('.app-dialog-card');
    await panel.waitFor({state:'visible'});
    assert.equal(await page.locator('dialog.app-dialog-overlay').evaluate(d=>d.matches(':modal')),true);
    await contained(page,'.app-dialog-input','.app-dialog-card');
    await contained(page,'.app-dialog-actions','.app-dialog-card');
    const colors=await page.evaluate(()=>{
     const p=document.querySelector('.app-dialog-card'),m=document.querySelector('.app-dialog-message'),b=document.querySelector('.app-dialog-button-primary');
     return {fg:getComputedStyle(m).color,bg:getComputedStyle(p).backgroundColor,button:getComputedStyle(b).color,buttonBg:getComputedStyle(b).backgroundColor,font:getComputedStyle(m).fontSize};
    });
    assert.ok(contrast(colors.fg,colors.bg)>=4.5,theme+' message contrast');
    assert.ok(contrast(colors.button,colors.buttonBg)>=4.5,theme+' primary button contrast');
    assert.equal(colors.font,'16px');
    await page.getByRole('button',{name:'Save review',exact:true}).click();
    assert.ok(await page.locator('.app-dialog-error').isVisible());
    await page.locator('.app-dialog-input').fill('Verified sample evidence');
    await page.getByRole('button',{name:'Close dialog',exact:true}).click();
    assert.ok(await page.getByRole('button',{name:'Keep editing',exact:true}).isVisible());
    await page.getByRole('button',{name:'Keep editing',exact:true}).click();
    assert.equal(await page.locator('.app-dialog-input').inputValue(),'Verified sample evidence');
    await page.getByRole('button',{name:'Save review',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.pendingDialog),'Verified sample evidence');
    assert.equal(await page.locator('#underlying').evaluate(d=>d.open),true);
    await page.evaluate(()=>{document.querySelector('#underlying').close();window.pendingDialog=window.AppDialog.confirm('Remove this item?',{variant:'danger',confirmText:'Remove item'});});
    await page.locator('.app-dialog-card').waitFor();
    await page.waitForFunction(()=>document.activeElement?.textContent==='Cancel');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.pendingDialog),false);
    console.log('Dialog behavior and contrast: '+theme+' '+width+'px passed');
   }
  }

  // Exercise the actual campus form and script with synthetic GPS and registry responses.
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   const html=read('principal.html'), start=html.indexOf('<details class="surface" id="trustedCampusSettings">'), end=html.indexOf('   <div class="section-heading">',start);
   assert.ok(start>=0&&end>start,'campus panel fixture found');
   await setup(page,'principal.html',html.slice(start,end),'','');
   await page.addStyleTag({content:read('campus-location-ui.css')});
   await page.evaluate(()=>{
    window.fetch=async()=>({ok:true,json:async()=>({campuses:[],departments:[]})});
    window.attendigoPreciseLocation={collectPreciseLocation:async()=>({latitude:7.1,longitude:125.6,accuracyMeters:12})};
   });
   await page.addScriptTag({content:read('principal-trusted-campus.js')});
   await page.locator('#trustedCampusSettings > summary').click();
   await page.getByText('Register a campus',{exact:true}).click();
   await page.locator('#trustedCampusGps').click();
   assert.equal(await page.locator('#trustedCampusForm input[name=latitude]').inputValue(),'7.1');
   assert.equal(await page.locator('#trustedCampusForm input[name=longitude]').inputValue(),'125.6');
   assert.equal(await page.locator('#trustedCampusForm input[name=attested]').isChecked(),false);
   await page.locator('#trustedCampusForm input[name=attested]').check();
   await page.locator('#trustedCampusForm input[name=radiusMeters]').fill('500');
   assert.equal(await page.locator('#trustedCampusForm input[name=attested]').isChecked(),false);
   assert.equal(await page.locator('#trustedCampusRadiusSlider').inputValue(),'500');
   assert.ok((await page.locator('#trustedCampusRadiusText').textContent()).includes('500 m radius'));
   assert.ok(await page.locator('#trustedCampusMapLink').isVisible());
   const checkbox=await box(page,'#trustedCampusForm input[name=attested]');
   assert.ok(checkbox.width>=20&&checkbox.width<=26,'checkbox must remain compact');
   await contained(page,'#trustedCampusGps','#trustedCampusForm');
   await contained(page,'#trustedCampusForm input[name=radiusMeters]','#trustedCampusForm');
   await contained(page,'.campus-preview','#trustedCampusForm');
   console.log('Campus GPS, radius, attestation and mobile geometry: '+width+'px passed');
  }

  // Actual new School Identity settings and Form 6 layout, with fictional data.
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   const portal=read('portal.html');
   const start=portal.indexOf('<div class="surface-card section-card document-branding-card"');
   const end=portal.indexOf('</section>',start);
   assert.ok(start>=0&&end>start);
   await setup(page,'portal.html',portal.slice(start,end),'data-simple-workspace-role="SCHOOL_ADMIN"');
   await page.evaluate(()=>{
    document.getElementById('documentBrandingFields').disabled=false;
    document.getElementById('documentPreviewSchool').textContent='Fictional School With a Long Registered Name';
    document.getElementById('documentPreviewAddress').textContent='Fictional long school address for wrapping and layout checks';
   });
   await contained(page,'.doc-brand-grid input','.document-branding-card');
   await contained(page,'.doc-brand-actions button','.document-branding-card');
   await contained(page,'.doc-brand-preview','.document-branding-card');
   const input=await box(page,'.doc-brand-grid input');
   assert.ok(input.height>=44,'document settings touch target');
   await page.setContent(read('leave-form6.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''));
   await page.evaluate(()=>{
    document.getElementById('school').textContent='Fictional School With a Long Registered Name';
    document.getElementById('formDivision').textContent='Fictional Division Office';
    document.getElementById('name').textContent='Fictional Applicant Name';
    document.getElementById('details').textContent='Fictional leave detail';
    for(let i=0;i<14;i++){const node=document.createElement('span');node.className='checkline';node.textContent='☐ Example leave type';document.getElementById('types').append(node);}
   });
   await contained(page,'.document-head','.sheet');
   await contained(page,'.approval','.sheet');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Form 6 screen overflows at '+width);
   await page.emulateMedia({media:'print'});
   assert.equal(await page.locator('.print-tools').isVisible(),false);
   const printCols=await page.locator('.grid').first().evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
   assert.equal(printCols,12,'print grid must not use the mobile stacked layout');
   await page.emulateMedia({media:'screen'});
   console.log('Document identity and Form 6 screen/print geometry: '+width+'px passed');
  }

  // Simulate the iPad software keyboard's visual-viewport-only resize.
  {
   await page.setViewportSize({width:1180,height:820});
   const rows=Array.from({length:18},(_,i)=>'<tr><th scope="row">Learner '+i+'</th><td>85</td><td><input class="ecr-score-input" type="number" inputmode="decimal"></td></tr>').join('');
   await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="portal-page"><div class="portal-layout"><main class="main-area" style="overflow:auto;height:100vh"><header class="topbar" style="position:sticky;top:0;height:55px;background:white">Header</header><section id="ecrView" hidden><div style="height:260px"></div><div class="ecr-table-scroll ecr-score-scroll" style="max-width:700px"><table><thead><tr><th>Learner</th><th>Grade</th><th>Score</th></tr></thead><tbody>'+rows+'</tbody></table></div></section></main></div></body></html>');
   await page.addStyleTag({content:read('jhs-ecr-portal.css')+read('jhs-ecr-register.css')});
   await page.evaluate(()=>{
    const vv=new EventTarget();Object.assign(vv,{height:820,width:1180,scale:1,offsetTop:0});
    Object.defineProperty(window,'visualViewport',{configurable:true,value:vv});
   });
   await page.addScriptTag({content:read('jhs-ecr-ui.js')});
   await page.evaluate(()=>{const root=document.querySelector('#ecrView');root.hidden=false;installEcrKeyboardSupport(root);});
   const fields=page.locator('.ecr-score-input');
   await fields.nth(12).focus();
   await page.evaluate(()=>{visualViewport.height=380;visualViewport.dispatchEvent(new Event('resize'));});
   await page.waitForFunction(()=>document.body.classList.contains('ecr-keyboard-open'));
   assert.ok((await page.locator('.main-area').boundingBox()).height<=380,'workspace shrinks to keyboard viewport');
   const scoreVisible=()=>{const r=document.activeElement.getBoundingClientRect();const h=document.querySelector('.topbar').getBoundingClientRect();return r.top>=h.bottom&&r.bottom<=380;};
   await page.waitForFunction(scoreVisible);
   await fields.nth(12).press('Enter');
   assert.equal(await fields.nth(13).evaluate(n=>n===document.activeElement),true,'Enter advances to next learner');
   await page.waitForFunction(scoreVisible);
   await fields.nth(13).press('Shift+Enter');
   assert.equal(await fields.nth(12).evaluate(n=>n===document.activeElement),true,'Shift+Enter moves to previous learner');
   await page.waitForFunction(scoreVisible);
   await page.evaluate(()=>{document.activeElement.blur();visualViewport.height=820;visualViewport.dispatchEvent(new Event('resize'));});
   await page.waitForFunction(()=>!document.body.classList.contains('ecr-keyboard-open')&&!document.body.style.getPropertyValue('--ecr-visible-height'));
   const scoreTable=page.locator('.ecr-score-scroll');
   await scoreTable.scrollIntoViewIfNeeded();
   const pinnedHeading=await scoreTable.evaluate(scroller=>{
    scroller.scrollTop=120;
    const heading=scroller.querySelector('thead th:nth-child(2)');
    const rect=heading.getBoundingClientRect();
    return {scrolled:scroller.scrollTop>0,heading:document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)?.closest('th')===heading};
   });
   assert.deepEqual(pinnedHeading,{scrolled:true,heading:true},'Draft term grade heading stays above scrolling grades');
   console.log('ECR keyboard viewport, score navigation and pinned grade heading passed');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
