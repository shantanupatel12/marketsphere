"""Pure calculators: fees, interest, statements, reconciliation, velocity flags."""
from __future__ import annotations
from datetime import datetime, timedelta
from decimal import Decimal
from .money import to_decimal, q, fmt


def transfer_fee(amount, percent="0.5", minimum="1", maximum="50") -> dict:
    """Percentage fee clamped between a minimum and a maximum. Zero amount => zero fee."""
    a, p, lo, hi = to_decimal(amount), to_decimal(percent), to_decimal(minimum), to_decimal(maximum)
    if a < 0:
        raise ValueError("amount must not be negative")
    if lo > hi:
        raise ValueError("minimum fee cannot exceed maximum fee")
    if a == 0:
        return {"amount": fmt(a), "fee": fmt(Decimal(0)), "total": fmt(a)}
    raw = a * p / Decimal(100)
    fee = min(max(raw, lo), hi)
    fee = q(fee)
    return {"amount": fmt(a), "fee": fmt(fee), "total": fmt(a + fee)}


def interest(principal, annual_rate_percent, days, basis=365) -> dict:
    """Simple interest: principal * rate * days / basis. Rounded once, at the end."""
    pr, rate = to_decimal(principal), to_decimal(annual_rate_percent)
    if pr < 0 or rate < 0 or days < 0 or basis <= 0:
        raise ValueError("principal, rate and days must not be negative; basis must be positive")
    amount = q(pr * (rate / Decimal(100)) * Decimal(days) / Decimal(basis))
    return {"principal": fmt(pr), "interest": fmt(amount), "closing": fmt(pr + amount)}


def statement(opening, entries: list[dict]) -> dict:
    """Running balance over entries (each: direction credit|debit, amount). Checks the closing figure."""
    bal = to_decimal(opening)
    rows, credits, debits = [], Decimal(0), Decimal(0)
    for e in entries:
        amt = to_decimal(e["amount"])
        if amt <= 0:
            raise ValueError("entry amounts must be positive")
        if e["direction"] == "credit":
            bal += amt; credits += amt
        elif e["direction"] == "debit":
            bal -= amt; debits += amt
        else:
            raise ValueError("direction must be credit or debit")
        rows.append({**e, "amount": fmt(amt), "balance": fmt(bal)})
    return {"opening": fmt(to_decimal(opening)), "totalCredits": fmt(credits), "totalDebits": fmt(debits),
            "closing": fmt(bal), "rows": rows}


def reconcile(ledger: list[dict], provider: list[dict]) -> dict:
    """Compare our ledger with the provider's report by reference. Lists every difference."""
    L = {r["reference"]: to_decimal(r["amount"]) for r in ledger}
    P = {r["reference"]: to_decimal(r["amount"]) for r in provider}
    missing_at_provider = sorted(set(L) - set(P))
    missing_in_ledger = sorted(set(P) - set(L))
    mismatched = [{"reference": k, "ledger": fmt(L[k]), "provider": fmt(P[k]), "difference": fmt(L[k] - P[k])}
                  for k in sorted(set(L) & set(P)) if L[k] != P[k]]
    return {"matched": len(set(L) & set(P)) - len(mismatched), "missingAtProvider": missing_at_provider,
            "missingInLedger": missing_in_ledger, "amountMismatches": mismatched,
            "reconciled": not (missing_at_provider or missing_in_ledger or mismatched)}


def velocity_flags(transactions: list[dict], window_seconds=60, max_in_window=5, large_amount="100000",
                   structuring_floor="9000", structuring_ceiling="9999.9999", structuring_count=3) -> list[dict]:
    """Rule based flags. Deterministic, explainable, and not a final decision: humans review flags.

    Rules: velocity (too many in a window), large (single big amount), structuring
    (several amounts just under a reporting-style limit).
    """
    flags: list[dict] = []
    by_acct: dict[str, list[tuple[datetime, Decimal, str]]] = {}
    for t in transactions:
        by_acct.setdefault(t["accountId"], []).append((datetime.fromisoformat(t["at"].replace("Z", "+00:00")), to_decimal(t["amount"]), t["id"]))
    for acct, items in by_acct.items():
        items.sort()
        left = 0
        for right in range(len(items)):
            while (items[right][0] - items[left][0]).total_seconds() > window_seconds:
                left += 1
            if right - left + 1 > max_in_window:
                flags.append({"accountId": acct, "rule": "velocity", "transactionId": items[right][2],
                              "detail": f"{right - left + 1} transactions within {window_seconds}s"})
                break
        for at, amt, tid in items:
            if amt >= to_decimal(large_amount):
                flags.append({"accountId": acct, "rule": "large", "transactionId": tid, "detail": f"amount {fmt(amt)}"})
        lo, hi = to_decimal(structuring_floor), to_decimal(structuring_ceiling)
        near = [i for i in items if lo <= i[1] <= hi]
        for i, first in enumerate(near):
            group = [x for x in near[i:] if x[0] - first[0] <= timedelta(hours=24)]
            if len(group) >= structuring_count:
                flags.append({"accountId": acct, "rule": "structuring", "transactionId": group[-1][2],
                              "detail": f"{len(group)} amounts between {fmt(lo)} and {fmt(hi)} within 24h"})
                break
    return flags
