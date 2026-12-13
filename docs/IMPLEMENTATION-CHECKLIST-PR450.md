# AttendiGo PR #450 Comprehensive Enhancement — Persistent Implementation Checklist

**Branch:** `release/comprehensive-refinement-20261205`  
**Pull Request:** https://github.com/sajetarios/student-attendance-tracker/pull/450  
**Target Production Branch:** `fix/render-login-landing` (baseline `de366f91`)  
**Staging Branch:** `staging/school-day-dry-run-20261120` (baseline `4ef999e2`)  
**Updated:** 2026-12-05

Use this checklist to resume work accurately across sessions without duplicating architecture, losing production fixes, or skipping release gates.

---

## 1. Prior Branch & PR Reconciliation Disposition

| PR | Branch | Disposition | Notes |
|---|---|---|---|
| **#450** | `release/comprehensive-refinement-20261205` | **Active consolidation branch** | Base commits `044e47bb`, `535163ce`, `c99c63ff`; fixed CI regression in `tests/jhs-shared-grade-policy.test.js`. |
| **#447** | `release/academic-record-continuity-20261205` | **Selectively reconciled** | Workbook rounding, Tuvera SPJ rows, SF2 monthly totals, `reconcile-academic-subjects.sql`, and parent history continuity already in prod/#450. `sf9-tle-policy.js` held pending verified school-issued policy (per `AGENTS.md`). |
| **#388** | `audit/attendigo-live-integration-20261201` | **Selectively recovered** | Auth/password/rollback hardening already in `535163ce`. Recovering `private-report-files.js`, `attendance-write-integrity.js`, `profile-photo-routes.js` rollback safety, `sf2-routes.js` single-client prep & eager DDL removal, `scripts/migrate.js` single-client preflight lock, `scripts/verified-database-backup.js` atomic publish & strict empty-target restore, `public/offline-attendance.js` eventId acknowledgement check. |
| **#379** | `work/offline-reliability-v490` | **Recovered** | Atomic IndexedDB reservation in `student-qr-offline.js` and `verifiedOwner` retry/backoff in `offline-attendance.js` preserved on `#450`. |
| **#336** | `enhancement/performance-traffic-ui-20261126` | **Recovered + extended** | Bounded SW precache and jittered `scheduleNotificationPoll` already in `#450`; adding search debounce (`universal-notifications.js`) and reconnect backoff (`offline-dashboard-runtime.js`). |
| **#382** | `feat/offline-lunch-qr-attendance` | **Deferred / review-gated** | Held by explicit PR deployment policy requiring independent physical-device camera + GPS acceptance; touches 15 heavily evolved files and collides on migration `109`. Do not blindly merge. |
| **#383** | `audit/attendigo-offline-readiness-20261130` | **Obsolete baseline (`main`)** | Targets 8-migration `main` baseline; superseded by `#388` and `#450`. Do not merge. |

---

## 2. Workstream Checklist

### A. CI Baseline & Release Safeguards
- [x] Fix `tests/jhs-shared-grade-policy.test.js` version assertion against actual HTML asset version.
- [x] Create persistent checklist (`docs/IMPLEMENTATION-CHECKLIST-PR450.md`).
- [x] Update `docs/architecture-authorities.md` with all API, permission, migration, and offline ECR draft changes.

### B. Security, RBAC & Backend Integrity
- [x] Configure `app.set('trust proxy', 1)` in `server.js` so IP rate limiting keys per client behind Render proxy.
- [x] Emit `Strict-Transport-Security` header on HTTPS requests in `server.js`.
- [x] Restrict `GET /api/school/entitlements` to staff roles (block `STUDENT`, `PARENT`, `DEVICE`).
- [x] Fix `GET /api/students` RBAC mismatch rejecting `PRINCIPAL` despite `students.view.all` permission.
- [x] Harden `POST /api/auth/school/change-password` with rate limiting, `staffBrowserMismatch`, lockout & `recordFailedLogin`, and `rollbackTransaction`.
- [x] Fix `auth-routes.js` `student/login` `Set-Cookie` append semantics and `auth-middleware.js` `must_change_password` branding allowlist.
- [x] Validate UUID `:id` params and replace raw `console.error` with `logSecurityError` in `scheduling-config-routes.js`; fix strict calendar date validation in `staff-gate-dtr-routes.js`.
- [x] Recover PR #388 hardening: `private-report-files.js`, `attendance-write-integrity.js`, `profile-photo-routes.js`, `sf2-routes.js`, `scripts/migrate.js`, `scripts/verified-database-backup.js`.

