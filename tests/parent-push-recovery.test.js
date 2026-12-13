'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const script=fs.readFileSync('public/parent-push.js','utf8');
const consent='attendigo.parentPush.consent.v1';

async function harness({opted=true,scope='parent-a',account='parent-a',current=null,permission='granted',registerError=null,expireOnTest=false,providerFailure=false,devices=1,available=true}={}){
 const nodes=new Map(),storage=new Map(),calls=[];
 if(opted){storage.set(consent,'yes');if(scope)storage.set(consent+'.scope',scope);}
 function node(id){
   if(!nodes.has(id))nodes.set(id,{hidden:false,disabled:false,dataset:{},textContent:'',listeners:{},
     setAttribute(){},querySelectorAll(){return [];},addEventListener(name,fn){this.listeners[name]=fn;},scrollIntoView(){}});
   return nodes.get(id);
 }
 let subscription=current,sequence=0,expired=false;
 const createSubscription=endpoint=>({endpoint,expirationTime:null,options:{applicationServerKey:Uint8Array.from([1,2,3])},
    toJSON(){return {endpoint,keys:{}};},
    async unsubscribe(){calls.push(['local-unsubscribe',endpoint]);subscription=null;return true;}});
 if(subscription)subscription=createSubscription(subscription);
 const registration={active:true,pushManager:{
   async getSubscription(){return subscription;},
   async subscribe(){calls.push(['browser-subscribe']);subscription=createSubscription('new-'+(++sequence));return subscription;}
 }};
 const notification={permission,async requestPermission(){calls.push(['permission']);return this.permission;}};
 const sw={async getRegistration(){return registration;},async register(){return registration;},ready:Promise.resolve(registration),addEventListener(){}};
 const reply=(status,data)=>({status,ok:status>=200&&status<300,async json(){return data;}});
 const window={Notification:notification,PushManager:function(){},addEventListener(){},matchMedia(){return {matches:true};}};
 vm.runInNewContext(script,{
   window,document:{getElementById:node,hidden:false,addEventListener(){}},
   navigator:{userAgent:'Test Android',platform:'Linux',onLine:true,serviceWorker:sw},
   Notification:notification,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
   location:{hash:'',origin:'https://attendigo.tech'},Uint8Array,Date,Promise,atob,AbortController,
   setTimeout,clearTimeout,setInterval(){return 1;},
   async fetch(path,options){
     const body=options.body?JSON.parse(options.body):null;
     calls.push([path,body?.subscription?.endpoint||body?.endpoint]);
     if(path.endsWith('/config'))return reply(200,{available,publicKey:'AQID',consentScope:account,subscribedDevices:devices,subjectAlertsEnabled:true});
     if(path.endsWith('/subscribe')){
       if(body.subscription.endpoint==='old'&&(registerError||expired))return reply(expired?410:registerError,{error:'Cannot register old endpoint'});
       return reply(201,{subscribed:true});
     }
     if(path.endsWith('/unsubscribe'))return reply(200,{subscribed:false});
     if(path.endsWith('/test')){
       if(expireOnTest&&body.endpoint==='old'){expired=true;return reply(410,{code:'PUSH_SUBSCRIPTION_EXPIRED',error:'Expired'});}
       if(providerFailure)return reply(503,{code:'PUSH_PROVIDER_AUTH',error:'Provider credentials rejected'});
       return reply(202,{accepted:true});
     }
     throw Error('Unexpected path '+path);
   }
 });
 for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
 return {node,calls,storage,click:id=>node(id).listeners.click(),getSubscription:()=>subscription};
}
test('scoped prior consent restores a missing browser subscription without asking permission again',async()=>{
 const h=await harness({current:null,devices:0});
 assert.equal(h.node('pushStateBadge').textContent,'Connected');
 assert.ok(h.calls.some(x=>x[0]==='browser-subscribe'));
 assert.ok(h.calls.some(x=>x[0].endsWith('/subscribe')&&x[1]==='new-1'));
 assert.ok(!h.calls.some(x=>x[0]==='permission'));
});
test('new parents and different-account consent require explicit opt-in',async()=>{
 for(const args of [{opted:false},{scope:'other-account'},{scope:'',devices:0}]){
   const h=await harness(args);
   assert.equal(h.node('pushStateBadge').textContent,'Not enabled');
   assert.ok(!h.calls.some(x=>x[0]==='browser-subscribe'||x[0].endsWith('/subscribe')));
 }
});
test('expired provider endpoint is replaced once',async()=>{
 const h=await harness({current:'old',registerError:410});
 assert.equal(h.node('pushStateBadge').textContent,'Connected');
 assert.equal(h.getSubscription().endpoint,'new-1');
 assert.equal(h.calls.filter(x=>x[0]==='browser-subscribe').length,1);
});
test('foreign account conflict cannot replace or silently transfer its device',async()=>{
 const h=await harness({current:'old',registerError:409});
 assert.equal(h.node('pushStateBadge').textContent,'Needs attention');
 assert.equal(h.getSubscription().endpoint,'old');
 assert.ok(!h.calls.some(x=>x[0]==='browser-subscribe'||x[0]==='local-unsubscribe'));
});
test('expired test reconnects exactly once and accurately reports provider acceptance',async()=>{
 const h=await harness({current:'old',expireOnTest:true});
 await h.click('pushTest');
 assert.equal(h.node('pushStateBadge').textContent,'Test accepted');
 assert.equal(h.getSubscription().endpoint,'new-1');
 assert.equal(h.calls.filter(x=>x[0].endsWith('/test')).length,2);
 assert.match(h.node('pushStatus').textContent,/push service accepted/);
});
test('credential errors do not rotate a valid endpoint or claim a successful test',async()=>{
 const h=await harness({current:'old',providerFailure:true});
 await h.click('pushTest');
 assert.equal(h.node('pushStateBadge').textContent,'Needs attention');
 assert.equal(h.getSubscription().endpoint,'old');
 assert.ok(!h.calls.some(x=>x[0]==='browser-subscribe'));
 assert.match(h.node('pushStatus').textContent,/Provider credentials rejected/);
});
test('blocked permission and unavailable server never enroll a device',async()=>{
 for(const args of [{permission:'denied'},{available:false}]){
   const h=await harness(args);
   assert.ok(!h.calls.some(x=>x[0]==='browser-subscribe'||x[0].endsWith('/subscribe')));
 }
});
test('explicit disable clears stored consent and unsubscribes',async()=>{
 const h=await harness({current:'old'});
 await h.click('pushDisable');
 assert.equal(h.storage.has(consent),false);
 assert.equal(h.storage.has(consent+'.scope'),false);
 assert.equal(h.getSubscription(),null);
 assert.equal(h.node('pushStateBadge').textContent,'Disabled');
});
