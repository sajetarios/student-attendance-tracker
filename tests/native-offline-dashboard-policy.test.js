'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const policy=require('../public/offline-dashboard-policy.js');
const routing=require('../public/login-routing.js');
const roles=['SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER','GATE_KEEPER','PRINCIPAL','STUDENT','PARENT'];
test('all seven school roles use the canonical existing dashboard path',()=>{
  for(const role of roles){
    const route=policy.routeForRole(role);
    assert.equal(route,routing.destinationForRole(role));
    assert.ok(policy.matchesRoute(route,role));
    assert.ok(policy.workspaceForPath(route).roles.includes(role));
    for(const other of roles){
      if(routing.destinationForRole(other)!==route)assert.equal(policy.matchesRoute(route,other),false);
    }
  }
});
test('unknown or platform roles and noncanonical routes cannot select an offline workspace',()=>{
  for(const role of ['SUPER_ADMIN','ADMIN','teacher','__proto__',null,{},undefined])assert.equal(policy.routeForRole(role),null);
  for(const route of ['/api/auth/me','/portal.html?role=TEACHER','/portal.html#attendance','//evil.example/portal.html','__proto__','constructor','/offline-dashboard.html',null,{}]){
    assert.equal(policy.workspaceForPath(route),null);
    assert.equal(policy.matchesRoute(route,'TEACHER'),false);
  }
});
test('route policy is immutable and has no account authorization API',()=>{
  assert.deepEqual(Object.keys(policy).sort(),['matchesRoute','routeForRole','workspaceForPath']);
  assert.ok(Object.isFrozen(policy));
  assert.throws(()=>policy.workspaceForPath('/portal.html').roles.push('SUPER_ADMIN'),TypeError);
});
test('public shell is nonpersonal, fail-closed, and loads only allowlisted offline verification scripts',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../public/offline-dashboard.html'),'utf8');
  assert.match(html,/<meta name="attendigo-public-shell" content="native-dashboard-v1">/);
  assert.match(html,/<section id="offline-authorized-workspace" hidden aria-label="Authorized workspace"><\/section>/);
  assert.match(html,/stay locked until this device's offline authorization can be verified/);
  // Require an exact, ordered, local script allowlist. Reject inline code, extra
  // attributes, unmatched script tags, iframes, static inputs, storage references
  // and external origins, including when a new local dependency is introduced.
  assert.doesNotMatch(html,/<iframe\b|<input\b|localStorage|sessionStorage|https?:\/\//i);
  const scriptTags=[...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi)].map(m=>m[0]);
  assert.equal(scriptTags.length,[...html.matchAll(/<script\b/gi)].length);
  const scripts=scriptTags.map(tag=>{
    const match=tag.match(/^<script\s+src="(\/[^"]+)"\s+defer><\/script>$/);
    assert.ok(match,'unexpected script markup: '+tag);
    return match[1];
  });
  assert.deepEqual(scripts,[
    '/offline-dashboard-policy.js?v=1',
    '/offline-lease-crypto.js?v=1',
    '/offline-authorization-store.js?v=1',
    '/offline-snapshot-store.js?v=1',
    '/offline-qr-client.js?v=1',
    '/vendor/qrcode-browser.js',
    '/staff-precise-location.js?v=1',
    '/offline-lunch-presenter.js?v=1',
    '/offline-attendance.js?v=6',
    '/offline-dashboard-runtime.js?v=7'
  ]);
  assert.doesNotMatch(html,/href="\/offline-welcome\.html"/);
  assert.ok(fs.existsSync(path.join(__dirname,'../public/offline-dashboard-shell.css')));
});

