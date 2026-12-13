# Production assurance release — verification and no-go register

See the [unified requirements checklist](COMPREHENSIVE-RELEASE-CHECKLIST.md) for current per-requirement status, cross-module acceptance and release freeze evidence.

Production baseline at the 9 December 2026 branch check (Asia/Manila) is v565, commit `30c94e69dc605e195e4aba46e4787545f754b046` from PR #467. The previous weighted audit score was 76.95%.

## Candidate scope
- Correct pilot SPJ draft report row visibility (TLE and Journalism; no separate Advanced English); preserve ECR, old reports, pending general average and contextualized TLE review.
- Prevent raw ECR fallback in SPJ parent sharing.
- Scope browser geolocation to the three existing GPS-dependent staff documents; no change to API authorization.
- Reconcile old drafts before merging: #463 is a conflicting duplicate of the live DH correction; #447's proposed TLE policy is not approved for deployment and must not be adopted blindly; #382/#408 require separate isolated device/recovery evidence; #383 is an obsolete default-branch migration lineage. #388/#379/#336 were partly consolidated in prior releases; inspect diffs, recover only demonstrably missing compatible changes.

## Release gates (open until actual evidence exists)
| Priority | Gate | Evidence |
|---|---|---|
| Critical | School-approved contextualized TLE and applicable grading policy | Approved versioned memo/workbook, independent golden calculations, screen/Excel/parent parity, no rewriting historical reports |
| Critical | All eight roles and tenant isolation | Synthetic/staging endpoint matrix, no cross-tenant/role access, school deletion safeguards |
| Critical | Legacy Render database dependency retirement | Read-only configuration/worker/migration/backup inventory and operator-authorized archival before deletion; expiry 2026-12-11 was previously reported |
| Critical | Off-site recovery | Retrieve stored encrypted bytes independently, verify digest, restore to isolated database, verify app and official reports, record RTO/RPO |
| Critical | Offline persistence | No lost accepted or pending operations under disconnect, restart, conflict, logout and version update |
| High | Security hardening | Review 16 mutable function search paths; least privilege; enforced CSP; MFA/step-up; privacy impact and breach procedures |
| High | Infrastructure | Always-on plan and capacity justified by measurements; no billing changes without owner approval |
| High | Device testing | Physical iPhone/iPad/Android and Chromium/WebKit/Firefox; execute skipped WebKit sync/isolation/concurrency |
| High | Load tests | Isolated 2k/6k/20k/100k learner scenarios, p95 latency, accepted record integrity, resource saturation and cost |
| High | Independent academic validation | ECR grading/rounding/transmutation/honors, SF1/SF2/SF9/Form 48, ARAL/guidance, attendance/DTR exceptions |
| Medium | Database optimization | Reinspect 111 foreign-key and 32 unused-index advisories; query plans before changes |
| Medium | Unified UI and accessibility | All role journeys, WCAG 2.2 AA, mobile scrolling, dialogs, status and error clarity |
| Medium | Operational telemetry and intelligence | Actual latency/error/backlog/restore metrics, explainable SARDO/exception policies, AI privacy review |
| Medium | Architecture | Versioned tenant curriculum configuration in existing authorities; dependency-driven legacy retirement; no parallel engines |
| Low | Feature polish | Only after safety, accuracy, recovery and capacity gates |

Do not publish 95% maturity, deploy a partial candidate, bypass CI or change live school records. Require current baseline, exact-head CI, isolated staging, migration/recovery checks, physical-device and policy evidence for applicable gates; recheck production head before any merge. Keep unresolved work explicitly identified.

## Dependency gate follow-up
The initial candidate passed 13/14 workflows; the dependency gate failed on GHSA-2756-j7rr-9464 / CVE-2026-59972 (unzipper <=0.12.3). Pin the patched published 0.12.5 release and its required fs-extra 11.3.1 dependency without downgrading ExcelJS or weakening npm audit. Package metadata and SHA-512 lock entries cross-checked against published package metadata and multiple public lockfiles; local registry unavailable. Reproducible install, audit, streaming reader round-trip, and full exact-head CI remain required. The fix is candidate-only pending evidence.

