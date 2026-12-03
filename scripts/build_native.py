"""Build the optional, platform-local C++ scanner with a C++17 compiler."""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "backend/native/build")
    args = parser.parse_args()
    compiler = os.getenv("CXX") or shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        raise SystemExit("请安装支持 C++17 的 g++ 或 clang++，或通过 CXX 指定编译器。")
    name = "finbatch_scanner.dll" if sys.platform == "win32" else (
        "libfinbatch_scanner.dylib" if sys.platform == "darwin" else "libfinbatch_scanner.so")
    args.output.mkdir(parents=True, exist_ok=True)
    flags = ["-std=c++17", "-O3", "-DNDEBUG", "-Wall", "-Wextra", "-Werror", "-shared"]
    if sys.platform == "win32":
        flags += ["-static", "-static-libgcc", "-static-libstdc++"]
    else:
        flags += ["-fPIC"]
    with tempfile.TemporaryDirectory(prefix="compile-", dir=args.output) as staging:
        candidate = Path(staging) / name
        subprocess.run([compiler, *flags, str(ROOT / "backend/native/scanner.cpp"),
                        "-o", str(candidate)], check=True)
        candidate.replace(args.output / name)
    print(f"C++ scanner built: {name}")


if __name__ == "__main__":
    main()
