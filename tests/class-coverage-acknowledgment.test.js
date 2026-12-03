'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {queueCoverageOffer,registerCoverageResponses}=require('../coverage-acknowledgment');
const {assertCachedAsset}=require('./support/asset-contract');
const offer={schoolId:'s',source:'OB',requestId:'11111111-1111-4111-8111-111111111111',coverageId:'22222222-2222-4222-8222-222222222222',periodId:'33333333-3333-4333-8333-333333333333',classDate:'2027-01-05',startTime:'08:00',endTime:'09:00',originalId:'44444444-4444-4444-8444-444444444444',substituteId:'55555555-5555-4555-8555-555555555555',assignedBy:'66666666-6666-4666-8666-666666666666'};
function db(write){const seen=[];return {seen,query:async(sql,args)=>{seen.push({sql,args});return sql.includes('INSERT INTO class_coverage_offers')?{rowCount:write?1:0,rows:[]}:{rowCount:0,rows:[]};}};}

test('coverage request does not change attendance or timetable and sends actionable APPROVAL notification',async()=>{
 const c=db(true);
 assert.equal(await queueCoverageOffer(c,offer),true);
 const insert=c.seen.find(q=>q.sql.includes('INSERT INTO class_coverage_offers'));
 assert.match(insert.sql,/clock_timestamp/);
 assert.match(insert.sql,/status IN \('PENDING','PROVISIONAL_ACCEPTED'\)/);
 assert.match(insert.sql,/ON CONFLICT DO NOTHING/);
 for(const table of ['schedule_day_adjustments','attendance_events','manual_attendance_marks','class_qr_sessions','class_attendance_finalizations']){
  assert.ok(insert.sql.includes(table),'missing guard for '+table);
 }
 const notify=c.seen.find(q=>q.sql.includes('attendigo_notify')&&q.args.includes('PENDING'));
 assert.ok(notify,'substitute must be notified with PENDING status');
 assert.ok(notify.args.includes('APPROVAL'),'pending offer notification must use APPROVAL category');
 assert.equal(c.seen.some(q=>q.sql.includes('INSERT INTO schedule_day_adjustments')),false);
});

test('conflicting, duplicate or expired offer sends no new request',async()=>{
 const c=db(false);
 assert.equal(await queueCoverageOffer(c,offer),false);
 assert.equal(c.seen.some(q=>q.sql.includes('attendigo_notify')),false);
});

