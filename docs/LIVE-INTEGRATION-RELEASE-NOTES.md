# AttendiGo integration review — 1 December 2026

## Delivery status

This source candidate targets `fix/render-login-landing` at `e4f67e52b5cfee0dba2c1e6b65370a8f9d690050`. It preserves the Classroom Toolkit and Focus Mode merged in PRs #384–386 and the live branch's current school workflows. The release package is marked **REVIEW_ONLY**. Its full Git commit, tree, base and archive SHA-256 identify the deliverable; the inherited package version remains `0.8.2`.

The older main-branch PR #383 and its `0.10.0-rc.1` package are historical work, not an installation or migration path for this application. This candidate adds no migration, edits no historical SQL and adds no npm dependency.

## Changes users and operators will notice

| Area | Result |
| --- | --- |
| Attendance retries | Exact retries return their original result. Changed payloads using the same event ID remain reviewable instead of silently borrowing an earlier receipt. |
| Duplicate scans | Natural duplicates retain a durable duplicate receipt and original event reference; they do not create another SMS or forwarding intent. |
| Offline synchronization | An acknowledgement must name the same queued event before it can remove or reject that capture. Lost, mismatched and rejected responses retain recoverable evidence. |
| Attendance chronology | New departures need an earlier accepted arrival in the same scope. Future-dated captures and contradictory confirmed absences require review. Existing exact historical receipts remain acknowledged. |
| Class and daily registers | Presence, absence, manual marks, classroom QR and finalization coordinate their transactions, including concurrent direct/cloud submissions. |
| Learner creation | Add Learner returns a conflict for an existing identifier. Updates continue through the separate existing edit/import workflows. |
| Classroom Focus Mode | Preserves upstream single-tool interaction and retained state, animation/listener cleanup, and the v504 offline shell with toolkit assets v3. |
| Large learner lists | The roster displays up to 100 rows per page, exact counts and continuous grouped numbering. Select this page uses the visible page and preserves explicit selection across pages. |
| Authentication and administration | Password/reset/session creation, account changes, guardian relationships, settings and provisioning avoid the verified partial-write and race conditions. |
| Reports and photos | Report revisions and durable files use consistent transactions; legacy fallback paths reject traversal and escaping symlinks; failed audits roll back mutations. |
| Operations | Application startup validates dependencies before listening, and shutdown drains work before closing its database pool. CLI utilities select the authoritative provider explicitly. |
| Recovery | Backup encryption publishes complete files atomically. The restore rehearsal requires an empty dedicated test database and preserves logical state for comparison. |

## Compatibility and retained behavior

All 105 source migrations remain byte-for-byte unchanged. The runner preserves two explicitly observed historical ledger entries and the existing migration 076 compatibility checksum while rejecting unknown or altered history before pending DDL. Missing historical SQL was not invented.

The encrypted native offline design, signed bounded leases, account isolation, role permissions and current private-cache boundaries remain in place. The upstream `attendigo-v504-classroom-focus` shell, Classroom Toolkit and Focus Mode are retained. No SARDO, Principal, enrollment, import, photo, guardian, staff leave/OB/DTR or official SF2 feature was removed.

Replaced implementation paths include eager unversioned SF2 DDL, blanket migration-ledger adoption, implicit learner overwrites, unsafe report fallback paths and insufficient queue acknowledgement comparisons. These are reliability corrections, not a general feature removal.

## Verification and limitations

The final complete Node suite after integrating PRs #384–386 recorded **1,670 passes, zero failures and five skips out of 1,675 tests** on local PostgreSQL 17.12. A separate guarded run executed the two skipped database cases unchanged; three Annex E PDF checks still require the missing official master. Earlier focused database/report tests passed on PostgreSQL 18.6; those historical results predate the later attendance chronology helper exports and do not certify the final snapshot on that major. Counts overlap and must not be summed as separate features.

On the final e4 source, the seven-role native offline browser drill, seven-group roster/queue browser check and both exact upstream classroom scripts passed once in Chromium. The 10,000-learner mocked roster rendered a bounded 100-row first page in 74.9 ms in that local sample. Hosted CI and WebKit remain pending for the exact published head.

The [consolidated evidence](evidence/live-integration/verification.json) records commands, hashes, detailed coverage, browser results and earlier failures. Its 825 selected source hashes match the tested local commit `95a1ca751e6cc4e37b8892aee45c15c23420e393` and remained unchanged during the final run and documentation finalization. Documentation/evidence are outside that code comparison. The pull request checks for the published commit are authoritative for hosted CI. Synthetic database and browser tests do not establish production-provider behavior, handset SMS delivery or physical scanner performance.

Prepared browsers support their documented bounded offline attendance capabilities. Unrestricted disconnected administration, a complete LAN installation, prolonged outage operation, representative physical devices and a protected production-backup restore remain unverified. Server backups exclude browser-only pending queues. Operators must preserve those queues during upgrades and recovery.

## Review and installation

Use the [integration audit](LIVE-INTEGRATION-AUDIT-2026-12-01.md) for findings, root causes, retained features, security boundaries and performance evidence. Follow the [installation and recovery guide](LIVE-INTEGRATION-RECOVERY.md) for isolated installation, migration compatibility, backup scope, restore validation, session revocation before promotion and safe update/rollback procedures.

Source publication does not merge this candidate or deploy it. Complete the documented managed-provider staging, recovery and physical-device gates before approving a production release.
