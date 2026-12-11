# Attendigo production readiness and recovery runbook

Updated 2026-11-22. This runbook does not certify production readiness or replace a successful restore test against a protected off-site backup.

## 1. Production data authority

- Web application: Render service `srv-dbq25k6k1f9s73dd36i0`, production branch `fix/render-login-landing`.
- Configured production primary: `ATTENDIGO_PRIMARY_DATABASE=supabase`; never infer the active database solely from a stale `DATABASE_URL`.
- The approved production and staging Render web services require this explicit Supabase mode. Startup fails if either service resolves to the legacy PostgreSQL path. Local installations continue to use their configured PostgreSQL connection.
- The standalone migration command now selects and verifies the same primary target before opening a connection.
- Run `npm run db:migrate -- --check` with the approved staging bindings before applying migrations. This read-only check uses strict ledger validation and lists every unregistered filename, recorded checksum, and any current file with identical bytes. It exits nonzero on unverified history and reports pending required migrations on a valid chain. Byte matches are evidence for provenance review and require separate schema verification before any ledger exception is approved.
- The web runtime, standalone `npm run worker`, migration command and operator school/account/device commands use the same provider selection. The standalone SMS worker pauses during migration read-only mode and uses at most one database connection.
- The interactive `npm run account:reset-password` command uses the same database selector and shows the selected provider before asking for the account. In Supabase mode, missing or unexpected configuration stops the command before any password prompt.
- On the approved Render staging service (`srv-dbvkgbu1egvs73aiivi0`), set `ATTENDIGO_PRIMARY_DATABASE=supabase`, pin a separate project with `ATTENDIGO_STAGING_SUPABASE_PROJECT_REF`, and bind its session-pooler or direct connection as `SUPABASE_DATABASE_URL`. The staging Supabase selector rejects the production project. The production selector and production backup retain their existing production pin. Hosted authenticated acceptance checks the deployment SHA and the provider measured by the active pool.
- In the GitHub `attendigo-staging` environment, supply the staging-only `STAGING_SCHOOL_CODE` and `STAGING_ACCOUNTS_JSON` secrets. Use eight dedicated synthetic accounts covering the eight roles. The staging-branch workflow runs authenticated acceptance after the public worker and browser checks. It uses the checked-out staging SHA and refuses to enter credentials after a cross-origin redirect. Rerun the staging workflow for the identical commit after Render serves that release.
- The demo reset and flexible-schedule smoke commands require a separate PostgreSQL maintenance target and refuse Supabase mode. The production backup uses the shared hosted provider guard. The remaining source inventory includes explicitly targeted local installation and test reset utilities. Check scheduled invocations and active connection bindings in Render and GitHub before retiring the legacy database. Source review alone cannot establish which credentials the operator has configured for those jobs.
- Never point maintenance commands at an unknown database or use a production URL for test restore.
- Never overwrite source data, archived migration copies, attendance records, or school accounts as part of a restore drill.

### Privileged authenticator rollout and recovery

- Provision `ATTENDIGO_MFA_KEY_BASE64` as 32 random bytes encoded in standard base64 through the environment's credential store. Give staging and production different keys. Keep a recoverable protected copy separate from database archives.
- Set `ATTENDIGO_ENABLE_MFA_ENROLLMENT=true` when the operator is ready to enroll named privileged accounts. Existing accounts sign in under their current policy until enrollment. Disabling enrollment does not turn off an already enrolled factor. Maintain independent operator access and test recovery in staging before enabling production enrollment.
- Confirm that the operator saves the recovery codes before activating MFA. If the enrolled device is unavailable, use a saved recovery code and replace the factor from the new session. Replacement revokes all prior sessions and invalidates the old recovery codes. School Admin password recovery leaves the enrolled second factor in place.
- A database restore needs the corresponding authenticator key. Once anyone enrolls, a rollback build must preserve MFA enforcement or the operator must restrict affected privileged sign-ins. Test the rollback path before activating enrollment on production.

## 2. Independent encrypted backups

The production free database plan must **not** be assumed to include recoverable daily backups. Backup creation and retention require an independent protected off-site destination.

