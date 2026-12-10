# AttendiGo

AttendiGo is a school attendance and management application built with Node.js, Express, PostgreSQL, and a locally served browser interface. It supports school and class attendance, teacher assignments and leave coverage, learner records, parent/student access, school calendars, and official-template SF2 workbooks.

**Main-baseline draft: `0.10.0-rc.1`. Deployment is on hold.** This candidate was developed against default `main` at `8f7625f`, whose baseline has migrations 001–008. The separately maintained `fix/render-login-landing` and `feat/offline-lunch-qr-attendance` branches contain 105 and 106 migrations and different data models. **This package is not an upgrade for those branches.** See [Branch compatibility](docs/BRANCH-COMPATIBILITY.md), the [readiness assessment](docs/AUDIT-AND-READINESS.md), and [recorded evidence](docs/TESTING.md). The deployed branch has not been identified; physical hardware, Windows installation, prolonged operation, and school privacy procedures also remain deployment acceptance items.

## Operation without internet

Run the application and PostgreSQL on a school computer or local server. Authorized browsers on that school's network can sign in, manage records and schedules, record attendance, and generate reports without public internet. Application assets and runtime dependencies can be supplied in the release archive.

If a browser also loses contact with the school server, the prepared attendance desk can retain learner attendance in IndexedDB and synchronize later. The management portal persists a punch before attempting its network submission. A disconnected browser does not contain a second management database or an independent password authority. New sign-in, fresh gate identity/photo lookup, management writes, and report generation need the local server. Optional Semaphore SMS waits for internet connectivity.

See [Offline operations](docs/OFFLINE-OPERATIONS.md) for preparation, profile isolation, queue review, encrypted browser backup, and recovery.

## Install or upgrade

Use [Installation and upgrades](docs/INSTALLATION.md). The locally exercised environment is Linux x64 with Node.js 24 and PostgreSQL 17. A Node.js 22/24 CI matrix and PostgreSQL 16 service are included for repeat verification; an unexecuted CI configuration is not a passing platform test.

For a source checkout:

```sh
npm ci
```

Create a private `.env` from `.env.example`, set `DATABASE_URL`, and set `STORAGE_DIR` to a persistent private directory outside the application release. For a new empty installation:

```sh
npm run db:migrate
npm run school:create -- SCHOOL-CODE "School Name"
node create-account.js school SCHOOL-CODE SCHOOL_ADMIN
npm run diagnose
npm start
```

Replace the example code/name with the school's identity and follow the account command's prompts. A platform account is needed only for platform administration; it does not substitute for school-scoped access. Pair a dedicated attendance device with `node create-device-credential.js SCHOOL-CODE DEVICE-ID "Device name" "Entrance name"`. Keep generated device credentials private.

Serve school LAN browsers through trusted HTTPS. A local loopback URL is suitable for development on the same computer. The built-in HTTPS listener accepts `HTTPS_CERT_PATH`, `HTTPS_KEY_PATH`, and `HTTPS_PORT`; a trusted reverse proxy is another option. Configure the actual proxy hop count explicitly when applicable.

**Existing installations:** stop all writers, create and restore-test an encrypted backup, retain the current release, then apply the new release's migrations. Do not reset a database to upgrade. Historical migrations `001`–`008` are unchanged. [Database recovery](docs/DATABASE-RECOVERY.md) describes guarded migration, backup, restore, and rollback.

## Main workflows

| Workflow | Supported behavior |
| --- | --- |
| Learners | Registration, scoped editing, private photos, QR cards, active status, guardian details, searchable and paginated roster |
| Attendance | School/class time-in and time-out, teacher gate punches, gate photo confirmation, late arrival calculation, duplicate evidence and safe replay |
| Teaching | Subject/class-adviser designations, permanent assignments, leave and return, dated temporary substitutes, conflict checks |
| Calendar | Weekday defaults with administrator holiday, suspension, and makeup-day overrides |
| Reports | SF2 preview, explicit adviser absence confirmation, official/personal XLSX, revisioned submission, administrator collection |
| Accounts | School roles, student first-password change, approved parent relationships, revocable sessions and device credentials |
| Recovery | Encrypted database/files backup and separate-target restore; encrypted client attendance export/merge |
| Messaging | Optional persistent SMS outbox with leases, retry scheduling, and visible uncertain-delivery failures |

The existing SF2 template supports 21 male learners, 25 female learners, and 25 instructional dates per form. Larger cases are rejected explicitly. Current learner placement is not a versioned academic-year enrollment record; see the readiness assessment before changing years or transferring learners.

## Verification and packaging

```sh
npm run check
npm test
npm run test:browser
npm audit
npm run build
```

`npm test` requires `TEST_DATABASE_URL` pointing to a **disposable** PostgreSQL cluster with database-creation permission for complete integration coverage. Without it, database cases report skips. Recovery tests need matching `pg_dump`/`pg_restore` tools. Browser tests need Chromium. Full commands and measured results are in [Testing](docs/TESTING.md).

`npm run build` creates a versioned `.tar.gz` release, SHA-256 checksum, and manifest under `dist/`. It bundles production Node dependencies and local browser assets, excludes live credentials and school data, and records source hashes. Node.js, PostgreSQL, trusted certificates, and operating-system service configuration are prerequisites, not bundled installers.

`node scripts/verify-release.js /absolute/path/to/the-release.tar.gz` verifies an explicit archive against a disposable local test cluster and exercises its extracted application. Run it through the documented PostgreSQL test wrapper. Archive-specific results are recorded in [release-verification.json](docs/evidence/release-verification.json), outside the archive, and apply only to the recorded digest. [browser-performance.json](docs/evidence/browser-performance.json) describes the local visual inspection; the screenshot PNGs are intentionally excluded from the public repository and release archive.

## Documentation

- [Audit, resolved defects, removed code, and release acceptance](docs/AUDIT-AND-READINESS.md)
- [Architecture and frontend/backend consistency](docs/ARCHITECTURE-AND-CONTRACTS.md)
- [Offline operations and client recovery](docs/OFFLINE-OPERATIONS.md)
- [Security and privacy assessment](docs/SECURITY.md)
- [Database migrations, encrypted backup, and restoration](docs/DATABASE-RECOVERY.md)
- [Installation, safe upgrades, and removal](docs/INSTALLATION.md)
- [Executed tests, benchmark methodology, and evidence](docs/TESTING.md)
- [Release notes](CHANGELOG.md)

Older `V0.8.*`, role-baseline, and installation documents remain as historical references. Use the current guides above for this release. `install-server-route.ps1` is a historical source-patching helper, not this release's installation procedure.

## Optional hosted deployment

`render.yaml` remains available for optional hosting. It declares the web service, database, persistent private-file storage, and SMS worker. Review its resources and configuration in Render before applying it. A hosted-only server depends on internet access from school clients; use the local-server topology for uninterrupted school operation without internet. This audit did not deploy or change a hosted service.
