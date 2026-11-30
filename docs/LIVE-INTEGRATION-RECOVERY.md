# Live integration review: installation, backup and recovery

## Review hold and source boundary

This document accompanies the review candidate based on `fix/render-login-landing` at `e4f67e52b5cfee0dba2c1e6b65370a8f9d690050`, including Classroom Toolkit and Focus Mode from PRs #384–386, the v504 service-worker shell and toolkit assets v3. It does not authorize deployment, migration of a live database, promotion of restored data, or a merge. The earlier candidate based on `main` with ten migrations is not an upgrade package for this application's 105-file migration chain.

The package version remains `0.8.2`; identify this candidate by its full source commit, source tree, resolved base commit and archive SHA-256. An unchanged marketing version does not identify an equivalent build. Real school hardware, supported operating systems, the hosted CI matrix, and a protected production-backup rehearsal remain release gates. Local synthetic verification is recorded in [the database report](evidence/live-integration/database-report.json) and [consolidated verification](evidence/live-integration/verification.json); the overall assessment belongs in the [integration audit](LIVE-INTEGRATION-AUDIT-2026-12-01.md).

## Select the authoritative database explicitly

The source selects one primary. It does not automatically fall back to another provider. Startup, the migration CLI and backup commands must use a deliberately consistent configuration.

| Setting | Selected database and behavior |
| --- | --- |
| `ATTENDIGO_PRIMARY_DATABASE=supabase` | Uses `SUPABASE_DATABASE_URL`. The current source accepts only its pinned approved project through the direct connection or supported session pooler on port 5432. It downloads and validates the official CA and verifies TLS. A missing or different target fails closed. |
| `ATTENDIGO_PRIMARY_DATABASE=render` | Uses `DATABASE_URL`. This is also the selector used for an independently provisioned local PostgreSQL review database. Set it explicitly; it is the code's default when the selector is absent. |
| Backup of a remote Render-selected database | Also requires a trusted `PGSSLROOTCERT`; the native client uses certificate verification. Local `127.0.0.1` and `localhost` backup fixtures disable database TLS only for that isolated loopback connection. |

Read-only inspection for this review established that the running application's primary is Supabase PostgreSQL **17.12**. The older Render PostgreSQL **18.6** source database is a separate historical database. Its incomplete ledger is not evidence that the current Supabase-backed application has pending migrations. Reconfirm the selected provider and target before a future operation; do not infer authority from an old `DATABASE_URL`, the database's display name, or an old screenshot.

The implementation is in [`scripts/attendigo-start.js`](../scripts/attendigo-start.js), [`scripts/db-migrate.js`](../scripts/db-migrate.js), [`scripts/supabase-connection-preflight.js`](../scripts/supabase-connection-preflight.js) and [`scripts/verified-database-backup.js`](../scripts/verified-database-backup.js). Keep actual connection strings, keys and signed upload URLs in the operator's secret store, outside source and logs. Never use `NODE_TLS_REJECT_UNAUTHORIZED=0` to bypass a failed connection.

## Migration history is preserved

This candidate adds no schema migration and changes no historical SQL file. The verified primary has all **105 current source filenames**, plus two historical entries, for **107 ledger rows**. A new synthetic database without the `DEMO001` school applies 102 migrations: the three explicitly optional demo corrections (`017`, `019`, `023`) remain unapplied until their own prerequisite exists.

The runner checks the entire ledger before pending DDL, owns its lock and transactions on one checked-out connection, and rejects unknown names, changed checksums and missing required migrations in the middle of an applied chain. The narrow historical exceptions are:

| Entry | Accepted historical checksum |
| --- | --- |
| `009_local_server_sync.sql` | `e55728f1e236849f4c47b2b87ebcfe7523e17151ae52c3c6847c7ec35ba3e8d0` |
| `011_sf2_schema.sql` | `f993ffdd1f3541a89912d1937389be655a086991278a8268c774d1cf9feb860d` |
| `076_deped_sick_leave_credit_scheme.sql` | Existing compatibility accepts `ffca3411adce0027cff7fea91dcb0f66c2eeeb0d4770fa8991af57176193e969` only against the current portable source checksum `3d6749caa38b0208c690db01c7e061d2addd1d15b13c4632b3bd66afcdfbed9d`. |

