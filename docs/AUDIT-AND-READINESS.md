# AttendiGo system audit and release readiness

**Candidate:** `0.10.0-rc.1`

**Baseline:** `8f7625fc022f5a040cc1d595cd87fb7e33294142`, version `0.9.0`

**Work started:** 30 November 2026; evidence timestamps are recorded in UTC

**Repository:** `sajetarios/student-attendance-tracker`

## 1. Release decision

**Deployment/integration hold:** a final remote branch check established that default `main` is a divergent older feature baseline. `fix/render-login-landing` at `ff2f0462` has 105 migrations, and `feat/offline-lunch-qr-attendance` at `e5923a20` has 106. Their migrations 009/010 conflict with the candidate's additions. All findings and results below apply to the audited `main` baseline, not to those branches. The candidate must not be installed as their upgrade. The actual deployed branch and database history remain unidentified. See [Branch compatibility](BRANCH-COMPATIBILITY.md).

This change delivers an implemented, tested main-baseline candidate with substantially stronger attendance integrity, local operation, recovery, authorization, reporting, and large-roster handling. Its results support review of this baseline; deployment needs the branch compatibility gate above resolved first. **It is not declared a commercial production release.**

**Publication status:** the local review branch and release package are prepared. Automatic approval review blocked creating the GitHub commit because repository confirmation did not explicitly authorize public publication of this payload. No remote review branch or pull request was created. The prepared [pull-request description](PR-DRAFT.md) is available for review; public publication requires that explicit authorization. Visual QA screenshots are excluded from publication and distribution.

The software evidence closes the concrete high-impact defects found in the exercised workflows. The remaining acceptance work concerns the actual school deployment, platform coverage, prolonged operation, physical scanning, privacy procedures, and product-policy limits described below. A green dependency audit or passing source check alone is not a production-readiness decision.

No real school records, production database, deployed service, or production messaging account were used or changed. Historical migrations `001`–`008` remain byte-for-byte unchanged. New schema changes are versioned and tested against synthetic existing histories. Default-branch merge and deployment are outside this candidate's verification.

## 2. Inspection scope and baseline

The review covered application bootstrap and lifecycle, every route module, authentication and permissions, browser entry points, service-worker/offline storage, SQL schema/migrations, operational commands, dependency lockfiles, report template/generation, private-file lifecycle, and existing tests/documentation. Historical scripts and versioned documents were checked for their continuing purpose rather than removed simply because they are old.

The baseline contained roughly 10,300 lines of first-party JavaScript/HTML/SQL/tests across about 94 tracked entries. Its original suite passed **61 tests**. Many original checks inspect source text and wiring; they did not establish real PostgreSQL, browser offline, recovery, or concurrency behavior. New tests exercise actual HTTP requests, PostgreSQL transactions, IndexedDB, generated XLSX contents, native backup tools, and controlled failure paths. Vendored libraries are treated as third-party dependencies; this work does not claim a line-by-line independent audit of their implementations.

The original dependency audit reported **two moderate findings** in the ExcelJS/UUID dependency chain. The patched UUID override and actual workbook tests address that reported chain. The latest machine-readable dependency result is [dependency-audit.json](evidence/dependency-audit.json).

## 3. Resolved defects and root causes

Severity below is an engineering impact assessment for this application, not a CVSS score. Test filenames are relative to `tests/`.

