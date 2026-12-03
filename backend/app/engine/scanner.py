"""Optional C++ scanning adapter; pure Python remains the reference implementation."""

import os
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any

from ..domain.risk_rules import RULES
from ..domain.risk_rules import scan as python_scan


def library_name() -> str:
    if sys.platform == "win32":
        return "finbatch_scanner.dll"
    return "libfinbatch_scanner.dylib" if sys.platform == "darwin" else "libfinbatch_scanner.so"


class NativeScanner:
    def __init__(self, path: Path):
        import ctypes as c

        self.path = path
        self.library = c.CDLL(str(path.resolve()))
        self.library.finbatch_scanner_abi.restype = c.c_uint32
        if self.library.finbatch_scanner_abi() != 2:
            raise RuntimeError("C++ 扫描器 ABI 版本不匹配，请重新构建")
        self.function = self.library.finbatch_scan_rows
        self.function.argtypes = [c.c_char_p, c.c_uint64, c.c_uint32,
                                  c.POINTER(c.c_uint32), c.POINTER(c.c_uint8)]
        self.function.restype = c.c_int64

    def scan(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        import ctypes as c

        size = len(rows)
        if not size:
            return []
        payload = "\0".join(field for row in rows for field in (
            row["txn_id"], row["account_id"], row["txn_type"], row["risk_level"],
            row["trade_time"], str(row["amount_cents"]))).encode("utf-8")
        indices = (c.c_uint32 * size)()
        masks = (c.c_uint8 * size)()
        count = self.function(payload, len(payload), size, indices, masks)
        if count == -3:
            return python_scan(rows)
        if count < 0 or count > size:
            raise RuntimeError(f"C++ 扫描器执行失败：{count}")
        metadata = _metadata()
        out = []
        for i in range(count):
            rules, score, severity = metadata[masks[i]]
            out.append({**rows[indices[i]], "rules": list(rules), "score": score, "severity": severity})
        return out


@lru_cache(maxsize=1)
def _metadata():
    out = {}
    for mask in range(1, 16):
        rules = tuple(r for i, r in enumerate(("R1", "R2", "R3", "R4")) if mask & (1 << i))
        out[mask] = (rules, max(RULES[r]["score"] for r in rules),
                     "HIGH" if any(RULES[r]["severity"] == "HIGH" for r in rules) else "MEDIUM")
    return out


@lru_cache(maxsize=4)
def _load(path: str) -> NativeScanner:
    return NativeScanner(Path(path))


def scan(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    mode = os.getenv("FINBATCH_SCANNER", "auto")
    if mode not in {"auto", "python", "native"}:
        raise ValueError("FINBATCH_SCANNER 须为 auto、python 或 native")
    if mode == "python" or sys.platform in {"emscripten", "wasi"}:
        return python_scan(rows)
    default = Path(__file__).resolve().parents[2] / "native" / "build" / library_name()
    path = Path(os.getenv("FINBATCH_NATIVE_LIBRARY", str(default))).resolve()
    if not path.is_file():
        if mode == "native":
            raise RuntimeError("C++ 扫描器尚未构建，请运行 python scripts/build_native.py")
        return python_scan(rows)
    return _load(str(path)).scan(rows)
