# AttendiGo authoritative architecture registry
Baseline inspected: production commit de366f913085f5fbd954a3012595a4dd9815c4fd (2026-12-05). Reinspect current code before edits; update this registry when ownership changes. The following supplemental inventory is a source review, not a certification of all workflows.

| Domain | Existing authoritative records / implementation |
|---|---|
| School, staff, login | schools, school_users, auth-routes.js, auth-middleware.js, role-permissions.js |
| Subject catalog | school_subjects, migration 016, /api/subjects in server.js, subject-management-routes.js |
| Department | school_departments, migration 013 |
| Section registry | school_sections, migrations 041 and 065, section-identity.js |
| Learner identity | students, student-management-routes.js, SF1 import |
| School year, enrollment, movement | school_years, student_enrollments, student_movements, migration 010, academic-routes.js |
| Special programs | special_program_types, student_special_programs, migration 011, special-program routes |
| SHS academic scope | school_academic_levels, shs_year_curricula, shs_learner_paths, migration 066 |
| Timetable, teacher and adviser assignment | class_periods, teacher_period_assignments, class_adviser_assignments, scheduling/department routes |
| Class attendance | attendance_events, manual attendance, class finalization, class QR, attendance reconciliation |
| SF2 | sf2_submissions, sf2-routes.js, sf2-master-export.js |
| ECR | jhs_class_records, jhs_grading_rules, migrations 118 and 121, jhs-ecr.js |
| SF9 | submitted ECR grades, sf9_adviser_comments, sf9_attendance_months, sf9-report.js |
| Parent | parent_student_links, guardian routes, sf9_parent_reports, sf9_parent_receipts, sf9-parent-review.js |
| DTR, OB, leave, suspension | existing gate/DTR services, staff exception routes, suspension-policy.js |
| Offline | existing authorization leases, receipt ledger and sync; unified-offline-first-release-acceptance.md |
| Release and recovery | docs/jhs-release-readiness.md, docs/PRODUCTION-READINESS-AND-RECOVERY.md, scripts/migrate.js, existing CI and Render |

## Boundaries
The ECR consumes existing subjects, enrolled learners and teacher assignments; SF9 is a derived report, not an independent grade-entry ledger. Parent snapshots are versioned records with immutable acknowledgment history. Do not create a competing catalog, enrollment workflow or report system. Stable subject references must preserve legacy names, scores, revisions and submitted grades. Historical transfer, schedule deactivation, subject rename and same-named cross-department subjects require explicit compatibility checks. Verify approved program and MAPEH treatment; do not invent curriculum rules. Preserve official grading weights and separate projections.

## Required acceptance cases for the academic release
- Subject rename/reuse, existing grades and rules, unmatched or multiple legacy candidates, tenant and department scope.
- Learner section transfer and inactive schedules; historical records retained and safely accessible.
- Missing scores vs actual zero; one official calculation; what-if ST2 omission cannot be submitted.
- One SF9 result for screen and Excel; draft/partial distinction; approved special-program and MAPEH mappings; no silently chosen duplicate grades.
- SF2 reconciliation, approved calendar and attendance version; retain all existing parent reports and receipts.
- Existing school administration, staff attendance, OB, leave, suspension, gate, QR/manual attendance and offline smoke checks.
- Future/closed school years require versioned policies, not automatic reuse of a 2026 rule.

Treat these as release gates, not as a claim that all are implemented or tested.

## Academic and offline integration inventory

