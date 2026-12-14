'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(require.resolve('../public/staff-lunch-ui.js'),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function element(){
  const listeners={};
  return {classList:{toggle(){}},removeAttribute(key){delete this[key];},
    addEventListener(key,fn){(listeners[key]??=[]).push(fn);},
    emit(key){listeners[key]?.forEach(fn=>fn());}};
}
async function setup(){
  const nodes={};
  for(const key of ['PresenterCard','PresenterStatus','PresenterSlot','IssueQr','QrImage','QrExpiry','SelfStatus','SelfOut','SelfIn'])nodes['staffLunch'+key]=element();
  nodes.teacherLunchQrView=element();
  nodes.staffLunchPresenterSlot.value='PM_IN';
  const state={now:0,posts:0,personal:0,assigned:true,failSelf:true,code:201};
  const navigator={onLine:true};
  const window={...element(),attendigoStaffIdentity:Promise.resolve({role:'TEACHER'}),
    attendigoPreciseLocation:{collectPreciseLocation:async()=>({accuracy:4})},
    setInterval(fn){state.tick=fn;}};
  const document={...element(),getElementById:id=>nodes[id]};
  async function fetch(path){
    let data={},status=200;
    if(path.includes('/presenter?'))data={isCurrentPresenter:state.assigned};
    else if(path.endsWith('/self/status')){
      if(state.failSelf)throw new TypeError('Load failed');
      data={authorizedSlots:['PM_IN'],events:[]};
    }else if(path.endsWith('/challenges')){
      state.posts++;
      if(state.wait)await state.wait;
      status=state.code;
      data=status===201?{locationVerified:true,qrImage:'data:image/png;base64,'+state.posts,remainingMs:60000}:{error:'Rejected'};
    }else state.personal++;
    return {ok:status<300,status,json:async()=>data};
  }
  vm.runInNewContext(source,{window,document,navigator,fetch,performance:{now:()=>state.now},URLSearchParams,TypeError});
  await flush();
  return {state,navigator,window,slot:nodes.staffLunchPresenterSlot,button:nodes.staffLunchIssueQr,
    img:nodes.staffLunchQrImage,personal:nodes.staffLunchSelfIn};
}
test('rotation retains the QR through throttling, expires it during pending renewal and rejects late results',async()=>{
  const {state,button,img,personal,navigator,window}=await setup();
  assert.equal(personal.disabled,true);
  state.failSelf=false;
  button.emit('click');await flush();
  assert.equal(personal.disabled,false);
  assert.equal(button.disabled,true);
  button.emit('click');assert.equal(state.posts,1);
  state.now=30000;state.code=429;state.tick();await flush();
  assert.equal(img.hidden,false);
  state.now=50000;state.tick();await flush();assert.equal(state.posts,2);
  let finish;
  state.wait=new Promise(resolve=>{finish=resolve;});
  state.now=51000;state.code=201;state.tick();await flush();assert.equal(state.posts,3);
  state.now=60000;state.tick();assert.equal(img.hidden,true);
  navigator.onLine=false;window.emit('offline');
  finish();await flush();assert.equal(img.hidden,true);
  assert.equal(personal.disabled,true);
  navigator.onLine=true;window.emit('online');await flush();
  assert.equal(button.disabled,false);assert.equal(personal.disabled,false);
  assert.equal(state.personal,0);
});
test('slot change cancels retry and rechecks presenter permission',async()=>{
  const {state,button,slot,img}=await setup();
  state.code=429;button.emit('click');await flush();
  state.assigned=false;slot.value='AM_OUT';slot.emit('change');await flush();
  state.now=22000;state.tick();await flush();
  assert.equal(state.posts,1);assert.equal(button.disabled,true);assert.equal(img.hidden,true);
});
test('a denied rotation removes the previous code without retry',async()=>{
  const {state,button,img}=await setup();
  button.emit('click');await flush();
  state.code=403;state.now=30000;state.tick();await flush();
  assert.equal(img.hidden,true);state.now=55000;state.tick();await flush();
  assert.equal(state.posts,2);
});
