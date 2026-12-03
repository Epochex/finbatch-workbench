import json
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