### C. Academic Subject Identity, ECR & SF9
- [x] Add MATATAG MAPEH component learning areas (`Music and Arts`, `Physical Education and Health`) to `jhs-ecr.js` `learningAreas` and fix `jhs-ecr.js` null-rule guideline attribution and rename-while-open `409` handling.
- [x] Fix `sf9-report.js` unified MAPEH General Average eligibility (preserving MATATAG 2-component consolidation & competing-MAPEH review hold) and block parent sharing on any term-scoped `progress.review` conflict across all sections (not only Tuvera).
- [x] Preserve historical parent access to previously acknowledged SF9 reports in `sf9-parent-review.js` even after learner graduation/deactivation.
- [x] Enhance ECR UI (`public/jhs-ecr-ui.js`, `public/jhs-ecr-register.css`): learner search & missing-score filter, class performance summary strip, explicit unsaved/saved/offline/review/submitted state badges, inline 409 conflict reload recovery, `ArrowUp`/`ArrowDown` + `Ctrl/Cmd+S` keyboard nav, `aria-invalid` validation, dark-mode grade badge contrast, reduced-motion, deduplicated `beforeunload` guard, and upgraded `parent-grade-review.js` table presentation.

### D. Personnel Attendance, DTR, OB, Leave & Suspension
- [x] Additive migration `122_comprehensive_refinement_offline_and_policy_guards.sql`:
  - Fix `personnel_suspension()` and `learner_suspension_days()` so `suspension_start` applies only on `effective_date` (multi-day mid-day suspension fix).
  - Expand `offline_sync_receipts.operation_type` CHECK constraint to include `JHS_ECR_ACTIVITY`.
  - Add targeted performance indexes & re-assert RLS / `REVOKE ALL` from `anon`/`authenticated`.
- [x] Fix `suspension-policy.js` `project()` and `correctPolicy()` multi-day `suspension_start` scoping.
- [x] Fix `staff-gate-dtr-review-routes.js` so `OFFLINE_DEVICE_SIGNED_CAPTURE` is never classified as `TRUSTED_SERVER_GATE`.
- [x] Check `personnel_suspension` in Gatekeeper manual DTR (`staff-gate-dtr-routes.js`) and Lunch QR redeem (`staff-lunch-routes.js`), plus `day_reviews` guard in Lunch QR redeem.
- [x] Fix `ob-dtr-remarks.js` to respect `GREATEST(ends_at, completion_at)` on verified extended OB.

### E. Unified Offline-First Architecture & Offline ECR Drafts
- [x] Fix `offline-sync-routes.js` staff memoranda filter (`'ALL_STAFF'` -> `'SCHOOL_STAFF'`) and offline student QR check-in grade/section normalization.
- [x] Extend `GET /api/offline/snapshot` (`TEACHER`) with `jhsEcr` (active year, assigned JHS classes, weights, revision, activities, submitted flags, exact active-year `ENROLLED` rosters).
- [x] Extend `POST /api/jhs-ecr/record` (`jhs-ecr.js`) with durable `offline_sync_receipts` idempotency (`JHS_ECR_ACTIVITY`) and strict rejection of offline `submit: true`.
- [x] Extend `public/offline-attendance.js` with `JHS_ECR_ACTIVITY` encrypted outbox support + PR #388 `item?.eventId === record.id` acknowledgement verification.
- [x] Wire `public/jhs-ecr-ui.js` and `public/attendance-sync-center.js` for encrypted offline ECR draft encoding with exact 5-state messaging (`Saved on this device`, `Waiting to synchronize`, `Confirmed by the server`, `Needs authorized review`, `Unable to save`) and strictly online-only official submission.

