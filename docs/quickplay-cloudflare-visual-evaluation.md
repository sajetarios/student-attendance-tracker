# AttendiGo staging: Cloudflare visual-quiz API evaluation

## Why this is a separate experiment

The user needs **accurate Mathematics and Science questions with graphs and illustrations**, not only ordinary text questions. Workers AI can analyze individual images, but its PDF-to-Markdown conversion extracts **text** and does not preserve diagram pixels. We must test **two different capabilities** before considering any live Quiz Battle integration:

1. **PDF text route** — multipart PDF `/ai/tomarkdown`, then a text question-generation request.
2. **Vision route** — a real sample graph/illustration as a PNG/JPEG `image_url` input to the Workers AI model.

**Not yet implemented:** automatic extraction/rasterization of PDF figures and page images, embedding those figures in a student quiz, equation/graph rendering in the game, and automatic factual checking of generated answers.

The evaluator does **not** alter `attendigo.tech`, the teacher portal, the student portal, existing quiz data, or automatic production deployments. Nothing sends lesson PDFs unless an operator explicitly executes the harness with credentials and a sanitized sample. No OpenAI or Gemini calls; no automatic paid fallback.

## API models and charges

The currently permitted Cloudflare-hosted models are:

- `@cf/google/gemma-4-26b-a4b-it` (default; vision and zero data retention)
- `@cf/meta/llama-4-scout-17b-16e-instruct` (vision and zero data retention)

Cloudflare currently documents **10,000 free neurons daily** on Workers Free, with requests failing when the allocation is exhausted. The model catalog, prices, access, terms, and account tier can change. **Use a Workers Free plan, not Workers Paid or an AI Gateway plan with third-party unified billing**, while evaluating zero-cost operation. Check Cloudflare's dashboard to confirm account tier and remaining allocation. This test makes **direct Workers AI REST calls only**.

Official references:

- https://developers.cloudflare.com/workers-ai/platform/pricing/
- https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
- https://developers.cloudflare.com/workers-ai/models/llama-4-scout-17b-16e-instruct/
- https://developers.cloudflare.com/workers-ai/features/markdown-conversion/how-it-works/
- https://developers.cloudflare.com/workers-ai/features/markdown-conversion/usage/rest-api/
- https://developers.cloudflare.com/workers-ai/get-started/rest-api/

## Safe manual evaluation

1. Create/use a **Cloudflare Workers Free** account and open its Workers AI dashboard → **Use REST API**.
2. Create a **Workers AI scoped API token** and copy your 32-character **Account ID**. Do not share the token in chat, GitHub, lesson files, screenshots, or browser code.
3. On your own trusted machine, set environment variables:
   ```sh
   export ATTENDIGO_CLOUDFLARE_ACCOUNT_ID='YOUR_ACCOUNT_ID'
   export ATTENDIGO_CLOUDFLARE_AI_TOKEN='YOUR_PRIVATE_TOKEN'
   export ATTENDIGO_CLOUDFLARE_TEST_CONFIRM_PUBLIC='1'
   ```
4. Use **artificial, public-domain, or non-confidential sample lessons only**. Never upload DepEd student records, grades, LRNs, photographs of identifiable students, or internal records in this evaluation.
5. Run two separate trials:
   ```sh
   node scripts/quickplay-cloudflare-evaluate.cjs --pdf sanitized-lesson.pdf --count 3
   node scripts/quickplay-cloudflare-evaluate.cjs --image sample-coordinate-graph.png --count 3
   ```
   To compare Scout: add `--model @cf/meta/llama-4-scout-17b-16e-instruct`.
6. Manually score the results: correctness of the marked answer, fidelity to the supplied lesson, correctness of coordinate values/axis labels, visual understanding, distractor quality, response time, and effect on free-neuron balance.

The evaluator keeps the source PDF and image in memory. The PDF is forwarded to Cloudflare for Markdown conversion; image samples are forwarded as data URIs for vision analysis. It does not store source files in AttendiGo or Supabase, send data to OpenAI, or run automatically. AI-provider security and logging policies still apply.

## Results interpretation

- **PDF trial:** proving text extraction and question JSON **does not** prove graph interpretation. Models must not invent graph-dependent facts from text-only PDFs.
- **PNG/JPEG trial:** proving the vision endpoint can receive a graph **does not** prove its mathematics or answer key is correct. Check manually against a known answer key.
- **If quota is exceeded:** test stops. Do not use a paid fallback.
- **If model access fails:** review the API token permission and free-tier model availability; do not automatically purchase credits.

## Release gate

Keep this experimental branch out of production. Add a secure PDF-page image extraction pipeline, actual visual quiz rendering, teacher review/approval, zero-paid-fallback policy, error handling, authentic account tests, and visual browser tests **before** deploying a visual Question Maker to staging teachers.