| Capability | Current authority and dependency | Authorization boundary | Offline disposition / required evidence |
|---|---|---|---|
| ECR class list, activity scores and submission | jhs-ecr.js; active school year, enrollment, class_periods, teacher_period_assignments; jhs_class_records; public/jhs-grade-policy.js | Assigned teacher writes; department head confirms rule within department; adviser roster only when assigned | Online-only API currently. A disconnected write must not be treated as saved or queued. Future draft support requires scoped encrypted snapshots, rule version, revisions, outbox receipts and server revalidation. Submission remains online. |
| Grade calculations and projection | public/jhs-grade-policy.js is shared with the server; confirmed weights and workbook rounding | Official results from saved scores and applicable rules; projections never submit | Pure calculation can run without network when supplied valid data; this is not offline grade encoding. Test missing vs zero, official vs what-if and rule staleness before enabling drafts. |
| SF9 preview, print and workbook | sf9-report.js; submitted ECR records, current submitted SF2, school document branding; school_users for unique active Principal and authenticated adviser; existing School Admin Form 48 school head name/position from getSchoolForm48Defaults, not a separate SF9 setting | Assigned adviser for active enrolled learner; tenant-scoped queries; only School Admin edits school signatories | Online-only; preview and workbook use the same printed name and designation. Missing/ambiguous head or conflicting named accounts stay unassigned; missing position is disclosed, not guessed. Draft output does not imply approval or issuance. Curriculum warnings and unmapped subject details remain adviser-only and are excluded from printed/PDF and Excel drafts; pending averages remain withheld. |
| Parent grade review | sf9-parent-review.js; versioned parent reports and receipts | Approved linked guardian and server confirmation | Publication and acknowledgment require online authorization; test existing parent portal and receipt history. |
| Gate, teacher/student attendance | offline authorization lease, scoped snapshots, offline sync, receipts and attendance reconciliation | Signed identity/device grants; server rechecks tenant, role, schedule and operation | Existing offline design; reverify native iOS/iPadOS cold reopen, replay, conflicts and revocation on exact candidate. |
| Calendar, timetable and DTR | suspension-policy.js, scheduling and Form 48 reconciliation services | Existing principal/DH/teacher/gatekeeper scopes | Only provisioned, authorized offline data is eligible; verify current policy and last sync. No offline privileged approval. |
| Other dashboards, toolkit and reports | Existing role shell, classroom activity routes, report generators | Existing role and feature grants | Offline behavior is unverified for individual new tools; do not advertise it until tested. Live activities, account and permission changes require server confirmation. |

### Pending architecture reconciliation

- ECR records and rules still contain subject-name keys. Resolve them against stable existing catalog identifiers using tenant-scoped, read-only reconciliation first. Ambiguous mappings must remain reviewable; preserve historical names, prior submissions and revisions. No migration in this initial candidate.
- Staging and production must run the exact intended code and their own databases before comparing authenticated behavior. A passing synthetic backup test does not prove restoration of a production backup.
- Verify all eight roles, browser/device acceptance, existing attendance and DTR exception logic, offline sync and official academic reports on the candidate. Do not treat this inventory as completion of the requested comprehensive refinement.

### Recovered integrity changes (candidate only)

- Selectively reconcile #388 authentication and transaction safety, #379 legacy QR capture reservation, and #447 authorized parent report history on the current branch. Do not merge stale branches wholesale. Current traffic, session and synchronization controls remain in place.
- Existing guardian links and immutable receipt rows remain authoritative; only the newest report may receive a new acknowledgement, while a linked parent can revisit their own acknowledged reports.
- Legacy encrypted QR captures are inserted atomically and cannot be overwritten by duplicate scans or case variants. Existing queued IDs are retained. Revalidate on actual browsers, including iPadOS.
- No schema or production data changes in this candidate. Broader subject-key migration, offline academic drafts, full role acceptance and production recovery evidence remain release gates.

### Academic identity compatibility (no schema rewrite)

- The catalog ID, valid same-department period links and audited prior names form a shared evidence index for ECR and SF9. ECR retains a uniquely resolved historical database key and uses the existing record revision; it does not create a new grade record just because a subject was renamed. New records use the canonical name. Duplicate or reused aliases fail closed and require review. Writes acquire a shared lock on the catalog row to coordinate with renames.
- SF9 reconciles term values for the same uniquely identified catalog subject. Duplicate submitted values remain reviewable instead of being arbitrarily chosen. Subject labels and historical aliases are presentation evidence, not a separate academic catalog. Regular parent snapshots consume the same reconciled submitted entries; prior acknowledged versions remain immutable.
- The recovered aggregate-only script `scripts/reconcile-academic-subjects.sql` was executed read-only on production and staging: one production class record and one confirmed grading rule each had one candidate; three staging records each had one candidate. This is point-in-time evidence and not permission to rewrite history. Re-run before any future stable-ID schema migration.
- Explicitly retain the existing JHS workbook calculation; malformed inputs return incomplete instead of generating misleading grades. A teacher cannot change the assessment component or maximum for an activity containing scores of historical non-enrolled learners. Further policy/versioning and historical transfer access remain open.

### Comprehensive refinement & unified offline ECR drafts (Migration 122)

