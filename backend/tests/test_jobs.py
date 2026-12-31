"""Background job engine tests: lifecycle, cancellation, persistence, recovery, concurrency, API.

Every test uses the isolated temporary data directory from conftest.py. The engine singleton is
started by the FastAPI lifespan (TestClient context manager); tests that stop it always restart it.
"""
from __future__ import annotations

import os
import re
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest

from app import config
from app.db import db, utcnow
from app.errors import ModelUnavailable
from app.services import classification_service, job_engine, job_service, speech_service
from conftest import upload_tone

TERMINAL = ("completed", "failed", "cancelled")
MESSAGES = {"info", "warn", "error"}

GOOD_NODES = [
    {"id": "n1", "type": "resample", "params": {"target_sample_rate": 8000}},
    {"id": "n2", "type": "gain", "params": {"gain_db": -3.0}},
    {"id": "n3", "type": "export", "params": {}},
]
BAD_NODES = [
    {"id": "n1", "type": "extract_features", "params": {"n_fft": 999}},
    {"id": "n2", "type": "export", "params": {}},
]


# --------------------------------------------------------------------------- helpers
class Gate:
    """Lets a test hold a handler inside its job until it is cancelled or the test releases it."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()


def _slow_handler(gate: Gate, entered: str = "Slow handler entered."):
    def handler(ctx):
        ctx.log(entered)
        ctx.progress(0.25, "Working slowly")
        gate.started.set()
        deadline = time.monotonic() + 30.0
        while time.monotonic() < deadline and not gate.release.is_set():
            ctx.check_cancelled()
            time.sleep(0.01)
        ctx.check_cancelled()
        return {"slow": True}

    return handler


def wait_for(client, job_id: str, statuses=TERMINAL, timeout: float = 45.0, interval: float = 0.05) -> dict:
    deadline = time.monotonic() + timeout
    last: dict | None = None
    while time.monotonic() < deadline:
        response = client.get(f"/api/jobs/{job_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        if last["status"] in statuses:
            return last
        time.sleep(interval)
    raise AssertionError(f"job {job_id} did not reach {statuses} within {timeout}s (last: {last})")


def create_pipeline_job(client, asset_id: str, nodes, *, name: str = "Job chain", dedupe: bool = True):
    params = {"asset_id": asset_id, "definition": {"version": 1, "nodes": nodes}, "name": name}
    return client.post("/api/jobs", json={"type": "pipeline", "params": params, "dedupe": dedupe})


def read_sse(client, url: str, timeout: float = 40.0) -> str:
    chunks: list[str] = []
    with client.stream("GET", url, timeout=timeout) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        for chunk in response.iter_text():
            chunks.append(chunk)
    return "".join(chunks)


def _clear_active() -> None:
    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline:
        if job_service.counts()["active"] == 0:
            return
        for item in job_service.list_jobs(status="pending", limit=500)["items"]:
            try:
                job_service.request_cancel(item["id"])
            except Exception:  # noqa: BLE001
                pass
        job_service.fail_all_running("Test cleanup: the job engine was reset between tests.")
        time.sleep(0.05)
    raise AssertionError("could not clear active jobs between tests")


@pytest.fixture(autouse=True)
def clean_jobs(client):
    """Give every test an idle engine with two workers and an empty job history."""
    engine = job_engine.engine
    if not engine.status()["running"]:
        engine.start(workers=2)
    _clear_active()
    job_service.delete_finished()
    response = client.put("/api/jobs/workers", json={"workers": 2})
    assert response.status_code == 200, response.text
    yield
    if not engine.status()["running"]:
        engine.start(workers=2)
    _clear_active()
    # _clear_active may have marked a job failed while its (patched) handler was still unwinding; the
    # handler is restored before teardown and can only touch stale run tokens, so give it a moment.
    time.sleep(0.05)
    job_service.delete_finished()


# --------------------------------------------------------------------------- lifecycle
def test_pipeline_job_lifecycle_and_sse(client):
    asset = upload_tone(client, freq=440, duration=1.0, name="job_pipe_src.wav")
    original = client.get(f"/api/audio/{asset['id']}/file").content
    assets_before = client.get("/api/audio").json()["count"]

    created = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Lifecycle chain")
    assert created.status_code == 201, created.text
    job = created.json()
    job_id = job["id"]
    assert job["type"] == "pipeline"
    # Uploads store the asset name without its extension; the title names the pipeline and the asset.
    assert asset["name"] == "job_pipe_src"
    assert job["title"] == "Pipeline 'Lifecycle chain' on 'job_pipe_src'"
    assert job["params"]["name"] == "Lifecycle chain" and job["params"]["asset_id"] == asset["id"]
    assert job["status"] in ("pending", "running", "completed")
    assert job["created_at"] and job["finished_at"] is None and job["error"] is None
    assert job["attempts"] == 0 and job["cancel_requested"] is False

    done = wait_for(client, job_id, ("completed",))
    assert done["status"] == "completed"
    assert done["progress"] == 100.0 and done["stage"] == "Completed"
    assert done["error"] is None and done["cancel_requested"] is False
    assert done["attempts"] == 1 and re.match(r"^p\d+-w\d+$", done["worker"] or "")
    assert done["started_at"] and done["finished_at"] and done["finished_at"] >= done["started_at"]
    assert done["created_at"] <= done["started_at"]
    assert done["duration_s"] is not None and done["duration_s"] >= 0
    assert done["queue_s"] is not None and done["queue_s"] >= 0
    assert done["has_result"] is True and done["log_count"] >= 4
    result = done["result"]
    assert result["status"] == "completed" and result["error"] is None
    assert [entry["status"] for entry in result["logs"]] == ["ok", "ok", "ok"]
    out = result["output_asset"]
    assert out["kind"] == "pipeline" and out["parent_id"] == asset["id"] and out["sample_rate"] == 8000
    # The output is a new asset; the original audio is byte-identical and still downloadable.
    assert client.get(f"/api/audio/{out['id']}/file").status_code == 200
    assert client.get(f"/api/audio/{asset['id']}/file").content == original
    assert client.get("/api/audio").json()["count"] == assets_before + 1
    assert client.get(f"/api/audio/{asset['id']}").json()["kind"] == "original"

    # Progress endpoint agrees with the job record.
    progress = client.get(f"/api/jobs/{job_id}/progress").json()
    assert progress["status"] == "completed" and progress["progress"] == 100.0
    assert progress["stage"] == "Completed" and progress["cancel_requested"] is False
    assert progress["duration_s"] == done["duration_s"] and "params" not in progress and "result" not in progress

    # Logs: worker line, per-node lines from the pipeline service, completion line last.
    logs = client.get(f"/api/jobs/{job_id}/logs").json()
    items = logs["items"]
    messages = [line["message"] for line in items]
    assert logs["count"] == logs["total"] == done["log_count"] == len(messages)
    assert any("started the job (attempt 1)" in m for m in messages)
    assert any(m.startswith("Node 1/3 (resample):") for m in messages)
    assert any(m.startswith("Node 3/3 (export):") for m in messages)
    assert messages[-1] == "Job completed." and items[-1]["level"] == "info"
    assert {line["level"] for line in items} <= MESSAGES
    assert all(line["ts"] and len(line["ts"]) >= 19 for line in items)
    ids = [line["id"] for line in items]
    assert ids == sorted(ids) and len(set(ids)) == len(ids)
    # Incremental log reads for polling clients.
    tail = client.get(f"/api/jobs/{job_id}/logs", params={"after_id": ids[-2]}).json()
    assert [line["message"] for line in tail["items"]] == ["Job completed."]
    assert client.get(f"/api/jobs/{job_id}/logs", params={"after_id": ids[-1]}).json()["items"] == []
    first_page = client.get(f"/api/jobs/{job_id}/logs", params={"limit": 2}).json()
    assert [line["id"] for line in first_page["items"]] == ids[:2] and first_page["total"] == len(ids)

    # The run is also recorded in pipeline_runs (source of truth for pipeline history).
    runs = client.get("/api/pipelines/runs").json()["items"]
    assert runs[0]["id"] == result["id"] and runs[0]["status"] == "completed"
    assert runs[0]["output_asset_id"] == out["id"]

    # SSE: the per-job stream replays the final snapshot and ends with exactly one \`end\` event.
    stream = read_sse(client, f"/api/jobs/{job_id}/events")
    assert "event: progress" in stream and "event: end" in stream
    assert stream.count("event: end") == 1
    assert '"status": "completed"' in stream
    end_block = stream.split("event: end", 1)[1]
    assert '"progress": 100.0' in end_block and '"stage": "Completed"' in end_block

    # Stats and system counts include the job tables and the engine state.
    stats = client.get("/api/jobs/stats").json()
    assert stats["engine"]["running"] is True and stats["engine"]["workers"] == 2
    assert stats["engine"]["worker_threads_alive"] == 2 and stats["engine"]["active_jobs"] == []
    assert stats["engine"]["exclusive_types"] == ["transcribe", "classify", "train_experiment"]
    counts = stats["counts"]
    assert counts["completed"] >= 1 and counts["pending"] == 0 and counts["running"] == 0 and counts["active"] == 0
    assert counts["total"] == sum(counts[k] for k in ("pending", "running", "completed", "failed", "cancelled"))
    system = client.get("/api/system").json()["counts"]
    assert system["jobs"] >= 1 and system["jobs_active"] == 0

    # Ended SSE streams for unknown jobs are 404s (validated before streaming starts).
    assert client.get("/api/jobs/nope-not-here/events").status_code == 404


def test_pipeline_job_failure_records_error(client):
    asset = upload_tone(client, freq=300, duration=1.0, name="job_fail_src.wav")
    assets_before = client.get("/api/audio").json()["count"]
    runs_before = client.get("/api/pipelines/runs").json()["count"]

    created = create_pipeline_job(client, asset["id"], BAD_NODES, name="Broken chain")
    assert created.status_code == 201, created.text
    failed = wait_for(client, created.json()["id"], ("failed",))
    assert failed["status"] == "failed" and failed["stage"] == "Failed"
    assert failed["result"] is None and failed["has_result"] is False
    assert failed["progress"] < 100.0 and failed["error"]
    assert failed["finished_at"] and failed["started_at"] and failed["duration_s"] is not None
    assert "Node 1" in failed["error"] and "extract_features" in failed["error"] and "n_fft" in failed["error"]
    assert failed["cancel_requested"] is False

    logs = client.get(f"/api/jobs/{failed['id']}/logs").json()["items"]
    assert any(line["level"] == "error" and "Node 1/2 (extract_features) failed" in line["message"] for line in logs)
    assert logs[-1]["level"] == "error" and logs[-1]["message"] == "Job failed: " + failed["error"]

    # The failed run is recorded in pipeline_runs; nothing was written as an output asset.
    runs = client.get("/api/pipelines/runs").json()["items"]
    assert len(runs) >= 1 and runs[0]["status"] == "failed" and runs[0]["output_asset_id"] is None
    assert runs[0]["error"] == failed["error"]
    assert len(runs) == runs_before + 1
    assert client.get("/api/audio").json()["count"] == assets_before

    # A failed job can be deleted like any other finished job.
    removed = client.delete(f"/api/jobs/{failed['id']}")
    assert removed.status_code == 200 and removed.json()["deleted"] is True and removed.json()["removed_log_lines"] >= 2


def test_cancel_pending_and_running_jobs(client, monkeypatch):
    asset_a = upload_tone(client, freq=220, duration=1.0, name="job_cancel_a.wav")
    asset_b = upload_tone(client, freq=330, duration=1.0, name="job_cancel_b.wav")
    assert client.put("/api/jobs/workers", json={"workers": 1}).status_code == 200
    runs_before = client.get("/api/pipelines/runs").json()["count"]
    gate = Gate()
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", _slow_handler(gate))
    try:
        first = create_pipeline_job(client, asset_a["id"], GOOD_NODES, name="Slow first").json()
        try:
            assert gate.started.wait(15.0), "the slow handler never started"
            running = client.get(f"/api/jobs/{first['id']}").json()
            assert running["status"] == "running" and running["worker"].startswith(f"p{os.getpid()}-w")
            assert running["started_at"] is not None and running["finished_at"] is None and running["attempts"] == 1
            assert any(line["message"] == "Slow handler entered." for line in client.get(f"/api/jobs/{first['id']}/logs").json()["items"])
            progress = client.get(f"/api/jobs/{first['id']}/progress").json()
            assert progress["status"] == "running" and progress["stage"] == "Working slowly" and progress["progress"] == 25.0

            # With the only worker busy the second job stays queued, so it can be cancelled immediately.
            second = create_pipeline_job(client, asset_b["id"], GOOD_NODES, name="Queued second").json()
            assert second["status"] == "pending" and second["stage"] == "Queued" and second["started_at"] is None
            assert client.get("/api/jobs", params={"status": "pending"}).json()["total"] == 1

            cancelled_pending = client.post(f"/api/jobs/{second['id']}/cancel")
            assert cancelled_pending.status_code == 200, cancelled_pending.text
            body = cancelled_pending.json()
            assert body["status"] == "cancelled" and body["stage"] == "Cancelled before start"
            assert body["cancel_requested"] is True and body["finished_at"] is not None
            assert body["started_at"] is None and body["attempts"] == 0 and body["progress"] == 0.0
            assert body["result"] is None and body["error"] is None
            assert client.post(f"/api/jobs/{second['id']}/cancel").status_code == 409
            assert client.post(f"/api/jobs/{second['id']}/cancel").json()["code"] == "job_conflict"
            assert client.get("/api/jobs", params={"status": "pending"}).json()["total"] == 0

            # Cancelling a running job is a request: the status stays running with cancel_requested set
            # until the handler reaches its next cancellation check.
            requested = client.post(f"/api/jobs/{first['id']}/cancel")
            assert requested.status_code == 200, requested.text
            assert requested.json()["status"] == "running" and requested.json()["cancel_requested"] is True
            cancelled = wait_for(client, first["id"], ("cancelled",))
            assert cancelled["status"] == "cancelled" and cancelled["cancel_requested"] is True
            assert cancelled["stage"] == "Cancelled" and cancelled["progress"] == 25.0
            assert cancelled["error"] is None and cancelled["result"] is None and cancelled["has_result"] is False
            assert cancelled["finished_at"] is not None and cancelled["duration_s"] is not None
            logs = client.get(f"/api/jobs/{first['id']}/logs").json()["items"]
            assert logs[-1]["message"] == "Job cancelled by request." and logs[-1]["level"] == "warn"
            progress = client.get(f"/api/jobs/{first['id']}/progress").json()
            assert progress["status"] == "cancelled" and progress["cancel_requested"] is True
            again = client.post(f"/api/jobs/{first['id']}/cancel")
            assert again.status_code == 409 and again.json()["code"] == "job_conflict"
            # Finished (cancelled) jobs can be removed; the worker frees up for the next job.
            assert client.delete(f"/api/jobs/{second['id']}").status_code == 200
            assert client.get(f"/api/jobs/{second['id']}").status_code == 404
        finally:
            gate.release.set()
        # The slow handler never produced a pipeline run: cancellation had no side effects.
        assert client.get("/api/pipelines/runs").json()["count"] == runs_before
        assert client.put("/api/jobs/workers", json={"workers": 2}).status_code == 200
    finally:
        gate.release.set()


def test_duplicate_active_jobs_are_rejected(client, monkeypatch):
    asset_a = upload_tone(client, freq=240, duration=1.0, name="job_dedupe_a.wav")
    asset_b = upload_tone(client, freq=260, duration=1.0, name="job_dedupe_b.wav")
    assert client.put("/api/jobs/workers", json={"workers": 1}).status_code == 200
    gate = Gate()
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", _slow_handler(gate))
    try:
        first_response = create_pipeline_job(client, asset_a["id"], GOOD_NODES, name="Same body")
        assert first_response.status_code == 201, first_response.text
        first = first_response.json()
        try:
            assert gate.started.wait(15.0)
            # An identical submission (same type + same parameters) is rejected with the active job id.
            duplicate = create_pipeline_job(client, asset_a["id"], GOOD_NODES, name="Same body")
            assert duplicate.status_code == 409, duplicate.text
            error = duplicate.json()
            assert error["code"] == "job_duplicate" and error["job_id"] == first["id"]
            assert "identical job is already active" in error["detail"] and first["id"] in error["detail"]
            # Parameters submitted in a different key order are still the same job.
            reordered = client.post(
                "/api/jobs",
                json={"type": "pipeline", "params": {"name": "Same body", "definition": {"nodes": GOOD_NODES, "version": 1}, "asset_id": asset_a["id"]}},
            )
            assert reordered.status_code == 409 and reordered.json()["job_id"] == first["id"]
            # dedupe=false bypasses the check.
            forced_response = create_pipeline_job(client, asset_a["id"], GOOD_NODES, name="Same body", dedupe=False)
            assert forced_response.status_code == 201, forced_response.text
            forced = forced_response.json()
            assert forced["id"] != first["id"] and forced["dedupe_key"] is None and forced["status"] == "pending"
            assert first["dedupe_key"] is not None
            # Different parameters are a different job.
            other = create_pipeline_job(client, asset_b["id"], GOOD_NODES, name="Same body")
            assert other.status_code == 201, other.text
            other_id = other.json()["id"]

            # Once the original finishes (here: cancelled), the same submission is accepted again.
            assert client.post(f"/api/jobs/{first['id']}/cancel").status_code == 200
            wait_for(client, first["id"], ("cancelled",))
            resubmitted = create_pipeline_job(client, asset_a["id"], GOOD_NODES, name="Same body")
            assert resubmitted.status_code == 201, resubmitted.text
            second_id = resubmitted.json()["id"]
            assert second_id not in (first["id"], forced["id"], other_id)
            assert client.get(f"/api/jobs/{second_id}/progress").json()["status"] in ("pending", "running")
            assert client.post(f"/api/jobs/{second_id}/cancel").status_code == 200
            assert client.post(f"/api/jobs/{other_id}/cancel").status_code == 200
            assert client.post(f"/api/jobs/{forced['id']}/cancel").status_code == 200
            # Each job ends as cancelled: pending ones immediately, a running one at its next check.
            for job_id in (first["id"], forced["id"], other_id, second_id):
                assert wait_for(client, job_id, TERMINAL)["status"] == "cancelled"
        finally:
            gate.release.set()
    finally:
        gate.release.set()
    counts = job_service.counts()
    assert counts == {"pending": 0, "running": 0, "completed": 0, "failed": 0, "cancelled": 4, "active": 0, "total": 4}


def test_history_listing_delete_rules_and_clear_finished(client, monkeypatch):
    asset = upload_tone(client, freq=310, duration=1.0, name="job_history_src.wav")
    # Two finished jobs of different types: a completed pipeline and a pipeline that fails validation
    # only at run time is covered elsewhere; here both are quick ad-hoc pipeline runs.
    finished_ids: list[str] = []
    for name in ("History A", "History B"):
        response = create_pipeline_job(client, asset["id"], GOOD_NODES, name=name)
        assert response.status_code == 201, response.text
        finished_ids.append(response.json()["id"])
    for job_id in finished_ids:
        assert wait_for(client, job_id, ("completed",))["status"] == "completed"

    # Listing: newest first, filters, pagination and counts.
    listed = client.get("/api/jobs").json()
    assert listed["total"] >= 2 and listed["count"] == len(listed["items"])
    assert [item["id"] for item in listed["items"][:2]] == [finished_ids[1], finished_ids[0]]
    assert all("params" in item and "result" not in item and item["has_result"] is True for item in listed["items"])
    assert [item["id"] for item in client.get("/api/jobs", params={"status": "completed"}).json()["items"]] == [finished_ids[1], finished_ids[0]]
    assert client.get("/api/jobs", params={"status": "failed"}).json()["total"] == 0
    assert client.get("/api/jobs", params={"status": "active"}).json()["total"] == 0
    assert client.get("/api/jobs", params={"type": "pipeline"}).json()["total"] == 2
    assert client.get("/api/jobs", params={"type": "classify"}).json()["total"] == 0
    page = client.get("/api/jobs", params={"limit": 1, "offset": 1}).json()
    assert page["count"] == 1 and page["total"] == 2 and page["items"][0]["id"] == finished_ids[0]

    # An active job cannot be deleted and must survive "clear finished".
    gate = Gate()
    monkeypatch.setitem(job_engine.HANDLERS, "batch_analysis", _slow_handler(gate))
    active = client.post(
        "/api/jobs",
        json={"type": "batch_analysis", "params": {"asset_ids": [asset["id"]], "analyses": ["stats"]}},
    )
    assert active.status_code == 201, active.text
    active_id = active.json()["id"]
    try:
        assert gate.started.wait(15.0)
        blocked = client.delete(f"/api/jobs/{active_id}")
        assert blocked.status_code == 409, blocked.text
        assert blocked.json()["code"] == "job_conflict" and "still running" in blocked.json()["detail"]
        assert client.get(f"/api/jobs/{active_id}").status_code == 200

        cleared = client.delete("/api/jobs/finished")
        assert cleared.status_code == 200, cleared.text
        summary = cleared.json()
        assert set(summary["job_ids"]) == set(finished_ids) and summary["deleted"] == 2
        assert summary["skipped_active"] == 1 and summary["removed_log_lines"] >= 8
        for job_id in finished_ids:
            assert client.get(f"/api/jobs/{job_id}").status_code == 404
            assert client.get(f"/api/jobs/{job_id}/progress").status_code == 404
            assert client.get(f"/api/jobs/{job_id}/logs").status_code == 404
        assert client.get(f"/api/jobs/{active_id}").json()["status"] == "running"
        assert client.get("/api/jobs").json()["total"] == 1

        # Cancel the active job, wait until it actually stops, then delete it.
        assert client.post(f"/api/jobs/{active_id}/cancel").status_code == 200
        assert wait_for(client, active_id, ("cancelled",))["status"] == "cancelled"
        removed = client.delete(f"/api/jobs/{active_id}")
        assert removed.status_code == 200, removed.text
        assert removed.json() == {"deleted": True, "id": active_id, "removed_log_lines": removed.json()["removed_log_lines"]}
        assert removed.json()["removed_log_lines"] >= 2
        assert client.get(f"/api/jobs/{active_id}").status_code == 404
        assert client.get(f"/api/jobs/{active_id}/logs").status_code == 404
        assert client.get(f"/api/jobs/{active_id}/progress").status_code == 404
        assert client.post(f"/api/jobs/{active_id}/cancel").status_code == 404
        assert client.delete(f"/api/jobs/{active_id}").status_code == 404
        assert client.delete("/api/jobs/finished").json()["deleted"] == 0
        assert client.get("/api/jobs").json()["total"] == 0
    finally:
        gate.release.set()


# --------------------------------------------------------------------------- persistence and recovery
def test_job_list_search_matches_text_id_type_stage_and_error(client):
    asset = upload_tone(client, freq=330, duration=1.0, name="search_src.wav")
    created = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Čuo sam šum rijeke")
    assert created.status_code == 201, created.text
    found = wait_for(client, created.json()["id"], ("completed",))
    quiet = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Quiet hallway", dedupe=False)
    assert quiet.status_code == 201, quiet.text
    quiet_job = wait_for(client, quiet.json()["id"], ("completed",))
    broken = create_pipeline_job(client, asset["id"], BAD_NODES, name="Broken chain", dedupe=False)
    assert broken.status_code == 201, broken.text
    broken_job = wait_for(client, broken.json()["id"], ("failed",))

    def search(text, **extra):
        response = client.get("/api/jobs", params={"q": text, **extra})
        assert response.status_code == 200, response.text
        return response.json()

    # Non-ASCII text matches regardless of case ("ŠUM RIJEKE" vs "šum rijeke"), which plain SQLite LIKE would miss.
    upper = search("ŠUM RIJEKE")
    assert upper["total"] == 1 and upper["count"] == 1 and [item["id"] for item in upper["items"]] == [found["id"]]
    # A fragment of the job id finds that job.
    assert [item["id"] for item in search(found["id"][2:8])["items"]] == [found["id"]]
    # Error text finds the failed job only.
    by_error = search("n_fft")
    assert by_error["total"] == 1 and [item["id"] for item in by_error["items"]] == [broken_job["id"]]
    # Type keys and their plain-language names are searchable ("train" reaches train_experiment jobs).
    assert {item["id"] for item in search("pipeline")["items"]} == {found["id"], quiet_job["id"], broken_job["id"]}
    assert search("training")["total"] == 0 and search("transcription")["total"] == 0
    # Search combines with the status/type filters and respects paging.
    assert [item["id"] for item in search("pipeline", status="failed")["items"]] == [broken_job["id"]]
    page = search("pipeline", type="pipeline", limit=1, offset=1)
    assert page["count"] == 1 and page["total"] == 3 and page["items"][0]["id"] == quiet_job["id"]
    # Nonsense finds nothing, blank searches are ignored, and LIKE wildcards are literal characters.
    assert search("zzz-no-such-job") == {"items": [], "count": 0, "total": 0, "limit": 100, "offset": 0}
    assert search("   ")["total"] == 3
    assert search("%")["total"] == 0
    # The HTTP layer caps the query length instead of handing absurd input to the database.
    assert client.get("/api/jobs", params={"q": "x" * 201}).status_code == 422
    # The plain-text stage column is searched too: completed jobs end on the stage "Completed".
    assert {item["id"] for item in search("Completed")["items"]} == {found["id"], quiet_job["id"]}


def test_restart_recovery_marks_interrupted_jobs_and_runs_queued_ones(client):
    engine = job_engine.engine
    asset = upload_tone(client, freq=270, duration=1.0, name="job_restart_src.wav")
    runs_before = client.get("/api/pipelines/runs").json()["count"]
    assert engine.status()["running"] is True
    try:
        stopped = engine.stop(grace_s=5.0)
        assert stopped["stopped"] is True and stopped["requeued"] == [] and stopped["stragglers"] == []
        status = engine.status()
        assert status["running"] is False and status["workers"] == 0 and status["active_jobs"] == []

        # 1) A job that was running when the process "died" (fresh heartbeat from this dead run).
        interrupted = job_service.create_job(
            "pipeline",
            {"asset_id": asset["id"], "definition": {"version": 1, "nodes": GOOD_NODES}, "pipeline_id": None, "name": "Interrupted job"},
            "Interrupted job",
        )
        claimed = job_service.claim_next("p-w0")
        assert claimed is not None and claimed["id"] == interrupted["id"]
        assert claimed["status"] == "running" and claimed["heartbeat_at"] and claimed["attempts"] == 1

        # 2) A running job whose cancellation had been requested before the restart.
        flagged = job_service.create_job(
            "pipeline",
            {"asset_id": asset["id"], "definition": {"version": 1, "nodes": GOOD_NODES}, "pipeline_id": None, "name": "Flagged job"},
            "Flagged job",
        )
        claimed2 = job_service.claim_next("p-w0")
        assert claimed2 is not None and claimed2["id"] == flagged["id"]
        flagged_row = job_service.request_cancel(flagged["id"])
        assert flagged_row["status"] == "running" and flagged_row["cancel_requested"] is True

        # 3) A job that was still queued.
        queued_response = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Queued survivor")
        assert queued_response.status_code == 201, queued_response.text
        queued_id = queued_response.json()["id"]

        # With the engine stopped nothing moves: the queue is just rows in SQLite.
        time.sleep(0.3)
        assert job_service.get_job(queued_id)["status"] == "pending"
        assert job_service.get_job(interrupted["id"])["status"] == "running"
        assert job_service.get_job(flagged["id"])["status"] == "running"

        # "Restart": start() reconciles the stale rows first, then the workers claim pending jobs.
        started = engine.start(workers=2)
        assert started["running"] is True and started["workers"] == 2 and started["worker_threads_alive"] == 2

        done = wait_for(client, queued_id, ("completed",))
        assert done["status"] == "completed" and done["attempts"] == 1
        assert done["result"]["status"] == "completed"
        assert client.get(f"/api/audio/{done['result']['output_asset']['id']}/file").status_code == 200

        bad = client.get(f"/api/jobs/{interrupted['id']}").json()
        assert bad["status"] == "failed" and bad["stage"] == "Interrupted"
        assert "backend stopped while this job was running" in bad["error"]
        assert "not run again automatically" in bad["error"] and "(attempt 1)" in bad["error"]
        assert bad["finished_at"] and bad["started_at"] and bad["attempts"] == 1
        assert bad["result"] is None and bad["has_result"] is False and bad["cancel_requested"] is False
        bad_logs = client.get(f"/api/jobs/{interrupted['id']}/logs").json()["items"]
        assert bad_logs[-1]["level"] == "error" and "backend stopped" in bad_logs[-1]["message"]

        cancelled = client.get(f"/api/jobs/{flagged['id']}").json()
        assert cancelled["status"] == "cancelled" and cancelled["cancel_requested"] is True
        assert cancelled["stage"] == "Cancelled" and cancelled["finished_at"] is not None
        assert cancelled["result"] is None and cancelled["error"] is None
        cancelled_logs = client.get(f"/api/jobs/{flagged['id']}/logs").json()["items"]
        assert "finalised as cancelled" in cancelled_logs[-1]["message"] and cancelled_logs[-1]["level"] == "warn"

        # Only the queued job executed: exactly one new pipeline run and one new output asset.
        assert client.get("/api/pipelines/runs").json()["count"] == runs_before + 1
    finally:
        if not engine.status()["running"]:
            engine.start(workers=2)


def test_startup_recovery_leaves_jobs_owned_by_another_live_process(client):
    engine = job_engine.engine
    parent = os.getppid()
    if parent <= 1 or parent == os.getpid():
        pytest.skip("no distinct live parent process to simulate a second backend")
    # A running row owned by a different live process with a fresh heartbeat belongs to that process.
    other = job_service.create_job("pipeline", {"asset_id": "x", "definition": {"nodes": []}, "pipeline_id": None, "name": "other-process"}, "Other process job")
    other_id = other["id"]
    try:
        with db() as conn:
            now = utcnow()
            conn.execute(
                "UPDATE jobs SET status = 'running', worker_id = ?, run_token = 'foreign-token', attempts = 1, started_at = ?, heartbeat_at = ?, stage = 'Running elsewhere', progress = 40 WHERE id = ?",
                (f"p{parent}-w0", now, now, other_id),
            )
        recovery = job_service.recover_on_startup()
        assert other_id in recovery["left_for_other_worker"]
        assert other_id not in recovery["interrupted"]
        row = job_service.get_job(other_id)
        assert row["status"] == "running" and row["stage"] == "Running elsewhere" and row["progress"] == 40.0
        # Once that heartbeat goes stale the watchdog helper fails the job ("Worker lost").
        with db() as conn:
            conn.execute("UPDATE jobs SET heartbeat_at = ? WHERE id = ?", ("2000-01-01T00:00:00+00:00", other_id))
        stale = job_service.fail_stale_running()
        assert stale == [other_id]
        lost = client.get(f"/api/jobs/{other_id}").json()
        assert lost["status"] == "failed" and lost["stage"] == "Worker lost"
        assert "stopped responding" in lost["error"] and "not retried automatically" in lost["error"]
        assert client.get(f"/api/jobs/{other_id}/logs").json()["items"][-1]["level"] == "error"
    finally:
        job_service.fail_all_running("Test cleanup.")
        if not engine.status()["running"]:
            engine.start(workers=2)


def test_graceful_shutdown_requeues_running_job_and_resumes_after_restart(client, monkeypatch):
    engine = job_engine.engine
    asset = upload_tone(client, freq=280, duration=1.0, name="job_shutdown_src.wav")
    runs_before = client.get("/api/pipelines/runs").json()["count"]
    gate = Gate()
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", _slow_handler(gate, "Slow handler before shutdown."))
    try:
        created = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Shutdown job")
        assert created.status_code == 201, created.text
        job_id = created.json()["id"]
        assert gate.started.wait(15.0), "the slow handler never started"
        running = client.get(f"/api/jobs/{job_id}").json()
        # Either idle worker in the pool may claim the job.
        assert running["status"] == "running" and running["worker"].startswith(f"p{os.getpid()}-w")

        summary = engine.stop(grace_s=5.0)
        assert summary["stopped"] is True
        assert summary["requeued"] == [job_id] and summary["stragglers"] == []
        assert engine.status()["running"] is False

        requeued = client.get(f"/api/jobs/{job_id}").json()
        assert requeued["status"] == "pending" and requeued["attempts"] == 1
        assert requeued["progress"] == 0.0 and requeued["worker"] is None
        assert requeued["started_at"] is None and requeued["finished_at"] is None and requeued["cancel_requested"] is False
        assert requeued["stage"] == "Interrupted by shutdown; queued to run again after restart"
        assert requeued["result"] is None and requeued["error"] is None
        logs = [line["message"] for line in client.get(f"/api/jobs/{job_id}/logs").json()["items"]]
        assert any("started the job (attempt 1)" in m for m in logs) and "Slow handler before shutdown." in logs
        assert logs[-1] == "Slow handler before shutdown."  # nothing ran after the interruption
        # The interrupted attempt did not create a pipeline run or an output asset.
        assert client.get("/api/pipelines/runs").json()["count"] == runs_before

        # After a restart the same job is claimed again (attempt 2) and completes with the new handler.
        def replacement(ctx):
            ctx.log("Replacement handler running.")
            ctx.progress(0.5, "Replacement work")
            return {"replacement": True}

        monkeypatch.setitem(job_engine.HANDLERS, "pipeline", replacement)
        restarted = engine.start(workers=2)
        assert restarted["running"] is True and restarted["workers"] == 2
        done = wait_for(client, job_id, ("completed",))
        assert done["attempts"] == 2 and done["result"] == {"replacement": True}
        assert done["progress"] == 100.0 and done["stage"] == "Completed"
        logs = [line["message"] for line in client.get(f"/api/jobs/{job_id}/logs").json()["items"]]
        assert any("started the job (attempt 1)" in m for m in logs)
        assert any("started the job (attempt 2)" in m for m in logs)
        assert "Replacement handler running." in logs and logs[-1] == "Job completed."
    finally:
        gate.release.set()
        if not engine.status()["running"]:
            engine.start(workers=2)

# --------------------------------------------------------------------------- concurrency
def _wait_workers(client, expected: int, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    last: dict | None = None
    while time.monotonic() < deadline:
        last = client.get("/api/jobs/stats").json()["engine"]
        if last["workers"] == expected and last["worker_threads_alive"] == expected:
            return last
        time.sleep(0.05)
    raise AssertionError(f"engine did not settle at {expected} worker(s): {last}")


def test_worker_count_controls_parallelism_and_validates(client, monkeypatch):
    for bad in (0, -1, 9, 99, 2.5, "two", None):
        response = client.put("/api/jobs/workers", json={"workers": bad})
        assert response.status_code == 422, (bad, response.text)
    assert client.put("/api/jobs/workers", json={}).status_code == 422
    stats = client.get("/api/jobs/stats").json()
    assert stats["engine"]["workers"] == 2 and stats["engine"]["max_workers"] == 8
    assert stats["engine"]["exclusive_types"] == ["transcribe", "classify", "train_experiment"]

    lock = threading.Lock()
    state = {"active": 0, "peak": 0, "wait_for_colleague": True}

    def tracked(ctx):
        with lock:
            state["active"] += 1
            state["peak"] = max(state["peak"], state["active"])
        # With two workers the first job waits briefly for a colleague so both can be seen running.
        deadline = time.monotonic() + 3.0
        while state["wait_for_colleague"] and time.monotonic() < deadline and state["active"] < 2:
            time.sleep(0.01)
        time.sleep(0.1)
        with lock:
            state["active"] -= 1
        return {"ok": True}

    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", tracked)
    asset = upload_tone(client, freq=300, duration=1.0, name="job_workers_src.wav")

    # One worker: jobs run strictly one after another.
    shrunk = client.put("/api/jobs/workers", json={"workers": 1}).json()
    assert shrunk["engine"]["workers"] == 1 and shrunk["engine"]["worker_slots"] == [0]
    _wait_workers(client, 1)
    state["wait_for_colleague"] = False
    created = [create_pipeline_job(client, asset["id"], GOOD_NODES, name=f"Sequential {i}") for i in range(2)]
    assert all(r.status_code == 201 for r in created)
    for response in created:
        done = wait_for(client, response.json()["id"], ("completed",))
        assert done["result"] == {"ok": True} and done["attempts"] == 1
        assert done["worker"] == f"p{os.getpid()}-w0"
    assert state["peak"] == 1
    assert set(done["params"]) == {"asset_id", "definition", "pipeline_id", "name"}

    # Growing and shrinking the pool at runtime, persisted in settings.
    grown = client.put("/api/jobs/workers", json={"workers": 3}).json()
    assert grown["engine"]["workers"] == 3 and grown["engine"]["worker_slots"] == [0, 1, 2]
    _wait_workers(client, 3)
    assert client.put("/api/jobs/workers", json={"workers": 2}).json()["engine"]["workers"] == 2
    _wait_workers(client, 2)

    # Two workers: four jobs overlap two at a time and never more.
    state.update(active=0, peak=0, wait_for_colleague=True)
    created = [create_pipeline_job(client, asset["id"], GOOD_NODES, name=f"Parallel {i}") for i in range(4)]
    assert all(r.status_code == 201 for r in created)
    for response in created:
        done = wait_for(client, response.json()["id"], ("completed",))
        assert done["status"] == "completed" and done["attempts"] == 1 and done["result"] == {"ok": True}
    assert state["peak"] == 2 and state["active"] == 0


def test_exclusive_types_never_run_two_at_once(client, monkeypatch):
    asset = upload_tone(client, freq=310, duration=1.0, name="job_exclusive_src.wav")
    lock = threading.Lock()
    active = {"classify": 0, "pipeline": 0}
    peak = {"classify": 0, "pipeline": 0}
    overlap = {"seen": False}

    # Classify jobs are short and run one at a time; pipeline jobs are longer and share the pool.
    durations = {"classify": 0.3, "pipeline": 0.5}

    def make(kind: str):
        def handler(ctx):
            with lock:
                active[kind] += 1
                peak[kind] = max(peak[kind], active[kind])
                if active["classify"] and active["pipeline"]:
                    overlap["seen"] = True
            time.sleep(durations[kind])
            with lock:
                active[kind] -= 1
            return {"kind": kind}

        return handler

    monkeypatch.setitem(job_engine.HANDLERS, "classify", make("classify"))
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", make("pipeline"))
    # Created in this order: two classify jobs (exclusive type), then five pipeline jobs (pool-wide).
    c1 = job_service.create_job("classify", {"asset_id": "exclusive-c1"}, "Exclusive classify 1")
    c2 = job_service.create_job("classify", {"asset_id": "exclusive-c2"}, "Exclusive classify 2")
    pipelines = [
        job_service.create_job("pipeline", {"asset_id": asset["id"], "name": f"Exclusive pipeline {i}"}, f"Exclusive pipeline {i}")
        for i in range(1, 6)
    ]
    job_engine.engine.notify()

    results = {job["id"]: wait_for(client, job["id"], ("completed",)) for job in (c1, c2, *pipelines)}
    assert results[c1["id"]]["result"] == {"kind": "classify"} and results[c2["id"]]["result"] == {"kind": "classify"}
    assert all(results[job["id"]]["result"] == {"kind": "pipeline"} for job in pipelines)
    # Classify jobs never overlap each other, while pipelines use the rest of the pool in parallel.
    assert peak["classify"] == 1
    assert peak["pipeline"] == 2
    assert overlap["seen"] is True
    # The second classify job was only claimed after the first one had finished.
    first, second = results[c1["id"]], results[c2["id"]]
    assert first["finished_at"] <= second["started_at"]
    assert active == {"classify": 0, "pipeline": 0}


# --------------------------------------------------------------------------- failure handling
def test_handler_failure_and_missing_handler_do_not_kill_workers(client, monkeypatch):
    asset = upload_tone(client, freq=320, duration=1.0, name="job_fail_src.wav")

    def boom(ctx):
        ctx.log("About to fail.")
        ctx.progress(0.4, "Failing on purpose")
        raise RuntimeError("synthetic handler failure")

    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", boom)
    first = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Failing job")
    assert first.status_code == 201, first.text
    failed = wait_for(client, first.json()["id"])
    assert failed["status"] == "failed" and failed["stage"] == "Failed" and failed["progress"] == 40.0
    assert failed["error"] == "synthetic handler failure" and failed["result"] is None
    assert failed["finished_at"] is not None and failed["attempts"] == 1 and failed["error"] is not None
    logs = client.get(f"/api/jobs/{failed['id']}/logs").json()["items"]
    assert [line["level"] for line in logs] == ["info", "info", "error"]
    assert logs[-1]["message"] == "Job failed: synthetic handler failure"
    # Failed is terminal: it cannot be cancelled, and the identical submission is accepted again.
    conflict = client.post(f"/api/jobs/{failed['id']}/cancel")
    assert conflict.status_code == 409 and conflict.json()["code"] == "job_conflict"
    retry = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Failing job")
    assert retry.status_code == 201, retry.text
    assert wait_for(client, retry.json()["id"])["status"] == "failed"

    def unavailable(ctx):
        raise ModelUnavailable("The tiny Whisper model is not installed. Open Settings > Models and press Install (~75 MB).")

    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", unavailable)
    second = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Unavailable model")
    assert second.status_code == 201, second.text
    missing_model = wait_for(client, second.json()["id"])
    assert missing_model["status"] == "failed" and missing_model["stage"] == "Failed"
    assert missing_model["error"] == "The tiny Whisper model is not installed. Open Settings > Models and press Install (~75 MB)."
    assert missing_model["progress"] == 0.0  # the handler never reported progress

    def broken(ctx):
        raise KeyError("missing-key")

    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", broken)
    third = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Unexpected exception")
    assert third.status_code == 201, third.text
    crashed = wait_for(client, third.json()["id"])
    assert crashed["status"] == "failed" and crashed["error"] == "KeyError: 'missing-key'"

    # A job type without a registered handler fails cleanly instead of leaving the job running.
    monkeypatch.delitem(job_engine.HANDLERS, "batch_analysis")
    orphan = job_service.create_job("batch_analysis", {"asset_ids": [asset["id"]], "analyses": ["stats"]}, "Orphan job")
    job_engine.engine.notify()
    gone = wait_for(client, orphan["id"])
    assert gone["status"] == "failed" and gone["stage"] == "Failed" and gone["attempts"] == 1
    assert gone["error"] == "No handler is registered for job type 'batch_analysis'."
    orphan_logs = client.get(f"/api/jobs/{orphan['id']}/logs").json()["items"]
    assert [line["message"] for line in orphan_logs] == ["Job failed: No handler is registered for job type 'batch_analysis'."]
    assert orphan_logs[0]["level"] == "error"

    # The pool survived every failure.
    stats = client.get("/api/jobs/stats").json()
    assert stats["engine"]["worker_threads_alive"] == 2 and stats["engine"]["active_jobs"] == []
    assert stats["engine"]["running"] is True
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", lambda ctx: {"back": True})
    healthy = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Healthy after failures")
    done = wait_for(client, healthy.json()["id"], ("completed",))
    assert done["result"] == {"back": True} and done["attempts"] == 1


# --------------------------------------------------------------------------- progress + logs
def test_progress_reporting_is_monotonic_and_logs_are_incremental(client, monkeypatch):
    asset = upload_tone(client, freq=340, duration=1.0, name="job_progress_src.wav")

    first_stage: list[str] = []

    def staged(ctx):
        # "Starting" is the stage between claim and the handler's first progress report; it lasts
        # microseconds, so polling cannot reliably observe it. Record it from inside the handler.
        first_stage.append(ctx.stage)
        ctx.log("step one")
        ctx.progress(0.1, "Warming up")
        time.sleep(0.3)
        ctx.log("step two")
        ctx.progress(0.3, "Phase 2")
        time.sleep(0.3)
        ctx.log("step three")
        ctx.progress(0.6, "Phase 3")
        ctx.progress(0.2, "Phase 3")  # a backwards report for the same stage is ignored
        assert ctx.percent == 60.0
        time.sleep(0.2)
        return {"staged": True}

    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", staged)
    created = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Staged job")
    assert created.status_code == 201, created.text
    job_id = created.json()["id"]
    samples: list[tuple[float, str]] = []
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        snapshot = client.get(f"/api/jobs/{job_id}/progress").json()
        samples.append((snapshot["progress"], snapshot["stage"]))
        if snapshot["status"] in TERMINAL:
            break
        time.sleep(0.02)
    else:
        raise AssertionError("the staged job did not finish in time")
    values = [value for value, _ in samples]
    assert values == sorted(values), values
    assert first_stage == ["Starting"], "the handler must start in the 'Starting' stage"
    stages = [stage for _, stage in samples]
    # Each of these stages is held for at least 0.2 s, far longer than the 0.02 s polling interval.
    for expected in ("Warming up", "Phase 2", "Phase 3", "Completed"):
        assert expected in stages, (expected, stages)
    assert samples[-1] == (100.0, "Completed")
    done = client.get(f"/api/jobs/{job_id}").json()
    assert done["status"] == "completed" and done["progress"] == 100.0 and done["stage"] == "Completed" and done["result"] == {"staged": True}

    full = client.get(f"/api/jobs/{job_id}/logs").json()
    messages = [line["message"] for line in full["items"]]
    assert full["total"] == full["count"] == done["log_count"] == len(messages)
    assert re.match(r"^Worker p\d+-w\d+ started the job \(attempt 1\)\.$", messages[0])
    assert messages[1:] == ["step one", "step two", "step three", "Job completed."]
    ids = [line["id"] for line in full["items"]]
    assert ids == sorted(ids) and len(set(ids)) == len(ids)
    assert all(set(line) == {"id", "ts", "level", "message"} for line in full["items"])

    # Incremental retrieval with after_id returns only newer lines, in order, without gaps or repeats.
    collected: list[dict] = []
    cursor = 0
    while True:
        page = client.get(f"/api/jobs/{job_id}/logs", params={"after_id": cursor, "limit": 2}).json()
        if not page["items"]:
            break
        assert all(line["id"] > cursor for line in page["items"]) and len(page["items"]) <= 2
        collected.extend(page["items"])
        cursor = page["items"][-1]["id"]
    assert [line["id"] for line in collected] == ids
    assert [line["message"] for line in collected] == messages
    assert client.get(f"/api/jobs/{job_id}/logs", params={"after_id": cursor}).json()["items"] == []
    # Offset paging agrees with the full list as well.
    tail = client.get(f"/api/jobs/{job_id}/logs", params={"offset": 2, "limit": 2}).json()
    assert [line["message"] for line in tail["items"]] == messages[2:4] and tail["total"] == len(messages)


# --------------------------------------------------------------------------- request validation
def test_api_validation_errors(client):
    asset = upload_tone(client, freq=360, duration=1.0, name="job_validation_src.wav")
    missing = "0" * 12

    def post(body):
        return client.post("/api/jobs", json=body)

    # Schema violations (422) happen before any job is created.
    assert post({"type": "nope", "params": {}}).status_code == 422
    assert post({"params": {"asset_id": asset["id"]}}).status_code == 422
    assert post({"type": "transcribe"}).status_code == 422
    assert post({"type": "transcribe", "params": {}}).status_code == 422
    assert post({"type": "transcribe", "params": {"asset_id": asset["id"], "bogus": 1}}).status_code == 422
    assert post({"type": "transcribe", "params": {"asset_id": asset["id"], "beam_size": 0}}).status_code == 422
    assert post({"type": "transcribe", "params": {"asset_id": asset["id"], "model_size": "large"}}).status_code == 422
    assert post({"type": "classify", "params": {"asset_id": asset["id"], "top_k": 13}}).status_code == 422
    assert post({"type": "classify", "params": {"asset_id": asset["id"], "top_k": 0}}).status_code == 422
    assert post({"type": "classify", "params": {"asset_id": asset["id"], "hop_s": 0.01}}).status_code == 422
    assert post({"type": "batch_analysis", "params": {"asset_ids": [], "analyses": ["stats"]}}).status_code == 422
    assert post({"type": "batch_analysis", "params": {"asset_ids": [asset["id"]], "analyses": []}}).status_code == 422
    assert post({"type": "batch_analysis", "params": {"asset_ids": [asset["id"]], "analyses": ["loudness"]}}).status_code == 422
    too_many = [f"asset-{i:03d}" for i in range(101)]
    assert post({"type": "batch_analysis", "params": {"asset_ids": too_many, "analyses": ["stats"]}}).status_code == 422
    assert post({"type": "batch_analysis", "params": {"asset_ids": ["a" * 65], "analyses": ["stats"]}}).status_code == 404
    assert post({"type": "train_experiment", "params": {"name": "x", "dataset_id": missing, "test_size": 0.5}}).status_code == 422
    assert post({"type": "train_experiment", "params": {"name": "x", "dataset_id": missing, "n_mfcc": 5}}).status_code == 422
    assert post({"type": "train_experiment", "params": {"name": "x", "dataset_id": missing, "model_type": "xgboost"}}).status_code == 422
    assert post({"type": "pipeline", "params": {}}).status_code == 422
    assert post({"type": "pipeline", "params": {"asset_id": asset["id"], "definition": {"nodes": [{"id": "n1"}]}}}).status_code == 422

    # References that do not exist are 404s that name the missing record.
    for body in (
        {"type": "transcribe", "params": {"asset_id": missing}},
        {"type": "classify", "params": {"asset_id": missing}},
        {"type": "batch_analysis", "params": {"asset_ids": [asset["id"], missing], "analyses": ["stats"]}},
        {"type": "train_experiment", "params": {"name": "No dataset", "dataset_id": missing}},
        {"type": "pipeline", "params": {"asset_id": asset["id"], "pipeline_id": missing}},
        {"type": "pipeline", "params": {"asset_id": missing, "pipeline_id": missing}},
    ):
        response = post(body)
        assert response.status_code == 404, (body, response.status_code, response.text)
        assert missing in response.json()["detail"]
    assert client.get(f"/api/jobs/{missing}").status_code == 404
    assert client.get(f"/api/jobs/{missing}/progress").status_code == 404
    assert client.get(f"/api/jobs/{missing}/logs").status_code == 404
    assert client.post(f"/api/jobs/{missing}/cancel").status_code == 404
    assert client.delete(f"/api/jobs/{missing}").status_code == 404

    # Semantically invalid requests discovered after schema validation are 400s.
    no_definition = post({"type": "pipeline", "params": {"asset_id": asset["id"], "name": "No definition"}})
    assert no_definition.status_code == 400 and "Provide a pipeline definition or a pipeline_id" in no_definition.json()["detail"]
    empty_nodes = post({"type": "pipeline", "params": {"asset_id": asset["id"], "definition": {"version": 1, "nodes": []}}})
    assert empty_nodes.status_code == 400 and "at least one node" in empty_nodes.json()["detail"]
    unknown_node = post({"type": "pipeline", "params": {"asset_id": asset["id"], "definition": {"version": 1, "nodes": [{"id": "n1", "type": "teleport", "params": {}}]}}})
    assert unknown_node.status_code == 400 and "Unknown pipeline node type 'teleport'" in unknown_node.json()["detail"]
    bad_language = post({"type": "transcribe", "params": {"asset_id": asset["id"], "language": "xx1"}})
    assert bad_language.status_code == 400 and "language must be a 2-letter ISO code" in bad_language.json()["detail"]
    blank_name = post({"type": "train_experiment", "params": {"name": "   ", "dataset_id": missing}})
    assert blank_name.status_code == 400  # blank names are refused before the dataset lookup
    assert client.get("/api/jobs", params={"status": "bogus"}).status_code == 400
    assert client.get("/api/jobs", params={"type": "bogus"}).status_code == 400
    assert client.get("/api/jobs", params={"limit": 0}).status_code == 422
    assert client.get("/api/jobs", params={"limit": 501}).status_code == 422
    assert client.get(f"/api/jobs/{missing}/logs", params={"limit": 5000}).status_code == 422
    assert client.get("/api/jobs", params={"status": "completed"}).status_code == 200

    # "auto" is stored as automatic language detection, and the job runs (and here fails cleanly,
    # because the test data directory has no installed Whisper model).
    auto = post({"type": "transcribe", "params": {"asset_id": asset["id"], "language": "auto", "model_size": "tiny"}})
    assert auto.status_code == 201, auto.text
    job = auto.json()
    assert job["params"]["language"] is None and job["params"]["model_size"] == "tiny"
    assert job["title"] == "Transcribe 'job_validation_src' (tiny)"
    done = wait_for(client, job["id"])
    assert done["status"] == "failed" and "not installed" in done["error"]
    assert client.get("/api/jobs/stats").json()["counts"]["total"] == 1


# --------------------------------------------------------------------------- real handlers with fake runtimes
def test_real_classify_handler_with_fake_runtime(client, monkeypatch):
    asset = upload_tone(client, freq=440, duration=1.0, name="job_classify_src.wav")
    original = client.get(f"/api/audio/{asset['id']}/file").content
    runs_before = client.get("/api/classification/runs").json()["count"]
    labels = [{"index": i, "mid": f"/m/{i:03d}", "name": f"label_{i}"} for i in range(521)]
    monkeypatch.setattr(classification_service, "_load", lambda: (object(), labels))

    def fake_run(session, waveform):
        scores = np.full((1, 521), 0.01)
        scores[0, 405] = 0.9
        return scores

    monkeypatch.setattr(classification_service, "_run", fake_run)
    created = client.post("/api/jobs", json={"type": "classify", "params": {"asset_id": asset["id"], "top_k": 5, "timeline": True, "window_s": 0.96, "hop_s": 0.48}})
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["type"] == "classify" and job["title"] == "Classify 'job_classify_src'"
    done = wait_for(client, job["id"], ("completed",))
    result = done["result"]
    assert result["model_id"] == "yamnet-onnx" and result["frames_analyzed"] == 1
    assert len(result["top"]) == 5 and result["top"][0]["label"] == "label_405" and result["top"][0]["mid"] == "/m/405"
    assert result["top"][0]["score"] == pytest.approx(0.9) and result["top"][1]["score"] == pytest.approx(0.01)
    # 0-0.96 s and 0.48-1.0 s windows for the 1 s recording.
    assert len(result["timeline"]) == 2
    assert result["timeline"][0]["start"] == 0.0 and result["timeline"][0]["end"] == 0.96
    assert result["timeline"][1]["start"] == 0.48 and result["timeline"][1]["top"]["label"] == "label_405"
    assert client.get("/api/classification/runs").json()["count"] == runs_before + 1
    logs = [line["message"] for line in client.get(f"/api/jobs/{job['id']}/logs").json()["items"]]
    assert "Classifying with YAMNet (clip + timeline)." in logs
    assert "Top label: label_405 (score 0.900; uncalibrated AudioSet score)." in logs
    assert "Analysed 2 timeline window(s)." in logs and logs[-1] == "Job completed."
    assert client.get(f"/api/audio/{asset['id']}/file").content == original


def test_real_classify_handler_cancel_between_windows(client, monkeypatch):
    asset = upload_tone(client, freq=440, duration=5.0, name="job_classify_cancel.wav")
    runs_before = client.get("/api/classification/runs").json()["count"]
    labels = [{"index": i, "mid": f"/m/{i:03d}", "name": f"label_{i}"} for i in range(521)]
    monkeypatch.setattr(classification_service, "_load", lambda: (object(), labels))
    calls = {"n": 0}

    def slow_run(session, waveform):
        calls["n"] += 1
        time.sleep(0.05)
        scores = np.full((1, 521), 0.01)
        scores[0, 3] = 0.8
        return scores

    monkeypatch.setattr(classification_service, "_run", slow_run)
    # 5 s at 16 kHz with a 0.1 s hop is about 50 windows of scoring (~2.5 s), so a cancel lands mid-run.
    created = client.post("/api/jobs", json={"type": "classify", "params": {"asset_id": asset["id"], "top_k": 3, "timeline": True, "window_s": 0.96, "hop_s": 0.1}})
    assert created.status_code == 201, created.text
    job_id = created.json()["id"]
    deadline = time.monotonic() + 20.0
    seen_windows = False
    while time.monotonic() < deadline:
        snapshot = client.get(f"/api/jobs/{job_id}/progress").json()
        if snapshot["status"] == "running" and snapshot["stage"].startswith("Scoring timeline window"):
            seen_windows = True
            break
        time.sleep(0.01)
    assert seen_windows, "classify job never reached the timeline stage"
    assert calls["n"] < 45
    response = client.post(f"/api/jobs/{job_id}/cancel")
    assert response.status_code == 200 and response.json()["cancel_requested"] is True
    done = wait_for(client, job_id)
    assert done["status"] == "cancelled" and done["stage"] == "Cancelled" and done["cancel_requested"] is True
    assert done["result"] is None and done["error"] is None
    assert 0.0 < done["progress"] < 100.0
    logs = client.get(f"/api/jobs/{job_id}/logs").json()["items"]
    assert logs[-1]["level"] == "warn" and logs[-1]["message"] == "Job cancelled by request."
    # A cancelled classification saves nothing.
    assert client.get("/api/classification/runs").json()["count"] == runs_before


def test_real_transcribe_handler_with_fake_model(client, monkeypatch):
    asset = upload_tone(client, freq=440, duration=1.0, name="job_speech_src.wav")
    runs_before = client.get("/api/speech/runs").json()["count"]
    calls: dict = {}

    class FakeModel:
        def transcribe(self, audio, **kwargs):
            calls["samples"] = int(audio.size)
            calls["kwargs"] = kwargs
            segments = [
                SimpleNamespace(id=0, start=0.0, end=0.5, text=" Zdravo ", avg_logprob=-0.25, no_speech_prob=0.02, compression_ratio=1.1, words=[]),
                SimpleNamespace(id=1, start=0.5, end=0.95, text=" svijete ", avg_logprob=-0.3, no_speech_prob=0.03, compression_ratio=1.0, words=[]),
            ]
            info = SimpleNamespace(language="bs", language_probability=0.91, duration=1.0, duration_after_vad=0.95)
            return iter(segments), info

    monkeypatch.setattr(speech_service, "_get_model", lambda size: FakeModel())
    created = client.post("/api/jobs", json={"type": "transcribe", "params": {"asset_id": asset["id"], "model_size": "tiny", "language": "bs", "beam_size": 5, "word_timestamps": False}})
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["type"] == "transcribe" and job["title"] == "Transcribe 'job_speech_src' (tiny)"
    done = wait_for(client, job["id"], ("completed",))
    result = done["result"]
    assert result["text"] == "Zdravo svijete" and len(result["segments"]) == 2
    assert result["segments"][0]["text"] == "Zdravo" and result["segments"][1]["text"] == "svijete" and result["segments"][0]["end"] == 0.5
    assert result["language"] == "bs" and result["model"] == "faster-whisper/tiny" and result["model_size"] == "tiny"
    assert result["language_probability"] == pytest.approx(0.91)
    assert calls["samples"] == 16000 and calls["kwargs"]["language"] == "bs" and calls["kwargs"]["beam_size"] == 5 and calls["kwargs"]["word_timestamps"] is False
    assert client.get("/api/speech/runs").json()["count"] == runs_before + 1
    run = client.get(f"/api/speech/runs/{result['id']}").json()
    assert run["text"] == "Zdravo svijete" and run["language"] == "bs" and len(run["segments"]) == 2
    logs = [line["message"] for line in client.get(f"/api/jobs/{job['id']}/logs").json()["items"]]
    assert "Transcribing with faster-whisper/tiny (language: bs, beam 5)." in logs
    assert "Transcribed 2 segment(s); detected language: bs." in logs and logs[-1] == "Job completed."


def test_real_transcribe_handler_cancel_mid_decode(client, monkeypatch):
    asset = upload_tone(client, freq=440, duration=1.0, name="job_speech_cancel.wav")
    runs_before = client.get("/api/speech/runs").json()["count"]
    yielded = {"n": 0}

    class SlowModel:
        def transcribe(self, audio, **kwargs):
            def stream():
                for i in range(100):
                    time.sleep(0.1)
                    yielded["n"] += 1
                    end = min(0.99, (i + 1) * 0.009)
                    yield SimpleNamespace(id=i, start=max(0.0, end - 0.009), end=end, text=f"word{i}", avg_logprob=-0.2, no_speech_prob=0.01, compression_ratio=1.0, words=[])

            info = SimpleNamespace(language="en", language_probability=0.95, duration=1.0, duration_after_vad=1.0)
            return stream(), info

    monkeypatch.setattr(speech_service, "_get_model", lambda size: SlowModel())
    created = client.post("/api/jobs", json={"type": "transcribe", "params": {"asset_id": asset["id"], "model_size": "tiny", "language": "auto"}})
    assert created.status_code == 201, created.text
    job = created.json()
    job_id = job["id"]
    assert job["params"]["language"] is None  # "auto" is stored as automatic language detection
    deadline = time.monotonic() + 20.0
    reached = False
    while time.monotonic() < deadline:
        snapshot = client.get(f"/api/jobs/{job_id}/progress").json()
        if snapshot["status"] == "running" and snapshot["stage"] == "Transcribing":
            reached = True
            break
        time.sleep(0.01)
    assert reached, "transcribe job never reached the Transcribing stage"
    assert yielded["n"] < 50
    assert client.post(f"/api/jobs/{job_id}/cancel").json()["cancel_requested"] is True
    done = wait_for(client, job_id)
    assert done["status"] == "cancelled" and done["stage"] == "Cancelled" and done["cancel_requested"] is True
    assert done["result"] is None and done["error"] is None
    assert 0.0 < done["progress"] < 100.0
    # Nothing was saved for the cancelled transcription.
    assert client.get("/api/speech/runs").json()["count"] == runs_before
    logs = client.get(f"/api/jobs/{job_id}/logs").json()["items"]
    assert logs[-1]["message"] == "Job cancelled by request." and logs[-1]["level"] == "warn"


# --------------------------------------------------------------------------- training + batch analysis
def test_background_training_job(client):
    dataset = client.post("/api/ml/datasets/synthetic", json={"name": "Job training set", "samples_per_class": 8, "seed": 7})
    assert dataset.status_code == 201, dataset.text
    data = dataset.json()
    assert data["item_count"] == 32 and data["label_count"] == 4
    experiments_before = client.get("/api/ml/experiments").json()["count"]
    runs_before = client.get("/api/jobs/stats").json()["counts"]["total"]

    created = client.post("/api/jobs", json={"type": "train_experiment", "params": {"name": "Background logistic", "dataset_id": data["id"], "model_type": "logistic_regression", "test_size": 0.25, "validation_size": 0.25, "random_state": 7, "n_mfcc": 20}})
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["type"] == "train_experiment"
    assert job["title"] == "Train 'Background logistic' (logistic_regression)"
    done = wait_for(client, job["id"], ("completed",), timeout=90.0)
    result = done["result"]
    assert result["status"] == "completed" and result["name"] == "Background logistic" and result["config"]["dataset_id"] == data["id"]
    assert result["results"]["test"]["accuracy"] == 1.0 and result["results"]["test_is_held_out"] is True
    assert result["results"]["dataset_items"] == 32
    assert result["artifact_path"] and result["config"]["artifact"] == result["artifact_path"]
    artifact = config.DATA_DIR / result["artifact_path"]
    assert artifact.is_file() and artifact.name == "model.joblib"
    # The same artifact is downloadable through the normal experiments API.
    download = client.get(f"/api/ml/experiments/{result['id']}/artifact")
    assert download.status_code == 200 and len(download.content) > 0
    listed = client.get("/api/ml/experiments").json()
    assert listed["count"] == experiments_before + 1 and listed["items"][0]["id"] == result["id"]
    logs = [line["message"] for line in client.get(f"/api/jobs/{job['id']}/logs").json()["items"]]
    assert any(m.startswith(f"Experiment {result['id']} saved. Held-out test accuracy 100.0%") for m in logs)
    assert any("Training logistic_regression on dataset" in m for m in logs)
    assert logs[-1] == "Job completed."
    assert client.get("/api/jobs/stats").json()["counts"]["total"] == runs_before + 1


def test_batch_analysis_job(client):
    first = upload_tone(client, freq=440, duration=1.0, name="job_batch_a.wav")
    second = upload_tone(client, freq=880, duration=1.0, name="job_batch_b.wav")
    first_bytes = client.get(f"/api/audio/{first['id']}/file").content
    second_bytes = client.get(f"/api/audio/{second['id']}/file").content
    assets_before = client.get("/api/audio").json()["count"]
    analyses = ["stats", "spectrum", "features", "segments"]
    created = client.post("/api/jobs", json={"type": "batch_analysis", "params": {"asset_ids": [first["id"], second["id"]], "analyses": analyses}})
    assert created.status_code == 201, created.text
    job = created.json()
    assert job["title"] == "Batch analysis: 2 recordings (stats, spectrum, features, segments)"
    done = wait_for(client, job["id"], ("completed",), timeout=60.0)
    result = done["result"]
    summary = result["summary"]
    assert summary == {
        "assets": 2, "analyses": analyses, "steps_ok": 8, "steps_failed": 0,
        "assets_ok": 2, "assets_with_errors": 0, "note": summary["note"],
    }
    assert "never modified" in summary["note"]
    items = result["items"]
    assert [item["asset_id"] for item in items] == [first["id"], second["id"]]
    for item in items:
        assert item["ok"] is True and item["errors"] == {}
        assert set(item["analyses"]) == set(analyses)
        assert item["analyses"]["stats"]["overall"]["rms"] > 0
        spectrum = item["analyses"]["spectrum"]
        assert spectrum["peaks"] and "freqs" not in spectrum and spectrum["frequency_resolution_hz"] > 0
        assert len(item["analyses"]["features"]["mfcc"]) == 20
        assert item["analyses"]["features"]["frames"] > 0 and "centroid_series" not in item["analyses"]["features"]
        assert item["analyses"]["segments"]["count"] >= 1 and len(item["analyses"]["segments"]["segments"]) == item["analyses"]["segments"]["count"]
    # Batch analysis is read-only: originals are byte-identical and no new assets were created.
    assert client.get(f"/api/audio/{first['id']}/file").content == first_bytes
    assert client.get(f"/api/audio/{second['id']}/file").content == second_bytes
    assert client.get("/api/audio").json()["count"] == assets_before
    logs = [line["message"] for line in client.get(f"/api/jobs/{job['id']}/logs").json()["items"]]
    assert logs[1] == "Batch analysis of 2 recording(s) with: stats, spectrum, features, segments."
    assert "job_batch_a: spectrum ok" in logs and "job_batch_b: segments ok" in logs
    assert "Batch finished: 2/2 recording(s) fully analysed, 0 step failure(s)." in logs
    assert logs[-1] == "Job completed."
    assert done["progress"] == 100.0 and done["stage"] == "Completed"


# --------------------------------------------------------------------------- retry
def test_retry_failed_job_creates_new_job_with_same_parameters(client):
    asset = upload_tone(client, freq=310, duration=1.0, name="job_retry_src.wav")
    runs_before = client.get("/api/pipelines/runs").json()["count"]
    created = create_pipeline_job(client, asset["id"], BAD_NODES, name="Retry me")
    assert created.status_code == 201, created.text
    failed = wait_for(client, created.json()["id"], ("failed",))

    retried = client.post(f"/api/jobs/{failed['id']}/retry")
    assert retried.status_code == 201, retried.text
    again = retried.json()
    assert again["id"] != failed["id"]
    assert again["type"] == failed["type"] == "pipeline"
    assert again["title"] == failed["title"] == "Pipeline 'Retry me' on '" + asset["name"] + "'"
    assert failed["title"] == "Pipeline 'Retry me' on 'job_retry_src'"
    assert again["status"] in ("pending", "running") and again["error"] is None and again["progress"] == 0.0
    assert again["created_at"] >= failed["created_at"]
    detail = client.get(f"/api/jobs/{again['id']}").json()
    assert detail["params"] == failed["params"]

    # The retry is a brand-new job; the failed original keeps its history untouched.
    still = client.get(f"/api/jobs/{failed['id']}").json()
    assert still["status"] == "failed" and still["finished_at"] == failed["finished_at"] and still["error"] == failed["error"]
    assert client.get("/api/jobs").json()["total"] == 2

    # Stored parameters are reused verbatim, so the same broken node fails again with the same error.
    failed_again = wait_for(client, again["id"], ("failed",))
    assert failed_again["error"] == failed["error"]
    assert failed_again["attempts"] == 1 and failed_again["finished_at"] is not None
    # The retry ran as its own pipeline run, so the run history holds one failed record per attempt.
    runs = client.get("/api/pipelines/runs").json()
    assert runs["count"] == runs_before + 2
    newest = runs["items"][:2]
    assert all(run["status"] == "failed" and run["error"] == failed["error"] for run in newest)
    assert newest[0]["id"] != newest[1]["id"]
    logs = [line["message"] for line in client.get(f"/api/jobs/{again['id']}/logs").json()["items"]]
    assert logs and logs[-1] == "Job failed: " + failed["error"]

    # Finished jobs stay retryable as often as needed; every retry gets its own id.
    third = client.post(f"/api/jobs/{failed['id']}/retry")
    assert third.status_code == 201, third.text
    assert third.json()["id"] not in (failed["id"], again["id"])
    wait_for(client, third.json()["id"], ("failed",))


def test_retry_rejects_active_jobs_and_duplicate_active_retry(client, monkeypatch):
    asset = upload_tone(client, freq=320, duration=1.0, name="job_retry_active.wav")
    assert client.put("/api/jobs/workers", json={"workers": 1}).status_code == 200
    gate = Gate()
    monkeypatch.setitem(job_engine.HANDLERS, "pipeline", _slow_handler(gate))
    try:
        first = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Active one").json()
        assert gate.started.wait(15.0), "the slow handler never started"
        queued = create_pipeline_job(client, asset["id"], GOOD_NODES, name="Queued one").json()
        assert queued["status"] == "pending"

        # Neither a pending nor a running job can be retried.
        pending_conflict = client.post(f"/api/jobs/{queued['id']}/retry")
        assert pending_conflict.status_code == 409, pending_conflict.text
        assert pending_conflict.json()["code"] == "job_conflict"
        assert "pending" in pending_conflict.json()["detail"] and queued["id"] in pending_conflict.json()["detail"]
        running_conflict = client.post(f"/api/jobs/{first['id']}/retry")
        assert running_conflict.status_code == 409 and running_conflict.json()["code"] == "job_conflict"
        assert "running" in running_conflict.json()["detail"]

        # Cancel the queued job, then the running one, so the worker is free for a retry.
        assert client.post(f"/api/jobs/{queued['id']}/cancel").status_code == 200
        assert client.post(f"/api/jobs/{first['id']}/cancel").status_code == 200
        cancelled = wait_for(client, first["id"], ("cancelled",))
        assert client.get("/api/jobs", params={"status": "active"}).json()["total"] == 0

        # A cancelled job can be retried; the new copy is picked up by the engine.
        retried = client.post(f"/api/jobs/{cancelled['id']}/retry")
        assert retried.status_code == 201, retried.text
        again = retried.json()
        assert again["id"] != cancelled["id"] and again["title"] == cancelled["title"]
        deadline = time.monotonic() + 15.0
        state = ""
        while time.monotonic() < deadline:
            state = client.get(f"/api/jobs/{again['id']}").json()["status"]
            if state == "running":
                break
            time.sleep(0.02)
        assert state == "running", "the retried job was never picked up"

        # Retrying the same finished job again while its retry is still active is a duplicate (409).
        duplicate = client.post(f"/api/jobs/{cancelled['id']}/retry")
        assert duplicate.status_code == 409, duplicate.text
        assert duplicate.json()["code"] == "job_duplicate" and duplicate.json()["job_id"] == again["id"]
        assert client.get("/api/jobs").json()["total"] == 3

        # Once the retry has finished, the same job can be retried again and runs to completion.
        gate.release.set()
        done = wait_for(client, again["id"], ("completed",))
        assert done["status"] == "completed" and done["result"] == {"slow": True}
        third = client.post(f"/api/jobs/{cancelled['id']}/retry")
        assert third.status_code == 201, third.text
        done_again = wait_for(client, third.json()["id"], ("completed",))
        assert done_again["status"] == "completed" and done_again["result"] == {"slow": True}
    finally:
        gate.release.set()
        assert client.put("/api/jobs/workers", json={"workers": 2}).status_code == 200


def test_retry_unknown_job_and_missing_inputs(client):
    missing = client.post("/api/jobs/does-not-exist/retry")
    assert missing.status_code == 404
    assert missing.json()["code"] == "not_found" and "was not found" in missing.json()["detail"]

    asset = upload_tone(client, freq=330, duration=1.0, name="job_retry_saved.wav")
    saved = client.post("/api/pipelines", json={"name": "Retry saved chain", "description": "", "definition": {"version": 1, "nodes": GOOD_NODES}})
    assert saved.status_code == 201, saved.text
    pipeline_id = saved.json()["id"]
    created = client.post("/api/jobs", json={"type": "pipeline", "params": {"asset_id": asset["id"], "pipeline_id": pipeline_id}})
    assert created.status_code == 201, created.text
    done = wait_for(client, created.json()["id"], ("completed",))
    assert done["has_result"] is True and done["params"]["pipeline_id"] == pipeline_id and done["params"]["definition"] is None

    # The completed run exported one derived recording; a retry must not add another.
    assets_before = client.get("/api/audio").json()["count"]
    assert assets_before >= 2

    # Delete the saved pipeline the job referenced, then try to retry the completed job.
    assert client.delete(f"/api/pipelines/{pipeline_id}").status_code == 200
    gone = client.post(f"/api/jobs/{done['id']}/retry")
    assert gone.status_code == 404, gone.text
    body = gone.json()
    assert body["code"] == "not_found"
    assert body["detail"].startswith(f"Cannot retry job '{done['id']}': ")
    assert pipeline_id in body["detail"]
    # The failed retry queued nothing and left the finished job as it was.
    assert client.get("/api/jobs").json()["total"] == 1
    assert client.get(f"/api/jobs/{done['id']}").json()["status"] == "completed"
    assert client.get("/api/audio").json()["count"] == assets_before

