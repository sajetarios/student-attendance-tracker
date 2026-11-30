# Prepared pull request description

Published as [draft PR #383](https://github.com/sajetarios/student-attendance-tracker/pull/383) after explicit user authorization. The deployment/integration hold below remains in effect.

## Purpose and integration hold

This draft fixes attendance replay/concurrency defects, fragile offline persistence, migration and recovery hazards, authorization gaps, and official-report validation in the **default main baseline at 8f7625fc022f5a040cc1d595cd87fb7e33294142**.

**Do not merge or deploy this candidate over the newer branches or their databases.** The baseline has eight migrations; this candidate adds 009–010. The separately verified `fix/render-login-landing` and `feat/offline-lunch-qr-attendance` branches have 105 and 106 migrations, different 009/010 definitions, and additional enrollment, role, offline, photo, and report-storage behavior. The active deployed branch has not been identified. These results do not establish that the deployed application was audited. See [branch compatibility](BRANCH-COMPATIBILITY.md).

## Changes

- Save attendance only after IndexedDB transaction commit, preserve original event IDs across retries, isolate school/account queues, validate complete acknowledgements, and provide encrypted attendance-desk export/recovery.
- Serialize attendance writes and validate exact replay payloads so concurrent scans cannot create duplicate accepted records or duplicate notification jobs.
- Lock and checksum migrations, reject incompatible histories, preserve attendance history, and add authenticated encrypted database-and-files backup/restore with restored-session and device-token revocation.
- Harden school/role boundaries, private photo/report access, account/device provisioning, transactional audit writes, bounded authentication work, and database TLS validation.
- Validate official SF2 inputs, readiness, template capacity, dates and calendar exceptions; preserve archived reports and distinguish pending attendance from confirmed absence.
- Add bounded SMS worker leases and explicit handling of ambiguous delivery, operational diagnostics, a locally bundled release, and installation/recovery documentation.
- Remove verified nonfunctional controls and duplicate code, add working calendar/settings/profile behavior, paginate roster rendering, and correct the guardian invitation after registration.

Normal management can operate without public internet when the school application/database are reachable over the LAN. An isolated browser provides the documented cached attendance workflow; it is not a complete disconnected management system.

## Executed verification

Local environment: Node 24.22.3, PostgreSQL 17.12, Linux x64.

- **190 Node test results passed** (119 top-level and 71 nested), with zero failures or skips.
- **8 Chromium cases passed:** seven controlled API-fixture cases and one real browser → HTTP → PostgreSQL workflow with 49 API responses and persisted learner, guardian, calendar, and settings checks.
- **7 extracted-release checks / 47 HTTP requests passed**, including authentication, replay, official SF2 output, diagnostics, source checksums, and dependency resolution inside the bundle.
- Native encrypted backup/restore and tamper rejection passed. PostgreSQL immediate shutdown/WAL recovery preserved committed data and rolled back incomplete transactions; this is not a physical power-loss test.
- The synthetic 10,000-learner / 100,000-event API benchmark met all eight provisional regression targets: a 500-event batch took 1.006 seconds, and peak application-process RSS was 167.5 MiB.
- Captured dependency audit reports zero advisories. This is not a security certification.

Raw results, source hashes, prior failed attempts, corrections, and measurement limits are in [verification evidence](evidence/verification-summary.json). The final archive is identified by its exact digest in [release verification](evidence/release-verification.json). Visual QA captures were inspected locally and are excluded from the public branch and distribution.

## Remaining acceptance work

Identify and reconcile the deployed branch before integration. Actual school hardware/LAN HTTPS, physical cameras and printers, live SMS delivery, Windows/cross-platform installation, sustained daily operation, and physical power-loss behavior remain unverified. Hosted CI and the Node 22/PostgreSQL 16 matrix are separate from the completed local results.

No production database was accessed, no live SMS was sent, and no application was merged or deployed.

## Documentation

[Audit and readiness](AUDIT-AND-READINESS.md) · [Architecture and contracts](ARCHITECTURE-AND-CONTRACTS.md) · [Offline operations](OFFLINE-OPERATIONS.md) · [Security](SECURITY.md) · [Database recovery](DATABASE-RECOVERY.md) · [Installation](INSTALLATION.md) · [Testing](TESTING.md) · [Changelog](../CHANGELOG.md)

