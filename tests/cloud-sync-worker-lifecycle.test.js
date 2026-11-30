'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {cloudSyncConfigured}=require('../cloud-sync-routes');
test('Cloud worker starts only with a valid global or per-school credential',()=>{
 assert.equal(cloudSyncConfigured({}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SHARED_SECRET:'short'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:'invalid json'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:'null'}),false);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SHARED_SECRET:'x'.repeat(32)}),true);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:JSON.stringify({TEST:'x'.repeat(32)})}),true);
 assert.equal(cloudSyncConfigured({CLOUD_SYNC_SCHOOL_SECRETS_JSON:JSON.stringify({TEST:'short'})}),false);
 const source=fs.readFileSync('server.js','utf8');
 assert.match(source,/if \(registerCloudSyncRoutes\.cloudSyncConfigured\(\)\) \{[\s\S]*?setInterval\(\(\) => \{ void syncOnce\(\); \}, 15 \* 1000\)/);
});
