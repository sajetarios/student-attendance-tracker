# Attendigo free-tier staging
Base release 9017ce16181f105b08bd2d3a708e662a644a80eb

The production sign-in asset service is distinct from this backend candidate. No production routes, secrets, database bindings, storage bindings, scheduled jobs or automatic deployment are defined here. Keep this directory outside the public web root.

## Checks

From the repository root with Node 24, run `node --test cloudflare-free/*.test.mjs`. The tests reuse the app's existing handlers, login scripts and service worker with simulated HTTP, storage and database objects. No external credentials are required. The manifest pins the public sign-in asset URLs to their original bytes. Run this test before a release. If a URL or content changes, publish a reviewed replacement and update the Worker allowlist. Never reuse a versioned URL for changed JavaScript. The original unversioned login routing script and service worker remain on the application server.

## Backend rehearsal

The adapter exposes only GET and HEAD on /health, /api/health and /api/startup-readiness. It never migrates data. It returns unavailable without an explicit staging environment and test connection. The health responses check database reachability only. Never use these endpoints to declare the full application ready or replace live monitoring before the corresponding server features are deployed.

1. Use a synthetic, isolated database with a minimal read-only user. Check the target independently before configuring the binding. The environment selector is an opt-in, not proof of isolation. Never bind the current production database to this rehearsal.
2. Use the existing locked pg dependency. Validate the Worker build using Wrangler with cloudflare-free/wrangler.json. In a separate local staging configuration, bind an uncached Hyperdrive connection named STAGE_DB, enable ATTENDIGO_STAGE=synthetic and restrict access to testers. Retain the default disabled public addresses and do not check in configuration values.
3. Compare responses with the application in staging, including database downtime, timeouts, maintenance and disallowed requests. Verify that unavailable states cannot produce false readiness. Measure CPU and daily requests on the intended free plan.
4. Additional work remains for session authentication, password verification, MFA, authorization, school isolation, API writes, encrypted offline leases, concurrent QR and offline reconciliation, reports, document exports, legacy photo paths, timers, SMS, push, sync, backups and recovery. No production retirement until these run independently and pass end-to-end checks. Never replay uncertain writes on a second server.

## Rollback
Remove only the added static and index routes to return them to the original origin. Leave the existing homepage and portal login routes in place. Restore the earlier startup revision if needed. Confirm role selection, pending offline queues and asset refresh before any further release. Do not purge client storage.
