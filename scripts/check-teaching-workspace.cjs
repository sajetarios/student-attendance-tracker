'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium,webkit}=require('playwright');
const read=n=>fs.readFileSync(path.join(__dirname,'..','public',n),'utf8');
const html=read('portal.html');
async function checkQrShortcutLayering(browser, engineName) {
 const topbar=extract('<header class="topbar">','</header>');
 const scanner=extract('<section id="dashboardScanCta"','</section>');
 const manualHead=extract('<header class="manual-head"','</header>');
 const rosterBar=extract('<div class="student-roster-viewbar">','</div>');
 const cases=[['phone',390,844],['ipad-landscape',1366,886],['desktop',1440,900]];
 let checked=0;
 for(const [device,width,height] of cases) for(const theme of ['light','dark']) {
  const page=await browser.newPage({viewport:{width,height},hasTouch:device!=='desktop',isMobile:device==='phone'});
  try {
   // Use shipped markup, styles and placement code, with only a synthetic identity.
   const markup='<!doctype html><html class="attendigo-teacher-v3 attendigo-simple-workspace" data-simple-workspace-role="TEACHER"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="portal-page"><div class="portal-layout" data-attendigo-role="TEACHER">'+nav+'<main class="main-area">'+topbar+'<div class="content-wrap"><div aria-hidden="true" style="height:420px"></div><section id="schoolWorkspace"><div id="dashboardView" class="view-panel">'+intro+scanner+summary+'</div><section id="studentsView" class="view-panel teacher-directory-mode" hidden><div id="studentRosterPanel">'+rosterBar+'</div></section><section id="classAttendanceView" class="view-panel" hidden><div class="manual-folio">'+manualHead+'</div></section><div aria-hidden="true" style="height:1400px"></div></section></div></main></div></body></html>';
   await page.route('http://qr-layout.test/**',route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/api/auth/me')return route.fulfill({json:{user:{role:'TEACHER'}}});
    if(pathname==='/portal.html')return route.fulfill({contentType:'text/html',body:markup});
    return route.fulfill({status:404,body:''});
   });
   await page.goto('http://qr-layout.test/portal.html');
   await page.evaluate(sheets=>{for(const css of sheets){const style=document.createElement('style');style.textContent=css;document.head.append(style);}},styles);
   await page.evaluate(()=>{
    window.attendigoStaffIdentity=Promise.resolve({role:'TEACHER'});
    document.querySelector('#userDisplay').textContent='Synthetic Teacher Full Name';
    document.querySelector('#accountMenuName').textContent='Synthetic Teacher Full Name';
    document.querySelector('#accountMenuRole').textContent='TEACHER';
    document.querySelector('#syncHeaderLabel').textContent='Attendance sync';
    document.querySelector('#accountMenuButton').addEventListener('click',()=>{
     const menu=document.querySelector('#accountDropdown');menu.hidden=!menu.hidden;
     document.querySelector('#accountMenuButton').setAttribute('aria-expanded',String(!menu.hidden));
    });
   });
   for(const name of ['attendigo-role-workspaces.js','teacher-dashboard.js','dashboard-appearance.js','class-qr-dashboard-link.js'])await page.addScriptTag({content:read(name)});
   await page.waitForSelector('#classQrTeacherShortcut.is-dashboard-inline');
   await page.evaluate(theme=>window.DashboardAppearance.select(theme),theme);
   await page.locator('#accountMenuButton').click();
   for(const [view,host] of [['dashboardView','.dashboard-quick-buttons'],['studentsView','.student-roster-viewbar'],['classAttendanceView','.manual-head']]) {
    await page.evaluate(view=>{
     for(const id of ['dashboardView','studentsView','classAttendanceView'])document.getElementById(id).hidden=id!==view;
    },view);
    await page.waitForFunction(host=>document.querySelector(host)?.contains(document.querySelector('#classQrTeacherShortcut')),host);
    // Scroll the actual page scroller until the shortcut crosses a profile action.
    await page.evaluate(()=>{
     const shortcut=document.querySelector('#classQrTeacherShortcut');
     const action=document.querySelector('#settingsMenuButton');
     const main=document.querySelector('.main-area');
     const scroll=main.scrollHeight>main.clientHeight+1&&/auto|scroll/.test(getComputedStyle(main).overflowY)?main:document.scrollingElement;
     for(let i=0;i<3;i++)scroll.scrollTop+=shortcut.getBoundingClientRect().top-action.getBoundingClientRect().top;
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const probe=()=>page.evaluate(()=>{
     const shortcut=document.querySelector('#classQrTeacherShortcut');
     const menu=document.querySelector('#accountDropdown');
     const a=shortcut.getBoundingClientRect(),b=menu.getBoundingClientRect();
     const left=Math.max(a.left,b.left,0),right=Math.min(a.right,b.right,innerWidth);
     const top=Math.max(a.top,b.top,0),bottom=Math.min(a.bottom,b.bottom,innerHeight);
     const x=(left+right)/2,y=(top+bottom)/2;
     const hit=document.elementFromPoint(x,y);
     return {intersects:right-left>1&&bottom-top>1,menuOnTop:menu.contains(hit),shortcutOnTop:shortcut.contains(hit),x,y,hit:hit?.id||hit?.tagName,shortcut:{x:a.x,y:a.y,width:a.width,height:a.height},menu:{x:b.x,y:b.y,width:b.width,height:b.height}};
    });
    const result=await probe();
    const label=engineName+' '+device+' '+theme+' '+view;
    assert.ok(result.intersects,label+' must exercise a real menu/shortcut intersection '+JSON.stringify(result));
    assert.ok(result.menuOnTop,label+' profile menu must receive pointer hits above Class QR Attendance '+JSON.stringify(result));
    // A tap on the overlap must reach the menu, without opening the QR page.
    await page.evaluate(()=>{
     window.__qrMenuHit=false;
     document.querySelector('#accountDropdown').addEventListener('pointerdown',()=>{window.__qrMenuHit=true;},{once:true});
    });
    await page.mouse.click(result.x,result.y);
    assert.equal(await page.evaluate(()=>window.__qrMenuHit),true,label+' menu pointer interaction');
    checked++;
   }
  } finally {await page.close();}
 }
 console.log(engineName+' Class QR shortcut/profile menu: '+checked+' viewport, theme and inline-placement hit tests passed');
}
function extract(start,end){const i=html.indexOf(start),j=html.indexOf(end,i);assert.ok(i>=0&&j>i,start);return html.slice(i,j+end.length);}
const intro=extract('<header class="ax-workspace-intro"','</header>'),summary=extract('<section class="surface-card learner-summary-card"','</section>'),nav=extract('<aside class="sidebar"','</aside>');
const styles=[...html.split('</head>')[0].matchAll(/<link\b[^>]*href="\/([^"?]+\.css)(?:\?[^"]*)?"[^>]*>|<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m=>(m[1]?read(m[1]):m[2]).replace(/@import\s+[^;]+;/g,''));
(async()=>{for(const engine of [chromium,webkit].filter(engine=>!process.env.PLAYWRIGHT_BROWSER||engine.name()===process.env.PLAYWRIGHT_BROWSER)){const browser=await engine.launch();try{await checkQrShortcutLayering(browser,engine.name());for(const width of [320,390,430,768,1440]){
 const page=await browser.newPage({viewport:{width,height:900},isMobile:width<800,hasTouch:width<800});try{
 await page.setContent('<!doctype html><html class="attendigo-teacher-v3 attendigo-simple-workspace" data-simple-workspace-role="TEACHER"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="portal-page"><div class="portal-layout" data-attendigo-role="TEACHER">'+nav+'<main class="main-area"><div class="content-wrap"><div id="dashboardView">'+intro+'<section id="dashboardScanCta">Scanner</section>'+summary+'</div></div></main></div></body></html>');
 await page.evaluate(s=>{for(const css of s){const e=document.createElement('style');e.textContent=css;document.head.append(e);}},styles);
 await page.evaluate(()=>{window.attendigoStaffIdentity=Promise.resolve({role:'TEACHER'});document.querySelector('#sidebar').classList.add('open');document.getElementById('learnerTotal').textContent='128';document.getElementById('learnerPresent').textContent='64';});
 await page.addScriptTag({content:read('attendigo-adaptive-palette.js')});
 await page.addScriptTag({content:read('attendigo-role-workspaces.js')});
 await page.waitForSelector('#dashboardView[data-ax-teaching-day]');
 await page.addScriptTag({content:read('teacher-dashboard.js')});
 await page.waitForSelector('.teacher-v3-hero');
 await page.addScriptTag({content:read('teacher-dashboard.js')});
 assert.equal(await page.locator('.teacher-v3-hero').count(),1);
 assert.equal(await page.locator('#axTeachingProgress').count(),1);
 assert.equal(await page.locator('.teacher-v3-progress').count(),0);
 assert.equal(await page.locator('.teacher-v3-metric-icon').count(),4);
 // The palette paints on animation frames and existing navigation CSS transitions color.
 // Wait for the real computed colors to converge, rather than sampling mid-transition.
 await page.waitForFunction(()=>{const nav=document.getElementById('dashboardNav'),icon=nav?.querySelector('.nav-icon');return icon?.hasAttribute('data-ap-icon')&&getComputedStyle(nav).color===getComputedStyle(icon).color;});
 const result=await page.evaluate(()=>{
  const cards=[...document.querySelectorAll('#learnerSummaryCard .learner-metric')];
  const nav=document.getElementById('dashboardNav'),icon=nav.querySelector('.nav-icon');
  const rail=document.getElementById('sidebar'),main=document.querySelector('.main-area');
  return {
   colors:cards.map(c=>getComputedStyle(c).backgroundImage),
   ink:getComputedStyle(nav).color,icon:getComputedStyle(icon).color,
   cutouts:['::before','::after'].map(p=>getComputedStyle(nav,p).content),
   activeBorder:getComputedStyle(nav).boxShadow,railBg:getComputedStyle(rail).backgroundColor,
   mainBg:getComputedStyle(main).backgroundColor,activeBg:getComputedStyle(nav).backgroundColor,
   overflow:cards.some(c=>c.scrollWidth>c.clientWidth+1),
   order:[document.querySelector('.teacher-v3-hero'),document.getElementById('learnerSummaryCard')].map(c=>Number(getComputedStyle(c).order)),
   progress:document.querySelector('.ax-progress-ring strong').textContent
  };
 });
 assert.equal(new Set(result.colors).size,4,JSON.stringify(result));
 assert.ok(result.colors.every(c=>c.includes('gradient')));
 assert.equal(result.ink,result.icon);
 assert.deepEqual(result.cutouts,['""','""']);
 assert.equal(result.activeBorder,'none');
 if(width>860)assert.equal(result.activeBg,result.mainBg);
 assert.notEqual(result.railBg,result.mainBg);
 assert.ok(result.order[0]<result.order[1],'Teaching actions precede attendance metrics');
 assert.equal(result.progress,'50%');
 assert.equal(result.overflow,false,JSON.stringify(result));
 const changed=await page.evaluate(()=>{
  const card=document.querySelector('.learner-metric');
  const before=getComputedStyle(card).backgroundImage;
  window.AttendigoPalette.apply('#a32a70');
  return {before,after:getComputedStyle(card).backgroundImage,sidebar:getComputedStyle(document.getElementById('sidebar')).backgroundColor};
 });
 assert.notEqual(changed.before,changed.after);
 assert.equal(changed.sidebar,'rgb(163, 42, 112)');
 assert.notEqual(changed.sidebar,result.railBg);
 await page.addScriptTag({content:read('dashboard-icons.js')});
 const icons=await page.evaluate(()=>{
  const ids=['#dashboardNav','button[data-nav-group="people"]','#schedulesNav','#classAttendanceNav','#classroomToolkitNav','#studentsNav'];
  const calendar=document.querySelector('#schedulesNav');
  calendar.parentElement.prepend(calendar);
  calendar.hidden=false;
  return ids.map(id=>{
   const host=document.querySelector(id+' .nav-icon');
   const svg=host.querySelector('svg.ui-icon');
   const style=getComputedStyle(svg);
   const shape=getComputedStyle(svg.firstElementChild);
   return {id,name:host.dataset.iconName,glass:getComputedStyle(host).backgroundImage.includes('data:image/svg+xml') && style.opacity==='0',width:style.width,stroke:shape.stroke,fill:shape.fill};
  });
 });
 assert.equal(new Set(icons.map(icon=>icon.name)).size,icons.length,JSON.stringify(icons));
 for(const icon of icons){
  assert.ok(icon.glass && icon.width==='17px', JSON.stringify(icon));
  assert.notEqual(icon.stroke,'none',JSON.stringify(icon));
  if(icon.id==='#schedulesNav')assert.notEqual(icon.fill,icon.stroke,JSON.stringify(icon));
 }
 // Test the actual teacher component plus the independent role-specific hosts.
 await page.evaluate(()=>{
  const card=document.createElement('section');
  card.id='quickActionsCard';
  card.innerHTML='<span class="planner-dashboard-icon" data-ui-icon="calendar"></span><span class="attendigo-memo-icon">'+window.DashboardIcons.html('file-text')+'</span>';
  document.getElementById('dashboardView').append(card);
  window.attendigoStaffIdentity=Promise.resolve({role:'TEACHER'});
 });
 await page.addScriptTag({content:read('teacher-teaching-overview.js')});
 const artwork=await page.evaluate(async shortcuts=>{
  const fixture=document.createElement('div');
  fixture.innerHTML=shortcuts+
   '<div class="principal-nav-item"><span class="principal-nav-icon" data-ui-icon="file-chart"></span></div>'+
   '<div data-metric="late"><span class="student-summary-icon"><svg></svg></span></div>'+
   '<div class="ax-page-links"><span class="workspace-control-icon" data-ui-icon="users"></span></div>'+
   '<span class="platform-icon" data-ui-icon="building"></span><span class="dh-shortcut-icon" data-ui-icon="calendar"></span>'+
   '<span class="dashboard-open-scanner-icon" data-ui-icon="scan"></span>';
  document.body.append(fixture);
  window.DashboardIcons.render();
  const readArt=async node=>{
   const url=getComputedStyle(node).backgroundImage;
   if(!url.includes('data:image/svg+xml')||getComputedStyle(node.querySelector('svg')).opacity!=='0')throw Error(node.outerHTML);
   const image=new Image();
   image.src=url.slice(5,-2);
   await image.decode();
   return url;
  };
  const teacher=await Promise.all([...document.querySelectorAll('#quickActionsCard :is(.teacher-today-symbol,.planner-dashboard-icon,.attendigo-memo-icon)')].map(readArt));
  const other=await Promise.all([...fixture.querySelectorAll('[data-ui-icon],.student-summary-icon')].map(readArt));
  fixture.remove();
  return [teacher.length,new Set(teacher).size,other.length,new Set(other.slice(0,4)).size];
 },extract('<nav class="admin-workspace-shortcuts"','</nav>'));
 assert.deepEqual(artwork,[5,5,10,4]);
 console.log(engine.name(),width,'distinct glass menu icons and first-row calendar passed');
 }finally{await page.close();}
 }}finally{await browser.close();}console.log(engine.name()+' teaching dashboard colors, menu contrast, responsive cards and live data bindings passed');}})().catch(e=>{console.error(e);process.exitCode=1;});
