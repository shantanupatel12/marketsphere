# Assessment 05 — Python financial calculations

**Asked:** Fee, interest, statement and reconciliation calculations with Decimal, rounding rules and boundary tests.

## What I built
`services/analytics/app/{money,calc,main}.py`, `tests/test_calc.py`, `tests/test_scale.py`

## How to verify
`cd services/analytics && pip install -r requirements.txt && python -m pytest -q`

## Evidence
`docs/evidence/analytics-tests.txt`: 10 passed; benchmark: 50,000 transactions in 0.21 s

## Honest status (core): **Complete**
Decimal only (floats rejected), banker's rounding to 4 dp, fee (percent/min/max), simple interest, statement running balance, reconciliation (missing both ways + mismatches). Sample input/output is in the tests. **Gap:** the API does not call this service yet.

## AI / agentic extension: **Missing**
No AI data/knowledge pipeline (ingestion, chunking, embeddings, dedup, resumable batches).

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