| ID / impact | Root cause | Implemented correction and evidence |
| --- | --- | --- |
| A01 — high | Student bad-password accounting referenced the wrong identifier | Correct account key, locked failure accounting; `security-database.test.js` |
| A02 — high | Reset and successful login could interleave around session creation | Account transaction spans verification and session issuance; deterministic reset/login race test |
| A03 — high | Initial student password could be reused; superseded sessions survived changes | Reject initial reuse and revoke other sessions atomically; security integration tests |
| A04 — high | Browser request success was mistaken for transaction durability | IndexedDB operations resolve on commit and reject abort; real browser transaction-abort and rollback tests |
| A05 — high | Offline roster/queue identity could be mixed between schools/accounts | Server+school+principal+role profiles, guarded async lookups, explicit legacy adoption; browser isolation tests |
| A06 — high | Lost replies and concurrent sync could duplicate attendance or notifications | Stable IDs, ordered locks, exact replay, natural-duplicate evidence, single outbox commit; concurrent API/browser tests |
| A07 — high | Replay comparison parsed PostgreSQL Date objects through a representation that lost milliseconds | Millisecond-preserving comparisons; subsecond domain regression and 500-event benchmark replay |
| A08 — high | Confirmed absence and class presence could commit concurrently | Shared learner transaction lock and explicit conflict checks; competing-write integration test |
| A09 — high | New learner registration silently upserted an existing record | Insert-only registration and 409 duplicate response; unchanged name/placement/QR assertions |
| A10 — high | Sensitive writes and audit records could partially succeed | Shared transactions for accounts, links, settings, teacher/adviser changes, absence and report collection; injected audit failures |
| A11 — high | Private files could be removed or replaced before a durable database decision | Unique durable writes, commit-aware cleanup, retained ambiguous-commit files; ENOSPC/concurrent/lost-commit tests |
| A12 — high | Authentication/teacher/report operations could escape Express 4 promise error handling | Application wrapper forwards rejected handlers; actual HTTP error response test |
| A13 — high | Schema setup ran outside the versioned startup chain | Remove eager SF2/QR DDL and apply reviewed migrations before listeners start |
| A14 — high | Migration runners could race or trust incomplete histories | Session lock, complete checksum/history validation, per-file transaction/ledger; concurrent/failure/retry tests |
| A15 — high | Legacy adoption marked later migrations applied without executing them | Frozen legacy baseline, actual role migration and subsequent execution; real historical-schema test |
| A16 — high | Cascading deletes could erase attendance or cross-school duplicate references | Integrity preflight, same-school duplicate foreign key, history deletion guards; database rejection tests |
| A17 — high | No verified combined database/private-file recovery path | AES-GCM encrypted native dump/files, authenticated manifest, separate empty restore destination; real roundtrip and corruption tests |
| A18 — high | Old backups could revive retired bearer credentials | Restore revokes staff/student sessions and device credentials, retains evidence, records audit; middleware denial tests |
| A19 — high | SF2 code acquired a second pool connection while holding the only client | Reuse queryable transaction client and acquire submission client after preparation; pool-size-one tests |
| A20 — high | Uncertain SMS outcomes and abandoned leases could be automatically resent | Failed/unknown reconciliation state for ambiguous delivery; leased claims and interrupted-worker tests |
| A21 — high | HTTP could stay alive after optional HTTPS startup failed | Validate TLS before listening and close partial runtime resources on failure; real lifecycle tests |
| A22 — medium | School settings audit reused a SQL parameter as UUID and text | Separate typed parameter; successful settings/export and rollback integration tests |
| A23 — medium | SF2 used weekday-only dates and incomplete school identity | Calendar overrides, official ID/year validation, actual header/date/tardy assertions |
| A24 — medium | Concurrent reports could reuse filenames or revision state | Unique filenames and serialized revisions; concurrent submission/download tests |
| A25 — medium | Substitute's permanent conflict check depended on an existing cover row | Independent permanent-conflict query; first-cover regression test |
| A26 — medium | Schedule conflict checks could race during concurrent administration | School-scoped administrative transaction lock; simultaneous personal/permanent/temporary assignment tests |
| A27 — medium | A valid active flag bypassed invalid teacher display-name validation | Validate each supplied field; unchanged-account and deactivation tests |
| A28 — medium | Initial-admin and device-credential checks preceded their transactions | Locked, transactional provisioning and audit; concurrent CLI-service tests |
| A29 — medium | Offline SMS outages consumed attempts; provider replies retained unnecessary personal content | Preserve definite-offline retry budget, bounded delivery metadata, timeout/backoff; real queue/stub-provider tests |
| A30 — medium | Remote TLS could disable certificate verification and direct servers trusted forwarded headers | Verified TLS defaults, explicit proxy configuration, bounded settings; security configuration tests |
| A31 — medium | Large histories lacked an efficient duplicate-reference lookup | Partial index on duplicate reference/school; 100,000-event benchmark and cleanup measurements |
| A32 — medium | Browser rendering/QR requests scaled with every learner | 100-row pages, lazy QR, bounded photos and indexed per-actor/day local lookups; 10,000-row browser test |
| A33 — medium | Service-worker fallback could cache private content or serve HTML as missing JavaScript | Explicit static allowlist, typed failure responses, scoped cache rollover; offline/cache tests |
| A34 — medium | Learner registration reset the form before reading guardian details for the invitation | Preserve the submitted guardian fields in the invitation; a real browser-to-HTTP-to-PostgreSQL workflow verifies both persisted record and visible invitation |

