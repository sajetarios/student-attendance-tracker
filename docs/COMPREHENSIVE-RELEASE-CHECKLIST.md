# AttendiGo comprehensive release checklist

Use this checklist for the original Enterprise Readiness and Production Assurance directive and PR #464. The [assurance register](PRODUCTION-ASSURANCE-20261209.md) holds benchmark detail and historical evidence. The [architecture registry](architecture-authorities.md) records record ownership and offline boundaries. Use the [recovery runbook](PRODUCTION-READINESS-AND-RECOVERY.md) for backup, retention and rollback. Keep individual improvements on `release/production-assurance-20261209`. Keep `fix/render-login-landing` at the current live revision until the coordinated release qualifies. An explicitly owner-authorized emergency fix needs an audit trail and reconciliation into PR #464 before retesting the candidate.

## Reconciliation on 10 December 2026 (UTC)

- PR #464 preserves corrective commit `e794cec1` and integrates production `e93abc04`, including the School Timetable changes and the worker update cache headers. At review, staging `47106231` had the same tree as the candidate ancestor `92ed6f61`. The integrated worker uses a new cache name and the exact versioned portal assets. Tests retain cache-version floors, private-resource exclusions and the bound on install downloads.
- Topic content revisions restrict each guide independently when the server and browser serve different catalog revisions. The server still authorizes role-specific active topics from the reviewed workflow manifest. The new School Admin timetable settings, schedule creation, Super Admin school directory, and System Health guides are source-reviewed. Hosted role journeys and the remaining legacy tutorial review are open.
- GitHub reports successful scheduled encrypted backup, off-site upload and isolated restore in [run 48393387101](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48393387101). [Run 48358943251](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48358943251) separately exercised archive retrieval and recovery on the earlier candidate. Neither run establishes the active dependency inventory or recoverability of the legacy Render database. The reported legacy expiry is 11 December 2026 at 07:56 UTC. Verify active service and worker bindings and legacy archive scope through the provider before retirement.

## Baseline and status

Checked on 10 December 2026, Asia/Manila. The production branch is `c2db31bb5a3d065525ddce19ae5f51f6e3eb692a`. Its live worker was `attendigo-v574-role-dashboards`. PR #464 started this reassessment at `0fc9379d83e51a1b99011553eb5d06312f36d987`, with 26 applicable exact-head jobs passing. Hosted staging's worker now matches the identical-tree merge `f71b30092ccd2885eb74e4c68bdf6c7800efc546`. The initial smoke ran before the new worker reached Render. A rerun on the same commit passed, completing all 11 staging workflows for that merge. Previous migration 124 application is operator-reported. Hosted migration and private configuration require operator evidence. The production backup rehearsal at `032282d5` directly observed migration 124 pending in the restored production archive. [PR #464](https://github.com/sajetarios/student-attendance-tracker/pull/464) · [Prior exact CI](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48360804966) · [Hosted staging smoke](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48363640777) · [Independent recovery](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48358943251)

| Status | Meaning |
| --- | --- |
| Verified | Implemented and verified in the stated scope. A local, fixture, or earlier deployment result has that scope only. |
| Unverified | Implemented but still awaiting the stated functional, hosted, device, or operational evidence. |
| Partial | A working slice exists and the row names missing behavior or verification. |
| Missing | A required capability or evidence artifact is absent. |
| Blocked | An external input or a mandatory gate prevents closure. |

Mark a workflow verified only when its normal role entry point reaches the authorized backend, updates or reads the existing authoritative data, produces consistent downstream output, and handles denied, stale, offline, interrupted, and retried operations where applicable. Capture the exact revision, environment, fixture, observed result, and known omissions. Keep prior evidence when the revision changes and run the affected checks again. The 76.95% weighted assessment remains the evidence baseline. The 95% overall target and the directive's nine category targets require a new evidence-backed review.

