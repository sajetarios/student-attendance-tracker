'use strict';
// Synthetic local browser acceptance: shipped lunch pages/scanner, HttpOnly
// cookies, real signed device proof and IndexedDB. GPS/camera input are fixtures.
// Chromium uses browser network-offline mode. Playwright WebKit cannot cold-start
// a service worker in that mode, so it uses a server-wide HTTP 503 outage instead.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const playwright = require('playwright');
const { issueOfflineLease, offlineAuthorizationContext } = require('../offline-authorization-lease');
const { verifyCaptureProof, payloadDigest } = require('../staff-lunch-offline');
const engine = process.env.PLAYWRIGHT_BROWSER || 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
const publicRoot = path.resolve(__dirname, '../public');
const portal = fs.readFileSync(path.join(publicRoot, 'portal.html'), 'utf8');
const cardStart = portal.indexOf('<section class="staff-lunch-panel" id="staffLunchScannerCard"');
assert.ok(cardStart >= 0);
const scannerCard = portal.slice(cardStart, portal.indexOf('</section>', cardStart) + '</section>'.length);
const scannerSrc = portal.match(/src="([^\"]*staff-lunch-ui\.js\?[^\"]+)"/)[1];
const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = signer.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const issuer = signer.publicKey.export({ format: 'jwk' });
const user = { role: 'TEACHER', schoolId: 'lunch-fixture-school', userId: 'lunch-fixture-teacher', departmentId: 'lunch-fixture-department', displayName: 'Fixture Teacher', mustChangePassword: false };
const expiresAt = new Date(Date.now() + 3600000).toISOString();
const leaseInput = () => ({ user, sessionId: 'lunch-fixture-session', expiresAt, privateKey, now: Date.now() });
const uuid = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const qrToken = 'Q'.repeat(43);
const state = { unavailable: false, authCode: 200, redeemCode: 201, onlinePosts: 0, onlineChallenges: [], offlinePosts: 0, officialEntries: 0, receiptMode: 'bad', receipts: new Map(), cookieChecks: [] };
const json = (res, code, value) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
const readBody = req => new Promise(resolve => { let value = ''; req.on('data', chunk => { value += chunk; }); req.on('end', () => { try { resolve(JSON.parse(value || '{}')); } catch { resolve({}); } }); });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    if (state.unavailable) return json(res, 503, { error: 'Synthetic school-server outage' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/fixture/sign-in') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'fixture_session=staff; HttpOnly; SameSite=Lax; Path=/' });
      res.end('<!doctype html><title>Lunch fixture sign-in</title>Fixture staff session'); return;
    }
    if (url.pathname === '/fixture/scanner') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>[hidden]{display:none!important}</style><main id="myGateAttendanceView">${scannerCard}</main><script>window.attendigoStaffIdentity=fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'}).then(r=>r.json()).then(d=>d.user);window.Html5Qrcode=class{async start(a,b,read){this.isScanning=true;window.fixtureDecoded=read;}async stop(){this.isScanning=false;}async clear(){}};</script><script src="${scannerSrc}"></script>`); return;
    }
    if (url.pathname.startsWith('/api/')) {
      const signedIn = /(?:^|;\s*)fixture_session=staff(?:;|$)/.test(req.headers.cookie || '');
      if (url.pathname === '/api/auth/me') { state.cookieChecks.push(signedIn); return json(res, !signedIn ? 401 : state.authCode, signedIn && state.authCode === 200 ? { user, expiresAt } : { error: 'Fixture staff authorization denied' }); }
      if (!signedIn) return json(res, 401, {});
      if (url.pathname === '/api/staff-attendance/lunch/redeem') {
        state.onlinePosts++; const item = await readBody(req); state.onlineChallenges.push(item.challengeId);
        if (state.redeemCode === 201) { state.officialEntries++; return json(res, 201, { status: 'VERIFIED', slot: 'AM_OUT' }); }
        return json(res, state.redeemCode, { error: 'This department QR is not available to your account.', code: 'DEPARTMENT_MISMATCH' });
      }
      if (url.pathname === '/api/staff-attendance/lunch/offline-redeem') {
        const item = await readBody(req); state.offlinePosts++;
        const verified = verifyCaptureProof(item, { ...user, type: 'SCHOOL_USER' }, issuer);
        if (!verified) return json(res, 403, { code: 'INVALID_CAPTURE_PROOF', error: 'Fixture device proof rejected' });
        const receipt = { receiptId: 'fixture-receipt-' + state.offlinePosts, schoolId: user.schoolId, accountId: user.userId, operationId: item.operationId, operationType: 'LUNCH_OFFLINE_QR', outcome: 'REVIEW_REQUIRED', payloadSha256: payloadDigest(item) };
        state.receipts.set(item.operationId, receipt);
        return json(res, 201, { recorded: true, pendingVerification: true, status: 'PENDING_VERIFICATION', receipt: state.receiptMode === 'bad' ? { ...receipt, payloadSha256: '0'.repeat(64) } : receipt });
      }
      if (url.pathname.startsWith('/api/offline/receipts/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/offline/receipts/'.length)), receipt = state.receipts.get(id);
        if (!receipt) return json(res, 404, {});
        return json(res, 200, { confirmed: true, status: 'PENDING_VERIFICATION', receipt: state.receiptMode === 'bad' ? { ...receipt, payloadSha256: '0'.repeat(64) } : receipt });
      }
      return json(res, 200, { ok: true });
    }
    const full = path.resolve(publicRoot, '.' + url.pathname);
    if (!full.startsWith(publicRoot + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(full).pipe(res);
  } catch { json(res, 500, { error: 'Fixture handler failed' }); }
});
let origin;
const qrLink = n => `${origin}/staff-lunch-checkin.html#${new URLSearchParams({ id: uuid(n), token: qrToken })}`;
async function prepare(page) {
  const input = leaseInput(), context = offlineAuthorizationContext(input);
  const began = await page.evaluate(ctx => window.AttendigoOfflineAuthorizationStore.begin('TEACHER', ctx), context);
  const lease = issueOfflineLease({ ...input, devicePublicKey: began.devicePublicKey });
  const ok = await page.evaluate(args => window.AttendigoOfflineAuthorizationStore.complete('TEACHER', args.generation, args.lease, args.context), { generation: began.generation, lease, context });
  assert.equal(ok, true);
}
async function queueRows(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('attendigo-device-attendance-v1', 2);
    request.onsuccess = () => { const db = request.result; if (!db.objectStoreNames.contains('events')) { db.close(); resolve([]); return; } const tx = db.transaction('events'), get = tx.objectStore('events').getAll(); get.onsuccess = () => { resolve(get.result); db.close(); }; get.onerror = () => reject(get.error); };
    request.onerror = () => reject(request.error);
  }));
}
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await playwright[engine].launch({ headless: true, ...(engine === 'chromium' ? { ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const errors = []; context.on('page', page => page.on('pageerror', error => errors.push(String(error))));
  await context.addInitScript(expectedOrigin => {
    // Chromium also runs init scripts in the opaque initial about:blank page.
    // Keep the strict storage check on the real app document only.
    if (location.origin !== expectedOrigin) return;
    window.fixtureInitialSessionLength = sessionStorage.length;
    Object.defineProperty(window, 'attendigoPreciseLocation', { configurable: true, get: () => ({ collectPreciseLocation: async () => ({ latitude: 7.1, longitude: 125.6, accuracy: 8, timestamp: Date.now() }) }), set() {} });
  }, origin);
  try {
    const login = await context.newPage(); await login.goto(origin + '/fixture/sign-in');
    if(engine==='chromium'){
      const tab=await context.newPage();
      await tab.goto(qrLink(700));await tab.waitForSelector('#lunchConfirm');await prepare(tab);
      const scope=offlineAuthorizationContext(leaseInput()).expected;
      const now=Date.now(),codes={};
      for(let i=0;i<10;i++)codes[Math.floor(now/30000)*30+i*30]={id:uuid(100+i).replace('-4aaa-','-8aaa-'),token:qrToken};
      async function prepareRoutes(tab,entries){
        const grant={codes,point:{latitude:7.1,longitude:125.6,radiusMeters:100},until:now+300000};
        const date=new Date(now+28800000).toISOString().slice(0,10);
        await tab.route('**/api/staff-attendance/lunch/offline-pass',r=>r.fulfill({json:{...scope,date,
          slots:Object.fromEntries(entries.map(slot=>[slot,grant]))}}));
        await tab.route('**/api/staff-attendance/lunch/presenter?*',r=>r.fulfill({json:{assigned:true,isCurrentPresenter:true}}));
        await tab.route('**/api/staff-attendance/lunch/self/status',r=>r.fulfill({json:{schoolDate:date,authorizedSlots:entries,events:[]}}));
      }
      await prepareRoutes(tab,['AM_OUT']);
      async function mountPresenter(tab,blank=false) {
        await tab.evaluate(async ({html,user})=>{
          const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
          window.AttendigoInlineOffline={getContext:()=>({claims})};
          document.body.insertAdjacentHTML('beforeend',html);
          window.attendigoStaffIdentity=Promise.resolve(user);
          Object.defineProperty(window,'attendigoPreciseLocation',{value:{collectPreciseLocation:async()=>({
            latitude:7.1,longitude:125.6,accuracyMeters:window.fixtureAccuracy||5,capturedAt:Date.now()})}});
        },{html:'<section id="teacherLunchQrView">'+portal.slice(portal.indexOf('<section class="staff-lunch-panel" id="staffLunchPresenterCard"'),portal.indexOf('<section id="officialBusinessView"')),user});
        await tab.addScriptTag({path:path.join(publicRoot,'offline-snapshot-store.js')});
        await tab.addScriptTag({path:path.join(publicRoot,'offline-qr-render.js')});
        if(blank)await tab.evaluate(()=>document.querySelector('#staffLunchPresenterSlot').selectedIndex=-1);
        await tab.addScriptTag({path:path.join(publicRoot,'staff-lunch-ui.js')});
        await tab.waitForFunction(()=>document.querySelector('#staffLunchReady').textContent.includes('Saved on this device'),null,{timeout:5000});
      }
      async function chooseAndSave(page,slot){
        await page.selectOption('#staffLunchPresenterSlot',slot);
        await page.waitForFunction(async expected=>{
          const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
          return (await window.AttendigoOfflineSnapshots.readLunch(claims))?.selectedSlot===expected;
        },slot,{timeout:5000});
      }
      await mountPresenter(tab);
      const profile=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lunch-restart-'));
      const launch=()=>playwright.chromium.launchPersistentContext(profile,{
        executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']
      });
      // Use the actual lease, QR renderer, storage and queue. Supply only the
      // cached shell locally so this test never depends on the school network.
      let persistent=await launch();
      try {
        const first=await persistent.newPage();
        await first.goto(origin+'/fixture/sign-in');
        await first.goto(qrLink(701));await prepare(first);
        await prepareRoutes(first,['AM_OUT','PM_IN']);
        await mountPresenter(first);
        await chooseAndSave(first,'PM_IN');
        await first.evaluate(async ()=>{
          const store=window.AttendigoOfflineSnapshots;
          const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
          await store.save(claims,{data:{dashboard:true}});
          if(!(await store.readLunch(claims))?.pass.slots.PM_IN)throw Error("Missing saved pass");
          if(await store.readLunch({...claims,epoch:'other'}))throw Error('Session mismatch accepted');
          if(!(await store.read(claims)).data.dashboard)throw Error('Dashboard lost');
        });
        await persistent.close();
        for(const [index,slot] of ['PM_IN','AM_OUT','PM_IN'].entries()){
          persistent=await launch();
          await persistent.setOffline(true);
          const cold=await persistent.newPage();
          await cold.route(origin+'/fixture/cached',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
          await cold.goto(origin+'/fixture/cached');
          await cold.reload();
          for(const file of ['offline-lease-crypto.js','offline-authorization-store.js','offline-attendance.js'])
            await cold.addScriptTag({path:path.join(publicRoot,file)});
          await mountPresenter(cold,true);
          await cold.waitForSelector('#staffLunchIssueQr:enabled',{timeout:5000});
          assert.equal(await cold.inputValue('#staffLunchPresenterSlot'),slot);
          assert.match(await cold.innerText('#staffLunchPresenterStatus'),/GPS required/);
          assert.equal(await cold.isHidden('#staffLunchQrImage'),true);
          await cold.click('#staffLunchIssueQr',{timeout:5000});
          await cold.waitForFunction(()=>document.querySelector('#staffLunchQrImage').naturalWidth>100,null,{timeout:5000});
          if(index===2){
            // The saved AM slot expired. PM remains valid for display even
            // though both self punches have already been queued.
            assert.equal(await cold.isDisabled('#staffLunchSelfIn'),true);
            assert.equal(await cold.isDisabled('#staffLunchSelfOut'),true);
            assert.equal((await queueRows(cold)).length,2);
            break;
          }
          if(slot==='AM_OUT')assert.equal(await cold.isDisabled('#staffLunchSelfIn'),true);
          await cold.click(slot==='AM_OUT'?'#staffLunchSelfOut':'#staffLunchSelfIn',{timeout:5000});
          await cold.waitForFunction(()=>document.querySelector('#staffLunchSelfStatus').textContent.includes('Saved on this device')&&
            document.querySelector('#staffLunchSelfIn').disabled,null,{timeout:5000});
          const expected=slot==='PM_IN'?1:2;
          for(let i=0;i<30&&(await queueRows(cold)).length<expected;i++)await cold.waitForTimeout(100);
          assert.equal((await queueRows(cold)).length,expected);
          if(slot==='PM_IN')await chooseAndSave(cold,'AM_OUT');
          else await cold.evaluate(async()=>{
            const claims=await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER');
            const store=window.AttendigoOfflineSnapshots;
            const saved=await store.readLunch(claims);
            saved.pass.slots.AM_OUT.until=Date.now()-1;
            await store.saveLunch(claims,saved);
          });
          await persistent.close();
        }
        console.log('PASS three offline Chromium restarts, blank selection recovery, expired slot fallback, signed punches, isolation and duplicate prevention');
      }finally{await persistent.close();fs.rmSync(profile,{recursive:true,force:true});}
      await context.setOffline(true);
      await tab.waitForFunction(()=>document.querySelector('#staffLunchPresenterStatus').textContent.includes('Offline'),null,{timeout:5000});
      await tab.evaluate(()=>window.fixtureAccuracy=80);
      await tab.click('#staffLunchIssueQr',{timeout:5000});
      await tab.waitForFunction(()=>document.querySelector('#staffLunchPresenterStatus').textContent.includes('25 m'),null,{timeout:5000});
      await tab.evaluate(()=>window.fixtureAccuracy=5);
      await tab.click('#staffLunchIssueQr');
      await tab.waitForFunction(()=>document.querySelector('#staffLunchQrImage').naturalWidth>100,null,{timeout:5000});
      assert.equal((await queueRows(tab)).length,0);
      await tab.click('#staffLunchSelfOut',{timeout:5000});
      await tab.waitForFunction(()=>document.querySelector('#staffLunchSelfStatus').textContent.includes('Saved on this device'),null,{timeout:5000});
      assert.equal((await queueRows(tab)).length,1);
      assert.equal(await tab.isDisabled('#staffLunchSelfOut'),true);
      assert.equal(await tab.isDisabled('#staffLunchSelfIn'),true);
      await tab.selectOption('#staffLunchPresenterSlot','PM_IN');
      assert.equal(await tab.isHidden('#staffLunchQrImage'),true);
      await tab.getByText('Choose AM Out to generate an offline QR.',{exact:true}).waitFor({timeout:5000});
      assert.equal(await tab.isDisabled('#staffLunchIssueQr'),true);
      state.receiptMode='good';await context.setOffline(false);
      await tab.evaluate(()=>window.AttendigoOffline.sync({manual:true}));
      for(let n=0;n<30&&(await queueRows(tab)).length;n++)await tab.waitForTimeout(100);
      assert.equal((await queueRows(tab)).length,0);
      assert.equal(state.officialEntries,0);
      await tab.goto(origin+'/staff-lunch-checkin.html#'+new URLSearchParams(Object.values(codes)[0]));
      await tab.getByText('Save for independent review',{exact:true}).click({timeout:5000});
      await tab.waitForFunction(()=>document.querySelector('#lunchStatus').textContent.includes('server received'),null,{timeout:5000});
      assert.equal(state.officialEntries,0);assert.equal(state.offlinePosts,2);
      await tab.close();state.receiptMode='bad';state.receipts.clear();state.offlinePosts=0;
      console.log('PASS prepared presenter GPS refusal, offline QR display, signed personal punch, slot switch and reconnect receipt');
    }
    const online = await context.newPage(); await online.goto(qrLink(1));
    await online.locator('#lunchConfirm').waitFor({ state: 'visible' });
    assert.equal(await online.locator('#lunchLogin').isVisible(), false);
    assert.match(await online.locator('#lunchName').innerText(), /Fixture Teacher/);
    assert.equal(new URL(online.url()).hash, '', 'QR credential leaves the address bar');
    assert.equal(state.onlinePosts, 0);
    await online.locator('#lunchConfirm').click();
    await online.waitForFunction(() => document.getElementById('lunchStatus').dataset.kind === 'success');
    assert.equal(state.onlinePosts, 1);
    console.log('PASS new lunch QR tab reuses HttpOnly staff cookie; explicit confirmation writes once');
    await online.goto(qrLink(99));
    await online.locator('#lunchConfirm').waitFor({ state: 'visible' });
    assert.equal(new URL(online.url()).hash, '');
    assert.notEqual(await online.locator('#lunchStatus').getAttribute('data-kind'), 'success');
    assert.equal(state.onlinePosts, 1, 'opening the next QR requires fresh explicit confirmation');
    await online.locator('#lunchConfirm').click();
    await online.waitForFunction(() => document.getElementById('lunchStatus').dataset.kind === 'success');
    assert.deepEqual(state.onlineChallenges, [uuid(1), uuid(99)]);
    const officialEntries = state.officialEntries;
    console.log('PASS reused QR tab resets prior success and submits the newly opened challenge');

    const scanner = await context.newPage(); await scanner.goto(origin + '/fixture/scanner');
    await scanner.locator('#staffLunchScannerCard').waitFor({ state: 'visible' });
    await scanner.locator('summary').click();
    await scanner.locator('#staffLunchScannerLink').fill(qrLink(2).replace(origin, 'https://foreign.invalid'));
    await scanner.locator('#staffLunchScannerContinue').click();
    assert.match(await scanner.locator('#staffLunchScannerStatus').innerText(), /not a valid lunch QR link/);
    assert.equal(new URL(scanner.url()).pathname, '/fixture/scanner');
    await scanner.locator('#staffLunchScannerLink').fill(qrLink(2));
    await scanner.locator('#staffLunchScannerContinue').click();
    await scanner.locator('#lunchConfirm').waitFor({ state: 'visible' });
    assert.equal(new URL(scanner.url()).origin, origin);
    assert.equal(await scanner.locator('#lunchLogin').isVisible(), false);
    await scanner.goto(origin + '/fixture/scanner'); await scanner.locator('#staffLunchScannerOpen').click();
    await scanner.waitForFunction(() => typeof window.fixtureDecoded === 'function');
    await scanner.evaluate(raw => window.fixtureDecoded(raw), qrLink(3));
    await scanner.locator('#lunchConfirm').waitFor({ state: 'visible' });
    assert.equal(new URL(scanner.url()).origin, origin);
    console.log('PASS shipped paste and camera-decode paths retain current signed-in origin and reject foreign links (camera input fixture)');

    await prepare(scanner);
    await scanner.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
    await scanner.waitForFunction(() => navigator.serviceWorker.controller);
    for (const page of context.pages()) await page.close();
    state.unavailable = true; if (engine !== 'webkit') await context.setOffline(true);
    let cold = await context.newPage(); await cold.goto(qrLink(4));
    await cold.waitForFunction(() => !document.getElementById('lunchConfirm').hidden && document.getElementById('lunchConfirm').textContent.includes('review'));
    assert.equal(await cold.evaluate(() => window.fixtureInitialSessionLength), 0);
    assert.equal(await cold.locator('#lunchLogin').isVisible(), false);
    await cold.locator('#lunchConfirm').click();
    await cold.waitForFunction(() => document.getElementById('lunchStatus').textContent.startsWith('Saved on this device for review'));
    let rows = await queueRows(cold); assert.equal(rows.length, 1); assert.equal(rows[0].type, 'LUNCH_OFFLINE_QR'); assert.equal(rows[0].status, 'PENDING');
    assert.ok(rows[0].encrypted); assert.ok(!JSON.stringify(rows[0]).includes(qrToken));
    const operationId = rows[0].id;
    await cold.close(); cold = await context.newPage(); await cold.goto(qrLink(5));
    await cold.locator('#lunchConfirm').waitFor({ state: 'visible' });
    rows = await queueRows(cold); assert.equal(rows.length, 1); assert.equal(rows[0].id, operationId);
    assert.equal(state.officialEntries, officialEntries, 'offline queue did not create an official DTR punch');
    console.log('PASS clean lunch shell cold-reopens with signed lease; capture is signed, encrypted, durable and explicitly pending review');

    const uploaded = cold.waitForResponse(response => new URL(response.url()).pathname === '/api/staff-attendance/lunch/offline-redeem' && response.status() === 201);
    state.unavailable = false; if (engine !== 'webkit') await context.setOffline(false);
    await Promise.all([
      uploaded,
      cold.evaluate(() => window.dispatchEvent(new Event('online')))
    ]);
    // Await the resolved IndexedDB state in Node. A Promise-returning browser
    // predicate must not let receipt recovery race the prior synchronization.
    const receiptRetryDeadline = Date.now() + 30000;
    let receiptRetryPersisted = false;
    while (Date.now() < receiptRetryDeadline) {
      receiptRetryPersisted = await cold.evaluate(async () => {
        const rows = await window.AttendigoOffline.pending(), snapshot = await window.AttendigoOffline.snapshot();
        return rows.length === 1 && rows[0].attempts > 0 && !snapshot.syncing;
      });
      if (receiptRetryPersisted) break;
      await cold.waitForTimeout(50);
    }
    assert.equal(receiptRetryPersisted, true, 'Mismatched receipt must leave one durable retry before recovery');
    assert.equal(state.offlinePosts, 1);
    assert.equal((await queueRows(cold)).length, 1);
    assert.notEqual(await cold.locator('#lunchStatus').getAttribute('data-kind'), 'success');
    state.receiptMode = 'valid';
    const result = await cold.evaluate(() => window.AttendigoOffline.sync({ manual: true }));
    assert.equal(result.confirmations[operationId].status, 'REVIEW_REQUIRED');
    assert.equal((await queueRows(cold)).length, 0);
    assert.equal(state.offlinePosts, 1, 'receipt recovery avoids replaying the committed upload');
    const receiptState = await cold.evaluate(async () => { const claims = await window.AttendigoOfflineAuthorizationStore.authorize('TEACHER'); return window.AttendigoOffline.snapshotForVerifiedClaims(claims); });
    assert.equal(receiptState.confirmedCount, engine==='chromium'?3:1); assert.equal(state.officialEntries, officialEntries);
    console.log('PASS mismatched receipt retains the capture; matching scoped receipt recovers and dequeues without duplicate upload or DTR verification');

    for (const code of [401, 403, 428]) {
      state.authCode = 200; state.unavailable = false;
      await cold.close(); cold = await context.newPage(); await cold.goto(qrLink(10 + code));
      await cold.locator('#lunchConfirm').waitFor({ state: 'visible' }); await prepare(cold);
      state.authCode = code;
      await cold.close(); cold = await context.newPage(); await cold.goto(qrLink(20 + code));
      await cold.waitForFunction(() => document.getElementById('lunchStatus').dataset.kind === 'error');
      assert.equal(await cold.locator('#lunchConfirm').isVisible(), false);
      assert.equal(await cold.evaluate(() => window.AttendigoOfflineAuthorizationStore.authorize('TEACHER')), null);
      state.unavailable = true; await cold.evaluate(() => window.dispatchEvent(new Event('offline')));
      await cold.waitForFunction(() => document.getElementById('lunchStatus').textContent.includes('Nothing has been saved here.'));
      assert.equal((await queueRows(cold)).length, 0);
      assert.equal(await cold.locator('#lunchConfirm').isVisible(), false);
      await cold.close(); cold = await context.newPage(); await cold.goto(qrLink(30 + code));
      await cold.waitForFunction(() => document.getElementById('lunchStatus').textContent.includes('Nothing has been saved here.'));
      assert.equal(await cold.locator('#lunchConfirm').isVisible(), false);
      assert.equal(await cold.evaluate(() => window.AttendigoOfflineAuthorizationStore.authorize('TEACHER')), null);
    }
    state.unavailable = false; state.authCode = 200; state.redeemCode = 403;
    await cold.close(); cold = await context.newPage(); await cold.goto(qrLink(50));
    await cold.locator('#lunchConfirm').waitFor({ state: 'visible' }); await prepare(cold);
    await cold.locator('#lunchConfirm').click();
    await cold.waitForFunction(() => document.getElementById('lunchStatus').dataset.kind === 'error');
    const deniedMessage = await cold.locator('#lunchStatus').innerText();
    state.unavailable = true;
    await cold.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    assert.equal(await cold.locator('#lunchConfirm').isVisible(), false);
    assert.equal(await cold.locator('#lunchStatus').innerText(), deniedMessage);
    assert.equal((await queueRows(cold)).length, 0);
    assert.ok(state.cookieChecks.every(Boolean)); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ suite: 'staff-lunch-browser', browser: engine, viewport: '390x844', existingCookieReused: true, reusedTabAcceptsNewQr: true, pasteAndCameraOriginRetained: true, signedCaptureDurable: true, receiptBoundDequeue: true, permanentDenialBlocksCapture: true, unavailableMode: engine === 'webkit' ? 'server-wide HTTP 503' : 'browser network offline', geolocation: 'fixture', camera: 'decoded-input fixture', uncaughtErrors: errors.length }));
  } finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; server.close(); });