Negative test logs intentionally include sanitized error codes from injected failures. Those lines demonstrate the error path; the test assertions determine whether data remained intact.

## 4. Removed or consolidated code and controls

| Removed/consolidated item | Why removal is safe | Retained capability |
| --- | --- | --- |
| Duplicate unused `makeQrCard` and repeated grade-change handler | Live caller/event paths use the retained implementations | Scoped learner QR preview/print and grade/section filtering |
| Nonfunctional account-settings menu action | No backed settings operation existed | Working account/profile dialog and existing school settings |
| Platform roadmap/placeholder material | Described future capability rather than a current operation | Actual role-specific dashboards |
| SARDO monitoring card, rendering, exclusive CSS | Backend explicitly reports monitoring unavailable; no implemented action depended on card | Existing attendance summaries; API compatibility retained |
| Hard-coded school-specific SF2 label and malformed visible escape/text | UI must reflect the authenticated/configured school | Actual school identity and official report settings |
| Startup-time unversioned schema creation | SQL ownership moved into reviewed migrations | Complete existing schema plus additive 009/010 changes |
| Global swallowed unhandled-rejection pattern | Failed requests must reach controlled error handling | Request error responses and fatal startup/shutdown reporting |
| Eager QR generation for every learner | Only selected/visible requests are needed | On-demand previews and cross-page bulk printing |
| Broad service-worker fallback/cache behavior | Private data and typed assets need explicit handling | Cached public application shell and durable attendance queue |

No learner, account, attendance, audit, or legacy local-data table was removed. Historical documents and schema reference files remain clearly labeled. Runtime dependencies remain where used; Playwright is development-only. The release does not remove a working feature to make verification pass.

## 5. Architecture and frontend/backend alignment

The existing Node/PostgreSQL architecture remains intact. Refactoring extracts testable attendance rules, asynchronous routing, calendar routes, private-file storage, provisioning, and recovery rather than introducing a new framework or a second authority for school data.

The backend derives school and actor identity from credentials and remains the source of truth for permissions, event acceptance, schedule conflicts, report eligibility, and durable records. Frontend controls now reflect real calendar/settings/profile capabilities, expose pending/rejected queues, limit large-table rendering, and keep unsaved work distinct from committed acceptance. See [Architecture and contracts](ARCHITECTURE-AND-CONTRACTS.md) for the workflow-by-workflow verification map.

## 6. Offline readiness

| Operating condition | Verified/intended capability | Limit |
| --- | --- | --- |
| Public internet fails; school server and LAN remain available | Local sign-in, learner/teacher management, schedules, calendar, attendance, history and server-generated reports need no external runtime service | Server, PostgreSQL, electricity, local DNS/trusted HTTPS and LAN still need to operate |
| Prepared attendance desk loses school-server connection | Cached learner recording survives page close/reopen, preserves original event IDs, synchronizes later | No fresh identity/authorization or uncached roster; browser profile storage must survive |
| Portal punch receives lost response after server commit | Local record survives reload and exact-ID replay is accepted once | Fresh gate QR/photo lookup and management loading require server access |
| Server or terminal replacement | Encrypted server backup/restore and desk-event export/merge | Server backup excludes browser-only queues; desk and portal queues are separate |
| Internet-dependent notifications unavailable | Pending queue preserved; known offline attempts do not consume retry budget | Uncertain delivery needs reconciliation; no live provider verification |

Real Chromium tests disconnect and reconnect the browser, close/reopen pages, simulate a committed request with a lost response, verify profile isolation, and reject malformed acknowledgements. A separate full-stack Chromium workflow uses the actual API and PostgreSQL for sign-in, registration and search, guardian invitation, calendar updates, school settings, validation errors, and persisted reload. These checks do not constitute an extended multi-day offline soak. All tested browser workflows load local assets without external requests. See [Offline operations](OFFLINE-OPERATIONS.md) for exact operator procedures.

## 7. Security and privacy outcome

