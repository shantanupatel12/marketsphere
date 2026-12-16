# Assessment 08 — Payment and notification integrations

**Asked:** Payment provider in test mode plus email/SMS sandbox; verified signed webhooks; deduplicated events; reconcile provider event IDs.

## What I built
`apps/api/src/lib/webhook.ts`, `src/routes/payments.ts` (raw-body webhook route, dev simulator), `ledger/engine.ts: applyProviderEvent`, `webhook_events` table

## How to verify
`npm test` (webhook tests); UI Payments tab → create intent → "Provider: payment succeeded" → replay

## Evidence
Tests: unsigned/bad/stale signature rejected; 5 sequential and 8 concurrent duplicates credit once; failed settlement reversal and shortfall alert; refunds partial/full/over-refund

## Honest status (core): **Partial (provider Mocked)**
HMAC-SHA256 `t=<unix>,v1=<hex>`, 5-minute tolerance, event-id dedupe in the same DB transaction. **Mocked:** the provider is our own simulator, not a real sandbox. **Missing:** email/SMS sandbox. Reconciliation maths exists in Python but is not wired to stored events.

## AI / agentic extension: **Missing**
No MCP server or adapter; tools are an internal allowlist only, no published JSON schemas.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
