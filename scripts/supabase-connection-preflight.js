'use strict';

// Opt-in read-only connection check. Never log credentials, connection strings,
// server error messages, personal data, or SQL results containing user records.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { Pool } = require('pg');
const { handleIdleClientErrors } = require('../db-connection-reliability');

const PROJECT_REF = 'phnsdwinavsvhfuwltkw';
const PRODUCTION_RENDER_SERVICE = 'srv-dbq25k6k1f9s73dd36i0';
const STAGING_RENDER_SERVICE = 'srv-dbvkgbu1egvs73aiivi0';
const SESSION_POOLER_HOST = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/i;
const SUPABASE_ROOT_CA_URL =
  'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt';
const BUNDLED_ROOT_CA_PATH = path.resolve(__dirname, '..', 'certs', 'supabase-prod-ca-2021.crt');

function approvedSupabasePrimaryProject(env = process.env) {
  const stagingProject = env.ATTENDIGO_STAGING_SUPABASE_PROJECT_REF;
  if (env.RENDER_SERVICE_ID === STAGING_RENDER_SERVICE) {
    if (!/^[a-z0-9]{20}$/.test(stagingProject || '') || stagingProject === PROJECT_REF) {
      throw new Error('Staging requires an explicitly approved, separate Supabase project.');
    }
    return stagingProject;
  }
  if (stagingProject !== undefined) {
    throw new Error('The staging Supabase project is only allowed on the approved staging service.');
  }
  return PROJECT_REF;
}

function inspectTarget(connectionString, projectRef = PROJECT_REF, { allowTransactionPooler = false } = {}) {
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    return { status: 'not_configured' };
  }
  let uri;
  try { uri = new URL(connectionString); }
  catch { return { status: 'invalid_target' }; }
  if (uri.protocol !== 'postgres:' && uri.protocol !== 'postgresql:') {
    return { status: 'invalid_target' };
  }
  const port = uri.port || '5432';
  const validPort = port === '5432' || (allowTransactionPooler && port === '6543');
  if (uri.pathname !== '/postgres' || !validPort) {
    return { status: 'invalid_target' };
  }
  const username = uri.username;
  const isPooler = SESSION_POOLER_HOST.test(uri.hostname) &&
    username.endsWith('.' + projectRef);
  const isDirect = uri.hostname === 'db.' + projectRef + '.supabase.co' &&
    username.length > 0 && port === '5432';
  if (!isPooler && !isDirect) return { status: 'invalid_target' };
  if (!uri.password) return { status: 'invalid_target' };
  const method = isPooler ? (port === '6543' ? 'transaction_pooler' : 'session_pooler') : 'direct';
  return { status: 'configured', method };
}

function validateOfficialRootCa(pem) {
  if (typeof pem !== 'string' || !pem.startsWith('-----BEGIN CERTIFICATE-----')) {
    throw new Error('Supabase root CA invalid');
  }
  const certificate = new X509Certificate(pem);
  if (!certificate.ca ||
      !certificate.subject.includes('CN=Supabase Root 2021 CA') ||
      certificate.subject !== certificate.issuer ||
      !certificate.verify(certificate.publicKey) ||
      Date.parse(certificate.validFrom) > Date.now() ||
      Date.parse(certificate.validTo) < Date.now()) {
    throw new Error('Supabase root CA validation failed');
  }
  return pem;
}

function loadBundledRootCa(filePath = BUNDLED_ROOT_CA_PATH) {
  const pem = fs.readFileSync(filePath, 'utf8');
  return validateOfficialRootCa(pem);
}

