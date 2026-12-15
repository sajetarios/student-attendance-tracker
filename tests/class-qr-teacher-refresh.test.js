'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/class-qr-teacher.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function harness(classes=[{periodId:'period',startTime:'00:00',endTime:'23:59'}]){
 let now=0,interval=null,qrRequests=0,fail=false,closed=false,delay=null;
 const elements=new Map(),events={},windowEvents={};
 const el=id=>{if(!elements.has(id))elements.set(id,{value:'period',disabled:false,hidden:false,textContent:'',classList:{toggle(){},contains(){return false;}},setAttribute(){},addEventListener(){},children:[],append(child){this.children.push(child);}});return elements.get(id);};
 const reply=(data,status=200)=>({ok:status<400,status,json:async()=>data});
 const document={getElementById:el,createElement:()=>({}),body:{style:{}},visibilityState:'visible',addEventListener:(name,fn)=>{events[name]=fn;}};
 const window={addEventListener:(name,fn)=>{windowEvents[name]=fn;}};
 const fetch=async(url)=>{
  if(url==='/api/auth/me')return reply({user:{role:'TEACHER'}});
  if(url==='/api/class-qr/today')return reply({date:'2026-11-25',classes});
  if(url==='/api/class-qr/sessions')return reply({sessionId:'session'});
  if(url.endsWith('/close'))return reply({});
  if(url.endsWith('/qr')){
   qrRequests++;
   if(delay)await delay;
   if(closed)return reply({error:'QR attendance closed.'},410);
   if(fail)throw Error('Network disconnected');
   return reply({qrImage:'data:qr-'+qrRequests,serverTime:new Date(0).toISOString(),rotationSeconds:60,validUntil:new Date(60000).toISOString(),acceptUntil:new Date(180000).toISOString(),closesAt:new Date(3600000).toISOString()});
  }
  throw Error('Unexpected URL '+url);
 };
 vm.runInNewContext(source,{document,window,fetch,location:{replace(){}},AbortController,performance:{now:()=>now},setTimeout:()=>1,clearTimeout(){},setInterval:fn=>{interval=fn;return 1;},clearInterval(){interval=null;},Date,Intl});
 await settle();
 return {el,events,windowEvents,start:()=>el('start').onclick(),close:()=>el('close').onclick(),tick:async(ms)=>{now+=ms;interval?.();await settle();},fail:v=>{fail=v;},closed:v=>{closed=v;},count:()=>qrRequests,active:()=>!!interval,delay:v=>{delay=v;}};
}
test('transient QR refresh failure hides old code and retries automatically',async()=>{
 const h=await harness();await h.start();assert.equal(h.el('qr').hidden,false);assert.match(h.el('expiry').textContent,/every 60 seconds/);
 h.fail(true);await h.tick(5000);assert.equal(h.el('qr').hidden,true);assert.equal(h.active(),true);
 h.fail(false);await h.tick(5000);assert.equal(h.el('qr').hidden,false);assert.match(h.el('notice').textContent,/refreshed/);
});
test('teacher returning to page refreshes immediately, even within normal poll window',async()=>{
 const h=await harness();await h.start();const count=h.count();h.events.visibilitychange();await settle();assert.equal(h.count(),count+1);assert.equal(h.el('qr').hidden,false);
});
test('expired displayed image is hidden during a delayed refresh',async()=>{
 const h=await harness();await h.start();let release;h.delay(new Promise(resolve=>{release=resolve;}));await h.tick(5000);await h.tick(55000);assert.equal(h.el('qr').hidden,true);release();await settle();
});
test('closed session does not retry or display obsolete QR',async()=>{
 const h=await harness();await h.start();h.closed(true);await h.tick(5000);assert.equal(h.el('qr').hidden,true);assert.equal(h.active(),false);assert.equal(h.el('close').disabled,true);
});
test('manual closure prevents an in-flight refresh from restoring old QR',async()=>{
 const h=await harness();await h.start();let release;h.delay(new Promise(resolve=>{release=resolve;}));await h.tick(5000);await h.close();release();await settle();assert.equal(h.el('qr').hidden,true);assert.equal(h.active(),false);
});