## Release integration and architecture · §§1–5, 18–20

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| REL-01 | One existing candidate, PR #464, integrated with current production and previous branch work | Verified | Exact starting SHA and staged tree above. Production role dashboard changes, assignment-aware leave, ZIP patch, SF1 help, and prior integrity work are in the candidate. The older draft review is recorded in the assurance register. |
| REL-02 | Freeze independent production enhancements and retain an owner-approved emergency path | Blocked | This initiative uses one PR and staging branch and made no production changes. GitHub reports the production branch is unprotected. Both available GitHub credentials return HTTP 403 for the lock. A repository owner must enforce the freeze. |
| REL-03 | Use one authority for schools, tenancy, learners, enrollment, special programs, subjects, timetables, teaching assignments, attendance, coverage, DTR, OB, leave and suspensions | Verified | The architecture registry maps the existing records, route guards and writers. PostgreSQL role, assignment, reconciliation and duplicate tests cover the identified paths. |
| REL-04 | Use one authority for ECR, SF1/SF2/SF9, parent and student portals, ARAL, guidance, notifications, Toolkit, offline and reliability | Partial | Existing paths are reused. Legacy compatibility remains intentional for grade names, prior reports, device queues, and approval stages. Review remaining old routes and maintenance consumers before removal. |
| REL-05 | Browser geolocation scope, dependency fixes and service-worker version consistency | Verified | Geolocation is scoped to the three existing GPS documents. `unzipper` 0.12.5 passes the dependency audit and ExcelJS tests. Versioned HTML assets and worker cache are checked by CI. |
| REL-06 | Latest code on isolated Render staging, exact SHA, merge compatibility and authenticated acceptance | Partial | Earlier staged merge `f71b3009` is publicly observable. Its authenticated tests ran against disposable fixtures. Record Render deployment and database isolation for the new candidate and run all eight roles with dedicated staging accounts. |
| REL-07 | Migration and rollback readiness, one coordinated production deployment, health and post-release integrity | Blocked | Restore and upgrades are rehearsed. Record deployment SHA, migration ledger, worker digest, auth denial, operational role journeys and invariant comparison after the single gated release. Keep the production branch unchanged while gates are open. |

## Academic calculations and reports · §§4–6, 17

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| AC-01 | Shared ECR calculation, DH policy authority and applicable 20/50/30, rounding and transmutation | Verified | `public/jhs-grade-policy.js`, `jhs-ecr.js`, and the independent reference fixtures cover multiple terms, explicit zero, missing assessments, projections, and readiness. |
| AC-02 | Honors, all term/general-average rules and output parity against authoritative records | Partial | Golden synthetic calculations and representative report parity exist. Full independent acceptance against approved school workbook and honors references is outstanding. |
| AC-03 | Unified subjects, identity-preserving rename/order, historical preservation and mixed regular/program enrollment | Verified | Read-only reconciliation and archived academic records retain stable identity. ECR/SF9 fixtures reject ambiguous name reuse and preserve previous submissions and acknowledged versions. Hosted evidence remains part of QA-05. |
| AC-04 | SPJ TLE and Journalism retained, Advanced English excluded as a separate row, raw grade fallback blocked | Verified | `sf9-tuvera.js`, `sf9-report.js`, `sf9-parent-review.js`, and program/mixed-section tests cover the scoped pilot. |
| AC-05 | Contextualized SPJ TLE/general-average and other school-specific policy versions | Blocked | Pending-policy safeguards withhold unsupported official results. Require signed policy, effective period and independently approved reference workbook before widening or enabling them. |
| AC-06 | ARAL and Homeroom Guidance excluded from ordinary grades, supervision and interventions routed through existing records | Verified | Migration 123, unified classification, `sardo-routes.js` and `aral-classification-and-sf9-regression.test.js`. Hosted intervention journey is part of role acceptance. |
| AC-07 | SF9 screen, workbook, print and parent snapshot; Principal and Adviser name and position | Partial | Shared calculations and signatories verified with fixtures. Official print/parent acceptance on school-approved templates and records remains. |
| AC-08 | SF1 source matching/import, SF2 submission/collection/immutable archive, SF9 sharing and acknowledgment | Partial | Targeted SF1/SF2/SF9 regressions and restore fixtures support the existing lifecycle. Confirm full advisor to DH to parent workflow under current school policy on staging. |

