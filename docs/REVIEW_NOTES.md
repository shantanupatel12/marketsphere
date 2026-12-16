# Notes for the live technical review

**Journey to trace (browser → database):** Wallet tab → Send → `apps/web/src/app/page.tsx` (`send`) → `lib/api.ts` (adds `Idempotency-Key`) → `POST /api/v1/transfers` in `apps/api/src/routes/transfers.ts` → `ledger/engine.ts: transfer()` → `postEntry()` (locks, checks, writes entries) → triggers in `001_core_ledger.sql` → response.

| File | What it does |
|---|---|
| `apps/api/db/migrations/001_core_ledger.sql` | Ledger tables, immutability triggers, deferred balance trigger, state-transition trigger |
| `apps/api/src/ledger/engine.ts` | The only code that moves money: `postEntry`, `transfer`, `reverseTransaction`, `refundPayment`, `applyProviderEvent` |
| `apps/api/src/routes/*.ts` | HTTP layer: validation, role checks, error mapping |
| `apps/api/src/auth/*` | JWT, TOTP-style MFA, step-up token, role middleware |
| `apps/api/src/lib/webhook.ts` | HMAC signing and verification (constant-time compare, 5-minute tolerance) |
| `apps/api/src/ai/*` | Provider boundary, versioned prompts, tool allowlist |
| `services/analytics/app/calc.py` | Decimal fee, interest, statement, reconciliation, risk flags |
| `apps/api/scripts/incident.ts` | Failure drill |
| `apps/api/src/demo/seedDemo.ts` and `POST /auth/demo-login` in `routes/auth.ts` | Demo accounts and the optional password-less demo login (off unless `DEMO_LOGIN_ENABLED=true`) |

**Be ready to explain:** why locks are taken in id order; why the balance check is after the lock; why a failed request does not keep its idempotency key; why the AI cannot move money; what is mocked (provider, MFA, AI model); what is missing (Redis, pgvector, MCP, LangGraph, backups).

**Small changes you may be asked for, and where:** fee percent → `analytics/app/calc.py`; step-up threshold → `STEP_UP_THRESHOLD`; new role → `users.role` check in `001_core_ledger.sql` + `auth/middleware.ts`; new validation rule → the Zod schema in the route file; new test → copy a pattern from `tests/api.test.ts`.
