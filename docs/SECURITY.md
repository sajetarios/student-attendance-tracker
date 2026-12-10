# Security and privacy assessment

Assessment date: **30 November 2026 (Asia/Manila)**. Release: **0.10.0-rc.1**. Scope: application source, dependencies, migrations, local browser storage, real API authorization tests, private files, and backup/recovery. Synthetic fixtures were used throughout. This is a documented engineering assessment, not a penetration-test certificate or legal compliance certification.

## Controls and verified improvements

| Area | Implemented control | Evidence |
| --- | --- | --- |
| Passwords | Per-password random salt and scrypt; 12–256-character new-password bounds; malformed hash parameters rejected; constant-time derived-key comparison | `auth-security.js`, `tests/security-regressions.test.js` |
| Login and reset | Account lockout, bounded IP limits, serialized password verification/session creation, account-specific failure counters | Real concurrent failure and reset/login tests in `security-database.test.js` |
| Sessions | Random opaque bearer tokens stored as hashes on the server; expiry, revocation, account activity and session-version checks | Authentication integration tests; deactivation tests |
| Student first login | Initial-password reuse rejected; successful change revokes other sessions; admin reset revokes all sessions | Student/API security tests |
| Roles and tenants | Principal-specific login, backend role guards, authenticated school scope, assigned-class and approved-parent checks | Foreign-school, role escalation, revoked-link and injection-string tests |
| Browser credentials | Account tokens are session-scoped; persistent device token requires explicit trusted-device selection | Offline behavior/browser tests |
| Browser data | Profile-bound IndexedDB; no private API/photo/report service-worker cache; minimal desk roster fields | Profile-isolation and cache browser tests |
| Mutations and audit | Sensitive writes and audit insertions commit together; rejected audit insertion rolls back the operation | Actual database fault-injection tests |
| Photos/reports | Authenticated access, bounded image types/size, durable unique files, restrictive file permissions | Upload/download, ENOSPC, concurrent file writes and lost-commit tests |
| Input/errors | Parameterized SQL, bounded request bodies/fields, normalized UUIDs and dates, controlled asynchronous error handling | Domain and actual HTTP invalid-input tests |
| Transport | HTTPS enforcement in production, validated proxy trust, verified PostgreSQL TLS when requested | HTTP configuration tests; actual LAN certificate installation remains deployment-specific |
| Recovery | Authenticated encrypted backups, verified separate-target restoration, restored bearer-credential revocation | Native dump/restore and wrong-key/tampered/truncated backup tests |
| Dependencies | Locked installation and patched ExcelJS UUID override | `evidence/dependency-audit.json`; real workbook export tests |

No plaintext password, live access token, real `.env`, or school database is included in the release archive. Generated device tokens are intentionally displayed once by the authorized provisioning command and must be handled as credentials.

## Defects closed during this assessment

The student login failure query addressed the wrong account identifier. That could turn a bad password into a server error without recording the expected failed attempt. The corrected account-specific update and locked transaction are covered by concurrent failed-login tests.

Password reset and successful login could race, allowing a session based on an old password to escape reset revocation. Verification, session issuance, and reset now serialize on the account row. A deterministic blocking-transaction test confirms the outcome. Student own-password changes also revoke other sessions and cannot satisfy the first-login requirement by reusing the initial password.

Parent relationship changes, account creation/reset, teacher/student changes, settings, and several report operations had incomplete audit atomicity. Their audit record now participates in the same transaction. Tests force the audit insert to fail and inspect the unchanged rows and still-valid/revoked sessions as appropriate.

Rate limiting formerly trusted forwarded headers in deployments that might be directly exposed. Proxy trust now defaults off except on the known Render platform or when a valid hop count is explicitly configured. Limits have bounded key storage, and malformed configuration fails early. Unexpected database/provider errors no longer echo raw SQL, connection details, or provider message/contact contents into normal application error output.

A backup could otherwise revive a session or device credential revoked after the snapshot. Restore now revokes all restored bearer access and audits that action. Password hashes still return to their snapshot values; a recovery following credential compromise must include appropriate password resets.

