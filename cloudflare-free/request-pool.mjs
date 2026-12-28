import { AsyncLocalStorage } from 'node:async_hooks';

const requests = new AsyncLocalStorage();
// Register application-level metrics hooks once, never retaining a request pool.
const connectHooks = new Set();
function current() {
  const state = requests.getStore();
  if (!state?.active) throw new Error('No active Attendigo database request');
  for(const fn of connectHooks){
    if(!state.attached.has(fn)){
      state.pool.on('connect',fn);
      state.attached.add(fn);
    }
  }
  return state.pool;
}
// Route modules capture this object at registration. Resolve its client per call.
export const pool = Object.freeze({
  on(event, fn) {
    if(event!=='connect'||typeof fn!=='function') throw Error('Unsupported database hook');
    connectHooks.add(fn);
    return this;
  },
  query(...args) { return current().query(...args); },
  connect(...args) { return current().connect(...args); }
});

export function createPoolState(db) {
  return { pool: db, active: true, attached: new Set() };
}

export function runWithPoolState(state, run) {
  return requests.run(state, run);
}

export async function withPool(db, run) {
  const state = createPoolState(db);
  try { return await requests.run(state, run); }
  finally { state.active = false; await db.end(); }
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