The first two pairs were observed during read-only primary inspection on **2026-12-01, Asia/Manila**, when the service ran `ff2f0462f200d516e241f18ba6cb0c0bc6c547dc`. The later upstream Classroom Toolkit and Focus Mode merges changed no migration. Their original SQL artifacts were unavailable in the repository and reachable history; their definitions were **not independently reconstructed or reviewed**. The exact-pair manifest preserves the already-running history. The runner never executes, synthesizes, deletes or rewrites those legacy entries. A different hash is rejected. See [`scripts/legacy-migration-ledger.json`](../scripts/legacy-migration-ledger.json).

An existing schema with an absent or empty ledger is not automatically adopted. `db:adopt-existing-test` and `db:reset:test` are explicit test-only tools; neither belongs in an installation, update or recovery sequence for existing school data. If an unknown migration appears, stop and reconcile the actual branch and ledger. Do not delete the row, edit its checksum, or copy the earlier ten-migration candidate over it.

## Build and inspect a source-only review package

From the intended committed integration revision, with Git and Node available:

```sh
node scripts/build-review-release.js \
  --source-ref HEAD \
  --base-ref origin/fix/render-login-landing \
  --output-dir /private/review-artifacts
```

The selected base must be an ancestor of the selected source. Resolve or pin the correct base before building if the target branch has moved. The builder reads Git objects directly, ignoring staged, modified and untracked files. It does not execute build hooks, install dependencies, fetch source, contact a database or publish anything. Commit reviewable source through the normal approval process before requesting the final artifact.

The output contains a `.tar.gz`, its `.sha256` sidecar, and a JSON attestation. Inside the archive:

- `REVIEW-RELEASE.json` records the explicit `REVIEW_ONLY` hold, source/base identifiers, package identity and inventory counts.
- `SOURCE-MANIFEST.json` records each included committed file's Git object, mode, byte count and SHA-256. The release metadata records this manifest's SHA-256.
- All required migrations, local public assets, the two SF2 templates, application source and the lockfile remain included.

Known credential paths, populated environment files, keys, runtime storage, backups, dependencies, logs, generated archives and evidence screenshots are excluded. Placeholder `.env.example` and `.env.local.example` files remain. The builder rejects symlinks and submodules rather than following them. A path-based exclusion policy does not replace source review for accidentally hard-coded secrets.

Archive order, ownership and timestamps are fixed by source metadata. Repeated builds with the same selected source, base reference and builder/runtime produce identical bytes; the fixture tests verify this. The builder refuses to overwrite any existing output. The SHA-256 detects a changed artifact; it is not an independent signature establishing who authorized that source.

## Isolated installation and school-server model

The archive is **source-only**. It contains no Node runtime, PostgreSQL server, installed npm dependencies, credentials, certificate keys, school data or operator backup. It is not a bundled disconnected installer. Installing lockfile dependencies requires an approved registry connection or an independently prepared, compatible dependency cache. Node 24 was exercised locally; Node 22 and 24 are the proposed CI matrix. The final complete database suite used PostgreSQL 17.12. An earlier PostgreSQL 18.6 focused compatibility/recovery run is retained as historical evidence; its selected source predates the later attendance chronology helper exports. The existing local Compose file still specifies PostgreSQL 16; this review does not certify that separate deployment path.

For a review installation:

1. Verify the `.sha256` sidecar with `sha256sum -c <archive>.sha256` in the artifact directory. Compare the attestation's full source/base identifiers with the approved review revision.
2. Extract into a new directory with `tar -xzf <archive>.tar.gz`. Keep the existing installation and its private configuration intact.
3. Have the database administrator provision a new, private PostgreSQL 17 database and a suitable role. Use synthetic data. Do not point a review installation at either production database.
4. Supply a private environment configuration selecting `ATTENDIGO_PRIMARY_DATABASE=render`, the new local `DATABASE_URL`, `SMS_DELIVERY_ENABLED=false`, and an empty `SEMAPHORE_API_KEY`. Leave production Supabase and cloud forwarding credentials unset. The example environment files are placeholders, not a complete installation configuration.
5. In the extracted application directory, run the following against that explicitly selected review database:

```sh
npm ci --omit=dev
npm run db:migrate
npm start
```

