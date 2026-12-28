'use strict';
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {build,reads}=require('./school-build.cjs');
const origin='https://local.invalid';
const department='12345678-1234-4123-a123-123456789012';
const enabled={APP_ORIGIN:origin,AUTH_ENABLED:'true',SCHOOL_READS_ENABLED:'true',MAINTENANCE:'false'};
const extra=[];
for(const file of ['academic','department','scheduling-config','special-program','special-program-batch','subject-management']){
 const source=require('node:fs').readFileSync(require.resolve('../'+file+'-routes.js'),'utf8');
 for(const [,verb,path] of source.matchAll(/app\.(get|post|patch|put|delete)\('\/api\/([^']+)'/g))
   extra.push([verb.toUpperCase(),path.replace(/:\w+/g,department)]);
}
assert.equal(extra.length,41);
const media=[['GET','sf2/submissions/'+department+'/download']];
for(const [,verb,path] of require('node:fs').readFileSync(require.resolve('../profile-photo-routes.js'),'utf8')
 .matchAll(/app\.(get|post)\('\/api\/([^']+)'/g))media.push([verb.toUpperCase(),path.replace(/:\w+/g,department)]);
assert.equal(media.length,11);
const sqlFixture=`
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
export class Pool {
 constructor({connectionString}){this.school=connectionString}
 on(){}
 async end(){if(this.tx)throw Error('Transaction leaked');this.closed=true}
 async connect(){return this}
 release(){if(this.tx)throw Error('Missing transaction cleanup')}
 async query(sql,args){
   if(this.closed)throw Error('Late query');
   const one=row=>({rows:[row],rowCount:1});
   if(sql.includes('lookup_hash')&&sql.includes('JOIN school_users')){
     if(!sql.includes('revoked_at IS NULL')||!sql.includes('expires_at > NOW()')||
       !sql.includes('mfa_version')||!sql.includes('session_version'))throw Error('Session guard missing');
     if(this.school==='expired')return {rows:[],rowCount:0};
     return one({school_id:this.school,role:this.school.split(':')[0],user_id:'staff',
       teacher_designations:['SUBJECT_TEACHER'],department_id:'${department}',must_change_password:this.school==='change'});
   }
   if(this.school==='expired')return {rows:[],rowCount:0};
   if(sql==='BEGIN'){this.tx=true;return}
   if(sql==='COMMIT'||sql==='ROLLBACK'){if(!this.tx)throw Error('No transaction');this.tx=false;return}
   if(sql.includes('INSERT INTO school_departments')&&this.tx&&args[0]===this.school&&args[1]==='ABC')return one({name:args[2]});
   if(sql.includes('JOIN platform_users'))return {rows:[],rowCount:0};
   if(args?.[0]!==this.school)throw Error('Wrong tenant');
   if(sql.includes('FROM sf2_submissions')){
     if(args[1]!=='${department}'||args[4]!=='staff')throw Error('Invalid submission scope');
     const fileBytes=Buffer.from('fixture');
     if(this.school.endsWith(':legacy'))return one({filePath:'/legacy'});
     return one({fileBytes,fileName:'fixture.xlsx',fileSize:fileBytes.length,
       fileSha256:this.school.endsWith(':bad')?'bad':createHash('sha256').update(fileBytes).digest('hex')});
   }
   if(sql.includes('SELECT image_data,image_mime FROM official_profile_photos')){
     if(args[1]!=='STAFF'||args[2]!=='staff')throw Error('Wrong photo owner');
     return one({image_data:Buffer.from([137,80,78,71,13,10,26,10]),image_mime:'image/png'});
   }
   if(sql.includes('FROM school_settings'))return one({setting_key:'school_start_time',setting_value:{time:this.school}});
   if(sql.includes('studentScansToday'))return one({studentScansToday:2,teacherPunchesToday:1});
   return {rows:[],rowCount:0};
 }
}`;
async function run(){
 const real=(await build()).outputFiles[0].text;
 const bytes=gzipSync(real).length;
 assert.ok(bytes<3*1024*1024);
 assert.ok(!real.includes('Wrong tenant'));
 const stub=await build({entryPoints:undefined,stdin:{resolveDir:__dirname,contents:`
   import entry from './school-api.mjs';
   export {PasswordEngine,LoginBudget} from './school-api.mjs';
   export default {fetch(req,env,ctx){
     return entry.fetch(req,{...env,AUTH_DB:{connectionString:req.headers.get('fixture')},SCHOOL_WRITES_ENABLED:req.headers.get('writes'),
       MAINTENANCE:req.headers.get('maintenance')||'false'},ctx);
   }}`},plugins:[{name:'fake-pool',setup(b){
    b.onResolve({filter:/^pg$/},args=>args.importer.endsWith('/school-api.mjs')?{path:'pg',namespace:'fixture'}:undefined);
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:sqlFixture}));
 }}]});
 const create=(script,bindings)=>new Miniflare(convertV4MiniflareOptions({workers:[{
   name:'local',modules:true,script,bindings,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],
   durableObjects:{PASSWORD_ENGINE:{className:'PasswordEngine',useSQLite:true},LOGIN_BUDGET:{className:'LoginBudget',useSQLite:true}},
   outboundService:()=>new Response(null,{status:403})}]}));
 const locked=create(real,{MAINTENANCE:'false'});
 try{
   await locked.ready;
   for(const [method,path] of [...reads.map(p=>['GET',p]),...extra,...media]){
     const r=await locked.dispatchFetch(origin+'/api/'+path,{method});
     assert.equal(r.status,404,path);
     await r.arrayBuffer();
   }
   const health=await locked.dispatchFetch(origin+'/api/health');
   assert.equal(health.status,503);
   assert.equal((await health.json()).database,'unavailable');
 }finally{await locked.dispose()}
 const mf=create(stub.outputFiles[0].text,enabled);
 const query='?gradeLevel=Grade%201&section=A&name=Oak&departmentId='+department;
 async function check(path,status,fixture='SCHOOL_ADMIN',headers={},method='GET',host=origin){
   const r=await mf.dispatchFetch(host+'/api/'+path+query,{method,...(!['GET','HEAD'].includes(method)?{body:'{}'}:{}),headers:{fixture,'content-type':'application/json',authorization:'Bearer fixture',...headers}});
   const body=await r.text();
   assert.equal(r.status,status,path+' '+fixture+' '+r.status+' '+body.slice(0,90));
   assert.match(r.headers.get('cache-control'),/no-store/);
   assert.equal(r.headers.get('set-cookie'),null);
   return body;
 }
 try{
   await mf.ready;
   for(const path of reads){
     const role=path==='gate/my-activity'?'GATE_KEEPER':path==='teacher/class-attendance'?'TEACHER':
       path==='class-adviser-eligible-sections'?'DEPARTMENT_HEAD':'SCHOOL_ADMIN';
     await check(path,200,role);
     await check(path,401,role,{authorization:''});
     await check(path,401,'expired');
     await check(path,428,'change');
     await check(path,404,role,{},'POST');
   }
   for(const [method,path] of extra){
     await check(path,401,'SCHOOL_ADMIN',{authorization:'',writes:'true'},method);
     if(method!=='GET'){
       await check(path,405,'SCHOOL_ADMIN',{},method);
       await check(path,403,'SCHOOL_ADMIN',{writes:'true',cookie:'__Host-attendigo-staff=fixture',origin:'https://other.invalid'},method);
     }else{
       const role=['admin/teacher-coverage','special-programs/requestable'].includes(path)?'DEPARTMENT_HEAD':
         path==='special-programs/mine'?'PARENT':'SCHOOL_ADMIN';
       await check(path,200,role);
     }
   }
   for(const [method,path] of media){
     await check(path,401,'SCHOOL_ADMIN',{authorization:'',writes:'true'},method);
     if(method==='POST')await check(path,405,'SCHOOL_ADMIN',{},method);
   }
   const download=media[0][1];
   assert.equal(await check(download,200,'TEACHER'),'fixture');
   await check(download,503,'TEACHER:legacy');
   await check(download,503,'TEACHER:bad');
   await check(download,403,'PARENT');
   await check('platform/profile-photo',401,'SCHOOL_ADMIN');
   await check('photos/requests',403,'TEACHER');
   const photo=await mf.dispatchFetch(origin+'/api/photos/me',{headers:{fixture:'TEACHER',authorization:'Bearer fixture'}});
   assert.equal(photo.headers.get('content-type'),'image/png');
   assert.match(photo.headers.get('cache-control'),/no-store/);
   assert.equal((await photo.arrayBuffer()).byteLength,8);
   const post=async(body,status,headers={})=>{
     const r=await mf.dispatchFetch(origin+'/api/departments',{method:'POST',body,headers:{
       fixture:'SCHOOL_ADMIN',authorization:'Bearer fixture',writes:'true',origin,'content-type':'application/json',...headers}});
     assert.equal(r.status,status);
     if(status===201)assert.equal((await r.json()).department.name,'Synthetic');
   };
   await post(JSON.stringify({name:'Synthetic',code:'ABC'}),201);
   await post(JSON.stringify({name:'Synthetic',code:'DEF'}),409);
   await post('{}',403,{fixture:'TEACHER'});
   await post('{',400);
   await post('x'.repeat(524289),413);
   await post('{}',415,{'content-type':'text/plain'});
   await check('admin/security/audit',403,'TEACHER');
   await check('students',403,'GATE_KEEPER');
   await check('settings',401,'TEACHER',{cookie:'__Host-attendigo-staff=different'});
   await check('settings',401,'TEACHER',{'x-attendigo-queue-owner':'wrong'});
   await check('settings',503,'TEACHER',{maintenance:'true'});
   await check('settings',403,'TEACHER',{},'GET','https://other.invalid');
   assert.equal(await check('settings',200,'TEACHER',{},'HEAD'),'');
   await Promise.all(Array.from({length:24},async(_,i)=>{
     const school='TEACHER:'+i;
     assert.equal(JSON.parse(await check('settings',200,school)).schoolStartTime,school);
   }));
   console.log('PASS',reads.length+extra.length+media.length,'protected school routes, 24 concurrent tenant fixtures, gzip bytes',bytes);
 }finally{await mf.dispose()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
