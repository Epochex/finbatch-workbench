from heapq import heapify, heappop, heappush

from .models import TaskSpec


class GraphError(ValueError):
    def __init__(self, message: str, cycle: list[str] | None = None):
        super().__init__(message)
        self.cycle = cycle or []


class Dag:
    def __init__(self, tasks: list[TaskSpec]):
        self.nodes = {t.id: t for t in tasks}
        if not tasks or len(self.nodes) != len(tasks):
            raise GraphError("任务不能为空，且 ID 必须唯一")
        self.parents = {t.id: set(t.deps) for t in tasks}
        self.children: dict[str, set[str]] = {t.id: set() for t in tasks}
        for t in tasks:
            if not t.id or not t.name.strip() or t.duration_ms <= 0:
                raise GraphError("任务 ID、名称与正整数耗时不能为空")
            for p in t.deps:
                if p not in self.nodes:
                    raise GraphError(f"任务 {t.id} 依赖不存在的节点 {p}")
                self.children[p].add(t.id)
        color: dict[str, int] = {}
        path: list[str] = []

        def visit(n: str) -> None:
            if color.get(n) == 1:
                cycle = path[path.index(n) :] + [n]
                raise GraphError("循环依赖：" + " → ".join(cycle), cycle)
            if color.get(n) == 2:
                return
            color[n] = 1
            path.append(n)
            for c in sorted(self.children[n]):
                visit(c)
            path.pop()
            color[n] = 2

        for n in sorted(self.nodes):
            visit(n)
        degree = {n: len(p) for n, p in self.parents.items()}
        ready = [n for n, d in degree.items() if d == 0]
        heapify(ready)
        self.order: list[str] = []
        while ready:
            n = heappop(ready)
            self.order.append(n)
            for c in sorted(self.children[n]):
                degree[c] -= 1
                if degree[c] == 0:
                    heappush(ready, c)
        self.reachable: dict[str, set[str]] = {}
        for n in reversed(self.order):
            self.reachable[n] = set(self.children[n])
            for c in self.children[n]:
                self.reachable[n].update(self.reachable[c])

    def descendants(self, node: str) -> set[str]:
        return set(self.reachable[node])

    def width(self) -> int:
        # Dilworth: width = |V| - maximum matching of transitive closure.
        match: dict[str, str] = {}

        def augment(n: str, seen: set[str]) -> bool:
            for c in sorted(self.reachable[n]):
                if c in seen:
                    continue
                seen.add(c)
                if c not in match or augment(match[c], seen):
                    match[c] = n
                    return True
            return False

        return len(self.nodes) - sum(augment(n, set()) for n in self.order)
