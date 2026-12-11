'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const now=Date.parse('2026-12-12T04:00:00Z');
const principal=fs.readFileSync('public/principal-dashboard.js','utf8');
const leave=fs.readFileSync('public/leave-approval-inbox.js','utf8');
const ageSource=principal.slice(principal.indexOf(' function obPendingReviewText('),principal.indexOf(' const obManilaParts='));
const obPendingReviewText=vm.runInNewContext(ageSource+';obPendingReviewText',{Date});

test('Principal OB age identifies the current reviewer and measures the original pending submission',()=>{
 const request={status:'PENDING_HEAD',staffRole:'TEACHER',submittedAt:'2026-12-10T04:00:00Z'};
 assert.equal(obPendingReviewText(request,now),'Reviewer: Department Head · Pending since submission: 2 days');
 assert.equal(obPendingReviewText({...request,staffRole:'DEPARTMENT_HEAD'},now),'Reviewer: Principal · Pending since submission: 2 days');
 assert.equal(obPendingReviewText({...request,status:'PENDING_ADMIN',headDecidedAt:'2026-12-12T03:59:00Z'},now),'Reviewer: Principal · Pending since submission: 2 days');
 assert.equal(obPendingReviewText({...request,status:'APPROVED',completionStatus:'PENDING_PRINCIPAL',completionSubmittedAt:'2026-12-12T02:00:00Z'},now),'Reviewer: Principal · Pending since completion submission: 2 hr');
 assert.equal(obPendingReviewText({...request,status:'APPROVED',completionStatus:'PENDING_HEAD',completionSubmittedAt:'2026-12-12T03:45:00Z'},now),'Reviewer: Department Head · Pending since completion submission: 15 min');
 for(const status of ['APPROVED','REJECTED','CANCELLED'])assert.equal(obPendingReviewText({...request,status},now),'');
});

test('missing, invalid and future pending dates are unavailable without substituting a different timestamp',()=>{
 for(const submittedAt of [null,'invalid','2026-12-12T04:00:30Z']){
  const request={status:'PENDING_ADMIN',staffRole:'TEACHER',submittedAt,startsAt:'2026-12-01T00:00:00Z'};
  assert.match(obPendingReviewText(request,now),/Age unavailable$/);
 }
 assert.match(obPendingReviewText({status:'APPROVED',completionStatus:'PENDING_PRINCIPAL',submittedAt:'2026-12-01T00:00:00Z'},now),/completion submission: Age unavailable$/);
});

function element(tag='div'){
 const node={tag,children:[],dataset:{},style:{},attributes:{},listeners:{},textContent:'',isConnected:true,
  classList:{add(){},toggle(){}},
  append(...nodes){for(const child of nodes){child.parent=this;this.children.push(child);}},
  prepend(...nodes){this.children.unshift(...nodes);},
  replaceChildren(...nodes){this.textContent='';this.children=[];this.append(...nodes);},
  setAttribute(key,value){this.attributes[key]=value;},
  addEventListener(name,fn){this.listeners[name]=fn;},
  querySelectorAll(selector){const result=[];for(const child of this.children){if(selector==='[data-count]'?child.dataset.count!==undefined:child.tag===selector)result.push(child);result.push(...child.querySelectorAll(selector));}return result;},
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;},focus(){},scrollIntoView(){}};
 return node;
}
const text=node=>[node.textContent,...node.children.map(text)].filter(Boolean).join('\n');
class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}

function leaveFixture(data){
 const window={},navigator={onLine:true},body=element(),message=element(),calls=[];
 vm.runInNewContext(leave,{window,navigator,document:{createElement:element},Date:FixtureDate,console});
 const ctx={user:{role:'PRINCIPAL'},body,message,call:async path=>{calls.push(path);return data.value;}};
 return {body,ctx,calls,navigator,render:()=>window.AttendigoLeaveInbox.render(ctx)};
}

