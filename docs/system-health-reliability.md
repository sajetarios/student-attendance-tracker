# System Health & Reliability (initial consolidated candidate)
The existing offline authorization, signed QR, snapshot/asset readiness checks,
durable receipts, retry/idempotency and Chromium/WebKit test suites remain the
authoritative recovery and regression mechanisms. The new module does not
change attendance, school schedules, leave, OB, SF2, or authorization decisions.

## Evidence and limitations
- Server observations begin one minute after startup, then run every five minutes while the Render process is awake,
  with single-flight, database advisory locking, statement/lock timeouts and
  bounded failure backoff. A sleeping or completely unavailable Render service
  cannot report its own outage; external monitoring is separately necessary.
- The Supabase primary was confirmed from Render startup logs and the actual
  production schema. The old free Render PostgreSQL instance is not the primary.
- Existing encrypted backup/restore tooling is present. Actual provider backup
  frequency, retention, last successful production backup, restore evidence,
  RPO and RTO have not been verified. Never infer those from configuration.
- Server receipts and cloud outbox are observable; device-local queues are not.
  Readiness reports are aggregate connected reports, not individual device counts.
- Read-only recent-record invariant checks are deliberately not a full historical
  recalculation of DTR, scheduling policy, attendance or SF2 workbooks. Missing
  scans and ordinary absence are not automatically declared anomalies.
- The module is restricted by existing platform authentication and role guard.
  There is no school-facing UI, no new credentials or paid infrastructure.
- GitHub workflow conclusions are fetched for the exact Render commit from the
  public API with timeout and cache; no CI count or backup claim is invented.
- School-scoped integrity findings and platform-wide incident conditions are deduplicated. High-priority incidents notify only active platform administrators through the existing inbox, with one-hour cooldown. Acknowledgment/investigation is audited.
  Resolution follows a subsequent cleared observation; it does not imply an
  automated repair. No new automated mutation or service restart is authorized.
- Diagnostic readiness buckets expire after 30 days; per-incident history is
  bounded to the most recent 50 transitions. No attendance records are purged.