## Integrated assurance batch
- Migration 124: 16 inspected application functions receive explicit search paths, no privilege escalation, no changes to applied migrations or data. Test clean and upgraded PostgreSQL before release.
- Backup: independent HTTPS signed GET readback, bounded exact-length streaming, SHA-256 comparison, no redirects or overwrite of local verified archive; existing workflow restores the verified download when configured. Otherwise explicitly local evidence only. Owner must provide matching signed read access; full RTO/RPO remain unverified.
- Reliability/performance: constant-memory aggregate latency histogram, p50/p95/p99 upper bounds and overflow count, actual observation window duration; no PII or fabricated percentiles. These metrics are not a capacity test.
- Rechecked legacy Render free database expiration: 2026-12-11 07:56 UTC; do not delete or allow retirement based solely on the primary database identity. Inventory runtime/maintenance credentials and legacy recovery copies separately.
- Security dependency gate passed on 5130e6a. New exact-head CI still mandatory; no prior passing workflow substitutes for combined verification. Physical devices, authoritative school curriculum, privileged MFA rollout, realistic isolated load, independent external recovery and any paid always-on plan remain release prerequisites. No destructive operation or production mutation authorized by this candidate.

## Consolidated candidate evidence, 9 December 2026 (Asia/Manila)

PR #464 is the release vehicle. The repository head changed during validation. The consolidated branch incorporates PR #464 head `3d3a46df289fd32c271d228d0b52a67d976dfa8f` and the separate production hotfix `30c94e69dc605e195e4aba46e4787545f754b046` from PR #467. PR #466 navigation changes were recovered into this branch. The retained service worker is `attendigo-v566-production-assurance`, and migration 124 is the latest candidate migration. GitHub reported 23 successful jobs and one skipped staging smoke job on `3d3a46df`. Those jobs apply to that remote revision.

