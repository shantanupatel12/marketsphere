# Assessment 01 — Financial customer frontend

**Asked:** Responsive customer and operations dashboards: balances, beneficiaries, transfers, history, disputes, reports; simulated balances labelled; transaction states shown.

## What I built
`apps/web/src/app/page.tsx` (login, wallet, send money, beneficiaries, history, payments, disputes, assistant, operations tabs), `apps/web/src/lib/api.ts`, `apps/web/src/app/globals.css`

## How to verify
`cd apps/web && npm test && npm run build`; run API + web (README), sign in as `alice@fincore.demo`

## Evidence
12 / 12 web tests pass (`api-client.test.ts` 8, `demo-access.test.tsx` 4); `tsc --noEmit` and `next build` pass; prior `docs/evidence/web-tests.txt` captured 6 / 6; UI driven in a real browser against the real API (login, transfer, AI approve, webhook replay, ops). That browser script is not committed.

## Honest status (core): **Partial**
Customer dashboard, ops view (ledger health, risk alerts, audit log), disputes list, states and a "simulated money" banner work. **Gaps:** financial reports are only a statement summary popup; no chart/report page; no automated component or e2e tests in the repo; dispute actions exist for staff in the Disputes tab (investigate, refund with a password re-check, reject) but there is no case-notes or history view; accessibility checked by hand only.

## AI / agentic extension: **Partial**
Assistant panel in the dashboard with loading/error states, an "AI-generated" label, proposal approve/reject. **Gaps:** no streaming, cancellation, feedback/correction; source references are returned by the API but not shown in the UI. The normal workflow works without AI (tested through `AI_ENABLED=false`).

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
