import asyncio
import json
import sqlite3
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app


def finish(client, run_id, workspace):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        state = client.get(f"/api/runs/{run_id}?workspace={workspace}").json()
        if state["status"] != "RUNNING":
            return state
        time.sleep(0.005)
    pytest.fail("workspace run did not finish")


@pytest.mark.parametrize("path", [":memory:", "file"])
def test_each_workspace_accepts_one_overlapping_run(tmp_path, path):
    db_path = ":memory:" if path == ":memory:" else str(tmp_path / "demo.db")
    with TestClient(create_app(db_path, time_scale=10)) as client:
        ids = []
        for workspace in (1, 2, 3):
            response = client.post(f"/api/runs?workspace={workspace}", json={})
            assert response.status_code == 202
            ids.append(response.json()["run_id"])
        for workspace, run_id in enumerate(ids, 1):
            assert client.get(f"/api/runs/{run_id}?workspace={workspace}").json()["status"] == "RUNNING"
            assert client.post(f"/api/runs?workspace={workspace}", json={}).status_code == 409
            assert client.post(
                f"/api/dataset/reset?workspace={workspace}", json={"size": 100}
            ).status_code == 409
            assert [r["id"] for r in client.get(f"/api/runs?workspace={workspace}").json()["items"]] == [run_id]


def test_busy_workspace_does_not_lock_mutations_in_another(tmp_path):
    with TestClient(create_app(str(tmp_path / "demo.db"), time_scale=10)) as client:
        assert client.post("/api/runs", json={}).status_code == 202
        assert client.post("/api/dataset/reset?workspace=2", json={"size": 100, "seed": 7}).status_code == 200
        tasks = client.get("/api/tasks?workspace=2").json()["tasks"]
        tasks[0]["name"] = "Only workspace two"
        assert client.put("/api/tasks?workspace=2", json={"tasks": tasks}).status_code == 200
        assert client.get("/api/tasks").json()["tasks"][0]["name"] != "Only workspace two"
        assert client.get("/api/dataset/summary").json()["size"] == 3000
        assert client.get("/api/dataset/summary?workspace=3").json()["size"] == 3000
        assert client.get("/api/dataset/scan-preview?workspace=2").json()["scanned"] == 100
        assert client.get("/api/dataset/scan-preview?workspace=3").json()["scanned"] == 3000


@pytest.mark.parametrize("query", [
    "workspace=0", "workspace=4", "workspace=1%2F2", "workspace=", "workspace=01",
    "workspace=-1", "workspace=2.0", "workspace=1&workspace=1", "workspace=2&workspace=3",
])
def test_invalid_workspace_is_rejected_before_any_api_mutation(tmp_path, query):
    with TestClient(create_app(str(tmp_path / "demo.db"))) as client:
        response = client.post(f"/api/dataset/reset?{query}", json={"size": 100})
        assert response.status_code == 422
        assert response.headers["content-type"].startswith("application/problem+json")
        assert client.get("/api/dataset/summary").json()["size"] == 3000
        assert client.get(f"/api/health?{query}").status_code == 422


def test_history_reports_exports_and_sse_stay_in_the_selected_workspace_after_restart(tmp_path):
    db_path = str(tmp_path / "demo.db")
    with TestClient(create_app(db_path, time_scale=0.005)) as client:
        assert client.post("/api/dataset/reset?workspace=2", json={"size": 100, "seed": 7}).status_code == 200
        tasks = client.get("/api/tasks?workspace=3").json()["tasks"]
        tasks[0]["name"] = "Persistent third workspace"
        assert client.put("/api/tasks?workspace=3", json={"tasks": tasks}).status_code == 200
        run_id = client.post("/api/runs?workspace=2", json={}).json()["run_id"]
        state = finish(client, run_id, 2)
        assert state["status"] == "SUCCEEDED"
        report = client.get(f"/api/runs/{run_id}/risk-report?workspace=2").json()
        assert report["scanned"] == 100
        exported = client.get(f"/api/runs/{run_id}/risk-export?workspace=2").json()
        assert exported["run_id"] == run_id
        assert exported["exported_count"] == report["hit_transactions"]
        stream = client.get(f"/api/runs/{run_id}/events?workspace=2").text
        snapshots = [json.loads(line[6:]) for line in stream.splitlines() if line.startswith("data: ")]
        assert snapshots and all(snapshot["id"] == run_id for snapshot in snapshots)
        assert "event: run.completed" in stream
        resumed = client.get(
            f"/api/runs/{run_id}/events?workspace=2", headers={"Last-Event-ID": str(state["seq"] - 1)}
        ).text
        assert "event: run.completed" in resumed and "event: snapshot" not in resumed
        for workspace in (1, 3):
            assert client.get(f"/api/runs?workspace={workspace}").json() == {"items": []}
            for suffix in ("", "/risk-report", "/risk-hits", "/risk-export", "/events"):
                assert client.get(f"/api/runs/{run_id}{suffix}?workspace={workspace}").status_code == 404

    with TestClient(create_app(db_path)) as restored:
        assert restored.get("/api/dataset/summary").json()["size"] == 3000
        assert restored.get("/api/dataset/summary?workspace=2").json()["size"] == 100
        assert restored.get("/api/tasks?workspace=3").json()["tasks"][0]["name"] == "Persistent third workspace"
        assert restored.get(f"/api/runs/{run_id}/risk-export?workspace=2").json() == exported
        assert restored.get("/api/runs").json() == {"items": []}


