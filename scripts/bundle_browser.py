"""Bundle the shared Python core for the browser's isolated Web Worker."""

import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "backend" / "app"


def main():
    if "--runtime-assets" in sys.argv:
        source = ROOT / "frontend" / "node_modules" / "pyodide"
        target = ROOT / "frontend" / "dist-pages" / "runtime" / "pyodide"
        target.mkdir(parents=True, exist_ok=True)
        for name in ("pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"):
            shutil.copyfile(source / name, target / name)
        for name in ("pyodide", "python"):
            shutil.copyfile(ROOT / "docs" / "licenses" / f"{name}.txt", target / f"LICENSE.{name}.txt")
        print("Browser Python: self-hosted runtime copied")
        return
    paths = [APP / "__init__.py", APP / "browser.py"]
    for name in ("domain", "data", "engine"):
        paths.extend((APP / name).glob("*.py"))
    files = {p.relative_to(APP.parent).as_posix(): p.read_text(encoding="utf-8") for p in sorted(paths)}
    target = ROOT / "frontend" / "src" / "runtime" / "python.generated.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
    print(f"Browser Python: {len(files)} shared modules")


if __name__ == "__main__":
    main()
