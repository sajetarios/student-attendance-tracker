# AttendiGo live-branch integration audit

**Review date:** 1 December 2026, Asia/Manila. Machine evidence uses UTC timestamps.

**Repository:** `sajetarios/student-attendance-tracker`
**Integration base:** `fix/render-login-landing` at `e4f67e52b5cfee0dba2c1e6b65370a8f9d690050`
**Review branch:** `audit/attendigo-live-integration-20261201`

## 1. Release decision and scope

This is an implemented integration candidate for the branch actually deployed by AttendiGo. It is suitable for source review and isolated validation. It is **not a declaration of commercial production readiness**, and publishing this branch does not merge or deploy it.

The earlier [draft PR #383](https://github.com/sajetarios/student-attendance-tracker/pull/383) targets the divergent `main` branch. Its `0.10.0-rc.1` package and migrations must not be installed over this application. This candidate preserves the live branch's 105 migrations, encrypted native offline architecture, enrollment model, staff DTR/leave/OB workflows, Principal role, working SARDO, photo verification and durable database files. The package's existing `0.8.2` version field is not a reliable ordering of these divergent branches; identify this candidate by its Git commit and source tree.

The work re-evaluates the earlier findings against the real target and implements remaining defects in the exercised workflows. It does not assert independent line-by-line verification of every third-party library or every historical workflow. Passing synthetic tests does not establish operational reliability on all school hardware.

The first deployment inspection observed `ff2f0462f200d516e241f18ba6cb0c0bc6c547dc`. During verification, [PR #384](https://github.com/sajetarios/student-attendance-tracker/pull/384) introduced Classroom Toolkit at `a12020d8d403f30da8a00dcbc32fda1fb8923939`, followed by the test-only request-settlement correction `f34ee55848e8c9d69ec097fc9e202a3aaa359453`. Those remain part of the source history. [PR #385](https://github.com/sajetarios/student-attendance-tracker/pull/385) and [PR #386](https://github.com/sajetarios/student-attendance-tracker/pull/386) then advanced the target to the final base `e4f67e52b5cfee0dba2c1e6b65370a8f9d690050`. The integration rebased cleanly onto that source and preserves interactive single-tool Focus Mode, retained tool state, animation/listener cleanup, the v504 service-worker shell and toolkit assets v3. No Classroom Toolkit feature was removed.

The complete Node/PostgreSQL suite, native seven-role offline browser drill, roster/queue browser checks and both upstream classroom scripts were repeated after the final reconciliation. Their tested local source commit is `95a1ca751e6cc4e37b8892aee45c15c23420e393`, tree `1c7f85ffbf2d4669288caffd66b6e12d53502a7a`. All 825 paths recorded for the full run remained unchanged during execution and still matched when this evidence was finalized. Documentation/evidence updates are outside that application-source comparison. The eventual published commit is identified separately by the pull request and release attestation.

All application writes during verification used disposable local databases and fictional fixtures. Live access was limited to service/deployment metadata, a readiness probe, provider log lines, migration names/checksums, and aggregate private-file reference counts. No production record was edited, no migration was run against a managed database, no real notification was sent, and no deployment setting was changed.

## 2. Verified deployment and database authority

The read-only [inspection evidence](evidence/live-integration/live-inspection.json) establishes the following mapping.

| Item | Observed value | Consequence |
| --- | --- | --- |
| Render workspace | Ariel's workspace | Confirmed by the user for read-only inspection |
| Production service | `attendigo`, `srv-dbq25k6k1f9s73dd36i0` | Integration targets this application's source |
| Live branch and commit | `fix/render-login-landing`, `ff2f0462f200d516e241f18ba6cb0c0bc6c547dc` | The default `main` branch is not the deployment base |
| Live deployment | `dep-dc6p1rcipgvc73dl13eg`, status `live` | Finished 30 November 2026 at 15:20:41 UTC |
| Application primary | Supabase `attendigo-production`, PostgreSQL 17.12 | Independently confirmed by application provider logs and database metadata |
| Primary migration ledger | 107 entries; all 105 current files represented | No current migration is pending |
| Connected Render database | PostgreSQL 18.6; older ledger through 071 | This is the legacy source, not production schema drift |
| `/health` | HTTP 200, database reachable | Readiness at inspection time; not a production load test |
| Deployment behavior | Automatic deployment follows checks on the production branch | Review publication uses a separate branch |
| Runtime configuration | Free web instance, no persistent disk, blank configured health-check path | Background scheduling and health-check configuration remain operational release considerations |

Two historical ledger-only entries, `009_local_server_sync.sql` and `011_sf2_schema.sql`, have no recoverable original SQL in the reachable repository history inspected. Their exact observed name/checksum pairs are frozen in [the compatibility manifest](../scripts/legacy-migration-ledger.json). The runner preserves those rows unchanged; it neither invents nor executes their missing SQL. Altered hashes and other unknown filenames fail preflight. The pre-existing alternate checksum for migration 076 remains explicitly supported. This is metadata compatibility, not a claim that unavailable historical SQL was reconstructed or audited.

Aggregate production queries found **zero referenced SF2 workbooks, student photos, or staff photos that depend exclusively on the inspected legacy file fallbacks**. This is narrower than an inventory of every filesystem/object-storage asset and is not proof of an independent offsite backup.

## 3. Implemented corrections

### Authentication, account administration and provisioning

School, student and platform logins now hold an account-row transaction lock through password verification, failure counters and session creation. Reset/login and concurrent password-change races are tested against PostgreSQL. Forced password changes create the replacement session before committing; a failed insertion rolls back the entire change. Account/profile updates, parent relationship changes and resets include their audits in the same transaction. Parent attendance reads recheck the approved relationship at data-read time.

Web and CLI platform bootstrap share the same advisory lock. Device ownership checks occur inside the creation transaction, preventing two schools from claiming one device ID concurrently. CLI school creation atomically creates the required default department. Provisioning and reset commands use the existing explicit primary selector, including approved Supabase target validation and verified TLS; an unavailable or invalid selected primary never falls back to the old database. Parsing and diagnostic output are bounded, and failed rollbacks dispose of the broken connection.

The existing student-account identifier fix, role restrictions, forced student-password controls, cookie account binding, signed offline leases and enrollment-aware profiles were preserved. They were not replaced with older implementations.

Add Learner now creates a new record only. Reusing an existing learner identifier returns a conflict with guidance to use the existing edit workflow; it cannot silently overwrite names, sex, enrollment or archived state. Creation and its audit commit together for both administrators and teachers. School start/grace settings and legacy staff gate captures also commit with their audits. Legacy gate capture uses the canonical staff gate lock and server clock, preserving its existing duplicate-conflict response.

### Attendance replay, concurrency and evidence consistency

Direct attendance ingestion validates event and period identifiers, real calendar dates and the relationship between occurrence time and the Manila school date before insertion. Exact historical receipts are checked before new capture-time policy is enforced. An invalid member is rejected without poisoning valid members of the same batch.

Client-timed captures more than five minutes ahead of the server are retained for clock review. A new time-out requires an earlier accepted time-in in the same learner/day/scope/period. If a departure reaches the server before its arrival has synchronized, it remains reviewable and can be retried after the arrival; no arrival is invented to make the sequence pass. The cloud receiver applies the same capture-time and chronology policy.

New captures store a server-owned fingerprint of their original normalized request and recording identity. Reusing an ID with a changed learner, period, scope, direction, timestamp, school date, metadata, device or actor is rejected for review. An exact retry returns its original accepted or duplicate outcome. Natural duplicates retain their own IDs and `duplicateOf` evidence. SMS and cloud forwarding intents commit with the accepted event and are not added again on replay.

Automatic gate requests retain their original fingerprint before the server chooses direction and time. A lost-response retry returns the already committed server-selected movement. Historical rows without a request fingerprint are compared using every retained capture and identity field. For historical automatic gate rows, the original server-generated direction/time are authoritative; the system cannot reconstruct fields that the old implementation never stored.

Batches take deterministic lock levels: sorted global event IDs, sorted class/date finalization barriers, school-gate history locks, then sorted learner/day evidence locks. This prevents reversed offline batches from acquiring the same resources in opposite orders. Class/advisory presence, manual marks, classroom QR, signed offline QR, cloud attendance and whole-day absence confirmation coordinate through the same learner/day contract. A confirmed absence blocks a new contradictory presence write for adviser review; an existing presence blocks a new whole-day absence. School-gate-only attendance is not incorrectly treated as classroom SF2 presence.

A real HTTP test exposed a timezone defect in date-lock normalization: node-postgres represents a SQL `DATE` as local midnight, so converting it through UTC could produce the previous date on a Manila host. Date keys now retain the database calendar date. Timestamp replay still compares epoch milliseconds, preserving subsecond precision.

Signed offline QR uses existing accepted attendance as a durable duplicate outcome instead of reporting a newly accepted capture when its insert did nothing. Finalized classes continue to acknowledge exact committed retries while refusing new captures. PIN check-in now propagates finalized-register and confirmed-absence denial consistently.

### Migration, reports, photos and recovery

The migration runner uses one checked-out connection for its advisory lock and migration work, allowing a pool of one to function. It validates the complete ledger before pending DDL, detects gaps and unexpected histories, preserves explicit compatibility exceptions, and invalidates a connection if session-lock cleanup fails. Legacy adoption executes subsequent migrations instead of marking them applied without running them. **No historical SQL file was edited and no new application DDL migration was introduced.**

SF2 no longer issues unversioned schema DDL while routes are registered. Report preparation uses the transaction connection, and revision allocation is serialized before its repeatable-read snapshot. Submission bytes, hashes, revision state, collection and audits retain the current durable database design. Absence writes/removals and audits are atomic. Legacy file fallback rejects traversal and escaping symlinks. Photo mutation routes handle checkout failures, audit rollback and failed-rollback disposal without exposing private database messages.

Encrypted backup format 1 remains compatible. A local backup now requires an explicit retained destination; a temporary archive cannot be silently reported as a retained backup. Authenticated encryption/decryption publishes completed files atomically without overwriting existing files or leaving partial plaintext after authentication failure. Restore rehearsal verifies the actual connected target name, requires an empty dedicated `*_restore_test` database, and restores in one transaction.

The rehearsal deliberately preserves the logical snapshot for comparison. Promotion of a restored environment requires a separate session/device-credential invalidation step before real users are admitted. Database-backed photos and workbooks are included; independent historical filesystem assets require separate preservation. [The recovery guide](LIVE-INTEGRATION-RECOVERY.md) describes these boundaries and installation/update procedures.

### Application startup and shutdown

The application can be imported without starting a listener, migration or worker. `createApplication()` exposes the real Express app for HTTP tests; the CLI entry point explicitly starts it. Express 4 rejected promises, including database checkout failures, reach a bounded error handler. Invalid JSON and excessive bodies retain appropriate error responses.

TLS configuration is validated before listeners and workers start. A failed listener or worker startup closes partial resources. Shutdown stops producers, drains HTTP requests, waits for in-flight maintenance/cloud/push work and then ends the owned pool. Maintenance mode serves its protected surface without starting mutation workers. The standalone SMS worker uses the same explicit, verified primary selection and drains work on exit.

### Frontend and offline acknowledgement

Learner rosters render at most 100 rows per page, with exact visible/filtered/total counts. Selection applies to the visible page, persists across pages within the same filter and retains existing role/section restrictions. Grouped numbering remains continuous. Existing lazy QR and bounded photo behavior is preserved.

The encrypted queue requires a response's event ID to match the queued capture before accepting either a success or a rejection. A mismatched acknowledgement cannot delete or reclassify a different event. The existing signed authorization, Web Locks, encrypted snapshots, account revalidation and private-data cache boundaries remain intact. The changed portal and queue scripts already use the service worker's network-first, no-store refresh path. The upstream `attendigo-v504-classroom-focus` shell is preserved without downgrading or migrating private offline stores.

## 4. Reconciliation with the earlier 34 findings

The old findings describe `main`; they are not automatically defects in this branch. This mapping prevents old migrations, incomplete features or obsolete UI removals from overwriting newer functionality.

| Earlier finding | Disposition on the actual target |
| --- | --- |
| A01: student lockout identifier | Already corrected; retained and covered by security regression tests |
| A02–A03: reset/login and password/session atomicity | Remaining races corrected; current password policy and roles retained |
| A04–A05: IndexedDB durability and account isolation | Current encrypted architecture already addresses these; queue acknowledgement matching strengthened |
| A06–A07: exact replay, concurrency and timestamp precision | Integrated into current direct/cloud paths with server-timed AUTO compatibility |
| A08: absence/presence race | Shared lock and explicit conflict handling across current writers |
| A09: registration overwrites an existing learner | Add Learner is made insert-only; existing edit and import workflows remain separate |
| A10: writes without atomic audit | Corrected in exercised account, parent, registration/settings, legacy gate, photo and SF2 paths; no blanket claim about every historical route |
| A11: private file durability | Current database-backed storage retained; remaining legacy path and transaction failure handling hardened |
| A12–A13: async handling and startup DDL | Importable guarded application; SF2 eager DDL removed |
| A14–A15: migration history/adoption | Complete preflight, one-client runner, exact legacy manifest and actual subsequent execution |
| A16: deletion/history protection | Current archive/deactivation and protected school-deletion snapshot design preserved; incompatible old-baseline constraints were not imported |
| A17–A18: recovery and credential revival | Native encrypted restore verified; validation preserves state and explicitly requires credential invalidation before promotion |
| A19: report pool deadlock | Single-client preparation/submission and pool-size-one tests |
| A20: ambiguous SMS delivery | Existing unknown-delivery review behavior retained; no automatic resend of uncertain outcomes |
| A21: partial startup | TLS validation and managed listener/worker cleanup |
| A22: settings SQL/audit | Old typed-parameter error is not copied; current settings write and audit made atomic |
| A23–A24: SF2 identity/calendar/revision | Newer official template/calendar logic retained; concurrent revision and durable-file tests |
| A25–A27: schedules and staff validation | Current administrative locks, leave/cover workflows and validation retained; old route replacements not applied |
| A28: initial admin/device provisioning | Shared web/CLI bootstrap lock and transactional ownership checks |
| A29: provider outages and metadata | Current conservative delivery behavior retained; provider delivery remains externally unverified |
| A30: transport/configuration | Verified primary selection extended to operational CLIs and SMS worker; explicit server provider validation |
| A31: large-history index | No old-baseline index migration imported without a current query-plan justification; old 100,000-event benchmark is not evidence for this branch |
| A32: large-roster rendering | Bounded 100-row pagination; actual Chromium 10,000-row fixture |
| A33: private service-worker fallback | Current explicit cache boundaries retained and exercised in the seven-role offline drill |
| A34: guardian invitation form reset | Already corrected on the live branch; current guardian and registration contracts preserved |

Academic years, enrollment history, excused/unexcused absences, staff Form 48, Principal workflows, SARDO follow-up, CSV/XLSX/LIS SF1 import and the newer official SF2 layout already exist here. The old report's missing-feature descriptions and SARDO-removal recommendation do not apply.

At schema level, `duplicate_of` still references the globally unique event ID without a separate same-school foreign key, and the old candidate's general history-deletion triggers and duplicate-reference index were not imported. The reviewed write paths derive duplicate references within the authenticated school. Adding database-level protection requires a compatible preflight/migration that preserves intentional, confirmed school deletion and its verified recovery snapshot. This source-only candidate does not claim that schema hardening is complete.

## 5. Actual verification and performance

The machine-readable evidence directory records commands, source hashes, suite totals, exclusions and failures encountered before correction. Focused suites overlap; their counts must not be added as though they were distinct product features.

| Verification | Observed result | Scope |
| --- | --- | --- |
| Deployed-base Node suite | 1,547 tests: 1,538 passed, 2 failed, 7 skipped | Before integration; failures were stale Form 6 and removed optional-PIN UI assertions |
| Final complete Node suite after PRs #384–386 | 1,675 tests: 1,670 passed, 0 failed, 5 skipped | PostgreSQL 17.12; 296 test files; 40,290.959158 ms TAP duration; full transcript included |
| Guarded PostgreSQL supplement | 4/4 passed, no skips | Covers the two skipped database cases unchanged; the other two checks overlap the complete suite |
| Authentication/provisioning focus | 108/108 passed, no skips | Real PostgreSQL 17.12 races plus compatibility tests |
| Direct attendance focus | 19/19 passed in the consolidated run, no skips | Real full Express routes, PostgreSQL 17.12, concurrency, replay, signed QR, chronology and absence races |
| Historical database/report/photo focus | 122/122 on PostgreSQL 17.12; 37/37 on 18.6 | Earlier migration/adoption, encrypted restore, workbook/photo bytes and rollback coverage; provenance below |
| Frontend focus | Earlier 59/59 Node focus; final seven grouped Chromium assertions | Final v504 production frontend with synthetic HTTP APIs and real DOM/IndexedDB |
| Seven-role native offline browser drill | Final v504 Chromium/PostgreSQL run passed once | Cold reopen, roles, QR, manual marks, gate photo verification, 503 fallback, sign-out and expiry |
| Classroom Toolkit and portal | Both upstream e4 scripts passed once in Chromium | Focus Mode state, animation/listener lifecycle, role isolation and responsive portal; WebKit pending |
| Dependency audit | Zero reported advisories in the installed locked production set | `npm audit --omit=dev`; not proof that all vulnerabilities are absent |

The seven-role browser drill exposed an intermittent defect in its own 2.5-second lease-expiry setup. It renewed authorization after going offline, temporarily replacing the active grant with `PROVISIONING`, and used an epoch inconsistent with the encrypted snapshot. A deterministic wake during that gap reproduced an early lock before expiry; completing the lease could not reopen an already locked document. The corrected fixture renews the real authenticated session online before disconnecting. In the final e4/v504 run, it retained the exact 2,500 ms signed lifetime: online authorization completed after 42 ms, disconnection occurred after 60 ms, and a pending gate capture was saved with 1,374 ms remaining. The automatic lock appeared 252 ms after the deadline, preserved the encrypted capture and hid sensitive content. Product authorization, expiry and lock behavior were unchanged. Earlier fixture failures and measurements remain labeled in the evidence history.

The upstream Classroom Toolkit workflow also reported a WebKit fetch error when its fixture navigated away before secondary SF2 requests completed. A delayed-response probe confirmed that lifecycle race, and upstream fix `f34ee558` added request-settlement waits. [Historical fixture evidence](evidence/live-integration/toolkit-portal-lifecycle.json) preserves that failure, probe and correction. The final [e4 classroom evidence](evidence/live-integration/classroom-toolkit-e4f67e52-chromium.json) verifies that both executed scripts match the newer upstream files exactly and passed once in Chromium. The exact candidate's hosted WebKit result remains a separate required check.

An earlier seven-role PostgreSQL integration scenario issued **300 concurrent synthetic reconnect requests**. It recorded **587 ms total**, **378.1 ms p50**, **575.2 ms p95**, **587 ms p99**, and **114.6 MiB process RSS** in this local run. It retained 51 gate observations, one class QR check-in and one receipt, with zero duplicates, losses or fabricated DTR punches in that fixture. These values describe a loopback synthetic workload, not the free hosted service's latency or school hardware capacity.

The final browser roster fixture on the e4/v504 Focus Mode source supplied 10,000 synthetic learners and rendered 100 rows in **74.9 ms from mock-response completion to first render**. It verified exact counts, role-constrained selection, continuous numbering, no eager QR requests, reload/503 persistence and wrong-ID acknowledgement retention. Earlier pre-toolkit and v502 samples measured 78 ms and 86.5 ms, respectively. These are individual local samples; none measures database query time, production network throughput or a full 10,000-photo workload.

The earlier database/report/photo matrices remain historical focused evidence. Of their recorded source paths, `attendance-write-integrity.js` subsequently changed to add capture/chronology exports; that change is covered by the final PostgreSQL 17 complete run. The 37/37 PostgreSQL 18.6 result is not a certification of the final snapshot on PostgreSQL 18.6. [Provenance](evidence/live-integration/database-report.json) records the exact difference. Historical summaries are retained in [historical-verification.json](evidence/live-integration/historical-verification.json), without duplicating earlier full transcripts.

Local whole-suite, cloud integration, runtime and supplemental results are recorded in [verification.json](evidence/live-integration/verification.json), including the full Node transcript. Hosted results belong to the exact published head's pull-request checks; the committed local evidence does not preclaim a hosted pass. The initial integration sweep exposed implementation-specific source assertions; those were replaced with equivalent behavioral coverage rather than disabling features or assertions.

Three official Locator Slip/Annex E PDF checks remain unexecuted because `templates/Revised-Annex-E.pdf` is absent from the local checkout. Their expected master was not fabricated or replaced with an unrelated form, and the live database's private template contents were not downloaded. The full suite also skips two PostgreSQL cases that require port 5432; a separate exclusively owned loopback relay to the disposable PostgreSQL 17 cluster executed both unchanged. Thus 1,672 distinct checks have passing coverage across those two runs, with three template-dependent checks still outstanding; this does not rewrite the full-suite transcript's 1,670/1,675 result.

## 6. Offline capability boundary

| Condition | Supported/exercised behavior | Remaining boundary |
| --- | --- | --- |
| Prepared authorized browser, server unreachable | Role-scoped encrypted snapshots, supported attendance captures, pending queue and read-only records | Requires intact prepared storage and a valid bounded signed lease |
| Teacher and student disconnected | Signed classroom QR, manual marks and dependent finalization retain their synchronization rules | New authorization and uncached schedules/data need the server |
| Prepared Gatekeeper disconnected | Registered-photo and signed-capture verification; review paths preserve conflicts | Photo coverage, device trust, expiry and current server rules still apply on reconnect |
| Network connected but school API returns 503 | Existing offline fallback can unlock the prepared authorized workspace | The network indicator alone does not prove server reachability |
| Client reconnects or loses an acknowledgement | Exact identity/capture revalidation, durable receipts, conflict retention, bounded retry | Remote revocation is learned on reconnection; already unlocked compromised devices are outside storage encryption's protection |
| Full administrative CRUD without a server | Not certified by these native-browser tests | Student/staff/class administration and uncached report generation must not be advertised as universally available on a disconnected browser |
| Local school server deployment without public internet | Existing Node/PostgreSQL and bundled application assets can support local operation | This cloud candidate does not validate a complete LAN installation, local TLS, physical scanner setup or a multi-day outage |

No browser-only unsynchronized queue is included in a server database backup. Clearing site data, losing an unlocked device, or replacing its browser profile can still lose captures that have not reached a server. A cloud-primary deployment also cannot make the remote database reachable during an internet outage; prepared native capabilities have their stated bounds.

## 7. Removed or consolidated implementation

Only verified obsolete or unsafe implementation paths were replaced: eager SF2 schema creation, blanket legacy-ledger adoption, repeated unsafe private-report path handling, registration's implicit overwrite path, untracked startup/shutdown side effects and insufficient acknowledgement comparisons. New helpers centralize replay identity, attendance lock/date normalization and legacy file access.

No working SARDO, Principal, enrollment, report, gate, staff leave/OB/DTR, guardian, photo or import module was removed. Historical SQL and school records remain untouched. Runtime dependencies and package version were retained. Visual QA screenshots stay outside source publication and distribution; only non-sensitive machine evidence is included.

## 8. Remaining release gates

The following are concrete boundaries of this candidate, not claims that a passing unit suite closes all original commercial acceptance criteria:

1. All required hosted workflows must pass for the exact published head, and any target-branch movement must be reconciled before merge. The actual production branch currently deploys automatically after checks.
2. Rehearse this exact candidate against an authorized isolated staging environment with the real provider configuration. Local PostgreSQL 17.12 tests do not reproduce every managed role, extension, pooler or deployment setting.
3. Verify an independent production backup and a restore of that protected snapshot; confirm encryption-key custody, scheduling and retention. No real snapshot or offsite upload was accessed in this work.
4. Record representative physical camera, iOS/Android/PWA, printer and desktop restart acceptance, plus a prolonged offline/operational soak. Chromium simulation does not establish those outcomes.
5. Configure and verify the production health-check path and dependable background scheduling as part of deployment operations. No paid plan or live configuration change was made here.
6. Review privacy/retention operations, privileged-account controls and legacy bearer/cookie compatibility. This engineering audit is not a legal compliance certification or a privileged-database-administrator tamper-proofing claim.
7. Keep the distinction between supported native offline attendance and unrestricted offline administration. The original objective of all core management workflows in every disconnected browser remains broader than the verified feature set.

Deployment and recovery instructions are in [LIVE-INTEGRATION-RECOVERY.md](LIVE-INTEGRATION-RECOVERY.md). Existing versioned readiness documents remain historical records; this audit identifies the current source base and the scope of newly executed evidence.