- **Additive migration `122_comprehensive_refinement_offline_and_policy_guards.sql`**: extends `offline_sync_receipts.operation_type` with `'JHS_ECR_ACTIVITY'` and `'LUNCH_OFFLINE_QR'` (using `NOT VALID` to avoid full-table validation locks against any historical rows while enforcing immediately on all new/updated rows), replaces `personnel_suspension()` and `learner_suspension_days()` so multi-day mid-day `suspension_start` applies only on `effective_date`, adds academic reconciliation and hot-query indexes (`audit_logs_subject_renamed_idx`, `sf9_parent_reports_school_student_idx`), and reaffirms fail-closed RLS / `anon`+`authenticated` privilege revocation.
- **Unified offline ECR draft encoding**: `GET /api/offline/snapshot` (`TEACHER`) includes bounded, role-scoped `jhsEcr` classes, deduplicated standard weights, revisions, activities, and exact active-year `ENROLLED` rosters. Draft activity saves queue through `public/offline-attendance.js` (`JHS_ECR_ACTIVITY`) encrypted with per-account non-extractable AES-GCM keys and synchronize to `POST /api/jhs-ecr/record` with `operationId` idempotency (`offline_sync_receipts`), `policyVersion`, and optimistic `revision` checks (`409 REVISION_CONFLICT` moves to `REVIEW` without overwriting server data). Official grade submission (`submit: true`) remains strictly online-only and is rejected server-side if sent on an offline draft.
- **Academic & SF9 parity**: `jhs-ecr.js` includes MATATAG MAPEH component learning areas (`Music and Arts`, `Physical Education and Health`), `EsP`/`Edukasyon sa Pagpapakatao` aliases, `G7`–`G10` suffix normalization, and `department_id IS NOT NULL` catalog scoping. `department-routes.js` reconciles `class_periods.subject_id` on cross-department moves so ECR never hits an unrecoverable `409`. `sf9-report.js` supports unified MAPEH General Average when split components are not used, adds `gmrc`/`epp` aliases, computes learner age in `Asia/Manila`, uses canonical `progress.areas` in regular JHS parent-shared reports, and blocks parent sharing on any term-scoped `progress.review` conflict across all sections. `sf9-parent-review.js` preserves linked guardian read access to previously acknowledged historical reports even after learner graduation/deactivation.
- **Personnel DTR, OB, Leave, Suspension & Security hardening**: `server.js` configures `trust proxy = 1`, HSTS over HTTPS, staff-only `GET /api/school/entitlements`, `PRINCIPAL` parity on `GET /api/students`, and graceful shutdown of `parentPushWorker`/`smsWorker`/`pool`. `auth-middleware.js` throttles `last_seen_at`/`last_used_at` writes to 5-minute intervals under Supabase connection pooling. `auth-routes.js`, `account-routes.js`, and `student-routes.js` enforce rate limiting, lockout tracking, same-password rejection, atomic transactions, and sanitized error logging across all password-change and student-reset endpoints. `manual-attendance-routes.js` excludes cancelled and unaccepted provisional coverage and rejects invalid calendar dates. `cloud-sync-routes.js` blocks IPv4-mapped IPv6 and `.internal`/`.local`/`.localhost` SSRF targets with `redirect: 'error'` and sanitized 502 errors. `academic-routes.js` enforces strict UUID/calendar-date validation and safe rollback. `staff-gate-dtr-review-routes.js` excludes `OFFLINE_DEVICE_SIGNED_CAPTURE` from `TRUSTED_SERVER_GATE` and blocks full-day suspended personnel from gate-to-DTR promotion. `ob-dtr-remarks.js` uses verified `effectiveObEndAt` (`GREATEST(ends_at, completion_at)`) across pairing and review flags. `form48-calculations.js` allows exact-boundary `_OUT` punches at noon suspension cutoffs and validates `resumption` schedules. `suspension-policy.js` scopes multi-day mid-day cutoff to day 1 in `planPolicy`, `project`, and `correctPolicy`. `scripts/migrate.js` gates legacy ledger checksum mismatch throws behind `strictLedger` (`ATTENDIGO_STRICT_MIGRATION_LEDGER=true`) while always failing closed on tampered `REQUIRED_MIGRATIONS`.

### Unified Offline Feature Classification Matrix

Every active module is explicitly classified under the single unified offline architecture (`public/offline-attendance.js`, `public/sw.js`, `offline-sync-routes.js`, `offline_sync_receipts`):

