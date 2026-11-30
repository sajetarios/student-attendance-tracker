# Main-baseline draft: branch compatibility gate

**Do not install this candidate as an upgrade of the newer feature branches.** The audit began from the repository's default `main` branch. A final remote compatibility check found substantially newer, divergent application branches. Their data models and migration histories are outside this candidate's tested scope.

## Verified source identities

| Source | Commit checked | Package version | SQL migrations |
| --- | --- | --- | ---: |
| Default `main`, audit baseline | `8f7625fc022f5a040cc1d595cd87fb7e33294142` | `0.9.0` | 8 |
| This isolated main-baseline candidate | See release manifest | `0.10.0-rc.1` | 10 |
| `fix/render-login-landing` | `ff2f0462f200d516e241f18ba6cb0c0bc6c547dc` | `0.8.2` | 105 |
| `feat/offline-lunch-qr-attendance` | `e5923a2059da9b710e6f3af45d96ecb608fcef88` | `0.8.2` | 106 |

The remote package versions were not increased with their schema evolution. A larger package version number on this candidate does not mean it supersedes those branches. Both inspected newer branches start through `scripts/attendigo-start.js`, whereas this candidate starts through `server.js`. Sources: [fix package](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/package.json), [feature package](https://github.com/sajetarios/student-attendance-tracker/blob/e5923a2059da9b710e6f3af45d96ecb608fcef88/package.json).

## Where the histories differ

Migrations 001–008 have identical file contents across the inspected sources. The names and contents then diverge:

| Number | This candidate | Newer branches |
| --- | --- | --- |
| 009 | `009_integrity_and_delivery_recovery.sql` | `009_advisory_attendance.sql` |
| 010 | `010_school_calendar.sql` | `010_school_year_enrollment_and_movements.sql` |
| 011–105 | Absent | Present on both inspected branches |
| 106 | Absent | `106_offline_lunch_qr_attendance.sql` on the feature branch |

The candidate validates ledger names/checksums before applying pending migrations. It will reject the newer histories as incompatible. That refusal protects the database; it is not a supported upgrade or downgrade procedure. Never delete ledger rows, rename applied files, or alter recorded checksums to force it through.

GitHub's comparison reports both newer branches diverged from `main`, with common ancestor `1b4465bc354c81a788e4377309e35135d01cb34f`. The feature branch also diverged from the inspected fix head; it is not simply that head plus migration 106. Merge direction cannot safely be inferred from the branch names.

## Existing newer functionality that must be preserved

Direct source inspection verified these differences:

- [Migration 009](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/migrations/009_advisory_attendance.sql) adds an `ADVISORY` attendance scope.
- [Migration 010](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/migrations/010_school_year_enrollment_and_movements.sql) creates school-year, enrollment, and learner movement history.
- [Migration 026](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/migrations/026_durable_reviewed_profile_photos.sql) stores reviewed profile-photo bytes in PostgreSQL.
- [Migration 072](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/migrations/072_durable_sf2_submission_files.sql) adds durable SF2 file bytes, size, and hash in PostgreSQL.
- [Migration 077](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/migrations/077_principal_leadership_role.sql) adds a separate `PRINCIPAL` role.
- [Offline routes](https://github.com/sajetarios/student-attendance-tracker/blob/ff2f0462f200d516e241f18ba6cb0c0bc6c547dc/offline-sync-routes.js) implement snapshots, per-operation receipts, and class QR grants/check-in.
- [Feature migration 106](https://github.com/sajetarios/student-attendance-tracker/blob/e5923a2059da9b710e6f3af45d96ecb608fcef88/migrations/106_offline_lunch_qr_attendance.sql) and [staff lunch routes](https://github.com/sajetarios/student-attendance-tracker/blob/e5923a2059da9b710e6f3af45d96ecb608fcef88/staff-lunch-routes.js) implement offline lunch grants and redemption records.

These features are absent from the main-based candidate. The candidate's findings about missing academic-year history, staff workflows, or broader offline support describe its own baseline only. They do not establish a limitation or defect in the newer application. Likewise, passing candidate tests does not validate the newer branches.

## Deployment status and next safe step

No live service branch or database migration history was read. The connected Render account had no selected workspace; its access instructions require the user to select a workspace before service queries. No service configuration, deployment, or live database was changed.

Keep this work isolated as a reviewable main-baseline draft. First identify the application branch and exact commit serving the school, and inspect its migration ledger through an authorized read-only path. Reassess each relevant finding against that source, retain its existing features/data representations, and port only needed changes with tests and new nonconflicting migrations. Do not replace the newer codebase with this archive or automatically renumber these SQL files.

The main-baseline archive name and release manifest carry this scope warning. Its software checks remain useful evidence for this baseline; deployment readiness is blocked by target identification.
