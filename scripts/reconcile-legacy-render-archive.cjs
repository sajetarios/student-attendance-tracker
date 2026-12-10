'use strict';

const assert = require('node:assert/strict');
const { downloadOfficialRootCa, inspectTarget } = require('./supabase-connection-preflight');
const { withReadOnlySnapshot } = require('./verify-legacy-render-archive.cjs');

const restoreUrl = 'postgres://postgres:attendigo_isolated_restore@127.0.0.1:5432/attendigo_legacy_restore_test';
const tables = [
  'schools', 'school_users', 'school_departments', 'school_years', 'school_sections', 'school_subjects',
  'students', 'student_accounts', 'student_enrollments', 'student_movements', 'student_guardians',
  'class_periods', 'teacher_period_assignments', 'class_adviser_assignments', 'attendance_events',
  'class_qr_sessions', 'class_qr_checkins', 'class_attendance_finalizations', 'class_attendance_finalization_events',
  'staff_attendance_events', 'staff_attendance_challenge_redemptions', 'staff_attendance_audit',
  'staff_official_business_requests', 'staff_leave_requests', 'sf2_submissions', 'sf9_parent_reports'
];
const identifier = value => '"' + value.replaceAll('"', '""') + '"';
const qualified = table => 'public.' + identifier(table);

async function describe(client) {
  const { rows } = await client.query(`
    SELECT c.relname AS table, array_agg(DISTINCT a.attname::text ORDER BY a.attname::text) AS columns,
      array_agg(DISTINCT a.attname::text ORDER BY a.attname::text) FILTER (WHERE EXISTS (
        SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p' AND a.attnum=ANY(k.conkey)
      )) AS keys,
      array_agg(DISTINCT a.attname::text ORDER BY a.attname::text) FILTER (WHERE EXISTS (
        SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='f' AND a.attnum=ANY(k.conkey)
      )) AS references
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY($1::text[])
    GROUP BY c.oid,c.relname`, [tables]);
  return new Map(rows.map(row => [row.table, row]));
}

function projection(alias, keys, references) {
  const field = column => `${alias}.${identifier(column)}::text`;
  return `jsonb_build_object(${keys.map(column => `'${column.replaceAll("'", "''")}', ${field(column)}`).join(', ')}) AS identity,
    jsonb_build_array(${references.map(field).join(', ')}) AS relationships`;
}

async function compareTable(source, target, table, from, to) {
  if (!from) return { table, status: 'absent_from_archive' };
  if (!from.keys || JSON.stringify(from.keys) !== JSON.stringify(to?.keys)) {
    const { rows: [{ count }] } = await source.query(`SELECT count(*)::int AS count FROM ${qualified(table)}`);
    return { table, legacyRows: count, status: to ? 'primary_key_unverified' : 'absent_from_supabase' };
  }
  const checks = from.references || [];
  const relationshipColumns = checks.filter(column => to.columns.includes(column));
  const where = from.keys.map(column => `t.${identifier(column)}=i.${identifier(column)}`).join(' AND ');
  const { rows } = await source.query(`SELECT ${projection('t', from.keys, relationshipColumns)} FROM ${qualified(table)} t`);
  let missingInSupabase = 0;
  let relationshipDifferences = 0;
  for (let index = 0; index < rows.length; index += 500) {
    const batch = rows.slice(index, index + 500);
    const found = await target.query(`SELECT ${projection('t', from.keys, relationshipColumns)}
      FROM jsonb_populate_recordset(NULL::${qualified(table)}, $1::jsonb) i
      JOIN ${qualified(table)} t ON ${where}`, [JSON.stringify(batch.map(row => row.identity))]);
    const relationships = new Map(found.rows.map(row => [JSON.stringify(row.identity), JSON.stringify(row.relationships)]));
    for (const row of batch) {
      const current = relationships.get(JSON.stringify(row.identity));
      if (current === undefined) missingInSupabase++;
      else if (current !== JSON.stringify(row.relationships)) relationshipDifferences++;
    }
  }
  return { table, legacyRows: rows.length, missingInSupabase, relationshipDifferences,
    unverifiedRelationshipColumns: checks.length - relationshipColumns.length };
}

async function reconcile(source, target) {
  const [from, to] = await Promise.all([describe(source), describe(target)]);
  const migrationSql = 'SELECT migration_name, checksum FROM public.schema_migrations';
  const [legacyMigrations, productionMigrations] = await Promise.all([source.query(migrationSql), target.query(migrationSql)]);
  const prod = new Map(productionMigrations.rows.map(row => [row.migration_name, row.checksum]));
  const migrations = { legacy: legacyMigrations.rowCount, supabase: productionMigrations.rowCount,
    legacyMissingInSupabase: legacyMigrations.rows.filter(row => !prod.has(row.migration_name)).length,
    checksumDifferences: legacyMigrations.rows.filter(row => prod.has(row.migration_name) && prod.get(row.migration_name) !== row.checksum).length };
  const results = [];
  for (const table of tables) results.push(await compareTable(source, target, table, from.get(table), to.get(table)));
  return { status: 'LEGACY_SUPABASE_RECONCILED_READ_ONLY', migrations, tables: results };
}

async function main() {
  const url = process.env.SUPABASE_DATABASE_URL;
  assert.equal(inspectTarget(url).status, 'configured');
  const target = new URL(url);
  target.search = '';
  target.hash = '';
  const ca = await downloadOfficialRootCa();
  const evidence = await withReadOnlySnapshot(restoreUrl, false, source =>
    withReadOnlySnapshot(target.href, { ca, rejectUnauthorized: true }, production => reconcile(source, production)));
  console.log(JSON.stringify(evidence));
}

if (require.main === module) main().catch(error => {
  const code = /^[A-Z0-9_]{2,32}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED';
  console.error('Read-only legacy reconciliation failed (' + code + '). No row data or credentials were logged.');
  process.exitCode = 1;
});

module.exports = { reconcile };
