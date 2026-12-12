'use strict';
const {assertCacheRevisionAtLeast,assertCachedAsset}=require('./support/asset-contract');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..','public',p),'utf8');
const html=read('portal.html'),admin=read('admin-request-notifications.js'),portal=read('portal.js');
const universal=read('universal-notifications.js'),css=read('admin-approval-navigation.css'),sw=read('sw.js');
test('single visible bell in header, existing approval badges and APIs preserved',()=>{
 assert.match(universal,/class="universal-bell"/);
 assert.match(admin,/wrap\.classList\.add\('admin-approval-sidebar-owned'\)/);
 assert.match(admin,/wrap\.hidden=true/);
 assert.match(css,/#adminNotificationWrap\.admin-approval-sidebar-owned\{display:none!important\}/);
 for(const id of ['adminRequestsNavBadge','adminNotificationCount','adminStudentRequestCount','adminGuardianRequestCount','adminPhotoRequestCount','adminProgramRequestCount']){
  assert.match(html,new RegExp('id="'+id+'"'));
 }
 assert.match(admin,/\/api\/student-portal\/requests/);
 assert.match(admin,/\/api\/guardians\/requests/);
 assert.match(admin,/\/api\/photos\/requests/);
 assert.match(admin,/\/api\/special-programs\/requests/);
});
test('original approval review UI is moved into sidebar-owned workspace not deleted',()=>{
 for(const id of ['adminApprovalSidebarPanel','adminNotificationPanel','adminPhotoReview','adminPhotoReviewList','adminStudentRequestsShortcut','adminGuardianRequestsShortcut','adminProgramRequestsShortcut','adminPhotoRequestsShortcut']){
  assert.match(html,new RegExp('id="'+id+'"'));
 }
 assert.match(admin,/inboxHost\.append\(panel\)/);
 assert.match(admin,/photoApi\('/);
 assert.match(admin,/window\.AttendigoGuardian\?\.openApprovals/);
 assert.match(admin,/attendigo:open-approval-inbox/);
 assert.match(portal,/attendigo:open-approval-inbox/);
});
test('sidebar remains school admin-only; deep links and notification center stay distinct',()=>{
 assert.match(portal,/requestsApprovalsNav'\)\.hidden = !admin/);
 assert.match(portal,/if \(user\?\.role !== 'SCHOOL_ADMIN'\) return;/);
 assert.match(portal,/params\.get\('panel'\) === 'requests'/);
 assert.match(universal,/\/api\/notifications/);
 assert.match(admin,/__attendigoVerifiedSession\?\.user\?\.role==='SCHOOL_ADMIN'/);
});
test('no permission, attendance or OB logic changes in this UI release',()=>{
 assert.doesNotThrow(()=>new vm.Script(admin));
 assert.doesNotThrow(()=>new vm.Script(portal));
 assert.match(admin,/method:'POST'/);
 assert.match(admin,/document\.dispatchEvent\(new CustomEvent\('attendigo:requests-changed'\)\)/);
 assert.match(css,/html\[data-ui-theme="dark"\]/);
});
test('PWA cache and page assets updated coherently',()=>{
 assertCachedAsset(html,sw,'portal.js',{minimumVersion:209});
 assertCachedAsset(html,sw,'admin-request-notifications.js',{minimumVersion:9});
 for(const asset of ['admin-approval-navigation.css?v=1']){
  assert.ok(html.includes(asset),asset+' in page');
  assert.ok(sw.includes(asset),asset+' in service worker');
 }
 assertCacheRevisionAtLeast(sw,254);
});

test('existing admin photo approval notifications open photo reviews while student links retain their route',()=>{
 const navigate=universal.slice(universal.indexOf('function navigate(item)'),universal.indexOf('let detail ='));
 const clicks=[];
 const context={user:{role:'SCHOOL_ADMIN'},location:{origin:'https://school.test',pathname:'/portal.html'},URL,
  document:{getElementById:id=>({click:()=>clicks.push(id)}),querySelector:selector=>({click:()=>clicks.push(selector)})}};
 const memoGuard=universal.slice(universal.indexOf('function isSchoolMemo(item)'),universal.indexOf('function navigate(item)'));
 const run=vm.runInNewContext(memoGuard+'\n'+navigate+'\nnavigate',context);
 const legacy={category:'APPROVAL',requestType:'Profile photo',actionUrl:'/portal.html#students'};
 run(legacy);
 run({...legacy,requestType:'Student account',actionUrl:'/portal.html#studentAccounts'});
 assert.deepEqual(clicks,['adminPhotoRequestsShortcut','studentAccountsTab']);
 assert.equal(run({...legacy,actionUrl:'https://evil.example',requestType:'OTHER'}),false);
 assert.match(admin,/adminPhotoRequestsShortcut'\)\?\.addEventListener\('click',[\s\S]*?openInbox\(\);[\s\S]*?reviewPanel.hidden=false/);
});