const vm=require('node:vm');
const swSource=fs.readFileSync(path.join(__dirname,'../public/sw.js'),'utf8');
const origin='https://attendigo.test';
function workerHarness({network=async()=>{throw Error('offline');},shell=true,nativeShells=null}={}){
  const listeners=new Map(),matched=[],requests=[],added=[],writes=[];
  const cache={
    add:async url=>{added.push(url);},
    put:async(...args)=>{writes.push(args);}
  };
  const self={location:{origin},addEventListener:(name,fn)=>listeners.set(name,fn),skipWaiting:async()=>{}};
  const caches={open:async()=>cache,match:async url=>{
    matched.push(url);
    if(nativeShells && nativeShells[url]) return new Response(nativeShells[url]);
    if(shell&&url==='/offline-dashboard.html')return new Response('locked public dashboard shell');
    if(url==='/offline-welcome.html')return new Response('legacy recovery');
    if(url==='/student-qr-offline.html')return new Response('legacy student scanner');
  }};
  vm.runInNewContext(swSource,{self,caches,URL,Response,AbortController,setTimeout,clearTimeout,
    fetch:async(...args)=>{requests.push(args);return network(...args);}});
  async function navigate(route){
    let result;
    listeners.get('fetch')({request:{url:new URL(route,origin).href,mode:'navigate',method:'GET',headers:new Headers()},
      respondWith:p=>{result=p;}});
    return await result;
  }
  async function install(){
    let pending;
    listeners.get('install')({waitUntil:p=>{pending=p;}});
    await pending;
  }
  return {navigate,install,matched,requests,added,writes};
}
test('public dashboard shell, stylesheet and verification runtime are required before service worker activation',async()=>{
  const h=workerHarness();
  await h.install();
  for(const required of ['/offline-dashboard.html','/offline-dashboard-shell.css?v=2','/offline-dashboard-policy.js?v=1','/offline-lease-crypto.js?v=1','/offline-authorization-store.js?v=1','/offline-snapshot-store.js?v=1','/offline-qr-client.js?v=1','/vendor/qrcode-browser.js','/staff-precise-location.js?v=1','/offline-lunch-presenter.js?v=1','/offline-attendance.js?v=6','/offline-dashboard-runtime.js?v=7'])
    assert.ok(h.added.includes(required),'missing required asset '+required);
  for(const route of ['/portal.html','/principal.html','/parent-portal.html','/student-portal.html'])
    assert.ok(!h.added.includes(route));
});
test('all four canonical dashboard routes cold reopen into their cached native portal shell (or locked fallback if uncached)',async()=>{
  for(const route of ['/portal.html','/principal.html','/parent-portal.html','/student-portal.html']){
    const withNative=workerHarness({nativeShells:{[route]:'native static portal shell '+route}});
    assert.equal(await (await withNative.navigate(route)).text(),'native static portal shell '+route);
    assert.deepEqual(withNative.matched,[route]);
    assert.equal(withNative.requests[0][1].cache,'no-store');
    assert.equal(withNative.writes.length,0);

    const withoutNative=workerHarness();
    assert.equal(await (await withoutNative.navigate(route)).text(),'locked public dashboard shell');
    assert.deepEqual(withoutNative.matched,[route,'/offline-dashboard.html']);
    assert.equal(withoutNative.writes.length,0);
  }
});
test('server errors select the public shell but authorization denials remain authoritative',async()=>{
  for(const route of ['/principal.html','/parent-portal.html']){
    for(const status of [500,503]){
      const h=workerHarness({network:async()=>new Response('outage',{status})});
      assert.equal(await (await h.navigate(route)).text(),'locked public dashboard shell');
    }
    for(const status of [401,403,428,200]){
      const h=workerHarness({network:async()=>new Response('server response',{status})});
      assert.equal((await h.navigate(route)).status,status);
      assert.equal(h.matched.length,0);
      assert.equal(h.writes.length,0);
    }
  }
});
test('missing native shell fails closed instead of launching legacy recovery',async()=>{
  const h=workerHarness({shell:false});
  assert.match(await (await h.navigate('/principal.html')).text(),/Connection unavailable/);
  assert.match(await (await h.navigate('/student-portal.html')).text(),/Connection unavailable/);
  assert.match(await (await h.navigate('/portal.html')).text(),/Connection unavailable/);
  assert.equal(h.writes.length,0);
});
test('credential query on Principal dashboard is redirected before network access',async()=>{
  const h=workerHarness();
  const r=await h.navigate('/principal.html?password=example');
  assert.equal(r.status,303);
  assert.equal(h.requests.length,0);
  assert.equal(h.matched.length,0);
});

 test('main domain and PWA launch routes prefer cached login shell or locked fallback on outage and preserve 403 denials',async()=>{
  for(const route of ['/','/index.html','/portal-login.html','/offline-dashboard.html']){
    for(const network of [async()=>{throw Error('offline');},async()=>new Response('outage',{status:503})]){
      const h=workerHarness({network});
      assert.equal(await (await h.navigate(route)).text(),'locked public dashboard shell');
      assert.deepEqual(h.matched,route==='/offline-dashboard.html'?['/offline-dashboard.html']:['/portal-login.html','/offline-dashboard.html']);
    }
    const denied=workerHarness({network:async()=>new Response('denied',{status:403})});
    assert.equal((await denied.navigate(route)).status,403);
    assert.deepEqual(denied.matched,[]);
  }
});

 test('launch role discovery uses only a unique verified signed lease and never trusts arbitrary paths',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../public/offline-dashboard-runtime.js'),'utf8');
  const start=source.indexOf('  async function verifyRouteAuthorization(pathname)');
  const end=source.indexOf('  function friendlyItemType',start);
  assert.ok(start>=0&&end>start);
  let grants={};
  const verify=vm.runInNewContext(source.slice(start,end)+'\nverifyRouteAuthorization',{
    window:{AttendigoOfflineDashboardPolicy:policy,AttendigoOfflineAuthorizationStore:{authorize:async role=>grants[role]||null}},
    ROLE_LABELS:Object.fromEntries(roles.map(role=>[role,role]))
  });
  for(const role of roles){
    grants={[role]:{role,schoolId:'school',accountId:'account'}};
    for(const launch of ['/','/index.html','/portal-login.html','/offline-dashboard.html']){
      const result=await verify(launch);assert.equal(result.claims.role,role);assert.equal(result.route,policy.routeForRole(role));
    }
    assert.equal(await verify('/unrelated'),null);
  }
  grants={};assert.equal(await verify('/'),null);
  grants={TEACHER:{role:'TEACHER'},STUDENT:{role:'STUDENT'}};assert.equal(await verify('/'),null);
  grants={TEACHER:{role:'STUDENT'}};assert.equal(await verify('/'),null);
});

 test('all existing dashboard pages hydrate natively in-place without DOM replacement and session guard never routes to legacy tools',()=>{
  const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
  for(const name of ['portal.html','principal.html','student-portal.html','parent-portal.html']){
    const html=read(name);
    assert.match(html,/offline-inline\.js\?v=4/);
    assert.match(html,/offline-lifecycle\.js\?v=6/);
    assert.match(html,/attendance-sync-center\.js\?v=5/);
    assert.match(html,/id="connectionStatus"/);
  }
  const guard=read('session-guard.js'),inline=read('offline-inline.js');
  assert.doesNotMatch(guard,/\/(?:gate-offline|offline-welcome|offline-sheet|student-qr-offline)\.html/);
  assert.match(inline,/hydrateNative/);
  assert.doesNotMatch(inline,/child\.inert = true/);
  assert.doesNotMatch(inline,/attendigo-inline-offline/);
  assert.doesNotMatch(inline,/location\.(?:assign|replace)\(/);
  assert.doesNotMatch(inline,/setInterval\(/);
 });

 test('all seven roles expose Attendance Sync Center as primary indicator and sign-in never blocks navigation',()=>{
 const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
 for(const p of ['portal.html','principal.html','student-portal.html','parent-portal.html']) {
   assert.match(read(p),/id="connectionStatus"/);
   assert.match(read(p),/id="offlineDeviceReadiness"/);
 }
 assert.match(read('portal-login.html'),/offline-provisioning\.js\?v=2/);
 assert.doesNotMatch(read('portal-login.js'),/Preparing offline access/);
 assert.doesNotMatch(read('portal-login.js'),/setTimeout\(resolve, 5000\)/);
 assert.match(read('portal-login.js'),/tryRestoreVerifiedOfflinePortal/);
 });

 test('offline technical settings are mounted only for the verified school administrator role',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../public/offline-dashboard-runtime.js'),'utf8');
  assert.match(src,/const canViewDiagnostics = claims\.role === 'SCHOOL_ADMIN'/);
  assert.match(src,/const diagnosticsPanel = canViewDiagnostics \?/);
  assert.match(src,/const sideDiagBtn = canViewDiagnostics \?/);
  assert.match(src,/const botDiagBtn = canViewDiagnostics \?/);
  assert.match(src,/if \(diagnosticsContent\) diagnosticsContent\.replaceChildren/);
  assert.match(src,/readLegacyInventory\?\.\(claims\)/);
 });
