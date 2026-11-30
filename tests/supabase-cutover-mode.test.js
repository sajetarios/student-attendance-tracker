'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const starter = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'attendigo-start.js'), 'utf8');
const pack = require('../package.json');

test('Render stays authoritative unless an explicit Supabase cutover flag is set', () => {
  assert.match(server, /ATTENDIGO_PRIMARY_DATABASE === 'supabase'/);
  assert.match(server, /if \(!supabasePrimary\) return \{ connectionString: process\.env\.DATABASE_URL \}/);
  assert.match(server, /SUPABASE_DATABASE_URL/);
  assert.match(server, /inspectTarget\(url\)\.status !== 'configured'/);
  assert.equal(pack.scripts.start, 'node scripts/attendigo-start.js');
});

test('Cutover refuses an unverified CA and never weakens certificate checks', () => {
  assert.match(starter, /await downloadOfficialRootCa\(\)/);
  assert.match(server, /ATTENDIGO_VERIFIED_SUPABASE_ROOT_CA/);
  assert.match(server, /ssl: \{ ca, rejectUnauthorized: true \}/);
  assert.doesNotMatch(server + starter, /rejectUnauthorized\s*:\s*false/);
  assert.doesNotMatch(server + starter, /process\.env\.NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['\"]?0/);
  assert.match(server, /parsed\.searchParams\.delete\('sslmode'\)/);
});

test('Maintenance freeze blocks real API writes and suppresses background mutation workers', async () => {
  const previous=process.env.ATTENDIGO_MIGRATION_MODE;
  process.env.ATTENDIGO_MIGRATION_MODE='read_only';
  const {createApplication}=require('../server');
  const queries=[];
  const pool={async query(sql){queries.push(sql);return {rows:[],rowCount:0};}};
  let workers=0;
  const runtime=createApplication({pool,port:0,host:'127.0.0.1',dependencies:{migrate:async()=>({applied:[],total:105}),startSmsWorker:()=>{workers++;},startParentPushWorker:()=>{workers++;},preflight:async()=>{workers++;}}});
  try{
    await runtime.start();
    const base='http://127.0.0.1:'+runtime.listeners[0].address().port;
    const response=await fetch(base+'/api/auth/school/login',{method:'POST'});
    assert.equal(response.status,503);assert.equal((await response.json()).code,'DATABASE_MAINTENANCE');
    const health=await fetch(base+'/api/health');assert.equal(health.status,200);await health.text();
    assert.equal(workers,0);assert.equal(queries.some(sql=>/UPDATE|DELETE|INSERT/.test(String(sql))),false);
  }finally{
    await runtime.close();
    if(previous===undefined)delete process.env.ATTENDIGO_MIGRATION_MODE;else process.env.ATTENDIGO_MIGRATION_MODE=previous;
  }
});
