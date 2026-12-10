'use strict';
require('dotenv').config();
const { createPool } = require('./db');
const { randomUUID } = require('node:crypto');
const API_URL = 'https://api.semaphore.co/api/v4/messages';

function integerSetting(env, key, fallback, min, max) {
  const value = Number(env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  return value;
}

function createWorker({ pool, fetchImpl = globalThis.fetch, env = process.env } = {}) {
  if (!pool) throw new Error('A database pool is required.');
  const pollMs = integerSetting(env, 'SMS_POLL_INTERVAL_MS', 5000, 1000, 300000);
  const maxAttempts = integerSetting(env, 'SMS_MAX_ATTEMPTS', 5, 1, 20);
  const requestTimeoutMs = integerSetting(env, 'SMS_REQUEST_TIMEOUT_MS', 15000, 1000, 60000);
  const leaseMs = Math.max(120000, requestTimeoutMs * 3);
  const apiKey = typeof env.SEMAPHORE_API_KEY === 'string' ? env.SEMAPHORE_API_KEY.trim() : '';

  async function recoverStuckMessages() {
    // A crashed worker may have reached the provider before recording acceptance.
    // An expired lease is ambiguous, so never automatically resend it.
    return pool.query(
      `UPDATE sms_outbox SET status='FAILED',provider_status='UNKNOWN',
       last_error='Worker interrupted; provider acceptance is uncertain. Review delivery before retrying.',
       claimed_at=NULL,lease_token=NULL
       WHERE status='SENDING' AND (claimed_at IS NULL OR claimed_at < NOW()-($1::int * INTERVAL '1 millisecond'))`,
      [leaseMs]
    );
  }

  async function claimOne() {
    if (!apiKey) return null;
    const result = await pool.query(
      `WITH candidate AS (
         SELECT id FROM sms_outbox WHERE status='PENDING' AND attempts < $1 AND next_attempt_at <= NOW()
         ORDER BY next_attempt_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1
       ) UPDATE sms_outbox o SET status='SENDING',attempts=o.attempts+1,claimed_at=NOW(),lease_token=$2
       FROM candidate c WHERE o.id=c.id RETURNING o.id,o.event_id,o.recipient,o.message,o.attempts,o.lease_token`,
      [maxAttempts, randomUUID()]
    );
    return result.rows[0] || null;
  }

  async function deliver(row) {
    if (!apiKey) throw new Error('SMS provider is not configured.');
    const body = new URLSearchParams({ apikey: apiKey, number: row.recipient, message: row.message });
    if (env.SEMAPHORE_SENDER_NAME) body.set('sendername', env.SEMAPHORE_SENDER_NAME);
    const response = await fetchImpl(API_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
      signal: AbortSignal.timeout(requestTimeoutMs)
    });
    if (!response.ok) {
      const error = new Error(`SMS provider returned HTTP ${response.status}.`);
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    const raw = await response.text();
    let parsed;
    try { if (raw.length > 65536) throw new Error(); parsed = JSON.parse(raw); }
    catch { const error = new Error('SMS provider response could not be confirmed.'); error.ambiguous = true; throw error; }
    const item = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!item || !item.message_id) {
      const error = new Error('SMS provider did not confirm acceptance.'); error.ambiguous = true; throw error;
    }
    // Persist only delivery metadata, never the provider's echoed message/contact.
    const safeResponse = { message_id: String(item.message_id).slice(0, 160), status: String(item.status || 'Queued').slice(0, 80) };
    const saved = await pool.query(
      `UPDATE sms_outbox SET status='SENT',provider_message_id=$3,provider_status=$4,
       provider_response=$5::jsonb,sent_at=NOW(),last_error=NULL,claimed_at=NULL,lease_token=NULL
       WHERE id=$1 AND lease_token=$2 AND status='SENDING' RETURNING id`,
      [row.id, row.lease_token, safeResponse.message_id, safeResponse.status, JSON.stringify(safeResponse)]
    );
    return { accepted: true, recorded: saved.rowCount === 1 };
  }

  async function processOne() {
    if (!apiKey) return { state: 'NOT_CONFIGURED' };
    await recoverStuckMessages();
    const row = await claimOne();
    if (!row) return { state: 'IDLE' };
    try {
      const result = await deliver(row);
      return { state: result.recorded ? 'SENT' : 'LEASE_CHANGED', id: row.id };
    } catch (error) {
      const networkCode = error.cause?.code || error.code;
      const definitelyOffline = ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED'].includes(networkCode);
      const ambiguous = error.ambiguous || (!definitelyOffline && error.retryable === undefined);
      const terminal = ambiguous || error.retryable === false || (!definitelyOffline && row.attempts >= maxAttempts);
      const delay = definitelyOffline ? 60000 : Math.min(3600000, pollMs * 2 ** Math.min(row.attempts, 10));
      const safeError = ambiguous ? 'Provider acceptance is uncertain; review delivery before retrying.'
        : definitelyOffline ? 'Network unavailable. Message remains queued.'
        : 'SMS delivery attempt was rejected by the provider.';
      await pool.query(
        `UPDATE sms_outbox SET status=$3,last_error=$4,next_attempt_at=NOW()+($5::int * INTERVAL '1 millisecond'),
         attempts=GREATEST(0,attempts-$6),provider_status=CASE WHEN $7 THEN 'UNKNOWN' ELSE provider_status END,
         claimed_at=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2 AND status='SENDING'`,
        [row.id, row.lease_token, terminal ? 'FAILED' : 'PENDING', safeError, delay, definitelyOffline ? 1 : 0, Boolean(ambiguous)]
      );
      return { state: terminal ? 'FAILED' : 'PENDING', id: row.id, ambiguous: Boolean(ambiguous) };
    }
  }
  return { claimOne, recoverStuckMessages, deliver, processOne, pollMs, configured: Boolean(apiKey) };
}

async function run({ pool = createPool(), env = process.env } = {}) {
  let stopping = false;
  let wake;
  const stop = () => { stopping = true; wake?.(); };
  try {
    const worker = createWorker({ pool, env });
    const { runMigrations } = require('./scripts/migrate');
    await runMigrations(pool);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
    console.log(worker.configured ? 'AttendiGo SMS worker started.' : 'SMS provider not configured; delivery queue is preserved.');
    while (!stopping) {
      try { await worker.processOne(); }
      catch (error) { console.error('SMS worker operation failed:', error.code || error.name); }
      if (!stopping) await new Promise(resolve => {
        const timer = setTimeout(resolve, worker.pollMs);
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
    await pool.end();
  }
}
if (require.main === module) run().catch(error => { console.error('SMS worker startup failed:', error.code || error.name); process.exitCode = 1; });
module.exports = { createWorker, run };
