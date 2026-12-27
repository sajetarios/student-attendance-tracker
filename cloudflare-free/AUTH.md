# Attendigo authentication on Workers Free

This code is disconnected from live traffic. The existing static Worker and the disabled readiness configuration do not load auth-entry.mjs. No database or R2 changes are required for the local checks.

## Local verification

Use Node 24 with esbuild 0.28.2 and Miniflare 5.20261216.0 available in the test environment. Run from the repository root.

```sh
node --test cloudflare-free/*.test.mjs
node cloudflare-free/runtime-check.cjs
node cloudflare-free/auth-runtime.cjs
```

The last command bundles auth-entry.mjs with a synthetic pg Pool. It tests three login types, incorrect passwords, missing users, lockouts, MFA challenges, concurrent reservations, cross-origin rejection, secure cookies and password replacement. It checks that Node can verify the new hash. It cannot measure hosted CPU enforcement, TLS, real database transactions, successful MFA completion or production quotas. The CPU measurement in runtime-check.cjs is for direct verification across the local process, not the split request.

## Deployment prerequisites

- Use direct first-party Cloudflare ingress with trusted CF-Connecting-IP. Preserve all origin security middleware and maintenance settings. Configure APP_ORIGIN as an exact HTTPS origin and MAINTENANCE explicitly. Do not expose RPC methods through HTTP.
- Use nodejs_compat and SQLite-backed Durable Objects. PASSWORD_ENGINE maps to PasswordEngine and LOGIN_BUDGET maps to LoginBudget. PasswordEngine stores nothing. LoginBudget stores counts and expiry per hashed bucket. Each login uses multiple object requests and storage writes. Check daily limits, contention and measured CPU in the target account before moving traffic.
- Bind AUTH_DB to uncached Hyperdrive for the existing Supabase database. Confirm pg compatibility with the locked version. Transfer existing ATTENDIGO_MFA_KEY_BASE64 and ATTENDIGO_OFFLINE_SIGNING_KEY securely, preserving ATTENDIGO_REQUIRE_PRIVILEGED_MFA, AUTH_SESSION_HOURS and STUDENT_SESSION_DAYS. Do not regenerate keys or commit values.
- Verify all roles, MFA enrollment and recovery, session revocation, offline signatures, tenant boundaries, audits and lockout continuity. Avoid split authentication traffic between independent rate limiters. Never retry a write on another host after an uncertain result.
- Keep Render while the remaining APIs, media paths, reports, scheduled jobs, notifications and sync still depend on it. Restore original routing if checks fail. Preserve existing Supabase data, R2 objects and device queues.