| Requirement | Status | Evidence and scope |
|---|---|---|
| QR monitor and release contract | Implemented and Verified | The old assertion pinned the v565 worker, and an outdated test DOM prevented the schedule from rendering. The remote QR fix and candidate asset contract cover Philippine time, refresh and post-close state. The existing School Admin workspace and permissions remain authoritative. |
| ECR, SF9, and reporting policy already approved | Implemented and Verified | Independent 20/50/30 term references, explicit zero versus missing scores, transmutation and three-term averages. Scope includes regular and mixed-program fixtures, subject changes, ARAL and guidance exclusion, signatories, SPJ TLE and Journalism, Advanced English exclusion, and screen/Excel/parent mapping. |
| Unresolved contextualized SPJ TLE and general-average policy | Blocked | The existing report safeguard withholds the result. The school-approved rule, effective period and authoritative reference workbook are required. |
| Attendance, personnel DTR, OB, Leave, and Form 48 | Implemented and Verified | Isolated PostgreSQL checks covered duplicate and concurrency protections, half-day coverage, authorized amendments, suspension, missing scans, no next-day timestamp carryback, and tenant boundaries. Assignment-aware leave coverage uses the existing timetable and skips non-teaching staff without applicable assignments. |
| Scoped security and dependency hardening | Implemented and Verified | Current-password confirmation for school deletion and permanent recovery erasure, deletion preview tied to its active platform session, transactional audit, scoped geolocation, and ExcelJS compatibility with `unzipper` 0.12.5. A clean npm audit reported zero advisories at verification time. |
| Full ASVS Level 2, stronger CSP rollout, privileged MFA and legal review | Blocked | The candidate covers scoped controls. Full assessment, staging CSP evidence and privileged enrollment/recovery policy and acceptance are open. |
| Offline receipt integrity and browser persistence | Implemented and Verified | Student QR and ECR draft receipts bind account, school, operation, type, successful outcome and digest before dequeue. Verified interrupted acknowledgments, mismatched operations, account/tenant restrictions, encrypted queue persistence, cold reopen and real browser sync on isolated Chromium and WebKit. Competing attendance writes roll back without an accepted receipt. |
| Physical devices and operational offline acceptance | Blocked | Physical iPhone, iPad and Android camera, restart, background/resume and connected pilot validation remain open. |
| Database migration and maintenance selector | Implemented and Verified | Clean PostgreSQL 16 and PostgreSQL 17 upgrades from production and staging source revisions; all 16 function paths pinned and synthetic state preserved. Staff password reset follows the existing authoritative primary selector and refuses an unconfigured Supabase primary. |
| Live database advisories, workload plans and legacy retirement | Blocked | The legacy Render expiration was previously reported for 11 December at 15:56 Manila time. Live Supabase ledger/advisories, Render runtime/worker connection inventory, actual hosted query plans and legacy recovery copies need read-only operator access. Direct-target legacy maintenance utilities remain visible in the runbook. |
| Recovery drill | Implemented and Verified | Synthetic HTTPS upload, independent download, SHA-256 verification and authenticated isolated restore preserved all 121 applicable migration rows. The native archive tests also verified SF2 bytes and checksums, database-backed photos, rejection of an incorrect key, and refusal to overwrite an occupied target. |
| Production backup schedule, recovery-point objective and service recovery | Implemented but Unverified | The candidate production workflow requires signed read access and restores the retrieved archive. The most recent observable successful scheduled run came from the default branch's older workflow. Production credentials, secret rotation, storage retention, default-branch workflow reconciliation and an operator-observed production restore are required. The daily cadence does not establish a one-hour RPO. |
| Authenticated class QR entry capacity | Implemented and Verified | The four requested synthetic learner volumes completed with the production-sized connection budget and the existing HTTP route, as measured below. |
| Commercial mixed-load readiness and resilience | Blocked | Lunch redemption and reconnect burst p95 exceed 500 ms. Combined school gate, classroom, grade encoding, report generation and interruption workloads remain unverified at commercial load. |
| Explainable alerts and System Health | Implemented and Verified | Existing deterministic attendance and reporting rules remain authoritative. The existing Health console surfaces measured latency percentile upper bounds, overflow and request samples. PostgreSQL tests observed incident detection, deduplication, acknowledgment and recovery. |
| Broader intelligence, eight-role visual acceptance and accessibility | Blocked | School portal flows and representative Super Admin diagnostics were exercised in browser automation. Complete role-by-role WCAG 2.2 AA acceptance, all production notifications and broader predictive/diagnostic enhancements remain open. |
| SF1 visual Help | Implemented and Verified | The SF1 guide uses feature-specific authorization and selector checks. The navigation event can advance the current step only once. The coach controls and highlight stay inside the open import dialog, and exiting the guide returns focus to the import workflow. |
| Exact GitHub CI, Render staging acceptance and production release | Blocked | GitHub HTTPS read access worked, but the configured authenticated token returned HTTP 401 and Git could not authenticate a push. At last observation, Render staging served v564 and production served the separately merged v565 leave hotfix. No v566 merge or Render deployment was made from this workspace. |

The previous weighted assessment was **76.95%**. A new category or overall maturity score requires independently verified staging, operational, physical-device, policy and recovery evidence. The target remains 95%.

### Isolated performance results

PostgreSQL 17, four application pool connections, 64 concurrent authenticated requests, 40 learners per class, 2,000 learners per school. Each entry used the existing online class QR endpoint. The harness confirmed a fresh committed check-in and one accepted attendance event for every submission, and sampled safe repeats per school. DB round trip includes connection waiting and the `SELECT 1` probe.

