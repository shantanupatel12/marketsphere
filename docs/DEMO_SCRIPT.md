# 3–4 minute demo script (say it in simple English)

Prepare: API and web running, `db:seed` done, log in once before recording so the free server is awake. Hide notifications.

| Time | Screen | Say |
|---|---|---|
| 0:00 | Login page | "This is FinCore, a simulated wallet. No real money. API in TypeScript, Next.js dashboard, PostgreSQL, a Python service." |
| 0:20 | Sign in as alice | "Alice sees her balance, a transfer form, beneficiaries and history." |
| 0:45 | Send 10.50 to Bob | "Every transfer has an idempotency key, so a double click cannot pay twice. Balance and history updated." |
| 1:15 | Try 999999 | "Large transfers need a password re-check. This is step-up authentication." |
| 1:35 | Assistant tab: ask balance, then "send 5 to Bob" | "The AI can read data and propose a transfer. It cannot move money. I must approve with my password." Approve. |
| 2:15 | Payments tab: create intent, succeeded, then replay | "The provider is simulated. The webhook is signed with HMAC. Replaying the same event does nothing." |
| 2:45 | Sign out, sign in as ops, Operations tab | "Staff see ledger health, risk alerts and the audit log." |
| 3:05 | Terminal: `npm run incident` | "25 parallel transfers from 100: only 10 succeed. Duplicate webhooks credit once. Ledger stays balanced." |
| 3:30 | GitHub / README status table | "Mocked: provider, MFA, AI model. Not built: Redis, vector search, MCP, LangGraph, backups. Honest status is in the README." |
