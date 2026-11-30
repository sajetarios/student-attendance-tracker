'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createWorker } = require('../sms-worker');

test('unconfigured messaging preserves every pending delivery without consuming attempts', async () => {
  const worker = createWorker({ pool: { query() { throw new Error('Must not access queue without provider configuration.'); } }, env: {} });
  assert.deepEqual(await worker.processOne(), { state: 'NOT_CONFIGURED' });
  assert.equal(await worker.claimOne(), null);
});
test('SMS timing and retry configuration fail closed on invalid values', () => {
  assert.throws(() => createWorker({ pool: {}, env: { SMS_MAX_ATTEMPTS: 'NaN' } }), /SMS_MAX_ATTEMPTS/);
  assert.throws(() => createWorker({ pool: {}, env: { SMS_REQUEST_TIMEOUT_MS: '0' } }), /SMS_REQUEST_TIMEOUT_MS/);
});

test('SMS leases, retries, outages and provider-response privacy on PostgreSQL', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL required' }, async t => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const school = randomUUID();
  const student = `SMS-${randomUUID()}`;
  const ids = [];
  let day = 1;
  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)', [school, `S-${school}`, 'Synthetic Messaging School']);
  await pool.query(`INSERT INTO students(school_id,student_id,full_name,grade_level,section,parent_mobile) VALUES($1,$2,'Synthetic Learner','7','A','00000000000')`, [school, student]);
  t.after(async () => {
    await pool.query('DELETE FROM sms_outbox WHERE event_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM attendance_events WHERE school_id=$1', [school]);
    await pool.query('DELETE FROM schools WHERE school_id=$1', [school]);
    await pool.end();
  });
  async function enqueue() {
    const event = randomUUID(); ids.push(event);
    const date = `2026-10-${String(day++).padStart(2, '0')}`;
    await pool.query(`INSERT INTO attendance_events(event_id,school_id,student_id,device_id,attendance_scope,event_type,occurred_at_device,school_date) VALUES($1,$2,$3,'test-device','SCHOOL','TIME_IN',$4,$5)`, [event, school, student, `${date}T00:00:00Z`, date]);
    const result = await pool.query('INSERT INTO sms_outbox(event_id,recipient,message) VALUES($1,$2,$3) RETURNING id', [event, '00000000000', 'Synthetic test message']);
    return result.rows[0].id;
  }
  const env = { SEMAPHORE_API_KEY: 'fake-test-key', SMS_MAX_ATTEMPTS: '3', SMS_POLL_INTERVAL_MS: '1000' };
  await t.test('concurrent workers claim a queued message only once', async () => {
    await enqueue();
    const worker = createWorker({ pool, env });
    const claimed = (await Promise.all([worker.claimOne(), worker.claimOne(), worker.claimOne()])).filter(Boolean);
    assert.equal(claimed.length, 1);
    await pool.query("UPDATE sms_outbox SET status='SENT' WHERE id=$1", [claimed[0].id]);
  });
  await t.test('provider acceptance stores only safe delivery metadata', async () => {
    const id = await enqueue();
    const worker = createWorker({ pool, env, fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify([{ message_id: 'test-provider-id', status: 'Queued', recipient: 'private recipient', message: 'private body', apikey: 'private key' }]) }) });
    assert.equal((await worker.processOne()).state, 'SENT');
    const row = (await pool.query('SELECT * FROM sms_outbox WHERE id=$1', [id])).rows[0];
    assert.equal(row.attempts, 1);
    assert.equal(row.lease_token, null);
    assert.deepEqual(row.provider_response, { message_id: 'test-provider-id', status: 'Queued' });
  });
  await t.test('definite connectivity failure retains pending work and retry budget', async () => {
    const id = await enqueue();
    const worker = createWorker({ pool, env, fetchImpl: async () => { throw Object.assign(new Error('Private network info'), { cause: { code: 'ENETUNREACH' } }); } });
    assert.equal((await worker.processOne()).state, 'PENDING');
    const row = (await pool.query('SELECT * FROM sms_outbox WHERE id=$1', [id])).rows[0];
    assert.equal(row.attempts, 0);
    assert.equal(row.status, 'PENDING');
    assert(row.next_attempt_at > new Date());
    assert(!row.last_error.includes('Private'));
  });
  await t.test('uncertain provider acceptance stops automatic resends for review', async () => {
    const id = await enqueue();
    const worker = createWorker({ pool, env, fetchImpl: async () => { throw new DOMException('timeout with private URL', 'TimeoutError'); } });
    const result = await worker.processOne();
    assert.equal(result.ambiguous, true);
    const row = (await pool.query('SELECT * FROM sms_outbox WHERE id=$1', [id])).rows[0];
    assert.equal(row.status, 'FAILED'); assert.equal(row.provider_status, 'UNKNOWN');
  });
  await t.test('expired interrupted sends become reviewable unknown failures without automatic resend', async () => {
    const id = await enqueue();
    let sends = 0;
    const worker = createWorker({ pool, env, fetchImpl: async () => { sends++; throw new Error('Unexpected resend'); } });
    const row = await worker.claimOne(); assert.equal(row.id, id);
    await worker.recoverStuckMessages();
    assert.equal((await pool.query('SELECT status FROM sms_outbox WHERE id=$1', [id])).rows[0].status, 'SENDING');
    await pool.query("UPDATE sms_outbox SET claimed_at=NOW()-INTERVAL '5 minutes' WHERE id=$1", [id]);
    await worker.recoverStuckMessages();
    const recovered = (await pool.query('SELECT * FROM sms_outbox WHERE id=$1', [id])).rows[0];
    assert.equal(recovered.status, 'FAILED');
    assert.equal(recovered.provider_status, 'UNKNOWN');
    assert.equal(recovered.attempts, 1);
    assert.equal(recovered.lease_token, null);
    assert.equal(recovered.claimed_at, null);
    assert.equal(recovered.recipient, row.recipient);
    assert.equal(recovered.message, row.message);
    assert.equal(recovered.event_id, row.event_id);
    assert.match(recovered.last_error, /Review delivery before retrying/);
    assert.deepEqual(await worker.processOne(), { state: 'IDLE' });
    assert.equal(sends, 0);
  });
  await t.test('legacy unclaimed and exhausted interrupted sends retain their attempt evidence', async () => {
    const id = await enqueue();
    await pool.query("UPDATE sms_outbox SET status='SENDING',attempts=3,claimed_at=NULL,lease_token=NULL WHERE id=$1", [id]);
    const worker = createWorker({ pool, env });
    await worker.recoverStuckMessages();
    const row = (await pool.query('SELECT status,provider_status,attempts FROM sms_outbox WHERE id=$1', [id])).rows[0];
    assert.deepEqual(row, { status: 'FAILED', provider_status: 'UNKNOWN', attempts: 3 });
  });
});