| Learners | Schools | Accepted | API p50 / p95 / p99 (ms) | DB probe p95 (ms) | Peak app memory (MiB) | App CPU (s) | Requests/s |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 2,000 | 1 | 2,000 | 208.8 / 453.4 / 523.9 | 88.5 | 164 | 6.25 | 255 |
| 6,000 | 3 | 6,000 | 173.6 / 235.6 / 279.7 | 66.8 | 212 | 10.41 | 356 |
| 20,000 | 10 | 20,000 | 179.3 / 261.7 / 303.6 | 59.9 | 275 | 33.70 | 341 |
| 100,000 | 50 | 100,000 | 190.3 / 284.7 / 405.6 | 55.8 | 442 | 176.95 | 315 |

All four pool connections were in use at peaks, and up to 61 pool requests waited. The 128,000 first attempts produced zero missing or duplicate accepted records. A sampled check-in lookup used the existing index in 0.139 ms on loaded synthetic PostgreSQL. Live index and resource changes remain dependent on production measurements.

Separate isolated checks verified 100, 500 and 1,000 concurrent staff lunch redemptions at p95 **667, 2,261 and 3,722 ms**, respectively. The 500 ms release gate remains open for both staff lunch and mixed reconnect load.

### Reconnect optimization follow-up

Five paired runs per pool size compared `0b1102e8` and the optimized candidate on the same disposable PostgreSQL 16 instance. Each run sent 100 conditional snapshots, 100 database-backed reachability probes, 50 committed student QR replays and 50 new legacy gate observations at once. The browser and wire contracts still use the v566 service worker namespace. The performance changes reuse Manila date formatters and the public signing key, reduce school-scoped snapshot queries, avoid write locks for committed QR receipts and combine each gate observation with its audit insert.

| Database connections | Baseline median p95 (ms) | Candidate median p95 (ms) | Candidate range (ms) |
|---:|---:|---:|---:|
| 4 | 798.2 | 661.0 | 581.3–682.0 |
| 12 | 701.5 | 554.2 | 539.2–727.5 |

At four connections, median snapshot p95 was 665.5 ms, reachability 199.7 ms, QR replay 532.0 ms and gate reconciliation 462.8 ms. Every paired run preserved one receipt, one QR check-in and 51 distinct gate observations with 51 matching audit entries. There were zero fabricated DTR punches, duplicates or losses. Synthetic PostgreSQL and browser evidence improves confidence in offline readiness and integrity. The prior weighted score remains the operational baseline until hosted acceptance, external recovery, device and academic evidence support a rescore.

Five subsequent paired four-connection trials compared `dfc52a8d` with the batched snapshot reads using the same memorandum fixture and reconnect workload. Median p95 went from **697.0 ms to 629.6 ms**, and median teacher snapshot p95 went from **706.3 ms to 637.8 ms**. Candidate p95 ranged from 602.9 to 661.4 ms. All runs preserved the expected receipts, gate observations and audit entries. The 500 ms gate remains open.

Two paired staff-lunch trials per pool size compared `9ca5c82b` with a shared challenge-row lock. With four database connections, median p95 fell from **766.5 to 504.5 ms** at 100 redemptions, **3,114.5 to 2,109.0 ms** at 500, and **5,685.5 to 3,971.5 ms** at 1,000. The 24-connection comparison at 1,000 went from **3,146.5 to 2,429.0 ms**. All valid redemptions were committed once, and the cross-campus and cross-department probes were denied. The production connection budget was not changed. The 500 ms staff-lunch gate remains open.

The release branch runs the existing PR regression workflows against the SHA of each push, including the school memorandum workflow. Require a successful `AttendiGo production assurance candidate` run for the SHA at the head of PR #464, as well as the normal PR checks. The hosted staging gate still requires authoritative Render deployment evidence for that SHA, an isolated staging database and the authenticated staging checks. Production recovery uses the existing private bucket and requires a matching checksum and successful isolated restoration.

## Hosted staging follow-up, 10 December 2026 (Asia/Manila)