// Use the bundled X.509-verified Supabase Root 2021 CA first so cold starts
// never fail on an external S3 outage; fall back to HTTPS fetch only if absent.
async function downloadOfficialRootCa() {
  try {
    return loadBundledRootCa();
  } catch {
    // Fall through to official HTTPS fetch if local bundle is missing/expired.
  }
  const pem = await new Promise((resolve, reject) => {
    const req = https.get(SUPABASE_ROOT_CA_URL, { timeout: 7000 }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Supabase CA download unavailable'));
        return;
      }
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        data += chunk;
        if (data.length > 10000) {
          response.destroy(new Error('Supabase CA unexpected size'));
        }
      });
      response.on('end', () => resolve(data));
      response.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Supabase CA download timeout')));
    req.on('error', reject);
  });
  return validateOfficialRootCa(pem);
}

async function runSupabasePreflight({
  env = process.env,
  connectionString = env.SUPABASE_DATABASE_URL,
  PoolClass = Pool,
  logger = console,
  getRootCa = downloadOfficialRootCa
} = {}) {
  const allowTransactionPooler = env.ATTENDIGO_ALLOW_TRANSACTION_POOLER === 'true';
  const target = inspectTarget(
    connectionString,
    connectionString ? approvedSupabasePrimaryProject(env) : undefined,
    { allowTransactionPooler }
  );
  if (target.status !== 'configured') {
    logger.warn('[Supabase preflight] ' + target.status);
    return { status: target.status };
  }

  let ca;
  try {
    ca = await getRootCa();
  } catch {
    logger.warn('[Supabase preflight] trusted_ca_unavailable');
    return { status: 'trusted_ca_unavailable' };
  }

  // Use the validated URL authority with the verified CA.
  const parsed = new URL(connectionString);
  parsed.search = '';
  let targetPool;
  try {
    targetPool = new PoolClass({
      connectionString: parsed.toString(),
      connectionTimeoutMillis: 6500,
      idleTimeoutMillis: 1000,
      max: 1,
      ssl: { ca, rejectUnauthorized: true }
    });
    if (typeof targetPool.on === 'function') handleIdleClientErrors(targetPool, logger);
    // Always read-only. Never modifies attendance, DTR, users or sessions.
    const result = await targetPool.query(
      'SELECT current_database() AS db_name, ' +
      '(SELECT count(*)::int FROM public.schema_migrations) AS migrations, ' +
      '(SELECT count(*)::int FROM public.schools) AS schools, ' +
      '(SELECT count(*)::int FROM public.students) AS students'
    );
    const row = result.rows?.[0];
    if (row?.db_name !== 'postgres' || !Number.isInteger(row.migrations)) {
      logger.warn('[Supabase preflight] target_schema_unavailable');
      return { status: 'target_schema_unavailable' };
    }
    logger.log(
      '[Supabase preflight] connected tls=verified method=' + target.method +
      ' migrations=' + row.migrations +
      ' schools=' + row.schools +
      ' students=' + row.students
    );
    return { status: 'connected', method: target.method, migrations: row.migrations };
  } catch (error) {
    const code = /^[A-Z0-9_]{2,64}$/.test(error?.code || '') ?
      error.code : 'UNCLASSIFIED';
    const message = typeof error?.message === 'string' ? error.message : '';
    const category = /certificate|self.signed|unable to verify|tls|ssl/i.test(message) ?
      'TLS' : /password|authentication|credentials|tenant|role does not exist/i.test(message) ?
      'AUTH' : /timeout|timed out/i.test(message) ?
      'TIMEOUT' : /getaddrinfo|name resolution|dns/i.test(message) ?
      'DNS' : /permission denied/i.test(message) ?
      'PERMISSIONS' : 'OTHER';
    logger.warn('[Supabase preflight] connection_failed code=' + code + ' category=' + category);
    return { status: 'connection_failed', code };
  } finally {
    if (targetPool) await targetPool.end().catch(() => {});
  }
}

module.exports = { PRODUCTION_RENDER_SERVICE, STAGING_RENDER_SERVICE, approvedSupabasePrimaryProject, inspectTarget, validateOfficialRootCa, loadBundledRootCa, downloadOfficialRootCa, runSupabasePreflight };
