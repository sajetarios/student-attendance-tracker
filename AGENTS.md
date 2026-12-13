# AttendiGo architecture preservation and release contract
Read this file, docs/architecture-authorities.md and the existing readiness/recovery runbooks before editing. These rules apply to every coding agent and contributor.

## Before any implementation
- Inspect existing code, schema, migrations, endpoints, UI workflows, roles and regression tests. Identify the authoritative source of each affected record and list reusable modules before proposing anything new. Search for prior implementations and unfinished changes.
- Extend existing capabilities rather than creating parallel subject, student, section, enrollment, teacher assignment, attendance, guardian or approval systems. Preserve current Add Subject, scheduling, enrollment and role permissions unless explicitly requested.
- Record impact across all affected roles and modules, including historical records, offline behavior, report exports and parent access. Keep assumptions and official policy decisions explicit.
- Update the existing architecture registry with each changed module's API contract, permission boundary, authoritative data, offline capability, and required cross-module tests. Treat unverified offline support as unavailable; never imply a local draft or uncertain response was server-confirmed.
- Exercise both successful and failed API requests, including authorization, optimistic conflicts and connection failures. A visible control must use a validated server workflow or clearly disclose its unavailable/offline state.
- Never modify applied migrations, reset production, delete or merge ambiguous records, or silently overwrite scores, submitted grades, attendance, receipts or audit history. Use additive migrations, tenant-scoped stable identifiers, reconciliation and verified backups.
- Separate grading policy, curriculum mapping and projection. Do not infer special-program SF9 treatment from grading weights or names. Verify governing guidelines, effective dates and school-approved policy before official grade reporting. Simulations never change official data.

## One coordinated release
- Consolidate related work into one candidate branch and PR. Avoid production commits for individual UI corrections or structural experiments.
- Use the existing CI, staging and recovery processes. Structural changes need a clean migration test AND upgraded disposable database rehearsal, reconciliation counts, confirmed recovery, browser/device and role acceptance, and explicit no-go checks. Never point staging at the production primary.
- Run the full existing regression gate for the exact candidate SHA. Rerun targeted affected checks after fixes; never skip applicable regression coverage because an earlier SHA passed.
- Keep the current live release until required gates pass. Render production automatically deploys after checks pass; do not trigger duplicate manual deployments. Recheck branch HEAD before merge to prevent losing concurrent changes.
- Verify the exact live commit and scoped production smoke behavior. Report verified evidence, actual deployment count, remaining risks and blockers. Passing CI is not proof of authenticated production workflows.
- Stop if a destructive change, ambiguous record mapping, unresolved official policy or missing recovery proof would put live data at risk. Preserve records and seek the necessary decision instead of guessing.
