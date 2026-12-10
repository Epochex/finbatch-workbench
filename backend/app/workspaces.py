"""Request-local selection of the three fixed demonstration workspaces."""

import asyncio
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path

from starlette.datastructures import QueryParams
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from .data.repository import Repository
from .domain.exports import RiskExport
from .engine.executor import RunManager
from .engine.preview import PreviewCache

current_workspace: ContextVar[int] = ContextVar("finbatch_workspace", default=1)


def workspace_path(path: str, number: int) -> str:
    if number == 1 or path == ":memory:":
        return path
    base = Path(path)
    return str(base.with_name(f"{base.stem}.workspace-{number}{base.suffix}"))


@dataclass
class Workspace:
    repo: Repository
    manager: RunManager | None = None
    preview: PreviewCache | None = None
    export_jobs: set[asyncio.Task[RiskExport]] = field(default_factory=set)

    def export_finished(self, job: asyncio.Task[RiskExport]) -> None:
        self.export_jobs.discard(job)
        if not job.cancelled():
            job.exception()

    async def close(self):
        # A partially initialized workspace may have only its repository.
        if self.manager is None:
            self.repo.close()
            return
        # Cancelled reset requests retain this lock until their thread is drained.
        async with self.manager.lock:
            try:
                await self.manager.close()
            finally:
                try:
                    await asyncio.gather(
                        *([self.preview.close()] if self.preview is not None else []),
                        *self.export_jobs,
                        return_exceptions=True,
                    )
                finally:
                    self.repo.close()


class WorkspaceMiddleware:
    """Keep selection in scope until the full response, including SSE, finishes."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http" or not (
            scope["path"] == "/api" or scope["path"].startswith("/api/")
        ):
            await self.app(scope, receive, send)
            return
        values = QueryParams(scope.get("query_string", b"")).getlist("workspace")
        if values and (len(values) != 1 or values[0] not in {"1", "2", "3"}):
            response = JSONResponse(
                {
                    "type": "/problems/422",
                    "title": "参数校验失败",
                    "status": 422,
                    "detail": "workspace 须为 1、2 或 3，且不可重复",
                },
                status_code=422,
                media_type="application/problem+json",
            )
            await response(scope, receive, send)
            return
        token = current_workspace.set(int(values[0]) if values else 1)
        try:
            await self.app(scope, receive, send)
        finally:
            current_workspace.reset(token)
