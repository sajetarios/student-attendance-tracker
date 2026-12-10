# Changelog

## 0.10.0-rc.1 — 2026-11-30

Release candidate based on `8f7625fc022f5a040cc1d595cd87fb7e33294142` (`0.9.0`). Verification uses synthetic school data. No production database has been migrated by this development work.

### Attendance and offline operation

- Persist browser attendance only after IndexedDB transaction completion; report aborted/quota writes accurately.
- Scope queues by server, school, identity, and role; preserve older and rejected queues for review.
- Use stable event IDs through lost responses, reloads, ordered bounded retries, and concurrent synchronization.
- Preserve legacy local databases and require explicit school assignment before synchronization.
- Add encrypted client attendance export and conflict-checked merge restoration.
- Serialize attendance ingestion and absence confirmation; validate timestamps, Manila dates, ordering, payloads, and actor scope.
- Preserve subsecond timestamps when comparing PostgreSQL events during exact replay.
- Keep private responses out of the static service-worker cache and essential browser assets local.

### Management and reports

- Add school instructional-calendar overrides and official school-ID/school-year settings.
- Apply calendar dates to SF2 while retaining original attendance evidence.
- Preserve pending/no-record states; reject legacy conflicts before official export.
- Make report submission, collection, absence changes, and audit records transactional.
- Avoid report/absence deadlocks with a one-connection pool; retain unique revisioned files and safe download scope.
- Validate teacher profile fields independently and serialize schedule conflict checks across concurrent administration.
- Check permanent teaching conflicts independently of temporary covers; require eligible substitutes.
- Paginate the learner roster at 100 rows, retain cross-page selection, load QR images on demand, and bound photo work.
- Add a working profile dialog and remove unsupported settings, roadmap, and SARDO controls.
- Standardize AttendiGo branding and correct malformed text/layout artifacts.
- Preserve submitted guardian details in the registration invitation after form reset, verified through a real browser/API/PostgreSQL workflow.

### Security and data integrity

- Correct student failed-login accounting and serialize credential checks with password reset/session creation.
- Revoke superseded student sessions and reject reuse of the initial student password.
- Make account, parent-link, administrative, and private-photo changes atomic with audit records.
- Verify database TLS certificates when TLS is requested; bound pool and authentication configuration.
- Forward asynchronous Express 4 failures to the controlled JSON error handler.
- Restrict proxy trust, bound rate-limiter memory, and sanitize sensitive errors.
- Replace learner registration upsert with insert-only duplicate rejection.
- Durably write private photos/report files; preserve committed files after ambiguous commit acknowledgement.
- Preserve migrations `001`–`008`; add `009` integrity/delivery safeguards and `010` calendar.
- Validate migration history under a session lock before DDL; repair historical test-schema adoption.
- Prevent cascading attendance-history deletion and index duplicate references for large histories.
- Add authenticated encrypted database/private-file backups and separate-destination restoration.
- Revoke restored sessions/device credentials so backups do not revive retired bearer access.
- Override ExcelJS's transitive UUID dependency with patched, compatible `11.1.1`, retaining real workbook tests.
- Stop automatic resends after expired/uncertain SMS sends, retaining failed/unknown delivery evidence for reconciliation.
- Close partially started HTTP/HTTPS listeners and worker/database resources on startup failure.
- Serialize initial-admin and device provisioning; audit account creation and prevent concurrent duplicate device credentials.

### Operations and evidence

- Add locked release packaging, source manifests, diagnostics, API load measurement, and guarded crash-recovery checks.
- Add real PostgreSQL/HTTP, fault-injection, encrypted backup/restore, and Chromium offline tests alongside the original regressions.
- Record actual results and provisional performance targets under `docs/evidence/`.
- Add a Node 22/24, PostgreSQL 16 CI matrix with explicit database tests, browser tests, dependency auditing, and gated artifact packaging.
- Document local-server operation, privacy responsibilities, upgrades, recovery, and remaining product/platform limits.

### Compatibility and deployment notes

- A prepared browser queue supplements the local server; it does not replace server authentication or the management database.
- Migrations reject incompatible or inconsistent history without silently deleting or rewriting it.
- Official reports require real school identification and a consecutive school-year value.
- Existing attendance and historical QR formats remain intact. No automatic conversion to academic-year enrollment history occurs.
- Optional messaging cannot guarantee exactly-once delivery across the provider boundary. Uncertain outcomes require review.
- See [Audit and readiness](docs/AUDIT-AND-READINESS.md). This version is not labeled an unconditional commercial production release.
