'use strict';
// Manual schema operations must use the same authoritative database target as
// the running Attendigo server. Never fall back from Supabase to Render.
require('dotenv').config();
const { Pool } = require('pg');
const { handleIdleClientErrors } = require('../db-connection-reliability');
const { runMigrations, inspectMigrationHistory } = require('./migrate');
const { resolvePrimaryPoolOptions: resolveMigrationPoolOptions } = require('../primary-database');
async function main(){
 const args=process.argv.slice(2);
 const check=args.length===1&&args[0]==='--check';
 if(args.length&&!check){console.error('Usage: npm run db:migrate -- [--check]');process.exitCode=2;return;}
 const options=await resolveMigrationPoolOptions();
 const pool=handleIdleClientErrors(new Pool(options));
 try{
  if(check){
   const report=await inspectMigrationHistory(pool);
   console.log(JSON.stringify(report,null,2));
   if(!report.valid)process.exitCode=1;
   return;
  }
  const result=await runMigrations(pool);
  console.log('[Migrations] Verified primary='+((process.env.ATTENDIGO_PRIMARY_DATABASE||'render'))+
    ' applied='+result.applied.length+' total='+result.total);
 }finally{await pool.end();}
}
if(require.main===module)main().catch(error=>{
 const detail=process.argv.includes('--check')?'Read-only check could not verify the configured target.':(error.code||error.message);
 console.error('[Migrations] Refused or failed: '+detail);
 process.exitCode=1;
});
module.exports={resolveMigrationPoolOptions};
