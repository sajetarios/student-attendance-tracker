// Candidate entry point. Keep health independent and require explicit auth activation.
import health from './production-health.mjs';
import auth from './auth-entry.mjs';
export {PasswordEngine,LoginBudget} from './auth-entry.mjs';
export default {
  fetch(request,env,ctx){
    const {pathname}=new URL(request.url);
    if(env.AUTH_ENABLED==='true' && pathname.startsWith('/api/auth/'))
      return auth.fetch(request,env,ctx);
    return health.fetch(request,env,ctx);
  }
};
