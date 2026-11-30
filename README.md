# Student Attendance Tracker

School attendance, class scheduling, teacher assignment, and SF2 reporting platform.

## Current integration review

The 1 December 2026 hardening candidate targets the verified live branch
`fix/render-login-landing` at `e4f67e52b5cfee0dba2c1e6b65370a8f9d690050`, preserving
the Classroom Toolkit and Focus Mode from PRs #384–386 and the v504 offline shell.
Read the [integration audit and evidence](docs/LIVE-INTEGRATION-AUDIT-2026-12-01.md)
and [installation, update and recovery guide](docs/LIVE-INTEGRATION-RECOVERY.md).
The [review release notes](docs/LIVE-INTEGRATION-RELEASE-NOTES.md) summarize behavior and compatibility.
The review package identifies its exact source commit and tree. It does not
declare production readiness or authorize a deployment, and the older
main-branch package from PR #383 must not be used as this application's upgrade.
The final local complete suite recorded 1,670 passes, zero failures and five
skips out of 1,675 tests. A separate guarded PostgreSQL supplement covers two
of those skipped database cases; three official Annex E template cases remain
unexecuted. Chromium browser checks passed on the reconciled source; hosted CI
and WebKit results remain pending for the exact published revision.

The current release includes school profile and branding controls, platform
school onboarding, and signed local-to-cloud attendance forwarding. See
[`docs/CLOUD-SYNC.md`](docs/CLOUD-SYNC.md) before enabling cloud sync.

## Department scheduling and teacher coverage

The School Administrator creates the school departments and assigns teachers and Department Head accounts to their departments. Existing accounts and schedules are retained in the **Unassigned** department after migration until the School Administrator classifies them.

Department Heads can:
- View the timetable and teacher coverage status across all departments.
- Create class schedules for their own department.
- Assign and remove permanent teachers only from schedules in their department.
- Assign temporary coverage for a teacher on approved leave or a class period whose grace time has passed without a verified teacher gate time-in.
- View a missing time-in alert without the system automatically declaring the teacher absent.

A Department Head cannot create departments, reassign staff to another department, change another department's schedules, or manage school-wide accounts.

## Apply the database update

On application startup, the server checks and applies pending database migrations before it begins listening. You can also run the migration command manually during a planned release:

```bash
npm run db:migrate
```

Back up the target database before deploying. This applies migration `013_departments_and_classroom_assignment.sql`. The migration creates the department table, adds department ownership to staff and class schedules, adds the classroom field, and backfills existing rows into **Unassigned**. It does not delete or replace existing attendance records.

After the migration, sign in as the School Administrator, create the school's departments, and reassign existing teachers and Department Heads from **Unassigned**. Review existing class schedules and move them to the correct departments before making new teacher assignments.

## Teacher attendance alerts

The coverage monitor refreshes while the administrator or Department Head portal is open. It can display browser notifications after the user enables them. A missing gate time-in is a follow-up alert—not definitive proof of absence. Notifications require the portal to remain open in a supported browser.
