'use strict';
// Build-only adapters. Never evaluate the Node startup path or its timers.
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {join}=require('node:path');
const {bundle}=require('./bundle.cjs');
const root=join(__dirname,'..');
function reviewed(name,hash){
 const text=readFileSync(join(root,name),'utf8').replace(/\r\n/g,'\n');
 if(createHash('sha256').update(text).digest('hex')!==hash)throw Error('Review job source: '+name);
 return text;
}
function serverJobs(){
 const s=reviewed('server.js','0da4c8eef4257d90ca186cd37bc3d72f7e5079c276c3b6db39df033eb112e61e');
 function fn(name){
   const start=s.indexOf('async function '+name+'(');
   const end=s.indexOf('\n}',start);
   if(start<0||end<=start)throw Error('Missing job '+name);
   return s.slice(start,end+2);
 }
 return ['module.exports=pool=>{',fn('processDueTeacherReturns'),fn('pruneExpiredSessionsAndLimits'),
   'return {processDueTeacherReturns,pruneExpiredSessionsAndLimits};};'].join('\n');
}
function singleBatch(name,start,end,body,hash){
 const s=reviewed(name,hash),i=s.indexOf(start),j=s.indexOf(end,i);
 if(i<0||j<i)throw Error('Review one-shot adapter '+name);
 const result=s.slice(0,i)+body+s.slice(j);
 if(result.includes('setInterval('))throw Error('Unexpected timer in '+name);
 return {contents:result,resolveDir:root};
}
function buildJobs(options={}){
 return bundle({entryPoints:[join(__dirname,'jobs.mjs')],minify:true,conditions:['workerd','worker'],
   ...options,external:['cloudflare:sockets','cloudflare:workers'],plugins:[{name:'single-batch',setup(b){
     b.onResolve({filter:/^attendigo:server-jobs$/},()=>({path:'jobs.cjs',namespace:'scheduled'}));
     b.onLoad({filter:/.*/,namespace:'scheduled'},()=>({contents:serverJobs(),resolveDir:root}));
     b.onLoad({filter:/[/]sms-service\.js$/},()=>singleBatch('sms-service.js',
       ' const observed=providerReady','\n}\nmodule.exports',' return {tick};',
       '19f7335a80a8d36a65823754c3b50646347c15e159dbee5a18efaab743b6363e'));
     b.onLoad({filter:/[/]parent-web-push\.js$/},()=>singleBatch('parent-web-push.js',
       " const observed=require('./maintenance')",'\n}\nmodule.exports',' return {tick:processBatch};',
       'e37130720777975886191712eda9f696436990a4dd8e78c4dc42070df343b6fc'));
   }}]});
}
module.exports={buildJobs};
if(require.main===module)buildJobs().then(r=>process.stdout.write(r.outputFiles[0].text));
