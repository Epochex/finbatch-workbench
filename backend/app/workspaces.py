"""Request-local selection of the three fixed demonstration workspaces."""

import asyncio
import time
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import Headers, QueryParams
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from .data.repository import Repository
from .domain.exports import RiskExport
from .engine.executor import RunManager
from .engine.preview import PreviewCache

current_workspace: ContextVar[int] = ContextVar("finbatch_workspace", default=1)
SESSION_ROUTES = {
    "/api/workspaces/session", "/api/workspaces/session/heartbeat", "/api/workspaces/session/release",
}


class SessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: UUID
    generation: int = Field(gt=0, strict=True)


@dataclass
class SessionLease:
    workspace: int | None
    generation: int
    expires_at: float
    retain_until: float
    previous_workspace: int


class SessionPool:
    """Event-loop-owned leases; all selection and renewal operations are synchronous."""

    ttl_seconds = 180

    def __init__(self, workspaces: dict[int, "Workspace"], clock: Callable[[], float] = time.monotonic):
        self.workspaces = workspaces
        self.clock = clock
        self.leases: dict[str, SessionLease] = {}

    def _busy(self, workspace: int) -> bool:
        manager = self.workspaces[workspace].manager
        return manager is not None and (manager.busy or manager.lock.locked())

    def _prune(self, now: float):
        for session_id, lease in list(self.leases.items()):
            if lease.expires_at <= now:
                if lease.workspace is not None and not self._busy(lease.workspace):
                    lease.workspace = None
                if lease.workspace is None and lease.retain_until <= now:
                    del self.leases[session_id]

    def _payload(self, lease: SessionLease) -> dict:
        return {"workspace": lease.workspace, "ttl_seconds": self.ttl_seconds}

    def claim(self, body: SessionRequest) -> dict:
        now = self.clock()
        self._prune(now)
        session_id = str(body.session_id)
        previous = self.leases.get(session_id)
        if previous is not None and (
            body.generation < previous.generation
            or (body.generation == previous.generation and previous.expires_at <= now)
        ):
            raise HTTPException(409, "演示会话已失效，请刷新页面")
        workspace = previous.workspace if previous is not None else None
        if workspace is None:
            occupied = {lease.workspace for lease in self.leases.values() if lease.workspace is not None}
            candidates = (previous.previous_workspace, 1, 2, 3) if previous is not None else (1, 2, 3)
            workspace = next((number for number in candidates if number not in occupied and not self._busy(number)), None)
        if workspace is None:
            raise HTTPException(409, "三个演示席位正在使用中，请稍后重试")
        lease = SessionLease(workspace, body.generation, now + self.ttl_seconds, now + 2 * self.ttl_seconds, workspace)
        self.leases[session_id] = lease
        return self._payload(lease)

    def require(self, session_id: str, generation: int, workspace: int | None = None) -> SessionLease:
        now = self.clock()
        self._prune(now)
        lease = self.leases.get(session_id)
        if (
            lease is None or lease.workspace is None or lease.expires_at <= now
            or lease.generation != generation or (workspace is not None and lease.workspace != workspace)
        ):
            raise HTTPException(409, "演示会话已失效，请刷新页面")
        return lease

    def heartbeat(self, body: SessionRequest) -> dict:
        lease = self.require(str(body.session_id), body.generation)
        now = self.clock()
        lease.expires_at = now + self.ttl_seconds
        lease.retain_until = now + 2 * self.ttl_seconds
        return self._payload(lease)

    def release(self, body: SessionRequest) -> dict:
        lease = self.require(str(body.session_id), body.generation)
        now = self.clock()
        lease.expires_at = now
        lease.retain_until = now + self.ttl_seconds
        self._prune(now)
        return {"released": True}


def request_session(scope: Scope, query: QueryParams) -> tuple[str, int] | None:
    headers = Headers(scope=scope)
    candidates = []
    for identities, generations in (
        (headers.getlist("x-finbatch-session"), headers.getlist("x-finbatch-generation")),
        (query.getlist("session_id"), query.getlist("generation")),
    ):
        if not identities and not generations:
            continue
        if len(identities) != 1 or len(generations) != 1:
            raise HTTPException(422, "会话标识与 generation 须成对提供且不可重复")
        raw_generation = generations[0]
        try:
            if not raw_generation.isascii() or not raw_generation.isdigit() or int(raw_generation) < 1:
                raise ValueError
            candidates.append((str(UUID(identities[0])), int(raw_generation)))
        except ValueError as exc:
            raise HTTPException(422, "会话标识须为 UUID，generation 须为正整数") from exc
    if len(candidates) == 2 and candidates[0] != candidates[1]:
        raise HTTPException(422, "请求中的会话标识不一致")
    return candidates[0] if candidates else None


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
        query = QueryParams(scope.get("query_string", b""))
        values = query.getlist("workspace")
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
        selected = int(values[0]) if values else 1
        if scope["path"].rstrip("/") not in SESSION_ROUTES:
            try:
                proof = request_session(scope, query)
                if proof is not None:
                    scope["app"].state.sessions.require(*proof, workspace=selected)
            except HTTPException as exc:
                response = JSONResponse(
                    {
                        "type": f"/problems/{exc.status_code}", "title": "请求未完成",
                        "status": exc.status_code, "detail": exc.detail,
                    },
                    status_code=exc.status_code,
                    media_type="application/problem+json",
                )
                await response(scope, receive, send)
                return
        token = current_workspace.set(selected)
        try:
            await self.app(scope, receive, send)
        finally:
            current_workspace.reset(token)
