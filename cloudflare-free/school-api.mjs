import register from 'attendigo:school-reads';
import {Pool} from 'pg';
import {withAuthDb,pool} from './request-pool.mjs';
import guards from '../auth-middleware.js';
import years from '../academic-routes.js';
import departments from '../department-routes.js';
import schedules from '../scheduling-config-routes.js';
import programs from '../special-program-routes.js';
import subjects from '../subject-management-routes.js';
import photos from '../profile-photo-routes.js';
import entry from './private-api.mjs';
export {PasswordEngine,LoginBudget} from './private-api.mjs';

const headers={
 'Cache-Control':'private, no-store','Cloudflare-CDN-Cache-Control':'no-store',
 'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff',
 'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin',
 'Strict-Transport-Security':'max-age=31536000; includeSubDomains',
 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"
};
const unavailable=()=>Response.json({error:'School service unavailable.'},{headers,status:503});
const routes=[];
const app={};
const auth=guards.createAuthMiddleware(pool);
for(const method of ['GET','POST','PATCH','PUT','DELETE']){
 app[method.toLowerCase()]=(path,...chain)=>{
   if(!/^\/api\/[a-zA-Z0-9/:-]+$/.test(path)||chain.length<2||
     routes.some(r=>r.method===method&&r.path===path))throw Error('Invalid school route');
   const parts=path.split('/');
   routes.push({path,method,parts,chain});
 };
}
register({get(path,...chain){
 if(chain.length<3)throw Error('Missing role guard');
 app.get(path,...chain);
}},pool);
for(const attach of [years.registerAcademicRoutes,departments.registerDepartmentRoutes,
 schedules.registerSchedulingConfigRoutes,programs.registerSpecialProgramRoutes,
 subjects.registerSubjectManagementRoutes,photos.registerPhotoRoutes,photos.registerPlatformPhotoRoutes]){
 const guarded={};
 for(const [verb,add] of Object.entries(app)){
   guarded[verb]=(path,...chain)=>{
     if(path.startsWith('/api/platform/')){
       if(chain[0]!==auth.authenticatePlatform||chain[1]!==auth.requirePlatformAdmin)throw Error('Missing platform guards');
     }else if(chain[0]!==auth.authenticateSchoolClient)throw Error('Missing school authentication');
     add(path,...chain);
   };
 }
 attach(guarded,pool,auth);
}
function match(url,method){
 const parts=url.pathname.split('/');
 for(const r of routes){
   if(r.method!==method||r.parts.length!==parts.length)continue;
   const params=Object.create(null);
   if(r.parts.every((part,i)=>{
     if(!part.startsWith(':'))return part===parts[i];
     if(!/^[a-zA-Z0-9_-]+$/.test(parts[i]))return false;
     params[part.slice(1)]=parts[i];
     return true;
   }))return {chain:r.chain,params};
 }
}
async function parseBody(request,limit){
 if(!request.body||request.headers.get('content-length')==='0')return {};
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return 415;
 const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let length=0,text='';
 try{
   while(true){
     const {value,done}=await reader.read();
     if(done)break;
     length+=value.length;
     if(length>limit){await reader.cancel();return 413}
     text+=decoder.decode(value,{stream:true});
   }
   const data=JSON.parse(text+decoder.decode());
   return data&&typeof data==='object'?data:400;
 }catch{return 400}
}
async function dispatch(request,url,{chain,params},body){
 const query=Object.create(null);
 for(const [key,value] of url.searchParams){
   query[key]=Object.hasOwn(query,key)?[].concat(query[key],value):value;
 }
 const req={query,params,body,headers:Object.fromEntries(request.headers),path:url.pathname,method:request.method};
 const responseHeaders=new Headers(headers);
 let status=200,result,index=0;
 const res={
   status(n){status=n;return this},
   set(name,value){
     if(name.toLowerCase()!=='cache-control'||!value.includes('no-store'))throw Error('Unexpected header');
     return this;
   },
   setHeader(name,value){
     const key=name.toLowerCase();
     if(key==='cache-control')return this.set(key,value);
     if(key==='content-type'&&!['image/png','image/jpeg','image/webp','application/octet-stream',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(value))throw Error('Unsafe content type');
     if(!['content-type','content-length','content-disposition','x-content-type-options'].includes(key))throw Error('Unsafe header');
     responseHeaders.set(key,value);
   },
   end(data=null){
     if(result)throw Error('Duplicate response');
     result=new Response(request.method==='HEAD'?null:data,{status,headers:responseHeaders});
     return result;
   },
   json(data){
     if(result)throw Error('Duplicate response');
     result=new Response(request.method==='HEAD'?null:JSON.stringify(data),{status,headers});
     return result;
   }
 };
 const next=()=>chain[index++](req,res,next);
 await next();
 return result||unavailable();
}
export default {
 async fetch(request,env,ctx){
   const url=new URL(request.url);
   const read=['GET','HEAD'].includes(request.method);
   const route=match(url,read?'GET':request.method);
   if(!route||env.SCHOOL_READS_ENABLED!=='true')return entry.fetch(request,env,ctx);
   const reject=status=>new Response(null,{status,headers});
   if(url.protocol!=='https:'||url.origin!==env.APP_ORIGIN)return reject(403);
   if(env.MAINTENANCE!=='false'||env.AUTH_ENABLED!=='true')return unavailable();
   let body={};
   if(!read){
     if(env.SCHOOL_WRITES_ENABLED!=='true')return reject(405);
     const site=request.headers.get('sec-fetch-site'),origin=request.headers.get('origin');
     if((site&&site!=='same-origin')||(origin&&origin!==url.origin)||
       (request.headers.has('cookie')&&!origin&&site!=='same-origin'))return reject(403);
     body=await parseBody(request,url.pathname.startsWith('/api/photos/')?10*1024*1024:512*1024);
     if(typeof body==='number')return reject(body);
   }
   try{return await withAuthDb(env,Pool,()=>dispatch(request,url,route,body))}
   catch{return unavailable()}
 }
};
