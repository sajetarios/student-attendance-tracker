// Private RPC only. Bind both classes using SQLite-backed namespaces.
// Only the counters use storage. Never persist inputs or log RPC arguments.
import { DurableObject } from 'cloudflare:workers';
import { randomInt, createHash } from 'node:crypto';
import security from '../auth-security.js';
import { session } from './session.mjs';

export class PasswordEngine extends DurableObject {
  verify(password, stored) {
    return this.ctx.blockConcurrencyWhile(()=>security.verifyPassword(password,stored));
  }
  hash(password) {
    return this.ctx.blockConcurrencyWhile(()=>security.hashPassword(password));
  }
}

// A fixed window shared across Worker instances. Reserve before the query.
// Late completions can release only their own window.
export class LoginBudget extends DurableObject {
  async reserve(max,ms) {
    const db=this.ctx.storage;
    const previous=await db.get('window');
    const now=Date.now();
    const fresh=!previous||previous.until<=now;
    const state=fresh?{until:now+ms,count:0}:previous;
    if(state.count>=max)return {retry:Math.max(1,Math.ceil((state.until-now)/1000))};
    state.count++;
    await Promise.all([db.put('window',state),fresh?db.setAlarm(state.until):undefined]);
    return {until:state.until};
  }
  async release(until) {
    const db=this.ctx.storage;
    const state=await db.get('window');
    if(state?.until===until&&state.count>0){
      state.count--;
      if(state.count)await db.put('window',state);
      else await db.delete('window');
    }
  }
  async alarm(){
    const db=this.ctx.storage;
    const state=await db.get('window');
    if(state&&state.until<=Date.now())await db.delete('window');
    else if(state)await db.setAlarm(state.until);
  }
}

function services(env){
  const engine=()=>env.PASSWORD_ENGINE.getByName('cpu-'+randomInt(32));
  return {
    passwords:{
      verifyPassword:async (password,stored)=>await engine().verify(password,stored)===true,
      hashPassword:async password=>await engine().hash(password)
    },
    limiter:({keyForRequest,windowMs,maxRequests,countOnlyFailures,message})=>async(req,res,next)=>{
      const value=keyForRequest?keyForRequest(req):req.ip;
      const key=createHash('sha256').update(JSON.stringify([maxRequests,value])).digest('hex');
      const budget=env.LOGIN_BUDGET.getByName(key);
      const ticket=await budget.reserve(maxRequests,windowMs);
      if(ticket.retry){
        res.setHeader('Retry-After',String(ticket.retry));
        return res.status(429).json({error:message});
      }
      const response=await next();
      if(countOnlyFailures&&![400,401,423].includes(response.status)){
        // If cleanup fails, retain the reservation until expiry. Never replay a login.
        try{await budget.release(ticket.until)}catch{console.error('Login budget release failed')}
      }
      return response;
    }
  };
}

// Direct Cloudflare ingress only. Do not accept client-provided forwarding headers.
export function authenticate(request,pool,env,options){
  const credentialServices=env?.PASSWORD_ENGINE&&env.LOGIN_BUDGET?services(env):null;
  return session(request,pool,{...options,credentialServices});
}
