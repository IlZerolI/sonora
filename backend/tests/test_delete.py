"""Delete endpoints: recordings (with derived versions and attached runs), datasets, experiments and downloaded models."""
from __future__ import annotations

import json
import shutil
import uuid

from conftest import upload_tone

from app import config
from app.db import db, utcnow


def _insert_run(kind: str, asset_id: str) -> str:
    run_id = uuid.uuid4().hex[:12]
    with db() as conn:
        if kind == "speech":
            conn.execute(
                "INSERT INTO speech_runs (id, asset_id, model, language, language_probability, duration, segments_json, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (run_id, asset_id, "faster-whisper/tiny", "en", 0.9, 1.0, "[]", "hello", utcnow()),
            )
        else:
            conn.execute(
                "INSERT INTO classification_runs (id, asset_id, model, results_json, created_at) VALUES (?, ?, ?, ?, ?)",
                (run_id, asset_id, "yamnet", json.dumps({"top": []}), utcnow()),
            )
    return run_id


def _insert_job(job_type: str, title: str, params: dict, status: str = "pending") -> str:
    job_id = uuid.uuid4().hex[:12]
    with db() as conn:
        conn.execute(
            "INSERT INTO jobs (id, type, title, params_json, status, progress, stage, created_at) VALUES (?, ?, ?, ?, ?, 0, 'Queued', ?)",
            (job_id, job_type, title, json.dumps(params), status, utcnow()),
        )
    return job_id


def _set_job_status(job_id: str, status: str) -> None:
    with db() as conn:
        conn.execute("UPDATE jobs SET status = ? WHERE id = ?", (status, job_id))


def _gain(client, asset_id: str, gain_db: float):
    response = client.post(f"/api/audio/{asset_id}/process", json={"operations": [{"op": "gain", "params": {"gain_db": gain_db}}]})
    assert response.status_code == 200, response.text
    return response.json()["asset"]


