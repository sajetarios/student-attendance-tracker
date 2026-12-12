'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('public/admin-request-notifications.js','utf8');
const now=Date.parse('2026-12-12T04:00:00Z');
const paths=['/api/student-portal/requests','/api/guardians/requests','/api/photos/requests','/api/special-programs/requests'];
const settle=()=>new Promise(setImmediate);

function fixture({role='SCHOOL_ADMIN',responses={},waitFor}={}){
 const elements=new Map(),documentListeners=new Map(),windowListeners=new Map();
 const add=(map,name,fn)=>map.set(name,[...(map.get(name)||[]),fn]);
 const element=id=>{
  if(!elements.has(id))elements.set(id,{
   hidden:true,disabled:false,textContent:'',attributes:{},listeners:new Map(),
   classList:{add(){}},setAttribute(name,value){this.attributes[name]=value;},
   addEventListener(name,fn){add(this.listeners,name,fn);},
   querySelector(selector){return selector==='small'?element(id+'-note'):null;},
   scrollIntoView(){},focus(){},contains(){return false;}
  });
  return elements.get(id);
 };
 const navigator={onLine:true},calls=[],alerts=[],events=[];
 const window={__attendigoVerifiedSession:{user:{role},offline:false},
  attendigoStaffIdentity:Promise.resolve({role}),setInterval(){},
  AppDialog:{confirm:async()=>true,alert:async message=>alerts.push(message)},
  addEventListener(name,fn){add(windowListeners,name,fn);}};
 const document={hidden:false,getElementById:element,
  addEventListener(name,fn){add(documentListeners,name,fn);},querySelector(){return null;},dispatchEvent(event){events.push(event.type);}};
 class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
 const fetch=async path=>{
  calls.push(path);
  if(waitFor)await waitFor;
  const body=responses[path];
  if(body instanceof Error)throw body;
  return {ok:true,json:async()=>body===undefined?{requests:[]}:body};
 };
 vm.runInNewContext(source,{window,document,navigator,fetch,Date:FixtureDate,location:{hash:''},URL,
  CustomEvent:class{constructor(type){this.type=type;}},console});
 return {element,window,navigator,calls,responses,alerts,events,
  async refresh(){await Promise.all((documentListeners.get('attendigo:requests-changed')||[]).map(fn=>fn()));await settle();},
  async connectivity(online){navigator.onLine=online;await Promise.all((windowListeners.get(online?'online':'offline')||[]).map(fn=>fn()));await settle();}};
}

test('School Admin requests identify the reviewer and age only pending records from the authorized results',async()=>{
 const f=fixture({responses:{[paths[0]]:{requests:[
  {status:'PENDING',createdAt:'2026-12-10T04:00:00Z'},
  {status:'APPROVED',createdAt:'2026-01-01T00:00:00Z'}]},
  [paths[2]]:{requests:[{createdAt:'2026-12-12T03:30:00Z'}]}}});
 await settle();
 assert.equal(f.calls.length,4);
 assert.equal(f.element('adminStudentRequestCount').textContent,'1');
 assert.equal(f.element('adminOverviewRequests').textContent,'2');
 assert.equal(f.element('adminStudentRequestsShortcut-note').textContent,'Reviewer: School Admin · Oldest shown: 2 days');
 assert.equal(f.element('adminPhotoRequestsShortcut-note').textContent,'Reviewer: School Admin · Oldest shown: 30 min');
 assert.match(f.element('adminNotificationFoot').textContent,/2 pending requests shown/);
});

test('partial request failure withholds the overall count and failed category, then recovers on retry',async()=>{
 const f=fixture({responses:{[paths[0]]:{requests:[{status:'PENDING',createdAt:'2026-12-12T02:00:00Z'}]}}});
 await settle();
 assert.equal(f.element('adminOverviewRequests').textContent,'1');
 f.responses[paths[0]]=Error('Simulated network failure');
 await f.refresh();
 assert.equal(f.element('adminStudentRequestCount').textContent,'Unavailable');
 assert.equal(f.element('adminOverviewRequests').textContent,'Unavailable');
 assert.equal(f.element('adminRequestsNavBadge').textContent,'—');
 assert.match(f.element('adminNotificationFoot').textContent,/Refresh to retry/);
 assert.doesNotMatch(f.element('adminNotificationFoot').textContent,/All caught up|No pending/);
 f.responses[paths[0]]={requests:[]};
 await f.refresh();
 assert.equal(f.element('adminOverviewRequests').textContent,'0');
 assert.equal(f.element('adminRequestsNavBadge').hidden,true);
 assert.match(f.element('adminNotificationFoot').textContent,/No pending requests in the loaded results/);
});

test('offline transition and a late response cannot present cached counts as current',async()=>{
 let release;
 const waitFor=new Promise(resolve=>{release=resolve;});
 const f=fixture({waitFor,responses:{[paths[2]]:{requests:[{createdAt:'2026-12-12T02:00:00Z'}]}}});
 await settle();
 assert.equal(f.element('adminOverviewRequests').textContent,'Loading…');
 await f.connectivity(false);
 assert.equal(f.element('adminOverviewRequests').textContent,'Offline');
 release();await settle();
 assert.equal(f.element('adminPhotoRequestCount').textContent,'Offline');
 assert.match(f.element('adminPhotoRequestsShortcut-note').textContent,/Connect to check requests/);
 await f.connectivity(true);
 assert.equal(f.element('adminOverviewRequests').textContent,'1');
});

test('malformed results and missing or future timestamps do not become verified zeros or invented ages',async()=>{
 const f=fixture({responses:{[paths[0]]:{requests:null},[paths[2]]:{requests:[{createdAt:null}]},
  [paths[3]]:{requests:[{status:'PENDING',createdAt:'2026-12-13T04:00:00Z'}]}}});
 await settle();
 assert.equal(f.element('adminStudentRequestCount').textContent,'Unavailable');
 assert.equal(f.element('adminOverviewRequests').textContent,'Unavailable');
 assert.match(f.element('adminPhotoRequestsShortcut-note').textContent,/Request age unavailable/);
 assert.match(f.element('adminProgramRequestsShortcut-note').textContent,/Request age unavailable/);
});

test('non-admin roles do not request or refresh the School Admin approval inbox',async()=>{
 const f=fixture({role:'TEACHER'});await settle();await f.refresh();
 assert.deepEqual(f.calls,[]);
});


test('a malformed or mismatched successful photo response cannot remove a pending review',async()=>{
 for(const acknowledgment of [null,{},{ok:false,status:'APPROVED'},{ok:true,status:'REJECTED'}]){
  const id='11111111-1111-4111-8111-111111111111';
  const f=fixture({responses:{[paths[2]]:{requests:[{requestId:id,createdAt:'2026-12-12T02:00:00Z'}]},
   ['/api/photos/requests/'+id+'/review']:acknowledgment}});
  await settle();
  const button={disabled:false,dataset:{photoId:id,photoDecision:'APPROVED'},closest:()=>({querySelectorAll:()=>[button]})};
  await f.element('adminPhotoReviewList').listeners.get('click')[0]({target:{closest:()=>button}});
  assert.equal(f.element('adminPhotoRequestCount').textContent,'1');
  assert.equal(button.disabled,false);
  assert.match(f.alerts.at(-1),/could not be verified.*Refresh the inbox/);
  assert.deepEqual(f.events,[],'No refresh/success notification is emitted for an unverified acknowledgment');
 }
});
