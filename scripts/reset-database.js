'use strict';
require('dotenv').config();
const { Pool } = require('pg');
const { runMigrations } = require('./migrate');
const { resolveMigrationPoolOptions } = require('./db-migrate');

async function main() {
  const options = await resolveMigrationPoolOptions();
  const databaseUrl = new URL(options.connectionString);
  const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, ''));
  if (!/(^|[_-])test($|[_-])/i.test(databaseName)) {
    throw new Error(`Refusing to reset database "${databaseName}". The database name must contain the word test.`);
  }
  if (process.env.ALLOW_TEST_DB_RESET !== 'YES' || process.env.CONFIRM_DATABASE_RESET !== databaseName) {
    throw new Error(
      `Reset blocked. For a disposable test database only, set ALLOW_TEST_DB_RESET=YES and CONFIRM_DATABASE_RESET=${databaseName} in the current PowerShell session.`
    );
  }

  const pool = new Pool(options);
  try {
    const client = await pool.connect();
    try {
      const actual = await client.query('SELECT current_database() AS database_name');
      if (actual.rows[0]?.database_name !== databaseName) throw new Error('Connected database does not match the explicitly confirmed test target. Reset refused.');
      await client.query('BEGIN');
      await client.query('DROP SCHEMA IF EXISTS public CASCADE');
      await client.query('CREATE SCHEMA public AUTHORIZATION CURRENT_USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    console.log(`Reset public schema in test database: ${databaseName}`);
    const result = await runMigrations(pool);
    console.log(`Fresh test database is ready. ${result.applied.length} migration(s) applied.`);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