Startup also verifies/applies migrations. Default HTTP and optional native HTTPS ports are `3000` and `3443`; explicit `PORT` and `HTTPS_PORT` override them. An HTTP listener binds the configured application host, whose default is all interfaces, so configure the firewall and reverse proxy before permitting device access. Both native TLS files (`localhost+ip.pem` and `localhost+ip-key.pem`) must be present and form a valid pair if using the built-in HTTPS listener. A trusted HTTPS reverse proxy is another deployment arrangement; certificate provisioning is an operator responsibility. Do not put private keys in the source archive.

Check `/health` and `/api/health`, authentication, correct tenant access, scans, queue replay, reports and backup restoration using synthetic accounts. Health checks prove database reachability, not complete recovery or user authorization. Verify camera permissions, LAN DNS, trusted certificates, device clocks and printing on actual school devices before a pilot.

A local school server can serve the LAN while its own local PostgreSQL remains reachable. A server configured to use the remote Supabase primary still depends on that remote database. Existing signed browser capabilities, snapshots and queued events support bounded offline workflows; they do not create a full independent copy of the hosted database. Preserve pending device queues during an outage or upgrade. Do not clear browser storage or delete pending events to make synchronization appear successful.

## Encrypted database backups: format and scope

[`scripts/verified-database-backup.js`](../scripts/verified-database-backup.js) retains the existing **`ATTENDIGO-BACKUP-1`** format: header, a 12-byte random IV, AES-256-GCM ciphertext of a PostgreSQL custom-format dump, and the 16-byte authentication tag. `ATTENDIGO_BACKUP_KEY_BASE64` must decode to 32 random bytes. Store that key separately from encrypted archives and preserve it through recovery. Losing the key prevents decryption.

Native `pg_dump` and `pg_restore` must be available; `PG_DUMP_BIN` and `PG_RESTORE_BIN` can specify executable paths. Use clients compatible with the actual database major. The tested pairs are 17.12 and 18.6. The command checks the dump's archive listing, encrypts and publishes a complete file without overwriting an existing destination, and removes its temporary plaintext on exit. Offsite uploads stream encrypted bytes to an HTTPS signed PUT URL.

For the Supabase-selected primary, `ATTENDIGO_BACKUP_SIGNED_PUT_URL` is required for independent offsite storage, even if a local destination is also supplied. A local-only backup for a deliberately selected local/test database requires an explicit output path. No backup command in this review was run against production or a real offsite destination.

After the secret store has supplied the approved primary URL, key and fresh signed destination:

```sh
node scripts/verified-database-backup.js backup
```

For a synthetic local backup with the same key configured:

```sh
node scripts/verified-database-backup.js backup /private/backups/review.attbk
```

The database dump includes the database-backed photo originals/display images/thumbnails and durable SF2 workbook bytes, sizes and checksums. It does **not** include legacy filesystem photos/reports, browser IndexedDB queues, server configuration, private keys, database roles/passwords, object-store file contents or a complete managed-platform environment. Preserve required legacy files separately, outside the public web root, with a recorded inventory and checksums. Native database backups provide a database snapshot; to capture database plus changing external files at a defined application point, stop all application writers and workers while taking both parts.

Supabase's own backup and Storage services have separate scope: its documentation explicitly distinguishes database backups from Storage API object contents. Verify the applicable provider plan and retention directly; do not assume a paid backup or point-in-time service exists. See [Supabase database backup documentation](https://supabase.com/docs/guides/platform/backups).

## Restore verification preserves the snapshot

Provision a separate empty database with a name ending in `_restore_test`. Isolate it from real users and external messaging/sync services. Supply `ATTENDIGO_RESTORE_TEST_DATABASE_URL` and the matching backup key privately, then run:

```sh
node scripts/verified-database-backup.js restore-test /private/backups/review.attbk
```

The command authenticates the entire encrypted archive before publishing plaintext, verifies the actual connected database name, rejects existing public tables/views/sequences, and runs `pg_restore --single-transaction --exit-on-error --no-owner --no-acl`. Existing records are never intentionally overwritten. Use a newly provisioned target; the public-schema emptiness check is not a substitute for isolating the whole database.

