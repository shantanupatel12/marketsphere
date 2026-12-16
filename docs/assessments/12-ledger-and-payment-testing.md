# Assessment 12 — Ledger and payment testing

**Asked:** Test insufficient funds, duplicates, concurrency, reversals, webhook replay, rounding boundaries, failed settlement, invariants.

## What I built
`apps/api/tests/{ledger-engine,api,ai,ai-eval,demo-login}.test.ts`, `tests/helpers.ts`, `tests/global-setup.ts`

## How to verify
`cd apps/api && npm test` (needs Postgres)

## Evidence
`docs/evidence/api-tests-and-coverage.txt`: **72 / 72 passed** in prior capture (80.3% statements, `ledger/engine.ts` 94.7%); **78 API test cases are currently present** (pending GitHub Actions verification on the final code). Each listed scenario has at least one test.

## Honest status (core): **Complete**
Tests run against a real PostgreSQL (schema recreated per run), not mocks. **Gap:** no property-based or load tests; the web UI has 12 unit tests (`api-client.test.ts` + `demo-access.test.tsx`).

## AI / agentic extension: **Partial**
Golden set `eval/golden.json` (20 tool-selection + 6 safety cases) with thresholds; deterministic tests for tool permissions, approval states, provider failure, timeout and garbage tool output. **Gaps:** no groundedness/retrieval/latency/cost metrics, no human review rubric.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
