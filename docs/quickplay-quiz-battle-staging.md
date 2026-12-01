# Quiz Battle — AttendiGo staging pilot

Quiz Battle is the fifth game in **Teacher Portal → Teaching & Classes → Classroom Toolkit → QuickPlay Game Arena**.

## Teacher workflow (no questionnaire required)
1. Select the authorized class from Classroom Toolkit.
2. Choose **Quiz Battle** in the Game Arena.
3. Pick a 3- or 5-question ready-to-play pack (Science, Mathematics, English) and 15, 20, or 30 seconds per question.
4. If needed, choose **Review privately** to check answer keys and edit a question. Do not expose this preparation view while screen sharing with students.
5. Tap **Launch live Quiz Battle**. Students see the **Live now** banner.
6. In Classroom View, choose **Start question 1** after students have joined. The large A/B/C/D choices are projected; **no answer key is projected until Reveal**.
7. Reveal the correct answer, discuss, and advance. Scores count one point for each correct answer; students are assigned consistently to Team Ocean or Team Sunset using a deterministic hash of session and student IDs (not a guaranteed balanced roster grouping).
8. After the last question, **Show final results**. **End game** clears the Student Portal banner.

## Student workflow
Sign into the existing Student Portal, tap the Live now game banner, and answer once per question before the server-enforced countdown ends. Answers are scored privately on the server. Before reveal, students cannot see the correct answer, other students' answer choices, or their newly earned points. After reveal, they see the correct choice and feedback. The final battle shows the winning team and personal points.

## Question sources and limitations
- **Works immediately:** four curated 5-question packs; teachers can choose three or five, edit text/options, and approve modified questions.
- **Optional:** teacher-authenticated AI topic generation of 3 or 5 draft questions, rate limited and validated. It requires a dedicated **ATTENDIGO_QUIZ_AI_API_KEY** (and optional ATTENDIGO_QUIZ_AI_MODEL); without a key the UI shows it as unavailable and the starter packs remain usable. Do not reuse the Help Assistant key without deliberate configuration.
- There is **no PDF upload, document parsing, permanent quiz bank, or automatic current-lesson extraction** in this pilot. Questions are retained only within 20-minute transient game sessions and deleted after a one-day expiration grace period by a bounded hourly cleanup.
- This staging pilot uses polling on existing secure teacher/student routes and has not been load-tested for thousands of simultaneous students. The server serializes responses per game, which is suitable for small pilot classes but not a verified mass-concurrency architecture.
- The teacher must review AI-generated academic questions and answer keys. All quiz interactions are separate from attendance and official grades.

## Security and acceptance checks
1. Teacher can launch only for an authorized class; student can access only matching class.
2. A student submitting twice in one round does not get an extra point, even using a new response ID; after time expires or reveal, answers are rejected server-side.
3. Student GET responses before Start contain no question; after Start contain options but **no correctIndex**, explanation, or option distribution; after Reveal contain the answer and feedback.
4. Team scores stay unchanged for the active question until Reveal; no individual student leaderboard or names are projected.
5. Teacher can reveal, advance, finish, and explicitly close the game; students no longer see closed sessions.
6. No migrations are applied to production. Production branch and database remain unchanged.

Verification: run \`node --test tests/quickplay-quiz-battle-staging.test.js\`, then \`npm test\`. Test against one staging teacher account plus two staging student accounts before wider use.
