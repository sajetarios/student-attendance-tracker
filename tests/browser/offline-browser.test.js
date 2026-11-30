'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('../helpers/browser-runtime');
const publicRoot = path.resolve(__dirname, '../../public');

async function fixture(t) {
  const state = { failSync: false, acceptThenFail: false, sync: [], teacherSync: [], accepted: new Map(), rosterCount:1, role: 'TEACHER', designations: ['CLASS_ADVISER'], requests: [], calendarWrites: [], days: [{date:'2026-11-30',title:'Synthetic holiday',isInstructional:false}] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://test');
    state.requests.push({path:url.pathname,method:req.method});
    const token = req.headers.authorization?.replace('Bearer ', '') || '';
    const school = token === 'synthetic-school-b' ? 'school-b' : 'school-a';
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/auth/me') return json(200, {user:{userId:'synthetic-user',schoolId:school,schoolName:'Synthetic school A',schoolCode:'SYNTHETIC',username:'synthetic-user',displayName:'Synthetic school user',role:state.role,teacherDesignations:state.designations}});
    if (url.pathname === '/api/admin/dashboard') return json(200, {students:{active:0},today:{},recent:[],learnerAttendance:{}});
    if (url.pathname === '/api/school-users') return json(200,{users:[]});
    if (url.pathname === '/api/teachers') return json(200,{teachers:[]});
    if (url.pathname === '/api/class-adviser-assignments') return json(200,{assignments:[]});
    if (url.pathname === '/api/periods') return json(200,{periods:[]});
    if (url.pathname === '/api/sf2/options') return json(200,{sections:[]});
    if (url.pathname === '/api/sf2/submissions') return json(200,{submissions:[]});
    if (url.pathname.startsWith('/api/admin/')) return json(200,{gateKeepers:[],teachers:[],events:[]});
    if (url.pathname === '/api/settings') return json(200,{officialSchoolId:'123456',schoolYear:'2026-2027',schoolStartTime:'07:30',schoolGraceMinutes:5});
    if (url.pathname === '/api/calendar') return json(200,{days:state.days});
    if (url.pathname.startsWith('/api/calendar/')) {
      let body='';for await(const chunk of req)body+=chunk;
      const day={date:url.pathname.split('/').at(-1),...JSON.parse(body||'{}')};state.calendarWrites.push(day);
      state.days=state.days.filter(item=>item.date!==day.date);if(req.method!=='DELETE')state.days.push(day);
      return json(200,{day});
    }
    if (url.pathname === '/api/client-context') return json(200, { schoolId: school, schoolName: school === 'school-a' ? 'Synthetic school A' : 'Synthetic school B', principalId: 'synthetic-gate-device', role: 'DEVICE' });
    if (url.pathname === '/api/gate/lookup') return json(200, {student:{studentId:'SYNTHETIC-1',fullName:'Synthetic learner',gradeLevel:'Grade 7',section:'Synthetic section',photoUrl:'/api/students/SYNTHETIC-1/photo'}});
    if (url.pathname === '/api/gate/teacher-lookup') return json(200, {teacher:{userId:'33333333-3333-4333-8333-333333333333',fullName:'Synthetic teacher',teacherDesignations:['CLASS_ADVISER'],photoUrl:'/api/students/SYNTHETIC-1/photo'}});
    if (url.pathname === '/api/students/SYNTHETIC-1/photo') { res.writeHead(200, {'Content-Type':'image/png','Cache-Control':'no-store'});return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cD2kAAAAASUVORK5CYII=','base64')); }
    if (url.pathname === '/api/students' && state.rosterCount>1) return json(200,{students:Array.from({length:state.rosterCount},(_,i)=>({studentId:'SYNTHETIC-'+String(i+1).padStart(5,'0'),fullName:'Synthetic learner '+String(i+1).padStart(5,'0'),gradeLevel:'Grade 7',section:'Synthetic section'}))});
    if (url.pathname === '/api/students') return json(200, { students: [{ studentId: 'SYNTHETIC-1', fullName: school === 'school-a' ? 'Synthetic learner A' : 'Synthetic learner B', gradeLevel: 'Grade 7', section: 'Synthetic section', qrToken: 'synthetic-qr-token' }] });
    if (url.pathname === '/api/sync/events') {
      let body = ''; for await (const chunk of req) body += chunk;
      const events = JSON.parse(body).events;
      state.sync.push({ school, events });
      if (state.failSync) return json(503, { error: 'Synthetic server interruption' });
      const results = events.map(event => { const already = state.accepted.has(event.eventId); state.accepted.set(event.eventId, event); return { eventId: event.eventId, status: already ? 'ALREADY_SYNCED' : 'ACCEPTED' }; });
      return state.acceptThenFail ? json(503,{error:'Synthetic acknowledgement lost after commit'}) : json(200,{results});
    }
    if (url.pathname === '/api/gate/teacher-events') {
      let body='';for await(const chunk of req)body+=chunk;
      const event=JSON.parse(body);state.teacherSync.push(event);
      if(state.failSync)return json(503,{error:'Synthetic server interruption'});
      const already=state.accepted.has(event.eventId);state.accepted.set(event.eventId,event);
      return state.acceptThenFail ? json(503,{error:'Synthetic acknowledgement lost after commit'}) : json(200,{event,status:already?'ALREADY_SYNCED':'ACCEPTED'});
    }
    if (url.pathname.startsWith('/api/')) return json(403, { error: 'Synthetic permission check' });
    const file = path.join(publicRoot, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(publicRoot + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime }); fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(async () => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  return { browser, context, page, origin, state };
}
async function pair(page, origin, token = 'synthetic-school-a') {
  await page.goto(origin + '/index.html');
  await page.fill('#apiToken', token); await page.check('#rememberDevice'); await page.click('#saveSettings');
  await page.waitForFunction(() => document.querySelector('#connectionFeedback').textContent.startsWith('Paired with'));
  await page.waitForFunction(() => document.querySelector('#studentFeedback').textContent.startsWith('Roster refreshed'));
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test('real IndexedDB commits, abort rollback, roster replacement, and conflict-free restore', async t => {
  const { page, origin } = await fixture(t);
  await page.goto(origin + '/offline.html');
  await page.addScriptTag({ url: origin + '/offline-store.js' });
  const result = await page.evaluate(async () => {
    const db = await AttendanceStore.open('synthetic-transaction-tests');
    await AttendanceStore.replaceAll(db, 'students', [{ studentId: 'OLD', fullName: 'Preserved' }]);
    let rosterAborted = false;
    try { await AttendanceStore.replaceAll(db, 'students', [{ missingKey: true }]); } catch { rosterAborted = true; }
    const preserved = await AttendanceStore.all(db, 'students');
    let commitAborted = false;
    try { await AttendanceStore.transaction(db, ['students'], 'readwrite', tx => { const req = tx.objectStore('students').put({ studentId: 'NEW', fullName: 'Should roll back' }); req.onsuccess = () => tx.abort(); }); } catch { commitAborted = true; }
    const afterAbort = await AttendanceStore.get(db, 'students', 'NEW');
    const event = { eventId: crypto.randomUUID(), studentId: 'S1', deviceId: 'device', attendanceScope: 'SCHOOL', periodId: null, eventType: 'TIME_IN', occurredAt: '2026-11-30T00:00:00.000Z', schoolDate: '2026-11-30', metadata: {source:'test'} };
    const enqueued = await Promise.all([AttendanceStore.enqueue(db, event), AttendanceStore.enqueue(db, {...event,eventId:crypto.randomUUID()})]);
    const rows = await AttendanceStore.all(db, 'events');
    await AttendanceStore.acknowledge(db, rows, [{eventId:event.eventId,status:'ACCEPTED'}]);
    const restored = await AttendanceStore.restoreEvents(db, [event]);
    let conflict = false;
    try { await AttendanceStore.restoreEvents(db, [{...event,studentId:'DIFFERENT'}]); } catch { conflict = true; }
    const final = await AttendanceStore.all(db, 'events'); db.close();
    return { rosterAborted, preserved, commitAborted, afterAbort: afterAbort || null, added: enqueued.filter(item=>item.added).length, rows:rows.length, restored, conflict, final };
  });
  assert.equal(result.rosterAborted, true); assert.deepEqual(result.preserved, [{ studentId: 'OLD', fullName: 'Preserved' }]);
  assert.equal(result.commitAborted, true); assert.equal(result.afterAbort, null);
  assert.equal(result.added, 1); assert.equal(result.rows, 1); assert.equal(result.restored, 0); assert.equal(result.conflict, true);
  assert.equal(result.final[0].syncStatus, 'SYNCED');
});

test('paired attendance survives offline page restart and synchronizes once after reconnect', async t => {
  const { context, page: first, origin, state } = await fixture(t);
  await pair(first, origin);
  assert.equal(await first.evaluate(() => localStorage.getItem('attendance_api_token')), null);
  assert.equal(await first.evaluate(() => localStorage.getItem('attendance_device_token')), 'synthetic-school-a');
  await context.setOffline(true);
  await first.fill('#studentId', 'SYNTHETIC-1'); await first.click('#recordButton');
  await first.waitForFunction(() => document.querySelector('#countPending').textContent === '1');
  await first.fill('#studentId', 'SYNTHETIC-1'); await first.click('#recordButton');
  const before = await first.evaluate(async () => AttendanceStore.all(db, 'events'));
  assert.equal(before.length, 1); const id = before[0].eventId;
  await first.close();
  const page = await context.newPage(); await page.goto(origin + '/index.html');
  await page.waitForFunction(() => document.querySelector('#countPending').textContent === '1');
  assert.equal((await page.evaluate(async () => AttendanceStore.all(db,'events')))[0].eventId, id);
  await context.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => document.querySelector('#countPending').textContent === '0', { timeout: 20000 });
  assert.equal(state.accepted.size, 1); assert.equal(state.accepted.has(id), true);
  assert.equal((await page.evaluate(async () => AttendanceStore.all(db,'events')))[0].syncStatus, 'SYNCED');
});

test('changing the school profile preserves but never transmits another school outbox', async t => {
  const { page, origin, state } = await fixture(t);
  await pair(page, origin);
  state.failSync = true;
  await page.fill('#studentId', 'SYNTHETIC-1'); await page.click('#recordButton');
  await page.waitForFunction(() => document.querySelector('#countPending').textContent === '1');
  await page.waitForFunction(() => syncTask === null);
  const original = await page.evaluate(() => profile.key);
  await page.fill('#apiToken', 'synthetic-school-b'); await page.click('#saveSettings');
  await page.waitForFunction(() => document.querySelector('#pairedSchool').textContent.includes('school B'));
  await page.waitForFunction(() => document.querySelector('#countPending').textContent === '0');
  assert.equal(state.sync.filter(call => call.school === 'school-b').length, 0);
  const remaining = await page.evaluate(async key => { const old=await AttendanceStore.open('attendigo-'+encodeURIComponent(key));const events=await AttendanceStore.all(old,'events');old.close();return events; }, original);
  assert.equal(remaining.length, 1); assert.equal(remaining[0].syncStatus, 'PENDING');
});


test('legacy records remain unassigned until explicitly reviewed and are preserved after migration', async t => {
  const {page,origin,state}=await fixture(t);
  await page.goto(origin+'/offline.html');
  await page.addScriptTag({url:origin+'/offline-store.js'});
  const id=await page.evaluate(async()=>{
    const legacy=await AttendanceStore.open('school-attendance-local');
    const now=new Date();const event={eventId:crypto.randomUUID(),studentId:'SYNTHETIC-1',deviceId:'legacy-device',attendanceScope:'SCHOOL',periodId:null,eventType:'TIME_IN',occurredAt:now.toISOString(),schoolDate:AttendanceStore.schoolDate(now),syncStatus:'PENDING',metadata:{source:'pwa'}};
    await AttendanceStore.put(legacy,'events',event);legacy.close();return event.eventId;
  });
  await page.goto(origin+'/index.html');
  await page.waitForFunction(()=>!document.querySelector('#legacyNotice').hidden);
  assert.equal(state.sync.length,0);
  await pair(page,origin);
  assert.equal(await page.locator('#countPending').textContent(),'0');assert.equal(state.sync.length,0);
  page.once('dialog',dialog=>dialog.accept());await page.click('#assignLegacy');
  await page.waitForFunction(()=>document.querySelector('#countPending').textContent==='1');
  await page.click('#syncButton');await page.waitForFunction(()=>document.querySelector('#countPending').textContent==='0');
  assert.equal(state.accepted.has(id),true);
  const legacy=await page.evaluate(async()=>AttendanceStore.all(legacyDb,'events'));
  assert.equal(legacy.length,1);assert.equal(legacy[0].eventId,id);
});

test('role calendars stay read-only for teachers and department heads and admin edits work', async t => {
  const {page,context,origin,state}=await fixture(t);
  const errors=[],urls=[];page.on('pageerror',error=>errors.push(error.message));context.on('request',request=>urls.push(request.url()));
  await context.addInitScript(()=>{sessionStorage.setItem('schoolAttendance.accessToken','synthetic-account');sessionStorage.setItem('schoolAttendance.expiresAt','2026-12-01T00:00:00.000Z');});
  for(const role of ['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN']){
    state.role=role;await page.goto(origin+'/portal.html');
    await page.waitForFunction(()=>document.querySelector('#calendarFeedback').textContent.startsWith('Calendar loaded'));
    await page.locator('#schedulesNav').click();
    assert.equal(await page.locator('#calendarForm').isVisible(),role==='SCHOOL_ADMIN');
    assert.equal(await page.locator('#schoolReportSettings').isVisible(),role==='SCHOOL_ADMIN');
    assert.equal(await page.locator('#showScheduleForm').isVisible(),role==='SCHOOL_ADMIN');
    assert.equal(await page.locator('[data-calendar-remove]').count(),role==='SCHOOL_ADMIN'?1:0);
  }
  await page.fill('#calendarDate','2026-11-28');await page.fill('#calendarTitle','Synthetic makeup class');await page.check('#calendarInstructional');await page.click('#saveCalendarDay');
  await page.waitForFunction(()=>document.querySelector('#calendarRows').textContent.includes('Synthetic makeup class'));
  assert.deepEqual(state.calendarWrites.at(-1),{date:'2026-11-28',title:'Synthetic makeup class',isInstructional:true});
  await page.locator('#accountMenuButton').click();await page.locator('#profileMenuButton').click();
  assert.equal(await page.locator('#accountProfileDialog').isVisible(),true);
  assert.match(await page.locator('#accountProfileDialog').textContent(),/Synthetic school user/);
  await page.locator('#accountProfileDialog button').click();
  if(process.env.ATTENDIGO_SCREENSHOT_DIR){fs.mkdirSync(process.env.ATTENDIGO_SCREENSHOT_DIR,{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(process.env.ATTENDIGO_SCREENSHOT_DIR,'calendar-desktop.png'),fullPage:true,animations:'disabled'});await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>document.getElementById('sidebar').getBoundingClientRect().right<=0);await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(process.env.ATTENDIGO_SCREENSHOT_DIR,'calendar-mobile.png'),fullPage:true,animations:'disabled'});}
  const caches=await page.evaluate(async()=>{await navigator.serviceWorker.ready;const names=await window.caches.keys();const urls=[];for(const name of names){const cache=await window.caches.open(name);for(const req of await cache.keys())urls.push(req.url);}return urls;});
  assert.ok(caches.length>20);assert.equal(caches.some(url=>new URL(url).pathname.startsWith('/api/')),false);
  assert.equal(urls.some(url=>!url.startsWith(origin)&&!url.startsWith('data:')),false);
  assert.deepEqual(errors,[]);
});


