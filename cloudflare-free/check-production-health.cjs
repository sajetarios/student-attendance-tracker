// Offline validation of the actual pg bundle with the Workers socket adapter.
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {bundle}=require('./bundle.cjs');
const path=require('node:path');
async function check(){
  const built=await bundle({entryPoints:[path.join(__dirname,'production-health.mjs')],
    minify:true,conditions:['workerd','worker'],external:['cloudflare:sockets'],metafile:true});
  assert.ok(Object.keys(built.metafile.inputs).some(p=>p.endsWith('/pg-cloudflare/dist/index.js')));
  const script=built.outputFiles[0].text;
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'local',modules:true,script,
    compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],bindings:{MAINTENANCE:'false'},
    outboundService:()=>new Response(null,{status:403})}]}));
  try{
    await mf.ready;
    const result=await mf.dispatchFetch('https://local.invalid/api/health');
    assert.equal(result.status,503);
    assert.deepEqual(await result.json(),{ok:false,service:'school-attendance',database:'unavailable'});
    console.log('Postgres bundle loaded in workerd and rejected a missing binding.');
  }finally{await mf.dispose()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
