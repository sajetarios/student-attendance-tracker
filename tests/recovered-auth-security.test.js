'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {hashPassword,verifyPassword,rollbackTransaction}=require('../auth-security');
const {bearerToken}=require('../auth-middleware');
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
