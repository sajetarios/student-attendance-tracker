# AttendiGo Comprehensive Remediation Rollback & Recovery Guide (2026-12-13)

This runbook documents the reversible rollback procedure for the coordinated remediation release (`remediation/comprehensive-maturity-20261213` -> `fix/render-login-landing`, baseline live commit `98ad9d10440816d528f9bc1b599b9ce5171b0775`).

## 1. Compatibility & Zero-Destruction Guarantees

- **No historical migrations modified:** Migrations `001` through `126` are untouched.
- **Additive schema only (`migration 127`):** `migrations/127_security_audit_privacy_and_function_hardening.sql` only adds:
  - `ALTER FUNCTION ... SET search_path = pg_catalog, public, pg_temp` on existing functions (fully compatible with prior application code `98ad9d10`).
  - Append-only trigger `trg_audit_logs_append_only` (`BEFORE UPDATE OR DELETE ON audit_logs`) — prior code only `INSERT`s and `SELECT`s `audit_logs`, so rolling back application code never conflicts with this trigger.
  - Two additive tables (`privacy_consents`, `security_breach_incidents`) under fail-closed RLS — untouched by prior application code.
  - Seven additive composite indexes (`IF NOT EXISTS`) — purely read/write transparent to prior application code.
- **No destructive data mutations:** Existing scores, submitted grades, attendance events, Form 48 reviews, receipts, and `audit_logs` are preserved intact.

## 2. Fast Application Rollback (Zero Downtime, Preferred)

If any regression is detected in staging or production after deployment:

1. **Revert the single merge commit on GitHub (preferred over force-push):**
   ```bash
   git fetch origin fix/render-login-landing
   git checkout -b rollback/revert-remediation-20261213 origin/fix/render-login-landing
   git revert -m 1 <MERGED_PR_SHA>
   git push -u origin rollback/revert-remediation-20261213
   gh pr create --base fix/render-login-landing --title "Revert comprehensive remediation release" --body "Emergency rollback to verified baseline 98ad9d10440816d528f9bc1b599b9ce5171b0775."
   ```
   - Merge once CI passes; Render `autoDeploy` deploys the reverted commit automatically (do **not** trigger duplicate manual deploys).
   - **Alternative Render Dashboard instant rollback:** In Render (`attendigo` / `srv-dbq25k6k1f9s73dd36i0`), select the previous verified deploy (`98ad9d10440816d528f9bc1b599b9ce5171b0775`) and click **Rollback to this deploy**, then follow up with the Git revert PR so `fix/render-login-landing` matches live code.

2. **Database compatibility on application rollback:**
   - **DO NOT drop `migration 127` objects during an emergency application rollback.** Every object added by `migration 127` is 100% backward-compatible with commit `98ad9d10440816d528f9bc1b599b9ce5171b0775`.
   - Service worker clients automatically refresh when `public/sw.js` `CACHE` changes back on the next reload; cached static assets use versioned query strings.

## 3. Selective Feature / Phase Rollback Switches

| Phase / Change | Reversible Control | Notes |
|---|---|---|
| Phase 1 — Cookie-only browser auth | `auth-middleware.js` still accepts Bearer tokens for API/mobile/test clients; only browser `X-Attendigo-Cookie-Auth: 1` requests omit response token persistence. | Reversing `public/session-guard.js` & portal scripts restores legacy behavior without DB changes. |
| Phase 1 — Enforced SHA-256 CSP | Revert `server.js` CSP header line or set Report-Only via hotfix PR. | No DB or client storage impact. |
| Phase 2 — Supavisor Transaction Pooler (`6543`) | Default remains `ATTENDIGO_ALLOW_TRANSACTION_POOLER=false` (port `5432`). Unset env var to revert immediately to session/direct pooling. | Requires zero code changes. |
| Phase 2 — Durable DB photos (`students.photo_data` / `school_users.photo_data`) | Columns are existing schema fields; prior `/uploads` reads still fall back cleanly if present. | Zero data loss on rollback. |
| Phase 3 — Academic / SF1 / SF2 / SF9 / Form 48 fixes | All calculation fixes are pure read/projection/validation logic; reverting code restores prior calculations without touching historical rows. | Any already-submitted official records stay intact. |
| Phase 4 — Offline QR renderer (`public/offline-qr-render.js`) | `public/manual-folio.js` and `public/offline-dashboard-runtime.js` check `window.AttendigoOfflineQr` before falling back gracefully. | Bumping `CACHE` in `public/sw.js` invalidates cached SW shells cleanly. |
| Phase 5 — HTTP compression (`http-compression.js`) & static caching | Remove `app.use(createCompressionMiddleware())` in `server.js`. | Stateless middleware; zero persistent side effects. |
| Phase 5 — `public/modal-focus-trap.js` | Remove `<script defer src="/modal-focus-trap.js?v=1">` from portal HTML files. | Pure progressive enhancement. |

## 4. Full Database Point-in-Time / Encrypted Backup Restore (Catastrophic Recovery Only)

If a database-level incident ever requires full restoration:

1. Locate the latest verified AES-256-GCM encrypted backup artifact (`.attbk`) from GitHub Actions `production-encrypted-backup.yml` / Cloudflare R2 offsite bucket.
2. Rehearse restore into a clean disposable PostgreSQL 17 database first:
   ```bash
   node scripts/verified-database-backup.js restore-test \
     --file /path/to/backup.attbk \
     --target-url "$DISPOSABLE_PG17_URL" \
     --public-schema
   ```
3. Verify `RESTORE_TEST_PASSED`, table counts, RLS policy count (`108`), trigger count (`37`), and zero pending migrations before promoting or cutting over.
4. **Never** run destructive `DROP SCHEMA` or `TRUNCATE` commands against production without an independently verified backup and explicit School/Platform Operator authorization.
