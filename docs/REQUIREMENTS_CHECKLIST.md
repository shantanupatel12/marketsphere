# Requirement checklist (status verified against code and tests, 2026-12-13)

Legend: **Complete** = implemented and covered by a passing automated test or runnable script. **Partial** = some of it works. **Mocked** = simulated on purpose. **Missing** = not built.

| # | Requirement (brief section) | Status | Evidence |
|---|---|---|---|
| 1 | Backend Node + Express + **TypeScript** | Complete (non-strict: `noImplicitAny` off) | `apps/api/tsconfig.json`, `tsc --noEmit` = 0 errors |
| 1 | Next.js frontend, Zod, Vitest, GitHub Actions | Complete (CI green on first push) | `apps/web`, `.github/workflows/ci.yml` |
| 2 | Double-entry ledger, immutable entries | Complete | `001_core_ledger.sql`, test "ledger entries cannot be updated or deleted" |
| 2 | NUMERIC precision, no floats | Complete | `NUMERIC(20,4)`, `parseAmount`, tests "rejects floats…", Python Decimal tests |
| 2 | Balance constraints, UPDATE/DELETE triggers | Complete | tests "unbalanced transaction cannot be committed", "wallet cannot go negative…" |
| 2 | Traceable transactions | Complete | `audit_log`, request IDs, `ledger_transactions.requestId` linkage, audit tests |
| 3 | Atomic transfers, idempotency, row locks | Complete | engine tests incl. 20 parallel same-key requests; mutation check (removing `FOR UPDATE` fails 2 tests) |
| 3 | Transfer **state machine** | **Partial** | DB trigger enforces pending→completed/failed, completed→reversed (tested). App flows create transfers directly as `completed`; no endpoint creates `pending` transfers |
| 3 | Insufficient-funds protection | Complete | tests "refuses insufficient funds…", boundary test |
| 3 | Refunds and reversals | Complete | reversal tests (incl. concurrent), refund tests (partial, full, over-refund) |
| 3 | Accounts, wallets, beneficiaries, payment intents, disputes, statements | Complete (statements JSON + CSV) | `api.test.ts` |
| 3 | REST APIs with Zod validation | Complete | `src/routes/*`, validation tests |
| 4 | JWT auth, 5 roles, RBAC | Complete | auth and role tests |
| 4 | Simulated MFA | **Mocked** | TOTP-style code; `GET /auth/mfa/demo-code` reveals it outside production |
| 4 | Protect sensitive operations | Complete | step-up re-auth for large transfers, reversals, dispute refunds, AI approval |
| 5 | FastAPI: fee, interest, velocity/risk flags | Complete as a service; **not called by the API yet** | `services/analytics`, 10 tests |
| 6 | AI assistant: mock provider, 2 read tools, propose transfer, human approval | Complete (mock) | `ai.test.ts` (15), `ai-eval.test.ts` (2) |
| 7 | HMAC webhook simulator, signature validation, replay/dup protection | Complete (provider is simulated) | webhook tests |
| 7 | Incident script: duplicate webhook + reversal | Complete | `npm run incident`, 7/7 |
| 8 | Dashboard: login, balance, transfer, history, payments | Complete | `apps/web`; manual browser run with screenshots (not an automated test) |
| 9 | Required tests (funds, duplicates, concurrency, invariant, refunds, webhooks, auth, validation) | Complete (prior 72 / 72 passed; 78 test cases present) | 78 API test cases currently present (65 core + 13 demo login; 72 / 72 passed in prior `docs/evidence/` capture, pending GitHub Actions verification on final code) |
| 10 | docker-compose, CI workflow, README, `.env.example`, docs | Complete as files; **CI builds the 3 images and passes; compose stack not run end to end by me** | files present |
| 10 | OpenAPI + Postman | Complete (generated from code) | `docs/openapi.json`, contract test checks every documented path has a route |
| 11 | No secrets committed, separate DB, no floats, immutable ledger | Complete | `.gitignore`, `.env.example` only |
| 12 | Public repo, live URL, YouTube video, PDF report | **Pending** (owner action) | see `docs/SUBMISSION.md` |
| extra | One-click demo login (not in the brief) | **Mocked / demo only** (off by default, password bypass for six fixed demo accounts) | `tests/demo-login.test.ts` (13 test cases present, pending GitHub Actions verification), `apps/web/tests/demo-access.test.tsx` (4 passed), README |
| extra | Dispute actions in the dashboard (investigate, refund with step-up, reject) | **Partial** | backend endpoints tested in `api.test.ts`; dashboard UI verified only via manual browser run on a clean database (no committed automated UI test or runnable script) |
| extra | Expired token returns to the login screen | Complete | `apps/web/tests/api-client.test.ts` (4 expired-session/reauth/logout tests passed; 12 / 12 total web tests passed) |
