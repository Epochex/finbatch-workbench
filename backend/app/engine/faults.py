import asyncio
from collections.abc import Awaitable, Callable
from typing import TypeVar

from ..domain.faults import Fault

T = TypeVar("T")


class SimulatedFailure(Exception):
    pass


async def with_injected_failure(
    handler: Callable[[], Awaitable[T]],
    fault: Fault | None,
    duration: float,
    estimate_ms: int,
    progress: Callable[[float], Awaitable[None]] | None = None,
) -> T:
    """无故障时直接执行；有故障时运行到指定进度后按类型失败。

    TIMEOUT 在到达进度后挂起，由执行器的超时上限终止，模拟“卡死”。
    progress 回调接收 0–1 的进度，用于分批任务（T4）上报批次。"""
    if fault is None:
        return await handler()
    reach = fault.at / 100
    if progress is not None:
        await progress(reach)
    else:
        await asyncio.sleep(duration * reach)
    if fault.type == "TIMEOUT":
        await asyncio.Event().wait()
    raise SimulatedFailure(fault.message(estimate_ms))
