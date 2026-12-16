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

## Maintenance observations in v647

The worker list shows enabled server tasks and their last outcomes on the reporting instance. A failed task or a missed run beyond three intervals (at least five minutes) requires attention. An alert for slow APIs requires two observed windows with at least ten requests, three slow responses and 20% over two seconds. The deployment check compares the mean response time and error proportion to the preceding revision's last twelve qualifying observations from the prior 24 hours. It needs two baseline samples. Two qualifying windows at double the previous latency and at least 500 ms, or at least three errors and an increase of five percentage points, raise a regression alert. Check traffic and logs before attributing a change to a deployment. No empty sample clears an alert.

PostgreSQL database size is measured in bytes. The first daily samples are retained for 30 days. After at least 48 hours, the net daily change projects 30 days ahead. This measures database size, not billed storage. Restore evidence older than 36 hours and missing verification steps trigger an evidence warning. A provider outage leaves evidence unavailable. Duplicate learner numbers and accepted attendance anomalies are reported as counts by school. Review them against the original records. The relay can reclaim an unsent claim older than 15 minutes, subject to configured cloud forwarding, retry deadlines and the school's review queue. It never changes an accepted source attendance record.
