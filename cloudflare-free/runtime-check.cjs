// Local only. No routes, secrets, outbound data, database or stored account inputs.
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {bundle}=require('./bundle.cjs');
const {readFileSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const auth=require('../auth-security');
const path=require('node:path');
const cwd=path.resolve(__dirname,'..');
async function main(){
  const pair=()=>require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const issuer=pair();
  const signer=issuer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
  const trustedIssuer=issuer.publicKey.export({format:'jwk'});
  const devicePublicKey=pair().publicKey.export({format:'jwk'});
  const word='synthetic-local-check';
  const stored=await auth.hashPassword(word);
  const src=`
    import auth from './auth-security.js';
    import {session} from './cloudflare-free/session.mjs';
    const empty={rows:[],rowCount:0};
    const fixture={async connect(){
      const statements=[];
      return {async query(sql){
        statements.push(sql.split(' ')[0]);
        if(sql.startsWith('UPDATE user_sessions'))return {rows:[{session_id:'fixture',principal_type:'SCHOOL',school_user_id:'teacher'}]};
        if(sql==='COMMIT'&&statements.join(',')!=='BEGIN,UPDATE,UPDATE,INSERT,COMMIT')throw Error('Logout transaction mismatch');
        return empty;
      },release(){}};
    },async query(sql){
      if(sql.includes('FROM user_sessions us'))return {rowCount:1,rows:[{
        session_id:'fixture',school_id:'test',school_role:'TEACHER',school_user_id:'teacher',
        expires_at:'2030-01-01T00:00:00Z',principal_type:'SCHOOL'}]};
      if(sql.includes('FROM student_sessions ss'))return {rowCount:1,rows:[{
        session_id:'fixture',school_id:'test',student_account_id:'student',expires_at:'2030-01-01T00:00:00Z'}]};
      if(sql.startsWith('UPDATE '))return empty;
      throw Error('Unexpected query');
    }};
    export default {async fetch(req){
      const url=new URL(req.url);
      if(url.pathname==='/check'){
        const ok=await auth.verifyPassword(${JSON.stringify(word)},${JSON.stringify(stored)});
        return new Response(ok?'ok':'failed');
      }
      return session(req,fixture,{origin:'https://local.invalid'});
    }}`;
  const built=await bundle({stdin:{contents:src,resolveDir:cwd},external:['qrcode']});
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'local',bindings:{ATTENDIGO_OFFLINE_SIGNING_KEY:signer},modules:true,
    script:built.outputFiles[0].text,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat']}]}));
  const get=(p,opts)=>mf.dispatchFetch('https://local.invalid'+p,opts);
  try{
    await mf.ready;
    const me='/api/auth/me';
    const staff={cookie:'__Host-attendigo-staff=fixture'};
    const student={cookie:'__Host-attendigo-student=fixture'};
    assert.equal((await get(me)).status,401);
    assert.equal((await get(me,{headers:{...staff,authorization:'Bearer other'}})).status,401);
    for(const [headers,role] of [[staff,'TEACHER'],[student,'STUDENT']]){
      const res=await get(me,{headers});
      assert.equal(res.headers.get('cloudflare-cdn-cache-control'),'no-store');
      assert.equal((await res.json()).user.role,role);
    }
    const logout='/api/auth/logout';
    assert.equal((await get(logout,{method:'POST',headers:{...staff,origin:'https://other.invalid'}})).status,403);
    const clear=await get(logout,{method:'POST'});
    assert.equal(clear.status,204);
    assert.equal(clear.headers.getSetCookie().length,2);
    assert.equal((await get('/api/auth/school/login',{method:'POST'})).status,404);
    assert.equal((await get('/api/auth/offline-lease',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
    assert.equal((await get('/api/auth/offline-context')).status,401);
    const valid={...staff,origin:'https://local.invalid','content-type':'application/json'};
    const context=await get('/api/auth/offline-context',{headers:staff});
    assert.equal(context.status,200,'offline context');
    const {expected,serverTime}=await context.json();
    const leaseRes=await get('/api/auth/offline-lease',{method:'POST',headers:valid,body:JSON.stringify({devicePublicKey})});
    assert.equal(leaseRes.status,200,'offline lease');
    const lease=await leaseRes.json();
    const verified=require('../offline-authorization-lease').verifyOfflineLease({
      lease,trustedIssuer,expected,devicePublicKey,lastObservedAt:serverTime});
    assert.equal(verified?.role,'TEACHER');
    assert.equal(require('../offline-authorization-lease').verifyOfflineLease({
      lease,trustedIssuer,expected:{...expected,schoolId:'other'},devicePublicKey,lastObservedAt:serverTime}),null);
    const signedOut=await get(logout,{method:'POST',headers:valid});
    assert.equal(signedOut.status,204);
    assert.equal(signedOut.headers.getSetCookie().length,2);
    console.log('Session, logout and signed offline lease interoperability checks passed');
    const check=async()=>assert.equal(await (await get('/check')).text(),'ok');
    await check();
    const cpu=()=>{
      if(process.platform!=='linux')return null;
      try {
      const files=execFileSync('ps',['-o','pid=','--ppid',String(process.pid)],{encoding:'utf8'}).trim().split(/\s+/);
      const pid=files.find(p=>p&&readFileSync('/proc/'+p+'/comm','utf8').trim()==='workerd');
      if(!pid)return null;
      const stat=readFileSync('/proc/'+pid+'/stat','utf8').split(' ');
      return (Number(stat[13])+Number(stat[14]))*1000/Number(execFileSync('getconf',['CLK_TCK']));
      }catch{return null}
    };
    const before=cpu();
    for(let i=0;i<10;i++)await check();
    const after=cpu();
    console.log('10 successful existing-format password checks. Mean local workerd process CPU (ms, includes request overhead):',before===null||after===null?'unavailable':(after-before)/10);
  }finally{await mf.dispose()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
