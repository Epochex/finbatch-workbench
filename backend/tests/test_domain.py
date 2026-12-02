import random
from graphlib import CycleError, TopologicalSorter

import pytest

from app.domain.dag import Dag, GraphError
from app.domain.models import IllegalTransition, TaskSpec, default_tasks, transition
from app.domain.planner import evaluate


def test_golden_cpm_and_resource_limit():
    plan = evaluate(default_tasks())
    assert plan["serial_ms"] == 5820
    assert plan["parallel_ms"] == 3900
    assert plan["critical_path"] == ["T1", "T3", "T5", "T6"]
    assert plan["graph_width"] == 2
    by_id = {x["id"]: x for x in plan["tasks"]}
    assert [by_id[x]["es"] for x in ["T1", "T2", "T3", "T4", "T5", "T6"]] == [0, 800, 800, 2300, 2300, 3300]
    assert [by_id[x]["slack_ms"] for x in ["T1", "T2", "T3", "T4", "T5", "T6"]] == [0, 580, 0, 280, 0, 0]
    assert evaluate(default_tasks(), max_workers=1)["parallel_ms"] == 5820
    large = evaluate(default_tasks(), rows=5000)
    assert large["parallel_ms"] == 4100
    assert large["critical_path"] == ["T1", "T3", "T4", "T6"]


def test_cycle_has_complete_closed_path():
    tasks = default_tasks()
    tasks[0] = TaskSpec("T1", "cycle", 800, ("T6",))
    with pytest.raises(GraphError) as e:
        evaluate(tasks)
    cycle = e.value.cycle
    assert cycle[0] == cycle[-1]
    assert {"T1", "T6"} <= set(cycle)
    with pytest.raises(CycleError):
        tuple(TopologicalSorter({t.id: t.deps for t in tasks}).static_order())


@pytest.mark.parametrize("task_id", ["T1", "T2", "T3", "T4", "T5", "T6"])
def test_failure_preview_is_transitive_closure(task_id):
    graph = Dag(default_tasks())
    plan = evaluate(default_tasks(), fail_task_id=task_id)
    assert set(plan["impact"]["skipped"]) == graph.descendants(task_id)
    assert {x["id"] for x in plan["tasks"] if x["will_skip"]} == graph.descendants(task_id)


def test_random_dag_invariants_against_bounds():
    rng = random.Random(20261201)
    for _ in range(150):
        n = rng.randint(1, 12)
        tasks = [
            TaskSpec(
                str(i), str(i), rng.randint(1, 100), tuple(str(j) for j in range(i) if rng.random() < 0.2)
            )
            for i in range(n)
        ]
        work = sum(t.duration_ms for t in tasks)
        unlimited = evaluate(tasks, max_workers=6)
        cp = unlimited["lower_bound_ms"]
        assert evaluate(tasks, max_workers=1)["parallel_ms"] == work
        for m in [2, 3, 6]:
            plan = evaluate(tasks, max_workers=m)
            assert cp <= plan["parallel_ms"] <= work / m + (1 - 1 / m) * cp + 1e-8
            slots = {x["id"]: x for x in plan["tasks"]}
            for task in tasks:
                assert all(slots[task.id]["start_ms"] >= slots[p]["end_ms"] for p in task.deps)
            for t in {x["start_ms"] for x in slots.values()}:
                assert sum(x["start_ms"] <= t < x["end_ms"] for x in slots.values()) <= m


def test_state_machine_rejects_terminal_mutation():
    assert transition("PENDING", "RUNNING") == "RUNNING"
    assert transition("PENDING", "SKIPPED") == "SKIPPED"
    with pytest.raises(IllegalTransition):
        transition("SUCCESS", "RUNNING")


def test_fault_type_and_progress_shape_the_failed_window():
    from app.domain.faults import Fault, timeout_ms

    by_id = lambda plan: {t["id"]: t for t in plan["tasks"]}  # noqa: E731
    early = by_id(evaluate(default_tasks(), fault=Fault("T3", "EXCEPTION", 20)))["T3"]
    assert early["end_ms"] - early["start_ms"] == 300  # 1500 ms × 20%
    hang = evaluate(default_tasks(), fault=Fault("T3", "TIMEOUT", 20))
    t3 = by_id(hang)["T3"]
    assert t3["end_ms"] - t3["start_ms"] == timeout_ms(1500)
    assert hang["fault"] == {"task_id": "T3", "type": "TIMEOUT", "label": "执行超时", "at": 20}
    # 默认口径与旧接口一致：fail_task_id 等价于 50% 程序异常
    assert evaluate(default_tasks(), fail_task_id="T2") == evaluate(default_tasks(), fault=Fault("T2"))
    with pytest.raises(ValueError):
        Fault("T1", "UNKNOWN")
    with pytest.raises(ValueError):
        Fault("T1", at=100)