`RESTORE_TEST_PASSED` means the guarded native restore command completed. Independently reconcile migration names/checksums/timestamps, school and account counts, attendance/manual-register/audit references, queue receipts, and representative document bytes and hashes. Test authentication isolation and representative reports without logging learner identities. Record the archive hash, source selection, test target, operator and results.

This command is a **validation drill**: it preserves restored logical state, including session and credential rows. It does not revoke sessions or promote the database. Local evidence proves a synthetic application-schema roundtrip and exact DB-backed photo/workbook bytes on native PostgreSQL. A full dump from managed Supabase may require its extensions, managed schemas and roles; that production restore has not been rehearsed by this review.

## Promotion and update require separate control

Before admitting users to a recovered database, an approved incident procedure must:

1. Keep application ingress and every web/background worker stopped or controlled. Disable SMS and cloud forwarding during validation; restored pending work can otherwise replay actions already performed after the snapshot.
2. Confirm the recovery point, preserved original database, matched legacy file inventory, current deployment source and the treatment of records created after the snapshot. Do not discard newer data silently.
3. Revoke restored `user_sessions` and `student_sessions` by setting `revoked_at`, and disable restored `device_api_credentials` by setting `active=false` and `revoked_at`. Preserve rows and audit the recovery action, for example `SYSTEM_RESTORE_SESSIONS_REVOKED`. Verify old staff, parent, platform, student and device credentials are denied before permitting new sign-in and device pairing.
4. Review password changes made after the snapshot: restored password hashes revert to snapshot state. Require credential resets and secret rotation where compromise is suspected. Preserve and reconcile pending offline evidence before replacing device keys or signing keys. Disconnected devices cannot observe server revocation immediately; cached offline capabilities may remain usable locally until their bounded expiry, and online synchronization still requires authoritative checks.
5. Recheck the selected primary, full ledger, tenant permissions, audits, critical reports, queue reconciliation and TLS. Permit a controlled authenticated pilot before re-enabling messaging/forwarding and general access.

For a source update, keep the old application directory and exact commit; take and verify protected backups first; coordinate maintenance and pending device queues; install into a separate directory; then verify the selected database and run `npm run db:migrate`. Do not run reset or adoption. `ATTENDIGO_MIGRATION_MODE=read_only` suppresses ordinary API mutations and autonomous workers, but startup still runs the migration runner; it is not a promise that startup performs no DDL. Stopping all writers is the clearest boundary for a coordinated recovery snapshot.

Code rollback means switching to a separately verified previous source/dependency build after checking that it understands the current schema and stored metadata. It does not mean deleting migration rows, executing reverse migrations or restoring an old database over newer attendance. Database rollback/recovery needs its own data-loss assessment and reconciliation. Keep the original database and backups until the recovery is accepted. Removing a review installation should remove only its application files after shutdown; retain any separately managed database, private storage and keys until their owner explicitly authorizes disposal.

## CI status and evidence limits

The added [`live-integration-hardening.yml`](../.github/workflows/live-integration-hardening.yml) targets PRs into `fix/render-login-landing` and pushes to `audit/attendigo-live-integration-*`. It proposes Node 22/24, a PostgreSQL 17 service, the complete Node suite without a database, focused real database checks, the receiver contract tests, syntax checks, and committed-source archive/manifest verification. Matching Docker PostgreSQL 17 clients share only synthetic `/tmp` backup paths and run as the host UID/GID. Runtime output paths are set through `GITHUB_ENV` after the runner starts. Artifacts contain the source review package and textual evidence; screenshots are excluded.

Final local verification on the reconciled e4 source recorded 1,670 passes, no failures and five skips in the complete 1,675-test run. The separately guarded 4/4 supplement covers two skipped database cases; three Annex E master-template cases remain unexecuted. The seven-role native offline browser drill, seven-group roster/queue check and both exact upstream classroom scripts passed in Chromium. The 825-path full-run source map remained unchanged during the run and at evidence finalization. See [verification.json](evidence/live-integration/verification.json) for the tested local commit/tree, exact source hashes and provenance.

Writing the workflow does not demonstrate a hosted CI or WebKit pass. Locally executed checks, their exact commands and source hashes belong to the evidence files. No CI job deploys or promotes this candidate. Complete the hosted matrix, actual production-backup rehearsal, real-device acceptance and explicit release approval before lifting the review hold.