test('response route blocks unauthorized roles/users, supports provisional acceptance before approval, and notifies Department Head on all outcomes',async()=>{
 const offerId='77777777-7777-4777-8777-777777777777';
 const makeApp=({role='TEACHER',userId=offer.substituteId,offerRow=null,staleRows=[],activateOk=true,parentStatus='APPROVED',provisionalEligible=true}={})=>{
  const handlers=new Map(),seen=[];
  let activateCalls=0;
  const client={
   async query(sql,args){
    seen.push({sql,args});
    if(sql.includes('UPDATE class_coverage_offers q SET status=CASE'))return {rowCount:staleRows.length,rows:staleRows};
    if(sql.includes('FROM class_coverage_offers q')&&sql.includes('FOR UPDATE'))return {rowCount:offerRow?1:0,rows:offerRow?[offerRow]:[]};
    if((sql.includes('FROM staff_official_business_requests')||sql.includes('FROM staff_leave_requests'))&&sql.includes('FOR SHARE')){
     return parentStatus?{rowCount:1,rows:[{status:parentStatus}]}:{rowCount:0,rows:[]};
    }
    if(sql.includes('FROM class_periods p')&&sql.includes('JOIN school_users sub')){
     return provisionalEligible?{rowCount:1,rows:[{'?column?':1}]}:{rowCount:0,rows:[]};
    }
    if(sql.includes('FROM school_users')&&sql.includes('teacher_status')){
     return {rowCount:1,rows:[{active:true,teacher_status:'ACTIVE',leave_start_date:null,expected_return_date:null}]};
    }
    return {rowCount:0,rows:[]};
   },
   release(){}
  };
  const pool={connect:async()=>client};
  registerCoverageResponses(
   {get:(p,...h)=>handlers.set('GET '+p,h),post:(p,...h)=>handlers.set('POST '+p,h)},
   pool,
   {
    authenticateSchoolClient:(req,res,next)=>next(),
    requireSchoolRoles:(...roles)=>(req,res,next)=>roles.includes(req.auth.role)?next():res.status(403).json({error:'Denied'})
   },
   async()=>{activateCalls++;return activateOk;}
  );
  async function call(method,path,body={},params={}){
   const req={auth:{schoolId:offer.schoolId,userId,role,departmentId:'d1'},body,params};
   const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   for(const fn of handlers.get(method+' '+path)){
    if(res.body)break;
    await new Promise((ok,err)=>{let nextCalled=false;Promise.resolve(fn(req,res,()=>{nextCalled=true;ok();})).then(()=>{if(!nextCalled)ok();},err);});
   }
   return res;
  }
  return {call,seen,getActivateCalls:()=>activateCalls};
 };

 // Non-teacher (e.g., Department Head or Principal) cannot respond on a teacher's behalf.
 const dhAttempt=makeApp({role:'DEPARTMENT_HEAD',userId:offer.assignedBy});
 assert.equal((await dhAttempt.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId})).code,403);

 // Different teacher (unauthorized substitute) gets 404 and changes nothing.
 const wrongTeacher=makeApp({role:'TEACHER',userId:'88888888-8888-4888-8888-888888888888',offerRow:null});
 assert.equal((await wrongTeacher.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId})).code,404);

 const pendingRow={offer_id:offerId,school_id:offer.schoolId,source:'OB',request_id:offer.requestId,coverage_id:offer.coverageId,period_id:offer.periodId,class_date:offer.classDate,start_time:offer.startTime,end_time:offer.endTime,original_user_id:offer.originalId,substitute_user_id:offer.substituteId,assigned_by_user_id:offer.assignedBy,status:'PENDING'};

 // ACCEPT BEFORE official approval records PROVISIONAL_ACCEPTED without modifying timetable and notifies Department Head.
 const provRun=makeApp({offerRow:{...pendingRow,coverage_id:null},parentStatus:'PENDING_ADMIN',provisionalEligible:true});
 const provRes=await provRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(provRes.code,200);
 assert.equal(provRes.body.status,'PROVISIONAL_ACCEPTED');
 assert.equal(provRes.body.provisional,true);
 assert.equal(provRun.getActivateCalls(),0,'provisional acceptance must not activate timetable before official approval');
 assert.ok(provRun.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[7]==='PROVISIONAL_ACCEPTED'));

 // ACCEPT BEFORE official approval when ineligible marks UNAVAILABLE and notifies DH with APPROVAL.
 const provUnavail=makeApp({offerRow:{...pendingRow,coverage_id:null},parentStatus:'PENDING_ADMIN',provisionalEligible:false});
 const provUnavailRes=await provUnavail.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(provUnavailRes.code,200);
 assert.equal(provUnavailRes.body.status,'UNAVAILABLE');
 assert.equal(provUnavail.getActivateCalls(),0);
 assert.ok(provUnavail.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[3]==='APPROVAL'&&q.args[7]==='UNAVAILABLE'));

 // ACCEPT when parent application was disapproved/cancelled cancels offer without activating.
 const rejectedRun=makeApp({offerRow:pendingRow,parentStatus:'REJECTED'});
 const rejectedRes=await rejectedRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(rejectedRes.code,200);
 assert.equal(rejectedRes.body.status,'CANCELLED');
 assert.equal(rejectedRun.getActivateCalls(),0);

 // ACCEPT AFTER official approval activates via callback, audits, and notifies Department Head.
 const acceptRun=makeApp({offerRow:pendingRow,parentStatus:'APPROVED',activateOk:true});
 const acceptRes=await acceptRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(acceptRes.code,200);
 assert.equal(acceptRes.body.status,'ACCEPTED');
 assert.equal(acceptRun.getActivateCalls(),1);
 assert.ok(acceptRun.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[7]==='ACCEPTED'));

 // DECLINE never activates and notifies Department Head with APPROVAL category.
 const declineRun=makeApp({offerRow:pendingRow,parentStatus:'PENDING_ADMIN'});
 const declineRes=await declineRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'DECLINE'},{id:offerId});
 assert.equal(declineRes.code,200);
 assert.equal(declineRes.body.status,'DECLINED');
 assert.equal(declineRun.getActivateCalls(),0);
 assert.ok(declineRun.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[3]==='APPROVAL'&&q.args[7]==='DECLINED'));

 // UNAVAILABLE after official approval rolls back savepoint and notifies Department Head with APPROVAL category.
 const unavailRun=makeApp({offerRow:pendingRow,parentStatus:'APPROVED',activateOk:false});
 const unavailRes=await unavailRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(unavailRes.code,200);
 assert.equal(unavailRes.body.status,'UNAVAILABLE');
 assert.ok(unavailRun.seen.some(q=>q.sql.includes('ROLLBACK TO SAVEPOINT coverage_response')));
 assert.ok(unavailRun.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[3]==='APPROVAL'&&q.args[7]==='UNAVAILABLE'));

 // EXPIRED closed via closeStale notifies Department Head and returns alreadyResponded without activating.
 const expiredRow={...pendingRow,status:'EXPIRED'};
 const expRun=makeApp({offerRow:expiredRow,staleRows:[expiredRow]});
 const expRes=await expRun.call('POST','/api/class-coverage/requests/:id/respond',{decision:'ACCEPT'},{id:offerId});
 assert.equal(expRes.code,200);
 assert.equal(expRes.body.status,'EXPIRED');
 assert.equal(expRes.body.alreadyResponded,true);
 assert.ok(expRun.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args[1]===offer.assignedBy&&q.args[3]==='APPROVAL'&&q.args[7]==='EXPIRED'));
});

