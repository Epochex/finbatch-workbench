"""One-command reviewer startup; Python 3.11+."""

import os
import subprocess
import sys
from pathlib import Path


def main():
    if sys.version_info < (3, 11):  # noqa: UP036 - bootstrap also runs on older interpreters
        raise SystemExit("请使用 Python 3.11 或更高版本。")
    root = Path(__file__).resolve().parent
    backend = root / "backend"
    environment = backend / ".venv"
    python = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not python.exists():
        subprocess.check_call([sys.executable, "-m", "venv", str(environment)])
    installed = (
        subprocess.run(
            [str(python), "-c", "import fastapi, uvicorn"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        ).returncode
        == 0
    )
    if not installed:
        subprocess.check_call(
            [
                str(python),
                "-m",
                "pip",
                "install",
                "-r",
                str(backend / "requirements.txt"),
            ]
        )
    print("FinBatch → http://127.0.0.1:" + os.getenv("PORT", "8000"), flush=True)
    try:
        return subprocess.call([str(python), "-m", "app"], cwd=backend)
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
