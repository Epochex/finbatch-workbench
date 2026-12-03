import asyncio
import csv
import io
import json
import re
import threading

import httpx
import pytest
from fastapi.testclient import TestClient

from app.browser import BrowserRuntime
from app.main import create_app

RUN_ID = "abc123def456"
HEADER = [
    "txn_id",
    "account_id",
    "txn_type",
    "amount_cents",
    "risk_level",
    "trade_time",
    "rules",
    "score",
    "severity",
]


def hit(index=0, **changes):
    return {
        "txn_id": f"TX{index:04}",
        "account_id": "AC1",
        "txn_type": "TRANSFER",
        "amount_cents": 50_000_001,
        "risk_level": "HIGH",
        "trade_time": "2026-12-03T10:00:00+08:00",
        "rules": ["R1", "R2"],
        "score": 80,
        "severity": "HIGH",
        **changes,
    }


async def browser_request(path, route):
    runtime = BrowserRuntime(path, lambda _: None)
    try:
        return json.loads(await runtime.request_json(json.dumps({"path": route})))
    finally:
        await runtime.manager.close()
        runtime.repository.close()


@pytest.fixture
def exported_app(tmp_path):
    path = str(tmp_path / "exports.db")
    with TestClient(create_app(db_path=path, time_scale=0.01)) as client:
        repo = client.app.state.repo
        repo.publish(
            {
                "id": RUN_ID,
                "started_at": "2026-12-03",
                "status": "SUCCEEDED",
                "tasks": [{"id": "T4", "status": "SUCCESS"}],
            },
            "run.completed",
            [hit(i) for i in range(121)] + [hit(999, rules=["R4"], severity="MEDIUM", amount_cents=7)],
        )
        yield client, path


def test_export_all_matches_without_pagination_and_history_survives_reset(exported_app):
    client, _ = exported_app
    url = f"/api/runs/{RUN_ID}/risk-export?rule=R2&level=HIGH"
    response = client.get(url)
    assert response.status_code == 200
    payload = response.json()
    assert payload["run_id"] == RUN_ID
    assert payload["media_type"] == "text/csv;charset=utf-8"
    assert re.fullmatch(r"finbatch-[A-Za-z0-9-]+-risk(?:-[A-Za-z0-9-]+)?\.csv", payload["filename"])
    assert payload["exported_count"] == 121
    assert payload["amount_cents"] == 6_050_000_121
    assert payload["content"].startswith("\ufeff" + ",".join(HEADER) + "\r\n")
    rows = list(csv.DictReader(io.StringIO(payload["content"][1:], newline="")))
    assert len(rows) == 121 and rows[-1]["txn_id"] == "TX0120"
    assert rows[0]["amount_cents"] == "50000001" and rows[0]["rules"] == "R1|R2"
    assert client.get(f"/api/runs/{RUN_ID}/risk-hits?page_size=100").json()["total"] == 122
    assert client.post("/api/dataset/reset", json={"size": 100, "seed": 9}).status_code == 200
    assert client.get(url).json() == payload


def test_serializer_preserves_csv_text_and_neutralizes_spreadsheet_formulas():
    from app.domain.exports import risk_export

    texts = ["=SUM(1,2)", "  +cmd", "-cmd", "@cmd", "\tplain", "\rplain", " \t=cmd", 'quote,"line\r\nnext']
    payload = risk_export("../../unsafe", [hit(i, account_id=value) for i, value in enumerate(texts)])
    rows = list(csv.DictReader(io.StringIO(payload["content"][1:], newline="")))
    assert [row["account_id"] for row in rows] == ["'" + text for text in texts[:-1]] + [texts[-1]]
    assert all(row["amount_cents"] == "50000001" for row in rows)
    assert '"quote,""line\r\nnext"' in payload["content"]
    assert "/" not in payload["filename"] and "\\" not in payload["filename"]


def test_successful_no_matches_returns_header_only(exported_app):
    client, _ = exported_app
    payload = client.get(f"/api/runs/{RUN_ID}/risk-export?rule=R3").json()
    assert payload["exported_count"] == 0 and payload["amount_cents"] == 0
    assert payload["content"] == "\ufeff" + ",".join(HEADER) + "\r\n"


def test_successful_zero_hit_batch_returns_header_only(exported_app):
    client, path = exported_app
    repo = client.app.state.repo
    repo.publish(repo.get_run(RUN_ID), "run.completed", [])
    payload = client.get(f"/api/runs/{RUN_ID}/risk-export").json()
    assert payload["content"] == "\ufeff" + ",".join(HEADER) + "\r\n"
    assert payload["exported_count"] == 0 and payload["amount_cents"] == 0
    assert asyncio.run(browser_request(path, f"/runs/{RUN_ID}/risk-export"))["data"] == payload


