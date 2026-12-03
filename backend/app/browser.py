"""Browser transport for the existing Python domain, executor and SQLite store."""

import json
from collections.abc import Callable
from dataclasses import asdict
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .data.repository import Repository
from .domain.dag import GraphError
from .domain.exports import risk_export, validate_export_filters
from .domain.faults import Fault
from .domain.models import TaskSpec, default_tasks
from .domain.planner import evaluate
from .domain.risk_rules import page_hits, scan, summarize
from .engine.executor import RunManager


class BrowserError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def integer(value: Any, name: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise BrowserError(f"{name}须为 {low} 至 {high} 的整数")
    return value


class EventRepository(Repository):
    def __init__(self, path: str, emit: Callable[[str], None]):
        super().__init__(path)
        self.emit = emit

    def publish(self, snapshot, type, hits=None):
        result = super().publish(snapshot, type, hits)
        self.emit(json.dumps(result, ensure_ascii=False))
        return result


class BrowserRuntime:
    def __init__(self, path: str, emit: Callable[[str], None], time_scale: float = 1):
        self.repository = EventRepository(path, emit)
        self.repository.recover()

        async def scan_direct(rows):
            # This Python VM already runs outside the UI in a dedicated Worker.
            return scan(rows)

        self.manager = RunManager(self.repository, time_scale, scan_runner=scan_direct)
        self.preview: tuple[tuple[int, int], list[dict[str, Any]]] | None = None

    def idle(self):
        if self.manager.busy:
            raise BrowserError("已有运行执行中，请待本次完成", 409)

    def tasks(self, body):
        rows = body.get("tasks")
        if rows is None:
            rows = self.repository.setting("tasks", [asdict(t) for t in default_tasks()])
        if (
            not isinstance(rows, list)
            or len(rows) != 6
            or {r["id"] for r in rows} != {f"T{i}" for i in range(1, 7)}
        ):
            raise BrowserError("配置须包含唯一的 T1 至 T6")
        for row in rows:
            integer(row["duration_ms"], "任务耗时", 1, 60000)
            if row.get("duration_mode", "FIXED") not in {"FIXED", "DYNAMIC"}:
                raise BrowserError("耗时模式无效")
            if row.get("duration_mode") == "DYNAMIC" and row["id"] != "T4":
                raise BrowserError("只有 T4 使用动态预估")
            if len(row.get("deps", [])) != len(set(row.get("deps", []))):
                raise BrowserError("依赖不能重复")
        return [
            TaskSpec(
                r["id"],
                r["name"],
                r["duration_ms"],
                tuple(r.get("deps", [])),
                r.get("duration_mode", "FIXED"),
            )
            for r in rows
        ]

    def preview_hits(self):
        meta = self.repository.summary()
        key = meta["size"], meta["seed"]
        if self.preview is None or self.preview[0] != key:
            self.preview = key, scan(self.repository.rows())
        return self.preview[1]

    async def request_json(self, payload: str) -> str:
        try:
            request = json.loads(payload)
            data = await self.request(
                request["path"], request.get("method", "GET"), request.get("body") or {}
            )
            return json.dumps({"data": data}, ensure_ascii=False)
        except (GraphError, BrowserError, ValueError, KeyError, TypeError) as exc:
            return json.dumps(
                {
                    "error": {
                        "detail": str(exc),
                        "cycle": getattr(exc, "cycle", []),
                        "status": getattr(exc, "status", 422),
                    }
                },
                ensure_ascii=False,
            )

    async def request(self, path: str, method: str, body: dict):
        url = urlsplit(path)
        route, params = url.path, parse_qs(url.query)
        repo = self.repository
        if method == "GET":
            if route == "/health":
                return {"status": "ok", "service": "FinBatch Browser Python"}
            if route == "/tasks":
                return {"tasks": [asdict(t) for t in self.tasks({})]}
            if route == "/dataset/summary":
                return repo.summary()
            if route == "/runs":
                return {"items": repo.list_runs()}
            if route == "/dataset/scan-preview":
                return {
                    "run_id": None,
                    "preview": True,
                    **summarize(self.preview_hits(), repo.summary()["size"]),
                }
            parts = route.strip("/").split("/")
            if len(parts) == 3 and parts[0] == "runs" and parts[2] == "risk-export":
                filters = parse_qs(url.query, keep_blank_values=True)
                rule = filters.get("rule", [None])[-1]
                level = filters.get("level", [None])[-1]
                validate_export_filters(rule, level)
                state = repo.get_run(parts[1])
                if state is None:
                    raise BrowserError("运行不存在", 404)
                if not any(task["id"] == "T4" and task["status"] == "SUCCESS" for task in state["tasks"]):
                    raise BrowserError("T4 尚未成功完成，暂不可导出", 409)
                return risk_export(parts[1], repo.all_hits(parts[1]), rule, level)
            if parts[:2] == ["dataset", "scan-preview"] and parts[-1] == "hits":
                hits = self.preview_hits()
            elif len(parts) >= 2 and parts[0] == "runs":
                state = repo.get_run(parts[1])
                if state is None:
                    raise BrowserError("运行不存在", 404)
                if len(parts) == 2:
                    return state
                if parts[2] == "risk-report":
                    return repo.report(parts[1])
                if parts[2] != "risk-hits":
                    raise BrowserError("接口不存在", 404)
                hits = repo.all_hits(parts[1])
            else:
                raise BrowserError("接口不存在", 404)
            page = integer(int(params.get("page", ["1"])[0]), "页码", 1, 2147483647)
            size = integer(int(params.get("page_size", ["8"])[0]), "每页数量", 1, 100)
            return page_hits(hits, params.get("rule", [None])[0], params.get("level", [None])[0], page, size)
        async with self.manager.lock:
            if method == "POST" and route == "/dataset/reset":
                self.idle()
                return repo.reset(
                    integer(body.get("size", 3000), "数据量", 100, 50000),
                    integer(body.get("seed", 42), "种子", 0, 2147483647),
                )
            if method == "PUT" and route == "/tasks":
                self.idle()
                if "tasks" not in body:
                    raise BrowserError("任务配置不能为空")
                tasks = self.tasks(body)
                evaluate(tasks, rows=repo.summary()["size"])
                repo.set_setting("tasks", [asdict(t) for t in tasks])
                return {"tasks": [asdict(t) for t in tasks]}
            if method != "POST" or route not in {"/schedule/evaluate", "/runs"}:
                raise BrowserError("接口不存在", 404)
            if route == "/runs":
                self.idle()
            tasks = self.tasks(body)
            workers = integer(body.get("max_workers", 2), "最大并发数", 1, 32)
            fault = (
                Fault(
                    body["fail_task_id"],
                    body.get("fail_type", "EXCEPTION"),
                    integer(body.get("fail_at", 50), "故障进度", 0, 99),
                )
                if body.get("fail_task_id")
                else None
            )
            plan = evaluate(tasks, workers, repo.summary()["size"], fault=fault)
            if route == "/schedule/evaluate":
                return plan
            return {"run_id": self.manager.start(tasks, plan, workers, fault)}
