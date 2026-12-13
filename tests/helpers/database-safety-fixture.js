'use strict';
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { trackPoolShutdown } = require('./database-pool');

async function database(t, label, { max = 4, restore = false, connectionTimeoutMillis = 15000 } = {}) {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Disposable local database required');
  assert.match(decodeURIComponent(url.pathname), /(?:_|\/)test(?:_|$)|_test$/);
  const admin = new Pool({ connectionString: url.toString(), max: 1 });
  const closeAdmin = trackPoolShutdown(admin);
  const suffix = randomBytes(6).toString('hex');
  const name = restore ? `attendigo_${label}_${suffix}_restore_test` : `attendigo_${label}_test_${suffix}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  url.pathname = '/' + name;
  const pool = new Pool({ connectionString: url.toString(), max, connectionTimeoutMillis, statement_timeout: 15000 });
  const closePool = trackPoolShutdown(pool);
  t.after(async () => {
    try { await closePool(); await admin.query(`DROP DATABASE "${name}"`); }
    finally { await closeAdmin(); }
  });
  return { pool, url: url.toString(), name };
}
module.exports = { database };
