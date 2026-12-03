"""Validate a complete source + prebuilt frontend package in a fresh venv."""

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import venv
import zipfile
from pathlib import Path


def request(base, path, body=None):
    encoded = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        base + path,
        data=encoded,
        headers={"Content-Type": "application/json"} if encoded else {},
    )
    with urllib.request.urlopen(req, timeout=10) as response:
        payload = response.read()
        return (
            json.loads(payload)
            if response.headers.get("content-type", "").startswith("application/json")
            else payload
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--output", type=Path, default=Path("output/verification/clean-start.json"))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    start = time.perf_counter()
    result = {}
    with tempfile.TemporaryDirectory(prefix="finbatch-clean-") as temp:
        temp = Path(temp)
        project = temp / "project"
        if args.archive:
            with zipfile.ZipFile(args.archive.resolve()) as archive:
                archive.extractall(project)
        else:
            (project / "frontend").mkdir(parents=True)
            shutil.copytree(root / "frontend" / "dist", project / "frontend" / "dist")
            (project / "backend").mkdir(parents=True)
            shutil.copytree(
                root / "backend" / "app",
                project / "backend" / "app",
                ignore=shutil.ignore_patterns("__pycache__"),
            )
            shutil.copy2(
                root / "backend" / "requirements.txt",
                project / "backend" / "requirements.txt",
            )
        venv.EnvBuilder(with_pip=True).create(temp / "venv")
        python = temp / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        pip = subprocess.run(
            [
                str(python),
                "-m",
                "pip",
                "install",
                "-r",
                str(project / "backend" / "requirements.txt"),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if pip.returncode:
            raise RuntimeError(pip.stderr[-3000:])
        result["environment_seconds"] = round(time.perf_counter() - start, 2)
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
        env = {
            **os.environ,
            "HOST": "127.0.0.1",
            "PORT": str(port),
            "DB_PATH": str(project / "backend" / "data" / "clean.db"),
            "TIME_SCALE": "1",
            "PYTHONIOENCODING": "utf-8",
        }
        server_log = temp / "server.log"
        with server_log.open("w", encoding="utf-8") as log:
            process = subprocess.Popen(
                [str(python), "-m", "app"],
                cwd=project / "backend",
                env=env,
                stdout=log,
                stderr=log,
            )
        base = f"http://127.0.0.1:{port}"
        try:
            deadline = time.monotonic() + 20
            while True:
                if process.poll() is not None:
                    raise RuntimeError(server_log.read_text(encoding="utf-8", errors="replace")[-3000:])
                try:
                    assert request(base, "/api/health")["status"] == "ok"
                    break
                except (urllib.error.URLError, ConnectionError) as exc:
                    if time.monotonic() > deadline:
                        raise RuntimeError("clean server did not start") from exc
                    time.sleep(0.05)
            html = request(base, "/")
            assert b'id="root"' in html
            assert request(base, "/api/dataset/summary")["size"] == 3000
            plan = request(base, "/api/schedule/evaluate", {})
            assert (plan["serial_ms"], plan["parallel_ms"]) == (5820, 3900)
            result["ready_seconds"] = round(time.perf_counter() - start, 2)
            id = request(base, "/api/runs", {})["run_id"]
            deadline = time.monotonic() + 15
            while True:
                state = request(base, "/api/runs/" + id)
                if state["status"] != "RUNNING":
                    break
                if time.monotonic() > deadline:
                    raise RuntimeError("clean execution did not complete")
                time.sleep(0.05)
            assert state["status"] == "SUCCEEDED"
            report = request(base, "/api/runs/" + id + "/risk-report")
            assert report["scanned"] == 3000 and report["hit_count"] == 13
            assert report["risk_amount_cents"] == 83883100
            hits = request(base, "/api/runs/" + id + "/risk-hits?page_size=5")
            assert hits["total"] == 13 and len(hits["items"]) == 5
            result.update(
                python=sys.version.split()[0],
                os=os.name,
                source="zip" if args.archive else "source-copy",
                frontend_served=True,
                serial_ms=5820,
                parallel_ms=3900,
                execution_status=state["status"],
                actual_ms=state["actual_ms"],
                scanned=3000,
                hit_count=13,
                risk_amount_cents=report["risk_amount_cents"],
                full_flow_seconds=round(time.perf_counter() - start, 2),
            )
        finally:
            if os.name == "nt":
                # A Windows venv launcher may own a separate interpreter child.
                # Stop only this freshly created server tree before removing its DB.
                subprocess.run(
                    ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
            else:
                process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
