"""Deterministic CSV export of immutable batch hits, with integer-cent amounts."""

import csv
import io
from collections.abc import Mapping, Sequence
from typing import Any, Literal, TypedDict
from uuid import NAMESPACE_URL, uuid5


class RiskExport(TypedDict):
    run_id: str
    filename: str
    media_type: Literal["text/csv;charset=utf-8"]
    content: str
    exported_count: int
    amount_cents: int


FIELDS = (
    "txn_id",
    "account_id",
    "txn_type",
    "amount_cents",
    "risk_level",
    "trade_time",
    "rules",
    "score",
    "severity",
)


def validate_export_filters(rule: str | None, level: str | None) -> None:
    if rule is not None and rule not in {"R1", "R2", "R3", "R4"}:
        raise ValueError("规则须为 R1 至 R4")
    if level is not None and level not in {"HIGH", "MEDIUM"}:
        raise ValueError("风险等级须为 HIGH 或 MEDIUM")


def _text(value: str) -> str:
    # Prefix rather than strip: retain every original character for later review.
    stripped = value.lstrip()
    whitespace = value[: len(value) - len(stripped)]
    if stripped.startswith(("=", "+", "-", "@")) or "\t" in whitespace or "\r" in whitespace:
        return "'" + value
    return value


def risk_export(
    run_id: str,
    hits: Sequence[Mapping[str, Any]],
    rule: str | None = None,
    level: str | None = None,
) -> RiskExport:
    validate_export_filters(rule, level)
    selected = [
        hit
        for hit in hits
        if (rule is None or rule in hit["rules"]) and (level is None or level == hit["severity"])
    ]
    output = io.StringIO(newline="")
    output.write("\ufeff")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(FIELDS)
    for hit in selected:
        writer.writerow(
            [
                hit[field]
                if field in {"amount_cents", "score"}
                else _text("|".join(hit["rules"]) if field == "rules" else str(hit[field]))
                for field in FIELDS
            ]
        )
    suffix = "".join(f"-{value}" for value in (rule, level) if value is not None)
    return {
        "run_id": run_id,
        "filename": f"finbatch-{uuid5(NAMESPACE_URL, run_id)}-risk{suffix}.csv",
        "media_type": "text/csv;charset=utf-8",
        "content": output.getvalue(),
        "exported_count": len(selected),
        "amount_cents": sum(int(hit["amount_cents"]) for hit in selected),
    }
