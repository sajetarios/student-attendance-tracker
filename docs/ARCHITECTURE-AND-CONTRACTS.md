# Architecture and frontend/backend consistency

## Deployment and trust boundaries

The trusted application consists of the Node/Express server, PostgreSQL, and private storage. Browsers use authenticated HTTP APIs. Optional SMS runs as a separate worker against the same database. Hosting both database and server on the school's LAN makes daily management independent of public internet. IndexedDB provides a second layer of resilience when that local connection fails.

```mermaid
flowchart TD
  A["School browsers"] --> B["Local HTTPS server"]
  A --> C["Scoped IndexedDB queue"]
  C -->|"Stable-ID replay"| B
  B --> D["PostgreSQL"]
  B --> E["Private photos and SF2 files"]
  D --> F["SMS worker"]
  F -->|"Optional internet"| G["SMS provider"]
```

Public assets contain no database credentials. The static service worker excludes API responses, identity photos, reports, and authentication results. The attendance desk separately retains a minimal authorized roster and event evidence in IndexedDB; that information needs a managed device and operating-system protection.

`createApplication({pool})` constructs routes without starting listeners or timers. `start()` validates startup, applies migrations, creates storage, and starts listeners and teacher-return processing. Tests inject a real or fault-wrapped pool without hidden extra connections. `async-app.js` forwards rejected asynchronous handlers into Express 4's error middleware.

## Attendance transaction

1. The browser creates an event ID once and durably stores the event before synchronization.
2. The server authenticates the current principal and derives school/device identity from its credential.
3. Validation checks UUIDs, event/scope relationships, metadata bounds, explicit timezone, Manila date consistency, and future clock drift.
4. Ordered advisory locks serialize learner/event identities. An identical recorded event produces `ALREADY_SYNCED`; an ID reused with different identity or content is rejected.
5. Natural duplicates remain as linked evidence without a second accepted punch. The accepted event and SMS outbox record commit together.
6. Only complete, matching acknowledgements permit the browser to mark events synchronized. Rejections remain visible. A lost response is retried using the original ID.

Class absence confirmation uses the same learner lock. A confirmed absence and accepted class check-in cannot win concurrently. Teacher gate attendance has a stable-ID/teacher-locking contract and requires photo confirmation. UUID normalization and millisecond-preserving comparison prevent false conflicts.

## Management consistency

The API controls roles, school scope, assignments, validation, and report eligibility. Hiding a control is not authorization. Mutations record the authenticated actor in their audit transaction. Administrative schedule changes share a school-scoped transaction lock so conflict checks cannot race between requests or processes. Attendance uses separate learner locks and is not serialized behind schedule administration.

| Interface / control | Trusted contract | Verification |
| --- | --- | --- |
| School/student/platform sign-in | Separate principals, lockout, session versions | Real HTTP/PG authentication and reset/login races |
| Profile and role navigation | `/api/auth/me` and backend roles | Browser profile/calendar tests; API permissions |
| Learner registration/editing | Insert-only POST, explicit PATCH, assigned-section scope | Duplicate preservation, audit rollback, tenant rejection; real UI registration/search and guardian invitation |
| Private photos | Authorized reads, bounded MIME uploads, durable unique files | Upload/download, ENOSPC, concurrent writes, lost commit |
| Roster/search/selection | Scoped roster, 100-row pages, selected-ID set | 10,000-row browser rendering and selection |
| QR preview/printing | Scoped endpoint, lazy fetch, profile-change guard | Permission regressions, no eager requests; physical printing remains local acceptance |
| Gate attendance | Identity/photo lookup and stable queued event | UI lost-response replay; API photo, role, time-order checks |
| Attendance desk | Bound profile, cached roster, committed IndexedDB, bounded sync | Offline close/reopen/reconnect, profile isolation |
| Class attendance | Assigned period, learner section, explicit timestamp/scope | Concurrency, tenant, time boundary, outbox-once tests |
| Teacher management | Admin mutations, designation checks | Creation, validation, deactivation, leave/return and rollback |
| Permanent/temporary teaching | One owner, teacher time conflicts, eligible dated substitute | Concurrent assignments, first-cover conflict regression, retained return/cancellation history |
| Calendar/settings | Admin writes, teacher/head reads, official report identifiers | API checks, browser roles, workbook cells |
| SF2 absence/export | Adviser confirmation, calendar dates, conflicts, capacity | Real XLSX content including holiday and Saturday |
| SF2 submission/collection | Revision lock, unique file, audit, scoped download | Concurrent revisions, one-connection pool, rollback |
| Parent registration/links | Approval and same-school relationship | Real registration/approval, revoked links, tenant boundaries |
| Student password | Initial reuse denied, superseded sessions revoked | Change/reset, failed audit, concurrent login |
| Recovery | Empty destination, authenticated backup, credential revocation | Native dump/restore, damaged/wrong-key rejection |

This matrix identifies exercised contracts; it does not assert every visual interaction was clicked in every browser. Legacy source-pattern tests still check presentation/wiring. New database and browser tests verify behavior directly.

## Database and private files

Applied migrations are immutable. One session lock spans checksum/history validation and execution; each SQL file and ledger entry commit together. Migration `009` validates old attendance before adding integrity constraints; `010` adds calendar overrides.

Private file replacement writes and fsyncs a new file, commits the database path and audit, then removes the old file. If the commit response is lost, the new file is retained because the database may have committed. Known pre-commit failures remove the unused new file. Submitted SF2 files use UUID-prefixed paths and revisions to prevent collisions.

Backups combine database export with private files while all writers are stopped. The encrypted manifest authenticates contents, counts, and migration history. Restore preserves records/files and invalidates restored bearer credentials. Browser queues must separately be synchronized or exported before replacing a terminal.

## Configuration and product boundaries

The application retains its current school/class model. Calendar overrides are dated instructional decisions. School year is a report setting, not an enrollment history table. Editing current learner placement can affect later regeneration of older reports; archived submitted workbooks preserve their bytes. A versioned enrollment/year-transition design needs explicit school policy and migration rules.

Teacher gate logs are arrivals/departures, not payroll/DTR. Excused/unexcused classification, a general attendance-correction approval workflow, early-departure policies, arbitrary staff attendance, bulk learner CSV import, RFID, and biometrics are not implemented by this release. The unsupported SARDO placeholder has been removed. Existing parent/student and attendance features remain available.
