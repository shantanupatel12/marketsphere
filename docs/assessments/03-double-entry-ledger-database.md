# Assessment 03 — Double-entry ledger database

**Asked:** Accounts, ledger entries, transactions, holds, settlements and audit tables with immutability, valid references, precision and constraints.

## What I built
`apps/api/db/migrations/001_core_ledger.sql`, `002_payments_disputes_risk.sql`, `apps/api/scripts/migrate.ts`

## How to verify
`cd apps/api && npm run db:migrate`; tests in `tests/ledger-engine.test.ts`

## Evidence
Tests: ledger entries cannot be updated/deleted; unbalanced transaction cannot commit; wallet cannot go negative with application code bypassed; illegal state jump rejected (all pass)

## Honest status (core): **Partial**
`NUMERIC(20,4)`, append-only entries (triggers), deferred balance trigger, CHECK constraints, foreign keys, append-only `audit_log`, `idempotency_keys`, payment `settlement_state`. **Gap:** **holds** (authorised-but-not-settled funds) are not implemented.

## AI / agentic extension: **Missing**
No pgvector, embeddings, chunking or retrieval, and no tenant/role-aware document tables.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
