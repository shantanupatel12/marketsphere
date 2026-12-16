"""Simple benchmark: 50,000 transactions through the risk rules and statement maths."""
import time
from app import calc


def test_fifty_thousand_transactions_under_five_seconds():
    txs = [{"id": f"t{i}", "accountId": f"A{i % 500}", "amount": "12.3400", "at": f"2026-12-01T{(i // 3600) % 24:02d}:{(i // 60) % 60:02d}:{i % 60:02d}Z"} for i in range(50000)]
    t0 = time.perf_counter()
    calc.velocity_flags(txs)
    calc.statement("0", [{"direction": "credit", "amount": t["amount"]} for t in txs])
    elapsed = time.perf_counter() - t0
    print(f"50,000 transactions processed in {elapsed:.2f}s")
    assert elapsed < 5
