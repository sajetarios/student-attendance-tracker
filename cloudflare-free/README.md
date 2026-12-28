# Attendigo on Workers Free

The public service still depends on Render. The production Worker `attendigo-api` is private. No staging environment is required. This directory must stay outside the static asset root.

## Build and test

Use Node 24 and the locked packages from the repository root. GitHub Actions runs these checks without production credentials.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm install --no-save --ignore-scripts --no-audit --no-fund esbuild@0.28.2 miniflare@5.20261216.0
node --test cloudflare-free/*.test.mjs
node cloudflare-free/check-api-runtime.cjs
node cloudflare-free/check-production-health.cjs
node cloudflare-free/auth-runtime.cjs
node cloudflare-free/school-runtime.cjs
node cloudflare-free/jobs-runtime.cjs
node cloudflare-free/attendigo-runtime.cjs
node cloudflare-free/sf2-sf9-parity.cjs
node cloudflare-free/attendigo-build.cjs --out /tmp/attendigo-worker.mjs
node cloudflare-free/stage-assets.cjs --out /tmp/attendigo-assets
node cloudflare-free/school-build.cjs > /tmp/attendigo-school.mjs
node cloudflare-free/jobs-build.cjs > /tmp/attendigo-jobs.mjs
```

The unified Workers Free build (`attendigo-build.cjs` + `attendigo-worker.mjs`, ~1.01 MiB gzipped) serves static frontend assets via Cloudflare Workers Static Assets (`stage-assets.cjs` + `_headers`), embeds private role-gated HTML (`/principal.html`, `/admin-sdo-coordination.html`), routes all password hashing/verification through `PasswordEngine` and distributed rate limits through `LoginBudget` SQLite Durable Objects, handles all ~430 pure-JS API endpoints over per-request uncached Hyperdrive pools—including native pre-compiled SF2 and SF9 `.xlsx` generation (`worker-sf2-master.mjs`, `worker-sf9-workbook.mjs`, `fast-zip.mjs`)—runs single-owner scheduled maintenance jobs (`attendigo-jobs.mjs`), and proxies only the 12 explicit native/heavy endpoints (`@napi-rs/canvas`, `tesseract` OCR, `@stackline/xlsx` binary import parsers, server-side `pdfjs-dist`) plus read-only legacy disk SF2 files to `RENDER_FALLBACK_ORIGIN` (`render-fallback.mjs`).

The earlier incremental school build (`school-build.cjs`) compiles the reviewed GET handlers directly from server.js. A source digest check stops the build if their enclosing file changes. Review the helper ranges, permissions, response types and SQL before updating that digest. The adapter also registers the original academic, department, schedule, special program, subject and photo handlers. Route tests cover 73 method and path combinations, including the database-backed SF2 download. They use simulated PostgreSQL responses. The wider Express diagnostic substitutes native dependencies and must never be deployed.

## Private deployment requirements

Keep workers.dev and preview URLs off, with no custom domains or public routes. Keep the existing uncached Hyperdrive binding, both encrypted secrets, and both existing SQLite Durable Object namespaces. Preserve their migration history. Do not apply the earlier health-only private-config.mjs or the disabled wrangler.json probe configuration over an existing API Worker.

Keep AUTH_ENABLED, SCHOOL_READS_ENABLED and SCHOOL_WRITES_ENABLED off during validation. An absent flag is disabled. A school request requires the exact configured HTTPS APP_ORIGIN. Even GET requests with real credentials can update last-seen timestamps. Use synthetic credentials and a fixture pool for every school or sign-in test. Only the separate database connectivity probe runs SELECT 1. Do not copy real keys or database URLs into code, test fixtures, logs or repositories.

## Performance evidence

On December 28, 2026 the private dashboard exercise used the compiled authentication handlers, random synthetic credentials, password operations and login budgets, with simulated account lookup, session persistence and audit writes. Each sample included a separate database health check. Times are elapsed milliseconds.

| Sample | School | Student | Platform | Database probe |
| --- | ---: | ---: | ---: | ---: |
| 1 | 612 | 356 | 606 | 247 |
| 2 | 429 | 383 | 475 | 211 |
| 3 | 454 | 412 | 428 | 240 |
| 4 | 447 | 424 | 329 | 209 |
| 5 | 370 | 448 | 390 | 220 |
| 6 | 426 | 383 | 443 | 245 |

All 18 returned 200 with secure HttpOnly cookies and no token in the JSON. Median time was 427 ms. The production dashboard counted zero invocations for this test. CPU percentiles, complete database transactions, peak concurrency and device performance remain unverified.

## Retirement gates

- Keep Render as sole job owner. The separate jobs bundle has no deployed trigger. Its minute scheduler covers teacher returns, hourly cleanup and summaries, and daily suspension refresh. A minute poll cannot preserve the existing five-second SMS and fifteen-second push and sync cadence. Verify single ownership, delivery recovery and dispatch timing before switching job ownership. Retention, coverage reconciliation, usage metering and backup recovery still need independent verification.
- Check authentication policy defaults against the active service, MFA completion, offline signatures, revocations, attendance writes, QR concurrency, queued replay and tenant isolation. Never retry a write on another host after an uncertain result.
- Verify legacy photos and SF2 content are independently retrievable. The school adapter refuses legacy filesystem-only SF2 files. Keep those downloads on Render. Verify report generation, private templates, official Annex E rendering, OCR, notifications and data recovery before retiring the origin.
- Confirm full frontend and API routing, cache isolation, free-plan usage and tested rollback before directing production traffic. Preserve browser storage and offline queues. Do not remove the live origin while any feature still depends on it.
