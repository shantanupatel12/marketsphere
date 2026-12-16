# AI assistant: design, limits and approval points

**What it is:** a deterministic, rule-based *mock* provider behind a provider interface (`plan()` picks a tool, `compose()` writes the answer). An OpenAI-compatible provider (`AI_PROVIDER=openai`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` from the environment) is written to the same interface but is **not tested** and **not used** in any evidence here.

```mermaid
sequenceDiagram
  participant U as Customer
  participant API as POST /ai/chat
  participant P as Provider (mock)
  participant T as Tool allowlist
  participant DB as PostgreSQL
  U->>API: message (max 500 chars, JWT)
  API->>P: plan(message)  [timeout]
  P-->>API: {tool, args}
  API->>API: validate tool name + args (Zod)
  API->>T: run tool as THIS user only
  T->>DB: get_balance / search_transactions (read) or insert pending proposal
  API->>P: compose(result)
  API-->>U: answer + sources + "AI-generated" disclaimer + correlationId
  U->>API: POST /ai/proposals/:id/approve (fresh password re-check)
  API->>DB: idempotent transfer + audit "ai.proposal_approved"
```

## Tools (allowlist)
| Tool | Type | Notes |
|---|---|---|
| `get_balance` | read | caller's own wallets only |
| `search_transactions` | read | caller's own, max limit enforced |
| `propose_transfer` | write-intent | creates a **pending** proposal only, payee must be a saved beneficiary nickname |

No URL, SQL, shell or free-form API execution exists.

## Human approval points
Only `POST /ai/proposals/:id/approve` (needs `X-Reauth-Token`) can execute a transfer. It uses a stored idempotency key, so a double click cannot pay twice. The audit log records who approved and what was proposed.

## Versions, rollback, switches
- Prompts: `src/ai/prompts.ts` (`assistant-v1`, rollback `assistant-v0` which refuses transfer proposals). Switch with `AI_PROMPT_VERSION`.
- `AI_ENABLED=false` returns 503 `AI_DISABLED` for AI routes only; wallets, transfers and statements keep working (tested).
- Metadata only is logged to `ai_requests` (provider, prompt version, intent, outcome, latency, correlation id). Never the message text or balances (tested).

## Evaluation
`npm run ai:eval` runs `eval/golden.json` (20 tool-selection cases, 6 safety cases) with thresholds (95% / 100%). The first run found a real miss ("what did I spend lately"), which was fixed and kept as a regression case.

## Known limitations
No streaming, cancellation, feedback or conversation persistence; no retrieval or embeddings; no bounded retry with backoff; no token or cost accounting; no LangGraph or checkpointing (the propose → approve flow is a small explicit workflow in code); no MCP server; no separately published tool JSON schemas.
