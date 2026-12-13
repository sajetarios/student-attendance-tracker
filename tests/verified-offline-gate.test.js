'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {issueOfflineLease}=require('../offline-authorization-lease');
const {verifyCapture,captureBytes,photoProjection}=require('../verified-offline-gate');
function fixture(){
 const issuer=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const key=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
 const auth={role:'GATE_KEEPER',schoolId:'school-A',userId:'guard-A',departmentId:null};
 const now=Date.now(),devicePublicKey=device.publicKey.export({format:'jwk'});
 const lease=issueOfflineLease({user:auth,sessionId:'session-A',expiresAt:new Date(now+3600000).toISOString(),devicePublicKey,privateKey:key,now:now-1000});
 const item={eventId:crypto.randomUUID(),qr:'TCH:'+crypto.randomUUID(),capturedAtDevice:new Date(now).toISOString(),direction:'TIME_IN',photoVerified:true,photoDigest:'a'.repeat(64)};
 const signature=crypto.sign('sha256',Buffer.from(captureBytes(item)),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 item.proof={lease,devicePublicKey,signature};
 return {item,auth,key,now};
}
test('signed verified capture binds the guard, school, photo, time, movement and event identity',()=>{
 const {item,auth,key,now}=fixture();
 assert.equal(verifyCapture(item,auth,now,key),true);
 for(const change of [{direction:'TIME_OUT'},{photoDigest:'b'.repeat(64)},{eventId:crypto.randomUUID()},{qr:'TCH:'+crypto.randomUUID()},{capturedAtDevice:new Date(now-500).toISOString()},{photoVerified:false}]){
  assert.equal(verifyCapture({...item,...change},auth,now,key),false);
 }
 assert.equal(verifyCapture(item,{...auth,schoolId:'school-B'},now,key),false);
 assert.equal(verifyCapture(item,{...auth,userId:'guard-B'},now,key),false);
 assert.equal(verifyCapture(item,auth,now+13*3600000,key),false);
 assert.equal(verifyCapture(item,auth,now-1,key),false);
 assert.equal(verifyCapture({...item,proof:null},auth,now,key),false);
});
test('offline photo projection accepts supported bounded image bytes only',()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKioAAAAASUVORK5CYII=','base64');
 const p=photoProjection(png);
 assert.match(p.photoDataUrl,/^data:image\/png;base64,/);
 assert.equal(p.photoDigest,crypto.createHash('sha256').update(png).digest('hex'));
 assert.equal(photoProjection(Buffer.from('<svg onload="alert(1)"/>')),null);
 assert.equal(photoProjection(Buffer.alloc(300*1024)),null);
});
