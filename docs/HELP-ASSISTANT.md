# Attendigo Guide

## Find help in your portal

**Ask Attendigo** and **Guide me on my screen** are available from Help &
Support after sign-in. The main portal uses the sidebar. The Principal,
Student and Parent portals place both entries near their navigation.
Each portal has a reviewed walkthrough for its primary workspace.

- Questions may be typed in English or Filipino.
- In browsers supporting SpeechRecognition, the user may press the microphone
  and grant browser permission to ask aloud. Browser/OS support varies.
- **Read answer** uses built-in text-to-speech if the browser supports it.
- Suggested questions and guided steps work without AI or a network call.
- **Open menu** buttons activate only navigation currently visible/authorized
  for the signed-in user. No permissions are added or changed.
- Neither chat nor the assistant calls an attendance, DTR, OB, leave or student
  mutation endpoint. No conversation history is persisted to the database.
- The help assistant must never be used to enter student names, LRNs, phone
  numbers, passwords, recovery codes or private QR tokens.

## Optional generative AI

The guide is useful with **no paid AI dependency**. To enable additional
natural-language answers, set Render's server-side secret environment variable:

`ATTENDIGO_HELP_AI_API_KEY` = a valid provider API key

Optional: `ATTENDIGO_HELP_AI_MODEL` = an available Responses API model, default
`gpt-4.1-mini`.

Never put the API key in a client JS file, HTML or public repository.
The server exposes `GET /api/help/config` and `POST /api/help/ask` only to
authenticated school staff. The server sends only the user's question,
their role and role-scoped written guide material to the AI provider. It
does not send the teacher profile, school roster or attendance records.
Requests are size limited, rate limited per user, and time limited.
Model output is always plain text and never executes operations.
Responses use `store:false`. Costs apply when enabled; set a usage limit
in the API billing dashboard and review data privacy requirements.

When the secret is missing, the config reports AI disabled, the client does
not make requests to the AI endpoint, and all built-in guidance still works.
If the provider fails, the guide falls back automatically.

## Test coverage

`node --test tests/attendigo-help.test.js`

Smoke test using accounts for TEACHER, DEPARTMENT_HEAD, SCHOOL_ADMIN and
GATE_KEEPER. Confirm different suggested questions, hidden unauthorized
menus, transcript keyboard input, mobile viewport, voice permission failure,
dark theme, and that a session expiry never produces a privileged answer.
Check DTR and attendance remain unchanged after help interaction.

## Accuracy controls and maintenance

The help catalog is a versioned, role-scoped **guide**, not a source of approval authority.
The currently verified topics are grounded in:

- Staff leave: `public/staff-leave-ui.js` and `public/leave-approval-inbox.js`
- Official Business: `public/staff-ob-ui.js`
- Student accounts: `public/student-portal-accounts.js` (inside Students → Portal Accounts)
- SF1: `public/portal.js` / `sf1-import-routes.js`
- SF2: `public/portal.js` / `sf2-routes.js`
- Timetable: `public/schedule-workspace-ui.js`; role navigation in `public/portal.js`
- Guardian changes: `public/guardian-ui.js`

Whenever a menu, button, role permission or API workflow changes, update `public/attendigo-help-topics.js` and run `node --test tests/attendigo-help-accuracy.test.js tests/attendigo-help.test.js` before release.

Unknown questions are **not** sent to an optional generative model. If the user's actual menu is hidden, Help Guide explains that the feature is unavailable rather than pretending to perform it. A matching guide is not proof that an unauthorized action can be submitted; server-side permissions remain authoritative. The system is not guaranteed to answer every possible question about Attendigo, and the guide cannot certify DepEd legal compliance.

## Visual guide and Cloudflare (production release candidate)

Approved topics now show a small navigation map and **Guide me on my screen**.
The guide points to real, role-checked interface controls. It opens only
navigation drawers/groups, never attendance, QR issuance, approval or
submission actions. Next/Back and Escape dismiss the temporary coachmark.
If a target is unavailable, the guide states that instead of guessing. The
guide hides in Classroom Toolkit Focus Mode. No live user screenshots,
field values or records are collected or sent to AI.

The catalog contains multi-step anchors for personal DTR, class attendance,
SF2, student Portal Accounts, Lunch QR and three Classroom Toolkit tools.
Guide availability depends on review status for the current release and the
signed-in account's permissions. Use Help Intelligence Center to review the
catalog and publish revised walkthroughs.

For optional Cloudflare AI, set these server-side production secrets:
- ATTENDIGO_HELP_AI_PROVIDER=cloudflare
- ATTENDIGO_CLOUDFLARE_ACCOUNT_ID
- ATTENDIGO_CLOUDFLARE_AI_TOKEN
- optional ATTENDIGO_HELP_CLOUDFLARE_MODEL (default @cf/meta/llama-3.1-8b-instruct-fp8-fast)
- optional ATTENDIGO_HELP_AI_DAILY_LIMIT (default 100 attempts per process per UTC day, maximum 500)

