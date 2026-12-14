'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assertCachedAsset}=require('./support/asset-contract');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('public/attendigo-sidebar-adaptive.js','utf8');
const css=fs.readFileSync('public/attendigo-sidebar-adaptive.css','utf8');
const refresh=fs.readFileSync('public/attendigo-brand-refresh.css','utf8');
const html=fs.readFileSync('public/portal.html','utf8');
const worker=fs.readFileSync('public/sw.js','utf8');
const light=fs.readFileSync('public/assets/attendigo-wordmark-on-light.svg','utf8');
const dark=fs.readFileSync('public/assets/attendigo-wordmark-on-dark.svg','utf8');
const symbol=fs.readFileSync('public/assets/attendigo-symbol-transparent.svg','utf8');
const lum=c=>c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
const ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
const rgb=s=>s.match(/\d+/g).map(Number);
function harness(){
  const logo={src:'/assets/attendigo-wordmark-on-dark.svg?v=2',getAttribute(name){return name==='src'?this.src:null}};
  const extraLogo={remove(){this.removed=true}};
  const brand={querySelector:()=>logo,querySelectorAll:()=>[logo,extraLogo]};
  const props={},sidebar={querySelector:()=>brand,dataset:{},style:{setProperty:(k,v)=>{props[k]=v}}};
  const root={className:'',getAttribute:()=>mode};
  const sync={click(){this.clicked=true}};
  const document={documentElement:root,getElementById:id=>id==='sidebar'?sidebar:id==='connectionStatus'?sync:id==='sidebarSyncStatus'?{addEventListener:(type,fn)=>{syncAction=fn}}:null,addEventListener(){}};
  let mode='light',bg='rgb(0,0,0)',gradient='none',callback,syncAction;
  vm.runInNewContext(source,{document,window:{addEventListener(){}},
    MutationObserver:class{constructor(fn){callback=fn}observe(){}},
    requestAnimationFrame:fn=>fn(),
    getComputedStyle:()=>({backgroundColor:bg,backgroundImage:gradient})
  });
  return {logo,extraLogo,sidebar,props,sync,
    setBackground(value,gradientValue='none'){bg=value;gradient=gradientValue;callback()},
    setTheme(value){mode=value;callback()},
    syncClick(){syncAction?.()}
  };
}
test('school-selected sidebar colors preserve accessible navigation and the original transparent symbol',()=>{
 const h=harness();
 for(const mode of ['light','dark']){
  h.setTheme(mode);
  for(let r=0;r<=255;r+=51)for(let g=0;g<=255;g+=51)for(let b=0;b<=255;b+=51){
    h.setBackground('rgb('+r+','+g+','+b+')');
    const bg=[r,g,b],vars=h.props;
    assert.ok(ratio(bg,rgb(vars['--side-ink']))>=4.5-1e-3);
    assert.ok(ratio(bg,rgb(vars['--side-muted']))>=4.5-.04);
    assert.ok(ratio(bg,rgb(vars['--side-border']))>=3-.03);
    for(const state of ['selected','hover'])assert.ok(ratio(rgb(vars['--side-'+state]),rgb(vars['--side-'+state+'-ink']))>=4.5-1e-3);
    const expected='/assets/attendigo-symbol-transparent.svg?v=2';
    assert.equal(h.logo.src,expected);
  }
 }
 assert.equal(h.logo.alt,'Attendigo — Every learner counts.');
 assert.equal(h.extraLogo.removed,true);
});
test('contrasting gradient colors trigger a neutral brand backing without recoloring school emblem',()=>{
 const h=harness();
 h.setBackground('rgb(15,34,56)','linear-gradient(120deg, rgb(15,34,56), rgb(255,248,238))');
 assert.equal(h.sidebar.dataset.logoBacked,'true');
 assert.match(css,/#sidebarSchoolMark img/);
 assert.match(css,/filter:none!important/);
 assert.match(css,/object-fit:contain!important/);
 assert.ok(!source.includes('sidebarSchoolMark'));
});
test('official branded SVG wrappers embed local artwork without loading external images',()=>{
 for(const asset of [light,dark,symbol]){
  assert.match(asset,/^<svg[^>]*role="img"/);
  assert.match(asset,/<image[^>]*href="data:image\/(?:jpeg|webp);base64,/);
  assert.doesNotMatch(asset,/href="https?:\/\//);
  assert.doesNotMatch(asset,/<rect[^>]*fill=/);
 }
 assert.match(symbol,/data:image\/webp;base64,/);
 assert.equal(light,dark,'The current approved wordmark artwork matches between themes');
});
test('sidebar is card-free, compact, and keeps other portals branded with their existing surfaces',()=>{
 assert.match(html,/id="sidebarSchoolMark"/);
 assert.match(html,/id="sidebarSchoolName"/);
 assertCachedAsset(html,worker,'assets/attendigo-official-emblem.svg',{minimumVersion:5});
 assert.match(css,/attendigo-brand \{/);
 assert.match(css,/background:transparent!important/);
 assert.match(css,/side-primary-height:44px/);
 assert.match(css,/side-child-height:40px/);
 assert.match(css,/-webkit-line-clamp:3/);
 assert.match(css,/prefers-reduced-motion:reduce/);
 assert.match(refresh,/:not\(#sidebar > \.attendigo-brand\)/);
 assert.match(html,/id="peopleNavChildren"/);
 assert.match(html,/aria-controls="academicNavChildren"/);
});
test('sidebar sync shortcut is removed, while topbar Sync Center and offline sync remain',()=>{
 assert.doesNotMatch(html,/id="sidebarSyncStatus"|Attendance sync status/);
 assert.doesNotMatch(source,/sidebarSyncStatus/);
 assert.match(html,/id="connectionStatus"[^>]*aria-controls="attendanceSyncDialog"/);
 assert.match(html,/src="\/attendance-sync-center\.js\?v=6"/);
 assert.match(html,/src="\/offline-attendance\.js\?v=8"/);
 assert.doesNotMatch(css,/#sidebar\.sidebar \.sidebar-status/);
 assert.ok(!html.includes('Connected to local server'));
});
test('the service worker caches the deployed variants and correct versioned sidebar assets',()=>{
 const assets=['/attendigo-sidebar-adaptive.css?v=21','/attendigo-sidebar-adaptive.js?v=9',
 '/attendigo-brand-refresh.css?v=5','/assets/attendigo-wordmark-on-light.svg?v=5',
 '/assets/attendigo-wordmark-on-dark.svg?v=5','/assets/attendigo-official-emblem.svg?v=5'];
 for(const asset of assets)assert.ok(worker.includes(JSON.stringify(asset)),asset);
 for(const asset of [assets[0],assets[1],assets[2],assets[5]])assert.ok(html.includes(asset),asset);
 assert.ok(Number(worker.match(/const CACHE = "attendigo-v(\d+)-/)[1]) >= 167, 'PWA cache version must include removal of sidebar sync shortcut');
});

test('sidebar elements inherit portal visibility throughout session and offline authorization',()=>{
 assert.doesNotMatch(css,/visibility\s*:\s*visible/);
 assert.match(css,/#sidebar\.sidebar > \.attendigo-brand img\.attendigo-logo \{[^}]*visibility:inherit!important/);
 assert.ok(worker.includes('"/attendigo-sidebar-adaptive.css?v=20"'), 'previously cached portal shell retains its stylesheet');
});

test('collapsed desktop sidebar hides nested icons and expands when a group is selected',()=>{
 assert.match(css,/sidebar-collapsed #sidebar\.sidebar \.nav-submenu/);
 assert.match(css,/display:none!important/);
 assert.match(source,/sidebar\.addEventListener\?\.\('click'/);
 assert.match(source,/classList\.remove\('sidebar-collapsed'\)/);
 assert.match(html,/attendigo-sidebar-adaptive\.css\?v=21/);
 assert.match(worker,/attendigo-sidebar-adaptive\.js\?v=9/);
});

test('desktop sidebar migration keeps a labeled default with compact uniform icons',()=>{
 assert.match(css,/side-primary-height:44px/);
 assert.ok(html.includes('/attendigo-sidebar-adaptive.css?v=21'));
 assert.ok(worker.includes('/attendigo-sidebar-adaptive.css?v=21'));
});

test('tablet drawer never inherits collapsed rail labels or centered item alignment',()=>{
 assert.match(css, /@media\(max-width:860px\)[\s\S]*?sidebar-collapsed #sidebar\.sidebar :is\(\.nav-label,\.nav-chevron\)/);
 assert.match(css, /justify-content:flex-start!important/);
 assert.match(css, /nav-submenu:not\(\[hidden\]\)/);
 assert.ok(html.includes('attendigo-sidebar-adaptive.css?v=21'));
 assert.ok(worker.includes('attendigo-sidebar-adaptive.css?v=21'));
});

test('expanded staff navigation is default, with accessible labeled desktop menus',()=>{
 const portal=fs.readFileSync('public/portal.js','utf8');
 assert.match(portal,/setSidebarCollapsed\(false\);/);
 assert.doesNotMatch(portal,/localStorage\.getItem\('attendance-sidebar-collapsed-v2'\)/);
 assert.match(css,/grid-template-columns:244px minmax\(0,1fr\)!important/);
 assert.match(css,/grid-template-columns:64px minmax\(0,1fr\)!important/);
 assert.match(css,/sidebar\.sidebar \.nav-item\.active/);
 assert.ok(worker.includes('/attendigo-sidebar-adaptive.css?v=21'));
 assertCachedAsset(html,worker,'portal.js',{minimumVersion:203});
});

// iPad Safari can display a desktop-width layout while its browser bars reduce the
// visible viewport. Keep the School Settings links reachable by touch scrolling.
test('tablet landscape sidebar uses the dynamic viewport with independent touch scrolling',()=>{
  const start=css.indexOf('@media(min-width:861px){');
  assert.ok(start>=0, 'desktop sidebar breakpoint must exist');
  const desktop=css.slice(start,start+500);
  assert.ok(desktop.includes('height:100dvh!important'));
  assert.ok(desktop.includes('max-height:100dvh!important'));
  assert.ok(desktop.includes('min-height:0!important'));
  assert.ok(css.includes('-webkit-overflow-scrolling:touch'));
  assert.ok(css.includes('overscroll-behavior-y:contain'));
  assert.ok(css.includes('@media(max-width:860px){'));
  assert.ok(html.includes('/attendigo-sidebar-adaptive.css?v=21'));
  assert.ok(worker.includes('"/attendigo-sidebar-adaptive.css?v=21"'));
});
