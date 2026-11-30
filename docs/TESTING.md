# AttendiGo verification and evidence

**Scope:** these results apply to the audited `main` baseline. They do not validate or upgrade the newer 105/106-migration branches. See [BRANCH-COMPATIBILITY.md](BRANCH-COMPATIBILITY.md) before deployment decisions.

This document distinguishes source checks, real PostgreSQL/API behavior, real-browser checks, performance measurements, and disruptive recovery experiments. A successful syntax check or a unit-only run does not establish production readiness.

## 1. Runtime coverage

The local verification environment recorded Node.js **24.22.3**, PostgreSQL **17.12**, and Linux x64. Node.js 22 and PostgreSQL 16 are intended compatibility-matrix targets; they were not executed locally in this session. CI configuration for additional combinations is a proposed verification path until an actual workflow run succeeds. Windows service installation, physical camera hardware, real SMS delivery, and actual electrical interruptions are separate deployment acceptance items.

Use the exact release source and dependency lockfile. For development/test dependencies:

```bash
npm ci
npm run check
```

`check` runs Node's syntax parser over application, browser, tool, and test JavaScript. It skips installed dependencies, generated output, and vendored code. This is a syntax gate, not an interaction or security test.

## 2. Top-level automated suite

```bash
npm test
```

The package runs `node --test --test-concurrency=1 "tests/*.test.js"`. This includes domain/security/unit checks and database/API test files. Native database cases require `TEST_DATABASE_URL`; without it, those cases explicitly report **skipped**. Review passed, failed, and skipped counts in the final output.

The captured final native-PostgreSQL run completed **190 tests: 190 passed, 0 failed, 0 skipped, 0 cancelled**, in 12,871.330690 ms of reported test time. Node's count includes parent tests and named subtests. The separate eight Chromium tests also passed: seven use fixture-controlled APIs, and one runs through the actual application into PostgreSQL. The earlier 61-test baseline passed, using the baseline source with the current dependency installation through its existing symlink; it was not a fresh installation of the historical lockfile. Exact commands, execution snapshots, durations, and any later pending checks are recorded in [evidence/verification-summary.json](evidence/verification-summary.json).

Tests include substantive checks for authorization and tenant boundaries, attendance idempotency and timing, database-backed administrative writes and reports, migration safety, encrypted recovery, SMS worker behavior, and the local attendance store. Some older tests inspect source contracts; they supplement behavioral tests and should not be mistaken for database execution.

### Preferred disposable PostgreSQL runner

The repository's `scripts/test-local-postgres.js` creates a new temporary cluster, initializes a dedicated `attendigo_test` database, applies the released migrations, and passes its local connection to the child command. It ignores an existing production `DATABASE_URL` when selecting the test database and disposes only its own temporary cluster afterward.

Install compatible PostgreSQL binaries, then set:

| Environment variable | Value |
| --- | --- |
| `ATTENDIGO_PG_BIN` | Absolute directory containing `initdb`, `postgres`, and `pg_ctl` |
| `PG_DUMP_BIN` | `pg_dump` executable path if it is not on `PATH` |
| `PG_RESTORE_BIN` | `pg_restore` executable path if it is not on `PATH` |

Run as an ordinary operating-system user permitted to initialize PostgreSQL, not as root:

```bash
node scripts/test-local-postgres.js npm test
```

An equivalent direct Node command, useful for a captured TAP transcript, is:

```bash
node scripts/test-local-postgres.js node --test --test-concurrency=1 --test-reporter=tap "tests/*.test.js"
```

On Windows, npm's executable is `npm.cmd`; the direct Node form avoids that executable-name difference, but the complete Windows runner/install path remains unverified. Prefer the supported native tooling for the destination system and record its actual result.

The database integration tests also create uniquely named temporary databases inside that isolated cluster, so their test role needs database-creation privileges. This privilege is for testing and is not a normal application-role requirement. Never point `TEST_DATABASE_URL` at a live school database.

## 3. Database and recovery regression coverage

The focused database suite is:

```bash
node scripts/test-local-postgres.js node --test tests/database-integration.test.js tests/database-recovery.test.js tests/migration-chain.test.js
```

With `pg_dump` and `pg_restore` configured, the locally executed focused suite finished with **20 passed, 0 failed, 0 skipped** after the `009` duplicate-reference index change. This is a focused result, not the count for the complete project suite.

Its exercised behaviors include:

- Two concurrent migration runners applying a release exactly once.
- Repeat startup without replaying completed migrations.
- A deliberately invalid migration rolling back its DDL and history entry.
- A clean retry preserving synthetic existing records.
- Rejection of checksum drift, unknown future versions, and history gaps.
- Historical baseline adoption actually applying later schema changes.
- Rejection of cross-school duplicate references and protection against attendance-history deletion.
- A native PostgreSQL dump/restore cycle with unchanged snapshot row counts, photo/report bytes, and migration history.
- Rejection of incorrect backup passphrases, modified/truncated encrypted files, and nonempty restore targets.
- Revocation of restored staff, student, and device credentials, verified through the real authentication middleware, while retaining their rows and recording the restore audit event.

