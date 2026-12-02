import asyncio
import time

from app.data.repository import Repository
from app.domain.models import default_tasks
from app.domain.planner import evaluate
from app.domain.risk_rules import scan
from app.engine import executor


def test_accelerated_run_keeps_real_scan_overhead_budget(monkeypatch):
    # Only the simulated duration accelerates; rule evaluation still takes real time.
    def slow_scan(rows):
        time.sleep(0.12)
        return scan(rows)

    monkeypatch.setattr(executor, "scan", slow_scan)
    repository = Repository(":memory:")

    async def run():
        manager = executor.RunManager(repository, time_scale=0.01)
        run_id = manager.start(default_tasks(), evaluate(default_tasks()), 2, None)
        await manager.active
        return repository.get_run(run_id), repository.all_hits(run_id)

    try:
        state, hits = asyncio.run(run())
        assert state["status"] == "SUCCEEDED", [
            (task["id"], task["status"], task["error"]) for task in state["tasks"]
        ]
        assert all(task["status"] == "SUCCESS" for task in state["tasks"])
        assert hits
    finally:
        repository.close()


def test_injected_scan_runner_persists_real_hits_without_os_threads(monkeypatch):
    async def scan_direct(rows):
        return scan(rows)

    def no_threads(*args, **kwargs):
        raise AssertionError("thread execution is unavailable")

    monkeypatch.setattr(asyncio, "to_thread", no_threads)
    repository = Repository(":memory:")

    async def run():
        manager = executor.RunManager(repository, time_scale=0.01, scan_runner=scan_direct)
        run_id = manager.start(default_tasks(), evaluate(default_tasks()), 2, None)
        await manager.active
        return repository.get_run(run_id), repository.all_hits(run_id)

    try:
        state, hits = asyncio.run(run())
        assert state["status"] == "SUCCEEDED", state["tasks"]
        task = next(task for task in state["tasks"] if task["id"] == "T4")
        assert task["result"]["scanned"] == 3000
        assert task["result"]["hit_count"] == len(hits) > 0
    finally:
        repository.close()