Required operator-managed secrets, supplied through a secure scheduler or secret store (never Git):
- `SUPABASE_DATABASE_URL` — approved production project connection string.
- `ATTENDIGO_PRIMARY_DATABASE=supabase`
- `ATTENDIGO_BACKUP_KEY_BASE64` — 32 random bytes base64-encoded. Store separately from the archived files; losing this key makes backups unreadable.
- `ATTENDIGO_BACKUP_SIGNED_PUT_URL` — newly generated HTTPS pre-signed PUT URL for a **private, independent** object store. This URL can expire and must be regenerated for each scheduled run.
- `ATTENDIGO_BACKUP_SIGNED_GET_URL` — an independently signed HTTPS read URL for the same private object. Automate rotation of both URLs with the storage provider before relying on the schedule.
- The GitHub workflow can use the existing `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, and `BACKUP_S3_SECRET_ACCESS_KEY` secrets, with the configured `BACKUP_S3_ENDPOINT` and `BACKUP_S3_REGION` for compatible services. It signs PUT and GET separately for a new object under the existing `daily/` prefix. The Actions run and attempt identify the object so a manual drill or retry preserves earlier recovery points.
- PostgreSQL client compatible with the source database major version.

Run from a secure, isolated backup worker, **not** the Render Free web process:

```sh
node scripts/verified-database-backup.js backup
```

The script verifies the PostgreSQL custom-format archive, encrypts it with AES-256-GCM, uploads only encrypted bytes, and destroys its temporary unencrypted archive. A successful upload is **not** proof of full recovery.

Recommended retention policy (subject to the school's privacy policy): at least seven daily protected snapshots and four weekly snapshots; alert on any missing or failed job. Check available storage and ongoing costs. Never put the encryption key in the same storage bucket as the encrypted backup.

**Automated scheduling & retention (`.github/workflows/production-encrypted-backup.yml`):**
- Runs daily at `03:00 Asia/Manila` once repository variable `ENABLE_SCHEDULED_PRODUCTION_BACKUP=true` and all four production backup secrets are present. GitHub schedules run from the repository default branch. Verify that it contains the same recovery workflow before relying on the schedule. The workflow also supports manual `workflow_dispatch`. The exact `ops/verify-production-recovery-20261212` branch has a single-purpose push trigger for this authorized release drill; ordinary application pushes cannot invoke it.
- Exports one read-only repeatable-read database snapshot for both the full custom dump and public-table record counts, then encrypts and uploads the dump. The independently signed download must match its SHA-256 digest. The restored public-table counts must match that same source snapshot, including empty tables; missing, additional or changed counts fail the drill. The temporary aggregate manifest contains no row values and is removed with the local encrypted files. The portable drill authenticates and decrypts the retrieved bytes, then restores the application's `public` schema into disposable PostgreSQL 17 with its required `pgcrypto` extension. Provider-managed schemas remain in the full encrypted archive. The drill validates durable SF2 checksums and sizes, runs aggregate-only academic subject reconciliation, and removes local encrypted files. Its reported duration covers stored-object readback through database validation. Recovery of Supabase-managed services requires a separate provider-level exercise.
- Sunday S3 runs preserve the existing weekly snapshot and independently verify its downloaded bytes. A read-only inventory reports coverage of the latest seven daily dates and four weekly periods without deleting archives or changing lifecycle policy. At least seven daily and four weekly protected recovery points, lifecycle enforcement, operator recovery access and separate key custody still require confirmation. Signed-URL storage cannot be inventoried through the limited object URLs.
- On the configured production service, the existing System Health console verifies the required steps using the GitHub Actions API. It uses the same optional server-only `ATTENDIGO_GITHUB_READ_TOKEN` as CI diagnostics. The platform inbox receives explicit failed-run and overdue-restore alerts. Evidence older than 36 hours opens or preserves an alert; unavailable evidence never clears an open alert, and the isolated drill duration is not a production RTO.
- The [daily workflow on `main`](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48148067101) successfully ran an actual scheduled backup and isolated restore. The [consolidation workflow](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48358943251) additionally verified independent readback and migration lineage for an actual production archive. The December 12 inspection found the default-branch schedule still running the earlier workflow. Synchronize only the two operational workflows, `scripts/check-production-health.js` and its regression test onto `main`; the backup workflow selects the production branch for its application scripts and migration ledger, while manual candidate drills select their exact SHA. Confirm the default branch and production revision used by the first new scheduled or manual run and confirm object retention (at least seven daily and four weekly snapshots), separate key custody, recoverable coverage, one-hour RPO and provider-level recovery with the operator.

## 3. Restore rehearsal

Use a disposable PostgreSQL database whose **name ends with** `_restore_test` and cannot connect back to production users. Provision it yourself and download the encrypted snapshot from your private backup store.

```sh
ATTENDIGO_RESTORE_TEST_DATABASE_URL=postgres://.../attendigo_restore_test \
  node scripts/verified-database-backup.js restore-test /private/backups/date.attbk
