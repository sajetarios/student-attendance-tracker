'use strict';
// Compile reviewed GET handlers directly from the existing server. Never execute
// server startup, timers, migrations, static handlers or native dependencies.
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {bundle}=require('./bundle.cjs');
const assert=require('node:assert/strict');
const root=join(__dirname,'..');
const reads=[
 'school/entitlements','teachers','school-users','admin/security/accounts',
 'admin/security/audit','admin/gatekeeper-monitoring','gate/my-activity',
 'teacher/my-gate-attendance','admin/teacher-gate-attendance',
 'class-adviser-assignments','scheduling/section-adviser','class-adviser-eligible-sections',
 'sections/name-check','sections/duplicate-review','sections','students','settings',
 'subjects','periods','teacher/class-attendance','admin/dashboard'
];
function source(){
 const server=readFileSync(join(root,'server.js'),'utf8').replace(/\r\n/g,'\n');
 assert.equal(createHash('sha256').update(server).digest('hex'),
   '0da4c8eef4257d90ca186cd37bc3d72f7e5079c276c3b6db39df033eb112e61e',
   'Review Worker handlers and dependencies before accepting server changes');
 const lines=server.split('\n');
 const section=(a,b)=>lines.slice(a-1,b).join('\n');
 const helpers=[[22,22],[256,261],[330,331],[762,792],[2189,2230],[2280,2284]];
 const routes=reads.map(path=>{
   const i=lines.findIndex(l=>l.startsWith("app.get('/api/"+path+"', authenticateSchoolClient,"));
   assert.ok(i>=0,path);
   const end=lines.findIndex((l,j)=>j>i&&/^(?:  )?\}\);$/.test(l));
   const handler=section(i+1,end+1);
   assert.ok(end>i&&handler.split('app.').length===2&&!/\b(?:UPDATE|DELETE|INSERT|TRUNCATE)\b/.test(handler),path);
   return handler;
 });
 return ["'use strict';","const {createAuthMiddleware}=require('./auth-middleware');",
   "module.exports=function register(app,pool){",
   "const {authenticateSchoolClient,requireSchoolRoles,requireSchoolClient,requireSchoolPermission}=createAuthMiddleware(pool);",
   ...helpers.map(([a,b])=>section(a,b)),...routes,'};'].join('\n');
}
function build(options={}){
 return bundle({entryPoints:[join(__dirname,'school-api.mjs')],minify:true,
   conditions:['workerd','worker'],external:['cloudflare:sockets','cloudflare:workers'],
   ...options,plugins:[...(options.plugins||[]),{name:'school-reads',setup(b){
     b.onResolve({filter:/^attendigo:school-reads$/},()=>({path:'reads.cjs',namespace:'school'}));
     b.onLoad({filter:/.*/,namespace:'school'},()=>({contents:source(),resolveDir:root}));
   }}]});
}
module.exports={build,reads};
if(require.main===module)build().then(r=>process.stdout.write(r.outputFiles[0].text));
