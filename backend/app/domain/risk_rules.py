"""Pure account-history rules; all thresholds are in integer cents."""

from collections import defaultdict
from datetime import datetime
from typing import Any, TypedDict


class RuleDefinition(TypedDict):
    name: str
    severity: str
    score: int


RULES: dict[str, RuleDefinition] = {
    "R1": {"name": "单笔大额", "severity": "MEDIUM", "score": 50},
    "R2": {"name": "高风险账户大额", "severity": "HIGH", "score": 80},
    "R3": {"name": "疑似拆分转账", "severity": "HIGH", "score": 85},
    "R4": {"name": "十分钟高频", "severity": "MEDIUM", "score": 60},
}


def scan(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    matched: dict[str, set[str]] = {r["txn_id"]: set() for r in rows}
    accounts: dict[str, list[dict[str, Any]]] = defaultdict(list)
    splits: dict[tuple[str, str], list[str]] = defaultdict(list)
    for row in rows:
        id = row["txn_id"]
        amount = row["amount_cents"]
        if amount >= 50_000_000:
            matched[id].add("R1")
        if row["risk_level"] == "HIGH" and amount >= 20_000_000:
            matched[id].add("R2")
        if row["txn_type"] == "TRANSFER" and 4_500_000 <= amount < 5_000_000:
            splits[(row["account_id"], row["trade_time"][:10])].append(id)
        accounts[row["account_id"]].append(row)
    for ids in splits.values():
        if len(ids) >= 3:
            for id in ids:
                matched[id].add("R3")
    for group in accounts.values():
        group.sort(key=lambda r: (r["trade_time"], r["txn_id"]))
        times = [datetime.fromisoformat(r["trade_time"]).timestamp() for r in group]
        coverage = [0] * (len(group) + 1)
        left = 0
        for right, stamp in enumerate(times):
            while stamp - times[left] > 600:
                left += 1
            if right - left + 1 >= 8:
                coverage[left] += 1
                coverage[right + 1] -= 1
        active = 0
        for i, row in enumerate(group):
            active += coverage[i]
            if active:
                matched[row["txn_id"]].add("R4")
    out = []
    for row in sorted(rows, key=lambda r: r["txn_id"]):
        rules = sorted(matched[row["txn_id"]])
        if rules:
            score = max(int(RULES[r]["score"]) for r in rules)
            out.append(
                {
                    **row,
                    "rules": rules,
                    "score": score,
                    "severity": "HIGH" if any(RULES[r]["severity"] == "HIGH" for r in rules) else "MEDIUM",
                }
            )
    return out
