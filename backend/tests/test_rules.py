from app.domain.risk_rules import scan


def row(id, amount, account="A", level="LOW", minute=0, kind="TRANSFER"):
    return {
        "txn_id": id,
        "account_id": account,
        "amount_cents": amount,
        "risk_level": level,
        "trade_time": f"2026-12-01T09:{minute:02}:00+08:00",
        "txn_type": kind,
    }


def test_rule_thresholds_and_unique_transaction_hits():
    rows = [
        row("large", 50000000),
        row("high", 20000000, "B", "HIGH"),
        row("s1", 4500000, "C"),
        row("s2", 4800000, "C"),
        row("s3", 4999999, "C"),
        row("excluded", 5000000, "D"),
    ]
    hits = {h["txn_id"]: h for h in scan(rows)}
    assert hits["large"]["rules"] == ["R1"]
    assert hits["high"]["rules"] == ["R2"]
    assert all(hits[id]["rules"] == ["R3"] for id in ["s1", "s2", "s3"])
    assert "excluded" not in hits
    assert len(hits) == 5


def test_frequency_inclusive_window_and_overlap_marks_every_participant():
    rows = [row(str(i), 10000, "A", minute=i) for i in range(11)]
    hits = scan(rows)
    assert {h["txn_id"] for h in hits} == {str(i) for i in range(11)}
    assert all(h["rules"] == ["R4"] for h in hits)
    assert scan([row(str(i), 10000, "A", minute=i * 2) for i in range(7)]) == []


def test_risk_rules_do_not_depend_on_input_order():
    rows = [row(str(i), 4600000, "A", minute=i) for i in range(9)]
    assert scan(rows) == scan(list(reversed(rows)))