The recovery test uses synthetic data and separate destination databases. It does not operate on a customer backup. See [DATABASE-RECOVERY.md](DATABASE-RECOVERY.md) for the operator procedure and consistency requirements.

## 4. Real-browser offline and UI checks

Install a Playwright-compatible Chromium browser before taking the test machine offline. A conventional connected preparation command is:

```bash
npx playwright install chromium
node scripts/test-local-postgres.js node --test --test-concurrency=1 "tests/browser/*.test.js"
```

`CHROMIUM_PATH` may point to an already installed compatible executable. The test fixture also supports `ATTENDIGO_CHROMIUM_RUNTIME` for the execution environment's packaged Chromium runtime; that is test infrastructure, not a production application requirement.

Set `ATTENDIGO_PG_BIN` as described above. A bare `npm run test:browser` uses the same browser test files, but the database-backed case reports a skip unless `TEST_DATABASE_URL` is available. Use the disposable runner for the complete browser suite.

Seven browser cases use the actual pages, service worker, Web Crypto, and IndexedDB with deterministic local HTTP fixtures. These make interrupted acknowledgments and connectivity changes reproducible. The eighth case uses actual sign-in, registration, calendar, and settings forms against `createApplication` and native PostgreSQL, with direct database and audit confirmation. Its captured run observed 49 actual API responses, expected authentication/validation errors, and no unexpected API or browser errors. This is scoped coverage of those workflows, not every browser role or form.

The combined browser run completed **8 passed, 0 failed, 0 skipped**, in 22,360.704419 ms. The real application workflow exposed a registration confirmation defect: resetting the form discarded the guardian mobile before rendering the invitation. The corrected form preserves the submitted values, and the final database and browser suites both ran after that correction. The original failure and a separate corrected replay-test wait race are preserved in the evidence.

Browser checks cover transactional IndexedDB behavior, queue survival across an offline page restart, reconnection, idempotent acknowledgment handling, school-profile isolation, legacy queue handling, encrypted browser-event backup/restore, supported portal interactions, and bounded roster rendering. Review the current test names and captured browser transcript for the exact executed set.

The tests do not prove physical camera focus, lighting tolerance, every mobile browser's storage policy, touchscreen hardware, printer behavior, or native kiosk configuration. Validate those once on the intended school terminals, using synthetic learners before operating with school data.

## 5. API performance benchmark

Run the benchmark separately from the ordinary suite:

```bash
node scripts/test-local-postgres.js node scripts/benchmark.js
```

The script restricts itself to a loopback `attendigo_test` database under `NODE_ENV=test`. It creates one uniquely identified synthetic school, then removes only that school's rows. It uses a separate HTTP application process running `createApplication({pool})`, real bearer authentication, and real PostgreSQL queries. Application-server and benchmark-client RSS are measured separately. PostgreSQL's own memory is excluded from those RSS measurements and is not measured by this benchmark.

The recorded dataset is 10,000 learners plus 100,000 historical school attendance events. Measurements include a 500-event synchronization batch, replay of that batch, repeated single-event replay, twenty concurrent duplicate attempts, and first/warmed roster and dashboard requests.

See [evidence/performance.json](evidence/performance.json) for environment details, sample counts, source hashes, provisional thresholds, measurements, correctness assertions, and cleanup timing. The final captured run passed its provisional targets:

| Measurement | Recorded result |
| --- | ---: |
| 500-event batch | 1006.003 ms |
| Single-event replay p95 | 4.853 ms |
| Twenty concurrent duplicate requests p95 | 88.289 ms |
| Roster first request / warmed p95 | 208.342 / 189.981 ms |
| Dashboard first request / warmed p95 | 220.076 / 220.602 ms |
| Peak HTTP application RSS | 167.465 MiB |

The first-request measurement does not clear PostgreSQL or operating-system disk caches; it must not be described as a physical cold-disk benchmark. The workload is finite and uses loopback networking. It does not establish whole-day soak stability, internet-hosted latency, or performance on a low-specification school computer.

An earlier harness combined the HTTP application and benchmark-client response decoding in one Node process and observed 268.473 MiB, above its 256 MiB threshold. That observation remains in the evidence. The final harness separates those processes without raising the application RSS target.

This workload also exposed a real millisecond-precision idempotency defect, now covered by regression tests and the successful batch replay. The high-volume fixture led to adding the missing index supporting attendance duplicate-reference checks.

## 6. Deliberate PostgreSQL crash-recovery experiment

Run this command **alone** inside its disposable wrapper:

```bash
node scripts/test-local-postgres.js node scripts/verify-crash-recovery.js
```

The script checks its direct wrapper parent, temporary-directory name and ownership, configured and actual live data directory, loopback database/user/port, postmaster identity, enabled durability settings, and absence of unrelated client connections before stopping anything.

