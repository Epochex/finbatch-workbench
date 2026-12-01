from dataclasses import dataclass


class IllegalTransition(ValueError):
    pass


ALLOWED = {
    "PENDING": {"RUNNING", "SKIPPED"},
    "RUNNING": {"SUCCESS", "FAILED"},
    "SUCCESS": set(),
    "FAILED": set(),
    "SKIPPED": set(),
}


def transition(old: str, new: str) -> str:
    if new not in ALLOWED.get(old, set()):
        raise IllegalTransition(f"非法状态迁移：{old} → {new}")
    return new


@dataclass(frozen=True)
class TaskSpec:
    id: str
    name: str
    duration_ms: int
    deps: tuple[str, ...] = ()
    duration_mode: str = "FIXED"


def default_tasks() -> list[TaskSpec]:
    return [
        TaskSpec("T1", "行情数据同步", 800),
        TaskSpec("T2", "交易流水清洗", 1200, ("T1",)),
        TaskSpec("T3", "账户持仓核算", 1500, ("T1",)),
        TaskSpec("T4", "风控规则扫描", 720, ("T2", "T3"), "DYNAMIC"),
        TaskSpec("T5", "资金敞口评估", 1000, ("T3",)),
        TaskSpec("T6", "日终风控报表归档", 600, ("T4", "T5")),
    ]
