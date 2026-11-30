'use strict';

const { Pool } = require('pg');
const fs = require('node:fs');

function tlsMode(value) {
  const mode = String(value || '').toLowerCase();
  if (['require', 'true', '1', 'prefer', 'verify-ca', 'verify-full'].includes(mode)) return 'verify-full';
  if (['disable', 'false', '0'].includes(mode)) return 'disable';
  if (mode === 'no-verify' || mode === '') return mode;
  throw new Error('Unsupported database TLS mode. Use verify-full, disable, or explicitly no-verify.');
}

function buildPoolOptions(env = process.env) {
  let connectionString = env.DATABASE_URL;
  let urlMode = '';
  if (connectionString) {
    let url;
    try { url = new URL(connectionString); } catch { throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must use the postgres or postgresql protocol.');
    if (url.searchParams.has('sslmode')) {
      urlMode = tlsMode(url.searchParams.get('sslmode'));
      url.searchParams.set('sslmode', urlMode || 'verify-full');
      connectionString = url.toString();
    }
  }
  const mode = urlMode || tlsMode(env.PGSSLMODE || env.DATABASE_SSL);
  let ssl;
  if (!urlMode && mode) {
    ssl = mode === 'disable' ? false : { rejectUnauthorized: mode !== 'no-verify' };
    if (ssl && env.PGSSLROOTCERT) ssl.ca = fs.readFileSync(env.PGSSLROOTCERT, 'utf8');
  }
  const max = Number(env.PG_POOL_MAX || 10);
  if (!Number.isInteger(max) || max < 1 || max > 100) throw new Error('PG_POOL_MAX must be an integer from 1 to 100.');
  return {
    connectionString,
    ssl,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  };
}

function createPool() {
  const pool = new Pool(buildPoolOptions());
  // An idle client dropping its connection must never crash the process.
  pool.on('error', err => console.error('Idle database connection failed:', err.code || 'CONNECTION_ERROR'));
  return pool;
}

module.exports = { createPool, buildPoolOptions };