### F. Comprehensive 8-Role UI/UX, Security, Performance & Technical Debt Completion
- [x] **Systemic Dark Mode & Responsive UI across all 8 roles**: defined shared dark tokens (`--surface`, `--surface-color`, `--surface-muted`, `--card-bg`, `--card-muted`, `--border-color`, `--text-primary`, `--text-secondary`) in `public/dashboard-night.css`; added dark selectors & 44px touch-target floors to `attendance-sync-center.css`, `universal-notifications.css`, `staff-leave-ui.css`, `leave-approval-inbox.css`, `student-portal-accounts.css`, `sardo-monitor.css`, `parent-admin.css`, `attendigo-layout-density.css`, `attendigo-experience.css`, `attendigo-dark-unified.css`, `admin-request-notifications.css`, and `student-qr-offline.html` (plus 44px targets & focus rings on branded-light `staff-lunch-checkin.html`).
- [x] **Navigation, Accessibility & Auth-Flow Polish**: fixed `portal-login.js` recovery-code feedback target & student `mustChangePassword` redirect loop; made `force-password-change.html` cookie-session compatible (`GET /api/auth/me` + dark mode + `?v=3` logo); fixed Principal mobile `#connectionStatus` topbar grid (`principal-dashboard.css`), Inter font preload, and `#principalMissingScanReview` `aria-pressed`; fixed Parent 4-link `.ax-page-links` grid, `#parentGrades` scroll margin, locked-filter recovery on transient errors, and offline banner preservation (`parent-portal.js`, `parent-subject.js`, `parent-grade-review.js`); added `SUPER_ADMIN` workspace config (`attendigo-role-workspaces.js`), skip-to-content links (`portal.html`, `student-portal.html`, `parent-portal.html`), QR pagination `aria-label`s, reduced-motion queries (`admin-request-notifications.css`, `form-system.css`, `planner.css`, `teacher-learner-roster.css`), and double-submit guards across `portal.js`, `student-portal.js`, `parent-portal.js`, `principal-dashboard.js`, and `portal-login.js`.
- [x] **Second-Pass Backend, Security, Academic, DTR & Performance Hardening**:
  - `account-routes.js` & `student-routes.js`: rate limiting, lockout checks, same-password rejection, atomic student password reset + session revocation.
  - `manual-attendance-routes.js`: exclude cancelled/unaccepted provisional coverage + strict calendar `validDate`.
  - `cloud-sync-routes.js`: block IPv4-mapped IPv6 & `.internal`/`.local`/`.localhost` SSRF, `redirect: 'error'`, sanitized `502` responses.
  - `academic-routes.js`, `department-routes.js`, `jhs-ecr.js`, `sf9-report.js`, `offline-sync-routes.js`: strict UUID/date guards, cross-department `subject_id` reconciliation, `EsP`/`G7–G10`/`gmrc`/`epp` aliases, `Asia/Manila` age calculation, canonical MATATAG `progress.areas` in regular JHS parent reports, deduplicated offline `stdWeights`.
  - `suspension-policy.js`, `ob-dtr-remarks.js`, `form48-calculations.js`, `staff-gate-dtr-review-routes.js`: `planPolicy` day-1 cutoff, verified `effectiveObEndAt` OB pairing, exact-boundary noon `_OUT` tolerance & `resumption` review check, full-day suspended personnel gate-to-DTR promotion guard.
  - `auth-middleware.js`, `migrations/122`, `server.js`: 5-minute `last_seen_at`/`last_used_at` write throttling, hot-query indexes (`audit_logs_subject_renamed_idx`, `sf9_parent_reports_school_student_idx`), `NOT VALID` check constraint for zero-lock staging upgrades, graceful `parentPushWorker`/`smsWorker`/`pool` shutdown.
  - `scripts/migrate.js`: compatible legacy checksum tolerance (gated behind `strictLedger` / `ATTENDIGO_STRICT_MIGRATION_LEDGER=true`) while always failing closed on tampered `REQUIRED_MIGRATIONS`.
- [x] Bump SW cache to `attendigo-v560-comprehensive-enhancement`, expand network-first asset list (`public/sw.js`), debounce `.universal-search`, exponential reconnect backoff, and remove verified unreferenced dead files (`public/jhs-ecr-link.js`, `public/school-memos.css`, `public/jhs-ecr.html`).

### G. Validation, Staging & Production Release Gates
- [x] Local `npm test` + ALL 9 previously skipped DB-backed unit tests executed on local PG17 (`recent-class-attendance-unified`, `class-qr-synthetic-postgres`, `notification-delete`, `teacher-teaching-overview-postgres`, `database-migration-safety`, `database-backup-safety`), leaving only 3 external Annex E PDF master tests in `tests/locator-slip.test.js`.
- [x] Local PG17 concurrency scale benchmark (`tests/department-lunch-scale-postgres.cjs`): PASS across 10, 50, and 100 departments / 1,000 concurrent redemptions (0 failures).
- [x] Local PG17 migrations (`0→122`, `121→122`, and simulated staging upgrade with tampered legacy checksum + `LUNCH_OFFLINE_QR` + unknown `operation_type` row → `122`), all 6 PostgreSQL integration scripts, and encrypted AES-256-GCM backup + isolated restore SF2 SHA-256 drill.
- [ ] Verify ALL GitHub Actions CI workflows pass on exact final candidate SHA on PR #450.
- [ ] Verify live `Attendigo shared UI live staging gate` (`attendigo-v560-comprehensive-enhancement`) on `https://attendigo-staging.onrender.com`.
- [ ] Production release gates requiring operator credentials/devices (live production encrypted backup + isolated restore proof, live production `reconcile-academic-subjects.sql` run, authenticated 8-role staging acceptance, and physical iOS/iPadOS Safari + Android Chrome verification) — do not merge to `fix/render-login-landing` until satisfied.

