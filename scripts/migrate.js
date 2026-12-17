'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const LEGACY_LEDGER = require('./legacy-migration-ledger.json');
const STAGING_LEDGER = require('./staging-migration-ledger.json');
const { STAGING_RENDER_SERVICE } = require('./supabase-connection-preflight');
const { verifyStagingMigrationSchema } = require('./staging-migration-schema');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const REQUIRED_MIGRATIONS = [
  '001_core_multischool.sql',
  '002_authentication_foundation.sql',
  '003_teacher_management_and_devices.sql',
  '004_parent_management.sql',
  '005_roles_and_class_advisers.sql',
  '006_sf2_submission_workflow.sql',
  '007_student_portal_accounts.sql',
  '008_teacher_gate_attendance.sql',
  '009_advisory_attendance.sql',
  '010_school_year_enrollment_and_movements.sql',
  '011_special_programs.sql',
  '012_cloud_sync_settings.sql',
  '013_departments_and_classroom_assignment.sql',
  '014_student_sex_and_roster_management.sql',
  '015_student_archive_and_batch_management.sql',
  '016_school_subject_catalog.sql',
  '017_demo001_subject_department_correction.sql',
  '018_staff_account_security.sql',
  '019_demo001_grade8_spj_class_adviser.sql',
  '020_configurable_school_timetable.sql',
  '021_calendar_exception_schedule_selection.sql',
  '022_profiles_branding_and_cloud_sync.sql',
  '023_demo001_role_and_sf2_attendance.sql',
  '024_flexible_class_schedule_adjustments.sql',
  '025_school_admin_recovery_codes.sql',
  '026_durable_reviewed_profile_photos.sql',
  '027_platform_admin_profile_photos.sql',
  '028_schedule_qr_attendance.sql',
  '029_guardian_management.sql',
  '030_sms_notifications.sql',
  '031_student_portal_account_requests.sql',
  '032_reconcile_student_account_requests.sql',
  '033_durable_school_logos.sql',
  '034_manual_attendance_marks.sql',
  '035_manual_attendance_notes.sql',
  '036_manual_attendance_audit.sql',
  '037_platform_school_deletion_backups.sql',
  '038_planner_items.sql',
  '039_teacher_position.sql',
  '040_platform_plans.sql',
  '041_school_sections.sql',
  '042_schedule_activity_type.sql',
  '043_sardo_monitoring_followups.sql',
  '044_class_attendance_finalizations.sql',
  '045_manual_attendance_optimistic_lock.sql',
  '046_cloud_mixed_attendance_operations.sql',
  '047_special_program_approvals.sql',
  '048_special_program_request_batches.sql',
  '049_universal_request_notifications.sql',
  '050_student_attendance_pins.sql',
  '051_staff_smart_attendance_foundation.sql',
  '052_staff_lunch_presenter_assignments.sql',
  '053_multi_department_lunch_presenters.sql',
  '054_ob_notification_lifecycle.sql',
  '055_staff_form48_monthly_reviews.sql',
  '056_form48_signatory_positions.sql',
  '057_staff_form48_school_defaults_and_leaves.sql',
  '058_staff_form48_employee_schedules.sql',
  '059_automatic_record_identifiers.sql',
  '060_year_grade_student_ids.sql',
  '061_memorable_student_ids.sql',
  '062_mnchs_pilot_attendance_reset.sql',
  '063_platform_school_deletion_protected_audit.sql',
  '064_offline_gate_observation_review.sql',
  '065_school_section_identity_guard.sql',
  '066_school_shs_levels_and_curriculum.sql',
  '067_sf1_missing_family_profile.sql',
  '068_sf1_family_name_punctuation.sql',
  '069_sf1_family_dash_placeholders.sql',
  '070_verified_mnchs_sf1_name_order.sql',
  '071_structured_student_names.sql',
  '072_durable_sf2_submission_files.sql',
  '073_attendance_review_lookup_indexes.sql',
  '074_deped_leave_vsc_workflow.sql',
  '075_department_optional_for_leave_applicant.sql',
  '076_deped_sick_leave_credit_scheme.sql',
  '077_principal_leadership_role.sql',
  '078_principal_sdo_handoff.sql',
  '079_school_memoranda.sql',
  '080_missing_scan_department_logbook_review.sql',
  '081_school_memo_effective_period_and_dtr.sql',
  '082_link_suspension_calendar_and_date_changes.sql',
  '083_department_declined_leave_workflow.sql',
  '084_department_location_notifications.sql',
  '085_parent_subject_attendance_notifications.sql',
  '086_parent_department_optional.sql',
  '087_parent_web_push.sql',
  '088_missing_scan_notifications.sql',
  '089_retire_department_location_approval.sql',
  '090_staff_lunch_trusted_campuses.sql',
  '091_lunch_qr_review_notifications.sql',
  '092_school_document_branding.sql',
  '093_shortened_teaching_directive.sql',
  '094_optional_school_memo_attachments.sql',
  '095_principal_ob_notifications.sql',
  '096_shared_locator_slip_template.sql',
  '097_locator_template_requests.sql',
  '098_central_locator_template_versions.sql',
  '099_locator_recognition_hints.sql',
  '100_ob_completion_verification.sql',
  '101_staff_leave_sessions_and_revisions.sql',
  '102_offline_sync_receipts.sql',
  '103_system_integrity_rls_and_guards.sql',
  '104_student_qr_startup_backfill.sql',
  '105_system_reliability.sql',
  '106_classroom_live_activities.sql',
  '107_presenter_self_gps_verification.sql',
  '108_help_governance.sql',
  '109_platform_ai_configuration.sql',
  '110_quickplay_live_games.sql',
  '111_quickplay_quiz_battle.sql',
  '112_quickplay_saved_quizzes.sql',
  '113_ob_class_coverage_documentation.sql',
  '114_unified_class_coverage.sql',
  '115_class_coverage_offers.sql',
  '116_provisional_class_coverage.sql',
  '117_suspension_policy.sql',
  '118_jhs_class_records.sql',
  '119_sf9_comments_and_months.sql',
  '120_sf9_parent_review.sql',
  '121_jhs_rule_reference.sql',
  '122_comprehensive_refinement_offline_and_policy_guards.sql',
  '123_subject_classification_and_intervention_progress.sql',
  '124_production_function_search_paths.sql',
  '125_privileged_authenticator.sql',
  '126_batch_lunch_review_notifications.sql',
  '127_security_audit_privacy_and_function_hardening.sql',
  '128_resource_budgets.sql',
  '129_resource_usage.sql',
  '130_resource_module_usage.sql',
  '131_school_services.sql',
  '132_recognized_browser_sessions.sql',
  '133_student_authenticator.sql',
  '134_billing_document_numbers.sql'
];