## Attendance, DTR, leave and Official Business · §§7, 12–13

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| ATT-01 | Student QR/manual entry, finalization, classifications and concurrent duplicates | Verified | Real HTTP and PostgreSQL class QR, manual roster, interruption and finalization tests. Unmarked remains distinct from absent. |
| ATT-02 | Four personnel slots, authorized corrections, missing scans and no following-day Time In | Verified | Gate/OB/DTR PostgreSQL fixtures use the source timestamps and exercise collisions, missing scans, amendments and day boundaries. Leave and official calendar remain authoritative. |
| ATT-03 | Lunch QR, presenter self-attendance, department/campus boundaries and audit | Verified | `staff-lunch-routes.js` and presenter rules preserve independent review, authoritative server time and duplicate protection. The candidate groups policy reads and writes the event, redemption and audit atomically. Commercial timing remains PERF-02. |
| ATT-04 | OB departure/return including late return, leave/half-day and assignment-aware class coverage | Verified | Existing effective schedule, Department Head and Principal approval workflows, assignment-aware logic and integration fixtures. School Admin's personal OB stays separate from coverage. |
| ATT-05 | Personnel/learner/combined suspension, shortened schedules and mid-day boundary | Verified | Shared calendar and suspension functions with scoped cross-module tests. Actual supervised school-day acceptance remains QA-05. |
| ATT-06 | One-page Form 48, office-approved printed examples, official Annex E Locator Slip | Blocked | Calculations and browser layout are exercised. Printer/device execution and the pinned `Revised-Annex-E.pdf` remain external. Three official-master assertions are skipped when the file is absent. |
| ATT-07 | SARDO and interventions, coverage suggestions, schedule conflicts and grade completion | Partial | Shared rule-based SARDO/ARAL checks, roster readiness and schedule conflict protection exist. Complete contextual recommendations and production notification verification remain open. |

## Security and database · §§8, 10

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| SEC-01 | Server role checks, tenant isolation, IDOR, injection, XSS and CSRF protections | Partial | Existing role guards, parameterized queries, origin checks, synthetic negative fixtures and upload/download checks cover named paths. Complete route inventory, privilege review and independent ASVS Level 2 assessment remain. |
| SEC-02 | Credential storage, session revocation, lockout/rate limiting, student privacy and photos | Partial | scrypt, scoped cookies, auth rate controls, same-account offline revocation and authenticated photographs are tested. Review legacy session/token paths and provider access, and complete privacy policy acceptance. |
| SEC-03 | File upload, SF1/Excel parsing, secure exports and dependency supply chain | Verified | Scoped import limits, official archive checksums and no public report links. Exact dependency job observed for the starting candidate. Continue audit on the final SHA. |
| SEC-04 | Explicit Postgres function search paths and least privilege | Partial | Migration 124 pins 16 reviewed functions. Local production/staging upgrades pass. The authenticated staging runner checks the deployed migration checksum and all 16 catalog settings through the existing Super Admin release diagnostics. Database adviser findings, runtime grants and RLS review still require operator evidence. |
| SEC-05 | Stronger CSP compatible with offline and portal use | Partial | Enforced frame, base, object and same-origin form boundaries. Inline scripts/styles and resource origins require measured staged policy rollout, Firefox and device verification. |
| SEC-06 | Step-up for school deletion and permanent backup erasure | Verified | Active platform-session preview/confirmation, password reauthentication and transaction/audit integration. Exact hosted mutation rehearsal needs isolated operator-approved fixtures. |
| SEC-07 | Privileged MFA enrollment, recovery and enforcement | Missing | Current-password step-up is implemented. Privileged enrollment and replacement factors, recovery custody, migration and lockout-safe rollout need implementation and owner acceptance. |
| DB-01 | Migration checksums, foreign keys, transaction isolation and connection exhaustion | Partial | Protected migration lineage, current indexes, bounded web pool and isolated Postgres contention tests. Live query plans and foreign-key/unused-index advisory disposition remain. |
| DB-02 | Same primary across runtime, worker, migration and operational account/device commands | Partial | Shared selector validates Supabase host and CA without falling back. Standalone SMS honors migration freeze and uses one connection. SMS delivery must also be confirmed disabled or routed to a fixture sink on staging. Confirm active runtime credentials before retiring legacy Render. |
| DB-03 | Legacy Render inventory, archival/recovery and retirement | Blocked | Source exceptions remain explicitly local/demo utilities. Check active Render services, deployment credentials, scheduled jobs, GitHub secrets metadata and most recent archive through read-only operator access. Reported expiry is 11 December 2026 at 15:56 Manila time. Retirement and charges require owner authorization. |

