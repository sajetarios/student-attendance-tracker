import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import source from './source-proof.cjs';
import auth from '../auth-security.js';
import {verifyProduction} from './verify-production.mjs';

test('private verification uses synthetic inputs and emits only booleans',async()=>{
  const key=randomBytes(32);
  const privateKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey
    .export({type:'pkcs8',format:'der'}).toString('base64');
  const env={ATTENDIGO_MFA_KEY_BASE64:key.toString('base64'),ATTENDIGO_OFFLINE_SIGNING_KEY:privateKey,
    ATTENDIGO_REQUIRE_PRIVILEGED_MFA:'true',PASSWORD_ENGINE:{getByName:()=>({hash:auth.hashPassword,verify:auth.verifyPassword})}};
  const pool={async query({text}){assert.match(text,/^SELECT 1/);assert.equal(text.match(/WHERE FALSE/g).length,5);
    return {rows:[{reachable:1}]}}};
  const expected=source.sourceProof(env);
  assert.deepEqual(await verifyProduction(env,pool,expected),{database:true,issuer:true,mfa:true,policy:true,passwordEngine:true});
  const broken={...env,ATTENDIGO_MFA_KEY_BASE64:randomBytes(32).toString('base64'),PASSWORD_ENGINE:null};
  assert.deepEqual(await verifyProduction(broken,{query(){throw Error('private detail')}},{...expected,issuerKid:'other',mfaRequired:'false'}),
    {database:false,issuer:false,mfa:false,policy:false,passwordEngine:false});
});