function checksum(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function stripTransactionWrappers(sql) {
  return sql
    .replace(/^\s*BEGIN\s*;\s*$/im, '')
    .replace(/^\s*COMMIT\s*;\s*$/im, '')
    .trim();
}

const MIGRATION_ADVISORY_LOCK_KEY = 742081619;
const OPTIONAL_DEMO_MIGRATIONS = new Set([
  '017_demo001_subject_department_correction.sql',
  '019_demo001_grade8_spj_class_adviser.sql',
  '023_demo001_role_and_sf2_attendance.sql'
]);

async function readMigrationSet(directory = MIGRATIONS_DIR) {
  const files = (await fs.readdir(directory))
    .filter(name => /^\d{3}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  const missing = REQUIRED_MIGRATIONS.filter(name => !files.includes(name));
  if (missing.length) throw new Error(`Migration set is incomplete. Missing: ${missing.join(', ')}`);
  if (files.length !== REQUIRED_MIGRATIONS.length || REQUIRED_MIGRATIONS.some((name, index) => files[index] !== name)) {
    throw new Error(`Unexpected migration files/order. Expected: ${REQUIRED_MIGRATIONS.join(', ')}`);
  }
  return Promise.all(REQUIRED_MIGRATIONS.map(async name => {
    const raw = await fs.readFile(path.join(directory, name), 'utf8');
    return { name, raw, hash: checksum(raw) };
  }));
}

function compatibleChecksum(name, recorded, current) {
  if (recorded === current) return true;
  // Preserve only the explicitly established portable 076 equivalence. Never
  // rewrite deployed ledger checksums or accept any other historical revision.
  return name === '076_deped_sick_leave_credit_scheme.sql' &&
    recorded === 'ffca3411adce0027cff7fea91dcb0f66c2eeeb0d4770fa8991af57176193e969' &&
    current === '3d6749caa38b0208c690db01c7e061d2addd1d15b13c4632b3bd66afcdfbed9d';
}

async function withMigrationLock(pool, callback) {
  if (typeof pool.connect !== 'function') throw new TypeError('Migration execution requires a dedicated PostgreSQL connection.');
  const client = await pool.connect();
  let locked = false;
  let discard = false;
  try {
    await client.query("SET lock_timeout = '30s'");
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    locked = true;
    return await callback(client);
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      await client.query('RESET lock_timeout');
    } catch { discard = true; }
    // An interrupted transaction or failed unlock must never leak a locked
    // session into the pool. All migrations use this same connection.
    client.release(discard);
  }
}

function allowsStagingHistory(env = process.env) {
  return env.RENDER_SERVICE_ID === STAGING_RENDER_SERVICE && env.ATTENDIGO_PRIMARY_DATABASE === 'supabase';
}

async function verifyStudentHistory(client) {
  const {rows} = await client.query(`SELECT count(*)::int AS matched FROM information_schema.columns c
    WHERE c.table_schema='public' AND c.column_default IS NULL AND c.is_nullable='YES'
      AND (c.table_name,c.column_name,c.data_type) IN
        (('student_accounts','privileged_mfa','jsonb'),('student_sessions','mfa_version','uuid'))
      AND NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname IN ('anon','authenticated')
        AND has_table_privilege(r.oid,to_regclass('public.'||c.table_name),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))`);
  if (rows[0]?.matched !== 2) throw Error('Student authenticator staging preflight failed.');
}

function validateHistory(migrations, rows, { strictLedger = process.env.ATTENDIGO_STRICT_MIGRATION_LEDGER === 'true', logger = null, staging = allowsStagingHistory() } = {}) {
  const byName = new Map(migrations.map(m => [m.name, m]));
  const recorded = new Set();
  const stagingEntries = [];
  const studentHistory = STAGING_LEDGER.studentAuthenticator;
  for (const row of rows) {
    const migration = byName.get(row.migration_name);
    if (!migration) {
      // This earlier staging-only branch has its own student factor migration.
      // Keep that row intact. It cannot satisfy or skip the new migration.
      if (row.migration_name === studentHistory.name) {
        if (!staging || row.checksum !== studentHistory.checksum || !byName.has(studentHistory.revalidatedBy))
          throw Error('Unverified student authenticator migration history.');
        stagingEntries.push({name:studentHistory.name,currentMigration:studentHistory.prerequisite});
        continue;
      }
      const staged = staging && STAGING_LEDGER.entries.find(entry => entry.name === row.migration_name);
      if (staged) {
        if (row.checksum !== staged.checksum) throw new Error(`Checksum mismatch for reviewed staging entry ${staged.name}.`);
        stagingEntries.push(staged);
        continue;
      }
      const legacy = LEGACY_LEDGER.entries.find(entry => entry.migration_name === row.migration_name);
      if (!legacy) {
        if (strictLedger) {
          throw new Error(`Database contains unknown migration ${row.migration_name}. Use its matching release; automatic downgrade or lineage adoption is refused.`);
        }
        logger?.warn?.(`[Migrations] Preserving extra historical ledger entry: ${row.migration_name}`);
        continue;
      }
      if (row.checksum !== legacy.checksum) {
        if (strictLedger) {
          throw new Error(`Checksum mismatch for legacy ledger entry ${row.migration_name}. Automatic history changes are refused.`);
        }
        logger?.warn?.(`[Migrations] Preserving legacy ledger entry with environment-specific checksum: ${row.migration_name}`);
      }
      continue;
    }
    if (!compatibleChecksum(migration.name, row.checksum, migration.hash)) {
      throw new Error(`Checksum mismatch for ${migration.name}. Do not edit an applied migration; create a new migration instead.`);
    }
    recorded.add(migration.name);
  }
  for (const entry of stagingEntries) {
    if (!recorded.has(entry.currentMigration)) {
      throw new Error(`Reviewed staging entry ${entry.name} requires recorded migration ${entry.currentMigration}.`);
    }
  }
  let missingRequired = false;
  for (const migration of migrations) {
    if (OPTIONAL_DEMO_MIGRATIONS.has(migration.name)) continue;
    if (!recorded.has(migration.name)) missingRequired = true;
    else if (missingRequired && strictLedger) throw new Error('Migration history is not contiguous. Inspect a recovery copy; missing history is never automatically fabricated.');
  }
  return recorded;
}

// Inspect one consistent snapshot without adopting history, running migrations,
// or locking out the deployed application. Identical bytes are review evidence.
async function inspectMigrationHistory(pool) {
  const migrations = await readMigrationSet();
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [schema] } = await client.query(`SELECT
      to_regclass('public.schema_migrations') IS NOT NULL AS ledger,
      to_regclass('public.schools') IS NOT NULL AS schools`);
    const { rows } = schema.ledger
      ? await client.query('SELECT migration_name, checksum FROM public.schema_migrations ORDER BY migration_name')
      : { rows: [] };
    const names = new Set(migrations.map(migration => migration.name));
    const knownLegacy = new Set(LEGACY_LEDGER.entries.map(entry => entry.migration_name));
    if (allowsStagingHistory()) {
      for (const entry of STAGING_LEDGER.entries) knownLegacy.add(entry.name);
    }
    if (allowsStagingHistory()) knownLegacy.add(STAGING_LEDGER.studentAuthenticator.name);
    const unregistered = rows.filter(row => !names.has(row.migration_name) && !knownLegacy.has(row.migration_name))
      .map(row => ({
        name: row.migration_name,
        checksum: row.checksum,
        identicalFiles: migrations.filter(migration => migration.hash === row.checksum).map(migration => migration.name)
      }));
    let report;
    try {
      if (schema.schools && !rows.length) throw Error('Existing school schema has no migration history.');
      const recorded = validateHistory(migrations, rows, {strictLedger: true});
      if (allowsStagingHistory() && rows.some(row => STAGING_LEDGER.entries.some(entry => entry.name === row.migration_name))) {
        await verifyStagingMigrationSchema(client);
      }
      if (allowsStagingHistory() && rows.some(row=>row.migration_name===STAGING_LEDGER.studentAuthenticator.name)) await verifyStudentHistory(client);
      const pending = migrations.filter(migration => !recorded.has(migration.name) && !OPTIONAL_DEMO_MIGRATIONS.has(migration.name));
      report = {valid: true, pending: pending.map(migration => migration.name), unregistered};
    } catch (error) {
      report = {valid: false, reason: error.code ? 'Database catalog inspection failed.' : error.message, unregistered};
    }
    await client.query('COMMIT');
    return report;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally { client.release(discard); }
}

