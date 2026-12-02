"""故障注入的纯领域定义：类型、触发进度，以及它对排程与执行的时间影响。

预演（planner）与执行器（engine）共用这里的口径，保证预计终止时刻与实际一致。
"""

from dataclasses import dataclass
from typing import Any

FAULT_TYPES: dict[str, str] = {
    "EXCEPTION": "程序异常",
    "TIMEOUT": "执行超时",
    "DATA": "数据校验失败",
    "OOM": "内存溢出",
}


def timeout_ms(estimate_ms: int) -> int:
    """任务超时上限：预估的 3 倍再加 1.5 秒缓冲。"""
    return estimate_ms * 3 + 1500


@dataclass(frozen=True)
class Fault:
    task_id: str
    type: str = "EXCEPTION"
    at: int = 50  # 触发时的进度百分比，0–99

    def __post_init__(self) -> None:
        if self.type not in FAULT_TYPES:
            raise ValueError(f"未知故障类型：{self.type}")
        if not 0 <= self.at <= 99:
            raise ValueError("故障触发进度须在 0 至 99 之间")

    def elapsed_ms(self, estimate_ms: int) -> int:
        """故障节点从开工到被判定失败所占用的时间。"""
        if self.type == "TIMEOUT":
            return timeout_ms(estimate_ms)
        return max(1, estimate_ms * self.at // 100)

    def message(self, estimate_ms: int) -> str:
        at = self.at
        return {
            "EXCEPTION": f"程序异常：任务在 {at}% 进度抛出未处理异常",
            "TIMEOUT": f"执行超时：任务在 {at}% 进度停止响应，超过 {timeout_ms(estimate_ms)} ms 上限后被终止",
            "DATA": f"数据校验失败：{at}% 进度处发现不合法记录，任务中止以免写入脏数据",
            "OOM": f"内存溢出：{at}% 进度处内存超出配额，进程被终止",
        }[self.type]

    def describe(self) -> dict[str, Any]:
        return {"task_id": self.task_id, "type": self.type, "label": FAULT_TYPES[self.type], "at": self.at}