test('OB and Leave routes use valid schedule_day_adjustments schema, preserve legacy unacknowledged visibility, and wire provisional coverage UI/migrations/SW',()=>{
 const obRoutes=fs.readFileSync('staff-ob-routes.js','utf8');
 const leaveCoverage=fs.readFileSync('staff-leave-coverage.js','utf8');
 const migration115=fs.readFileSync('migrations/115_class_coverage_offers.sql','utf8');
 const migration116=fs.readFileSync('migrations/116_provisional_class_coverage.sql','utf8');
 const migrateJs=fs.readFileSync('scripts/migrate.js','utf8');
 const coverJs=fs.readFileSync('public/class-coverage-requests.js','utf8');
 const coverCss=fs.readFileSync('public/class-coverage-requests.css','utf8');
 const notifJs=fs.readFileSync('public/universal-notifications.js','utf8');
 const notifCss=fs.readFileSync('public/universal-notifications.css','utf8');
 const leaveInbox=fs.readFileSync('public/leave-approval-inbox.js','utf8');
 const principalJs=fs.readFileSync('public/principal-dashboard.js','utf8');
 const obUiJs=fs.readFileSync('public/staff-ob-ui.js','utf8');
 const portal=fs.readFileSync('public/portal.html','utf8');
 const principal=fs.readFileSync('public/principal.html','utf8');
 const sw=fs.readFileSync('public/sw.js','utf8');

 // Guard against invalid column regression on schedule_day_adjustments.
 assert.doesNotMatch(obRoutes,/reason_note/);
 assert.match(obRoutes,/INSERT INTO schedule_day_adjustments\s*\([^)]*\bnotes\b[^)]*\bcoverage_ack_status\b/);
 assert.match(leaveCoverage,/INSERT INTO schedule_day_adjustments\s*\([^)]*\bcoverage_ack_status\b/);
 // Migration 115 remains untouched; Migration 116 adds PROVISIONAL_ACCEPTED, activated_at, and active-offer reservation index.
 assert.doesNotMatch(migration115,/INSERT\s+INTO\s+class_coverage_offers/i);
 assert.match(migration115,/attendigo_prepare_coverage_ack/);
 assert.match(migration115,/NEW\.coverage_ack_status='ACCEPTED'/);
 assert.match(migration116,/PROVISIONAL_ACCEPTED/);
 assert.match(migration116,/activated_at/);
 assert.match(migration116,/WHERE status IN \('PENDING','PROVISIONAL_ACCEPTED'\)/);
 assert.match(migrateJs,/116_provisional_class_coverage\.sql/);
 // Existing unacknowledged assignments are distinguished in both OB and Leave.
 assert.match(obRoutes,/LEGACY_ASSIGNED/);
 assert.match(leaveCoverage,/acknowledged/);
 assert.match(leaveInbox,/teacher response not recorded/);
 // All required Principal/UI statuses exist.
 for(const label of ['Awaiting teacher response','Accepted — awaiting official approval','Declined — replacement needed','Unassigned','Confirmed coverage','Unavailable — replacement needed','Expired','Cancelled']){
  assert.ok(principalJs.includes(label),'principal-dashboard.js missing status label: '+label);
  assert.ok(obUiJs.includes(label),'staff-ob-ui.js missing status label: '+label);
 }
 // Prominent Accept Coverage & Decline buttons exist in both coverage panel and universal notifications.
 assert.match(coverJs,/Accept Coverage/);
 assert.match(coverJs,/Decline/);
 assert.match(notifJs,/Accept Coverage/);
 assert.match(notifJs,/Decline/);
 assert.match(notifJs,/COVERAGE_ACK/);
 assert.match(notifJs,/AttendigoCoverageRequests\?\.open/);
 // Dark mode and responsive styles are present and cached in SW.
 assert.match(coverCss,/html\[data-ui-theme="dark"\]/);
 assert.match(coverCss,/body\.dark-mode/);
 assert.match(notifCss,/is-coverage-pending/);
 assertCachedAsset(portal,sw,'class-coverage-requests.js',{minimumVersion:4});
 assertCachedAsset(portal,sw,'class-coverage-requests.css',{minimumVersion:3});
 assertCachedAsset(portal,sw,'staff-ob-ui.js',{minimumVersion:22});
 assertCachedAsset(portal,sw,'staff-ob.css',{minimumVersion:7});
 assertCachedAsset(portal,sw,'leave-approval-inbox.js',{minimumVersion:9});
 assertCachedAsset(portal,sw,'staff-leave-ui.js',{minimumVersion:18});
 assertCachedAsset(portal,sw,'portal.js',{minimumVersion:264});
 assertCachedAsset(portal,sw,'universal-notifications.js',{minimumVersion:17});
 assertCachedAsset(portal,sw,'universal-notifications.css',{minimumVersion:4});
 assertCachedAsset(principal,sw,'principal-dashboard.js',{minimumVersion:35});
 assertCachedAsset(principal,sw,'leave-approval-inbox.js',{minimumVersion:9});
 assertCachedAsset(principal,sw,'staff-ob.css',{minimumVersion:7});
 assertCachedAsset(principal,sw,'universal-notifications.js',{minimumVersion:17});
 assertCachedAsset(principal,sw,'universal-notifications.css',{minimumVersion:4});
});