## Data at rest and device policy

Live PostgreSQL rows, live private files, and the browser's IndexedDB attendance evidence are **not application-encrypted at rest**. The server backup and client export are encrypted containers; that does not encrypt the running installation. Use operating-system disk encryption, a dedicated restricted service account, controlled backup-media access, locked terminal sessions, and managed browser profiles. Anyone with access to a signed-in browser or remembered device credential can act within that credential's scope.

Do not clear browser site data, switch browser profiles, reimage a terminal, or discard an old origin before its queues are synchronized or separately backed up. Server backup does not contain unsynchronized browser events. The attendance desk and portal maintain separate queues; follow the exact recovery scope documented in [Offline operations](OFFLINE-OPERATIONS.md).

Browser bearer tokens remain accessible to same-origin JavaScript. The application escapes displayed record values and avoids private service-worker caching, but it does not claim immunity to XSS or malicious browser extensions. A strict CSP/nonce rollout and independent penetration testing remain useful hardening work before exposure to a broad public audience. Do not disable browser transport protections to obtain offline camera access.

## Messaging and privacy

The SMS outbox contains the intended recipient and message, so it is private school data. An unconfigured provider leaves pending work intact. Definite network-unreachable failures retain retry budget. Successful provider acceptance stores only a bounded ID/status, not the provider's echoed contact/message payload.

An interrupted or ambiguous send cannot prove whether the provider accepted it. Such records are retained as failed/unknown for delivery reconciliation rather than silently sending them again. Administrator dashboard counts and `npm run diagnose` reveal queue status; detailed investigation needs an authorized database/provider operator. A provider acceptance response is not evidence that a guardian read the message. Never bulk-reset failed/unknown messages to pending without checking delivery history. After restoring an old server snapshot, reconcile messaging before starting the worker.

## Remaining security and operational limits

- The in-memory IP limiter is per application process. Multiple instances need a shared ingress limit or a distributed limit store. Account lockout is database-backed.
- Audit records have no edit/delete API and relevant application mutations are audited, but they are ordinary database rows. A database owner or privileged operator can change them. They are not a cryptographically immutable external audit trail.
- Public parent registration validates school/student identifiers before approval. It grants no learner data access before approval, but an invite-only enrollment design would reduce identifier probing on a public deployment.
- Offline queuing preserves evidence; authorization is rechecked at synchronization. Revocation during disconnection can leave events rejected for review rather than accepted automatically.
- The school controls retention, offboarding, guardian identity verification, account permissions, incident handling, backup key custody, and the installation's network/OS security.
- No external red-team exercise, production-host scan, physical-device assessment, or malware test was conducted. Dependency scans enumerate known advisories and do not prove an absence of application flaws.

## Philippine privacy considerations

RA 10173 treats information about education as sensitive personal information and establishes requirements for lawful processing, data-subject rights, security safeguards, and accountability. The school must determine its lawful basis, provide appropriate notices, restrict access, set justified retention periods, handle rights requests, and oversee service providers. These obligations require institution-specific procedures as well as software controls; this release does not certify compliance. Source: [National Privacy Commission — Data Privacy Act of 2012, particularly sections 3, 11–13, 16, 20–21](https://privacy.gov.ph/data-privacy-act/).

## Dependency advisory reference

The original dependency audit reported two moderate findings in the ExcelJS/UUID chain. The compatible UUID `11.1.1` override resolves the reported advisory; tests generate and inspect actual SF2 workbooks with that dependency. See [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) and the current [recorded npm audit](evidence/dependency-audit.json). Advisory databases change; rerun the scan before later releases.

## Reporting and response

Report suspected vulnerabilities privately to the repository owner using an agreed private channel. Do not put passwords, learner details, private backups, device tokens, or real report files in public issues. Preserve timestamps, sanitized operation/error codes, release version, and affected workflow. Revoke compromised credentials promptly; preserve attendance evidence and use a verified recovery copy for investigation.