test('10,000-learner roster renders 100 rows and selection stays scoped to the displayed page and search', async t => {
  const {page,context,origin,state}=await fixture(t);state.role='SCHOOL_ADMIN';state.rosterCount=10000;
  await context.addInitScript(()=>sessionStorage.setItem('schoolAttendance.accessToken','synthetic-account'));
  const start=performance.now();await page.goto(origin+'/portal.html');
  await page.waitForFunction(()=>document.querySelector('#studentPageSummary').textContent.includes('10000 total'));
  const readyMs=performance.now()-start;
  await page.click('#studentsNav');
  assert.equal(await page.locator('#studentRows tr').count(),100);
  assert.match(await page.locator('#studentPageSummary').textContent(),/1–100 of 10000/);
  await page.check('#selectAllStudents');assert.match(await page.locator('#selectedStudentCount').textContent(),/^100 selected/);
  await page.click('#studentNextPage');assert.match(await page.locator('#studentPageSummary').textContent(),/101–200 of 10000/);
  assert.equal(await page.locator('#selectAllStudents').isChecked(),false);
  await page.locator('#studentRows [data-select-student]').first().check();assert.match(await page.locator('#selectedStudentCount').textContent(),/^101 selected/);
  await page.fill('#studentRosterSearch','09999');
  assert.equal(await page.locator('#studentRows tr').count(),1);assert.match(await page.locator('#studentPageSummary').textContent(),/1–1 of 1/);
  await page.check('#selectAllStudents');assert.match(await page.locator('#selectedStudentCount').textContent(),/^102 selected/);
  assert.equal(state.requests.filter(request=>request.path.endsWith('/qr')).length,0,'QR images must be generated on demand');
  await page.click('#clearStudentSelection');assert.match(await page.locator('#selectedStudentCount').textContent(),/^0 selected/);
  console.log('Synthetic 10,000-learner browser load to bounded roster ready: '+readyMs.toFixed(1)+' ms; 100 rendered rows, no eager QR requests.');
});

