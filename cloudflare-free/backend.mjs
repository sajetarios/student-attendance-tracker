// Isolated read-only Worker adapter. No production forwarding or database migrations.
import readiness from '../startup-readiness-route.js';
import reliability from '../db-connection-reliability.js';

function reply(body,status,headers,head) {
  headers.set('Cache-Control','no-store, private');
  headers.set('Cloudflare-CDN-Cache-Control','no-store');
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Referrer-Policy','no-referrer');
  headers.set('Content-Type','application/json; charset=utf-8');
  headers.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
  return new Response(head ? null : JSON.stringify(body),{status,headers});
}

export async function handle(request, {probe,maintenance=false}={}) {
  const {pathname}=new URL(request.url);
  const headers=new Headers();
  const head=request.method==='HEAD';
  if (!['/health','/api/health','/api/startup-readiness'].includes(pathname))
    return reply({error:'Not found'},404,headers,head);
  if (!head && request.method!=='GET') {
    headers.set('Allow','GET, HEAD');
    return reply({error:'Method not allowed'},405,headers,false);
  }
  const pool={async query(q) {
    if (q.text!=='SELECT 1'||q.query_timeout!==5000||!probe) throw Error('Unavailable');
    return probe();
  }};
  const logger={warn(){},error(){}};
  const routes=new Map();
  readiness.registerStartupReadinessRoute({get:(key,fn)=>routes.set(key,fn)},pool,
    {migrationReadOnly:maintenance,logger});
  const handler=routes.get(pathname) || reliability.createDatabaseReadiness(pool,logger);
  let status=200;
  const res={
    status(value){ status=value;return this; },
    set(k,v){headers.set(k,v);return this;},
    json(body){return reply(body,status,headers,head);}
  };
  return handler({get:key=>request.headers.get(key)},res);
}