async function runMigrations(pool, logger = console, { directory = MIGRATIONS_DIR, strictLedger = process.env.ATTENDIGO_STRICT_MIGRATION_LEDGER === 'true' } = {}) {
  // Complete source and ledger validation before applying any pending changes.
  const migrations = await readMigrationSet(directory);
  return withMigrationLock(pool, async client => {
    const present = await client.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists");
    const history = present.rows[0].exists
      ? await client.query('SELECT migration_name,checksum FROM schema_migrations ORDER BY migration_name')
      : { rows: [] };
    const recorded = validateHistory(migrations, history.rows, { strictLedger, logger });
    if (allowsStagingHistory() && history.rows.some(row => STAGING_LEDGER.entries.some(entry => entry.name === row.migration_name))) {
      await verifyStagingMigrationSchema(client);
    }
    if (allowsStagingHistory() && history.rows.some(row=>row.migration_name===STAGING_LEDGER.studentAuthenticator.name)) await verifyStudentHistory(client);
    if (!history.rows.length) {
      const existingSchema = await client.query("SELECT to_regclass('public.schools') IS NOT NULL AS exists");
      if (existingSchema.rows[0].exists) throw new Error('Existing school schema has no migration history. Refusing automatic adoption; inspect a recovery copy and use a verified migration lineage.');
    }
    if (!present.rows[0].exists) await client.query(`CREATE TABLE schema_migrations (
      migration_name TEXT PRIMARY KEY, checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const applied = [];
    for (const migration of migrations) {
      const { name, hash, raw } = migration;
      if (recorded.has(name)) { logger.log?.(`Already applied: ${name}`); continue; }
      if (OPTIONAL_DEMO_MIGRATIONS.has(name)) {
        const demo = await client.query("SELECT 1 FROM schools WHERE school_code='DEMO001' AND active=TRUE LIMIT 1");
        if (!demo.rowCount) { logger.log?.(`Skipped optional demo-only migration: ${name} (DEMO001 is not present).`); continue; }
      }
      try {
        await client.query('BEGIN');
        await client.query(stripTransactionWrappers(raw));
        await client.query('INSERT INTO schema_migrations(migration_name, checksum) VALUES($1,$2)', [name, hash]);
        await client.query('COMMIT');
        applied.push(name);
        logger.log?.(`Applied: ${name}`);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        error.message = `Migration ${name} failed: ${error.message}`;
        throw error;
      }
    }
    return { applied, total: REQUIRED_MIGRATIONS.length };
  });
}

module.exports = {
  runMigrations, REQUIRED_MIGRATIONS, stripTransactionWrappers,
  readMigrationSet, withMigrationLock, validateHistory, compatibleChecksum,
  OPTIONAL_DEMO_MIGRATIONS, inspectMigrationHistory
};
