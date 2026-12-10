# Database upgrades, encrypted backups, and recovery

These commands operate on the configured local or hosted PostgreSQL database and the private `STORAGE_DIR`. They do not require a cloud backup service. Install the PostgreSQL client tools (`pg_dump` and `pg_restore`) on the server before it is taken offline. Use a client version compatible with the server; a dump client older than the database server can refuse the backup.

## Scope and consistency

The backup contains a PostgreSQL custom-format dump and every ordinary file beneath `STORAGE_DIR`, including learner photos, teacher photos, and archived SF2 workbooks. An authenticated manifest records the migration history, table row counts, original storage roots, and SHA-256 digest and byte length of every file.

The application and **all writers, including the SMS worker**, must be stopped for this combined database-and-files backup. Set `ATTENDIGO_MAINTENANCE=YES` only after doing so. This variable is an operator acknowledgment; it does not stop running services. PostgreSQL provides the internally consistent database dump, while stopping writers keeps database references aligned with files. The command rejects a file that changes while it is copied, changing table row counts, and a database reference to a missing photo or report. Those checks do not replace stopping writers.

The backup excludes application binaries, `.env`, database cluster roles, operating-system users, private TLS keys outside `STORAGE_DIR`, and browser-local attendance events that have not yet synchronized. Keep the application release and secure configuration records separately. Synchronize or export pending browser attendance before replacing an attendance terminal.

## Encryption and access

Set `ATTENDIGO_BACKUP_PASSPHRASE` in the command's process environment to a secret passphrase of at least 16 characters. Use a unique passphrase held in the school's controlled password store; do not place it in a command argument, source code, shared document, or the backup directory. It cannot be recovered from the backup.

The backup uses AES-256-GCM with a fresh nonce for each file and a key derived with scrypt from a fresh per-backup salt. The manifest and original filenames are encrypted. A wrong passphrase, changed ciphertext, truncated file, or mismatched digest stops restoration. Encrypted files and directories are created with restrictive permissions on POSIX systems. Apply equivalent service-account permissions on Windows and protect the database and live storage with the operating system's disk encryption and access controls.

A completed backup is a **directory** containing `backup.json`, `manifest.enc`, and numbered `.enc` files. Copy the complete directory. Never copy only the database `.enc` file. Backup creation writes to a unique partial directory and publishes the completed directory only after all files and the manifest are written; failed attempts are removed. Files are flushed before publication, and POSIX directory entries are flushed as well. Keep at least one verified copy on a separate device.

## Create a backup

1. Stop the application and SMS worker and ensure other administrative writers are stopped.
2. Keep `DATABASE_URL` and `STORAGE_DIR` set to the existing installation.
3. Set `ATTENDIGO_BACKUP_PASSPHRASE` securely and `ATTENDIGO_MAINTENANCE=YES` in the process environment.
4. Run:

   ```text
   node scripts/backup.js /secure-backups/attendigo-2026-11-30
   ```

   On Windows, supply an appropriate local or removable-drive path instead.

The output directory must not exist and must be outside `STORAGE_DIR`. The command never replaces an existing backup. If client tools are not on `PATH`, set `PG_DUMP_BIN` and `PG_RESTORE_BIN` to their installed executable paths. Restart services only after the command completes successfully.

The result confirms creation, not a completed restore drill. Perform the restoration procedure below using a separate destination before relying on the backup for an upgrade or recovery plan.

## Restore to a separate destination

The restore command never drops an existing database, never cleans an existing schema, and never overwrites a storage directory.

1. Keep the application and SMS worker stopped.
2. Create a new **empty** PostgreSQL database using the intended application database role.
3. Choose a new storage path that does not exist.
4. Set these environment variables:

   | Variable | Value |
   | --- | --- |
   | `RESTORE_DATABASE_URL` | Connection URL for the new empty database |
   | `CONFIRM_RESTORE_DATABASE` | Exact name of that connected destination database |
   | `RESTORE_STORAGE_DIR` | New directory for recovered private files |
   | `ATTENDIGO_BACKUP_PASSPHRASE` | The passphrase used to create this backup |
   | `ATTENDIGO_MAINTENANCE` | `YES`, after stopping all writers |

5. Run:

   ```text
   node scripts/restore.js /secure-backups/attendigo-2026-11-30
   ```

The command decrypts and authenticates every file into a restricted staging directory before touching the destination database. It confirms the actual database name and rejects any existing user tables, views, or sequences. `pg_restore` runs as one transaction with `--exit-on-error`, `--no-owner`, and `--no-acl`. A restoration error rolls back database writes; the newly created storage copy is removed when the database restore has not committed.

After restoration, the command compares table row counts and migration history, verifies stored file references, and normalizes historical SF2 paths to paths relative to the new SF2 directory. Original photos and report bytes are preserved. It then revokes every restored staff/parent/platform session, student session, and device credential, preserving their rows. This prevents the backup from reviving a credential revoked after the snapshot. A single `SYSTEM_RESTORE_SESSIONS_REVOKED` audit row records the revocation counts; that additional audit row is the intentional difference from the verified snapshot row counts. Users must sign in again and attendance devices must be paired with fresh credentials. Password hashes necessarily return to their snapshot state; reset affected passwords after recovery when compromise is suspected.

If a verification step fails **after** the database transaction committed, the new database and recovered storage remain available for diagnosis; the command reports failure and never deletes them as a cleanup shortcut. Keep that destination stopped until verification and credential revocation finish successfully.