```

The command refuses restore to a database without the required test suffix and verifies the GCM authentication tag before running `pg_restore`.

After restoration, confirm: migration count, school/learner and staff totals, DTR audit references, official SF2 submission bytes and checksums, and representative SF1/SF2/Form 48 report results, **without exporting real student names to logs**. Record the restore test date, archive ID/hash, operator, completion status, and any discrepancies. Apply recoveries to production only through a separately approved incident-response procedure.

The repository CI runs a synthetic backup+restore against an isolated PostgreSQL 16/17 service and contains no production records.

### Legacy Render export before expiry

Render reports `student-tracker-db` on Free PostgreSQL 18.7 with expiry at 07:56:48 UTC on 11 December 2026. Run the existing archive command from an authorized backup host with PostgreSQL 18 client tools. Bind the Render external connection as `DATABASE_URL`, select `ATTENDIGO_PRIMARY_DATABASE=render`, and set `PGSSLROOTCERT` to a trusted CA bundle usable for the Render hostname. Supply a separate protected archive object, its signed PUT and GET URLs, and `ATTENDIGO_BACKUP_KEY_BASE64` through approved secret storage. Keep the archive scope and key custody distinct from the daily Supabase backup.

1. Run `node scripts/verified-database-backup.js backup <private-encrypted-archive>` and record the capture time and encrypted-object ID. Keep the object private.
2. Retrieve and verify the encrypted bytes using `node scripts/verified-database-backup.js readback <private-encrypted-archive> <independent-download>` with the scoped signed GET URL.
3. Bind an empty, isolated PostgreSQL 18 target in `ATTENDIGO_RESTORE_TEST_DATABASE_URL` and run `node scripts/verified-database-backup.js restore-test <independent-download>`. Use the full schema restore for Render. Keep credentials and real database records out of logs and chat.
4. Compare catalog objects, migration filenames and checksums, aggregate table counts, constraints and application integrity with the source and its archive scope. Record UTC timestamps, verified digest, safe totals and discrepancies. If source activity changes between snapshot and counts, record that timing before drawing a conclusion. Record elapsed retrieval and restore time independently of production service recovery.

## 4. SF2 document durability

From migration 072 onward, new official SF2 submissions store the complete XLSX as `sf2_submissions.file_bytes`, the size and a SHA-256 integrity checksum in the same transaction. New downloads re-check the checksum before returning a workbook. This no longer depends on Render's temporary filesystem.

Legacy file-path submissions, if any, remain readable only while their old local files exist. They require a separate evidence-based archival migration; do not delete them automatically. The database stores the workbook bytes, so watch database growth and migrate to private object storage with lifecycle/versioning as scale increases.

## 5. Live service, health checks and continuous monitoring

The application exposes `GET /health` and `GET /api/health`. These perform a read-only `SELECT 1` and return HTTP 503 when the database is unavailable.

- **Render health check configured (verified 2026-12-06):** `healthCheckPath: "/health"` is active on both Production (`srv-dbq25k6k1f9s73dd36i0`) and Staging (`srv-dbvkgbu1egvs73aiivi0`).
- **Schedule freshness:** The existing production reliability sampler also checks completed health-monitor workflow runs. A failed run or no completed scheduled run within three hours opens the existing platform incident and notification. A fresh manual run does not fill a missing scheduled interval. The console shows last scheduled and successful runs, evidence age, workflow link and responsible Platform operator. Unknown API evidence cannot resolve the incident. This sampler runs only while the application is awake; it does not replace an independent always-on monitor.
- **Continuous live monitoring (`.github/workflows/production-health-monitor.yml`):** Hourly and on-demand verification, with timestamped response-header timings, HTTP statuses and sanitized failed-request evidence, of `https://attendigo.tech/health`, `/api/offline/reachability` (`dbAvailable=true`, `offlineSigningConfigured=true`), HSTS/security headers, byte-for-byte worker parity with the checked production revision, and unauthenticated `401` boundaries. The monitor retries worker skew for up to seven observations at 30-second intervals and repeats the health and authorization checks. The optional Actions secret `ATTENDIGO_RENDER_READ_TOKEN` enables exact-commit rollout status. Persistent skew fails the check unless Render confirms that the exact deployment is still in progress. A pending rollout leaves the existing incident status open until worker parity is observed. GitHub schedules use the default branch workflow.

Render Free services may sleep, so timers in the app cannot guarantee continuous background work. Teacher-return checks catch up at startup; cloud forwarding also now checks pending outbox records immediately on startup. For guaranteed scheduled jobs and minimal gate-scan delays, use an always-on web plan or an independently scheduled worker; verify recurring subscription cost before changing a plan.

## 6. Security controls

