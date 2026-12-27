// Fetch adapter for the existing session handlers. No standalone listener or migrations.
import auth from '../auth-routes.js';
const allowed=new Set(['GET /api/auth/me','GET /api/auth/offline-context',
  'POST /api/auth/offline-lease','POST /api/auth/logout']);
const credentials=new Set(['POST /api/auth/school/login','POST /api/auth/student/login',
  'POST /api/auth/platform/login','POST /api/auth/school/change-password']);
const restricted={
  'Cache-Control':'no-store, private','Cloudflare-CDN-Cache-Control':'no-store',
  'Content-Type':'application/json; charset=utf-8','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security':'max-age=31536000; includeSubDomains'
};
function error(status,message){return Response.json({error:message},{status,headers:restricted})}

export async function session(request,pool,{origin,maintenance=false,credentialServices}={}){
  const url=new URL(request.url), key=request.method+' '+url.pathname;
  const login=credentials.has(key);
  if(login&&credentialServices===undefined)return error(404,'Not found');
  if(login&&!credentialServices)return error(503,'Sign-in unavailable.');
  if(!login&&!allowed.has(key))return error(404,'Not found');
  if(!origin||url.origin!==origin||url.protocol!=='https:')return error(403,'Invalid origin');
  if(maintenance||!pool)return error(503,'Session service unavailable.');
  const headers=Object.fromEntries(request.headers);
  const req={method:request.method,path:url.pathname,headers,body:{}};
  if(login){
    req.ip=headers['cf-connecting-ip'];
    if(!req.ip||!credentialServices.passwords||!credentialServices.limiter)return error(503,'Sign-in unavailable.');
    if((headers.origin&&headers.origin!==origin)||(headers['sec-fetch-site']&&headers['sec-fetch-site']!=='same-origin'))
      return error(403,'Invalid origin');
  }
  if(req.method==='POST'){
    if(/(?:^|;\s*)__Host-attendigo-(?:staff|student)=/.test(headers.cookie||'')){
      const site=headers['sec-fetch-site'];
      if((site&&site!=='same-origin')||(headers.origin?headers.origin!==origin:site!=='same-origin'))
        return error(403,'Cross-origin session action blocked.');
    }
    if(login||url.pathname==='/api/auth/offline-lease'){
      if(!/^application\/json(?:;|$)/i.test(headers['content-type']||''))return error(415,'JSON required.');
      const reader=request.body?.getReader();
      if(!reader)return error(400,'Invalid request.');
      const decoder=new TextDecoder();
      let size=0,body='';
      try {
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          size+=value.byteLength;
          if(size>65536){await reader.cancel();return error(413,'Request too large.')}
          body+=decoder.decode(value,{stream:true});
        }
        req.body=JSON.parse(body+decoder.decode());
        if(!req.body||typeof req.body!=='object'||Array.isArray(req.body))return error(400,'Invalid request.');
      }catch{return error(400,'Invalid request.')}
    }
  }
  let chain;
  const register=method=>(path,...handlers)=>{
    if(typeof path==='string'&&method+' '+path===key)chain=handlers;
  };
  auth.registerAuthRoutes({get:register('GET'),post:register('POST')},pool,login?credentialServices:undefined);
  if(!chain)return error(503,'Session service unavailable.');
  const responseHeaders=new Headers(restricted);
  let status=200;
  const res={
    status(code){status=code;return this},
    getHeader(k){return k.toLowerCase()==='set-cookie'?responseHeaders.getSetCookie():responseHeaders.get(k)},
    setHeader(k,v){
      responseHeaders.delete(k);
      for(const value of Array.isArray(v)?v:[v])responseHeaders.append(k,value);
    },
    json(data){return this.end(JSON.stringify(data))},
    end(body=null){return new Response(body,{status,headers:responseHeaders})}
  };
  let index=0;
  const next=()=>chain[index++](req,res,next);
  try{return await next()}catch{return error(503,'Session service unavailable.')}
}