test('portal gate student and teacher punches persist through lost acknowledgements and retry their original IDs', async t => {
  const {page,context,origin,state}=await fixture(t);state.role='GATE_KEEPER';
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await context.addInitScript(()=>sessionStorage.setItem('schoolAttendance.accessToken','synthetic-account'));
  const database='attendigo-portal-'+encodeURIComponent(JSON.stringify([origin,'school-a','GATE_KEEPER','synthetic-user']));
  const readEvents=()=>page.evaluate(async name=>{const store=await AttendanceStore.open(name);const rows=await AttendanceStore.all(store,'events');store.close();return rows;},database);
  const beginScanner=async()=>{
    await page.waitForSelector('#studentScannerToggle',{state:'visible'});
    // Substitute only the camera/decoder boundary. Identity lookup, photo verification,
    // click handlers, IndexedDB, network replay, and acceptance UI remain real.
    await page.evaluate(()=>{
      window.Html5Qrcode=class {
        static async getCameras(){return [{id:'synthetic-camera',label:'Synthetic camera'}];}
        async start(id,options,callback){window.syntheticDecode=callback;this.isScanning=true;}
        async stop(){this.isScanning=false;}
        async clear(){}
      };
    });
    await page.click('#studentScannerToggle');await page.click('#scanSetupStart');
    await page.waitForFunction(()=>typeof window.syntheticDecode==='function');
  };
  await page.goto(origin+'/portal.html');
  for(const [prefix,id] of [['JHS','11111111-1111-4111-8111-111111111111'],['TCH','22222222-2222-4222-8222-222222222222']]){
    state.acceptThenFail=true;await beginScanner();
    await page.evaluate(code=>window.syntheticDecode(code),prefix+':'+id);
    await page.waitForSelector('#studentScanNotice:not([hidden])');
    assert.equal(await page.locator('#studentTimeIn').isDisabled(),true,'photo confirmation is required before every gate punch');
    await page.click('#studentScanNoticeContinue');await page.check('#studentPhotoVerified');await page.click('#studentTimeIn');
    await page.waitForFunction(()=>document.getElementById('attendanceQueueText').textContent.includes('acknowledgement lost'));
    const saved=(await readEvents()).find(event=>event.syncStatus==='PENDING');
    assert.ok(saved);assert.equal(state.accepted.has(saved.eventId),true,'server acceptance can precede a failed response');
    if(prefix==='TCH'){assert.equal(saved.teacherUserId,'33333333-3333-4333-8333-333333333333');assert.equal(saved.photoVerified,true);}
    else assert.equal(saved.metadata.photoVerified,true);
    state.acceptThenFail=false;await page.reload();
    await page.waitForFunction(async({name,eventId})=>{const store=await AttendanceStore.open(name);const event=await AttendanceStore.get(store,'events',eventId);store.close();return event?.syncStatus==='SYNCED';},{name:database,eventId:saved.eventId});
    assert.equal((await readEvents()).find(event=>event.eventId===saved.eventId).syncStatus,'SYNCED');
    assert.equal((await readEvents()).filter(event=>event.syncStatus==='PENDING').length,0);
    const attempts=prefix==='TCH'?state.teacherSync:state.sync.flatMap(call=>call.events);
    assert.equal(attempts.filter(event=>event.eventId===saved.eventId).length,2);
  }
  assert.equal(state.accepted.size,2);assert.equal((await readEvents()).length,2);
  assert.equal(await page.evaluate(()=>localStorage.getItem('schoolAttendance.accessToken')),null);
  assert.deepEqual(errors,[]);
});
