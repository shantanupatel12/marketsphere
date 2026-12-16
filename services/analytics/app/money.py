"""Money maths with Decimal only. Floats are never used for amounts.

Rounding rule (documented in docs/ARCHITECTURE.md): ROUND_HALF_EVEN ("banker's rounding")
to 4 decimal places, the same scale as the NUMERIC(20,4) ledger columns.
"""
from decimal import Decimal, ROUND_HALF_EVEN, InvalidOperation, getcontext

getcontext().prec = 40
SCALE = Decimal("0.0001")


def to_decimal(value) -> Decimal:
    if isinstance(value, float):
        raise TypeError("floats are not accepted for money; send a string like '10.25'")
    try:
        d = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"not a valid amount: {value!r}") from exc
    if not d.is_finite():
        raise ValueError("amount must be finite")
    return d


def q(value: Decimal) -> Decimal:
    return value.quantize(SCALE, rounding=ROUND_HALF_EVEN)


def fmt(value: Decimal) -> str:
    return format(q(value), "f")