## Offline and device reliability · §§9, 17

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| OFF-01 | Signed leases, expiry/revocation, tenant/account switching and clock skew | Verified | Lease validation, exact-session role context, disconnect recovery, stale and malformed lease scenarios, and sign-out revocation use existing authority. |
| OFF-02 | Service-worker installation/upgrade, encrypted IndexedDB and interrupted transactions | Partial | Chromium/WebKit cold reopen, atomic queue writes, IndexedDB recovery and version packages are exercised. Physical restart, prolonged inactivity and upgrade with queued work need real devices. |
| OFF-03 | Offline Student QR, Teacher manual attendance, Gatekeeper scans and Teacher ECR drafts | Verified | One queue, bounded scoped roster/schedule snapshots, operation-aware receipts and conflict/backoff. ECR official submissions and privileged decisions retain online guards. |
| OFF-04 | ACK binds school/account, operation ID/type/outcome and payload; safe replay after response loss | Verified | PostgreSQL and browser tests preserve queued or accepted work through wrong account, digest mismatch, conflicts, retries and response loss. Reconnect timing is tracked under PERF-02. |
| OFF-05 | Physical iPhone/iPad Safari, Android Chrome, desktop Firefox, PWA restart and standby | Blocked | Firefox exposed a Principal initialization race on `19ac89b8`. The shared offline runtime now loads first. The following Firefox run reached Gatekeeper and rejected a synthetic photo with an invalid PNG checksum. The fixture now decodes before verification, and production still requires a renderable photo. Physical camera, storage survival, restart, proximity and printer evidence requires suitable operator devices. |

## Recovery, capacity and intelligence · §§11–13, 16–17

| ID | Requirement | Status | Evidence and remaining work |
| --- | --- | --- | --- |
| DR-01 | Encrypted production dump, separately signed private download, digest/authenticated decryption and isolated restore | Verified | Production run 48358943251 restored the application public schema and verified attendance, academic, workbook and migration aggregates. CI synthetic archive covers SF2 bytes and database-backed photos. |
| DR-02 | Recovery workflow status, failure notices, provenance and clear measurement limits | Partial | Existing Super Admin System Health reads the approved GitHub workflow, requires upload/readback/restore/report/lineage steps, and routes observed failures to the platform inbox. Live production telemetry and subscription/alert ownership need acceptance. |
| DR-03 | Scheduled retention, backup frequency, key lifecycle, RTO ≤ 60m, RPO ≤ 1h and provider-level recovery | Blocked | The daily `main` schedule produced a successful off-site upload and isolated restore on run 48148067101. Verify independent readback and migration lineage on the scheduled workflow after release integration. Retention, separate key custody, production failover and one-hour RPO need operator evidence and any required infrastructure approval. |
| PERF-01 | Class QR 2k/6k/20k/100k and accepted-operation integrity | Verified | Isolated four-connection HTTP workloads in the assurance register. The 20k rerun on `0fc9379d` accepted all 20,000 at 234.5 ms p95 with zero duplicates. Scope is class QR. |
| PERF-02 | Commercial morning/class/lunch/afternoon/report mixed peak and interruption load | Partial | This reassessment measured 540.5 ms p95 on `7c04533f` and 544.3 ms on `19ac89b8` over five alternating four-connection reconnect trials. Every accepted operation persisted once. Department lunch read and write round trips were reduced. The 500 ms p95 and 99.9% success target needs representative combined workload and matching telemetry. |
| PERF-03 | User traffic, CPU, memory, DB saturation, query plans and plan cost | Partial | Controlled harnesses track reported percentiles, pool saturation and memory/CPU. Live metrics, cost model, free-tier cold-start evidence and always-on decision are outstanding. |
| INT-01 | Explainable anomaly/SARDO/missing-scan/schedule/grade diagnostics and role notifications | Partial | Deterministic rules survive in existing authorities. Finish coverage recommendations, reproducible all-role notification journeys and practitioner validity checks. AI stays explanatory. |
| INT-02 | System Health exposes real availability, percentiles, DB, resources, queues, readiness, deployment, backup, incidents, integrity and CI | Partial | Existing Super Admin module has observations, freshness, provider metrics, CI conclusions, incidents, and scoped archive evidence. Full external availability, infrastructure utilization, dependency/security status and reported production-device state need operator evidence. |

