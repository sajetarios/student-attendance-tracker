'use strict';
require('dotenv').config();
const { Pool } = require('pg');
const { resolveMigrationPoolOptions } = require('./scripts/db-migrate');
const { createOpaqueToken, hashToken, rollbackTransaction } = require('./auth-security');

async function createDeviceCredential({ pool, schoolCode, deviceId, deviceName, entranceName }) {
  if (![schoolCode, deviceId, deviceName, entranceName].every(v => typeof v === 'string' && v.trim())) {
    throw new Error('Usage: node create-device-credential.js SCHOOL-CODE DEVICE-ID DEVICE-NAME ENTRANCE-NAME');
  }
  [schoolCode, deviceId, deviceName, entranceName] = [schoolCode, deviceId, deviceName, entranceName].map(value => value.trim());
  if (schoolCode.length > 80 || [deviceId, deviceName, entranceName].some(value => value.length > 200)) {
    throw new Error('School codes are limited to 80 characters; device identifiers, names and entrances to 200.');
  }
  const token = createOpaqueToken();
  const tokenHash = hashToken(token);
  let client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The device ID is global. Serialize ownership/credential checks with creation
    // even when the device row does not exist yet.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`attendigo:device-credential:${deviceId}`]);
    const school = await client.query(
      'SELECT school_id,school_name FROM schools WHERE lower(school_code)=lower($1) AND active=TRUE FOR SHARE', [schoolCode]
    );
    if (!school.rowCount) throw new Error('Active school code not found.');
    const schoolId = school.rows[0].school_id;
    const existingDevice = await client.query('SELECT school_id FROM attendance_devices WHERE device_id=$1 FOR UPDATE', [deviceId]);
    if (existingDevice.rowCount && existingDevice.rows[0].school_id !== schoolId) {
      throw new Error('That device ID is already registered to another school. Choose a different device ID.');
    }
    const existingCredential = await client.query(
      `SELECT credential_id FROM device_api_credentials WHERE school_id=$1 AND device_id=$2 AND active=TRUE AND revoked_at IS NULL`, [schoolId, deviceId]
    );
    if (existingCredential.rowCount) throw new Error('This device already has an active credential. Revoke it before rotating credentials.');
    const device = await client.query(
      `INSERT INTO attendance_devices(device_id, device_name, entrance_name, active, school_id)
       VALUES($1,$2,$3,TRUE,$4)
       ON CONFLICT(device_id) DO UPDATE
         SET device_name=EXCLUDED.device_name, entrance_name=EXCLUDED.entrance_name,
             active=TRUE
         WHERE attendance_devices.school_id=EXCLUDED.school_id
       RETURNING device_id`,
      [deviceId, deviceName, entranceName, schoolId]
    );
    if (!device.rowCount) throw new Error('That device ID is already registered to another school. Choose a different device ID.');
    await client.query(
      `INSERT INTO device_api_credentials(school_id, device_id, device_name, token_hash)
       VALUES($1,$2,$3,$4)`,
      [schoolId, deviceId, deviceName, tokenHash]
    );
    await client.query(
      `INSERT INTO audit_logs(school_id, actor_type, action, entity_type, entity_id, details)
       VALUES($1,'SYSTEM','DEVICE_CREDENTIAL_CREATED','DEVICE',$2,$3::jsonb)`,
      [schoolId, deviceId, JSON.stringify({ deviceName, entranceName })]
    );
    await client.query('COMMIT');
    return { token, schoolId, schoolName: school.rows[0].school_name, deviceId };
  } catch (err) {
    client = await rollbackTransaction(client);
    throw err;
  } finally { client?.release(); }
}

async function main() {
  const [schoolCode, deviceId, deviceName, entranceName] = process.argv.slice(2);
  const pool = new Pool(await resolveMigrationPoolOptions());
  try {
  const result = await createDeviceCredential({ pool, schoolCode, deviceId, deviceName, entranceName });
  console.log('\nDevice credential created. Copy this token now; it will not be shown again.\n');
  console.log(`School: ${result.schoolName} (${schoolCode})`);
  console.log(`Device ID: ${result.deviceId}`);
  console.log(`Device token: ${result.token}`);
  console.log('\nStore the token securely in the gate device configuration. Do not share it.');
  } finally { await pool.end(); }
}

if (require.main === module) main().catch(err => {
  console.error('Device credential creation failed:', err.message);
  process.exitCode = 1;
});
module.exports = { createDeviceCredential };
