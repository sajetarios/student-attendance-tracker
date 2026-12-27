
// Only attach a separately provisioned, uncached, read-only synthetic staging binding.
export function createProbe(env,Driver) {
  return async function probe() {
    if (env.ATTENDIGO_STAGE!=='synthetic' || !env.STAGE_DB?.connectionString)
      throw Error('Stage unavailable');
    const db=new Driver({ connectionString:env.STAGE_DB.connectionString,
      connectionTimeoutMillis:3500,query_timeout:5000 });
    try {
      await db.connect();
      const result=await db.query({text:'SELECT 1',query_timeout:5000,rowMode:'array'});
      if (result.rows?.[0]?.[0]!==1) throw Error('Invalid result');
    } finally {
      await db.end();
    }
  };
}
