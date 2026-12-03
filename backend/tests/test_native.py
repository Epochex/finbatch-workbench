import copy
import importlib
import random
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from app.data.seed import generate
from app.domain.risk_rules import scan as reference

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def native(tmp_path_factory):
    output = tmp_path_factory.mktemp("native")
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts/build_native.py"), "--output", str(output)],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    module = importlib.import_module("app.engine.scanner")
    return module.NativeScanner(output / module.library_name())


@pytest.mark.parametrize("size,seed", [(3000, 42), (5000, 7), (50000, 42)])
def test_native_matches_complete_python_report(native, size, seed):
    rows = generate(size, seed)[1]
    assert native.scan(rows) == reference(rows)


def test_native_boundaries_duplicates_offsets_and_input_immutability(native):
    start = datetime.fromisoformat("2026-12-01T09:00:00+08:00")
    rows = []
    for i, cents in enumerate([49_999_999, 50_000_000, 19_999_999, 20_000_000,
                               4_499_999, 4_500_000, 4_999_999, 5_000_000] * 3):
        rows.append({"txn_id": f"T{i:03}", "account_id": f"A{i % 3}", "amount_cents": cents,
                     "risk_level": "HIGH", "txn_type": "TRANSFER",
                     "trade_time": (start + timedelta(seconds=i * 60)).isoformat()})
    rows[8]["txn_id"] = rows[0]["txn_id"]
    rows[9]["trade_time"] = "2026-12-01T01:10:00.000001+00:00"
    rows[10]["amount_cents"] = 10**30
    random.Random(42).shuffle(rows)
    original = copy.deepcopy(rows)
    assert native.scan([]) == []
    assert native.scan(rows) == reference(rows)
    assert rows == original
    for count, seconds in [(7, 60), (8, 600 / 7), (8, 600 / 7 + 0.001), (11, 60)]:
        window = [{**rows[0], "txn_id": f"W{i}", "amount_cents": 100,
                   "trade_time": (start + timedelta(seconds=i * seconds)).isoformat()}
                  for i in range(count)]
        assert native.scan(window) == reference(window)


def test_native_random_accounts_match_reference(native):
    rng = random.Random(20261203)
    start = datetime.fromisoformat("2026-12-01T09:00:00+08:00")
    for _ in range(100):
        rows = [{"txn_id": f"T{i:04}", "account_id": f"A{rng.randrange(5)}",
                 "amount_cents": rng.choice([100, 4_500_000, 4_999_999, 5_000_000, 20_000_000, 50_000_000]),
                 "risk_level": rng.choice(["LOW", "HIGH"]),
                 "txn_type": rng.choice(["BUY", "SELL", "TRANSFER"]),
                 "trade_time": (start + timedelta(seconds=rng.randrange(1800))).isoformat()}
                for i in range(rng.randrange(1, 150))]
        rng.shuffle(rows)
        assert native.scan(rows) == reference(rows)


def test_native_concurrent_calls_have_independent_buffers(native):
    inputs = [generate(3000, seed)[1] for seed in range(8)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        actual = list(pool.map(native.scan, inputs))
    assert actual == [reference(rows) for rows in inputs]


def test_native_preserves_embedded_null_in_transaction_ids(native):
    rows = [{"txn_id": "same\0a", "account_id": "A", "amount_cents": 50_000_000,
             "risk_level": "LOW", "txn_type": "BUY", "trade_time": "2026-12-01T09:00:00+08:00"},
            {"txn_id": "same\0b", "account_id": "B", "amount_cents": 100,
             "risk_level": "LOW", "txn_type": "BUY", "trade_time": "2026-12-01T09:00:00+08:00"}]
    assert native.scan(rows) == reference(rows)


@pytest.mark.parametrize("stamp", ["1970-01-01T00:00:00+00:00", "2000-02-29T23:59:59.999999-03:30",
                                  "2100-03-01T01:00:00+05:45", "1900-01-01T00:00:00+00:00",
                                  "2026-12-01T09:00:00", "2026-12-01T09:00:00Z"])
def test_native_calendar_and_reference_parser_fallback(native, stamp):
    start = datetime.fromisoformat(stamp)
    rows = [{"txn_id": f"T{i:03}", "account_id": "A", "amount_cents": 100,
             "risk_level": "LOW", "txn_type": "BUY",
             "trade_time": (start + timedelta(seconds=i * 60)).isoformat()}
            for i in range(11)]
    if stamp.endswith("Z"):
        for row in rows:
            row["trade_time"] = row["trade_time"].replace("+00:00", "Z")
    assert native.scan(rows) == reference(rows)


def test_scanner_selection_and_explicit_missing_library(native, monkeypatch, tmp_path):
    module = importlib.import_module("app.engine.scanner")
    rows = generate(3000, 42)[1]
    monkeypatch.setenv("FINBATCH_NATIVE_LIBRARY", str(tmp_path / module.library_name()))
    monkeypatch.setenv("FINBATCH_SCANNER", "auto")
    assert module.scan(rows) == reference(rows)
    monkeypatch.setenv("FINBATCH_SCANNER", "native")
    with pytest.raises(RuntimeError, match="构建"):
        module.scan(rows)
    monkeypatch.setenv("FINBATCH_NATIVE_LIBRARY", str(native.path))
    assert module.scan(rows) == reference(rows)
    monkeypatch.setenv("FINBATCH_SCANNER", "python")
    assert module.scan(rows) == reference(rows)
