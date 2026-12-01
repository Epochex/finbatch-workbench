from datetime import datetime, timedelta
from random import Random
from typing import Any


def generate(size: int, seed: int) -> tuple[list[tuple[str, str]], list[dict[str, Any]]]:
    rng = Random(seed)
    accounts = [(f"ACC{i:05}", rng.choices(["LOW", "MEDIUM", "HIGH"], [70, 22, 8])[0]) for i in range(300)]
    accounts[0:4] = [("ACC00000", "LOW"), ("ACC00001", "HIGH"), ("ACC00002", "MEDIUM"), ("ACC00003", "LOW")]
    start = datetime.fromisoformat("2026-12-01T09:00:00+08:00")
    rows = []
    for i in range(size):
        acct, risk = rng.choice(accounts)
        amount = max(100, int(rng.lognormvariate(11, 1.4)))
        rows.append(
            {
                "txn_id": f"TX20261201{i + 1:06}",
                "account_id": acct,
                "risk_level": risk,
                "amount_cents": amount,
                "txn_type": rng.choice(["BUY", "SELL", "TRANSFER"]),
                "trade_time": (start + timedelta(seconds=rng.randrange(28800))).isoformat(),
            }
        )
    # Disjoint planted examples retain the requested exact dataset size.
    fixtures = [(0, 0, 50_000_000, 0), (1, 1, 20_000_000, 0)]
    fixtures += [(2 + i, 2, 4_600_000 + i * 100, 3600 + i * 3600) for i in range(3)]
    fixtures += [(5 + i, 3, 10000 + i * 100, 7200 + i * 30) for i in range(8)]
    for index, acct_index, amount, seconds in fixtures:
        acct, risk = accounts[acct_index]
        rows[index].update(
            account_id=acct,
            risk_level=risk,
            amount_cents=amount,
            txn_type="TRANSFER",
            trade_time=(start + timedelta(seconds=seconds)).isoformat(),
        )
    return accounts, rows
