var k={"app/__init__.py":`
__version__ = "1.8.0"
`,"app/browser.py":`"""Browser transport for the existing Python domain, executor and SQLite store."""

import json
from collections.abc import Callable
from dataclasses import asdict
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .data.repository import Repository
from .domain.dag import GraphError
from .domain.exports import risk_export, validate_export_filters
from .domain.faults import Fault
from .domain.models import TaskSpec, default_tasks
from .domain.planner import evaluate
from .domain.risk_rules import page_hits, scan, summarize
from .engine.executor import RunManager


class BrowserError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def integer(value: Any, name: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise BrowserError(f"{name}须为 {low} 至 {high} 的整数")
    return value


class EventRepository(Repository):
    def __init__(self, path: str, emit: Callable[[str], None]):
        super().__init__(path)
        self.emit = emit

    def publish(self, snapshot, type, hits=None):
        result = super().publish(snapshot, type, hits)
        self.emit(json.dumps(result, ensure_ascii=False))
        return result


class BrowserRuntime:
    def __init__(self, path: str, emit: Callable[[str], None], time_scale: float = 1):
        self.repository = EventRepository(path, emit)
        self.repository.recover()

        async def scan_direct(rows):
            # This Python VM already runs outside the UI in a dedicated Worker.
            return scan(rows)

        self.manager = RunManager(self.repository, time_scale, scan_runner=scan_direct)
        self.preview: tuple[tuple[int, int], list[dict[str, Any]]] | None = None

    def idle(self):
        if self.manager.busy:
            raise BrowserError("已有运行执行中，请待本次完成", 409)

    def tasks(self, body):
        rows = body.get("tasks")
        if rows is None:
            rows = self.repository.setting("tasks", [asdict(t) for t in default_tasks()])
        if (
            not isinstance(rows, list)
            or len(rows) != 6
            or {r["id"] for r in rows} != {f"T{i}" for i in range(1, 7)}
        ):
            raise BrowserError("配置须包含唯一的 T1 至 T6")
        for row in rows:
            integer(row["duration_ms"], "任务耗时", 1, 60000)
            if row.get("duration_mode", "FIXED") not in {"FIXED", "DYNAMIC"}:
                raise BrowserError("耗时模式无效")
            if row.get("duration_mode") == "DYNAMIC" and row["id"] != "T4":
                raise BrowserError("只有 T4 使用动态预估")
            if len(row.get("deps", [])) != len(set(row.get("deps", []))):
                raise BrowserError("依赖不能重复")
        return [
            TaskSpec(
                r["id"],
                r["name"],
                r["duration_ms"],
                tuple(r.get("deps", [])),
                r.get("duration_mode", "FIXED"),
            )
            for r in rows
        ]

    def preview_hits(self):
        meta = self.repository.summary()
        key = meta["size"], meta["seed"]
        if self.preview is None or self.preview[0] != key:
            self.preview = key, scan(self.repository.rows())
        return self.preview[1]

    async def request_json(self, payload: str) -> str:
        try:
            request = json.loads(payload)
            data = await self.request(
                request["path"], request.get("method", "GET"), request.get("body") or {}
            )
            return json.dumps({"data": data}, ensure_ascii=False)
        except (GraphError, BrowserError, ValueError, KeyError, TypeError) as exc:
            return json.dumps(
                {
                    "error": {
                        "detail": str(exc),
                        "cycle": getattr(exc, "cycle", []),
                        "status": getattr(exc, "status", 422),
                    }
                },
                ensure_ascii=False,
            )

    async def request(self, path: str, method: str, body: dict):
        url = urlsplit(path)
        route, params = url.path, parse_qs(url.query)
        repo = self.repository
        if method == "GET":
            if route == "/health":
                return {"status": "ok", "service": "FinBatch Browser Python"}
            if route == "/tasks":
                return {"tasks": [asdict(t) for t in self.tasks({})]}
            if route == "/dataset/summary":
                return repo.summary()
            if route == "/runs":
                return {"items": repo.list_runs()}
            if route == "/dataset/scan-preview":
                return {
                    "run_id": None,
                    "preview": True,
                    **summarize(self.preview_hits(), repo.summary()["size"]),
                }
            parts = route.strip("/").split("/")
            if len(parts) == 3 and parts[0] == "runs" and parts[2] == "risk-export":
                filters = parse_qs(url.query, keep_blank_values=True)
                rule = filters.get("rule", [None])[-1]
                level = filters.get("level", [None])[-1]
                validate_export_filters(rule, level)
                state = repo.get_run(parts[1])
                if state is None:
                    raise BrowserError("运行不存在", 404)
                if not any(task["id"] == "T4" and task["status"] == "SUCCESS" for task in state["tasks"]):
                    raise BrowserError("T4 尚未成功完成，暂不可导出", 409)
                return risk_export(parts[1], repo.all_hits(parts[1]), rule, level)
            if parts[:2] == ["dataset", "scan-preview"] and parts[-1] == "hits":
                hits = self.preview_hits()
            elif len(parts) >= 2 and parts[0] == "runs":
                state = repo.get_run(parts[1])
                if state is None:
                    raise BrowserError("运行不存在", 404)
                if len(parts) == 2:
                    return state
                if parts[2] == "risk-report":
                    return repo.report(parts[1])
                if parts[2] != "risk-hits":
                    raise BrowserError("接口不存在", 404)
                hits = repo.all_hits(parts[1])
            else:
                raise BrowserError("接口不存在", 404)
            page = integer(int(params.get("page", ["1"])[0]), "页码", 1, 2147483647)
            size = integer(int(params.get("page_size", ["8"])[0]), "每页数量", 1, 100)
            return page_hits(hits, params.get("rule", [None])[0], params.get("level", [None])[0], page, size)
        async with self.manager.lock:
            if method == "POST" and route == "/dataset/reset":
                self.idle()
                return repo.reset(
                    integer(body.get("size", 3000), "数据量", 100, 50000),
                    integer(body.get("seed", 42), "种子", 0, 2147483647),
                )
            if method == "PUT" and route == "/tasks":
                self.idle()
                if "tasks" not in body:
                    raise BrowserError("任务配置不能为空")
                tasks = self.tasks(body)
                evaluate(tasks, rows=repo.summary()["size"])
                repo.set_setting("tasks", [asdict(t) for t in tasks])
                return {"tasks": [asdict(t) for t in tasks]}
            if method != "POST" or route not in {"/schedule/evaluate", "/runs"}:
                raise BrowserError("接口不存在", 404)
            if route == "/runs":
                self.idle()
            tasks = self.tasks(body)
            workers = integer(body.get("max_workers", 2), "最大并发数", 1, 32)
            fault = (
                Fault(
                    body["fail_task_id"],
                    body.get("fail_type", "EXCEPTION"),
                    integer(body.get("fail_at", 50), "故障进度", 0, 99),
                )
                if body.get("fail_task_id")
                else None
            )
            plan = evaluate(tasks, workers, repo.summary()["size"], fault=fault)
            if route == "/schedule/evaluate":
                return plan
            return {"run_id": self.manager.start(tasks, plan, workers, fault)}
`,"app/data/__init__.py":`
`,"app/data/repository.py":`import json
import sqlite3
import threading
from collections import Counter
from collections.abc import Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import MappingProxyType
from typing import Any

from ..domain.risk_rules import summarize
from .seed import generate


def dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


@dataclass(frozen=True)
class DatasetSnapshot:
    revision: int
    size: int
    seed: int
    rows: tuple[Mapping[str, Any], ...]


class Repository:
    def __init__(self, path: str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self._dataset_revision = 0
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,risk_level TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS transactions(txn_id TEXT PRIMARY KEY,account_id TEXT REFERENCES accounts(id),
          txn_type TEXT,amount_cents INTEGER CHECK(amount_cents>0),risk_level TEXT,trade_time TEXT);
        CREATE INDEX IF NOT EXISTS ix_acct_time ON transactions(account_id,trade_time);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,snapshot TEXT NOT NULL,started_at TEXT);
        CREATE TABLE IF NOT EXISTS events(run_id TEXT,seq INTEGER,type TEXT,data TEXT,
          PRIMARY KEY(run_id,seq));
        CREATE TABLE IF NOT EXISTS risk_hits(run_id TEXT,txn_id TEXT,severity TEXT,score INTEGER,
          payload TEXT,PRIMARY KEY(run_id,txn_id));
        """)
        if not self.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]:
            self.reset(3000, 42)

    @contextmanager
    def transaction(self):
        with self.lock, self.conn:
            yield self.conn

    def close(self):
        self.conn.close()

    def reset(self, size: int, seed: int) -> dict[str, Any]:
        accounts, rows = generate(size, seed)
        with self.transaction() as con:
            con.execute("DELETE FROM transactions")
            con.execute("DELETE FROM accounts")
            con.executemany("INSERT INTO accounts VALUES (?,?)", accounts)
            con.executemany(
                "INSERT INTO transactions VALUES (?,?,?,?,?,?)",
                [
                    (
                        r["txn_id"],
                        r["account_id"],
                        r["txn_type"],
                        r["amount_cents"],
                        r["risk_level"],
                        r["trade_time"],
                    )
                    for r in rows
                ],
            )
            con.execute(
                "INSERT OR REPLACE INTO settings VALUES ('dataset',?)", (dump({"seed": seed, "size": size}),)
            )
            self._dataset_revision += 1
        return self.summary()

    def dataset_snapshot(self, known_revision: int | None = None) -> DatasetSnapshot | None:
        """Capture metadata and rows in one critical section; scanning happens after release."""
        with self.lock:
            if known_revision == self._dataset_revision:
                return None
            meta = json.loads(
                self.conn.execute("SELECT value FROM settings WHERE key='dataset'").fetchone()[0]
            )
            rows = tuple(MappingProxyType(row) for row in self.rows())
            return DatasetSnapshot(self._dataset_revision, meta["size"], meta["seed"], rows)

    def summary(self) -> dict[str, Any]:
        with self.lock:
            meta = json.loads(
                self.conn.execute("SELECT value FROM settings WHERE key='dataset'").fetchone()[0]
            )
            types = dict(
                self.conn.execute("SELECT txn_type,count(*) FROM transactions GROUP BY txn_type").fetchall()
            )
            risks = dict(
                self.conn.execute("SELECT risk_level,count(*) FROM accounts GROUP BY risk_level").fetchall()
            )
            total = self.conn.execute("SELECT sum(amount_cents) FROM transactions").fetchone()[0]
        return {
            **meta,
            "account_count": sum(risks.values()),
            "total_amount_cents": total,
            "transactions_by_type": types,
            "accounts_by_risk": risks,
        }

    def rows(self) -> list[dict[str, Any]]:
        with self.lock:
            return [
                dict(r)
                for r in self.conn.execute("SELECT * FROM transactions ORDER BY account_id,trade_time,txn_id")
            ]

    def setting(self, key: str, default: Any = None) -> Any:
        with self.lock:
            row = self.conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def set_setting(self, key: str, value: Any):
        with self.transaction() as con:
            con.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, dump(value)))

    def get_run(self, id: str) -> dict[str, Any] | None:
        with self.lock:
            row = self.conn.execute("SELECT snapshot FROM runs WHERE id=?", (id,)).fetchone()
        return json.loads(row[0]) if row else None

    def list_runs(self) -> list[dict[str, Any]]:
        with self.lock:
            return [
                json.loads(r[0])
                for r in self.conn.execute("SELECT snapshot FROM runs ORDER BY started_at DESC LIMIT 100")
            ]

    def publish(
        self, snapshot: dict[str, Any], type: str, hits: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]:
        # State, durable event, and T4 outputs form one commit.
        with self.transaction() as con:
            old = con.execute(
                "SELECT coalesce(max(seq),0) FROM events WHERE run_id=?", (snapshot["id"],)
            ).fetchone()[0]
            snapshot["seq"] = old + 1
            encoded = dump(snapshot)
            con.execute(
                "INSERT OR REPLACE INTO runs VALUES (?,?,?)",
                (snapshot["id"], encoded, snapshot["started_at"]),
            )
            con.execute("INSERT INTO events VALUES (?,?,?,?)", (snapshot["id"], old + 1, type, encoded))
            if hits is not None:
                con.execute("DELETE FROM risk_hits WHERE run_id=?", (snapshot["id"],))
                con.executemany(
                    "INSERT INTO risk_hits VALUES (?,?,?,?,?)",
                    [(snapshot["id"], r["txn_id"], r["severity"], r["score"], dump(r)) for r in hits],
                )
        return snapshot

    def events(self, id: str, since: int) -> list[dict[str, Any]]:
        with self.lock:
            return [
                {"seq": r[0], "type": r[1], "data": json.loads(r[2])}
                for r in self.conn.execute(
                    "SELECT seq,type,data FROM events WHERE run_id=? AND seq>? ORDER BY seq", (id, since)
                )
            ]

    def all_hits(self, id: str) -> list[dict[str, Any]]:
        with self.lock:
            return [
                json.loads(r[0])
                for r in self.conn.execute(
                    "SELECT payload FROM risk_hits WHERE run_id=? ORDER BY score DESC,txn_id", (id,)
                )
            ]

    def report(self, id: str) -> dict[str, Any]:
        state = self.get_run(id)
        hits = self.all_hits(id)
        t4 = next(t for t in state["tasks"] if t["id"] == "T4")
        scanned = state["dataset"]["size"] if t4["status"] == "SUCCESS" else 0
        return {"run_id": id, **summarize(hits, scanned)}

    def recover(self):
        for snapshot in self.list_runs():
            if snapshot["status"] != "RUNNING":
                continue
            snapshot["status"] = "FAILED"
            snapshot["finished_at"] = datetime.now(UTC).isoformat()
            for task in snapshot["tasks"]:
                if task["status"] == "RUNNING":
                    task.update(status="FAILED", error="服务重启中断", actual_end_ms=snapshot["actual_ms"])
                elif task["status"] == "PENDING":
                    task.update(status="SKIPPED", error="服务重启中断")
            snapshot["summary"] = {s: 0 for s in ["PENDING", "RUNNING", "SUCCESS", "FAILED", "SKIPPED"]}
            snapshot["summary"].update(Counter(t["status"] for t in snapshot["tasks"]))
            self.publish(snapshot, "run.completed")
`,"app/data/seed.py":`from datetime import datetime, timedelta
from random import Random
from typing import Any


def generate(size: int, seed: int) -> tuple[list[tuple[str, str]], list[dict[str, Any]]]:
    rng = Random(seed)
    accounts = [(f"ACC{i:05}", rng.choices(["LOW", "MEDIUM", "HIGH"], [70, 22, 8])[0]) for i in range(300)]
    accounts[0:4] = [("ACC00000", "LOW"), ("ACC00001", "HIGH"), ("ACC00002", "MEDIUM"), ("ACC00003", "LOW")]
    start = datetime.fromisoformat("2026-12-01T09:00:00+08:00")
    rows = []
    for i in range(size):
        acct, risk = rng.choice(accounts)
        amount = max(100, int(rng.lognormvariate(11, 1.4)))
        rows.append(
            {
                "txn_id": f"TX20261201{i + 1:06}",
                "account_id": acct,
                "risk_level": risk,
                "amount_cents": amount,
                "txn_type": rng.choice(["BUY", "SELL", "TRANSFER"]),
                "trade_time": (start + timedelta(seconds=rng.randrange(28800))).isoformat(),
            }
        )
    # Disjoint planted examples retain the requested exact dataset size.
    fixtures = [(0, 0, 50_000_000, 0), (1, 1, 20_000_000, 0)]
    fixtures += [(2 + i, 2, 4_600_000 + i * 100, 3600 + i * 3600) for i in range(3)]
    fixtures += [(5 + i, 3, 10000 + i * 100, 7200 + i * 30) for i in range(8)]
    for index, acct_index, amount, seconds in fixtures:
        acct, risk = accounts[acct_index]
        rows[index].update(
            account_id=acct,
            risk_level=risk,
            amount_cents=amount,
            txn_type="TRANSFER",
            trade_time=(start + timedelta(seconds=seconds)).isoformat(),
        )
    return accounts, rows
`,"app/domain/__init__.py":`
`,"app/domain/dag.py":`from heapq import heapify, heappop, heappush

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
`,"app/domain/exports.py":`"""Deterministic CSV export of immutable batch hits, with integer-cent amounts."""

import csv
import io
from collections.abc import Mapping, Sequence
from typing import Any, Literal, TypedDict
from uuid import NAMESPACE_URL, uuid5


class RiskExport(TypedDict):
    run_id: str
    filename: str
    media_type: Literal["text/csv;charset=utf-8"]
    content: str
    exported_count: int
    amount_cents: int


FIELDS = (
    "txn_id",
    "account_id",
    "txn_type",
    "amount_cents",
    "risk_level",
    "trade_time",
    "rules",
    "score",
    "severity",
)


def validate_export_filters(rule: str | None, level: str | None) -> None:
    if rule is not None and rule not in {"R1", "R2", "R3", "R4"}:
        raise ValueError("规则须为 R1 至 R4")
    if level is not None and level not in {"HIGH", "MEDIUM"}:
        raise ValueError("风险等级须为 HIGH 或 MEDIUM")


def _text(value: str) -> str:
    # Prefix rather than strip: retain every original character for later review.
    stripped = value.lstrip()
    whitespace = value[: len(value) - len(stripped)]
    if stripped.startswith(("=", "+", "-", "@")) or "\\t" in whitespace or "\\r" in whitespace:
        return "'" + value
    return value


def risk_export(
    run_id: str,
    hits: Sequence[Mapping[str, Any]],
    rule: str | None = None,
    level: str | None = None,
) -> RiskExport:
    validate_export_filters(rule, level)
    selected = [
        hit
        for hit in hits
        if (rule is None or rule in hit["rules"]) and (level is None or level == hit["severity"])
    ]
    output = io.StringIO(newline="")
    output.write("\\ufeff")
    writer = csv.writer(output, lineterminator="\\r\\n")
    writer.writerow(FIELDS)
    for hit in selected:
        writer.writerow(
            [
                hit[field]
                if field in {"amount_cents", "score"}
                else _text("|".join(hit["rules"]) if field == "rules" else str(hit[field]))
                for field in FIELDS
            ]
        )
    suffix = "".join(f"-{value}" for value in (rule, level) if value is not None)
    return {
        "run_id": run_id,
        "filename": f"finbatch-{uuid5(NAMESPACE_URL, run_id)}-risk{suffix}.csv",
        "media_type": "text/csv;charset=utf-8",
        "content": output.getvalue(),
        "exported_count": len(selected),
        "amount_cents": sum(int(hit["amount_cents"]) for hit in selected),
    }
`,"app/domain/faults.py":`"""故障注入的纯领域定义：类型、触发进度，以及它对排程与执行的时间影响。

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
`,"app/domain/models.py":`from dataclasses import dataclass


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
`,"app/domain/planner.py":`from heapq import heapify, heappop, heappush
from math import ceil
from typing import Any

from .dag import Dag, GraphError
from .faults import Fault
from .models import TaskSpec

# 槽位上限：滑条覆盖 1–6，界面可自定义输入更大的值
MAX_WORKERS = 32


def evaluate(
    tasks: list[TaskSpec],
    max_workers: int = 2,
    rows: int = 3000,
    fail_task_id: str | None = None,
    fault: Fault | None = None,
) -> dict[str, Any]:
    if fault is None and fail_task_id is not None:
        fault = Fault(fail_task_id)
    fail_task_id = fault.task_id if fault else None
    if isinstance(max_workers, bool) or not 1 <= max_workers <= MAX_WORKERS:
        raise GraphError(f"最大并发数须在 1 至 {MAX_WORKERS} 之间")
    if rows < 1:
        raise GraphError("流水数量须为正数")
    g = Dag(tasks)
    if fail_task_id is not None and fail_task_id not in g.nodes:
        raise GraphError("故障节点不存在")
    dur = {
        n: ceil(rows / 500) * 120 if g.nodes[n].duration_mode == "DYNAMIC" else g.nodes[n].duration_ms
        for n in g.order
    }
    es: dict[str, int] = {}
    ef: dict[str, int] = {}
    pred: dict[str, str | None] = {}
    for n in g.order:
        ps = sorted(g.parents[n], key=lambda p: (-ef[p], p))
        pred[n] = ps[0] if ps else None
        es[n] = ef[ps[0]] if ps else 0
        ef[n] = es[n] + dur[n]
    length = max(ef.values())
    ls: dict[str, int] = {}
    priority: dict[str, int] = {}
    for n in reversed(g.order):
        ls[n] = min((ls[c] for c in g.children[n]), default=length) - dur[n]
        priority[n] = dur[n] + max((priority[c] for c in g.children[n]), default=0)
    critical: list[str] = []
    cursor: str | None = min(ef, key=lambda n: (-ef[n], n))
    while cursor is not None:
        critical.append(cursor)
        cursor = pred[cursor]
    critical.reverse()
    skipped = g.descendants(fail_task_id) if fail_task_id else set()
    degree = {n: len(p) for n, p in g.parents.items()}
    ready = [(-priority[n], n) for n, d in degree.items() if d == 0 and n not in skipped]
    heapify(ready)
    free = list(range(max_workers))
    running: list[tuple[int, str, int]] = []
    slots: dict[str, dict[str, int]] = {}
    blockers: dict[str, tuple[str | None, str]] = {}
    last_worker: dict[int, str] = {}
    now = 0
    while ready or running:
        while ready and free:
            _, n = heappop(ready)
            worker = heappop(free)
            release = max((slots[p]["end_ms"] for p in g.parents[n]), default=0)
            wait = now - release
            blocker: str | None
            if wait:
                blocker = last_worker[worker]
                wait_type = "resource"
            else:
                blocker = min(g.parents[n], key=lambda p: (-slots[p]["end_ms"], p)) if g.parents[n] else None
                wait_type = "dependency"
            blockers[n] = (blocker, wait_type)
            actual_duration = fault.elapsed_ms(dur[n]) if fault and n == fault.task_id else dur[n]
            slots[n] = {
                "start_ms": now,
                "end_ms": now + actual_duration,
                "worker": worker,
                "resource_wait_ms": wait,
            }
            last_worker[worker] = n
            heappush(running, (now + actual_duration, n, worker))
        now = running[0][0]
        finished = []
        while running and running[0][0] == now:
            _, n, worker = heappop(running)
            heappush(free, worker)
            finished.append(n)
        for n in finished:
            for c in sorted(g.children[n]):
                degree[c] -= 1
                if degree[c] == 0 and c not in skipped:
                    heappush(ready, (-priority[c], c))
    chain: list[dict[str, str]] = []
    cursor = min(slots, key=lambda n: (-slots[n]["end_ms"], n))
    while cursor is not None:
        previous, wait_type = blockers[cursor]
        chain.append({"task": cursor, "wait": wait_type})
        cursor = previous
    chain.reverse()
    work = sum(dur.values())
    task_plans = [
        {
            "id": n,
            "name": g.nodes[n].name,
            "deps": sorted(g.parents[n]),
            "duration_ms": dur[n],
            **slots.get(n, {"start_ms": None, "end_ms": None, "worker": None, "resource_wait_ms": 0}),
            "es": es[n],
            "ef": ef[n],
            "ls": ls[n],
            "lf": ls[n] + dur[n],
            "slack_ms": ls[n] - es[n],
            "is_critical": ls[n] == es[n],
            "will_skip": n in skipped,
            "estimate": {
                "method": "formula" if g.nodes[n].duration_mode == "DYNAMIC" else "fixed",
                "rows": rows,
                "duration_ms": dur[n],
            },
        }
        for n in sorted(g.nodes)
    ]
    return {
        "serial_ms": work,
        "parallel_ms": now,
        "dependency_ms": length,
        "lower_bound_ms": max(length, ceil(work / max_workers)),
        "speedup": round(work / now, 4),
        "graph_width": g.width(),
        "critical_path": critical,
        "constrained_chain": chain,
        "fault": fault.describe() if fault else None,
        "impact": {
            "fail_task": fail_task_id,
            "skipped": sorted(skipped),
            "unaffected": sorted(set(g.nodes) - skipped - ({fail_task_id} if fail_task_id else set())),
        },
        "tasks": task_plans,
        "priorities": priority,
    }
`,"app/domain/risk_rules.py":`"""Pure account-history rules; all thresholds are in integer cents."""

from collections import Counter, defaultdict
from datetime import datetime
from typing import Any, TypedDict


class RuleDefinition(TypedDict):
    name: str
    severity: str
    score: int


RULES: dict[str, RuleDefinition] = {
    "R1": {"name": "单笔大额", "severity": "MEDIUM", "score": 50},
    "R2": {"name": "高风险账户大额", "severity": "HIGH", "score": 80},
    "R3": {"name": "疑似拆分转账", "severity": "HIGH", "score": 85},
    "R4": {"name": "十分钟高频", "severity": "MEDIUM", "score": 60},
}


def scan(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    matched: dict[str, set[str]] = {r["txn_id"]: set() for r in rows}
    accounts: dict[str, list[dict[str, Any]]] = defaultdict(list)
    splits: dict[tuple[str, str], list[str]] = defaultdict(list)
    for row in rows:
        id = row["txn_id"]
        amount = row["amount_cents"]
        if amount >= 50_000_000:
            matched[id].add("R1")
        if row["risk_level"] == "HIGH" and amount >= 20_000_000:
            matched[id].add("R2")
        if row["txn_type"] == "TRANSFER" and 4_500_000 <= amount < 5_000_000:
            splits[(row["account_id"], row["trade_time"][:10])].append(id)
        accounts[row["account_id"]].append(row)
    for ids in splits.values():
        if len(ids) >= 3:
            for id in ids:
                matched[id].add("R3")
    for group in accounts.values():
        group.sort(key=lambda r: (r["trade_time"], r["txn_id"]))
        times = [datetime.fromisoformat(r["trade_time"]).timestamp() for r in group]
        coverage = [0] * (len(group) + 1)
        left = 0
        for right, stamp in enumerate(times):
            while stamp - times[left] > 600:
                left += 1
            if right - left + 1 >= 8:
                coverage[left] += 1
                coverage[right + 1] -= 1
        active = 0
        for i, row in enumerate(group):
            active += coverage[i]
            if active:
                matched[row["txn_id"]].add("R4")
    out = []
    for row in sorted(rows, key=lambda r: r["txn_id"]):
        rules = sorted(matched[row["txn_id"]])
        if rules:
            score = max(int(RULES[r]["score"]) for r in rules)
            out.append(
                {
                    **row,
                    "rules": rules,
                    "score": score,
                    "severity": "HIGH" if any(RULES[r]["severity"] == "HIGH" for r in rules) else "MEDIUM",
                }
            )
    return out


def summarize(hits: list[dict[str, Any]], scanned: int) -> dict[str, Any]:
    """命中统计：规则、等级、交易类型分布与高频账户。一笔交易可命中多条规则。"""
    by_rule = Counter(r for hit in hits for r in hit["rules"])
    by_severity = Counter(h["severity"] for h in hits)
    by_type = Counter(h["txn_type"] for h in hits)
    amount_by_severity: Counter[str] = Counter()
    for h in hits:
        amount_by_severity[h["severity"]] += h["amount_cents"]
    largest = sorted(hits, key=lambda h: (-h["amount_cents"], h["txn_id"]))[:3]
    accounts: dict[str, dict[str, Any]] = {}
    for h in hits:
        a = accounts.setdefault(
            h["account_id"],
            {
                "account_id": h["account_id"],
                "risk_level": h["risk_level"],
                "count": 0,
                "amount_cents": 0,
                "rules": set(),
            },
        )
        a["count"] += 1
        a["amount_cents"] += h["amount_cents"]
        a["rules"].update(h["rules"])
    top = sorted(accounts.values(), key=lambda a: (-a["count"], -a["amount_cents"], a["account_id"]))[:5]
    by_amount = sorted(accounts.values(), key=lambda a: (-a["amount_cents"], a["account_id"]))
    return {
        "scanned": scanned,
        "hit_count": len(hits),
        "hit_transactions": len(hits),
        "risk_amount_cents": sum(h["amount_cents"] for h in hits),
        "affected_accounts": len(accounts),
        "by_rule": {r: by_rule[r] for r in RULES},
        "by_severity": {s: by_severity[s] for s in ["HIGH", "MEDIUM"]},
        "amount_by_severity": {s: amount_by_severity[s] for s in ["HIGH", "MEDIUM"]},
        "largest": [
            {k: h[k] for k in ["txn_id", "account_id", "amount_cents", "severity", "rules"]} for h in largest
        ],
        "by_type": {t: by_type[t] for t in ["BUY", "SELL", "TRANSFER"]},
        "top_accounts": [{**a, "rules": sorted(a["rules"])} for a in top],
        "accounts_by_amount": [{**a, "rules": sorted(a["rules"])} for a in by_amount[:5]],
        "rules": [{"rule": r, **v, "count": by_rule[r]} for r, v in RULES.items()],
    }


def page_hits(
    hits: list[dict[str, Any]], rule: str | None, level: str | None, page: int, page_size: int
) -> dict[str, Any]:
    rows = [r for r in hits if (not rule or rule in r["rules"]) and (not level or level == r["severity"])]
    return {
        "items": rows[(page - 1) * page_size : page * page_size],
        "total": len(rows),
        "page": page,
        "page_size": page_size,
    }
`,"app/engine/__init__.py":`
`,"app/engine/executor.py":`import asyncio
import hashlib
import heapq
import math
import random
from collections import Counter
from collections.abc import Awaitable, Callable
from copy import deepcopy
from datetime import UTC, datetime
from time import perf_counter
from typing import Any
from uuid import uuid4

from ..domain.dag import Dag
from ..domain.faults import Fault, timeout_ms
from ..domain.models import TaskSpec, transition
from .faults import SimulatedFailure, with_injected_failure
from .ports import RunRepository
from .scanner import scan


class RunManager:
    def __init__(
        self,
        repository: RunRepository,
        time_scale: float,
        scan_runner: Callable[[list[dict[str, Any]]], Awaitable[list[dict[str, Any]]]] | None = None,
    ):
        self.repository = repository
        self.time_scale = time_scale
        self.scan_runner = scan_runner
        self.active: asyncio.Task | None = None
        self.lock = asyncio.Lock()
        self.faults: dict[str, Fault | None] = {}

    @property
    def busy(self) -> bool:
        return self.active is not None and not self.active.done()

    def start(
        self, specs: list[TaskSpec], plan: dict[str, Any], workers: int, fault: Fault | str | None
    ) -> str:
        if isinstance(fault, str):
            fault = Fault(fault)
        failure = fault.task_id if fault else None
        id = uuid4().hex[:12]
        self.faults[id] = fault
        state = {
            "id": id,
            "status": "RUNNING",
            "max_workers": workers,
            "fail_task_id": failure,
            "fault": fault.describe() if fault else None,
            "started_at": datetime.now(UTC).isoformat(),
            "finished_at": None,
            "actual_ms": 0,
            "plan": plan,
            "config_snapshot": [
                {
                    "id": s.id,
                    "name": s.name,
                    "duration_ms": s.duration_ms,
                    "deps": list(s.deps),
                    "duration_mode": s.duration_mode,
                }
                for s in specs
            ],
            "dataset": self.repository.summary(),
            "seq": 0,
            "summary": {"PENDING": len(specs), "RUNNING": 0, "SUCCESS": 0, "FAILED": 0, "SKIPPED": 0},
            "tasks": [
                {
                    "id": s.id,
                    "name": s.name,
                    "status": "PENDING",
                    "actual_start_ms": None,
                    "actual_end_ms": None,
                    "error": None,
                    "result": None,
                    "progress": 0,
                    "total_batches": math.ceil(plan["tasks"][0]["estimate"]["rows"] / 500)
                    if s.id == "T4"
                    else 0,
                    "worker": None,
                }
                for s in specs
            ],
        }
        rows = self.repository.rows()
        self.repository.publish(state, "snapshot")
        self.active = asyncio.create_task(self.execute(state, specs, rows), name=f"run-{id}")
        return id

    async def execute(self, state: dict[str, Any], specs: list[TaskSpec], rows: list[dict[str, Any]]) -> None:
        graph = Dag(specs)
        task_states = {t["id"]: t for t in state["tasks"]}
        estimates = {t["id"]: t["duration_ms"] for t in state["plan"]["tasks"]}
        priorities = state["plan"]["priorities"]
        ready = [(-priorities[n], n) for n in graph.order if not graph.parents[n]]
        heapq.heapify(ready)
        free = list(range(state["max_workers"]))
        running: dict[asyncio.Task, str] = {}
        progress_queue: asyncio.Queue[tuple[str, int]] = asyncio.Queue()
        started = perf_counter()
        progress_waiter: asyncio.Task | None = None
        fault = self.faults.pop(state["id"], None)

        def elapsed() -> int:
            return round((perf_counter() - started) * 1000 / self.time_scale)

        def publish(type: str, hits: list[dict[str, Any]] | None = None):
            state["actual_ms"] = elapsed()
            state["summary"] = {s: 0 for s in ["PENDING", "RUNNING", "SUCCESS", "FAILED", "SKIPPED"]}
            state["summary"].update(Counter(t["status"] for t in task_states.values()))
            self.repository.publish(state, type, hits)

        def change(n: str, status: str, **values: Any):
            t = task_states[n]
            t.update(status=transition(t["status"], status), **values)

        def fail_node(n: str, exc: Exception):
            change(n, "FAILED", actual_end_ms=elapsed(), error=str(exc) or type(exc).__name__)
            for child in sorted(graph.descendants(n)):
                if task_states[child]["status"] == "PENDING":
                    change(child, "SKIPPED", error=f"上游 {n} 失败")
            publish("task.updated")

        async def handler(n: str, duration: float) -> dict[str, Any]:
            if n != "T4":
                await asyncio.sleep(duration)
                return {"message": "任务处理完成"}
            batches = max(1, math.ceil(len(rows) / 500))
            for i in range(batches):
                await asyncio.sleep(duration / batches)
                await progress_queue.put((n, i + 1))
            hits = (
                await asyncio.to_thread(scan, rows)
                if self.scan_runner is None
                else await self.scan_runner(rows)
            )
            return {"scanned": len(rows), "hit_count": len(hits), "hits": hits}

        async def partial(n: str, duration: float, reach: float) -> None:
            """故障节点运行到 reach 进度；T4 同步上报已完成的批次。"""
            if n != "T4":
                await asyncio.sleep(duration * reach)
                return
            batches = max(1, math.ceil(len(rows) / 500))
            done = math.floor(batches * reach)
            for i in range(done):
                await asyncio.sleep(duration / batches)
                await progress_queue.put((n, i + 1))
            await asyncio.sleep(max(0.0, duration * reach - duration * done / batches))

        async def bounded(n: str) -> dict[str, Any]:
            seed = int.from_bytes(hashlib.sha256((state["id"] + n).encode()).digest()[:8], "big")
            jitter = random.Random(seed).lognormvariate(0, 0.035)
            duration = estimates[n] * jitter * self.time_scale / 1000
            limit = timeout_ms(estimates[n])
            hit = fault if fault and fault.task_id == n else None
            # Simulated work accelerates, but real scan/storage overhead does not.
            # Keep the fixed allowance in wall time; injected fault timing stays scaled.
            fixed_allowance = timeout_ms(0)
            deadline = (
                max(0.1, limit * self.time_scale / 1000)
                if hit is not None
                else ((limit - fixed_allowance) * self.time_scale + fixed_allowance) / 1000
            )
            try:
                async with asyncio.timeout(deadline):
                    return await with_injected_failure(
                        lambda: handler(n, duration),
                        hit,
                        duration,
                        estimates[n],
                        (lambda reach: partial(n, duration, reach)) if hit else None,
                    )
            except TimeoutError:
                if hit is not None:
                    raise SimulatedFailure(hit.message(estimates[n])) from None
                raise TimeoutError(f"执行超时：超过 {limit} ms 上限未完成") from None

        try:
            while ready or running:
                while ready and free:
                    _, n = heapq.heappop(ready)
                    if task_states[n]["status"] != "PENDING":
                        continue
                    worker = heapq.heappop(free)
                    change(n, "RUNNING", actual_start_ms=elapsed(), worker=worker)
                    publish("task.updated")
                    task = asyncio.create_task(bounded(n), name=n)
                    running[task] = n
                if not running:
                    break
                progress_waiter = asyncio.create_task(progress_queue.get())
                done, _ = await asyncio.wait([*running, progress_waiter], return_when=asyncio.FIRST_COMPLETED)
                if progress_waiter in done:
                    n, count = progress_waiter.result()
                    task_states[n]["progress"] = count
                    publish("progress")
                else:
                    progress_waiter.cancel()
                    await asyncio.gather(progress_waiter, return_exceptions=True)
                progress_waiter = None
                for task in sorted((t for t in done if t in running), key=lambda t: running[t]):
                    n = running.pop(task)
                    heapq.heappush(free, task_states[n]["worker"])
                    try:
                        result = task.result()
                    except Exception as exc:
                        fail_node(n, exc)
                    else:
                        hits = result.pop("hits", None)
                        previous = deepcopy(task_states[n])
                        change(n, "SUCCESS", actual_end_ms=elapsed(), result=result)
                        if n == "T4":
                            task_states[n]["progress"] = task_states[n]["total_batches"]
                        try:
                            publish("task.updated", hits)
                        except Exception as exc:
                            # The candidate SUCCESS was never committed. Restore the
                            # pending write before applying the real RUNNING -> FAILED.
                            task_states[n].clear()
                            task_states[n].update(previous)
                            fail_node(n, exc)
                            continue
                        queued = {id for _, id in ready}
                        for child in sorted(graph.children[n]):
                            if (
                                task_states[child]["status"] == "PENDING"
                                and child not in queued
                                and all(task_states[p]["status"] == "SUCCESS" for p in graph.parents[child])
                            ):
                                heapq.heappush(ready, (-priorities[child], child))
        except asyncio.CancelledError:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            for t in task_states.values():
                if t["status"] == "RUNNING":
                    change(t["id"], "FAILED", actual_end_ms=elapsed(), error="服务关闭中断")
                elif t["status"] == "PENDING":
                    change(t["id"], "SKIPPED", error="服务关闭中断")
        except Exception as exc:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            for t in task_states.values():
                if t["status"] == "RUNNING":
                    change(t["id"], "FAILED", actual_end_ms=elapsed(), error=f"执行中断：{exc}")
                elif t["status"] == "PENDING":
                    change(t["id"], "SKIPPED", error="执行器中断")
        finally:
            if progress_waiter:
                progress_waiter.cancel()
                await asyncio.gather(progress_waiter, return_exceptions=True)
            state["status"] = (
                "SUCCEEDED" if all(t["status"] == "SUCCESS" for t in task_states.values()) else "FAILED"
            )
            state["finished_at"] = datetime.now(UTC).isoformat()
            publish("run.completed")

    async def close(self):
        if self.busy:
            self.active.cancel()
            await asyncio.gather(self.active, return_exceptions=True)
`,"app/engine/faults.py":`import asyncio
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
`,"app/engine/ports.py":`from typing import Any, Protocol


class RunRepository(Protocol):
    def summary(self) -> dict[str, Any]: ...
    def rows(self) -> list[dict[str, Any]]: ...
    def publish(
        self, snapshot: dict[str, Any], type: str, hits: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]: ...
`,"app/engine/preview.py":`"""Snapshot-based preview cache, owned by one application's event loop."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..data.repository import DatasetSnapshot, Repository


@dataclass(frozen=True)
class PreviewResult:
    revision: int
    scanned: int
    hits: list[dict[str, Any]]


class PreviewCache:
    def __init__(self, repo: Repository, scan: Callable[[list[dict]], list[dict]]):
        self.repo = repo
        self.scan = scan
        self._cached: PreviewResult | None = None
        self._pending: dict[int, asyncio.Task[PreviewResult]] = {}
        self._captures: set[asyncio.Task[DatasetSnapshot | None]] = set()
        self._closed = False

    async def get(self) -> PreviewResult:
        if self._closed:
            raise RuntimeError("Preview cache is closed")
        cached = self._cached
        capture = asyncio.create_task(
            asyncio.to_thread(self.repo.dataset_snapshot, cached.revision if cached is not None else None)
        )
        self._captures.add(capture)
        capture.add_done_callback(self._capture_done)
        snapshot = await asyncio.shield(capture)
        if self._closed:
            raise RuntimeError("Preview cache is closed")
        if snapshot is None:
            assert cached is not None
            return cached
        if self._cached is not None and self._cached.revision == snapshot.revision:
            return self._cached
        # No await between lookup and publication: callers on this loop share one flight.
        task = self._pending.get(snapshot.revision)
        if task is None:
            task = asyncio.create_task(self._fill(snapshot))
            self._pending[snapshot.revision] = task
            # A disconnected caller must neither cancel shared work nor leave an unobserved error.
            task.add_done_callback(lambda done: None if done.cancelled() else done.exception())
        return await asyncio.shield(task)

    def _capture_done(self, task: asyncio.Task[DatasetSnapshot | None]):
        self._captures.discard(task)
        if not task.cancelled():
            task.exception()

    async def _fill(self, snapshot: DatasetSnapshot) -> PreviewResult:
        try:
            result = await asyncio.to_thread(self._scan, snapshot)
            # Keep only the newest completed revision; an old flight cannot evict newer output.
            if self._cached is None or result.revision > self._cached.revision:
                self._cached = result
            return result
        finally:
            self._pending.pop(snapshot.revision, None)

    def _scan(self, snapshot: DatasetSnapshot) -> PreviewResult:
        hits = self.scan([dict(row) for row in snapshot.rows])
        return PreviewResult(snapshot.revision, snapshot.size, hits)

    async def close(self):
        self._closed = True
        await asyncio.gather(*self._captures, return_exceptions=True)
        await asyncio.gather(*self._pending.values(), return_exceptions=True)
`,"app/engine/scanner.py":`"""Optional C++ scanning adapter; pure Python remains the reference implementation."""

import os
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any

from ..domain.risk_rules import RULES
from ..domain.risk_rules import scan as python_scan


def library_name() -> str:
    if sys.platform == "win32":
        return "finbatch_scanner.dll"
    return "libfinbatch_scanner.dylib" if sys.platform == "darwin" else "libfinbatch_scanner.so"


class NativeScanner:
    def __init__(self, path: Path):
        import ctypes as c

        self.path = path
        self.library = c.CDLL(str(path.resolve()))
        self.library.finbatch_scanner_abi.restype = c.c_uint32
        if self.library.finbatch_scanner_abi() != 2:
            raise RuntimeError("C++ 扫描器 ABI 版本不匹配，请重新构建")
        self.function = self.library.finbatch_scan_rows
        self.function.argtypes = [c.c_char_p, c.c_uint64, c.c_uint32,
                                  c.POINTER(c.c_uint32), c.POINTER(c.c_uint8)]
        self.function.restype = c.c_int64

    def scan(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        import ctypes as c

        size = len(rows)
        if not size:
            return []
        payload = "\\0".join(field for row in rows for field in (
            row["txn_id"], row["account_id"], row["txn_type"], row["risk_level"],
            row["trade_time"], str(row["amount_cents"]))).encode("utf-8")
        indices = (c.c_uint32 * size)()
        masks = (c.c_uint8 * size)()
        count = self.function(payload, len(payload), size, indices, masks)
        if count == -3:
            return python_scan(rows)
        if count < 0 or count > size:
            raise RuntimeError(f"C++ 扫描器执行失败：{count}")
        metadata = _metadata()
        out = []
        for i in range(count):
            rules, score, severity = metadata[masks[i]]
            out.append({**rows[indices[i]], "rules": list(rules), "score": score, "severity": severity})
        return out


@lru_cache(maxsize=1)
def _metadata():
    out = {}
    for mask in range(1, 16):
        rules = tuple(r for i, r in enumerate(("R1", "R2", "R3", "R4")) if mask & (1 << i))
        out[mask] = (rules, max(RULES[r]["score"] for r in rules),
                     "HIGH" if any(RULES[r]["severity"] == "HIGH" for r in rules) else "MEDIUM")
    return out


@lru_cache(maxsize=4)
def _load(path: str) -> NativeScanner:
    return NativeScanner(Path(path))


def scan(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    mode = os.getenv("FINBATCH_SCANNER", "auto")
    if mode not in {"auto", "python", "native"}:
        raise ValueError("FINBATCH_SCANNER 须为 auto、python 或 native")
    if mode == "python" or sys.platform in {"emscripten", "wasi"}:
        return python_scan(rows)
    default = Path(__file__).resolve().parents[2] / "native" / "build" / library_name()
    path = Path(os.getenv("FINBATCH_NATIVE_LIBRARY", str(default))).resolve()
    if not path.is_file():
        if mode == "native":
            raise RuntimeError("C++ 扫描器尚未构建，请运行 python scripts/build_native.py")
        return python_scan(rows)
    return _load(str(path)).scan(rows)
`};function N(n){const e=new URLSearchParams(n).getAll("workspace");if(!e.length)return 1;if(e.length!==1||!/^[123]$/.test(e[0]))throw new Error("演示空间编号须为 1、2 或 3，请选择下方空间进入");return Number(e[0])}function T(n){return n===1?"finbatch-python-v1":`finbatch-python-v1-space-${n}`}const v=new URL("/runtime/pyodide/pyodide.mjs",self.location.href).href,y=N(self.location.search),w=T(y),f="/finbatch.db",m=globalThis,d=new Set,E=n=>d.forEach(e=>e.postMessage(n));let s,u,c,l=Promise.resolve();async function b(){return new Promise((n,e)=>{const t=indexedDB.open(w,1);t.onupgradeneeded=()=>t.result.createObjectStore("database"),t.onsuccess=()=>n(t.result),t.onerror=()=>e(t.error)})}async function R(){return new Promise((n,e)=>{const t=u.transaction("database").objectStore("database").get("sqlite");t.onsuccess=()=>n(t.result),t.onerror=()=>e(t.error)})}function i(){clearTimeout(c);const n=async()=>{const e=s.runPython("runtime.repository.conn.serialize()"),t=e.toJs().slice();e.destroy(),await new Promise((r,p)=>{const a=u.transaction("database","readwrite");a.objectStore("database").put(t.buffer,"sqlite"),a.oncomplete=()=>r(),a.onerror=()=>p(a.error),a.onabort=()=>p(a.error??new Error("浏览器记录保存中断"))})};return l=l.then(n,n),l}async function S(n){const e=JSON.parse(n);e.status!=="RUNNING"?await i().catch(o):(clearTimeout(c),c=setTimeout(()=>{i().catch(o)},250)),E({type:"snapshot",run:e})}function o(n){E({type:"storage-error",error:{detail:"运行记录保存失败："+String(n)}})}async function x(){u=await b();const[n,e]=await Promise.all([import(v),R()]);s=await n.loadPyodide();for(const[t,r]of Object.entries(k))s.FS.mkdirTree("/python/"+t.slice(0,t.lastIndexOf("/"))),s.FS.writeFile("/python/"+t,r);e&&s.FS.writeFile(f,new Uint8Array(e)),s.globals.set("emit_state",t=>{queueMicrotask(()=>{S(t).catch(o)})}),s.runPython(`
import sys
sys.path.insert(0, '/python')
from app.browser import BrowserRuntime
runtime = BrowserRuntime('${f}', emit_state)
  `),await i()}async function A(){return new Promise((n,e)=>{navigator.locks.request(w,{ifAvailable:!0},async t=>{if(!t){e(new Error(`空间 ${y} 已由另一个工作台版本打开，请关闭该空间的旧页面后刷新，或选择其他空间`));return}try{await x(),n(),await new Promise(()=>{})}catch(r){e(r)}}).catch(e)})}const g=A();g.catch(()=>{});let _=Promise.resolve();function I(n,e){if(n.disconnect){d.delete(e),e.close?.();return}_=_.then(async()=>{try{await g,s.globals.set("request_payload",JSON.stringify(n));const t=await s.runPythonAsync("await runtime.request_json(request_payload)"),r=JSON.parse(String(t));!r.error&&n.method!=="GET"&&n.path!=="/schedule/evaluate"&&await i().catch(o),e.postMessage({type:"response",id:n.id,...r})}catch(t){e.postMessage({type:"response",id:n.id,error:{detail:String(t),status:500}})}})}function h(n){d.add(n),n.onmessage=e=>I(e.data,n),n.start?.()}"onconnect"in globalThis?m.onconnect=n=>h(n.ports[0]):h(m);
