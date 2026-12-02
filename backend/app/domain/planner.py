from heapq import heapify, heappop, heappush
from math import ceil
from typing import Any

from .dag import Dag, GraphError
from .faults import Fault
from .models import TaskSpec

# 槽位上限：滑条覆盖 1–6，界面可自定义输入更大的值
MAX_WORKERS = 32


def evaluate(
    tasks: list[TaskSpec],
    max_workers: int = 2,
    rows: int = 3000,
    fail_task_id: str | None = None,
    fault: Fault | None = None,
) -> dict[str, Any]:
    if fault is None and fail_task_id is not None:
        fault = Fault(fail_task_id)
    fail_task_id = fault.task_id if fault else None
    if isinstance(max_workers, bool) or not 1 <= max_workers <= MAX_WORKERS:
        raise GraphError(f"最大并发数须在 1 至 {MAX_WORKERS} 之间")
    if rows < 1:
        raise GraphError("流水数量须为正数")
    g = Dag(tasks)
    if fail_task_id is not None and fail_task_id not in g.nodes:
        raise GraphError("故障节点不存在")
    dur = {
        n: ceil(rows / 500) * 120 if g.nodes[n].duration_mode == "DYNAMIC" else g.nodes[n].duration_ms
        for n in g.order
    }
    es: dict[str, int] = {}
    ef: dict[str, int] = {}
    pred: dict[str, str | None] = {}
    for n in g.order:
        ps = sorted(g.parents[n], key=lambda p: (-ef[p], p))
        pred[n] = ps[0] if ps else None
        es[n] = ef[ps[0]] if ps else 0
        ef[n] = es[n] + dur[n]
    length = max(ef.values())
    ls: dict[str, int] = {}
    priority: dict[str, int] = {}
    for n in reversed(g.order):
        ls[n] = min((ls[c] for c in g.children[n]), default=length) - dur[n]
        priority[n] = dur[n] + max((priority[c] for c in g.children[n]), default=0)
    critical: list[str] = []
    cursor: str | None = min(ef, key=lambda n: (-ef[n], n))
    while cursor is not None:
        critical.append(cursor)
        cursor = pred[cursor]
    critical.reverse()
    skipped = g.descendants(fail_task_id) if fail_task_id else set()
    degree = {n: len(p) for n, p in g.parents.items()}
    ready = [(-priority[n], n) for n, d in degree.items() if d == 0 and n not in skipped]
    heapify(ready)
    free = list(range(max_workers))
    running: list[tuple[int, str, int]] = []
    slots: dict[str, dict[str, int]] = {}
    blockers: dict[str, tuple[str | None, str]] = {}
    last_worker: dict[int, str] = {}
    now = 0
    while ready or running:
        while ready and free:
            _, n = heappop(ready)
            worker = heappop(free)
            release = max((slots[p]["end_ms"] for p in g.parents[n]), default=0)
            wait = now - release
            blocker: str | None
            if wait:
                blocker = last_worker[worker]
                wait_type = "resource"
            else:
                blocker = min(g.parents[n], key=lambda p: (-slots[p]["end_ms"], p)) if g.parents[n] else None
                wait_type = "dependency"
            blockers[n] = (blocker, wait_type)
            actual_duration = fault.elapsed_ms(dur[n]) if fault and n == fault.task_id else dur[n]
            slots[n] = {
                "start_ms": now,
                "end_ms": now + actual_duration,
                "worker": worker,
                "resource_wait_ms": wait,
            }
            last_worker[worker] = n
            heappush(running, (now + actual_duration, n, worker))
        now = running[0][0]
        finished = []
        while running and running[0][0] == now:
            _, n, worker = heappop(running)
            heappush(free, worker)
            finished.append(n)
        for n in finished:
            for c in sorted(g.children[n]):
                degree[c] -= 1
                if degree[c] == 0 and c not in skipped:
                    heappush(ready, (-priority[c], c))
    chain: list[dict[str, str]] = []
    cursor = min(slots, key=lambda n: (-slots[n]["end_ms"], n))
    while cursor is not None:
        previous, wait_type = blockers[cursor]
        chain.append({"task": cursor, "wait": wait_type})
        cursor = previous
    chain.reverse()
    work = sum(dur.values())
    task_plans = [
        {
            "id": n,
            "name": g.nodes[n].name,
            "deps": sorted(g.parents[n]),
            "duration_ms": dur[n],
            **slots.get(n, {"start_ms": None, "end_ms": None, "worker": None, "resource_wait_ms": 0}),
            "es": es[n],
            "ef": ef[n],
            "ls": ls[n],
            "lf": ls[n] + dur[n],
            "slack_ms": ls[n] - es[n],
            "is_critical": ls[n] == es[n],
            "will_skip": n in skipped,
            "estimate": {
                "method": "formula" if g.nodes[n].duration_mode == "DYNAMIC" else "fixed",
                "rows": rows,
                "duration_ms": dur[n],
            },
        }
        for n in sorted(g.nodes)
    ]
    return {
        "serial_ms": work,
        "parallel_ms": now,
        "dependency_ms": length,
        "lower_bound_ms": max(length, ceil(work / max_workers)),
        "speedup": round(work / now, 4),
        "graph_width": g.width(),
        "critical_path": critical,
        "constrained_chain": chain,
        "fault": fault.describe() if fault else None,
        "impact": {
            "fail_task": fail_task_id,
            "skipped": sorted(skipped),
            "unaffected": sorted(set(g.nodes) - skipped - ({fail_task_id} if fail_task_id else set())),
        },
        "tasks": task_plans,
        "priorities": priority,
    }
