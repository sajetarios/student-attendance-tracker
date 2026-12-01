# AttendiGo Staging - Visual PDF Question Maker

## Teacher workflow

Classroom Toolkit → QuickPlay → Quiz Battle → **AI from PDF**.

1. Upload a PDF less than 3 MB.
2. AttendiGo renders the PDF **locally in the teacher's browser** using same-origin bundled PDF.js (no public CDN), including graphics and diagrams.
3. Browse to the relevant graph/diagram pages; select up to two. Only selected **JPEG page snapshots** (≤160 KiB each) and up to 2,600 characters of extracted text per page are sent to Cloudflare Workers AI.
4. Confirm the lesson pages contain **no confidential or personal data**, especially student names, grades, LRNs, student photographs, parent details, or other records.
5. Cloudflare Gemma 4 26B vision drafts 3 or 5 multiple-choice questions. It must identify the source page for each; the app attaches that original page snapshot instead of trusting the model to generate a new image.
6. Teacher privately reviews and approves all answer keys, graphs, and mathematical expressions. Approval is required before launching.
7. The selected image travels with the temporary live Quiz Battle session. Students see the graph in their answer dialog and can zoom; the correct answer is hidden until teacher reveal.

The raw PDF is **never uploaded to AttendiGo or Cloudflare by this visual path**. Selected snapshots do pass through the AttendiGo API and live quiz image data is temporarily retained in the existing short-lived database game session. An automatic cleanup removes expired sessions; the current cleanup uses a 1-day grace after expiry. Do **not** claim that the source image is never stored or deleted immediately on closing.

## Security, limits and cost controls

- The new endpoint is protected by school-identity authentication and the TEACHER role. Active games continue to use the existing assigned-class authorization and tenant scopes.
- Enable only on the **attendigo-staging** Render service with `ATTENDIGO_QUIZ_VISUAL_PROVIDER=cloudflare` and existing private `ATTENDIGO_CLOUDFLARE_ACCOUNT_ID` / `ATTENDIGO_CLOUDFLARE_AI_TOKEN`. No credential is put in the portal, chat, repository, or server response. Production remains disabled.
- Staging model is pinned to Cloudflare-hosted `@cf/google/gemma-4-26b-a4b-it` (supports vision and zero data retention).
- No fallback to OpenAI, Gemini, or paid AI Gateway. Cloudflare model use counts against that account's allowance. The first 10,000 neurons/day are free; Workers Paid can charge past the allocation.
- One Cloudflare generation call per quiz request, no automatic retries, 45-second timeout, a global 30-request/day staging cap and three generations/teacher/5 minutes. These app caps are additional to Cloudflare's own quota, not a mathematical guarantee of zero billing if other workloads share a paid account.
- Only 1–2 distinct JPEG pages (160 KiB max each), at most 80 pages in the original PDF, max 3 MB original PDF.
- AI pages are **untrusted data**: ignore embedded instructions or requests to change model behavior.
- Media stored in game settings is validated strictly by MIME prefix, JPEG signatures, max size and short safe alt text. Strings are escaped in the browser.
- Formula rendering uses safe local MathML for a basic LaTeX subset (simple fractions, powers, roots, operators). It is not a full TeX renderer; teacher review is required.

## Scope and honest limitations

- AI can correctly read some labeled coordinate graphs (the synthetic P(0,1), Q(2,5) benchmark passed), but this does **not** establish general accuracy on scanned books, overlapping diagrams, complex graphs, arbitrary multi-page contexts or geometry.
- The page images are sent to the AI, rather than extracting individual vector graphic layers. Students see the **source PDF page**, not newly generated illustrations.
- The teacher can select **two pages maximum**, and generation is based only on those pages. This is a deliberate safety/cost compromise.
- The older OpenAI topic-based generator is independent and may incur separate API charges. This new visual path does not automatically invoke it.
- Accessibility: source images have captions and zoom controls; complex graphs still need descriptive teacher-authored alt text for comprehensive accessibility.

## Release gate

1. All unit and security tests green in both Chromium and WebKit.
2. PDF.js page rendering and live source image display verified on iPad/WebKit and Chromium with synthetic PDF.
3. Staging deployment live, tested and without errors.
4. Verify that `ATTENDIGO_CF_EVAL_ONCE=0` stays off; no other one-shot diagnostic jobs should execute.
5. Keep official production `attendigo.tech` untouched until repeated real teacher tests and a separate approval.

## Smart assessment update (staging)
- AI suggests bounded structured chart or process data, not executable markup. The browser renders AttendiGo-themed images and can crop the original selected page locally. Check every source value, label, axis and shape in private review. Only the selected visual is attached to the live question.
- Build 1–100 questions in batches (visual PDF: at most 5 per request, other AI modes: at most 10); existing quota caps remain. Drafts survive failed requests, and teachers can add, edit, remove and reorder questions. Current starter packs retain their own item limits. Aggregate image payload is capped at 7 MB of encoded image data. Longer live sessions scale with item count and per-question timer.
- No official gradebook writes, self-paced examination or persistent quiz library are introduced by this change. Real Cloudflare output still requires live teacher verification.

The consolidated studio retains the full-screen page-selection wizard, individual leaderboard, 25 MiB local PDF cap, and incremental drafts. The current AI provider caps are unchanged.