## UI, Help and role acceptance · §§14–15, 17

| Role | Integrated functional acceptance | Status and remaining evidence |
| --- | --- | --- |
| Super Admin | School lifecycle, existing security controls, System Health, integrity and recovery notices, Help Intelligence, sign-out | Partial. Role policy/help and synthetic operational tests exist. Need hosted operator journey and independent security/recovery evidence. |
| School Admin | Enrollment/SF1, subject/teachers/schedules, account/guardian approvals, DTR/offline reviews, filtered class registers, SDO requests | Partial. Current dashboard and titled walkthrough verified with local role fixtures. Need full hosted mutation and approval journey. |
| Principal | Reporting date, personnel and class totals, suspension impact, OB/leave stages and school memo | Partial. Filtered leadership views, attendance scope and isolated acceptance exist. Need exact staging decision and physical workflow. |
| Department Head | Authorized department, assignments/conflicts/cover, grading policy, collected SF2 and interventions | Partial. Established guards and browser/DB cases exist. Need complete hosted cross-role review with approved workflow. |
| Teacher | Schedule and roster, QR and manual attendance, ordinary and advisory ECR/SF1/SF2/SF9, OB/leave, Toolkit and authorized drafts | Partial. Synthetic flows and visual guides verified. Need official printed/exported outcomes and hosted school-day acceptance. |
| Gatekeeper | Photo match, learner/personnel gate scans, OB movement, missing scans and offline reconciliation | Partial. Role data minimization and synthetic queues verified. Need real camera and supervised connected/offline acceptance. |
| Student | Credential/setup, assigned class QR, attendance, pending/receipt state, help and logout | Partial. Isolated role/QR/offline verified. Need actual devices and hosted fixture. |
| Parent | Linked-learner history, arrival context, authorized report acknowledgment, notices, help and logout | Partial. Isolated guardian scope verified. Need hosted approved sharing and real push delivery evidence. |
| All eight | Responsive phone/tablet/desktop, light/dark, keyboard, touch, headings, statuses, clear errors/empty states, no overlapping controls, WCAG 2.2 AA | Partial. Authenticated dashboard scans identified contrast, a small checkbox and a nested coverage action. The shared contrast styles and existing controls were corrected. Retest the exact build. Formal accessibility and complete authenticated journey acceptance remain open. |
| All eight Help | Screen highlighting; permission-scoped guides; reviewed SF1 controls; independent fingerprints; offline access without paid AI | Partial. Eight workspace introductions, nineteen source-reviewed current module walkthroughs, and the scoped SF1 tour share the runtime and version checks. Regression coverage added; exact-head CI and hosted authenticated acceptance remain pending. Remaining legacy topics require individual review. |

## Final evidence gate · §§17–19

| ID | Requirement | Status | Evidence still needed |
| --- | --- | --- | --- |
| QA-01 | Exact-candidate complete unit, integration, migration, audit and browser matrix | Unverified | Run and record final SHA, all applicable results, failures/retries and skips. Report fixture versus hosted checks. |
| QA-02 | Cross-tenant, eight-role permission, conflict/idempotency and outage coverage | Partial | Real disposable tests and browser fixtures exist. Match deployed staging digest and run with a dedicated synthetic school and separate isolation fixture. |
| QA-03 | Golden academic and DTR verification across screen, Excel, print and parent outputs | Partial | Independent fixture results and stored report checks exist. Complete policy and official templates as required above. |
| QA-04 | User journey, accessibility, physical devices and operational recovery | Blocked | Requires staging credentials and operating evidence, approved forms/workbooks, physical devices, independent assessment and provider access. |
| QA-05 | Post-deployment release, operational smoke and school-data preservation | Blocked | Keep the single production gate closed. After acceptance, record exact live revision and worker, safe migration status, auth denial, authorized essential journeys, record invariants and deployment count. |
| QA-06 | Completion report, versioned evidence, weighted maturity and residual risks | Partial | This checklist and assurance register provide current classifications. Re-score after the new operational evidence supports it. |
