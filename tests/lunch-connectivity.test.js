'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/staff-lunch-ui.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function mount({status=200,online=true,windows=null}={}){
  const nodes={},calls=[],listeners={};
  for(const id of ['teacherLunchQrView','staffLunchPresenterCard','staffLunchPresenterSlot','staffLunchPresenterStatus','staffLunchIssueQr','staffLunchQrImage','staffLunchQrExpiry','staffLunchSelfStatus','staffLunchSelfIn','staffLunchSelfOut','lunchNetwork','lunchGps','lunchClock']){
    nodes[id]={dataset:{},style:{setProperty(){}},classList:{toggle(){}},removeAttribute(){},setAttribute(){},addEventListener(name,fn){const prior=this[name];this[name]=()=>{prior?.();fn();};}};
  }
  nodes.staffLunchPresenterSlot.value='AM_OUT';
  const window={attendigoStaffIdentity:Promise.resolve({role:'TEACHER'}),
    AttendigoConnectivity:{isOnline:()=>false},attendigoPreciseLocation:{collectPreciseLocation:async()=>({})},
    addEventListener(name,fn){listeners[name]=fn;},setInterval(fn){listeners.tick=fn;}};
  const document={getElementById:id=>nodes[id],addEventListener(){}};
  const navigator={onLine:online};
  const fetch=async url=>{
    calls.push(url);
    if(url.endsWith('/self/status'))return Response.json({authorizedSlots:['PM_IN'],events:[{slot:'AM_OUT',status:'PENDING_VERIFICATION'}]});
    if(url.endsWith('/challenges'))return Response.json({locationVerified:true,remainingMs:60000,qrImage:'data:image/png;base64,AA=='});
    return Response.json({isCurrentPresenter:true,windows,error:'Denied'},{status});
  };
  vm.runInNewContext(source,{document,window,navigator,fetch,performance,AbortSignal,URLSearchParams});
  await settle();
  return {nodes,calls,listeners,recover(){status=200;listeners.online();}};
}
test('a stale offline hint cannot override an authenticated presenter response or select review mode',async()=>{
  const {nodes,calls}=await mount({windows:{PM_IN:{start:'00:00',end:'23:59'}}});
  assert.equal(nodes.staffLunchPresenterSlot.value,'PM_IN');
  assert.equal(nodes.lunchNetwork.textContent,'Online');
  assert.equal(nodes.staffLunchSelfOut.dataset.result,'review');
  nodes.staffLunchIssueQr.click();await settle();
  assert.ok(calls.some(url=>url.endsWith('/challenges')));
  assert.equal(nodes.staffLunchQrImage.hidden,false);
  assert.equal(nodes.lunchGps.textContent,'GPS verified');
  assert.match(nodes.lunchClock.textContent,/^\d+s$/);
  nodes.staffLunchPresenterSlot.value='AM_OUT';nodes.staffLunchPresenterSlot.change();await settle();
  assert.equal(nodes.staffLunchPresenterSlot.value,'AM_OUT');
  assert.equal(nodes.staffLunchQrImage.hidden,true);
});
test('no permission fallback on a department denial',async()=>{
  const {nodes}=await mount({status:403});
  assert.equal(nodes.staffLunchIssueQr.disabled,true);
  assert.equal(nodes.lunchNetwork.textContent,'Access unavailable');
});
test('a server outage without a prepared pass blocks issuance and recovers online',async()=>{
  const {nodes,recover}=await mount({status:503});
  assert.equal(nodes.staffLunchIssueQr.disabled,true);
  assert.match(nodes.lunchNetwork.textContent,/Offline/);
  recover();await settle();
  assert.equal(nodes.lunchNetwork.textContent,'Online');
  assert.equal(nodes.staffLunchIssueQr.disabled,false);
});
test('disconnected startup makes no online calls',async()=>{
  const {nodes,calls}=await mount({online:false});
  assert.deepEqual(calls,[]);
  assert.equal(nodes.staffLunchIssueQr.disabled,true);
});
const checkin=fs.readFileSync(require.resolve('../public/staff-lunch-checkin.js'),'utf8');
async function scan({hybrid=false,result,status=201}={}){
  const nodes={},posts=[];
  const document={addEventListener(){},getElementById(id){
    return nodes[id]??={dataset:{},addEventListener(name,fn){this[name]=fn;}};
  }};
  const window={addEventListener(){},attendigoPreciseLocation:{collectPreciseLocation:async()=>null}};
  const id='aaaaaaaa-aaaa-'+(hybrid?'8':'4')+'aaa-8aaa-aaaaaaaaaaaa';
  const location={hash:'#id='+id+'&token='+'A'.repeat(43)+'&slot=PM_IN',pathname:'/staff-lunch-checkin.html'};
  const fetch=async (path,options)=>{
    if(path==='/api/auth/me')return Response.json({user:{role:'TEACHER',displayName:'Test Teacher',userId:'u',schoolId:'s'}});
    posts.push([path,JSON.parse(options.body)]);
    return Response.json(result,{status});
  };
  await vm.runInNewContext(checkin,{document,window,navigator:{onLine:true},location,history:{replaceState(){}},fetch,URLSearchParams,AbortController,setTimeout,clearTimeout});
  return {nodes,posts};
}
test('fragment preview is never sent as authority and the server decides the verified slot',async()=>{
  const {nodes,posts}=await scan({result:{status:'VERIFIED',slot:'AM_OUT'}});
  assert.match(nodes.lunchEntry.textContent,/Lunch In/);
  assert.equal(nodes.lunchPhoto.src,'/api/photos/me');
  assert.equal(posts.length,0);
  await nodes.lunchConfirm.click();
  assert.equal(posts.length,1);
  assert.equal(posts[0][1].slot,undefined);
  assert.equal(nodes.lunchEntry.textContent,'Lunch Out');
  assert.equal(nodes.lunchStatus.dataset.kind,'success');
});
test('connected scanner never redeems an offline code as verified',async()=>{
  const {nodes,posts}=await scan({hybrid:true});
  assert.match(nodes.lunchStatus.textContent,/generated offline/);
  await nodes.lunchConfirm.click();
  assert.equal(posts.length,0);
  assert.notEqual(nodes.lunchStatus.dataset.kind,'success');
});
test('pending GPS evidence and denials are separate from confirmed punches',async()=>{
  const {nodes}=await scan({result:{status:'PENDING_VERIFICATION',slot:'PM_IN',reviewCategory:'LOCATION'}});
  await nodes.lunchConfirm.click();
  assert.equal(nodes.lunchStatus.dataset.kind,'info');
  assert.equal(nodes.lunchStatus.dataset.review,'true');
  assert.match(nodes.lunchStatus.textContent,/GPS/);
  const denied=await scan({result:{error:'Department mismatch'},status:403});
  await denied.nodes.lunchConfirm.click();
  assert.equal(denied.nodes.lunchStatus.dataset.kind,'error');
  assert.equal(denied.nodes.lunchConfirm.hidden,true);
});
