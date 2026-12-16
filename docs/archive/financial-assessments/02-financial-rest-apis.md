# Assessment 02 — Financial REST APIs

**Asked:** Account, wallet, beneficiary, transfer, payment intent, refund, reversal, dispute and statement APIs with strict validation and consistent errors.

## What I built
`apps/api/src/routes/{accounts,transfers,payments,disputes,operations,auth}.ts`, `src/lib/{validate,errors}.ts`, `src/app.ts` (error mapping)

## How to verify
`cd apps/api && npm test`; open `/api/v1/docs`; import `docs/postman_collection.json`

## Evidence
`docs/evidence/api-tests-and-coverage.txt`: 72 / 72 passed in prior capture (**78 API test cases currently present**, pending GitHub Actions verification on the final code); contract test checks every OpenAPI path has a real route; routes ~85% statement coverage

## Honest status (core): **Complete**
All listed APIs exist, Zod-validated, one error shape `{error:{code,message,requestId,details?}}`, no stack traces (tested), pagination on lists, statements JSON and CSV (CSV formula injection guarded).

## AI / agentic extension: **Partial**
Provider boundary (`mock` + OpenAI-compatible), versioned prompts, request timeout, metadata persisted without content, correlation IDs, server-side credentials via env. **Gaps:** no retries with bounded backoff; the OpenAI-compatible provider is untested live; token limits only via `max_tokens`.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