test('Principal leave cards retain the authoritative reviewer label and add pending age, including unknown evidence',async()=>{
 const base={requestId:'fixture',staffName:'Synthetic teacher',staffRole:'TEACHER',status:'PENDING_ADMIN',statusLabel:'Awaiting Department Head Recommendation',coverageApplicable:false,leaveSession:'FULL',calendarDays:1,actions:{}};
 const f=leaveFixture({value:{counts:{action:1,pending:2},requests:[
  {...base,submittedAt:'2026-12-11T04:00:00Z'},
  {...base,requestId:'unknown',submittedAt:null},
  {...base,requestId:'done',status:'APPROVED',statusLabel:'Approved',submittedAt:'2026-12-01T00:00:00Z'}]}});
 await f.render();
 const content=text(f.body);
 assert.match(content,/Awaiting Department Head Recommendation/,'The UI does not infer Principal authority from a legacy pending status');
 assert.match(content,/Pending since submission: 1 day/);
 assert.match(content,/Pending since submission: Age unavailable/);
 assert.equal((content.match(/Pending since submission:/g)||[]).length,2,'Approved cards are not labeled pending');
});

test('leave list failures and offline reads remain distinct from confirmed empty results and recover on refresh',async()=>{
 const data={value:{}};const f=leaveFixture(data);
 await assert.rejects(f.render(),/verified leave request list/);
 assert.match(text(f.body),/Could not load leave records. Refresh to retry/);
 assert.doesNotMatch(text(f.body),/No leave applications/);
 f.navigator.onLine=false;
 await assert.rejects(f.render(),/Offline/);
 assert.equal(f.calls.length,1,'Offline review must not issue a live API read');
 assert.match(text(f.body),/Connect and refresh/);
 f.navigator.onLine=true;data.value={counts:{action:0,pending:0},requests:[]};
 await f.render();
 assert.match(text(f.body),/No leave applications currently require your review/);
});

test('malformed review counters remain unavailable instead of implying zero or another count',async()=>{
 const summarySource=principal.slice(principal.indexOf(' function syncObSummaryButtons('),principal.indexOf(' function setObSummaryState('));
 for(const value of [null,'',true,-1,0.5]){
  const elements=new Map();
  const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  const sync=vm.runInNewContext(summarySource+';syncObSummaryButtons',{
   $:get,document:{querySelector:()=>null},fmt:String,obApprovalScope:'pending',obFocusRequestId:null});
  sync({pendingAuthorization:value});
  assert.equal(get('principalObCountAuth').textContent,'Unavailable');
  const leaveReview=leaveFixture({value:{counts:{action:value,pending:value},requests:[]}});
  await leaveReview.render();
  assert.match(text(leaveReview.body),/Unavailable request\(s\) need your attention/);
 }
});

test('OB malformed and offline reads preserve existing rows with explicit unavailable counts and retry',async()=>{
 const loadSource=principal.slice(principal.indexOf(' async function loadObApprovals(){'),principal.indexOf(' async function documentPrincipalCoverage('));
 for(const offline of [false,true]){
  const host=element(),existing=element('details');existing.textContent='Previously loaded fixture';host.append(existing);
  host.querySelectorAll=()=>[existing];
  const elements=new Map([['principalObApprovalList',host],['principalObApprovalStatus',element()],['principalObPrevious',element()],['principalObNext',element()]]);
  const states=[],calls=[];
  const context={currentRole:'PRINCIPAL',obDecisionBusy:false,obApprovalSequence:0,obApprovalScope:'pending',obApprovalOffset:0,obFocusRequestId:null,obSearchQuery:'',window:{},navigator:{onLine:!offline},
   $:id=>elements.get(id),URLSearchParams,errorText:e=>e.message,
   setObSummaryState:state=>states.push(state),syncObSummaryButtons:()=>{},
   make:(tag,cls,value)=>{const node=element(tag);node.className=cls;node.textContent=value||'';return node;},
   fetch:async url=>{calls.push(url);return {ok:true,json:async()=>({})};}};
  const load=vm.runInNewContext(loadSource+';loadObApprovals',context);await load();
  assert.equal(states.at(-1),offline?'Offline':'Unavailable');
  assert.equal(calls.length,offline?0:1);
  assert.match(elements.get('principalObApprovalStatus').textContent,/Previously loaded records remain visible/);
  assert.match(text(host),/Retry loading/);
  assert.match(text(host),/Previously loaded fixture/);
  assert.doesNotMatch(elements.get('principalObApprovalStatus').textContent,/No Official Business requests/);
 }
});