- Staff and student attendance changes require server-side authentication and role authorization.
- Cookie-authenticated mutating API calls require same-origin evidence; device bearer-only clients are unaffected.
- CSP blocks embedded objects, unsafe base URLs, and framing. A Report-Only policy measures legacy script/style usage before enabling stricter script CSP.
- Password hashes use scrypt and sessions are revoked server-side. Browser JavaScript still receives a legacy bearer token in some flows; cookie-only migration and phishing-resistant MFA for privileged accounts are follow-up work.
- Supabase public application tables have RLS enabled, with no direct anonymous/authenticated SELECT grants observed at review. Re-check Data API grants after schema changes.

## 7. Controlled pilot checklist

Before declaring a school fully operational:
1. Test four real scans on an approved 7–4, 8–5, and separately authorized temporary schedule without changing the school's active policy for the test.
2. Compare each original server-time gate movement to the audited AM/PM DTR slot.
3. Verify missing scans are **not** declared absent without authorized review.
4. Test lunch departures/returns, approved OB including late returns, duplicates, disconnected devices, altered local clocks, and denied photo matches.
5. Validate Form 48's one-page A4 portrait printing on iPad and a desktop printer.
6. Generate, submit, collect, and download an official SF2 workbook; verify checksum and successful download after a new deployment.
7. Verify tenant isolation across two fictional schools, teacher/department rights, and restore from an off-site snapshot.

Do not use actual student personal data in automated CI, or conduct destructive record resets for a routine pilot.

## 8. Release gates and escalation

The hardening quality gate runs `npm test`, database migrations, gate/OB/DTR integration, and encrypted backup+restore. Do not deploy when the new gate is red. Use explicit versioned browser assets on every UI change; do not weaken semantic tests to hide real regressions.

Escalate: lost backup, wrong primary database, repeated 5xx/database authentication errors, unsigned/missing DTR evidence, lost SF2 document, cross-school access, or repeated cold-start disruption at school opening. Keep deployment and rollback SHAs recorded.

### December 12 candidate verification and limits

The production assurance workflow now runs on every `release/**` push, production pull request and production-branch push. Its **Production release gate** requires all 17 regression/capacity groups to succeed. Configure that aggregate check as a required production-branch status check with up-to-date branches, pull-request review, stale-review dismissal, resolved conversations, and blocked force pushes/deletion when repository administration access is available. A workflow gate alone is not a branch-protection rule. Preserve the existing Render `checksPass` trigger and verify both the production merge SHA and Render's live commit; do not create a second manual deployment.

Local Node 22/PostgreSQL 17 measurements used a four-connection application pool. Arrival trials had 64 requests in flight, not every learner connected at once:

| Scenario | p95 request time | Reconciliation |
|---|---:|---|
| 2,000 learners | 144.2 ms | 2,000 accepted responses matched to exact persisted identities |
| 6,000 learners | 108.6 ms | 6,000 accepted responses matched to exact persisted identities |
| 20,000 learners | 109.5 ms | 20,000 accepted responses matched to exact persisted identities |
| 100,000 learners | 108.3 ms | 100,000 accepted responses matched to exact persisted identities |
| Lunch, 1,000 fresh-connection scans, trial 1 | 449 ms | 1,000 events, redemptions and audits; no duplicates |
| Lunch, 1,000 fresh-connection scans, trial 2 | 393 ms | 1,000 events, redemptions and audits; no duplicates |
| Lunch, 1,000 fresh-connection scans, trial 3 | 454 ms | 1,000 events, redemptions and audits; no duplicates |
| 300 simultaneous reconnect requests | 392.6 ms overall | Exact gate observations/audits and QR/receipt reconciliation; no fabricated DTR punches |

The reconnect operation p95 values were snapshot 238.6 ms, reachability 311.3 ms, QR replay 360.1 ms and gate reconciliation 396.4 ms. No tested group exceeded the 500 ms budget. Lunch challenge issuance was measured separately and was not covered by the redemption budget. These isolated results do not measure school Wi-Fi, hosted database round trips, cold-start delay or physical device behavior. The 100,000-learner test process peaked at 529 MiB RSS, including its fixture/test workload; the current Render Free service has a 512 MiB memory limit. An always-on paid plan requires approval and a representative hosted capacity check before promising peak-school performance.

Release acceptance still requires the exact remote candidate's browser/database checks, an actual off-site readback and isolated restore drill, synchronization of default-branch operational workflows, live revision verification, and explicit reporting of unavailable physical iPhone/Android tests. Independent recovery-key access, lifecycle retention enforcement, provider-managed service restoration and full service RTO cannot be established by unit tests or an upload acknowledgement.
