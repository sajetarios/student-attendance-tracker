'use strict';
// Manual schema operations must use the same authoritative database target as
// the running Attendigo server. Never fall back from Supabase to Render.
require('dotenv').config();
const { Pool } = require('pg');
const { runMigrations } = require('./migrate');
const { resolvePrimaryPoolOptions: resolveMigrationPoolOptions } = require('../primary-database');
async function main(){
 const options=await resolveMigrationPoolOptions();
 const pool=new Pool(options);
 try{
  const result=await runMigrations(pool);
  console.log('[Migrations] Verified primary='+((process.env.ATTENDIGO_PRIMARY_DATABASE||'render'))+
    ' applied='+result.applied.length+' total='+result.total);
 }finally{await pool.end();}
}
if(require.main===module)main().catch(error=>{
 console.error('[Migrations] Refused or failed: '+(error.code||error.message));
 process.exitCode=1;
});
module.exports={resolveMigrationPoolOptions};