Use a Workers Free account if no charges are allowed. The application cap is
process-local, not a billing guarantee; Cloudflare enforces account limits.
No automatic fallback to a paid provider when Cloudflare is selected.
Only verified topic titles, role-specific approved steps, and a fixed
explanation request go to AI, not the raw question or any user records.
Simple queries are answered locally; asking why/explain or following up may
use the optional AI. AI explanations are supplemental; the actual
illustration and live anchors come exclusively from the approved catalog.

## Version-aware Help Intelligence Center

Super Admin → Platform overview → Help Intelligence Center. The release
inventory uses only the deployed catalog and reviewed source fingerprints.
New/unmapped topics, changed source dependencies and invalid anchors are
quarantined until reviewed. The shared portal/navigation/catalog fingerprint is
intentionally conservative: shared code changes can require multiple reviews.
Hybrid and automatic modes accept only unchanged reviewed baseline content or
explicitly approved current fingerprints; manual mode requires approval.
Static navigation candidates identify potential documentation gaps, not an
automatically generated guide. Retiring a topic immediately blocks online
staff answers, model calls and new tours; restoring it does not override
validation. Every governance write is Super Admin-only, version-checked and
audited. AI budget reservations are database-atomic by UTC day. No paid
fallback is used when Cloudflare is selected; provider account limits still
determine billing. Existing OpenAI credentials may be selected explicitly.
No credentials are accepted in the browser.

Offline help uses the last verified school-account policy in the current tab
for up to one hour. Remote retirement takes effect when the tab reconnects.
A fresh offline session must reconnect before using role-specific guides.
A catalog revision mismatch requires reloading Attendigo. Developers review
the exact source and update the reviewed manifest when publishing changed
guides. A Super Admin can approve a structurally valid guide after checking
its controls and role permissions.


## Consolidated walkthrough recovery (2026-12-09)

The staff Help & Support dock and assistant provide a permanent searchable
walkthrough entry. No AI response or paid provider is required. SF1 has a
read-only navigation and six-control tour; only the user may choose a file,
resolve warnings, or confirm an import. SF1 preview and saving stay online-only.

The SF1 contract scopes the shared portal markup, portal code and help catalog
to reviewed import-related regions, while retaining full-file checks for
security, role permissions, unified navigation, SF1 routes and the scope code.
Missing scope markers or changed reviewed content fail closed. The existing
Node regression suite checks active SF1 review status, scoped dependencies and
role-safe anchors. Other topics keep their conservative existing review rules
until individually reviewed and migrated; do not bulk refresh their hashes.

A successful role-scoped policy is cached in sessionStorage for up to the
existing one-hour verification window. An offline reload may reuse it only
with a verified same-account offline lease and matching catalog revision;
its expiry is capped by the lease. No records, passwords, tokens or questions
are cached. An online rejection, revision mismatch or offline-authorization
expiry clears it. Offline guidance cannot learn about remote retirement until
reconnection. Fresh sessions without a valid cache must reconnect. Browser
and device acceptance, and review of remaining topics, remain release gates.

## Workspace walkthroughs in the coordinated candidate

Super Admin, School Admin, Principal, Department Head, Teacher, Gatekeeper,
Student and Parent share one Help Guide runtime, catalog and review policy.
The workspace review binds each guide's opening tags and instructions to the
role checks and runtime. A changed contract requires review. The School Admin
walkthrough follows the existing Needs review, Today's class attendance, and
active-year enrollment controls. Principal SDO coordination uses the existing
Administrative Requests menu.

Super Admin help uses the platform session and requires a connection. Student
and Parent guides use built-in instructions with AI disabled. Local guidance
for a verified school account is limited to the same account, school and role,
and to the expiry of its verified offline lease.

## Current module walkthroughs (v578 candidate)

Nineteen module-specific walkthroughs supplement the eight role workspace
introductions and the independently scoped SF1 tour. Each module walkthrough
binds its actual control anchors, relevant feature source, current navigation,
role permissions and review evidence. Leave filing, department recommendation,
Principal decisions and School Admin records/SDO coordination are distinct
journeys. Class attendance follows the learner-scans-teacher model, keeps
unmarked learners distinct from absences, and distinguishes pending offline
work from confirmed records. ECR, SF9, grading rules, class register monitoring,
DTR, SF2, lunch attendance, gate verification, student QR and parent grade
acknowledgment use the current workflow rather than obsolete instructions.

The runtime prioritizes a reviewed guide for the active module, respects
adviser eligibility, and can highlight controls in the explicitly scoped
leave dialog. Foreign dialogs end the tour. All steps remain advisory; only
the user can submit, approve or change records. Existing retirement, review,
account-bound offline policy, and authorization checks remain in force.

These are source-reviewed candidate changes with regression coverage added.
Exact-head CI, hosted authenticated walkthroughs and device acceptance still
require execution. Unreviewed legacy topics are not bulk-approved.
