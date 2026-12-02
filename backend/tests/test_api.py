import time

import pytest
from fastapi.testclient import TestClient

from app.domain.dag import Dag
from app.domain.models import default_tasks
from app.main import create_app


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(db_path=str(tmp_path / "test.db"), time_scale=0.02)) as test_client:
        yield test_client


def finish(client, run_id):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        state = client.get(f"/api/runs/{run_id}").json()
        if state["status"] != "RUNNING":
            return state
        time.sleep(0.005)
    pytest.fail("execution did not reach terminal state")


def test_evaluate_and_cycle(client):
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/dataset/summary").json()["size"] == 3000
    assert client.post("/api/schedule/evaluate", json={"max_workers": 2}).json()["parallel_ms"] == 3900
    tasks = client.get("/api/tasks").json()["tasks"]
    tasks[0]["deps"] = ["T6"]
    response = client.post("/api/schedule/evaluate", json={"tasks": tasks})
    assert response.status_code == 422
    cycle = response.json()["cycle"]
    assert cycle[0] == cycle[-1]
    assert {"T1", "T6"} <= set(cycle)
    assert response.headers["content-type"].startswith("application/problem+json")


@pytest.mark.parametrize("failure", [None, "T1", "T2", "T3", "T4", "T5", "T6"])
def test_real_execution_all_failure_closures(client, failure):
    response = client.post("/api/runs", json={"max_workers": 2, "fail_task_id": failure})
    assert response.status_code == 202
    state = finish(client, response.json()["run_id"])
    tasks = {task["id"]: task for task in state["tasks"]}
    skipped = set() if failure is None else Dag(default_tasks()).descendants(failure)
    assert {id for id, t in tasks.items() if t["status"] == "SKIPPED"} == skipped, tasks
    assert {id for id, t in tasks.items() if t["status"] == "FAILED"} == ({failure} if failure else set())
    assert {id for id, t in tasks.items() if t["status"] == "SUCCESS"} == set(tasks) - skipped - (
        {failure} if failure else set()
    )
    assert state["status"] == ("FAILED" if failure else "SUCCEEDED")
    hits = client.get(f"/api/runs/{state['id']}/risk-hits").json()
    if tasks["T4"]["status"] == "SUCCESS":
        assert hits["total"] > 0
        report = client.get(f"/api/runs/{state['id']}/risk-report").json()
        assert report["scanned"] == 3000
    else:
        assert hits["total"] == 0
    events = client.get(f"/api/runs/{state['id']}/events").text
    assert "event: snapshot" in events
    assert "event: run.completed" in events
    assert "\n\n" in events


def test_single_active_run_and_dataset_lock(client):
    id = client.post("/api/runs", json={"max_workers": 1}).json()["run_id"]
    assert client.post("/api/runs", json={}).status_code == 409
    assert client.post("/api/dataset/reset", json={"size": 5000, "seed": 42}).status_code == 409
    finish(client, id)
    assert client.post("/api/dataset/reset", json={"size": 5000, "seed": 42}).status_code == 200
    assert client.post("/api/schedule/evaluate", json={}).json()["parallel_ms"] == 4100


def test_history_is_stable_after_dataset_reset(client):
    id = client.post("/api/runs", json={}).json()["run_id"]
    original = finish(client, id)
    hits = client.get(f"/api/runs/{id}/risk-hits").json()
    client.post("/api/dataset/reset", json={"size": 1000, "seed": 7})
    assert client.get(f"/api/runs/{id}/risk-hits").json() == hits
    assert client.get(f"/api/runs/{id}").json() == original
    assert client.get("/api/runs").json()["items"][0]["id"] == id


def test_sse_resume_and_invalid_inputs(client):
    id = client.post("/api/runs", json={}).json()["run_id"]
    state = finish(client, id)
    response = client.get(f"/api/runs/{id}/events", headers={"Last-Event-ID": str(state["seq"] - 1)})
    assert "event: run.completed" in response.text
    assert client.post("/api/runs", json={"max_workers": 0}).status_code == 422
    assert client.post("/api/schedule/evaluate", json={"max_workers": 33}).status_code == 422
    assert client.post("/api/dataset/reset", json={"size": -1}).status_code == 422
    assert client.get("/api/runs/absent").status_code == 404
    assert client.get(f"/api/runs/{id}/risk-hits?page=0").status_code == 422