def test_delete_recording_removes_derived_versions_and_attached_runs(client):
    original = upload_tone(client, freq=440, duration=1.0, name="delete_root.wav")
    child = _gain(client, original["id"], -3)
    grandchild = _gain(client, child["id"], -2)
    unrelated = upload_tone(client, freq=660, duration=1.0, name="delete_other.wav")

    _insert_run("speech", original["id"])
    _insert_run("speech", child["id"])
    _insert_run("classification", grandchild["id"])
    unrelated_run = _insert_run("classification", unrelated["id"])

    response = client.delete(f"/api/audio/{original['id']}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["deleted"] is True
    assert body["id"] == original["id"] and body["name"] == original["name"]
    assert body["assets_deleted"] == 3
    assert set(body["deleted_asset_ids"]) == {original["id"], child["id"], grandchild["id"]}
    assert body["speech_runs_deleted"] == 2
    assert body["classification_runs_deleted"] == 1
    assert body["freed_bytes"] > 0 and body["files_missing"] == 0

    for asset in (original, child, grandchild):
        assert client.get(f"/api/audio/{asset['id']}").status_code == 404
        assert not (config.DATA_DIR / asset["path"]).exists()
    # An unrelated recording and its classification run are untouched.
    assert client.get(f"/api/audio/{unrelated['id']}").status_code == 200
    assert client.get(f"/api/audio/{unrelated['id']}/file").status_code == 200
    with db() as conn:
        remaining_speech = conn.execute("SELECT COUNT(*) AS n FROM speech_runs WHERE asset_id IN (?, ?)", (original["id"], child["id"])).fetchone()["n"]
        remaining_classification = conn.execute("SELECT COUNT(*) AS n FROM classification_runs WHERE asset_id = ?", (grandchild["id"],)).fetchone()["n"]
        assert conn.execute("SELECT COUNT(*) AS n FROM classification_runs WHERE id = ?", (unrelated_run,)).fetchone()["n"] == 1
    assert remaining_speech == 0 and remaining_classification == 0
    assert client.delete(f"/api/audio/{original['id']}").status_code == 404


def test_delete_recording_is_refused_while_an_active_job_uses_it(client):
    asset = upload_tone(client, name="delete_busy.wav")
    job_id = _insert_job("classify", "Classify 'delete_busy'", {"asset_id": asset["id"]}, status="running")
    try:
        refused = client.delete(f"/api/audio/{asset['id']}")
        assert refused.status_code == 409
        body = refused.json()
        assert body["code"] == "resource_in_use"
        assert body["job_ids"] == [job_id]
        assert "active job" in body["detail"] and job_id in body["detail"]
        assert client.get(f"/api/audio/{asset['id']}").status_code == 200

        # Once the job is finished it no longer blocks, and its history row survives the delete.
        _set_job_status(job_id, "failed")
        deleted = client.delete(f"/api/audio/{asset['id']}")
        assert deleted.status_code == 200, deleted.text
        with db() as conn:
            assert conn.execute("SELECT COUNT(*) AS n FROM jobs WHERE id = ?", (job_id,)).fetchone()["n"] == 1
            assert conn.execute("SELECT COUNT(*) AS n FROM assets WHERE id = ?", (asset["id"],)).fetchone()["n"] == 0
    finally:
        client.delete(f"/api/jobs/{job_id}")


def test_dataset_and_experiment_delete_with_reference_guard(client):
    created = client.post("/api/ml/datasets/synthetic", json={"name": "Delete guard dataset", "description": "delete endpoint test", "samples_per_class": 8, "seed": 5})
    assert created.status_code == 201, created.text
    dataset = created.json()
    folder = config.DATASET_DIR / dataset["id"]
    assert folder.is_dir()

    trained = client.post(
        "/api/ml/experiments",
        json={"name": "Delete guard model", "dataset_id": dataset["id"], "model_type": "logistic_regression", "test_size": 0.25, "validation_size": 0.25, "random_state": 3},
    )
    assert trained.status_code == 201, trained.text
    experiment = trained.json()
    assert experiment["status"] == "completed"
    artifact_dir = config.EXPERIMENT_DIR / experiment["id"]
    assert (artifact_dir / "model.joblib").is_file() and (artifact_dir / "config.json").is_file()

    # A dataset that an experiment was trained on cannot be deleted; the 409 names the experiment.
    refused = client.delete(f"/api/ml/datasets/{dataset['id']}")
    assert refused.status_code == 409
    body = refused.json()
    assert body["code"] == "resource_in_use"
    assert body["experiment_ids"] == [experiment["id"]] and body["experiment_count"] == 1
    assert "Delete guard model" in body["detail"] and "Delete those experiments" in body["detail"]
    assert folder.is_dir()
    assert client.get(f"/api/ml/datasets/{dataset['id']}").status_code == 200

    # Deleting the experiment removes its artifact folder but keeps the dataset.
    removed = client.delete(f"/api/ml/experiments/{experiment['id']}")
    assert removed.status_code == 200, removed.text
    assert removed.json()["deleted"] is True and removed.json()["freed_bytes"] > 0
    assert not artifact_dir.exists()
    assert client.get(f"/api/ml/experiments/{experiment['id']}").status_code == 404
    assert client.get(f"/api/ml/experiments/{experiment['id']}/artifact").status_code == 404
    assert client.get(f"/api/ml/datasets/{dataset['id']}").status_code == 200
    assert client.delete(f"/api/ml/experiments/{experiment['id']}").status_code == 404

    # Now the dataset can go: the folder (clips, cached features) and the record disappear together.
    deleted = client.delete(f"/api/ml/datasets/{dataset['id']}")
    assert deleted.status_code == 200, deleted.text
    payload = deleted.json()
    assert payload["deleted"] is True and payload["freed_bytes"] > 0
    assert payload["files_removed"] >= 32
    assert not folder.exists()
    assert client.get(f"/api/ml/datasets/{dataset['id']}").status_code == 404
    assert all(item["id"] != dataset["id"] for item in client.get("/api/ml/datasets").json()["items"])
    assert client.delete(f"/api/ml/datasets/{dataset['id']}").status_code == 404


def test_delete_failed_experiment_without_artifact(client):
    with db() as conn:
        conn.execute(
            "INSERT INTO experiments (id, name, dataset_id, config_json, results_json, artifact_path, status, created_at) VALUES (?, ?, ?, ?, ?, NULL, 'failed', ?)",
            ("fa11ed000001", "Failed run without artifact", "000000000000", "{}", '{"error": "boom"}', utcnow()),
        )
    response = client.delete("/api/ml/experiments/fa11ed000001")
    assert response.status_code == 200, response.text
    assert response.json()["deleted"] is True and response.json()["freed_bytes"] == 0
    assert client.get("/api/ml/experiments/fa11ed000001").status_code == 404


def test_dataset_delete_is_refused_while_a_training_job_is_active(client):
    created = client.post("/api/ml/datasets/synthetic", json={"name": "Busy dataset", "samples_per_class": 8, "seed": 6})
    assert created.status_code == 201, created.text
    dataset = created.json()
    folder = config.DATASET_DIR / dataset["id"]
    job_id = _insert_job(
        "train_experiment",
        "Train 'Busy training' (logistic_regression)",
        {"name": "Busy training", "dataset_id": dataset["id"], "model_type": "logistic_regression"},
        status="pending",
    )
    try:
        refused = client.delete(f"/api/ml/datasets/{dataset['id']}")
        assert refused.status_code == 409
        assert refused.json()["code"] == "resource_in_use" and refused.json()["job_ids"] == [job_id]
        assert "active training job" in refused.json()["detail"]
        assert folder.is_dir()

        _set_job_status(job_id, "cancelled")
        deleted = client.delete(f"/api/ml/datasets/{dataset['id']}")
        assert deleted.status_code == 200, deleted.text
        assert not folder.exists()
    finally:
        client.delete(f"/api/jobs/{job_id}")


def test_uninstall_whisper_and_yamnet_models(client):
    # Nothing is installed in the isolated data directory.
    assert client.delete("/api/speech/models/tiny").status_code == 404
    assert client.delete("/api/speech/models/giant").status_code == 400

    whisper_root = config.MODEL_DIR / "whisper"
    tiny = whisper_root / "tiny"
    tiny.mkdir(parents=True, exist_ok=True)
    (tiny / "model.bin").write_bytes(b"\x00" * (256 * 1024))
    (tiny / "config.json").write_text("{}", encoding="utf-8")
    keep = whisper_root / "keep.txt"
    keep.write_text("not a model folder", encoding="utf-8")
    try:
        status = client.get("/api/speech/status").json()
        assert next(m for m in status["models"] if m["id"] == "tiny")["installed"] is True
        assert client.delete("/api/speech/models/base").status_code == 404

        removed = client.delete("/api/speech/models/tiny")
        assert removed.status_code == 200, removed.text
        body = removed.json()
        assert body["uninstalled"] is True and body["size"] == "tiny" and body["freed_mb"] > 0
        assert next(m for m in body["status"]["models"] if m["id"] == "tiny")["installed"] is False
        assert not tiny.exists() and keep.is_file()
        assert client.delete("/api/speech/models/tiny").status_code == 404
    finally:
        shutil.rmtree(tiny, ignore_errors=True)
        keep.unlink(missing_ok=True)

    assert client.delete("/api/classification/models").status_code == 404
    yamnet = config.MODEL_DIR / "yamnet"
    yamnet.mkdir(parents=True, exist_ok=True)
    (yamnet / "yamnet.onnx").write_bytes(b"\x01" * (256 * 1024))
    (yamnet / "yamnet_class_map.csv").write_text("index,mid,display_name\n", encoding="utf-8")
    (yamnet / "meta.json").write_text("{}", encoding="utf-8")
    try:
        removed = client.delete("/api/classification/models")
        assert removed.status_code == 200, removed.text
        body = removed.json()
        assert body["uninstalled"] is True and body["freed_mb"] > 0 and body["status"]["installed"] is False
        assert not yamnet.exists()
        assert client.delete("/api/classification/models").status_code == 404
    finally:
        shutil.rmtree(yamnet, ignore_errors=True)