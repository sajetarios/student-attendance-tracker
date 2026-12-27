// Run privately on the current server. Keep output in the operator session.
// No database access, network calls, customer data, key exports or environment dumps.
const {randomBytes,createCipheriv}=require('node:crypto');
const lease=require('../offline-authorization-lease.js');
function sourceProof(env){
  const key=Buffer.from(env.ATTENDIGO_MFA_KEY_BASE64||'','base64');
  if(key.length!==32||key.toString('base64')!==env.ATTENDIGO_MFA_KEY_BASE64)throw Error('MFA unavailable');
  const iv=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from('attendigo:configuration-check:v1'));
  const encrypted=Buffer.concat([c.update('configuration-match'),c.final()]);
  const proof=Buffer.concat([iv,c.getAuthTag(),encrypted]).toString('base64url');
  const {kid}=lease.offlineAuthorizationContext({user:{role:'TEACHER',schoolId:'check',userId:'check'},
    sessionId:'check',expiresAt:new Date(Date.now()+60000).toISOString(),privateKey:env.ATTENDIGO_OFFLINE_SIGNING_KEY});
  return {proof,issuerKid:kid,mfaRequired:String(env.ATTENDIGO_REQUIRE_PRIVILEGED_MFA==='true')};
}
module.exports={sourceProof};
if(require.main===module){
  try{process.stdout.write(JSON.stringify(sourceProof(process.env))+'\n')}
  catch{console.error('Cannot establish current authentication settings');process.exitCode=1}
}