def test_incomplete_or_empty_task_drafts_are_problem_details(client):
    for tasks in [[], client.get("/api/tasks").json()["tasks"][:5]]:
        response = client.post("/api/schedule/evaluate", json={"tasks": tasks})
        assert response.status_code == 422
        assert response.headers["content-type"].startswith("application/problem+json")


def test_failed_parent_skips_join_while_other_parent_still_runs(client):
    id = client.post("/api/runs", json={"fail_task_id": "T2"}).json()["run_id"]
    finish(client, id)
    events = client.app.state.repo.events(id, 0)
    snapshots = [{t["id"]: t for t in e["data"]["tasks"]} for e in events]
    assert any(
        s["T2"]["status"] == "FAILED" and s["T4"]["status"] == "SKIPPED" and s["T3"]["status"] == "RUNNING"
        for s in snapshots
    )


def test_scan_commit_failure_marks_task_failed_and_keeps_independent_branch(client, monkeypatch):
    repository = client.app.state.repo
    publish = repository.publish

    def fail_scan_commit(snapshot, event_type, hits=None):
        if hits is not None:
            raise OSError("scan output commit failed")
        return publish(snapshot, event_type, hits)

    monkeypatch.setattr(repository, "publish", fail_scan_commit)
    id = client.post("/api/runs", json={}).json()["run_id"]
    state = finish(client, id)
    tasks = {t["id"]: t for t in state["tasks"]}
    assert tasks["T4"]["status"] == "FAILED"
    assert tasks["T5"]["status"] == "SUCCESS"
    assert tasks["T6"]["status"] == "SKIPPED"
    assert client.get(f"/api/runs/{id}/risk-hits").json()["total"] == 0


@pytest.mark.parametrize("kind", ["EXCEPTION", "TIMEOUT", "DATA", "OOM"])
def test_fault_types_fail_with_their_message_and_skip_descendants(client, kind):
    body = {"fail_task_id": "T4", "fail_type": kind, "fail_at": 30}
    plan = client.post("/api/schedule/evaluate", json=body).json()
    assert plan["fault"]["type"] == kind
    state = finish(client, client.post("/api/runs", json=body).json()["run_id"])
    tasks = {t["id"]: t for t in state["tasks"]}
    assert tasks["T4"]["status"] == "FAILED"
    assert tasks["T6"]["status"] == "SKIPPED"
    assert tasks["T5"]["status"] == "SUCCESS"
    assert "30%" in tasks["T4"]["error"]
    assert state["fault"]["at"] == 30
    # T4 在 30% 处失败：6 批中已完成 1 批
    assert tasks["T4"]["progress"] == 1


def test_scan_preview_matches_executed_report(client):
    preview = client.get("/api/dataset/scan-preview").json()
    assert preview["preview"] is True and preview["scanned"] == 3000
    page = client.get("/api/dataset/scan-preview/hits?rule=R4&page_size=5").json()
    assert page["total"] == preview["by_rule"]["R4"] and len(page["items"]) <= 5
    state = finish(client, client.post("/api/runs", json={}).json()["run_id"])
    report = client.get(f"/api/runs/{state['id']}/risk-report").json()
    for key in ["hit_transactions", "risk_amount_cents", "by_rule", "by_severity", "by_type", "top_accounts"]:
        assert preview[key] == report[key]


def test_custom_concurrency_beyond_slider(client):
    # 自定义并发超过 6：不报错，工期停在依赖下界
    wide = client.post("/api/schedule/evaluate", json={"max_workers": 12}).json()
    assert wide["parallel_ms"] == client.post("/api/schedule/evaluate", json={"max_workers": 6}).json()["parallel_ms"]
    assert client.post("/api/schedule/evaluate", json={"max_workers": 32}).status_code == 200


def test_amount_breakdown_adds_up(client):
    r = client.get("/api/dataset/scan-preview").json()
    assert sum(r["amount_by_severity"].values()) == r["risk_amount_cents"]
    assert r["largest"][0]["amount_cents"] >= r["largest"][-1]["amount_cents"]
    if r["affected_accounts"] <= 5:
        assert sum(a["amount_cents"] for a in r["accounts_by_amount"]) == r["risk_amount_cents"]
    assert client.post("/api/dataset/reset", json={"size": 50_001}).status_code == 422
