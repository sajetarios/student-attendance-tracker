'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('public/staff-lunch-ui.js','utf8');
const id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',token='A'.repeat(43);
const link='https://attendigo.tech/staff-lunch-checkin.html#'+new URLSearchParams({id,token});
async function harness({online=true,origin='https://attendigo.tech',cameraStart,prepared=false}={}){
 const els={},events={},docEvents={},navigations=[],cameras=[];
 const el=id=>els[id]??={hidden:true,disabled:false,value:'',dataset:{},events:{},classList:{toggle(){}},addEventListener(k,fn){this.events[k]=fn;}};
 const document={hidden:false,getElementById:el,addEventListener(k,fn){docEvents[k]=fn;}};
 const loc=new URL(origin);loc.assign=path=>{navigations.push(path);};
 const navigator={onLine:online};let observer;
 class Camera{
  constructor(){this.isScanning=false;this.stops=0;this.clears=0;cameras.push(this);}
  async start(device,config,decode){this.decode=decode;this.device=device;if(cameraStart)await cameraStart();this.isScanning=true;}
  async stop(){this.stops++;this.isScanning=false;}
  async clear(){this.clears++;}
 }
 const window={Html5Qrcode:Camera,attendigoStaffIdentity:Promise.resolve({role:'SCHOOL_ADMIN',schoolId:'school-a',userId:'staff-a'}),addEventListener(k,fn){events[k]=fn;}};
 if(prepared)window.AttendigoOfflineAuthorizationStore={authorize:async()=>({role:'SCHOOL_ADMIN',schoolId:'school-a',accountId:'staff-a'})};
 const context={document,window,location:loc,navigator,URL,URLSearchParams,MutationObserver:class{constructor(fn){observer=fn;}observe(){}},Intl,Date};
 vm.runInNewContext(source,context);
 const flush=async()=>{for(let i=0;i<25;i++)await Promise.resolve();};
 await flush();return {els,events,docEvents,navigations,cameras,navigator,window,document,flush,observe:()=>observer()};
}
test('valid pasted lunch QR stays on current signed-in origin and is consumed once',async()=>{
 const h=await harness();h.els.staffLunchScannerLink.value=link;
 h.els.staffLunchScannerContinue.events.click();h.els.staffLunchScannerContinue.events.click();await h.flush();
 assert.deepEqual(h.navigations,['/staff-lunch-checkin.html#'+new URLSearchParams({id,token})]);
 assert.equal(h.els.staffLunchScannerLink.value,'');
});
test('scanner rejects foreign origins, credentials, non-lunch routes and QR tokens in queries',async()=>{
 for(const bad of [link.replace('attendigo.tech','unrelated.invalid'),link.replace('https://','https://name:secret@'),
  link.replace('staff-lunch-checkin','class-qr-checkin'),link.replace('.html#','.html?'),link.replace(id,'invalid'),
  link.replace('https://attendigo.tech','https://attendigo-staging.onrender.com')]){
  const h=await harness();h.els.staffLunchScannerLink.value=bad;h.els.staffLunchScannerContinue.events.click();await h.flush();
  assert.equal(h.navigations.length,0);assert.match(h.els.staffLunchScannerStatus.textContent,/not a valid lunch QR/);
 }
});
test('known production alias returns to existing origin while staging remains isolated',async()=>{
 const alias=await harness({origin:'https://student-attendance-tracker-jmp4.onrender.com'});
 alias.els.staffLunchScannerLink.value=link;alias.els.staffLunchScannerContinue.events.click();await alias.flush();
 assert.equal(alias.navigations.length,1);assert.ok(alias.navigations[0].startsWith('/staff-lunch-checkin.html#'));
 const staging=await harness({origin:'https://attendigo-staging.onrender.com'});
 staging.els.staffLunchScannerLink.value=link;staging.els.staffLunchScannerContinue.events.click();await staging.flush();assert.equal(staging.navigations.length,0);
});
test('rapid camera callbacks stop the camera and navigate only once',async()=>{
 const h=await harness();await h.els.staffLunchScannerOpen.events.click();
 h.cameras[0].decode(link);h.cameras[0].decode(link);await h.flush();
 assert.equal(h.navigations.length,1);assert.equal(h.cameras[0].stops,1);assert.equal(h.cameras[0].clears,1);
});
test('camera is released after hidden tab, page exit, or attendance view change',async()=>{
 for(const cause of ['hidden','pagehide','view']){
  const h=await harness();await h.els.staffLunchScannerOpen.events.click();
  if(cause==='hidden'){h.document.hidden=true;h.docEvents.visibilitychange();}
  if(cause==='pagehide')h.events.pagehide();
  if(cause==='view'){h.els.myGateAttendanceView.hidden=true;h.observe();}
  await h.flush();assert.equal(h.cameras[0].stops,1);assert.equal(h.cameras[0].clears,1);
 }
});
test('stopping while camera permission is pending releases a late camera stream',async()=>{
 let release;const h=await harness({cameraStart:()=>new Promise(resolve=>{release=resolve;})});
 const starting=h.els.staffLunchScannerOpen.events.click();await h.flush();
 const stopping=h.els.staffLunchScannerStop.events.click();release();await starting;await stopping;
 assert.equal(h.cameras[0].stops,1);assert.equal(h.cameras[0].clears,1);assert.equal(h.navigations.length,0);
});
test('offline mode gives actionable fallback without an unconfirmed write or navigation',async()=>{
 const h=await harness({online:false});
 h.els.staffLunchScannerLink.value=link;h.els.staffLunchScannerContinue.events.click();await h.flush();
 assert.equal(h.navigations.length,0);assert.equal(h.cameras.length,0);assert.match(h.els.staffLunchScannerStatus.textContent,/Gatekeeper/);
 h.navigator.onLine=true;h.events.online();assert.equal(h.els.staffLunchScannerOpen.disabled,false);
});
test('camera error leaves paste fallback usable and permits restart',async()=>{
 const h=await harness({cameraStart:()=>{throw Error('denied');}});await h.els.staffLunchScannerOpen.events.click();
 assert.equal(h.els.staffLunchScannerOpen.disabled,false);assert.match(h.els.staffLunchScannerStatus.textContent,/paste/);
 h.els.staffLunchScannerLink.value=link;h.els.staffLunchScannerContinue.events.click();await h.flush();assert.equal(h.navigations.length,1);
});

test('prepared offline staff can scan or paste into the cached confirmation shell',async()=>{
 const h=await harness({online:false,prepared:true});await h.els.staffLunchScannerOpen.events.click();
 h.cameras[0].decode(link);h.cameras[0].decode(link);await h.flush();
 assert.equal(h.navigations.length,1);assert.equal(h.cameras[0].stops,1);
});