| Feature / Workflow | Classification | Authoritative Boundary & Offline Behavior |
|---|---|---|
| JHS ECR target-grade & transmutation math (`public/jhs-grade-policy.js`) | **Fully operational offline** | Pure deterministic calculation with confirmed/default weights; never submits or alters official records. |
| Offline shell navigation, light/dark appearance, offline-sheet & welcome tools | **Fully operational offline** | Cached by `sw.js` (`attendigo-v560-comprehensive-enhancement`); account-scoped isolation via `offline-account-guard.js`. |
| Gatekeeper learner & staff QR badge scanning (`gate-offline.html`, `GATE_OFFLINE_QR`) | **Available offline with queued synchronization** | Signed offline lease + encrypted IndexedDB outbox; syncs to `POST /api/offline/sync` with `OFFLINE_DEVICE_SIGNED_CAPTURE` review boundary (never promoted automatically as `TRUSTED_SERVER_GATE`). |
| Teacher manual class attendance (`offline-sheet.html`, `MANUAL_ATTENDANCE`) | **Available offline with queued synchronization** | Role-scoped snapshot + encrypted outbox; revalidated on server against active schedule, coverage acknowledgment, and suspensions. |
| Student classroom QR check-in (`student-qr-offline.html`, `STUDENT_CLASS_QR`) | **Available offline with queued synchronization** | Atomic IndexedDB reservation (`student-qr-offline.js`) + encrypted outbox; server verifies signed token, schedule, and enrollment. |
| Teacher JHS ECR draft score encoding (`JHS_ECR_ACTIVITY`, `submit: false`) | **Available offline with queued synchronization** | Scoped `jhsEcr` snapshot + encrypted outbox; syncs with `operationId` idempotency and optimistic `revision` (`409` → `REVIEW` state without overwriting server). |
| Staff schedules, learner rosters, school memoranda, Parent & Student cached attendance history | **Read-only offline** | Hydrated from bounded per-account encrypted snapshot (`GET /api/offline/snapshot`); UI discloses offline/cached state and preserves banner across reconnect attempts. |
| Official ECR grade submission (`submit: true`), SF9 generation/sharing, Parent grade acknowledgment | **Online-only (authoritative approval/reporting)** | Server-enforced; disconnected attempts fail closed with explicit offline guidance and never show false confirmation. |
| DTR/Form 48 finalization, OB/Leave filing & approvals, School memoranda & suspension directives, Lunch QR confirmation | **Online-only (authoritative approval/security)** | Requires live server time, GPS/authority verification, and immutable approval audit trail. |
| Account creation, role/permission changes, password changes/resets, Platform/Super Admin governance, Cloud Sync config | **Online-only (security boundary)** | Requires live session cookie/bearer authentication, rate limiting, and atomic server state. |

### Electronic Class Record UI/UX & Shared Submission Readiness Enhancement

- **Scope & preserved authorities**: Enhances `public/jhs-grade-policy.js` (`?v=identity-integrity-2`), `jhs-ecr.js`, `public/jhs-ecr-ui.js`, `public/jhs-ecr-portal.css` (`?v=7`), and `public/jhs-ecr-register.css` (`?v=19`) within the unified `#ecrView` / `#sf9View` workspace without introducing parallel grading engines, duplicate catalogs, new database tables, or hardcoded grading weights.
- **Single authoritative validation**: `evaluateSubmissionReadiness()` in `public/jhs-grade-policy.js` is shared by both `jhs-ecr.js` (`GET /api/jhs-ecr/record` readiness payload and `POST /api/jhs-ecr/record` submit guard) and `public/jhs-ecr-ui.js`. It enforces valid enrollment, confirmed grading configuration, required policy components, valid max scores, complete learner score entries (explicitly treating `0` as a valid completed score), and calculated term grades while distinguishing completed, incomplete, and inapplicable requirements. Frontend indicators cannot bypass server submission validation, and unconfirmed local/offline drafts never display as server-confirmed `Ready to submit`.
- **UI/UX, enrollment diagnostics & offline clarity**: Compact Inter-typed AttendiGo blue header with meaningful statuses (`Draft`, `Ready to submit`, `Submitted`), 3 single-row component cards fed from `r.weights`, collapsible `Submission readiness` panel with dynamic progress indicator and in-page clickable missing-component chips (removing the redundant `Open assessments` button and bulky `Before submitting term grades` block), responsive two-tier mobile `.record-nav` tabs with 124px sticky-topbar clearance (`<= 860px`) preventing icon/pill overlap, refined student roster rows (tabular numbering, AttendiGo-harmonized initials avatars, clean two-line surname/given-name typography without trailing commas across Grade Sheet, Score Editor, Term Grades, and Submitted Grades), read-only aggregate `enrollmentDiagnostics` with categorized connectivity/permission/sync/server error states and automatic refresh on reconnect/visibility, session-persistent `Whole class` / `Group by sex` segmented controls, Grade Sheet prioritized above the fold with component-grouped sticky headers and sticky Learner/Term Grade columns, and explicit 4-state sync status (`Saved locally`, `Pending synchronization`, `Synchronized`, `Synchronization failed`).
- **Required cross-module regression tests**: `tests/ecr-ui-enhancement.test.js`, `tests/jhs-ecr.test.js`, `tests/jhs-shared-grade-policy.test.js`, `tests/sf9-reports-navigation.test.js`, `tests/sf9-progress.test.js`, `tests/academic-api-resilience.test.js`, and `tests/comprehensive-refinement-20261205.test.js`.