def test_csv_preserves_integer_cents_beyond_javascript_number_precision():
    from app.domain.exports import risk_export

    payload = risk_export(RUN_ID, [hit(amount_cents=9_007_199_254_740_993)])
    rows = list(csv.DictReader(io.StringIO(payload["content"][1:], newline="")))
    assert rows[0]["amount_cents"] == "9007199254740993"
    assert payload["amount_cents"] == 9_007_199_254_740_993


@pytest.mark.parametrize("status", ["PENDING", "RUNNING", "SKIPPED", "FAILED"])
def test_export_requires_successful_t4(exported_app, status):
    client, path = exported_app
    repo = client.app.state.repo
    state = repo.get_run(RUN_ID)
    state["tasks"][0]["status"] = status
    repo.publish(state, "snapshot")
    assert client.get(f"/api/runs/{RUN_ID}/risk-export").status_code == 409
    assert asyncio.run(browser_request(path, f"/runs/{RUN_ID}/risk-export"))["error"]["status"] == 409


def test_unknown_run_is_404(exported_app):
    client, path = exported_app
    assert client.get("/api/runs/missing/risk-export").status_code == 404
    assert asyncio.run(browser_request(path, "/runs/missing/risk-export"))["error"]["status"] == 404


def test_http_materializes_export_outside_request_event_loop(exported_app, monkeypatch):
    import app.main as main_module

    client, _ = exported_app
    repo = client.app.state.repo
    all_hits = repo.all_hits
    serialize = main_module.risk_export
    loops = []

    def record_loop():
        try:
            loops.append(asyncio.get_running_loop())
        except RuntimeError:
            loops.append(None)

    def off_loop_hits(run_id):
        record_loop()
        return all_hits(run_id)

    def off_loop_csv(*args):
        record_loop()
        return serialize(*args)

    monkeypatch.setattr(repo, "all_hits", off_loop_hits)
    monkeypatch.setattr(main_module, "risk_export", off_loop_csv)
    assert client.get(f"/api/runs/{RUN_ID}/risk-export").json()["exported_count"] == 122
    assert loops == [None, None]


@pytest.mark.parametrize("fail_read", [False, True])
def test_shutdown_drains_export_after_request_is_cancelled(tmp_path, monkeypatch, fail_read):
    async def exercise():
        app = create_app(db_path=str(tmp_path / "shutdown.db"))
        lifespan = app.router.lifespan_context(app)
        await lifespan.__aenter__()
        repo = app.state.repo
        repo.publish(
            {
                "id": RUN_ID,
                "started_at": "2026-12-03",
                "status": "SUCCEEDED",
                "tasks": [{"id": "T4", "status": "SUCCESS"}],
            },
            "run.completed",
            [hit()],
        )
        all_hits = repo.all_hits
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        finished = asyncio.Event()
        release = threading.Event()
        worker_errors = []

        def held_hits(run_id):
            loop.call_soon_threadsafe(entered.set)
            try:
                if not release.wait(5):
                    raise TimeoutError("Export test barrier was not released")
                rows = all_hits(run_id)
                if fail_read:
                    raise OSError("Export read failed after cancellation")
                return rows
            except Exception as exc:
                worker_errors.append(exc)
                raise
            finally:
                loop.call_soon_threadsafe(finished.set)

        monkeypatch.setattr(repo, "all_hits", held_hits)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
            request = asyncio.create_task(client.get(f"/api/runs/{RUN_ID}/risk-export"))
            shutdown = None
            try:
                await asyncio.wait_for(entered.wait(), 2)
                request.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await request
                shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
                completed, _ = await asyncio.wait({shutdown}, timeout=0.05)
                waited_for_export = not completed
            finally:
                release.set()
                if shutdown is None:
                    await lifespan.__aexit__(None, None, None)
                else:
                    await asyncio.wait_for(shutdown, 2)
                await asyncio.wait_for(finished.wait(), 2)
            assert waited_for_export, "Shutdown closed SQLite while a cancelled export still owned a read"
            if fail_read:
                assert len(worker_errors) == 1 and isinstance(worker_errors[0], OSError)
            else:
                assert worker_errors == []

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "query",
    [
        "",
        "rule=R1",
        "level=MEDIUM",
        "rule=R4&level=MEDIUM",
        "rule=R9",
        "level=LOW",
        "rule=",
        "level=",
        "rule=R1%0A",
        "rule=R9&rule=R2",
    ],
)
def test_browser_and_http_export_payloads_and_filter_validation_match(exported_app, query):
    client, path = exported_app
    route = f"/runs/{RUN_ID}/risk-export?{query}"
    response = client.get("/api" + route)

    result = asyncio.run(browser_request(path, route))
    if query in {"rule=R9", "level=LOW", "rule=", "level=", "rule=R1%0A"}:
        assert response.status_code == 422
        assert result["error"]["status"] == 422
    else:
        assert response.status_code == 200
        assert result["data"] == response.json()