Set the stopped application's `DATABASE_URL` and `STORAGE_DIR` to the verified destinations, run its migration check, and verify sign-in, a learner photo, and a stored SF2 download before reopening service. Keep the SMS worker stopped until delivery history has been reconciled: restoring an older snapshot can bring back notifications that were sent after that snapshot. The upstream messaging provider does not supply an application-wide exactly-once guarantee.

## Migration behavior

Historical migrations `001` through `008` are unchanged. Migration `009_integrity_and_delivery_recovery.sql`:

- Adds SMS claim timestamps, lease tokens, retry scheduling, and queue indexes.
- Backfills only missing learner QR tokens, preserving existing tokens.
- Rejects invalid existing attendance statuses and cross-school duplicate references without deleting or rewriting those attendance rows.
- Enforces same-school duplicate references and valid accepted/duplicate status relationships.
- Prevents learner or teacher deletion from cascading into attendance-history loss.
- Blocks deletion of schools that have attendance, confirmed absence, or archived SF2 history. Deactivate these schools instead.

Migration `010_school_calendar.sql` adds school date overrides for instructional days, holidays, and suspensions.

The runner holds a PostgreSQL session advisory lock throughout history validation and application, so simultaneous server starts cannot replay the same DDL. It checks the complete shipped migration set, all recorded checksums, unknown migration names, and noncontiguous history before applying pending migrations. Each migration and its ledger entry commit together. A failed migration rolls back its own changes; earlier committed migrations remain recorded and a corrected retry resumes from that point. Lock acquisition is bounded to 30 seconds, so a competing startup can fail safely while a longer migration is still running.

Do not edit an applied SQL file, remove ledger entries to bypass a checksum error, or run an older application against a newer schema. If a migration reports invalid existing data, preserve the error and backup, investigate the affected records in a recovery copy, and correct the source data through an approved, auditable process.

## Safe upgrade and rollback

1. Stop all application writers and create an encrypted backup.
2. Restore that backup into a separate database and storage path and verify the result.
3. Retain the previous application release and configuration.
4. Install the new release's locked dependencies, keeping the same existing database and storage configuration.
5. Run `npm run db:migrate`, then start the application and verify the health check and core workflows.
6. Resume the SMS worker after reviewing its pending delivery state.

An application downgrade is not a schema rollback. For rollback, restore the pre-upgrade backup into new destinations, run the previous application release against those destinations, and switch configuration only after validation. Records written after the backup need an explicit reconciliation plan; they are not recovered by that older snapshot.

`db:reset:test` is only for disposable test databases. It requires a separate `test` token in the database name, `ALLOW_TEST_DB_RESET=YES`, and an exact `CONFIRM_DATABASE_RESET`; it also compares the live connected database name before dropping its schema. Never use it for an upgrade.

`db:adopt-existing-test` is only for the documented historical pre-role test schema. It requires `ALLOW_TEST_DB_ADOPTION=YES` and an exact `CONFIRM_DATABASE_ADOPTION`. The historical baseline is fixed at migrations `001`–`004` and `006`; adoption executes `005` transactionally and then applies later migrations normally. It no longer marks newly released migrations as applied without executing them. Do not run adoption against an installation with an existing migration history.

## Database connection security

Use `PGSSLMODE=verify-full` for remote PostgreSQL. The application also treats `require`, `prefer`, and `verify-ca` as verified TLS, including URL `sslmode` settings. Provide `PGSSLROOTCERT` or a URL `sslrootcert` path when a private certification authority is used. A legacy server with an untrusted certificate requires the explicit `no-verify` setting; that setting encrypts traffic but does not authenticate the server and should be replaced with a valid trust chain. Local loopback or trusted local sockets can use `disable` when appropriate.

`PG_POOL_MAX` must be an integer from 1 to 100; its default is 10. Invalid configuration fails before attempting a connection. Database subprocesses receive credentials in their environment, not in the process argument list, and backup failures do not print raw PostgreSQL stderr or connection secrets.

## Automated evidence

The test files `tests/database-integration.test.js` and `tests/database-recovery.test.js` cover concurrent migrations, repeat startup, injected migration failure and transactional rollback, safe retry preserving sentinel records, incompatible history rejection, legacy adoption, tenant-safe duplicate references, attendance-history deletion protection, encryption authentication, and a real `pg_dump`/`pg_restore` roundtrip with preserved snapshot table counts, photo bytes, report bytes, and portable SF2 references. Previously valid staff, student, and device bearer tokens are rejected by the real authentication middleware after restoration, and credential rows remain intact. Wrong passphrases, damaged encrypted backups, and nonempty restore targets are rejected.

Run these against a disposable PostgreSQL cluster with `TEST_DATABASE_URL` and the PostgreSQL client tools available. Without `TEST_DATABASE_URL`, the native database integration cases explicitly report **skipped**. A source-only unit-test run is not evidence that PostgreSQL recovery passed. The local test runner initializes an isolated cluster when its documented PostgreSQL binaries are available; synthetic database names include a random suffix and cleanup drops only the databases created by the tests.

These tests verify logical recovery and the supported software paths. They do not simulate a physical drive failure, Windows filesystem behavior, every customer database, or a real electrical interruption. Validate the school's operating-system backup location, retained passphrase access, and storage device as part of installation acceptance.

## PostgreSQL references

- [pg_dump: consistent database export](https://www.postgresql.org/docs/17/app-pgdump.html)
- [pg_restore: transactional restoration and failure behavior](https://www.postgresql.org/docs/17/app-pgrestore.html)
- [SQL dump backup and restoration](https://www.postgresql.org/docs/17/backup-dump.html)
