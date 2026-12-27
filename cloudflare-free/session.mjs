// Fetch adapter for the existing session handlers. No standalone listener or migrations.
import auth from '../auth-routes.js';
const allowed=new Set(['GET /api/auth/me','GET /api/auth/offline-context',
  'POST /api/auth/offline-lease','POST /api/auth/logout']);
const restricted={
  'Cache-Control':'no-store, private','Cloudflare-CDN-Cache-Control':'no-store',
  'Content-Type':'application/json; charset=utf-8','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security':'max-age=31536000; includeSubDomains'
};
function error(status,message){return Response.json({error:message},{status,headers:restricted})}

export async function session(request,pool,{origin,maintenance=false}={}){
  const url=new URL(request.url), key=request.method+' '+url.pathname;
  if(!allowed.has(key))return error(404,'Not found');
  if(!origin||url.origin!==origin||url.protocol!=='https:')return error(403,'Invalid origin');
  if(maintenance||!pool)return error(503,'Session service unavailable.');
  const headers=Object.fromEntries(request.headers);
  const req={method:request.method,path:url.pathname,headers,body:{}};
  if(req.method==='POST'){
    if(/(?:^|;\s*)__Host-attendigo-(?:staff|student)=/.test(headers.cookie||'')){
      const site=headers['sec-fetch-site'];
      if((site&&site!=='same-origin')||(headers.origin?headers.origin!==origin:site!=='same-origin'))
        return error(403,'Cross-origin session action blocked.');
    }
    if(url.pathname==='/api/auth/offline-lease'){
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
  let handler;
  const register=method=>(path,...handlers)=>{
    if(typeof path==='string'&&method+' '+path===key&&handlers.length===1)handler=handlers[0];
  };
  auth.registerAuthRoutes({get:register('GET'),post:register('POST')},pool);
  if(!handler)return error(503,'Session service unavailable.');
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
  try{return await handler(req,res)}catch{return error(503,'Session service unavailable.')}
}