test('teacher dropdown and QR expiry show 12-hour Philippine time',async()=>{
 const h=await harness([
  {periodId:'midnight',subjectName:'Midnight',gradeLevel:8,section:'A',startTime:'00:00',endTime:'07:30'},
  {periodId:'morning',subjectName:'Morning',gradeLevel:8,section:'A',startTime:'08:25',endTime:'12:00'},
  {periodId:'afternoon',subjectName:'Afternoon',gradeLevel:8,section:'A',startTime:'15:15:00',endTime:'16:10'},
  {periodId:'evening',subjectName:'Evening',gradeLevel:8,section:'A',startTime:'17:05',endTime:'23:59'}
 ]);
 assert.deepEqual(h.el('period').children.map(o=>o.textContent),[
  'Midnight — 8 A (12:00 AM – 7:30 AM)',
  'Morning — 8 A (8:25 AM – 12:00 PM)',
  'Afternoon — 8 A (3:15 PM – 4:10 PM)',
  'Evening — 8 A (5:05 PM – 11:59 PM)'
 ]);
 await h.start();
 assert.match(h.el('expiry').textContent,/accepted until 8:03 AM/);
 assert.match(h.el('expiry').textContent,/Session closes 9:00 AM/);
});
async function monitorHarness({role='SCHOOL_ADMIN',visible=true,embedded=true}={}){
 const monitorSource=fs.readFileSync(require.resolve('../public/class-qr-monitor.js'),'utf8');
 const elements=new Map(),events={},redirects=[],requests=[];
 const node=()=>({
  textContent:'',value:'',hidden:false,disabled:false,dataset:{},children:[],handlers:{},
  classList:{add(){}},append(child){this.children.push(child);child.parentNode=this;},
  prepend(child){this.children.unshift(child);child.parentNode=this;},get rows(){return this.children;},
  replaceChildren(...children){this.children=[];children.forEach(child=>this.append(child));},
  addEventListener(type,fn){this.handlers[type]=fn;},setAttribute(){},focus(){this.focused=true;},scrollIntoView(){this.scrolled=true;},
  closest(selector){return selector==='table'?table:null;}
 });
 const table=node();
 const el=id=>{if(!elements.has(id))elements.set(id,node());return elements.get(id);};
 const get=id=>embedded&&['refresh','schoolDate'].includes(id)?null:!embedded&&id==='classQrMonitorView'?null:el(id);
 el('classQrMonitorView').hidden=!visible;
 el('monitorPage').hidden=true;
 el('overridePanel').hidden=true;
 const schedule={date:'2026-12-01',classes:[{periodId:'scheduled',subjectName:'English',startTime:'15:15',endTime:'16:10'}]};
 const monitor={date:schedule.date,sessions:[{periodId:'historical',subjectName:'Journalism',startsAt:'2026-12-01T08:10:00Z',closesAt:'2026-12-01T09:00:00Z',closedAt:'2026-12-01T09:00:00Z',checkedIn:0,present:0,late:0}]};
 let fail=false,hold=null;
 const fetch=async (url,options)=>{
  requests.push({url,options});
  if(url==='/api/auth/me')return {ok:true,json:async()=>({user:{role}})};
  if(url.includes('/admin-override/')){const session=monitor.sessions.find(s=>url.includes(s.sessionId));if(session)session.closedAt=new Date().toISOString();return {ok:true,json:async()=>({ok:true})};}
  if(hold)await hold;
  if(fail)throw Error('Network disconnected');
  return {ok:true,json:async()=>url==='/api/class-qr/today'?schedule:monitor};
 };
 vm.runInNewContext(monitorSource,{document:{getElementById:get,createElement:node,addEventListener(name,fn){events[name]=fn;}},fetch,Date,Intl,URL,URLSearchParams,history:{replaceState(){}},window:{attendigoStaffIdentity:Promise.resolve({role})},location:{href:'https://example.test/portal.html',replace(url){redirects.push(url);}}});
 await settle();
 const refresh=()=>{const tasks=[];events['attendigo:dashboard-refresh']({detail:{tasks}});return tasks;};
 return {el,table,schedule,monitor,requests,redirects,events,refresh,fail:value=>{fail=value;},hold:value=>{hold=value;}};
}
test('administrator monitoring displays scheduled and historical times in AM/PM',async()=>{
 const h=await monitorHarness();
 assert.deepEqual(h.el('classRows').children.map(row=>row.children[1].textContent),['3:15 PM – 4:10 PM','4:10 PM – 5:00 PM']);
 assert.equal(h.el('monitorPage').hidden,false);
 assert.equal(h.table.dataset.hasActions,'false');
 assert.equal(h.el('classRows').children[0].children[2].children[0].textContent,'No QR session');
 assert.equal(h.el('classRows').children[0].children[3].textContent,'—');
 assert.equal(h.el('classRows').children[0].children[4].textContent,'—');
 assert.match(h.el('message').textContent,/Updated at/);
});
test('workspace refresh coalesces requests and failed refresh preserves last retrieved rows',async()=>{
 const h=await monitorHarness();
 const before=h.requests.length;
 let release;h.hold(new Promise(resolve=>{release=resolve;}));
 const first=h.refresh(),second=h.refresh();
 assert.equal(first.length,1);assert.equal(second.length,1);
 assert.equal(h.requests.length,before+2,'one schedule and one monitor request for both refreshes');
 release();h.hold(null);await Promise.all([...first,...second]);
 const rows=h.el('classRows').children;
 h.fail(true);
 await assert.rejects(Promise.all(h.refresh()),/Showing last retrieved records/);
 assert.equal(h.el('classRows').children,rows);
 assert.equal(h.el('message').dataset.state,'error');
 assert.match(h.el('message').textContent,/Network disconnected/);
});
test('monitor renders actual check-in counts and emergency actions only for eligible sessions',async()=>{
 const h=await monitorHarness();
 const now=Date.now();
 h.monitor.sessions=[{sessionId:'session-active',periodId:'scheduled',startsAt:new Date(now-60000).toISOString(),closesAt:new Date(now+600000).toISOString(),checkedIn:3,present:2,late:1}];
 await Promise.all(h.refresh());
 let row=h.el('classRows').children[0];
 assert.equal(h.table.dataset.hasActions,'true');
 assert.equal(row.children[2].children[0].textContent,'Active');
 assert.equal(row.children[3].textContent,'3');
 assert.equal(row.children[4].textContent,'2 / 1');
 assert.equal(row.children[5].children[0].textContent,'Emergency close');
 row.children[5].children[0].handlers.click();
 assert.equal(h.el('overridePanel').hidden,false);
 h.el('overrideReason').value='An authorized emergency closure.';
 await h.el('overrideForm').handlers.submit({preventDefault(){}});
 const write=h.requests.find(r=>r.url.includes('/admin-override/'));
 assert.equal(write.url,'/api/class-qr/admin-override/sessions/session-active/close');
 assert.equal(JSON.parse(write.options.body).reason,'An authorized emergency closure.');
 assert.equal(h.el('overridePanel').hidden,true);
 assert.equal(h.table.dataset.hasActions,'false');
 row=h.el('classRows').children[0];
 assert.equal(row.children[2].children[0].textContent,'Closed');
 assert.equal(row.children[3].textContent,'3');
 assert.match(h.el('message').textContent,/administrator audit record/);
});
test('monitor cannot refresh when hidden or unauthorized; legacy link redirects',async()=>{
 const teacher=await monitorHarness({role:'TEACHER'});
 assert.equal(teacher.el('monitorPage').hidden,true);
 assert.equal(teacher.refresh().length,0);
 assert.equal(teacher.requests.length,0);
 const hidden=await monitorHarness({visible:false});
 assert.equal(hidden.requests.length,0);
 assert.equal(hidden.refresh().length,0);
 hidden.el('classQrMonitorView').hidden=false;
 hidden.events['attendigo:class-qr-monitor-open']();await settle();
 assert.equal(hidden.requests.length,2);
 const legacy=await monitorHarness({embedded:false});
 assert.deepEqual(legacy.redirects,['/portal.html?view=classQrMonitor']);
 assert.equal(legacy.requests.length,1);
});

