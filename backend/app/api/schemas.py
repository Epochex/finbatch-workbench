from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..domain.faults import Fault
from ..domain.models import TaskSpec
from ..domain.planner import MAX_WORKERS

# 数据量上限：滑条覆盖 100–5,000，界面可自定义输入更大的值
DATASET_MAX = 50_000


class TaskDTO(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Literal["T1", "T2", "T3", "T4", "T5", "T6"]
    name: str = Field(min_length=1, max_length=60)
    duration_ms: int = Field(ge=1, le=60000, strict=True)
    deps: list[Literal["T1", "T2", "T3", "T4", "T5", "T6"]] = Field(default_factory=list, max_length=6)
    duration_mode: Literal["FIXED", "DYNAMIC"] = "FIXED"

    @model_validator(mode="after")
    def valid_mode(self):
        if self.duration_mode == "DYNAMIC" and self.id != "T4":
            raise ValueError("只有 T4 使用动态预估")
        if not self.name.strip():
            raise ValueError("任务名称不能为空")
        if len(self.deps) != len(set(self.deps)):
            raise ValueError("依赖不能重复")
        return self

    def spec(self) -> TaskSpec:
        return TaskSpec(self.id, self.name, self.duration_ms, tuple(self.deps), self.duration_mode)


class TaskConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tasks: list[TaskDTO] = Field(min_length=6, max_length=6)

    @model_validator(mode="after")
    def complete_ids(self):
        if {t.id for t in self.tasks} != {"T1", "T2", "T3", "T4", "T5", "T6"}:
            raise ValueError("配置须包含唯一的 T1 至 T6")
        return self


class EvaluateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tasks: list[TaskDTO] | None = Field(default=None, min_length=6, max_length=6)
    max_workers: int = Field(default=2, ge=1, le=MAX_WORKERS, strict=True)
    fail_task_id: Literal["T1", "T2", "T3", "T4", "T5", "T6"] | None = None
    fail_type: Literal["EXCEPTION", "TIMEOUT", "DATA", "OOM"] = "EXCEPTION"
    fail_at: int = Field(default=50, ge=0, le=99, strict=True)

    def fault(self) -> Fault | None:
        return Fault(self.fail_task_id, self.fail_type, self.fail_at) if self.fail_task_id else None

    @model_validator(mode="after")
    def complete_ids(self):
        if self.tasks is not None and {t.id for t in self.tasks} != {"T1", "T2", "T3", "T4", "T5", "T6"}:
            raise ValueError("配置须包含唯一的 T1 至 T6")
        return self


class DatasetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    size: int = Field(default=3000, ge=100, le=DATASET_MAX, strict=True)
    seed: int = Field(default=42, ge=0, le=2147483647, strict=True)
