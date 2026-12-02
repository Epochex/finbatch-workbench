"""Build a reviewable submission archive from an explicit source manifest."""

import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INCLUDE = [
    "README.md",
    "DESIGN.md",
    "CHANGELOG.md",
    "AGENTS.md",
    "start.py",
    "Dockerfile",
    ".dockerignore",
    ".gitignore",
    ".github",
    "backend/app",
    "backend/tests",
    "backend/requirements.txt",
    "backend/requirements-dev.txt",
    "backend/pyproject.toml",
    "frontend/src",
    "frontend/public",
    "frontend/dist",
    "frontend/index.html",
    "frontend/package.json",
    "frontend/package-lock.json",
    "frontend/tsconfig.json",
    "frontend/vite.config.ts",
    "frontend/.env.pages",
    "docs/algorithm.md",
    "docs/ai-log.md",
    "docs/contract.md",
    "docs/verification.md",
    "docs/deployment.md",
    "docs/uiux-design.md",
    "docs/clean-start.json",
    "docs/zip-start.json",
    "docs/submission-email.txt",
    "docs/screenshots",
    "docs/licenses",
    "docs/demo.webm",
    "docs/superpowers",
    "scripts",
]


def main():
    paths = []
    for name in INCLUDE:
        source = ROOT / name
        if not source.exists():
            continue
        candidates = source.rglob("*") if source.is_dir() else [source]
        paths.extend(
            p
            for p in candidates
            if p.is_file() and "__pycache__" not in p.parts and p.name != "python.generated.json" and p.suffix not in {".pyc", ".tsbuildinfo"}
        )
    paths = sorted(set(paths))
    delivery = ROOT / "delivery"
    delivery.mkdir(exist_ok=True)
    destination = delivery / "FinBatch-Workbench.zip"
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in paths:
            archive.write(path, path.relative_to(ROOT).as_posix())
    with zipfile.ZipFile(destination) as archive:
        assert archive.testzip() is None
        for path in paths:
            assert archive.read(path.relative_to(ROOT).as_posix()) == path.read_bytes()
    (delivery / "manifest.txt").write_text(
        "\n".join(p.relative_to(ROOT).as_posix() for p in paths) + "\n", encoding="utf-8"
    )
    print(f"{destination.name}: {len(paths)} files, {destination.stat().st_size:,} bytes; archive verified")


if __name__ == "__main__":
    main()
