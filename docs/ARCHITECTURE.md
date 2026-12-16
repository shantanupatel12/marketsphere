# Architecture

## Components

```mermaid
flowchart LR
  B[Browser<br/>Next.js dashboard] -->|HTTPS JSON + Bearer JWT| A[Express API<br/>TypeScript]
  A -->|SQL, transactions| D[(PostgreSQL<br/>ledger, audit)]
  P[Payment provider<br/>SIMULATED] -->|HMAC-signed webhook| A
  A -. optional, not wired yet .-> Y[FastAPI analytics<br/>Decimal]
  A --> M[Mock AI provider<br/>deterministic]
```

## Database (ER)

```mermaid
erDiagram
  users ||--o{ accounts : owns
  users ||--o{ beneficiaries : saves
  accounts ||--o{ ledger_entries : "has"
  ledger_transactions ||--|{ ledger_entries : "has 2+ (debit/credit)"
  ledger_transactions ||--o| ledger_transactions : "reverses (max 1)"
  payment_intents ||--o{ ledger_transactions : "settles / refunds"
  ledger_transactions ||--o{ disputes : "disputed by"
  accounts ||--o{ risk_alerts : "flagged"
  users ||--o{ idempotency_keys : "owns"
  users ||--o{ ai_proposals : "approves"
  webhook_events }o--|| payment_intents : "refers by provider_ref"
```

Tables: `users`, `accounts` (wallet | external | fee), `ledger_transactions`, `ledger_entries`, `idempotency_keys`, `audit_log`, `beneficiaries`, `payment_intents`, `webhook_events`, `disputes`, `risk_alerts`, `ai_requests`, `ai_proposals`.

## Transfer data flow

1. `POST /api/v1/transfers` with `Idempotency-Key`. Auth, Zod validation, beneficiary rule (customers can only pay own wallets or saved beneficiaries), step-up check if amount ≥ threshold.
2. `withTx` opens a transaction; the engine looks up `(user, key)`: same key + same body returns the stored response; same key + different body is a 409.
3. Both accounts are locked `FOR UPDATE` in id order; ownership, status, currency and balance are checked **after** the lock.
4. One `ledger_transactions` row and two `ledger_entries` (debit, credit) are written; balances updated; risk rules run; audit row written; response stored under the key.
5. At `COMMIT` the deferred trigger verifies debits = credits. Any failure rolls everything back, including the idempotency key.

## Decisions

- **Pessimistic locking** (not optimistic): wallet contention is the point of the test; waiting briefly is simpler and provably correct. Lock order by id prevents deadlocks (tested with opposite-direction transfers).
- **Rounding:** banker's rounding (`ROUND_HALF_EVEN`) to 4 decimals, applied once at the end of each calculation.
- **Settlement failure after spending:** the engine uses a SAVEPOINT; if the reversal cannot be applied because funds were already spent, the wallet is **not** pushed negative. A `settlement_shortfall` risk alert is raised for human follow-up.
- **TypeScript runtime:** the API runs through `tsx` (no separate compile step) so migrations and scripts resolve paths identically in dev, tests and Docker.
- **Security headers, request IDs, structured JSON logs, `/health`, `/ready`, `/metrics`, graceful shutdown** are in `src/app.ts` and `src/server.ts`.

## Not built (see checklist)

Redis/BullMQ, email/SMS sandbox, vector retrieval, MCP server, LangGraph, backup/restore automation, API → analytics call.
