import asyncio
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app.api.schemas import DatasetRequest, EvaluateRequest
from app.domain.risk_rules import scan as python_scan


def test_reset_during_scan_keeps_captured_report_and_new_cache(tmp_path, monkeypatch):
    entered, release = Event(), Event()
    sizes = []

    def held_scan(rows):
        sizes.append(len(rows))
        if len(rows) == 1000:
            entered.set()
            assert release.wait(10), "test did not release old scan"
        return python_scan(rows)

    monkeypatch.setattr(main, "scan", held_scan)
    with TestClient(main.create_app(str(tmp_path / "preview.db"))) as client:
        client.post("/api/dataset/reset", json={"size": 1000, "seed": 7})
        with ThreadPoolExecutor(max_workers=1) as pool:
            old = pool.submit(client.get, "/api/dataset/scan-preview")
            try:
                assert entered.wait(10)
                assert client.get("/api/health").json()["status"] == "ok"
                reset = client.post("/api/dataset/reset", json={"size": 2000, "seed": 8})
                assert reset.status_code == 200
                assert client.get("/api/dataset/scan-preview").json()["scanned"] == 2000
            finally:
                release.set()
            assert old.result(timeout=10).json()["scanned"] == 1000
        assert client.get("/api/dataset/scan-preview").json()["scanned"] == 2000
        assert sizes == [1000, 2000]


def test_concurrent_preview_requests_share_one_scan(tmp_path, monkeypatch):
    entered, release = Event(), Event()
    calls = 0
    lock = Lock()

    def held_scan(rows):
        nonlocal calls
        with lock:
            calls += 1
        entered.set()
        assert release.wait(10), "test did not release scan"
        return python_scan(rows)

    monkeypatch.setattr(main, "scan", held_scan)
    with TestClient(main.create_app(str(tmp_path / "preview.db"))) as client:
        # The second snapshot read happens only after its request reached the worker.
        repository = client.app.state.repo
        capture = repository.dataset_snapshot
        captured = Event()

        def observed_capture(*args):
            value = capture(*args)
            captured.set()
            return value

        monkeypatch.setattr(repository, "dataset_snapshot", observed_capture)
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(client.get, "/api/dataset/scan-preview")
            try:
                assert entered.wait(10)
                captured.clear()
                second = pool.submit(client.get, "/api/dataset/scan-preview/hits")
                assert captured.wait(10)
                # An event-loop round trip lets the second snapshot return and join the flight.
                assert client.get("/api/health").status_code == 200
            finally:
                release.set()
            report = first.result(timeout=10).json()
            hits = second.result(timeout=10).json()
        assert report["hit_transactions"] == hits["total"]
        assert calls == 1


def test_preview_failure_does_not_poison_retry(tmp_path, monkeypatch):
    calls = 0

    def transient_scan(rows):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("transient scan failure")
        return python_scan(rows)

    monkeypatch.setattr(main, "scan", transient_scan)
    with TestClient(main.create_app(str(tmp_path / "preview.db"))) as client:
        with pytest.raises(RuntimeError, match="transient scan failure"):
            client.get("/api/dataset/scan-preview")
        assert client.get("/api/dataset/scan-preview").json()["scanned"] == 3000
        assert client.get("/api/dataset/scan-preview/hits").status_code == 200
        assert calls == 2


def test_reset_waiting_for_snapshot_does_not_block_health(tmp_path, monkeypatch):
    entered, release, resetting = Event(), Event(), Event()
    with TestClient(main.create_app(str(tmp_path / "preview.db"))) as client:
        repository = client.app.state.repo
        capture, reset = repository.dataset_snapshot, repository.reset

        def held_capture(*args):
            with repository.lock:
                entered.set()
                assert release.wait(10), "test did not release repository lock"
                return capture(*args)

        def observed_reset(size, seed):
            resetting.set()
            return reset(size, seed)

        monkeypatch.setattr(repository, "dataset_snapshot", held_capture)
        monkeypatch.setattr(repository, "reset", observed_reset)
        with ThreadPoolExecutor(max_workers=3) as pool:
            preview = pool.submit(client.get, "/api/dataset/scan-preview")
            try:
                assert entered.wait(10)
                resetting_request = pool.submit(
                    client.post, "/api/dataset/reset", json={"size": 1000, "seed": 7}
                )
                assert resetting.wait(10)
                health = pool.submit(client.get, "/api/health")
                assert health.result(timeout=2).status_code == 200
            finally:
                release.set()
            assert preview.result(timeout=10).status_code == 200
            assert resetting_request.result(timeout=10).status_code == 200


def test_cached_preview_pages_do_not_reread_dataset(tmp_path, monkeypatch):
    with TestClient(main.create_app(str(tmp_path / "preview.db"))) as client:
        repository = client.app.state.repo
        read_rows = repository.rows
        reads = 0

        def counted_rows():
            nonlocal reads
            reads += 1
            return read_rows()

        monkeypatch.setattr(repository, "rows", counted_rows)
        assert client.get("/api/dataset/scan-preview").json()["scanned"] == 3000
        assert client.get("/api/dataset/scan-preview/hits?rule=R4&page=2").status_code == 200
        assert client.get("/api/dataset/scan-preview").json()["scanned"] == 3000
        assert reads == 1
        client.post("/api/dataset/reset", json={"size": 1000, "seed": 7})
        assert client.get("/api/dataset/scan-preview").json()["scanned"] == 1000
        assert reads == 2


