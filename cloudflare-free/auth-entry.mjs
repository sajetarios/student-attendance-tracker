// Unrouted entry point. Bind only to a direct first-party origin with an
// uncached Hyperdrive connection and the original application's secrets.
import { Pool } from 'pg';
import { authenticate } from './auth-object.mjs';
export { PasswordEngine, LoginBudget } from './auth-object.mjs';

function unavailable(){
  return Response.json({error:'Authentication unavailable.'},
    {status:503,headers:{'Cache-Control':'private, no-store'}});
}

export default {
  async fetch(request,env,ctx){
    if(env.MAINTENANCE!=='false'||!env.APP_ORIGIN||!env.AUTH_DB?.connectionString||
       !env.PASSWORD_ENGINE||!env.LOGIN_BUDGET||
       !/^[A-Za-z0-9+/]{43}=$/.test(process.env.ATTENDIGO_MFA_KEY_BASE64||'')||
       !['true','false'].includes(process.env.ATTENDIGO_REQUIRE_PRIVILEGED_MFA)||
       !process.env.ATTENDIGO_OFFLINE_SIGNING_KEY)return unavailable();
    let pool;
    try{
      // The original password-change transaction holds a client while issuing
      // a replacement session through the pool. It needs a second connection.
      pool=new Pool({connectionString:env.AUTH_DB.connectionString,max:2,
        connectionTimeoutMillis:3500,query_timeout:10000});
      pool.on('error',()=>console.error('Authentication database connection failed'));
      return await authenticate(request,pool,env,{origin:env.APP_ORIGIN});
    }catch{return unavailable()}
    finally{
      if(pool)ctx.waitUntil(pool.end().catch(()=>console.error('Authentication pool cleanup failed')));
    }
  }
};
