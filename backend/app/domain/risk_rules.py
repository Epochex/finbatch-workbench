"""Pure account-history rules; all thresholds are in integer cents."""

from collections import Counter, defaultdict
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


def summarize(hits: list[dict[str, Any]], scanned: int) -> dict[str, Any]:
    """命中统计：规则、等级、交易类型分布与高频账户。一笔交易可命中多条规则。"""
    by_rule = Counter(r for hit in hits for r in hit["rules"])
    by_severity = Counter(h["severity"] for h in hits)
    by_type = Counter(h["txn_type"] for h in hits)
    amount_by_severity: Counter[str] = Counter()
    for h in hits:
        amount_by_severity[h["severity"]] += h["amount_cents"]
    largest = sorted(hits, key=lambda h: (-h["amount_cents"], h["txn_id"]))[:3]
    accounts: dict[str, dict[str, Any]] = {}
    for h in hits:
        a = accounts.setdefault(
            h["account_id"],
            {
                "account_id": h["account_id"],
                "risk_level": h["risk_level"],
                "count": 0,
                "amount_cents": 0,
                "rules": set(),
            },
        )
        a["count"] += 1
        a["amount_cents"] += h["amount_cents"]
        a["rules"].update(h["rules"])
    top = sorted(accounts.values(), key=lambda a: (-a["count"], -a["amount_cents"], a["account_id"]))[:5]
    by_amount = sorted(accounts.values(), key=lambda a: (-a["amount_cents"], a["account_id"]))
    return {
        "scanned": scanned,
        "hit_count": len(hits),
        "hit_transactions": len(hits),
        "risk_amount_cents": sum(h["amount_cents"] for h in hits),
        "affected_accounts": len(accounts),
        "by_rule": {r: by_rule[r] for r in RULES},
        "by_severity": {s: by_severity[s] for s in ["HIGH", "MEDIUM"]},
        "amount_by_severity": {s: amount_by_severity[s] for s in ["HIGH", "MEDIUM"]},
        "largest": [
            {k: h[k] for k in ["txn_id", "account_id", "amount_cents", "severity", "rules"]} for h in largest
        ],
        "by_type": {t: by_type[t] for t in ["BUY", "SELL", "TRANSFER"]},
        "top_accounts": [{**a, "rules": sorted(a["rules"])} for a in top],
        "accounts_by_amount": [{**a, "rules": sorted(a["rules"])} for a in by_amount[:5]],
        "rules": [{"rule": r, **v, "count": by_rule[r]} for r, v in RULES.items()],
    }


def page_hits(
    hits: list[dict[str, Any]], rule: str | None, level: str | None, page: int, page_size: int
) -> dict[str, Any]:
    rows = [r for r in hits if (not rule or rule in r["rules"]) and (not level or level == r["severity"])]
    return {
        "items": rows[(page - 1) * page_size : page * page_size],
        "total": len(rows),
        "page": page,
        "page_size": page_size,
    }
