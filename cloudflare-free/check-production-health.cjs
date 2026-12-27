// Offline validation of the actual pg bundle with the Workers socket adapter.
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {bundle}=require('./bundle.cjs');
const path=require('node:path');
async function check(entry){
  const built=await bundle({entryPoints:[path.join(__dirname,entry)],
    minify:true,conditions:['workerd','worker'],external:['cloudflare:sockets','cloudflare:workers'],metafile:true});
  assert.ok(Object.keys(built.metafile.inputs).some(p=>p.endsWith('/pg-cloudflare/dist/index.js')));
  const script=built.outputFiles[0].text;
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'local',modules:true,script,
    compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],bindings:{MAINTENANCE:'false'},
    durableObjects:entry==='private-api.mjs'?{
      PASSWORD_ENGINE:{className:'PasswordEngine',useSQLite:true},
      LOGIN_BUDGET:{className:'LoginBudget',useSQLite:true}
    }:{ },
    outboundService:()=>new Response(null,{status:403})}]}));
  try{
    await mf.ready;
    const result=await mf.dispatchFetch('https://local.invalid/api/health');
    assert.equal(result.status,503);
    assert.deepEqual(await result.json(),{ok:false,service:'school-attendance',database:'unavailable'});
    const login=await mf.dispatchFetch('https://local.invalid/api/auth/school/login',{method:'POST'});
    assert.equal(login.status,404);
    assert.equal(login.headers.get('set-cookie'),null);
    console.log(entry,'loaded in workerd, denied disabled login and rejected a missing database binding.');
  }finally{await mf.dispose()}
}
check('production-health.mjs').then(()=>check('private-api.mjs')).catch(error=>{console.error(error);process.exitCode=1});