test('pending register follow-up focuses the exact authorized class, hides on failure and does not infer absence',async()=>{
 const h=await monitorHarness();
 h.schedule.classes=[{periodId:'ended-a',subjectName:'English',gradeLevel:8,section:'A',endTime:'09:00',registerStatus:'PENDING'},
  {periodId:'ended-b',subjectName:'English',gradeLevel:8,section:'B',endTime:'10:00',registerStatus:'PENDING'},
  {periodId:'finished',subjectName:'Science',registerStatus:'FINALIZED'},
  {periodId:'future',subjectName:'Math',registerStatus:'NOT_DUE'}];
 await Promise.all(h.refresh());
 const panel=h.el('monitorPage').children[0];
 assert.equal(panel.hidden,false);
 assert.match(panel.children[1].textContent,/Missing marks are not absences/);
 const links=panel.children[2].children;
 assert.equal(links.length,2);
 links[1].children[0].onclick();
 assert.equal(h.el('classQrAttendanceFilter').value,'PENDING');
 assert.deepEqual(h.el('classRows').children.map(r=>r.dataset.periodId),['ended-a','ended-b']);
 assert.equal(h.el('classRows').children[1].focused,true);
 assert.equal(h.el('classRows').children[0].focused,undefined);
 h.fail(true);await assert.rejects(Promise.all(h.refresh()));assert.equal(panel.hidden,true);
 const denied=await monitorHarness({role:'TEACHER'});assert.equal(denied.el('monitorPage').children.length,0);
});