It commits a synthetic learner and attendance event, opens a separate uncommitted transaction with an insert and update, immediately stops only that disposable PostgreSQL cluster, restarts it, and verifies:

- The committed learner/event and original values remain.
- The uncommitted learner/event and modification are absent.
- Migration names and checksums match the pre-shutdown ledger.
- Rechecking migrations applies nothing.
- PostgreSQL logs show automatic WAL recovery.

The captured [evidence/crash-recovery.json](evidence/crash-recovery.json) reports a successful run, an immediate-stop duration of 105.185 ms, and readiness 110.972 ms after restart began. These timings are observations of this local experiment, not recovery-time commitments for a deployed school.

This experiment does not simulate physical electrical failure, controller caches, corrupt disks, filesystem damage, or Windows service behavior.

## 7. Diagnostic validation

```bash
node scripts/test-local-postgres.js node scripts/diagnose.js
```

The fresh-cluster run passed all six diagnostic checks: configuration, database connection, ten migration checksums, private-storage access, the free-space threshold, and official-template presence. Additional disposable checks deliberately changed a recorded checksum, confirmed that diagnosis reported failure, restored the original checksum, and confirmed success again. Temporary storage probes were removed after both healthy and failure checks.

The diagnostic emits credential-free JSON and a process exit status suitable for an operator or supervisor. It verifies the local installation prerequisites it names; it does not certify HTTPS, hardware, every workflow, or SMS delivery.

## 8. Dependency and release checks

Before producing a candidate:

```bash
npm run check
npm audit --omit=dev --json
npm run build
```

The audit requires registry access and reports a point-in-time result. Preserve its actual output, including nonzero exit statuses and unresolved findings. A dependency advisory snapshot is not a substitute for authentication, permission, input-validation, or privacy testing.

The build script reruns syntax checks, copies its explicit source allowlist, installs the locked production dependencies into a staging directory, writes a release manifest with source hashes, and creates a `.tar.gz` archive plus SHA-256 digest. It excludes live `.env`, school storage, private credentials, and the working database. It does not run the complete test suite or provision operating-system services; those are separate gates.

For the separate extracted-archive smoke check, run:

```bash
node scripts/test-local-postgres.js node scripts/verify-release.js /absolute/path/attendigo-0.10.0-rc.1-main-baseline.tar.gz
```

The verifier exercises authentication, attendance replay, official SF2 export, diagnostics, and module resolution from the bundled dependencies. [release-verification.json](evidence/release-verification.json) records the completed checks and the exact archive SHA-256 they cover; a different archive requires a new verification run. Keep that generated attestation outside the archive. [browser-performance.json](evidence/browser-performance.json) describes the separate local visual inspection and retains historical capture paths and hashes. The screenshot PNGs are intentionally excluded from the public repository and release archive.

For an installation/upgrade check, extract that generated archive to a new directory and run it against a verified recovery copy of an existing test database and a separate private-storage path. Verify migration history, sign-in, representative role permissions, attendance persistence/replay, a photo, a report, and orderly restart. Record the exact archive digest and operating system. Preserve the original installation while testing. Do not describe an archive-generation success as a validated Windows installer or cross-platform upgrade.

## 9. Reading the evidence and release status

The `docs/evidence` directory contains raw outputs or structured measurements from executed checks. In particular:

| Evidence | Purpose |
| --- | --- |
| `verification-summary.json` | Exact executed counts, environment, source snapshots, artifact hashes, and explicit pending/unverified checks |
| `baseline-tests.tap` | Original 61-test source suite, with dependency provenance recorded in the summary |
| `automated-tests.tap` | Captured complete top-level suite output; inspect its final counts and failures/skips |
| `automated-tests-initial-failure.tap` | Preserved first consolidated attempt, including the subsequently corrected test-database teardown race |
| `browser-tests.tap` | Captured browser-suite output; inspect its actual completed tests |
| `browser-full-stack-initial.tap` | Preserved registration-invitation failure found through actual browser forms and PostgreSQL |
| `browser-replay-wait-initial.tap` | Preserved browser-test synchronization failure, corrected by waiting for the exact event's persisted state |
| `dependency-audit.json` | Registry advisory snapshot from the recorded audit |
| `performance.json` | API benchmark method, environment, thresholds, measurements, and correctness |
| `browser-performance.json` | Browser-specific measurements captured by the browser workflow |
| `crash-recovery.json` | Guarded PostgreSQL immediate-shutdown experiment and recovery assertions |
| `release-verification.json` | Attestation for the exact archive digest named in the file; other archives require separate verification |

Use the final release assessment alongside these files. A failed check, skipped required integration case, absent artifact, or unverified platform remains an explicit limitation. Files created by a proposed CI workflow are not evidence until that workflow actually runs. The existence of these scripts is not proof that every listed operating system, hardware integration, or customer database has passed them.

Release approval should identify the exact application revision/archive, supported deployment configuration, executed test results, verified recovery path, and remaining operational constraints. It should not claim absolute error-free operation.