Authentication races, lockout accounting, tenant/relationship scope, audit atomicity, proxy trust, data-file lifecycle, backup authentication, and restored-session revival received direct fixes and regression tests. The dependency result reports no known advisories in the installed locked set at the time recorded. This is narrower than claiming no possible vulnerabilities.

Live browser/server data still requires operating-system access controls and disk encryption. Audit records are not immutable against a privileged database owner. The public parent-registration model is approval-based, not invite-only. A multi-instance public deployment needs a shared ingress rate limit. Privacy notices, legal basis, retention, rights handling, incident response, and provider oversight remain school responsibilities. See [Security assessment](SECURITY.md), including the primary RA 10173 reference.

## 8. Performance and recovery evidence

The [API benchmark](evidence/performance.json) uses 10,000 synthetic learners, 100,000 historical events, a 500-event batch, 20 duplicate requests, and real loopback HTTP/PostgreSQL. It records actual latency distributions and server-only RSS. Its documented provisional targets are:

| Metric | Acceptance target |
| --- | ---: |
| 500-event batch | ≤5,000 ms |
| First 10,000-learner roster request | ≤2,000 ms |
| Warm roster p95 | ≤1,000 ms |
| First dashboard request | ≤2,000 ms |
| Warm dashboard p95 | ≤1,000 ms |
| Single exact replay p95 | ≤250 ms |
| Concurrent duplicate request p95 | ≤1,000 ms |
| HTTP application peak RSS | ≤256 MiB |

The artifact is the authority for final measurements and sample counts. First-request results are not physical cold-disk tests. An initial harness measured driver and server together and exceeded the 256 MiB process target; the artifact retains that observation and explains the corrected server-only measurement without raising the threshold. These are regression targets for this environment, not school-hardware guarantees.

The separate [browser measurement](evidence/browser-performance.json) uses a synthetic 10,000-row mock API, renders 100 rows, and confirms zero eager QR requests. Its timing measures browser startup/rendering, not database or production-network latency.

[Crash recovery](evidence/crash-recovery.json) deliberately stopped only a guarded disposable PostgreSQL process immediately, restarted it, observed WAL recovery, and verified committed records, rollback of unfinished work, and an intact migration ledger. This is process-crash recovery, not physical power-loss or storage-corruption certification. Backup tests separately perform native encrypted dump/restore and validate bytes, counts, and access revocation.

## 9. Commercial comparison and priorities

This is a comparison of published capabilities and AttendiGo's implemented evidence, not a hands-on performance contest. No claim is made that competitors lack offline capabilities unless their cited documentation explicitly says so. Pricing and total ownership cost were not measured.

