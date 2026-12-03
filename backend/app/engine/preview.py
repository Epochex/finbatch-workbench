"""Snapshot-based preview cache, owned by one application's event loop."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..data.repository import DatasetSnapshot, Repository


@dataclass(frozen=True)
class PreviewResult:
    revision: int
    scanned: int
    hits: list[dict[str, Any]]


class PreviewCache:
    def __init__(self, repo: Repository, scan: Callable[[list[dict]], list[dict]]):
        self.repo = repo
        self.scan = scan
        self._cached: PreviewResult | None = None
        self._pending: dict[int, asyncio.Task[PreviewResult]] = {}
        self._captures: set[asyncio.Task[DatasetSnapshot | None]] = set()
        self._closed = False

    async def get(self) -> PreviewResult:
        if self._closed:
            raise RuntimeError("Preview cache is closed")
        cached = self._cached
        capture = asyncio.create_task(
            asyncio.to_thread(self.repo.dataset_snapshot, cached.revision if cached is not None else None)
        )
        self._captures.add(capture)
        capture.add_done_callback(self._capture_done)
        snapshot = await asyncio.shield(capture)
        if self._closed:
            raise RuntimeError("Preview cache is closed")
        if snapshot is None:
            assert cached is not None
            return cached
        if self._cached is not None and self._cached.revision == snapshot.revision:
            return self._cached
        # No await between lookup and publication: callers on this loop share one flight.
        task = self._pending.get(snapshot.revision)
        if task is None:
            task = asyncio.create_task(self._fill(snapshot))
            self._pending[snapshot.revision] = task
            # A disconnected caller must neither cancel shared work nor leave an unobserved error.
            task.add_done_callback(lambda done: None if done.cancelled() else done.exception())
        return await asyncio.shield(task)

    def _capture_done(self, task: asyncio.Task[DatasetSnapshot | None]):
        self._captures.discard(task)
        if not task.cancelled():
            task.exception()

    async def _fill(self, snapshot: DatasetSnapshot) -> PreviewResult:
        try:
            result = await asyncio.to_thread(self._scan, snapshot)
            # Keep only the newest completed revision; an old flight cannot evict newer output.
            if self._cached is None or result.revision > self._cached.revision:
                self._cached = result
            return result
        finally:
            self._pending.pop(snapshot.revision, None)

    def _scan(self, snapshot: DatasetSnapshot) -> PreviewResult:
        hits = self.scan([dict(row) for row in snapshot.rows])
        return PreviewResult(snapshot.revision, snapshot.size, hits)

    async def close(self):
        self._closed = True
        await asyncio.gather(*self._captures, return_exceptions=True)
        await asyncio.gather(*self._pending.values(), return_exceptions=True)
