# Classroom Toolkit

Teachers open **Teaching & Classes → Classroom Toolkit**. The direct portal route is
`/portal.html?view=classroomToolkit`; existing route and role checks apply.

## Included tools

| Tool | Classroom behavior |
| --- | --- |
| Timer & Stopwatch | Presets and custom countdowns, elapsed time, pause/resume/reset, optional completion chime |
| Quick Group Maker | Balanced teams or pairs from students marked present, with optional keep-apart rules |
| Smart Recitation Picker | A spinning wheel for the selected class meeting, with attendance exclusions and optional no-repeat rounds |
| Participation Tally | Private, undoable contribution counts for the selected class meeting and school date |
| Lesson Agenda | Editable steps, duration estimates, ordering, and a highlighted current step |
| Task Board | Do Now, activity checklist, or 3–2–1 exit prompts, plus an early-finisher instruction |
| Work Mode | Labeled silent, whisper, and group-talk expectations |
| Scratchpad | Mouse, touch, or pen drawing; colors, eraser, undo, and clear |
| Team Scoreboard | Editable team names, points, team management, undo, reset, and an optional celebration |

**Focus Mode** projects the selected tool and its current state. Exit Focus Mode
to choose a different tool. Switching tools preserves the lesson timer, generated
groups, picker round, drawing, task, agenda, and scores.

It uses native fullscreen when supported and a fixed presentation surface otherwise.
Exit and Escape return to the original teacher workspace. Group members and the
selected learner are intentionally shown in their respective tools; participant
exclusion lists and account administration controls are not projected.

The separate, collapsed roadmap lists eight planned tools. These are not launchable.
There is no QR generator in the toolkit. Existing attendance QR workflows are unchanged.

## Appearance and behavior

The gallery follows the portal's adaptive school palette, Inter typography, and
light/dark appearance. Desktop uses a grid; phone layouts use rich rows. Teachers
can search, filter categories, and star favorites. Motion follows both the teacher's
toggle and the operating system's reduced-motion preference.

The timer is timestamp based, so switching tools or portal views does not reset it.
A timer that finishes while the toolkit is hidden does not play a delayed chime
when the teacher returns. Closing or reloading the page ends the local lesson session.

## Data and integration

`public/portal.js` initializes the module after its verified staff identity is
available. It reuses the existing authorized roster request, and supplies only
`studentId`, `fullName`, `gradeLevel`, and `section`. Validated offline hydration supplies the same reduced context when available.

The picker, grouping and tally use the selected class meeting’s current register.
Subject registers use manual attendance marks and accepted class check-ins.
Advisory registers use accepted advisory check-ins and recorded whole-day absences.
If the class has several authorized meetings, the teacher selects the meeting.
Activities and tally writes require a connection.

Classes are identified by normalized grade and section. Student IDs, rather than
names, identify participants. A learner excluded from an activity is not marked
absent and no official attendance record is changed.

Favorites, layout, motion preference, timer duration, and group count are saved
under `attendigo.classroom-toolkit.v1:<schoolId>:<userId>`. These are the complete
persistence allowlist. Class lists, picker history, groups, teacher-authored text,
drawings, and scores stay in memory and clear on sign-out or reload. Switching
accounts or schools destroys the previous instance.

The module API is `window.AttendigoClassroomToolkit` with `mount`, `updateContext`,
`setVisible`, and `destroy`. The portal owns authentication and roster scope; the
module also rejects nonteacher or incomplete identity contexts. Session clearing
destroys the toolkit before navigation, including on an API 401. A pending roster
response cannot remount it after session clearing.
An expired offline authorization also destroys the session and exits Classroom
View. A verified role change on reconnect revokes the previous toolkit immediately.

## Live Activity

The Teacher Portal opens Multiple-Choice Pulse, Question Parking Lot, Flash
Review, Brain Break, Word Cloud, and Confidence Poll. Enrolled students use the
single Live Activity card in the Student Portal. The parking lot can stay open
while another activity runs. Teachers approve questions before projecting them. New Word Clouds can automatically
display words as students respond. Focus Mode shows results without student names.

For Word Cloud, teachers choose a per-student limit of 1, 3 (the default), 5,
or unlimited responses. New Word Clouds default to **Review first**. Auto-display
is an explicit opt-in that publishes unreviewed new submissions immediately.
Existing activities retain their selected mode. Question Parking Lot always
requires teacher approval. Focus Mode never opens a moderation panel: it shows
approved submissions, a pending count, and instructions to review on another
device. It can pause auto-display but cannot enable it.

**Private review while projecting:** on a separate phone or non-mirrored screen,
sign in to the same Teacher Portal, select the same assigned class and active
Word Cloud or Question Parking Lot, and choose **Open private review**. Approve &
publish a submission to display it; leave inappropriate submissions unpublished.
Use Hide on previously published submissions to remove them. The projected view
updates on its next polling cycle (approximately two seconds). If the entire
device screen is mirrored, stop sharing before opening private review. Opening
Focus Mode, changing tool/class, closing review or leaving the toolkit clears
the local private queue. Private review is an authenticated teacher-only request
scoped to the selected activity; ordinary activity polling excludes pending
free text. Responses are served with Cache-Control: no-store.

Multiple-Choice Pulse and Confidence Poll support live anonymous result charts
while voting is open, and teacher controls to hide/reveal them without ending
the activity. The Student Portal shows responses submitted and remaining;
the API enforces each limit and rejects duplicate words from the same student.
Unlimited mode has a two-second pause between submissions to reduce spam.
Existing activities created before this setting retain their original limit of one.
No schema change is required because settings use the existing activity JSON column.

Live activities and private tally saves use migration
`106_classroom_live_activities.sql`. Run the normal migration process before
serving the updated portals. Portal assets are cached under
`attendigo-v512-private-classroom-review`.

## Verification

Run the existing unit suite with `npm test`.

The focused browser checks use synthetic data and a local HTTP fixture, without
connecting to the application database:

```sh
node scripts/check-classroom-toolkit.cjs
node scripts/check-classroom-toolkit-portal.cjs
PLAYWRIGHT_BROWSER=webkit node scripts/check-classroom-toolkit.cjs
PLAYWRIGHT_BROWSER=webkit node scripts/check-classroom-toolkit-portal.cjs
```

`CHROMIUM_PATH` may select an installed Chromium executable. The responsive CI
workflow installs Chromium and WebKit and runs both scripts in each engine.

The tool checks cover identity isolation, roster normalization and membership,
no-repeat behavior, timer persistence, injected-text safety, real canvas drawing,
keyboard/fullscreen fallback, draft retention, empty states, and responsive themes.
Presentation checks cover all eight active tools, switching without leaving
fullscreen, preserved state, interactive drawing, and tablet/phone layouts.
The portal checks exercise the real controller and navigation with fixture API
responses: verified initialization, sanitized context, no duplicate roster request,
browser history, mobile/tablet/desktop geometry, roster failure, and role rejection.
