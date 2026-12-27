// Local synthetic fixtures only. No production connections or credentials.
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {bundle}=require('./bundle.cjs');
const security=require('../auth-security');
const {randomBytes,createCipheriv}=require('node:crypto');
const {authenticatorCode}=require('../privileged-mfa');
const fixtureKey=randomBytes(32);
const secret=randomBytes(20).toString('base64url');
const recovery=randomBytes(16).toString('hex');
function enrollment(role){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',fixtureKey,iv);
  const identity=['attendigo-mfa-v1','authenticator',role.toUpperCase(),role==='platform'?null:'s','u'];
  cipher.setAAD(Buffer.from(JSON.stringify(identity)));
  const data=Buffer.concat([cipher.update(JSON.stringify(secret)),cipher.final()]);
  return {version:'fixture',secret:Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url'),
    recovery:[security.hashToken('attendigo-recovery-v1:'+recovery)]};
}
async function run(){
  const password='local synthetic passphrase';
  const stored=await security.hashPassword(password);
  const src=`
    export {PasswordEngine,LoginBudget} from './private-api.mjs';
    import entry from './private-api.mjs';
    const factors=new Map();
    export default {async fetch(request,env,ctx){
      const scenario=request.headers.get('scenario');
      const role=new URL(request.url).pathname.split('/')[3];
      if(scenario==='factor'&&!factors.has(role))factors.set(role,JSON.parse(env.ENROLLMENTS)[role]);
      const one=row=>({rows:[row],rowCount:1});
      let issued=0,changed='',committed=false;
      const pool={on(){},async end(){},
        connect:async()=>pool,release(){},
        async query(sql,args){
          if(sql.includes('SET privileged_mfa=$3')){
            if(args[3]!==JSON.stringify(factors.get(role))||args[4]!==env.FIXTURE)return {rowCount:0};
            factors.set(role,JSON.parse(args[2]));
            return {rowCount:1};
          }
          if(sql.includes('FROM schools WHERE'))return one({school_id:'s',school_code:'ABC'});
          if(sql.includes('FROM ')){
            if(scenario==='missing')return {rows:[],rowCount:0};
            return one({user_id:'u',student_account_id:'u',school_id:'s',username:'demo',role:'TEACHER',
              active:true,password_hash:env.FIXTURE,must_change_password:scenario==='change',
              locked_until:scenario==='locked'?Date.now()+60000:null,
              privileged_mfa:scenario==='factor'?factors.get(role):scenario==='mfa'?{version:1}:null});
          }
          if(sql.includes('SET password_hash='))changed=args[2];
          if(sql==='COMMIT')committed=true;
          if(/^INSERT INTO (student|user)_sessions/.test(sql))issued++;
          return {rows:[],rowCount:0};
        }
      };
      const response=await entry.fetch(request,scenario==='unbound'?{AUTH_ENABLED:'true'}:{...env,AUTH_ENABLED:scenario==='disabled'?'false':'true',APP_ORIGIN:'https://local.invalid',MAINTENANCE:'false',AUTH_DB:{connectionString:pool}},ctx);
      response.headers.set('issued',String(issued));
      if(committed&&changed)response.headers.set('fixture-result',changed);
      return response;
    }}`;
  const built=await bundle({stdin:{contents:src,resolveDir:__dirname},external:['qrcode','cloudflare:workers'],plugins:[{
    name:'synthetic-postgres',setup(build){
      build.onResolve({filter:/^pg$/},()=>({path:'pg',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export class Client { constructor(){throw Error("No live database")} } export class Pool { constructor(opts){return opts.connectionString} }'}));
    }
  }]});
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'local',modules:true,
    script:built.outputFiles[0].text,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],
    bindings:{FIXTURE:stored,ATTENDIGO_REQUIRE_PRIVILEGED_MFA:'true',ATTENDIGO_OFFLINE_SIGNING_KEY:'fixture',ATTENDIGO_MFA_KEY_BASE64:fixtureKey.toString('base64'),
      ENROLLMENTS:JSON.stringify(Object.fromEntries(['school','platform','student'].map(role=>[role,enrollment(role)])))},
    durableObjects:{PASSWORD_ENGINE:{className:'PasswordEngine',useSQLite:true},
      LOGIN_BUDGET:{className:'LoginBudget',useSQLite:true}}}]}));
  const send=async(scenario,role='school',fields={},headers={})=>{
    const path=scenario==='change'?'change-password':'login';
    const r=await mf.dispatchFetch('https://local.invalid/api/auth/'+role+'/'+path,{method:'POST',
      headers:{'content-type':'application/json','x-attendigo-cookie-auth':'1',scenario,...headers},
      body:JSON.stringify({schoolCode:'ABC',username:'demo',password,...fields})});
    const data=await r.json();
    assert.equal(r.headers.get('issued'),r.status===200?'1':'0');
    assert.equal(data.accessToken,undefined);
    if(r.status===200){
      assert.equal(data.cookieAuthenticated,true);
      assert.match(r.headers.get('set-cookie'),/HttpOnly/i);
      assert.match(r.headers.get('set-cookie'),/Secure/i);
    }else assert.equal(r.headers.get('set-cookie'),null);
    return r;
  };
  try{
    await mf.ready;
    for(const role of ['school','student','platform']){
      assert.equal((await send('ok',role)).status,200,role);
      assert.equal((await send('wrong',role,{password:'incorrect'})).status,401);
      assert.equal((await send('mfa',role)).status,202);
      const factor=authenticatorCode(secret,Math.floor(Date.now()/30000));
      for(const code of [factor,recovery]){
        assert.equal((await send('factor',role,{factor:code})).status,200,role+' valid MFA');
        assert.equal((await send('factor',role,{factor:code})).status,401,role+' rejected replay');
      }
      assert.equal((await send('locked',role)).status,423);
      assert.equal((await send('missing',role)).status,401);
    }
    assert.equal((await send('disabled')).status,404);
    assert.equal((await send('unbound')).status,503);
    const health=await mf.dispatchFetch('https://local.invalid/api/health');
    assert.equal(health.status,503);
    assert.equal((await health.json()).database,'unavailable');
    assert.equal((await send('ok','school',{},{origin:'https://other.invalid'})).status,403);
    const newPassword='replacement synthetic passphrase';
    const changed=await send('change','school',{currentPassword:password,newPassword},{authorization:'Bearer synthetic'});
    assert.equal(changed.status,200);
    const hash=changed.headers.get('fixture-result');
    assert.deepEqual(hash.split('$').slice(0,4),stored.split('$').slice(0,4));
    assert.ok(await security.verifyPassword(newPassword,hash));
    const results=await Promise.all(Array.from({length:12},()=>send('invalid','school',{username:'budget',password:''})));
    assert.equal(results.filter(r=>r.status===400).length,10);
    assert.equal(results.filter(r=>r.status===429&&Number(r.headers.get('retry-after'))>0).length,2);
    console.log('PASS: three login types, credentials, MFA challenge, authenticator and recovery replay protection, lockout, cookies, bindings, origin, password change, concurrent limits');
  }finally{await mf.dispose()}
}
run().catch(err=>{console.error(err);process.exitCode=1});
