# AttendiGo authoritative architecture registry
Baseline inspected: production commit 8712051f16a4fd750acb663c3bc8759b7f390d3c (2026-12-04). Reinspect current code before edits; update this registry when ownership changes.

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