| Capability benchmark | Published reference | AttendiGo candidate / practical priority |
| --- | --- | --- |
| Clear attendance UI and guardian visibility | [QuickSchools attendance](https://www.quickschools.com/quickschools/features/attendance) describes visual attendance entry and parent-portal sharing | Preserve scoped parent access; improve queue states and roster efficiency. Full accessibility certification remains open. |
| Assigned teacher and subject attendance | [Fedena attendance overview](https://fedena.freshdesk.com/support/solutions/articles/211470-student-attendance-module-overview) describes daily/subject assignment and attendance reports | Verify assignment authorization and temporary coverage; retain evidence-driven presence/pending states. |
| Absence reasons and optional messaging | The same Fedena overview documents absence reasons and configured SMS | AttendiGo has adviser-confirmed absence and persistent SMS; excused/unexcused classification and broader approval policy need an integrated future design. |
| Local continuity and recovery | This repository's executed evidence | Local school server plus durable client queue, verified encrypted restore, no required cloud service for core daily operation. Validate actual school equipment before marketing reliability guarantees. |
| Academic lifecycle | [Fedena setup process](https://support.fedena.com/support/solutions/articles/266503-process-flow-start-using-fedena) includes academic structure and student setup | Versioned enrollment/placement history is a higher-value next product step than unrelated modules; current school-year field alone does not provide it. |

The useful competitive position is a focused attendance product that a school can operate locally and recover deliberately. Commercial claims about faster attendance, lower hardware requirements, or lower total cost need comparable field measurements; the current benchmark does not establish superiority over another product.

## 10. Release acceptance matrix

| Mandatory criterion | Candidate status | Evidence or remaining gate |
| --- | --- | --- |
| Identified critical/high defects resolved | Resolved for the findings above, subject to final regression result | Source fixes and linked behavioral tests; not an absolute vulnerability guarantee |
| Required automated tests pass | 190 tests passed with no skips: 119 top-level tests and 71 nested subtests; browser results recorded separately | [verification-summary.json](evidence/verification-summary.json), raw [Node](evidence/automated-tests.tap) and [browser](evidence/browser-tests.tap) output |
| Essential controls and API workflows consistent | Verified for mapped workflows | Contract matrix and real tests; all-browser exhaustive interaction coverage is not claimed |
| Core operation without internet | Supported on local-school-server topology | Locally served assets, local DB/API, offline/reconnect tests; browser-only full management is not supported |
| Known critical dependency vulnerabilities | None in recorded audit | Dependency evidence; rerun before later releases |
| No known data-loss/corruption defects in exercised paths | No unresolved finding in covered paths | Transaction, replay, file fault, migration and recovery tests; unsynced browser data can still be lost if its storage is erased |
| Backup and restore verified | Passed in disposable native PostgreSQL tests | Counts/bytes/history preserved, credential revocation, wrong-key/tamper rejection |
| Migrations verified | Passed for fresh, 001–008 upgrade, legacy adoption and rejection paths | Database integration and ledger checks |
| Attendance calculations verified | Passed for tested date/time/calendar/conflict rules | Domain, API and real XLSX assertions |
| Installation and upgrade validated | Software-path evidence; deployment acceptance still required | Native migration/restore, diagnostics, release verifier; Windows/service/certificate rollout not certified |
| Production build completes | Passed extracted-application verification; report identifies exact archive | [Artifact verification](evidence/release-verification.json) in the review checkout; this report is generated after packaging and is deliberately outside the archive |
| Performance meets documented targets | Consult final benchmark acceptance flags | Actual measurements and methodology in `performance.json` |
| No known release-blocking regressions | No unresolved covered-path regression after passing final gates | Remaining environmental/product gates below prevent unconditional production designation |

## 11. Remaining limits and acceptance work

**First gate — identify the intended branch.** The newer branches already contain features described below as missing from this main-based candidate, including versioned enrollment and broader offline operations. Those statements must not be generalized to the user's deployed system. The Render connection had no selected workspace; its access instructions require explicit workspace selection before service queries, so no deployed branch or live database history was inspected. Preserve this draft and port only relevant fixes after the actual target is confirmed.

1. **Deployment-specific validation:** execute the supplied verification and a representative operating day on the selected school computer, OS, service supervisor, storage device, trusted certificate, camera/scanner and printer. No claim is made about untested Windows/macOS/Safari installations, live Semaphore delivery, real power interruption, or weeks of continuous load.
2. **Academic-year history:** learner grade/section and active status are current-state fields. There is no versioned enrollment/semester transition model. Changing placement can affect regenerated historical reports; archived submitted workbooks remain preserved. Agree on transition/history policy before offering automatic year rollover.
3. **Attendance policy:** current scopes cover student school/class and teacher gate events. Formal excused/unexcused classification, general correction/approval, early-departure rules, full employee DTR/payroll and SARDO assessment are outside the implemented model. No fake controls expose them.
4. **SF2 capacity:** the supplied official template has 21 male rows, 25 female rows and 25 dates. Overflow is explicitly blocked. Multi-sheet/large-section official output requires an approved form layout, not a silent truncated export.
5. **Import/hardware scope:** this candidate does not add arbitrary CSV learner import, RFID or biometric adapters. Existing QR/manual entry remains. Unknown hardware protocols and import-policy mappings should not be invented.
6. **Recovery operations:** database/files backups require all writers stopped; they do not stop services automatically. Browser-local queues need separate retention. Restoring an older snapshot requires reconciliation of post-snapshot attendance and external messages.
7. **Public-hosting security:** managed devices, OS encryption, correct HTTPS/proxy configuration, institutional privacy procedures and appropriate ingress controls remain mandatory deployment responsibilities. Independent external security testing has not been performed.

These limits are explicit, reviewable gates. They are not represented as completed features or passing tests. The code, test suite, release tooling and operating guides provide the concrete basis for the next deployment assessment.
