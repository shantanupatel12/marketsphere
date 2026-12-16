from decimal import Decimal
import pytest
from fastapi.testclient import TestClient
from app import calc
from app.main import app

client = TestClient(app)


def test_float_is_wrong_but_decimal_is_exact():
    assert 0.1 + 0.2 != 0.3                       # why floats are banned
    s = calc.statement("0", [{"direction": "credit", "amount": "0.1"}, {"direction": "credit", "amount": "0.2"}])
    assert s["closing"] == "0.3000"


def test_fee_percent_minimum_maximum_and_zero():
    assert calc.transfer_fee("1000")["fee"] == "5.0000"        # 0.5%
    assert calc.transfer_fee("10")["fee"] == "1.0000"          # minimum
    assert calc.transfer_fee("1000000")["fee"] == "50.0000"    # maximum
    assert calc.transfer_fee("0")["fee"] == "0.0000"
    assert calc.transfer_fee("1000")["total"] == "1005.0000"


def test_bankers_rounding_half_even():
    # 0.0125% of 100.5 etc: choose values that land exactly on a half
    assert calc.transfer_fee("0.0005", percent="100", minimum="0", maximum="1")["fee"] == "0.0005"
    assert calc.interest("0.5", "1", 1, basis=1)["interest"] == "0.0050"
    r = calc.interest("1", "0.00005", 1, basis=1)            # 0.0000005 -> rounds to 0.0000
    assert r["interest"] == "0.0000"
    r = calc.interest("1", "0.00015", 1, basis=1)            # 0.0000015 -> 0.0000 (half even)
    assert r["interest"] == "0.0000"


def test_interest_simple():
    assert calc.interest("10000", "7.5", 30)["interest"] == "61.6438"
    assert calc.interest("0", "7.5", 30)["interest"] == "0.0000"
    assert calc.interest("10000", "7.5", 0)["closing"] == "10000.0000"


def test_rejects_floats_negatives_nan():
    with pytest.raises(TypeError): calc.transfer_fee(10.5)
    with pytest.raises(ValueError): calc.transfer_fee("-1")
    with pytest.raises(ValueError): calc.transfer_fee("NaN")
    with pytest.raises(ValueError): calc.transfer_fee("abc")
    with pytest.raises(ValueError): calc.interest("100", "-1", 5)


def test_statement_running_balance_and_totals():
    s = calc.statement("100", [{"direction": "debit", "amount": "40"}, {"direction": "credit", "amount": "15.5"}])
    assert [r["balance"] for r in s["rows"]] == ["60.0000", "75.5000"]
    assert s["totalDebits"] == "40.0000" and s["totalCredits"] == "15.5000" and s["closing"] == "75.5000"
    with pytest.raises(ValueError): calc.statement("0", [{"direction": "sideways", "amount": "1"}])
    with pytest.raises(ValueError): calc.statement("0", [{"direction": "debit", "amount": "0"}])


def test_reconciliation_finds_every_kind_of_difference():
    ledger = [{"reference": "a", "amount": "10"}, {"reference": "b", "amount": "20"}, {"reference": "c", "amount": "5"}]
    provider = [{"reference": "a", "amount": "10"}, {"reference": "b", "amount": "21"}, {"reference": "d", "amount": "7"}]
    r = calc.reconcile(ledger, provider)
    assert r["matched"] == 1 and not r["reconciled"]
    assert r["missingAtProvider"] == ["c"] and r["missingInLedger"] == ["d"]
    assert r["amountMismatches"][0]["difference"] == "-1.0000"
    assert calc.reconcile(ledger, ledger)["reconciled"] is True


def _tx(i, acct, amt, sec):
    return {"id": f"t{i}", "accountId": acct, "amount": amt, "at": f"2026-12-01T10:00:{sec:02d}Z"}


def test_risk_velocity_large_and_structuring():
    fast = [_tx(i, "A", "10", i) for i in range(7)]
    assert any(f["rule"] == "velocity" for f in calc.velocity_flags(fast))
    slow = [{"id": f"s{i}", "accountId": "B", "amount": "10", "at": f"2026-12-01T10:{i * 5:02d}:00Z"} for i in range(7)]
    assert calc.velocity_flags(slow) == []
    assert calc.velocity_flags([_tx(1, "C", "150000", 0)])[0]["rule"] == "large"
    near = [_tx(i, "D", "9500", i * 10) for i in range(3)]
    assert any(f["rule"] == "structuring" for f in calc.velocity_flags(near))


def test_http_endpoints_and_service_key(monkeypatch):
    assert client.get("/health").json()["status"] == "ok"
    assert client.post("/v1/fee", json={"amount": "1000"}).json()["fee"] == "5.0000"
    assert client.post("/v1/fee", json={"amount": "-5"}).status_code == 422
    assert client.post("/v1/interest", json={"principal": "10000", "annualRatePercent": "7.5", "days": 30}).json()["interest"] == "61.6438"
    monkeypatch.setenv("ANALYTICS_SERVICE_KEY", "secret-for-test")
    assert client.post("/v1/fee", json={"amount": "10"}).status_code == 401
    assert client.post("/v1/fee", json={"amount": "10"}, headers={"X-Service-Key": "nope"}).status_code == 401
    assert client.post("/v1/fee", json={"amount": "10"}, headers={"X-Service-Key": "secret-for-test"}).status_code == 200
    assert client.get("/health").status_code == 200   # health stays open for the platform health check


def test_recommendations_without_history_returns_most_popular():
    response = client.post("/v1/recommendations", json={
        "products": [
            {"id": "low", "category": "home", "popularity": 2},
            {"id": "high", "category": "outdoor", "popularity": 9},
        ],
    })
    assert response.status_code == 200
    assert response.json() == {
        "productIds": ["high", "low"],
        "reason": "popular products",
        "provider": "mock",
    }


def test_recommendations_use_mock_provider_for_history_and_exclude_seen_items():
    response = client.post("/v1/recommendations", json={
        "products": [
            {"id": "seen", "category": "home", "popularity": 100},
            {"id": "other", "category": "outdoor", "popularity": 50},
            {"id": "match", "category": "home", "popularity": 1},
        ],
        "history": ["seen"],
        "limit": 2,
    })
    assert response.status_code == 200
    assert response.json() == {
        "productIds": ["match", "other"],
        "reason": "mock AI based on purchase history",
        "provider": "mock",
    }
