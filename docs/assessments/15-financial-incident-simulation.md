# Assessment 15 — Financial incident simulation

**Asked:** Investigate duplicate payment events, mismatched settlement, unbalanced ledger attempts, latency, suspicious activity; submit timeline, root cause, fix, recovery proof.

## What I built
`apps/api/scripts/incident.ts`, `docs/INCIDENT_REPORT.md`, `docs/evidence/incident-drill.txt`

## How to verify
`cd apps/api && npm run incident` on a disposable DB

## Evidence
`docs/evidence/incident-drill.txt`: **7 / 7 checks passed** (concurrent spend, duplicate webhook x12, failed settlement after spend, reversal + double reversal, ledger tamper attempt, global invariants).

## Honest status (core): **Complete**
Runs the capstone scenarios and exits non-zero if an invariant breaks. **Gaps:** "mismatched provider settlement" is covered only as the failed-settlement case; latency is not simulated.

## AI / agentic extension: **Partial**
Provider outage, timeout, garbage tool output, kill switch and prompt rollback are covered by automated tests with core workflows staying up. **Gaps:** no separate AI drill script, no runaway-tool-call or cost-spike simulation.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