def test_cancelled_reset_keeps_run_exclusion_until_worker_finishes(tmp_path, monkeypatch):
    entered, release, finished = Event(), Event(), Event()

    async def scenario():
        app = main.create_app(str(tmp_path / "preview.db"), time_scale=0.02)
        async with app.router.lifespan_context(app):
            endpoints = {
                route.name: route.endpoint for route in app.routes if hasattr(route, "endpoint")
            }
            reset = app.state.repo.reset

            def held_reset(size, seed):
                entered.set()
                try:
                    assert release.wait(10), "test did not release reset worker"
                    return reset(size, seed)
                finally:
                    finished.set()

            monkeypatch.setattr(app.state.repo, "reset", held_reset)
            resetting = asyncio.create_task(
                endpoints["reset"](DatasetRequest(size=1000, seed=7))
            )
            starting = None
            try:
                assert await asyncio.to_thread(entered.wait, 10)
                starting = asyncio.create_task(endpoints["start_run"](EvaluateRequest()))
                # Scheduling barriers, not elapsed-time races: start must wait on the held lock.
                await asyncio.sleep(0)
                for _ in range(3):
                    resetting.cancel()
                    await asyncio.sleep(0)
                    await asyncio.sleep(0)
                    assert not starting.done(), "run accepted before reset worker completed"
                    assert app.state.manager.lock.locked()
                    assert not resetting.done()
                assert (await endpoints["health"]())["status"] == "ok"
            finally:
                release.set()
                assert await asyncio.to_thread(finished.wait, 10)
                await asyncio.gather(resetting, return_exceptions=True)
                if starting is not None:
                    await asyncio.gather(starting, return_exceptions=True)
            assert resetting.cancelled()
            run = app.state.repo.get_run(starting.result()["run_id"])
            assert run["dataset"]["size"] == 1000

    asyncio.run(scenario())


def test_shutdown_drains_cancelled_reset_before_closing_repository(tmp_path, monkeypatch):
    entered, release, finished = Event(), Event(), Event()
    outcomes = []

    async def scenario():
        app = main.create_app(str(tmp_path / "preview.db"))
        lifespan = app.router.lifespan_context(app)
        await lifespan.__aenter__()
        reset = app.state.repo.reset

        def held_reset(size, seed):
            entered.set()
            try:
                assert release.wait(10), "test did not release reset worker"
                result = reset(size, seed)
                outcomes.append(result["size"])
                return result
            finally:
                finished.set()

        monkeypatch.setattr(app.state.repo, "reset", held_reset)
        endpoint = next(route.endpoint for route in app.routes if route.name == "reset")
        resetting = asyncio.create_task(endpoint(DatasetRequest(size=1000, seed=7)))
        shutdown = None
        try:
            assert await asyncio.to_thread(entered.wait, 10)
            resetting.cancel()
            await asyncio.sleep(0)
            # Match server shutdown: start lifespan exit without waiting for cancelled requests.
            shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            assert not shutdown.done(), "repository closed while reset worker was still running"
        finally:
            release.set()
            assert await asyncio.to_thread(finished.wait, 10)
            await asyncio.gather(resetting, return_exceptions=True)
            if shutdown is None:
                await lifespan.__aexit__(None, None, None)
            else:
                await shutdown
        assert outcomes == [1000]
        assert resetting.cancelled()

    asyncio.run(scenario())


def test_shutdown_drains_snapshot_capture_after_preview_caller_cancels(tmp_path, monkeypatch):
    entered, release, finished = Event(), Event(), Event()
    outcomes = []

    async def scenario():
        app = main.create_app(str(tmp_path / "preview.db"))
        lifespan = app.router.lifespan_context(app)
        await lifespan.__aenter__()
        capture = app.state.repo.dataset_snapshot

        def held_capture(*args):
            entered.set()
            try:
                assert release.wait(10), "test did not release snapshot worker"
                snapshot = capture(*args)
                outcomes.append(snapshot.size)
                return snapshot
            finally:
                finished.set()

        monkeypatch.setattr(app.state.repo, "dataset_snapshot", held_capture)
        preview = asyncio.create_task(app.state.preview.get())
        shutdown = None
        try:
            assert await asyncio.to_thread(entered.wait, 10)
            preview.cancel()
            with pytest.raises(asyncio.CancelledError):
                await preview
            shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            assert not shutdown.done(), "repository closed while snapshot worker was still running"
        finally:
            release.set()
            assert await asyncio.to_thread(finished.wait, 10)
            await asyncio.gather(preview, return_exceptions=True)
            if shutdown is None:
                await lifespan.__aexit__(None, None, None)
            else:
                await shutdown
        assert outcomes == [3000]
        with pytest.raises(RuntimeError, match="closed"):
            await app.state.preview.get()

    asyncio.run(scenario())