The earlier candidate `13ac4d63` passed 26 applicable exact-head CI jobs and the [independent production backup recovery run](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48312534156). The archived public schema restored with 125 migration ledger rows. Migration 124 was pending in that source archive. Render deployment `dep-dcclpis0916s7386terg` staged merge `fd14adc30e6bff922e1d406048ba7bc067b61306` with an identical Git tree, and staging served its service worker. The operator reported migration 124 applied and all 11 hosted staging workflows passed for that deployment. The [public staging smoke](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48316840450) covered Chromium and WebKit, login, offline shell and anonymous access boundaries.

The current PR integrates the base branch through `c2db31bb` and keeps the role-scoped School Admin operations dashboard, QR register filters, assignment-aware leave, patched ZIP dependencies, and the earlier assurance work. It adds eight reviewed workspace walkthroughs to the shared Help Guide and updates the service-worker cache namespace after the base branch's v574 assets. The prior hosted and recovery evidence stays scoped to its recorded SHA and deployment. Authenticated hosted role acceptance and the remaining operational, device, policy and performance gates still require evidence before production promotion.

Eight paired four-connection runs of the 300-request reconnect workload measured a median p95 of **558.0 ms before and 516.3 ms after** the school and student session activity update improvement. The optimized p95 ranged from 473.6 to 608.9 ms. Each run preserved the expected QR check-in, receipt and 51 gate observations with matching audit entries, with zero losses, duplicates or fabricated DTR punches. The stale-session cases still advanced their activity timestamp. Recent sessions issued zero activity update queries during the burst. The 500 ms performance gate remains open.

The authenticated staging runner uses the checked-out worker digest, eight dedicated accounts, role-scoped Help Guide controls, and seven offline school sessions to verify native cold reopen, in-place reconnection, and sign-out revocation. Supply `STAGING_SCHOOL_CODE` and `STAGING_ACCOUNTS_JSON` through the operator's secret store. A staging run is specific to the worker it verifies. On 10 December, the public staging service served the prior v566 assurance worker and production served the v574 role dashboard worker.

The updated authenticated staging runner completed against a disposable PostgreSQL 17 fixture in Chromium. All eight accounts opened their role-scoped walkthroughs. All seven eligible school accounts reopened the native portal offline, reconnected in place, and lost the local authorization lease on sign-out. The production-code head `032282d5` passed [26 applicable GitHub CI jobs](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48358917582). The 1,863 passing local tests excluded three official Annex E checks that require the pinned master PDF.

The [fresh independent production backup drill](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48358943251) passed encrypted object readback, checksum, isolated PostgreSQL 17 restore, aggregate integrity and migration-lineage checks. The restored archive contained 125 ledger rows, and only migration 124 was pending. The drill's scope covers the application public schema. A one-hour production recovery point and provider-level recovery still require operational evidence.

## Consolidation reassessment, 10 December 2026 (Asia/Manila)

Hosted staging subsequently served the exact worker bytes of `f71b3009`. A rerun passed the public stage check and completed all 11 workflows for that staged merge. The new work stays on PR #464. The production branch stayed on `c2db31bb`. The browser and both GitHub credentials could not change production branch protection. [Public staging check](https://github.com/sajetarios/student-attendance-tracker/actions/runs/48363640777)

Four paired department-lunch trials compared the `0fc9379d` control with the consolidated route on disposable PostgreSQL using a four-connection pool. Median p95 moved from **714.5 to 415 ms** at 100 simultaneous redemptions, **2,349.5 to 1,831 ms** at 500, and **4,356 to 3,088 ms** at 1,000. The observed 100-scan candidate runs ranged from 391 to 661 ms. All valid redemptions committed exactly once in the harness. The 500 ms commercial gate remains open. The route retains the same locks, policy decisions, idempotency constraints and server time. Settings and policy reads are batched, and each event, redemption and audit record commits atomically.

The new System Health recovery reader recognized the independently verified production workflow run from GitHub and exposed its application public schema scope. A disposable PostgreSQL rehearsal covered failure notification deduplication, a provider outage, and clearing the incident after verified recovery. Primary database selection, last-known backup evidence, and the form submission boundary now share the existing authorities recorded in the checklist.
