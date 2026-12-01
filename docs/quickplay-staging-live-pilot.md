# AttendiGo QuickPlay: Staging live pilot

**Scope:** the existing staging-only four-game QuickPlay gallery now connects teachers and students through short-lived, school/class-scoped sessions. No production deployment is part of this change.

## Teacher use
1. Open Teacher Portal > Teaching & Classes > Classroom Toolkit.
2. Select your authorized class in the toolkit's class picker.
3. Open QuickPlay Game Arena and choose Mystery Wheel, Team Sprint, This or That, or Word Detective.
4. In the **Play together** card, select **Start live for students**.
5. Run the game in Classroom View. Teacher-only side controls are hidden in Classroom View. Select **End student game** or close the QuickPlay window to end participation.

## Student use
Students sign into the existing Student Portal. A **Live now** banner appears beneath the portal header. They tap **Join game**; no extra login or attendance QR is required. All API operations use the existing protected HttpOnly student session. The student can:
- vote for one of two options, automatically counted;
- watch team progress and record participation once per challenge round;
- see the wheel result and mark the challenge completed;
- guess a hidden word; only correctness is stored, not the guess text.

The teacher starts a new session to replace any earlier live session in the same class. Students can respond once per round; new wheel spins, team challenges and revealed word clues start another round. Vote totals are hidden from student clients until the teacher reveals them.

## Privacy and storage
- Database table names: quickplay_live_sessions, quickplay_live_responses.
- Sessions expire after 20 minutes; ended sessions are inaccessible in Student Portal.
- Old data is purged when a new teacher session starts after a day of expiration. This is best-effort cleanup, not a guaranteed timed deletion; add a scheduled cleanup job before wider use.
- No PDFs, uploads, original word guesses, or AI-generated question sets are stored.
- Student identity and class are determined by authenticated session and active enrollment; the client cannot choose school or student IDs.
- The Word Detective secret is held server-side; student responses contain masked letters only.
- The projected Classroom View hides teacher-only sidebar controls; secret setup is not allowed in Classroom View.

## Pilot constraints
The pilot uses 4-second student polling and 2.5-second teacher polling. It is suitable for functional testing with a limited class and is **not load-tested for thousands of concurrent users**. Quiz Battle, AI question generation, saved question bank, and PDF extraction are **not implemented in this live pilot**; a dedicated configured AI key and consent/retention/cost controls are needed before they should be activated.

## Verification
Run \`node --test tests/quickplay-live-staging.test.js\` and the standard \`npm test\` suite.
Test with one assigned teacher and two separate student accounts in the **staging** environment:
- student from matching class can see/join; a student from another class cannot;
- student response is saved once (including retries), and counts update;
- student vote percentages remain hidden until teacher reveal;
- word secret is absent from student network responses, even after wrong guesses;
- teacher can publish wheel challenges, advance race rounds, and reveal word clues;
- ending the game removes the student banner and closes the active session;
- no attendance or DTR records change.
