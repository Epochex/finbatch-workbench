from collections import Counter
from copy import deepcopy

from fastapi.testclient import TestClient
from hypothesis import given, settings
from hypothesis import strategies as st

from app.data.repository import Repository
from app.domain.dag import Dag
from app.domain.models import TaskSpec
from app.domain.planner import evaluate
from app.main import create_app


@st.composite
def small_dags(draw):
    size = draw(st.integers(1, 7))
    tasks = []
    for i in range(size):
        deps = draw(st.sets(st.integers(0, i - 1))) if i else set()
        tasks.append(TaskSpec(str(i), str(i), draw(st.integers(1, 100)), tuple(str(j) for j in sorted(deps))))
    return tasks


@given(small_dags())
@settings(max_examples=100, deadline=None)
def test_exact_width_matches_enumerated_antichains(tasks):
    graph = Dag(tasks)
    ids = list(graph.nodes)
    best = 0
    for mask in range(1 << len(ids)):
        group = [id for i, id in enumerate(ids) if mask & (1 << i)]
        if all(
            b not in graph.descendants(a) and a not in graph.descendants(b)
            for a in group
            for b in group
            if a != b
        ):
            best = max(best, len(group))
    assert graph.width() == best
    cp = {}
    for task in tasks:
        cp[task.id] = task.duration_ms + max((cp[p] for p in task.deps), default=0)
    plan = evaluate(tasks, max_workers=6)
    assert plan["dependency_ms"] == max(cp.values())
    if graph.width() <= 6:
        assert plan["parallel_ms"] == max(cp.values())


def test_shutdown_and_restart_recover_orphan_state(tmp_path):
    path = str(tmp_path / "recover.db")
    with TestClient(create_app(path, time_scale=1)) as client:
        id = client.post("/api/runs", json={}).json()["run_id"]
    with TestClient(create_app(path, time_scale=0.01)) as client:
        state = client.get("/api/runs/" + id).json()
        assert state["status"] == "FAILED"
        assert all(t["status"] not in {"PENDING", "RUNNING"} for t in state["tasks"])
        repo = client.app.state.repo
        state = deepcopy(state)
        state.update(id="orphan", status="RUNNING", seq=0, actual_ms=100)
        state["tasks"][0].update(status="RUNNING", actual_start_ms=0, actual_end_ms=None)
        for task in state["tasks"][1:]:
            task.update(status="PENDING", error=None)
        repo.publish(state, "snapshot")
    with TestClient(create_app(path, time_scale=0.01)) as client:
        state = client.get("/api/runs/orphan").json()
        assert state["status"] == "FAILED"
        assert state["tasks"][0]["status"] == "FAILED"
        assert all(t["status"] == "SKIPPED" for t in state["tasks"][1:])


def test_repository_seed_and_results_are_deterministic(tmp_path):
    repo = Repository(str(tmp_path / "seed.db"))
    original = repo.rows()
    repo.reset(3000, 42)
    assert repo.rows() == original
    assert set(r["txn_type"] for r in original) == {"BUY", "SELL", "TRANSFER"}
    assert all(isinstance(r["amount_cents"], int) and r["amount_cents"] > 0 for r in original)
    repo.close()


def test_live_event_states_never_exceed_worker_limit(tmp_path):
    import time

    with TestClient(create_app(str(tmp_path / "workers.db"), time_scale=0.015)) as client:
        id = client.post("/api/runs", json={"max_workers": 1}).json()["run_id"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if client.get("/api/runs/" + id).json()["status"] != "RUNNING":
                break
            time.sleep(0.002)
        events = client.app.state.repo.events(id, 0)
        for event in events:
            states = Counter(t["status"] for t in event["data"]["tasks"])
            assert states["RUNNING"] <= 1
        assert events[-1]["type"] == "run.completed"
        assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
