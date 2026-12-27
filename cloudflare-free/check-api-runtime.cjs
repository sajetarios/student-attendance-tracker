'use strict';
// Local-only Workers runtime check. No route, deployment, credentials or external database.
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {bundle}=require('./bundle.cjs');
const root=join(__dirname,'..');
function expressSource(){
  let src=readFileSync(join(root,'server.js'),'utf8');
  const end=src.indexOf('async function start() {');
  assert(end>0);
  src=src.slice(0,end);
  function swap(from,to){
    assert.equal(src.split(from).length,2,'Server changed: review '+from);
    src=src.replace(from,()=>to);
  }
  swap("require('dotenv').config();",'');
  swap('installProcessFaultGuards(console);','');
  swap("const { runMigrations } = require('./scripts/migrate');",'');
  swap("const supabasePrimary = primaryDatabaseMode() === 'supabase';",'');
  swap('const pool = handleIdleClientErrors(new Pool(primaryPoolOptions(configuredPrimaryPool(), { supabasePrimary })));',
    "const pool = require('./request-pool.mjs').pool;");
  swap("const STATIC_CSP_SCRIPT_HASHES = computeStaticCspScriptHashes(path.join(__dirname, 'public'));",
    "const STATIC_CSP_SCRIPT_HASHES = '';");
  const start=src.indexOf('app.use(express.static(');
  const api=src.indexOf("app.use('/api', (_req, res) => res.status(404)");
  assert(start>0 && api>start);
  src=src.slice(0,start)+src.slice(api);
  assert(!src.includes('app.listen('));
  return src+'\nmodule.exports=app;';
}
async function run(){
  const app=expressSource();
  console.log('API modules:',(app.match(/(?:^|\.)register\w*\(app,/gm)||[]).length);
  const entry=[
    "import {httpServerHandler} from 'cloudflare:node';",
    "import {createServer} from 'node:http';",
    "import {withPool} from './request-pool.mjs';",
    "let app;",
    "const server=createServer((req,res)=>{try{app??=require('./express-app.cjs');return app(req,res)}catch(err){console.error(String(err.stack).slice(0,1100));res.writeHead(500);res.end()}});server.listen(8080);",
    "const dispatch=httpServerHandler({port:8080});",
    "export default {async fetch(req,env,ctx){",
    "  const mock={on(event,fn){if(event!=='connect')throw Error('Unexpected hook')},query:async q=>{if((q.text||q).trim()!=='SELECT 1')throw Error('Unexpected SQL');return {rows:[[1]]}},end:async()=>{}};",
    "  return withPool(mock,()=>dispatch.fetch(req,env,ctx));",
    "}};"
  ].join('\n');
  const built=await bundle({stdin:{contents:entry,resolveDir:__dirname},minify:true,
    // Express's Node deprecation helper uses dynamic code generation.
    alias:{depd:require.resolve("depd/lib/browser")},
    define:{__dirname:JSON.stringify('/bundle'),__filename:JSON.stringify('/bundle/server.js')},
    external:['cloudflare:node','cloudflare:workers','cloudflare:sockets'],
    plugins:[{name:'api-entry',setup(b){
      // Resolve ExcelJS's JSZip at build time. Workers lack require.resolve.
      b.onLoad({filter:/sf2-master-export\.js$/},({path})=>{
        const lookup="require.resolve('jszip',{paths:[require.resolve('exceljs')]})";
        const source=readFileSync(path,'utf8');
        assert.equal(source.split(lookup).length,2,'Review the SF2 dependency lookup');
        const jszip=require.resolve('jszip',{paths:[require.resolve('exceljs')]});
        return {contents:source.replace(lookup,()=>JSON.stringify(jszip)),resolveDir:root};
      });
      // Only the offline harness can proceed without optional native modules.
      // Never substitute these diagnostics for the real production dependency.
      b.onResolve({filter:/^(@napi-rs\/canvas|@aws-sdk\/client-s3)$/},args=>{
        console.log('Unported dependency:',args.path,'from',args.importer);
        return {path:args.path,namespace:'unported'};
      });
      b.onLoad({filter:/.*/,namespace:'unported'},args=>({contents:
        "throw new Error('Requires Render: "+args.path+"');"}));
      b.onResolve({filter:/^\.\/express-app\.cjs$/},()=>({path:'express-app.cjs',namespace:'api'}));
      b.onLoad({filter:/.*/,namespace:'api'},()=>({contents:app,resolveDir:root}));
      b.onResolve({filter:/^\.\/request-pool\.mjs$/},()=>({path:join(__dirname,'request-pool.mjs')}));
    }}]});
  const script=built.outputFiles[0].text;
  const size=Buffer.byteLength(script);
  console.log('Uncompressed API bytes (without static files):',size);
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'local',modules:true,script,
    compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],outboundService:()=>new Response(null,{status:403})}]}));
  try{
    const result=await mf.dispatchFetch('https://local.invalid/api/startup-readiness');
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{service:'attendigo',ready:true});
    const protectedPaths=['/api/teachers','/api/students','/api/gate/my-activity',
      '/api/parents','/api/parent/children','/api/platform/overview','/api/auth/me'];
    await Promise.all(protectedPaths.map(async path=>{
      const response=await mf.dispatchFetch('https://local.invalid'+path);
      assert.equal(response.status,401,path+' returned '+response.status);
      assert.equal(response.headers.get('set-cookie'),null);
      await response.arrayBuffer();
    }));
    for(const path of ['/api/gate/lookup','/api/students','/api/teachers']){
      const response=await mf.dispatchFetch('https://local.invalid'+path,{
        method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      assert.equal(response.status,401,path+' returned '+response.status);
      await response.arrayBuffer();
    }
    console.log('Protected reads and writes denied without credentials.');
    const missing=await mf.dispatchFetch('https://local.invalid/api/nonexistent-compatibility-test');
    assert.equal(missing.status,404);
    assert.ok(size<=64*1024*1024,'Requires splitting the Worker before deployment');
  }finally{await mf.dispose()}
}
run().catch(e=>{console.error(String(e.stack||e).split('\n').map(s=>s.slice(0,300)).slice(0,15).join('\n'));process.exitCode=1});
