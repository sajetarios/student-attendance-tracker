'use strict';
// Explicit opt-in only. The existing Render DATABASE_URL remains the default.
require('dotenv').config();
async function main() {
  if (process.env.ATTENDIGO_PRIMARY_DATABASE === 'supabase') {
    if (!process.env.SUPABASE_DATABASE_URL) {
      throw new Error('Supabase cutover refused: database connection not configured');
    }
    const { inspectTarget, downloadOfficialRootCa } = require('./supabase-connection-preflight');
    if (inspectTarget(process.env.SUPABASE_DATABASE_URL).status !== 'configured') {
      throw new Error('Supabase cutover refused: unexpected database connection target');
    }
    // Verify the official CA using HTTPS and X.509 checks before loading the app.
    // Never use rejectUnauthorized=false or NODE_TLS_REJECT_UNAUTHORIZED=0.
    process.env.ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA = await downloadOfficialRootCa();
    console.log('[Database] Verified Supabase TLS certificate for primary connection.');
  }
  require('../server');
  // A one-time, staging-only diagnostic. Never run on production, without
  // explicit opt-in, or as part of ordinary classroom requests.
  if(process.env.ATTENDIGO_CF_EVAL_ONCE==='1'&&(
     process.env.RENDER_SERVICE_NAME==='attendigo-staging'||
     process.env.RENDER_SERVICE_ID==='srv-dbvkgbu1egvs73aiivi0'
  )){
    const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,[require.resolve('./quickplay-cloudflare-live-smoke.cjs')],{
      env:process.env,stdio:['ignore','pipe','pipe']
    });
    child.stdout?.on('data',d=>process.stdout.write(d));
    child.stderr?.on('data',d=>process.stderr.write(d));
    child.on('error',()=>console.warn('[CF-MATH-EVAL] diagnostic process could not start'));
  }
}
main().catch(() => {
  // Do not log native connection errors: some include private connection strings.
  console.error('[Database] Startup failed; cannot establish secure primary configuration.');
  process.exitCode = 1;
});
