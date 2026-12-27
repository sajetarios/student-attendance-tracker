// Private operator check only. No HTTP listener, user credentials, writes or retries.
// Supply trusted expected values from the current server independently of Worker env.
// The MFA proof is a synthetic authenticated envelope, never an enrollment record.
import { createDecipheriv, randomUUID } from 'node:crypto';
import lease from '../offline-authorization-lease.js';

function matchesProof(key,proof){
  if(!/^[A-Za-z0-9+/]{43}=$/.test(key||'')||!proof)return false;
  const bytes=Buffer.from(key,'base64');
  if(bytes.toString('base64')!==key)return false;
  const payload=Buffer.from(proof,'base64url');
  const d=createDecipheriv('aes-256-gcm',bytes,payload.subarray(0,12));
  d.setAAD(Buffer.from('attendigo:configuration-check:v1'));
  d.setAuthTag(payload.subarray(12,28));
  return Buffer.concat([d.update(payload.subarray(28)),d.final()]).toString()==='configuration-match';
}

export async function verifyProduction(env,pool,expected){
  const checks={database:false,issuer:false,mfa:false,policy:false,passwordEngine:false};
  try{
    const result=await pool.query({text:`SELECT 1 AS reachable
      WHERE NOT EXISTS (SELECT user_id, password_hash, privileged_mfa FROM school_users WHERE FALSE)
        AND NOT EXISTS (SELECT user_id, password_hash, privileged_mfa FROM platform_users WHERE FALSE)
        AND NOT EXISTS (SELECT student_account_id, password_hash, privileged_mfa FROM student_accounts WHERE FALSE)
        AND NOT EXISTS (SELECT token_hash, session_version FROM user_sessions WHERE FALSE)
        AND NOT EXISTS (SELECT token_hash FROM student_sessions WHERE FALSE)`,query_timeout:5000});
    checks.database=result.rows[0]?.reachable===1;
  }catch{}
  try{
    const now=Date.now();
    const context=lease.offlineAuthorizationContext({user:{role:'TEACHER',schoolId:'check',userId:'check'},
      sessionId:'check',now,expiresAt:new Date(now+60000).toISOString(),privateKey:env.ATTENDIGO_OFFLINE_SIGNING_KEY});
    checks.issuer=!!expected?.issuerKid&&context.kid===expected.issuerKid;
  }catch{}
  try{checks.mfa=matchesProof(env.ATTENDIGO_MFA_KEY_BASE64,expected?.proof)}catch{}
  checks.policy=['true','false'].includes(expected?.mfaRequired)&&env.ATTENDIGO_REQUIRE_PRIVILEGED_MFA===expected.mfaRequired;
  try{
    const engine=env.PASSWORD_ENGINE.getByName('cpu-0');
    const sample=randomUUID();
    const hash=await engine.hash(sample);
    checks.passwordEngine=hash.startsWith('scrypt$16384$8$1$')&&
        await engine.verify(sample,hash)===true&&await engine.verify(sample+'!',hash)===false;
  }catch{}
  return checks;
}
