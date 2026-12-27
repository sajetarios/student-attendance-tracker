import { Client } from 'pg';
import { handle } from './backend.mjs';
import { createProbe } from './probe.mjs';

export default {
  async fetch(request,env) {
    return handle(request,{probe:createProbe(env,Client),maintenance:env.MAINTENANCE==='true'});
  }
};
