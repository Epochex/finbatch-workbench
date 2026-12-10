import asyncio
import json
import math
import os
import time
from collections.abc import Callable
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .api.schemas import DatasetRequest, EvaluateRequest, TaskConfig
from .data.repository import Repository
from .domain.dag import GraphError
from .domain.exports import risk_export, validate_export_filters
from .domain.models import default_tasks
from .domain.planner import evaluate
from .domain.risk_rules import page_hits, summarize
from .engine.executor import RunManager
from .engine.preview import PreviewCache
from .engine.scanner import scan
from .workspaces import (
    SessionPool,
    SessionRequest,
    Workspace,
    WorkspaceMiddleware,
    current_workspace,
    workspace_path,
)


def create_app(
    db_path: str | None = None, time_scale: float | None = None, *, lease_clock: Callable[[], float] = time.monotonic,
) -> FastAPI:
    path = db_path or os.getenv("DB_PATH", str(Path(__file__).resolve().parents[1] / "data" / "finbatch.db"))
    scale = float(os.getenv("TIME_SCALE", "1")) if time_scale is None else time_scale
    if not math.isfinite(scale) or scale <= 0:
        raise ValueError("TIME_SCALE 须为正有限数")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # Register each repository before recovery so partial startup also closes it.
        async with AsyncExitStack() as cleanup:
            app.state.workspaces = {}
            for number in (1, 2, 3):
                space = Workspace(Repository(workspace_path(path, number)))
                cleanup.push_async_callback(space.close)
                app.state.workspaces[number] = space
                space.repo.recover()
                space.manager = RunManager(space.repo, scale)
                space.preview = PreviewCache(space.repo, scan)
            first = app.state.workspaces[1]
            # Retain the public space-one aliases used by existing integrations/tests.
            app.state.repo = first.repo
            app.state.manager = first.manager
            app.state.preview = first.preview
            app.state.sessions = SessionPool(app.state.workspaces, lease_clock)
            yield

    app = FastAPI(title="FinBatch Workbench", version=__version__, lifespan=lifespan)
    app.add_middleware(WorkspaceMiddleware)

    def problem(status: int, title: str, detail: str, **extra):
        return JSONResponse(
            {"type": f"/problems/{status}", "title": title, "status": status, "detail": detail, **extra},
            status_code=status,
            media_type="application/problem+json",
        )

    @app.exception_handler(GraphError)
    async def graph_error(request: Request, exc: GraphError):
        return problem(422, "依赖图校验失败", str(exc), cycle=exc.cycle)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        details = "；".join(".".join(str(p) for p in e["loc"]) + ": " + e["msg"] for e in exc.errors())
        return problem(422, "参数校验失败", details)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        return problem(exc.status_code, "请求未完成", str(exc.detail))

    def repo() -> Repository:
        if current_workspace.get() == 1:
            return app.state.repo
        return app.state.workspaces[current_workspace.get()].repo

    def manager() -> RunManager:
        if current_workspace.get() == 1:
            return app.state.manager
        return app.state.workspaces[current_workspace.get()].manager

    def preview() -> PreviewCache:
        if current_workspace.get() == 1:
            return app.state.preview
        return app.state.workspaces[current_workspace.get()].preview

    def check_idle():
        if manager().busy:
            raise HTTPException(409, "已有运行执行中，请待本次完成")

    def saved_tasks():
        return repo().setting("tasks", [asdict(t) for t in default_tasks()])

    def specs(body: EvaluateRequest):
        config = TaskConfig(tasks=saved_tasks() if body.tasks is None else body.tasks)
        return [t.spec() for t in config.tasks]

    def require_run(id: str):
        state = repo().get_run(id)
        if state is None:
            raise HTTPException(404, "运行不存在")
        return state

    @app.get("/api/health")
    async def health():
        return {"status": "ok", "service": "FinBatch Workbench"}

    @app.post("/api/workspaces/session")
    async def claim_session(body: SessionRequest):
        return app.state.sessions.claim(body)

    @app.post("/api/workspaces/session/heartbeat")
    async def heartbeat_session(body: SessionRequest):
        return app.state.sessions.heartbeat(body)

    @app.post("/api/workspaces/session/release")
    async def release_session(body: SessionRequest):
        return app.state.sessions.release(body)

    @app.get("/api/tasks")
    async def get_tasks():
        return {"tasks": saved_tasks()}

    @app.put("/api/tasks")
    async def put_tasks(body: TaskConfig):
        async with manager().lock:
            check_idle()
            evaluate([t.spec() for t in body.tasks], rows=repo().summary()["size"])
            repo().set_setting("tasks", [t.model_dump() for t in body.tasks])
        return {"tasks": saved_tasks()}

    @app.get("/api/dataset/summary")
    async def summary():
        return repo().summary()

    @app.post("/api/dataset/reset")
    async def reset(body: DatasetRequest):
        async with manager().lock:
            check_idle()
            worker = asyncio.create_task(asyncio.to_thread(repo().reset, body.size, body.seed))
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                # A thread cannot be cancelled: retain run exclusion until its mutation finishes.
                while not worker.done():
                    try:
                        await asyncio.shield(worker)
                    except asyncio.CancelledError:
                        continue
                    except Exception:
                        break
                if not worker.cancelled():
                    worker.exception()
                raise

    @app.post("/api/schedule/evaluate")
    async def evaluate_schedule(body: EvaluateRequest):
        return evaluate(specs(body), body.max_workers, repo().summary()["size"], fault=body.fault())

    @app.post("/api/runs", status_code=202)
    async def start_run(body: EvaluateRequest):
        async with manager().lock:
            check_idle()
            tasks = specs(body)
            plan = evaluate(tasks, body.max_workers, repo().summary()["size"], fault=body.fault())
            id = manager().start(tasks, plan, body.max_workers, body.fault())
        return {"run_id": id}

    @app.get("/api/runs")
    async def history():
        return {"items": repo().list_runs()}

    @app.get("/api/runs/{id}")
    async def get_run(id: str):
        return require_run(id)

    @app.get("/api/runs/{id}/risk-report")
    async def report(id: str):
        require_run(id)
        return repo().report(id)

    @app.get("/api/runs/{id}/risk-hits")
    async def risk_hits(
        id: str,
        rule: str | None = Query(default=None, pattern="^R[1-4]$"),
        level: str | None = Query(default=None, pattern="^(HIGH|MEDIUM)$"),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=8, ge=1, le=100),
    ):
        require_run(id)
        return page_hits(repo().all_hits(id), rule, level, page, page_size)

    @app.get("/api/runs/{id}/risk-export")
    async def export_risk(id: str, rule: str | None = None, level: str | None = None):
        try:
            validate_export_filters(rule, level)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        state = require_run(id)
        if not any(task["id"] == "T4" and task["status"] == "SUCCESS" for task in state["tasks"]):
            raise HTTPException(409, "T4 尚未成功完成，暂不可导出")
        # The worker may outlive a disconnected caller; lifespan owns its SQLite access.
        selected_repo = repo()
        space = app.state.workspaces[current_workspace.get()]
        job = asyncio.create_task(asyncio.to_thread(lambda: risk_export(id, selected_repo.all_hits(id), rule, level)))
        space.export_jobs.add(job)
        job.add_done_callback(space.export_finished)
        return await asyncio.shield(job)

    @app.get("/api/dataset/scan-preview")
    async def scan_preview():
        """Dry-Run 阶段的风控预演：对当前数据集运行 T4 同一套规则，不落库、不生成批次。"""
        result = await preview().get()
        return {"run_id": None, "preview": True, **summarize(result.hits, result.scanned)}

    @app.get("/api/dataset/scan-preview/hits")
    async def scan_preview_hits(
        rule: str | None = Query(default=None, pattern="^R[1-4]$"),
        level: str | None = Query(default=None, pattern="^(HIGH|MEDIUM)$"),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=8, ge=1, le=100),
    ):
        result = await preview().get()
        return page_hits(result.hits, rule, level, page, page_size)

    @app.get("/api/runs/{id}/events")
    async def events(id: str, request: Request, last_event_id: str | None = Header(default=None)):
        initial = require_run(id)
        try:
            since = int(last_event_id) if last_event_id else None
            if since is not None and (since < 0 or since > initial["seq"]):
                since = None
        except ValueError:
            since = None

        def encode(type: str, data: dict, seq: int):
            return f"id: {seq}\nevent: {type}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

        async def stream():
            cursor = initial["seq"] if since is None else since
            if since is None:
                yield encode("snapshot", initial, cursor)
            ping = time.monotonic()
            while True:
                if await request.is_disconnected():
                    return
                pending = repo().events(id, cursor)
                for event in pending:
                    cursor = event["seq"]
                    yield encode(event["type"], event["data"], cursor)
                    if event["type"] == "run.completed":
                        return
                current = require_run(id)
                if current["status"] != "RUNNING" and cursor >= current["seq"]:
                    yield encode("run.completed", current, current["seq"])
                    return
                if time.monotonic() - ping >= 15:
                    yield ": ping\n\n"
                    ping = time.monotonic()
                await asyncio.sleep(0.05)

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
    return app


app = create_app()
