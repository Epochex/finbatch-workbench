import asyncio
import json

from app.browser import BrowserRuntime


def test_browser_transport_uses_real_planner_scanner_and_persistent_history(tmp_path):
    events = []
    path = str(tmp_path / "browser.db")

    async def exercise():
        runtime = BrowserRuntime(path, events.append, time_scale=0.01)

        async def request(route, method="GET", body=None):
            result = json.loads(
                await runtime.request_json(json.dumps({"path": route, "method": method, "body": body}))
            )
            assert "error" not in result, result
            return result["data"]

        plan = await request("/schedule/evaluate", "POST", {"max_workers": 2})
        assert plan["parallel_ms"] == 3900
        assert (await request("/dataset/scan-preview"))["hit_count"] == 13
        run_id = (await request("/runs", "POST", {"max_workers": 2}))["run_id"]
        await runtime.manager.active
        assert (await request(f"/runs/{run_id}"))["status"] == "SUCCEEDED"
        report = await request(f"/runs/{run_id}/risk-report")
        assert report["scanned"] == 3000 and report["risk_amount_cents"] == 83883100
        await request("/dataset/reset", "POST", {"size": 5000, "seed": 42})
        assert (await request("/schedule/evaluate", "POST", {}))["parallel_ms"] == 4100
        assert await request(f"/runs/{run_id}/risk-report") == report
        config = await request("/tasks")
        config["tasks"][0]["deps"] = ["T6"]
        error = json.loads(
            await runtime.request_json(
                json.dumps({"path": "/schedule/evaluate", "method": "POST", "body": config})
            )
        )
        assert error["error"]["cycle"][0] == error["error"]["cycle"][-1]
        runtime.repository.close()
        restored = BrowserRuntime(path, lambda _: None)
        assert restored.repository.get_run(run_id)["status"] == "SUCCEEDED"
        assert restored.repository.summary()["size"] == 5000
        restored.repository.close()

    asyncio.run(exercise())
    snapshots = [json.loads(event) for event in events]
    assert snapshots[-1]["status"] == "SUCCEEDED"
    assert [s["seq"] for s in snapshots] == list(range(1, len(snapshots) + 1))


def test_browser_fault_closure_and_exclusive_run(tmp_path):
    async def exercise():
        runtime = BrowserRuntime(str(tmp_path / "fault.db"), lambda _: None, time_scale=0.01)

        async def call(body):
            return json.loads(
                await runtime.request_json(json.dumps({"path": "/runs", "method": "POST", "body": body}))
            )

        first = await call({"fail_task_id": "T2", "fail_type": "DATA", "fail_at": 40})
        second = await call({})
        assert second["error"]["status"] == 409
        await runtime.manager.active
        state = runtime.repository.get_run(first["data"]["run_id"])
        assert {t["id"] for t in state["tasks"] if t["status"] == "SKIPPED"} == {"T4", "T6"}
        assert next(t for t in state["tasks"] if t["id"] == "T5")["status"] == "SUCCESS"
        assert runtime.repository.all_hits(state["id"]) == []
        runtime.repository.close()

    asyncio.run(exercise())
