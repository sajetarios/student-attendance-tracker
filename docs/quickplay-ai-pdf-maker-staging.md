# Smart Quiz Studio — Cloudflare-only staging

Both lesson-topic and PDF question generation use the configured Cloudflare Workers AI model. The former raw PDF endpoint returns HTTP 410; no OpenAI request, raw PDF transmission, or paid-provider fallback remains in Smart Quiz. The original PDF stays in the teacher's browser (25 MiB limit).

Teachers choose 1–100 questions and click Generate once. The browser automatically sends bounded sequential batches: up to 10 topic questions or five visual questions and two selected pages per request. Completed drafts are retained if generation stops, reaches a provider/daily limit, or returns repeated questions. The server preserves five topic or three visual requests per teacher per five minutes, a shared in-flight guard, and a combined staging daily cap of 30 requests. Local cooldowns return retryAfterMs and resume automatically while the studio stays open. Upstream limits fail closed and require an explicit resume. Canceling prevents further batches, not necessarily a provider call already sent. Large quizzes may take multiple quota windows, and visual payload limits still apply. No guarantee of zero Cloudflare charges beyond the account's own billing configuration.

Teacher review remains mandatory before launch. Automated tests mock Cloudflare; real-provider quality and quotas must be verified separately.
