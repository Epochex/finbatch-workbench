"""Compare complete scanning entrypoints, including packing and result materialization."""

import argparse
import json
import platform
import random
import statistics
import sys
from pathlib import Path
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sizes", type=int, nargs="+", default=[3000, 50000, 200000])
    parser.add_argument("--repeats", type=int, default=7)
    parser.add_argument("--output", type=Path, default=ROOT / "output/verification/scanner-benchmark.json")
    args = parser.parse_args()
    if args.repeats < 3 or any(size < 100 for size in args.sizes):
        parser.error("repeats must be >= 3 and sizes >= 100")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.data.seed import generate
    from app.domain.risk_rules import scan as python_scan
    from app.engine.scanner import NativeScanner, library_name

    native = NativeScanner(ROOT / "backend/native/build" / library_name())
    result = {"python": platform.python_version(), "os": platform.system(), "machine": platform.machine(),
              "seed": 42, "warmups": 2, "repeats": args.repeats, "cases": []}
    rng = random.Random(42)
    functions = {"python": python_scan, "native": native.scan}
    for size in args.sizes:
        rows = generate(size, 42)[1]
        expected = python_scan(rows)
        assert native.scan(rows) == expected
        for _ in range(2):
            for function in functions.values():
                function(rows)
        samples: dict[str, list[float]] = {key: [] for key in functions}
        for _ in range(args.repeats):
            order = list(functions)
            rng.shuffle(order)
            for key in order:
                started = perf_counter()
                actual = functions[key](rows)
                samples[key].append((perf_counter() - started) * 1000)
                assert actual == expected
        medians = {key: round(statistics.median(values), 3) for key, values in samples.items()}
        case = {"rows": size, "hits": len(expected), "median_ms": medians,
                "speedup": round(medians["python"] / medians["native"], 3),
                "samples_ms": {key: [round(v, 3) for v in values] for key, values in samples.items()}}
        result["cases"].append(case)
        print(json.dumps({key: value for key, value in case.items() if key != "samples_ms"}), flush=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
