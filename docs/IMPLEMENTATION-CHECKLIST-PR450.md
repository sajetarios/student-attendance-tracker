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

### F. UI/UX Polish, Performance & Technical Debt Cleanup
- [x] Bump SW cache to `attendigo-v558-comprehensive-refinement`, add `photo-editor.js` `cache.put()`, fix `student-qr-offline.html` input `type="text"`, add `offline-account-guard.js` & `theme-color` to `parent-portal.html`, route `PRINCIPAL` in `index.html`, preserve Inter in `offline-sheet.html`, add reduced-motion to `offline-dashboard-shell.css` & `jhs-ecr-register.css`.
- [x] Debounce `.universal-search` in `public/universal-notifications.js` and replace fixed 4s polling in `public/offline-dashboard-runtime.js` with exponential backoff.
- [x] Remove verified unreferenced dead files (`public/jhs-ecr-link.js`, `public/school-memos.css` + dead SW refs).

### G. Validation, Staging & Production Release Gates
- [x] Local `npm test` (1,807 total: 1,795 pass, 0 fail, 12 skipped) + local PG17 migrations (0→122, 121→122, and `ec6ce0d6` staging baseline→122), all 6 PostgreSQL integration scripts, `database-migration-safety.test.js` (6/6), `database-backup-safety.test.js` (1/1), and encrypted AES-256-GCM backup + isolated `attendigo_restore_test` SF2 SHA-256 restore drill.
- [x] Reconciled `scripts/migrate.js` for live Render Staging historical renumbered `schema_migrations` entries (e.g. `106_offline_lunch_qr_attendance.sql`–`112_sf9_parent_review.sql` from staging commit `245859af`) — always fails closed on checksum tampering or untracked schemas, preserves extra historical rows without mutating them at boot, and enforces strict ledger/contiguity checks via `strictLedger` / `ATTENDIGO_STRICT_MIGRATION_LEDGER=true`.
- [ ] Verify ALL GitHub Actions CI workflows pass on exact final candidate SHA on PR #450.
- [ ] Verify live `Attendigo shared UI live staging gate` (`attendigo-v558-comprehensive-refinement`) passes on `https://attendigo-staging.onrender.com`.
- [ ] Verify production backup/recovery & safety gates before any production merge; report exact live status and any external operator blockers honestly.
