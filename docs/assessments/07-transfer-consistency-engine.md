# Assessment 07 — Transfer consistency engine

**Asked:** Atomic double-entry transfers, balance checks, idempotency keys, state transitions, safe concurrent requests; explain locking.

## What I built
`apps/api/src/ledger/engine.ts`, `001_core_ledger.sql`, `docs/ARCHITECTURE.md`

## How to verify
`npm test`; `npm run incident` (25 parallel transfers)

## Evidence
20 parallel same-key requests → one transfer; concurrent transfers cannot overdraw; opposite-direction transfers do not deadlock; two concurrent reversals → one wins. Mutation check: removing `FOR UPDATE` made 2 tests fail.

## Honest status (core): **Complete (state machine Partial)**
Pessimistic locking in id order, balance check after the lock, idempotency with request hash, DB-level backstops. **Gap:** the state machine is enforced by a DB trigger, but the app only creates `completed` transfers; `pending`/`failed` are not used by any endpoint.

## AI / agentic extension: **Partial**
A bounded propose → approve workflow with human approval and idempotent execution (tested, including double approval). **Gaps:** no LangGraph or graph framework, no checkpoint/resume, no multi-step planning.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
