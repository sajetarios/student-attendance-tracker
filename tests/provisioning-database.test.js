'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createAccount } = require('../create-account');
const { createDeviceCredential } = require('../create-device-credential');
const { verifyPassword, hashToken } = require('../auth-security');
const { runMigrations } = require('../scripts/migrate');
const { trackPoolShutdown } = require('./helpers/database-pool');

function failAudits(pool) {
  return {
    async connect() {
      const client = await pool.connect();
      return {
        query(sql, args) {
          if (/INSERT INTO audit_logs/i.test(sql)) throw Object.assign(new Error('Synthetic audit failure'), { code: 'XX000' });
          return client.query(sql, args);
        },
        release: error => client.release(error)
      };
    }
  };
}

test('CLI provisioning serializes bootstrap/device setup and preserves atomic audits', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for provisioning verification'
}, async t => {
  const database = `attendigo_provision_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const closeAdmin = trackPoolShutdown(admin);
  await admin.query(`CREATE DATABASE "${database}"`);
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = '/' + database;
  const pool = new Pool({ connectionString: url.toString(), max: 8 });
  const closePool = trackPoolShutdown(pool);
  t.after(async () => {
    try {
      await closePool();
      await admin.query(`DROP DATABASE "${database}"`);
    } finally { await closeAdmin(); }
  });
  await runMigrations(pool, { log() {} });
  const firstSchool = randomUUID();
  const otherSchool = randomUUID();
  await pool.query(`INSERT INTO schools(school_id,school_code,school_name) VALUES($1,'PROVISION-A','Synthetic school A'),($2,'PROVISION-B','Synthetic school B')`, [firstSchool, otherSchool]);
  const password = 'Synthetic setup password 2026';
  const platform = { pool, kind: 'platform', username: 'synthetic-platform', displayName: 'Synthetic operator', password };
  const device = { pool, schoolCode: 'PROVISION-A', deviceId: 'synthetic-gate-one', deviceName: 'Synthetic gate', entranceName: 'Entrance A' };

  await t.test('an audit failure cannot leave an unaudited bootstrap account', async () => {
    await assert.rejects(createAccount({ ...platform, pool: failAudits(pool) }), /Synthetic audit failure/);
    assert.equal((await pool.query('SELECT 1 FROM platform_users')).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM audit_logs')).rowCount, 0);
  });

  await t.test('parallel initial platform creation permits exactly one account', async () => {
    const results = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => createAccount({ ...platform, username: `synthetic-platform-${i}` })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    for (const result of results.filter(result => result.status === 'rejected')) assert.match(result.reason.message, /platform account already exists/);
    const accounts = await pool.query('SELECT * FROM platform_users');
    assert.equal(accounts.rowCount, 1);
    assert.notEqual(accounts.rows[0].password_hash, password);
    assert.equal(await verifyPassword(password, accounts.rows[0].password_hash), true);
    const audits = await pool.query("SELECT * FROM audit_logs WHERE action='CLI_ACCOUNT_CREATED'");
    assert.equal(audits.rowCount, 1);
    assert.equal(audits.rows[0].entity_id, accounts.rows[0].user_id);
    assert.deepEqual(audits.rows[0].details, { role: 'SUPER_ADMIN' });
  });

  await t.test('school accounts retain role/tenant constraints and valid teacher designations', async () => {
    const schoolAccount = { ...platform, kind: 'school', schoolCode: 'provision-a', role: 'TEACHER', username: 'SyntheticTeacher' };
    const created = await createAccount(schoolAccount);
    assert.equal(created.schoolId, firstSchool);
    const account = (await pool.query('SELECT * FROM school_users WHERE user_id=$1', [created.userId])).rows[0];
    assert.deepEqual(account.teacher_designations, ['SUBJECT_TEACHER']);
    assert.equal(account.role, 'TEACHER');
    await assert.rejects(createAccount({ ...schoolAccount, role: 'SUPER_ADMIN', username: 'wrong-role' }), /valid school role/);
    await assert.rejects(createAccount({ ...schoolAccount, username: 'syntheticteacher' }), error => error.code === '23505');
    await assert.rejects(createAccount({ ...schoolAccount, pool: failAudits(pool), username: 'rollback-teacher' }), /Synthetic audit failure/);
    assert.equal((await pool.query('SELECT 1 FROM school_users')).rowCount, 1);
  });

  await t.test('parallel device creation issues one active token with one audit', async () => {
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => createDeviceCredential(device)));
    const successes = results.filter(result => result.status === 'fulfilled');
    assert.equal(successes.length, 1);
    for (const result of results.filter(result => result.status === 'rejected')) assert.match(result.reason.message, /already has an active credential/);
    const credentials = await pool.query('SELECT * FROM device_api_credentials WHERE device_id=$1', [device.deviceId]);
    assert.equal(credentials.rowCount, 1);
    assert.equal(credentials.rows[0].token_hash, hashToken(successes[0].value.token));
    assert.notEqual(credentials.rows[0].token_hash, successes[0].value.token);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action='DEVICE_CREDENTIAL_CREATED' AND entity_id=$1", [device.deviceId])).rowCount, 1);
  });

  await t.test('two schools racing for one global device ID cannot take over its ownership', async () => {
    const deviceId = 'synthetic-contested-device';
    const results = await Promise.allSettled([
      createDeviceCredential({ ...device, deviceId }),
      createDeviceCredential({ ...device, deviceId, schoolCode: 'PROVISION-B', deviceName: 'Other school device' })
    ]);
    const winner = results.find(result => result.status === 'fulfilled').value;
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(results.find(result => result.status === 'rejected').reason.message, /another school/);
    const stored = (await pool.query('SELECT * FROM attendance_devices WHERE device_id=$1', [deviceId])).rows[0];
    assert.equal(stored.school_id, winner.schoolId);
    assert.equal((await pool.query('SELECT 1 FROM device_api_credentials WHERE device_id=$1', [deviceId])).rowCount, 1);
  });

  await t.test('failed creation and rotation roll back device changes, token hashes, and audit evidence', async () => {
    await assert.rejects(createDeviceCredential({ ...device, deviceId: 'synthetic-rollback-device', pool: failAudits(pool) }), /Synthetic audit failure/);
    assert.equal((await pool.query("SELECT 1 FROM attendance_devices WHERE device_id='synthetic-rollback-device'")).rowCount, 0);
    await pool.query('UPDATE device_api_credentials SET active=FALSE,revoked_at=NOW() WHERE device_id=$1', [device.deviceId]);
    await pool.query('UPDATE attendance_devices SET active=FALSE WHERE device_id=$1', [device.deviceId]);
    await assert.rejects(createDeviceCredential({ ...device, deviceName: 'Must roll back', pool: failAudits(pool) }), /Synthetic audit failure/);
    const unchanged = (await pool.query('SELECT device_name,active FROM attendance_devices WHERE device_id=$1', [device.deviceId])).rows[0];
    assert.deepEqual(unchanged, { device_name: device.deviceName, active: false });
    assert.equal((await pool.query('SELECT 1 FROM device_api_credentials WHERE device_id=$1', [device.deviceId])).rowCount, 1);
    const rotated = await createDeviceCredential({ ...device, deviceName: 'Rotated device' });
    const rows = (await pool.query('SELECT * FROM device_api_credentials WHERE device_id=$1 ORDER BY created_at', [device.deviceId])).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows.filter(row => row.active && !row.revoked_at).length, 1);
    assert.equal(rows[1].token_hash, hashToken(rotated.token));
  });
});
