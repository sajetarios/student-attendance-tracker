import { AsyncLocalStorage } from 'node:async_hooks';

const requests = new AsyncLocalStorage();
function current() {
  const state = requests.getStore();
  if (!state?.active) throw new Error('No active Attendigo database request');
  return state.pool;
}
// Route modules capture this object at registration. Resolve its client per call.
export const pool = Object.freeze({
  query(...args) { return current().query(...args); },
  connect(...args) { return current().connect(...args); }
});

export async function withPool(db, run) {
  const state = {pool: db, active:true};
  try { return await requests.run(state,run); }
  finally { state.active=false; await db.end(); }
}

// Only for bounded API responses. Consume the response body inside run
// before returning so streamed queries never outlive the request.
export async function withAuthDb(env, Pool, run) {
  const connectionString = env?.AUTH_DB?.connectionString;
  if (!connectionString || env.MAINTENANCE !== 'false')
    throw new Error('Attendigo database unavailable');
  const db = new Pool({connectionString, max:2, connectionTimeoutMillis:3500,
    query_timeout:10000, idleTimeoutMillis:1000});
  db.on('error',()=>console.error('Attendigo database client disconnected'));
  return withPool(db,run);
}
