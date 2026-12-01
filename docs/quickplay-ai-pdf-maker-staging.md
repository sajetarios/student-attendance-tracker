# AttendiGo staging: AI + PDF Question Maker (Quiz Battle)

This feature extends the fifth QuickPlay game. **No production rollout or database migration.**

## Teacher navigation
1. Sign in to **AttendiGo Staging** as an authorized teacher.
2. Open **Teaching & Classes → Classroom Toolkit → QuickPlay Game Arena → Quiz Battle**.
3. Choose a class in the game setup window.
4. Choose one of three permanently visible methods:
   - **Ready Questions** — no API key or preparation needed.
   - **AI by Topic** — enter an academic lesson topic; generate three or five multiple-choice questions.
   - **AI from PDF** — choose a teacher-owned lesson PDF of at most 3 MB; consent that it contains no student records, and generate three or five questions.
5. Use **Review privately** to inspect/edit answers, then approve and launch. Never project the private review screen.

If the key is missing, the AI/PDF tabs remain **visible** with an actionable setup explanation and their Generate buttons disabled; the curated questions remain available.

## Staging configuration (server-side only)
Set a dedicated OpenAI API key in **Render staging** as \`ATTENDIGO_QUIZ_AI_API_KEY\`. Optionally set \`ATTENDIGO_QUIZ_AI_MODEL\` to a PDF-capable OpenAI Responses model; otherwise it defaults to \`gpt-4.1-mini\`.
Do **not** add a key to browser JavaScript, localStorage, or student accounts; do **not** automatically borrow the Help Assistant's key without explicit operational approval. Validate key billing, API access, cost and school policy before enabling.

The request uses the Responses API \`text.format\` strict JSON schema and, for PDFs, \`input_file\` with a base64 \`data:application/pdf\` URL and \`detail:low\`. The provider processes the file transiently with \`store:false\`. Teacher review is required. This is a provider processing setting; it does not independently guarantee zero external retention, and the school must confirm its document-handling policy.

## Resource and privacy guards
- Teacher-only endpoints behind existing school authentication:
  - \`GET /api/teacher/quickplay/quiz/packs\` returns curated packs + AI status + PDF limit.
  - \`POST /api/teacher/quickplay/quiz/generate\` accepts short topic + count.
  - \`POST /api/teacher/quickplay/quiz/from-pdf\` accepts a base64 PDF + filename + count.
- At most **3 MiB** per PDF. Check name, base64, PDF signature and EOF; the normal app JSON body limit is 10 MiB.
- Five generation attempts per teacher per rolling five-minute window; one in-flight request per teacher on each application process.
- Maximum 45 seconds per model call; server controls model credentials and output schema.
- No original PDFs are written to PostgreSQL, Supabase Storage, Render disk or permanent quiz banks. The only retained content is the generated 3–5 question JSON inserted into the existing temporary Quiz Battle live session if the teacher approves/launches.
- PDF may contain scanned pages; the chosen vision-capable model may read them but teacher still must check the content.
- Never upload student names, LRNs, grades, medical or other personal records. The consent checkbox is mandatory before the upload action.
- PDF tokenization/image processing can incur provider charges; this has not been load-tested or cost-benchmarked at school scale.

## Test coverage
\`node --test tests/quickplay-question-maker-staging.test.js\` validates PDF constraints, missing API key, strict schema request, short-lived model file inputs, and quota locking with a fake provider.
\`node tests/quickplay-quiz-full-e2e.cjs\` (in the GitHub staging-only CI matrix) exercises real browser teacher UI, PDF chooser, consent, topic generation, private review and full teacher/student game flow against a disposable PostgreSQL database and a **mock model**. No external paid provider is contacted in CI.

A true paid-model acceptance test with the configured staging API key and a teacher-owned lesson PDF is a separate operational step; do not claim model quality or live key connectivity solely from mocked tests.
