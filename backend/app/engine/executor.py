import asyncio
import hashlib
import heapq
import math
import random
from collections import Counter
from collections.abc import Awaitable, Callable
from copy import deepcopy
from datetime import UTC, datetime
from time import perf_counter
from typing import Any
from uuid import uuid4

from ..domain.dag import Dag
from ..domain.faults import Fault, timeout_ms
from ..domain.models import TaskSpec, transition
from ..domain.risk_rules import scan
from .faults import SimulatedFailure, with_injected_failure
from .ports import RunRepository


class RunManager:
    def __init__(
        self,
        repository: RunRepository,
        time_scale: float,
        scan_runner: Callable[[list[dict[str, Any]]], Awaitable[list[dict[str, Any]]]] | None = None,
    ):
        self.repository = repository
        self.time_scale = time_scale
        self.scan_runner = scan_runner
        self.active: asyncio.Task | None = None
        self.lock = asyncio.Lock()
        self.faults: dict[str, Fault | None] = {}

    @property
    def busy(self) -> bool:
        return self.active is not None and not self.active.done()

    def start(
        self, specs: list[TaskSpec], plan: dict[str, Any], workers: int, fault: Fault | str | None
    ) -> str:
        if isinstance(fault, str):
            fault = Fault(fault)
        failure = fault.task_id if fault else None
        id = uuid4().hex[:12]
        self.faults[id] = fault
        state = {
            "id": id,
            "status": "RUNNING",
            "max_workers": workers,
            "fail_task_id": failure,
            "fault": fault.describe() if fault else None,
            "started_at": datetime.now(UTC).isoformat(),
            "finished_at": None,
            "actual_ms": 0,
            "plan": plan,
            "config_snapshot": [
                {
                    "id": s.id,
                    "name": s.name,
                    "duration_ms": s.duration_ms,
                    "deps": list(s.deps),
                    "duration_mode": s.duration_mode,
                }
                for s in specs
            ],
            "dataset": self.repository.summary(),
            "seq": 0,
            "summary": {"PENDING": len(specs), "RUNNING": 0, "SUCCESS": 0, "FAILED": 0, "SKIPPED": 0},
            "tasks": [
                {
                    "id": s.id,
                    "name": s.name,
                    "status": "PENDING",
                    "actual_start_ms": None,
                    "actual_end_ms": None,
                    "error": None,
                    "result": None,
                    "progress": 0,
                    "total_batches": math.ceil(plan["tasks"][0]["estimate"]["rows"] / 500)
                    if s.id == "T4"
                    else 0,
                    "worker": None,
                }
                for s in specs
            ],
        }
        rows = self.repository.rows()
        self.repository.publish(state, "snapshot")
        self.active = asyncio.create_task(self.execute(state, specs, rows), name=f"run-{id}")
        return id

    async def execute(self, state: dict[str, Any], specs: list[TaskSpec], rows: list[dict[str, Any]]) -> None:
        graph = Dag(specs)
        task_states = {t["id"]: t for t in state["tasks"]}
        estimates = {t["id"]: t["duration_ms"] for t in state["plan"]["tasks"]}
        priorities = state["plan"]["priorities"]
        ready = [(-priorities[n], n) for n in graph.order if not graph.parents[n]]
        heapq.heapify(ready)
        free = list(range(state["max_workers"]))
        running: dict[asyncio.Task, str] = {}
        progress_queue: asyncio.Queue[tuple[str, int]] = asyncio.Queue()
        started = perf_counter()
        progress_waiter: asyncio.Task | None = None
        fault = self.faults.pop(state["id"], None)

        def elapsed() -> int:
            return round((perf_counter() - started) * 1000 / self.time_scale)

        def publish(type: str, hits: list[dict[str, Any]] | None = None):
            state["actual_ms"] = elapsed()
            state["summary"] = {s: 0 for s in ["PENDING", "RUNNING", "SUCCESS", "FAILED", "SKIPPED"]}
            state["summary"].update(Counter(t["status"] for t in task_states.values()))
            self.repository.publish(state, type, hits)

        def change(n: str, status: str, **values: Any):
            t = task_states[n]
            t.update(status=transition(t["status"], status), **values)

        def fail_node(n: str, exc: Exception):
            change(n, "FAILED", actual_end_ms=elapsed(), error=str(exc) or type(exc).__name__)
            for child in sorted(graph.descendants(n)):
                if task_states[child]["status"] == "PENDING":
                    change(child, "SKIPPED", error=f"上游 {n} 失败")
            publish("task.updated")

        async def handler(n: str, duration: float) -> dict[str, Any]:
            if n != "T4":
                await asyncio.sleep(duration)
                return {"message": "任务处理完成"}
            batches = max(1, math.ceil(len(rows) / 500))
            for i in range(batches):
                await asyncio.sleep(duration / batches)
                await progress_queue.put((n, i + 1))
            hits = (
                await asyncio.to_thread(scan, rows)
                if self.scan_runner is None
                else await self.scan_runner(rows)
            )
            return {"scanned": len(rows), "hit_count": len(hits), "hits": hits}

        async def partial(n: str, duration: float, reach: float) -> None:
            """故障节点运行到 reach 进度；T4 同步上报已完成的批次。"""
            if n != "T4":
                await asyncio.sleep(duration * reach)
                return
            batches = max(1, math.ceil(len(rows) / 500))
            done = math.floor(batches * reach)
            for i in range(done):
                await asyncio.sleep(duration / batches)
                await progress_queue.put((n, i + 1))
            await asyncio.sleep(max(0.0, duration * reach - duration * done / batches))

        async def bounded(n: str) -> dict[str, Any]:
            seed = int.from_bytes(hashlib.sha256((state["id"] + n).encode()).digest()[:8], "big")
            jitter = random.Random(seed).lognormvariate(0, 0.035)
            duration = estimates[n] * jitter * self.time_scale / 1000
            limit = timeout_ms(estimates[n])
            hit = fault if fault and fault.task_id == n else None
            # Simulated work accelerates, but real scan/storage overhead does not.
            # Keep the fixed allowance in wall time; injected fault timing stays scaled.
            fixed_allowance = timeout_ms(0)
            deadline = (
                max(0.1, limit * self.time_scale / 1000)
                if hit is not None
                else ((limit - fixed_allowance) * self.time_scale + fixed_allowance) / 1000
            )
            try:
                async with asyncio.timeout(deadline):
                    return await with_injected_failure(
                        lambda: handler(n, duration),
                        hit,
                        duration,
                        estimates[n],
                        (lambda reach: partial(n, duration, reach)) if hit else None,
                    )
            except TimeoutError:
                if hit is not None:
                    raise SimulatedFailure(hit.message(estimates[n])) from None
                raise TimeoutError(f"执行超时：超过 {limit} ms 上限未完成") from None

        try:
            while ready or running:
                while ready and free:
                    _, n = heapq.heappop(ready)
                    if task_states[n]["status"] != "PENDING":
                        continue
                    worker = heapq.heappop(free)
                    change(n, "RUNNING", actual_start_ms=elapsed(), worker=worker)
                    publish("task.updated")
                    task = asyncio.create_task(bounded(n), name=n)
                    running[task] = n
                if not running:
                    break
                progress_waiter = asyncio.create_task(progress_queue.get())
                done, _ = await asyncio.wait([*running, progress_waiter], return_when=asyncio.FIRST_COMPLETED)
                if progress_waiter in done:
                    n, count = progress_waiter.result()
                    task_states[n]["progress"] = count
                    publish("progress")
                else:
                    progress_waiter.cancel()
                    await asyncio.gather(progress_waiter, return_exceptions=True)
                progress_waiter = None
                for task in sorted((t for t in done if t in running), key=lambda t: running[t]):
                    n = running.pop(task)
                    heapq.heappush(free, task_states[n]["worker"])
                    try:
                        result = task.result()
                    except Exception as exc:
                        fail_node(n, exc)
                    else:
                        hits = result.pop("hits", None)
                        previous = deepcopy(task_states[n])
                        change(n, "SUCCESS", actual_end_ms=elapsed(), result=result)
                        if n == "T4":
                            task_states[n]["progress"] = task_states[n]["total_batches"]
                        try:
                            publish("task.updated", hits)
                        except Exception as exc:
                            # The candidate SUCCESS was never committed. Restore the
                            # pending write before applying the real RUNNING -> FAILED.
                            task_states[n].clear()
                            task_states[n].update(previous)
                            fail_node(n, exc)
                            continue
                        queued = {id for _, id in ready}
                        for child in sorted(graph.children[n]):
                            if (
                                task_states[child]["status"] == "PENDING"
                                and child not in queued
                                and all(task_states[p]["status"] == "SUCCESS" for p in graph.parents[child])
                            ):
                                heapq.heappush(ready, (-priorities[child], child))
        except asyncio.CancelledError:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            for t in task_states.values():
                if t["status"] == "RUNNING":
                    change(t["id"], "FAILED", actual_end_ms=elapsed(), error="服务关闭中断")
                elif t["status"] == "PENDING":
                    change(t["id"], "SKIPPED", error="服务关闭中断")
        except Exception as exc:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            for t in task_states.values():
                if t["status"] == "RUNNING":
                    change(t["id"], "FAILED", actual_end_ms=elapsed(), error=f"执行中断：{exc}")
                elif t["status"] == "PENDING":
                    change(t["id"], "SKIPPED", error="执行器中断")
        finally:
            if progress_waiter:
                progress_waiter.cancel()
                await asyncio.gather(progress_waiter, return_exceptions=True)
            state["status"] = (
                "SUCCEEDED" if all(t["status"] == "SUCCESS" for t in task_states.values()) else "FAILED"
            )
            state["finished_at"] = datetime.now(UTC).isoformat()
            publish("run.completed")

    async def close(self):
        if self.busy:
            self.active.cancel()
            await asyncio.gather(self.active, return_exceptions=True)
