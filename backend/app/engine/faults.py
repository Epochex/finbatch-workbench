import asyncio
from collections.abc import Awaitable, Callable
from typing import TypeVar

T = TypeVar("T")


class SimulatedFailure(Exception):
    pass


async def with_injected_failure(handler: Callable[[], Awaitable[T]], enabled: bool, duration: float) -> T:
    if enabled:
        await asyncio.sleep(duration / 2)
        raise SimulatedFailure("注入故障：任务在 50% 进度处中断")
    return await handler()
