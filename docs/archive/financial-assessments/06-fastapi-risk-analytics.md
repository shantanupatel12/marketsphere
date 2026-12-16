# Assessment 06 — FastAPI risk analytics

**Asked:** Transaction velocity, unusual patterns, risk flags and reporting using synthetic data; scores are decision support, not proof of fraud.

## What I built
`services/analytics/app/calc.py: velocity_flags`, `main.py: /v1/risk-flags`; in-API alerts in `ledger/engine.ts: raiseRiskAlerts`; `GET /risk-alerts`

## How to verify
`python -m pytest -q`; POST `/v1/risk-flags` with sample transactions

## Evidence
`test_risk_velocity_large_and_structuring`, HTTP tests with service key

## Honest status (core): **Partial**
Rules: velocity, large amount, structuring (amounts just under a limit). Responses say flags are for human review. **Gaps:** no statistical anomaly detection, no operations report endpoint, not wired to the API (the API has its own simple velocity/large rules).

## AI / agentic extension: **Missing**
No AI model/retrieval FastAPI service, no bounded concurrency/fallback/token metrics.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
