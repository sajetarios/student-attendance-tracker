'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const ui=fs.readFileSync('public/staff-ob-ui.js','utf8');
const portal=fs.readFileSync('public/portal.html','utf8');
const sw=fs.readFileSync('public/sw.js','utf8');
const routes=fs.readFileSync('staff-ob-routes.js','utf8');
test('staff OB portal view initializes only for authorized roles and uses same-origin credentials',()=>{
 assert.match(ui,/\['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'\]\.includes\(user\?\.role\)/);
 assert.match(ui,/window\.attendigoStaffIdentity\?\.then\(init\)/);
 assert.match(ui,/officialBusinessView/);
 assert.match(portal,/id="officialBusinessView"/);
 assert.match(portal,/id="officialBusinessNav"/);
 assert.match(ui,/credentials:'same-origin',cache:'no-store'/);
 assert.match(ui,/await window\.AppDialog\.prompt/);
 assert.doesNotMatch(ui,/window\.(?:prompt|confirm|alert)\s*\(/);
 assert.match(ui,/maxLength:1000/);
 assert.match(ui,/if\(note===null\)return/);
 assert.match(ui,/\{decision,note\}/);
 assert.match(ui,/finally\{busy=false;controls\.forEach/);
 assert.match(ui,/staff-ob-coverage/);
 assert.match(ui,/form\.reportValidity\(\)/);
 assert.match(ui,/const toManilaIso=s=>/);
 const obAsset=portal.match(/staff-ob-ui\.js\?v=(\d+)/);
 assert.ok(obAsset&&Number(obAsset[1])>=11);
 assert.ok(sw.includes('/'+obAsset[0]));
});
test('substitute picker uses department-filtered names instead of manual user IDs',()=>{
 assert.ok(ui.includes("basePath+'/substitutes'"));
 assert.match(ui,/Select a department teacher/);
 assert.match(ui,/Send coverage request/);
 assert.doesNotMatch(ui,/Enter the active teacher user ID/);
});
test('OB UI escapes API-provided fields and does not store private data in browser storage',()=>{
 assert.match(ui,/const esc=s=>/);
 assert.match(ui,/esc\(ob\.purpose\)/);
 assert.match(ui,/esc\(ob\.staffName/);
 assert.match(ui,/esc\(coverage\.periodName/);
 assert.doesNotMatch(ui,/localStorage|sessionStorage|innerHTML\s*=\s*[^\n]*\bdata\.coverage/);
});
test('OB write routes require role checks and audit all approval and substitute decisions',()=>{
 for(const value of ['STAFF_OB_SUBMITTED','STAFF_OB_RECOMMENDED','STAFF_OB_APPROVED',
  'STAFF_OB_AFFECTED_CLASSES_FLAGGED','STAFF_OB_SUBSTITUTE_ASSIGNED'])
  assert.ok(routes.includes(value),value);
 assert.match(routes,/pg_advisory_xact_lock/);
 assert.match(routes,/o.department_id=\$4/);
 assert.match(routes,/status='PENDING_ADMIN'/);
});

test('Principal approvals use server authority and explicit physical-signature confirmation',()=>{
 const principal=fs.readFileSync('public/principal-dashboard.js','utf8');
 const html=fs.readFileSync('public/principal.html','utf8');
 assert.match(principal,/\/api\/principal\/ob-approvals/);
 assert.match(principal,/signedAuthorization:approving/);
 assert.match(html,/id="principalObApprovalList"/);
 assert.match(html,/id="principalObHistory"/);
 assert.doesNotMatch(ui,/action\('Approve',\(\)=>decide\('decide'/);
 assert.match(routes,/requireSchoolRoles\('PRINCIPAL'\)/);
});


test('OB completion uses native time input and preserves canonical Philippine time',()=>{
 const vm=require('node:vm');
 const source=ui.slice(ui.indexOf(' const displayClock='),ui.indexOf(' const call='));
 const {displayClock,parseClock,completionTimestamp,completionChanged,completionPayload}=vm.runInNewContext(source+';({displayClock,parseClock,completionTimestamp,completionChanged,completionPayload})');
 for(const [stored,display] of [['00:00','12:00 AM'],['12:00','12:00 PM'],['17:45','5:45 PM'],['08:05','8:05 AM']]){
  assert.equal(parseClock(stored),stored);assert.equal(displayClock(stored),display);
  assert.equal(completionTimestamp('2026-12-02',stored),'2026-12-02T'+stored+':00+08:00');
 }
 for(const invalid of ['5:45 PM','24:00','08:60','8:05',''])assert.equal(parseClock(invalid),null);
 assert.equal(completionTimestamp('2026-02-30','08:05'),null);
 assert.equal(completionChanged('2026-12-02T17:45:00+08:00','2026-12-02T09:45:00Z'),false);
 assert.equal(completionChanged('2026-12-02T17:44:00+08:00','2026-12-02T09:45:00Z'),true);
 const base={date:'2026-12-02',time:'17:45',returnDisposition:'HOME',reason:'',reference:''};
 for(const evidenceStatus of ['AVAILABLE','SUBMITTED','PENDING']){
  const payload=completionPayload({...base,evidenceStatus});
  assert.equal(payload.completedAt,'2026-12-02T17:45:00+08:00');
  assert.equal(payload.reason,'');
  assert.equal(payload.reference,'');
  assert.equal(payload.returnDisposition,'HOME');
  assert.equal(payload.evidenceStatus,evidenceStatus);
 }
 assert.equal(completionPayload({...base,evidenceStatus:'SUBMITTED',reference:'COA-123'}).reference,'COA-123');
 assert.match(ui,/name:'time',label:'Actual completion time',inputType:'time',required:true/);
 assert.match(ui,/completionChanged\(completionTimestamp\(values.date,values.time\),ob.endsAt\)/);
 assert.match(ui,/Document reference \(optional\)/);
 const dialog=fs.readFileSync('public/app-dialog.js','utf8');
 assert.match(dialog,/\['text','number','email','tel','date','time','password'\]/);
 assert.match(dialog,/inputType === 'time'\) control.step = '60'/);
 assert.match(dialog,/fieldConfig.fullWidth/);
 for(const asset of ['app-dialog.js','app-dialog.css','staff-ob-ui.js']){
  const uri=portal.match(new RegExp('/'+asset.replace('.','\\.')+'\\?v=\\d+'))[0];
  assert.ok(sw.includes(JSON.stringify(uri)),uri);
 }
});

test('compact OB inbox pages matching requests and keeps coverage lazy',()=>{
 const vm=require('node:vm');
 const start=ui.indexOf(' const OB_PAGE_SIZE=');
 const end=ui.indexOf(' async function init(user)',start);
 const source=ui.slice(start,end);
 const {matchesOb,pageSlice,dateRange,classDate}=vm.runInNewContext(source+';({matchesOb,pageSlice,dateRange,classDate})',{date:value=>String(value)});
 const items=Array.from({length:37},(_,i)=>({staffName:'Teacher '+i,purpose:i%2?'Seminar':'Meeting',destination:'School',status:i%3?'APPROVED':'PENDING_HEAD',startsAt:'2026-12-02T08:28:00+08:00',endsAt:'2026-12-02T10:28:00+08:00'}));
 assert.equal(pageSlice(items,0).rows.length,12);
 assert.equal(pageSlice(items,2).rows.length,12);
 assert.equal(pageSlice(items,99).rows.length,1);
 assert.equal(pageSlice([],5).current,0);
 assert.equal(items.filter(ob=>matchesOb(ob,'pending','')).length,13);
 assert.equal(items.filter(ob=>matchesOb(ob,'all','seminar school')).length,18);
 assert.equal(items.filter(ob=>matchesOb(ob,'all','2026-12-02')).length,37);
 assert.equal(matchesOb({...items[1],completionStatus:'VERIFIED'},'completed',''),true);
 assert.match(dateRange(items[0].startsAt,items[0].endsAt),/8:28.*10:28/);
 assert.doesNotMatch(classDate('2026-12-02T00:00:00.000Z'),/T00:00/);
 assert.match(ui,/createElement\('details'\)/);
 assert.match(ui,/item.addEventListener\('toggle'/);
 assert.match(ui,/if\(!item.open\|\|item.hidden\)return/);
 assert.match(ui,/if\(other!==item\)other.open=false/);
 assert.doesNotMatch(ui,/requests.indexOf\(ob\)<10|indexOf\(ob\)<8/);
 assert.match(ui,/if\(previewMode&&kind==='recommend'&&decision==='RECOMMEND'&&!previewReady\)/);
});

test('OB Management Center, conflict resolution UI, clickable DH KPIs, and current assets stay synchronized',()=>{
 const {assertCachedAsset,assertCacheRevisionAtLeast}=require('./support/asset-contract');
 const principalHtml=fs.readFileSync('public/principal.html','utf8');
 const principalJs=fs.readFileSync('public/principal-dashboard.js','utf8');
 const dhJs=fs.readFileSync('public/department-workspace.js','utf8');
 const dialogJs=fs.readFileSync('public/app-dialog.js','utf8');
 const obCss=fs.readFileSync('public/staff-ob.css','utf8');
 // 6 clickable KPI summary cards in Principal & Staff OB Management Center
 assert.match(principalHtml,/id="principalObSummaryGrid"/);
 assert.match(principalHtml,/id="principalObSearch"/);
 for(const key of ['pending_authorization','pending_recommendation','pending_completion','coverage_required','needs_resolution','completed']){
  assert.ok(principalHtml.includes('data-ob-filter="'+key+'"'),key);
  assert.ok(ui.includes('data-ob-filter="'+key+'"'),key);
 }
 // Conflict resolution actions and completion evidence checkbox
 assert.match(principalJs,/Resolve schedule conflict/);
 assert.match(principalJs,/amendObAuthorization/);
 assert.match(principalJs,/documentPrincipalCoverage/);
 assert.match(principalJs,/evidenceVerified/);
 assert.match(principalJs,/Review OB & coverage/);
 // Staff OB UI conflict card, deep-link listener, elapsed coverage documentation, non-destructive errors
 assert.match(ui,/official-business:focus/);
 assert.match(ui,/ob-conflict-card/);
 assert.match(ui,/Record class outcome/);
 assert.match(ui,/Previously loaded records remain visible below/);
 // Clickable Department Head KPI cards
 assert.match(dhJs,/id="dhPendingObCard"/);
 assert.match(dhJs,/id="dhUncoveredClassesCard"/);
 assert.match(dhJs,/official-business:focus/);
 // Shared dialog supports summary items, conflict banners, checkbox, and mobile visualViewport sizing
 assert.match(dialogJs,/summaryItems/);
 assert.match(dialogJs,/conflictBanner/);
 assert.match(dialogJs,/visualViewport/);
 // Responsive OB CSS + light/dark support
 assert.match(obCss,/\.ob-summary-grid/);
 assert.match(obCss,/\.ob-conflict-card/);
 assert.match(obCss,/html\[data-ui-theme="dark"\]/);
 // Service worker >= v542 and versioned assets across portal.html and principal.html stay synchronized
 assertCacheRevisionAtLeast(sw,542);
 assertCachedAsset(portal,sw,'staff-ob.css',{minimumVersion:6});
 assertCachedAsset(portal,sw,'staff-ob-ui.js',{minimumVersion:20});
 assertCachedAsset(portal,sw,'department-workspace.js',{minimumVersion:7});
 assertCachedAsset(portal,sw,'app-dialog.css',{minimumVersion:6});
 assertCachedAsset(portal,sw,'app-dialog.js',{minimumVersion:5});
 assertCachedAsset(portal,sw,'class-coverage-requests.js',{minimumVersion:2});
 assertCachedAsset(portal,sw,'class-coverage-requests.css',{minimumVersion:2});
 assertCachedAsset(principalHtml,sw,'staff-ob.css',{minimumVersion:6});
 assertCachedAsset(principalHtml,sw,'principal-dashboard.js',{minimumVersion:34});
 assertCachedAsset(principalHtml,sw,'app-dialog.css',{minimumVersion:6});
 assertCachedAsset(principalHtml,sw,'app-dialog.js',{minimumVersion:5});
 assert.ok(sw.includes("'/staff-ob.css'"));
 assert.ok(sw.includes("'/department-workspace.js'"));
 assert.ok(sw.includes("'/class-coverage-requests.js'"));
 assert.ok(sw.includes("'/class-coverage-requests.css'"));
});

