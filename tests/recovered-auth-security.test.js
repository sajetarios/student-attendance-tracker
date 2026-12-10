'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {hashPassword,hashToken,verifyPassword,rollbackTransaction}=require('../auth-security');
const {bearerToken,createAuthMiddleware}=require('../auth-middleware');
test('password verification accepts existing valid hashes and rejects oversized or malformed inputs',async()=>{
 const password='Synthetic password 123!';
 const hash=await hashPassword(password);
 assert.equal(await verifyPassword(password,hash),true);
 assert.equal(await verifyPassword('x'.repeat(257),hash),false);
 assert.equal(await verifyPassword(password,hash+'!'),false);
 assert.equal(await verifyPassword(password,hash.replace('$16384$','$16385$')),false);
 assert.equal(await verifyPassword(password,'x'.repeat(513)),false);
 const parts=hash.split('$');parts[4]=Buffer.alloc(65).toString('base64url');
 assert.equal(await verifyPassword(password,parts.join('$')),false);
});
test('bearer headers are bounded and reject embedded whitespace or line breaks',()=>{
 const parse=authorization=>bearerToken({headers:{authorization}});
 assert.equal(parse('Bearer test_opaque-token'),'test_opaque-token');
 assert.equal(parse('bearer\tvalid.token== '),'valid.token==');
 for(const value of [undefined,['Bearer token'],'Bearer a b','Bearer bad\nheader','Bearer token\n','Bearer '+'x'.repeat(514)])assert.equal(parse(value),'');
});
test('rollback failure discards the broken connection rather than returning it to the pool',async()=>{
 const error=Object.assign(Error('private database message'),{code:'08006'});
 let discarded;
 const client={query:async()=>{throw error;},release:value=>{discarded=value;}};
 assert.equal(await rollbackTransaction(client),null);assert.equal(discarded,error);
});

test('Lunch authentication bounds pool work and reads a repeated session again after dispatch', async () => {
 const reads=[];
 const {authenticateSchoolClient}=createAuthMiddleware({
  query(sql,[hashes]) {
   if(!sql.includes('FROM user_sessions us')) return Promise.resolve({rows:[],rowCount:0});
   assert.doesNotMatch(sql,/UPDATE user_sessions/);
   const {promise,resolve}=Promise.withResolvers();
   reads.push({hashes,resolve});
   return promise;
  }
 });
 async function authenticate(id) {
  const req={path:'/api/staff-attendance/lunch/redeem',headers:{authorization:'Bearer fixture-'+id}};
  const res={status:code=>({json:()=>code})};
  return authenticateSchoolClient(req,res,()=>200);
 }
 function complete(read,revoked) {
  read.resolve({rows:read.hashes.filter(hash=>hash!==revoked).map(hash=>({lookup_hash:hash,role:'TEACHER'}))});
 }

 const initial=Array.from({length:256},(_,id)=>authenticate(id));
 assert.deepEqual(reads.map(read=>read.hashes.length),[128,128]);
 const pending=[authenticate(0),...Array.from({length:127},(_,id)=>authenticate(256+id))];
 assert.equal(reads.length,2,'Only two authentication reads may compete for the pool');
 reads.forEach(read=>complete(read));
 assert.ok((await Promise.all(initial)).every(code=>code===200));
 assert.equal(reads.length,3);
 const revoked=hashToken('fixture-0');
 assert.ok(reads[0].hashes.includes(revoked));
 assert.ok(reads[2].hashes.includes(revoked));
 complete(reads[2],revoked);
 const [repeated,...other]=await Promise.all(pending);
 assert.equal(repeated,401,'A later request must observe revocation in a new read');
 assert.ok(other.every(code=>code===200));
});