def test_partial_startup_failure_closes_already_opened_repositories(tmp_path, monkeypatch):
    import app.main as main

    original = main.Repository.recover
    opened = []

    def failing_recover(repository):
        opened.append(repository)
        if len(opened) == 2:
            raise OSError("workspace startup failure")
        original(repository)

    monkeypatch.setattr(main.Repository, "recover", failing_recover)
    with pytest.raises(OSError, match="workspace startup failure"), TestClient(create_app(str(tmp_path / "demo.db"))):
        pass
    for repository in opened:
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            repository.summary()


def test_live_sse_keeps_workspace_context_until_run_completion(tmp_path):
    async def scenario():
        app = create_app(str(tmp_path / "demo.db"), time_scale=0.01)
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
                run_id = (await client.post("/api/runs?workspace=3", json={})).json()["run_id"]
                streaming = asyncio.create_task(client.get(f"/api/runs/{run_id}/events?workspace=3"))
                try:
                    assert (await client.get("/api/runs")).json() == {"items": []}
                    response = await streaming
                finally:
                    if not streaming.done():
                        streaming.cancel()
                    await asyncio.gather(streaming, return_exceptions=True)
                assert response.status_code == 200
                assert "event: task.updated" in response.text
                assert "event: run.completed" in response.text
                assert all(
                    json.loads(line[6:])["id"] == run_id
                    for line in response.text.splitlines() if line.startswith("data: ")
                )

    asyncio.run(scenario())


@pytest.mark.parametrize("workspace", [2, 3])
@pytest.mark.parametrize("operation", ["reset", "preview", "export"])
def test_shutdown_drains_cancelled_workers_in_every_workspace(tmp_path, monkeypatch, workspace, operation):
    async def scenario():
        app = create_app(str(tmp_path / "demo.db"), time_scale=0.005)
        lifespan = app.router.lifespan_context(app)
        await lifespan.__aenter__()
        repository = app.state.workspaces[workspace].repo
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()
        completed = []
        shutdown = None
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
            if operation == "export":
                run_id = (await client.post(f"/api/runs?workspace={workspace}", json={})).json()["run_id"]
                for _ in range(1000):
                    state = (await client.get(f"/api/runs/{run_id}?workspace={workspace}")).json()
                    if state["status"] != "RUNNING":
                        break
                    await asyncio.sleep(0.005)
                assert state["status"] == "SUCCEEDED"
                method = "all_hits"
                route = f"/api/runs/{run_id}/risk-export?workspace={workspace}"
            elif operation == "preview":
                method = "dataset_snapshot"
                route = f"/api/dataset/scan-preview?workspace={workspace}"
            else:
                method = "reset"
                route = f"/api/dataset/reset?workspace={workspace}"
            original = getattr(repository, method)

            def held_worker(*args):
                loop.call_soon_threadsafe(entered.set)
                if not release.wait(5):
                    raise TimeoutError("workspace worker barrier was not released")
                result = original(*args)
                completed.append(result)
                return result

            monkeypatch.setattr(repository, method, held_worker)
            request = asyncio.create_task(
                client.post(route, json={"size": 100}) if operation == "reset" else client.get(route)
            )
            try:
                await asyncio.wait_for(entered.wait(), 2)
                request.cancel()
                if operation != "reset":
                    with pytest.raises(asyncio.CancelledError):
                        await request
                shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
                done, _ = await asyncio.wait({shutdown}, timeout=0.05)
                assert not done, "a workspace database closed before its worker was drained"
            finally:
                release.set()
                await asyncio.gather(request, return_exceptions=True)
                if shutdown is None:
                    await lifespan.__aexit__(None, None, None)
                else:
                    await asyncio.wait_for(shutdown, 2)
            assert len(completed) == 1
            if operation == "reset":
                assert completed[0]["size"] == 100
            for space in app.state.workspaces.values():
                with pytest.raises(sqlite3.ProgrammingError, match="closed"):
                    space.repo.summary()

    asyncio.run(scenario())
