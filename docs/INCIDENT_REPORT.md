# Incident drill report (simulated)

Run with `cd apps/api && npm run incident` against a disposable database. Real output: [`evidence/incident-drill.txt`](evidence/incident-drill.txt). The script exits non-zero if any invariant breaks, so CI runs it too.

## Timeline and results

| # | Scenario | Expected | Result |
|---|---|---|---|
| 1 | 25 parallel transfers of 10 from a wallet holding 100 | exactly 10 succeed, balance 0, never negative | PASS: 10 succeeded, 15 rejected |
| 2 | Same payment webhook delivered 12 times concurrently | credited once | PASS: balance 250.0000, one non-duplicate |
| 3 | `settlement.failed` after the customer already spent the money | wallet not pushed negative, a human is alerted | PASS: `settlement_shortfall` alert raised |
| 4 | Reversal of a wrongly sent transfer, then a second reversal | money restored, second attempt blocked | PASS |
| 5 | Direct SQL `UPDATE`/`DELETE` on ledger entries | rejected by the database | PASS |
| 6 | Global invariants | debits = credits, no balance drift | PASS: `healthy: true` |

## Root causes this design prevents

- **Double credit from retried webhooks:** `webhook_events.provider_event_id` is a primary key; the insert is part of the same transaction as the credit, so a duplicate cannot slip through even concurrently.
- **Overspend under concurrency:** the balance check happens after `SELECT … FOR UPDATE`, and `CHECK (balance >= 0)` backs it up.
- **Silent tampering:** triggers block changes to ledger history; corrections are new reversal entries.

## Corrective actions and recovery proof

Reversal is the correction mechanism (never an edit). After scenario 4 the ledger-health query reports `entriesBalanced: true` and `accountsDriftedFromLedger: 0`.

## Preventive tests

Each scenario has an automated test in `apps/api/tests` (`ledger-engine.test.ts`, `api.test.ts`).

## AI incident (Assessment 15 extension): **Partial**

Provider outage, slow provider (timeout), garbage tool output, kill switch (`AI_ENABLED=false`) and prompt rollback (`AI_PROMPT_VERSION=assistant-v0`) are each covered by an automated test in `ai.test.ts`, and the core wallet endpoints stay available in all of them. There is **no separate runnable AI drill script** and no cost-spike simulation.
