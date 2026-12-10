'use strict';

const tables = [
  'staff_missing_scan_requests', 'staff_missing_scan_policies',
  'parent_push_subscriptions', 'parent_push_deliveries',
  'staff_lunch_offline_grants', 'staff_lunch_offline_redemptions',
  'system_reliability_lunch_events', 'offline_sync_receipts',
  'quickplay_live_sessions', 'quickplay_live_responses', 'quickplay_saved_quizzes',
  'jhs_class_records', 'jhs_grading_rules', 'sf9_adviser_comments',
  'sf9_attendance_months', 'sf9_parent_reports', 'sf9_parent_receipts'
];

const indexes = [
  'staff_missing_scan_open_unique', 'staff_missing_scan_review_queue',
  'staff_missing_scan_staff_lookup', 'parent_push_owner_idx', 'parent_push_outbox_idx',
  'staff_lunch_offline_grants_lookup_idx', 'staff_lunch_offline_grants_dept_idx',
  'staff_lunch_offline_redemptions_day_idx', 'staff_lunch_offline_redemptions_received_idx',
  'system_reliability_lunch_events_bucket_idx', 'quickplay_live_active_class',
  'quickplay_live_teacher', 'quickplay_live_expiry', 'quickplay_live_response_round',
  'quickplay_quiz_scores', 'quickplay_saved_quizzes_owner'
];

// Check the existing schema before recognizing the reviewed historical entries.
// Only names of schema checks can appear in a failure report.
async function verifyStagingMigrationSchema(client) {
  const { rows } = await client.query(`
    WITH checks AS (
      SELECT 'private table ' || expected.name AS label,
             c.relkind = 'r' AND c.relrowsecurity AND NOT EXISTS (
               SELECT FROM pg_roles r
               WHERE r.rolname IN ('anon', 'authenticated')
                 AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             ) AS passed
      FROM unnest($1::text[]) AS expected(name)
      LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || expected.name)
      UNION ALL
      SELECT 'index ' || expected.name, i.indisvalid
      FROM unnest($2::text[]) AS expected(name)
      LEFT JOIN pg_index i ON i.indexrelid = to_regclass('public.' || expected.name)
      UNION ALL
      SELECT 'column ' || expected.table_name || '.' || expected.column_name, EXISTS (
        SELECT FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = expected.table_name
          AND c.column_name = expected.column_name AND c.data_type = expected.type
          AND (expected.nullable IS NULL OR c.is_nullable = expected.nullable)
      )
      FROM (VALUES
        ('school_users', 'department_id', 'uuid', 'YES'),
        ('quickplay_live_sessions', 'question_started_at', 'timestamp with time zone', NULL),
        ('quickplay_live_responses', 'team_index', 'smallint', NULL),
        ('quickplay_live_responses', 'awarded_points', 'smallint', NULL)
      ) AS expected(table_name, column_name, type, nullable)
      UNION ALL
      SELECT 'constraint ' || expected.name, EXISTS (
        SELECT FROM pg_constraint c
        WHERE c.conrelid = to_regclass('public.' || expected.table_name)
          AND c.conname = expected.name AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%' || expected.first_term || '%'
          AND pg_get_constraintdef(c.oid) LIKE '%' || expected.second_term || '%'
      )
      FROM (VALUES
        ('school_users', 'school_users_staff_department_required', 'PARENT', 'department_id IS NOT NULL'),
        ('quickplay_live_sessions', 'quickplay_live_sessions_kind_check', 'kind', 'quiz'),
        ('quickplay_live_responses', 'quickplay_live_responses_answer_check', 'correct', 'incorrect'),
        ('offline_sync_receipts', 'offline_sync_receipts_operation_type_check', 'LUNCH_OFFLINE_QR', 'JHS_ECR_ACTIVITY')
      ) AS expected(table_name, name, first_term, second_term)
      UNION ALL
      SELECT 'trigger ' || expected.name, EXISTS (
        SELECT FROM pg_trigger t
        JOIN pg_proc p ON p.oid = t.tgfoid
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE t.tgrelid = to_regclass('public.' || expected.table_name)
          AND t.tgname = expected.name AND t.tgenabled IN ('O', 'A')
          AND NOT t.tgisinternal AND n.nspname = 'public' AND p.proname = expected.function_name
      )
      FROM (VALUES
        ('class_attendance_finalization_events', 'parent_subject_finalize_notification', 'attendigo_parent_subject_finalized_notice'),
        ('user_notifications', 'queue_parent_subject_push', 'attendigo_queue_subject_push')
      ) AS expected(table_name, name, function_name)
    )
    SELECT label FROM checks WHERE passed IS DISTINCT FROM true ORDER BY label
  `, [tables, indexes]);
  if (rows.length) {
    throw new Error('Reviewed staging schema checks failed: ' + rows.map(row => row.label).join(', '));
  }
}

module.exports = { verifyStagingMigrationSchema };
