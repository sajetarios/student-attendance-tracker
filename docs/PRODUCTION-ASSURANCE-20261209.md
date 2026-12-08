# Production assurance release — verification and no-go register

Baseline: Render v565, commit 9cf6027b1a4e5df1a3430bedb154a967deb31206, verified 2026-12-09. This document records a work-in-progress candidate, not certification. Prior audit score 76.95%; do not rescore without new evidence.

## Candidate scope
- Correct pilot SPJ draft report row visibility (TLE and Journalism; no separate Advanced English); preserve ECR, old reports, pending general average and contextualized TLE review.
- Prevent raw ECR fallback in SPJ parent sharing.
- Scope browser geolocation to the three existing GPS-dependent staff documents; no change to API authorization.
- Reconcile old drafts before merging: #463 is a conflicting duplicate of the live DH correction; #447's proposed TLE policy is not approved for deployment and must not be adopted blindly; #382/#408 require separate isolated device/recovery evidence; #383 is an obsolete default-branch migration lineage. #388/#379/#336 were partly consolidated in prior releases; inspect diffs, recover only demonstrably missing compatible changes.

## Release gates (open until actual evidence exists)
| Priority | Gate | Evidence |
|---|---|---|
| Critical | School-approved contextualized TLE and applicable grading policy | Approved versioned memo/workbook, independent golden calculations, screen/Excel/parent parity, no rewriting historical reports |
| Critical | All eight roles and tenant isolation | Synthetic/staging endpoint matrix, no cross-tenant/role access, school deletion safeguards |
| Critical | Legacy Render database dependency retirement | Read-only configuration/worker/migration/backup inventory and operator-authorized archival before deletion; expiry 2026-12-11 was previously reported |
| Critical | Off-site recovery | Retrieve stored encrypted bytes independently, verify digest, restore to isolated database, verify app and official reports, record RTO/RPO |
| Critical | Offline persistence | No lost accepted or pending operations under disconnect, restart, conflict, logout and version update |
| High | Security hardening | Review 16 mutable function search paths; least privilege; enforced CSP; MFA/step-up; privacy impact and breach procedures |
| High | Infrastructure | Always-on plan and capacity justified by measurements; no billing changes without owner approval |
| High | Device testing | Physical iPhone/iPad/Android and Chromium/WebKit/Firefox; execute skipped WebKit sync/isolation/concurrency |
| High | Load tests | Isolated 2k/6k/20k/100k learner scenarios, p95 latency, accepted record integrity, resource saturation and cost |
| High | Independent academic validation | ECR grading/rounding/transmutation/honors, SF1/SF2/SF9/Form 48, ARAL/guidance, attendance/DTR exceptions |
| Medium | Database optimization | Reinspect 111 foreign-key and 32 unused-index advisories; query plans before changes |
| Medium | Unified UI and accessibility | All role journeys, WCAG 2.2 AA, mobile scrolling, dialogs, status and error clarity |
| Medium | Operational telemetry and intelligence | Actual latency/error/backlog/restore metrics, explainable SARDO/exception policies, AI privacy review |
| Medium | Architecture | Versioned tenant curriculum configuration in existing authorities; dependency-driven legacy retirement; no parallel engines |
| Low | Feature polish | Only after safety, accuracy, recovery and capacity gates |

Do not publish 95% maturity, deploy a partial candidate, bypass CI or change live school records. Require current baseline, exact-head CI, isolated staging, migration/recovery checks, physical-device and policy evidence for applicable gates; recheck production head before any merge. Keep unresolved work explicitly identified.

## Dependency gate follow-up
The initial candidate passed 13/14 workflows; the dependency gate failed on GHSA-2756-j7rr-9464 / CVE-2026-59972 (unzipper <=0.12.3). Pin the patched published 0.12.5 release and its required fs-extra 11.3.1 dependency without downgrading ExcelJS or weakening npm audit. Package metadata and SHA-512 lock entries cross-checked against published package metadata and multiple public lockfiles; local registry unavailable. Reproducible install, audit, streaming reader round-trip, and full exact-head CI remain required. The fix is candidate-only pending evidence.

## Integrated assurance batch
- Migration 124: 16 inspected application functions receive explicit search paths, no privilege escalation, no changes to applied migrations or data. Test clean and upgraded PostgreSQL before release.
- Backup: independent HTTPS signed GET readback, bounded exact-length streaming, SHA-256 comparison, no redirects or overwrite of local verified archive; existing workflow restores the verified download when configured. Otherwise explicitly local evidence only. Owner must provide matching signed read access; full RTO/RPO remain unverified.
- Reliability/performance: constant-memory aggregate latency histogram, p50/p95/p99 upper bounds and overflow count, actual observation window duration; no PII or fabricated percentiles. These metrics are not a capacity test.
- Rechecked legacy Render free database expiration: 2026-12-11 07:56 UTC; do not delete or allow retirement based solely on the primary database identity. Inventory runtime/maintenance credentials and legacy recovery copies separately.
- Security dependency gate passed on 5130e6a. New exact-head CI still mandatory; no prior passing workflow substitutes for combined verification. Physical devices, authoritative school curriculum, privileged MFA rollout, realistic isolated load, independent external recovery and any paid always-on plan remain release prerequisites. No destructive operation or production mutation authorized by this candidate.
