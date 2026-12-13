'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {assertCachedAsset}=require('./support/asset-contract');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname,'..');
const routes = fs.readFileSync(path.join(root,'platform-routes.js'),'utf8');
const portal = fs.readFileSync(path.join(root,'public/portal.html'),'utf8');
const client = fs.readFileSync(path.join(root,'public/portal.js'),'utf8');
const worker = fs.readFileSync(path.join(root,'public/sw.js'),'utf8');

test('database storage endpoint is protected by Super Admin guard', () => {
  assert.match(routes,/app\.get\('\/api\/platform\/storage', \.\.\.guard,/);
  assert.match(routes,/const guard = \[authenticatePlatform, requirePlatformAdmin\]/);
  assert.match(routes,/pg_database_size\(current_database\(\)\)/);
  assert.match(routes,/DATABASE_STORAGE_LIMIT_BYTES/);
  assert.match(routes,/provider: storageProvider\(\)/);
  assert.match(routes,/hostname\.endsWith\('\.supabase\.co'\)/);
  assert.match(routes,/hostname\.startsWith\('dpg-'\)/);
  assert.match(routes,/capacitySource: limitBytes === null \? 'not-configured'/);
  assert.match(routes,/remainingBytes = limitBytes === null \? null/);
});
test('storage reports the measured pool provider without exposing its connection options', async () => {
  const {registerPlatformRoutes}=require('../platform-routes');
  for (const [hostname,provider] of [
    ['aws-0-example.pooler.supabase.com','Supabase'],
    ['dpg-fixture.render.com','Render'],
    ['localhost','Unverified PostgreSQL']
  ]) {
    let handler;
    const app={
      get(route,...handlers){if(route==='/api/platform/storage')handler=handlers.at(-1);},
      post(){},put(){},patch(){},delete(){}
    };
    const pool={
      options:{connectionString:'postgres://example:test-password@'+hostname+'/test'},
      async query(){return {rows:[{databaseBytes:'1234',measuredAt:'2026-12-10T00:00:00Z'}]};}
    };
    const allow=()=>{};
    registerPlatformRoutes(app,pool,{authenticatePlatform:allow,requirePlatformAdmin:allow});
    const response=await handler({}, {set(){return this;},json(body){return body;}});
    assert.equal(response.storage.provider,provider);
    assert.doesNotMatch(JSON.stringify(response),/test-password|postgres:\/\//);
  }
});
test('storage widget is within platform overview only', () => {
  const overview = portal.indexOf('data-platform-tab="overview"');
  const storage = portal.indexOf('id="platformStorageCard"');
  const schools = portal.indexOf('data-platform-tab="schools"');
  assert.ok(overview >= 0 && overview < storage && storage < schools);
  assert.match(portal,/id="platformStorageRefresh"/);
  assert.match(portal,/id="platformStorageProvider"/);
  assert.match(portal,/id="platformStorageProgress"/);
  assert.match(portal,/id="platformStorageUsedExact"/);
  assert.match(client,/Live database: /);
  assert.match(client,/toLocaleString\('en-PH'\)/);
  assert.match(client,/migration pending/);
  assert.match(portal,/prefers-reduced-motion:reduce/);
  assert.match(client,/user\?\.role !== 'SUPER_ADMIN'/);
  assert.match(client,/api\('\/api\/platform\/storage'\)/);
  assert.match(client,/Remaining space cannot be calculated/);
});
test('new portal bundle matches offline shell', () => {
  assertCachedAsset(portal,worker,'portal.js',{minimumVersion:203});
  
  assert.ok(Number(worker.match(/const CACHE = "attendigo-v(\d+)-/)?.[1]) >= 230, "PWA cache must not regress below the ID-generation release");
  assert.ok(Number(worker.match(/const CACHE = "attendigo-v(\d+)-/)?.[1]) >= 233, "PWA cache must include provider-aware storage release");
});
