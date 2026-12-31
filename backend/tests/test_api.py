"""End-to-end API tests using synthetic WAV fixtures (not real-world recordings)."""
from __future__ import annotations

import io
import zipfile

import numpy as np
import pytest

from conftest import sine, upload_tone, wav_bytes


def test_health_and_system(client):
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"
    system = client.get("/api/system")
    assert system.status_code == 200
    body = system.json()
    assert body["local_first"] is True
    assert "ffmpeg" in body["runtime"]
    assert body["limits"]["max_upload_mb"] == 20
    assert body["privacy"]["processing"].startswith("Audio is decoded")


def test_full_audio_analysis_and_export_workflow(client):
    asset = upload_tone(client, freq=440, duration=1.0, name="e2e_440.wav")
    asset_id = asset["id"]
    assert asset["kind"] == "original"
    assert asset["sample_rate"] == 16000
    assert asset["channels"] == 1
    assert asset["bit_depth"] == 16
    assert asset["format"].upper() == "WAV"

    detail = client.get(f"/api/audio/{asset_id}").json()
    assert abs(detail["stats"]["overall"]["peak"] - 0.5) < 0.01
    assert detail["stats"]["overall"]["clipped_samples"] == 0

    waveform = client.get(f"/api/audio/{asset_id}/waveform?buckets=128").json()
    assert waveform["buckets"] == 128
    assert len(waveform["channels"]) == 1
    assert len(waveform["channels"][0]["min"]) == 128
    assert min(waveform["channels"][0]["min"]) < -0.4
    assert max(waveform["channels"][0]["max"]) > 0.4

    spectrum = client.get(f"/api/audio/{asset_id}/spectrum").json()
    assert abs(spectrum["peaks"][0]["frequency_hz"] - 440) < 1.5
    assert spectrum["unit"] == "dBFS"

    spectrogram = client.get(f"/api/audio/{asset_id}/spectrogram?n_fft=512&hop_length=128&scale=mel&n_mels=48&width=200&height=60").json()
    assert spectrogram["scale"] == "mel"
    assert spectrogram["display_shape"][0] <= 60
    assert spectrogram["display_shape"][1] <= 200
    assert spectrogram["hop_adjusted"] is False
    assert spectrogram["times"][-1] == pytest.approx(1.0, abs=1e-3)

    features = client.get(f"/api/audio/{asset_id}/features?n_fft=1024&hop_length=256").json()
    assert abs(features["spectral"]["centroid_hz"]["mean"] - 440) < 5
    assert len(features["mfcc"]) == 20

    original_file = client.get(f"/api/audio/{asset_id}/file")
    assert original_file.status_code == 200
    assert original_file.content[:4] == b"RIFF"

    # Filter design preview: effective (zero-phase) low-pass response.
    response = client.post(
        f"/api/audio/{asset_id}/filter-response",
        json={"family": "iir", "type": "lowpass", "cutoff_hz": 1000, "order": 2, "zero_phase": True, "n_points": 200},
    )
    assert response.status_code == 200, response.text
    fr = response.json()
    assert fr["sample_rate"] == 16000 and len(fr["freqs"]) == 200
    assert fr["spec"]["zero_phase"] is True
    near_cutoff = min(range(len(fr["freqs"])), key=lambda i: abs(fr["freqs"][i] - 1000))
    assert fr["magnitude_db"][near_cutoff] == pytest.approx(-6.02, abs=1.5)
    bad_response = client.post(
        f"/api/audio/{asset_id}/filter-response",
        json={"family": "iir", "type": "lowpass", "cutoff_hz": 99999, "order": 4},
    )
    assert bad_response.status_code == 400

    processed = client.post(
        f"/api/audio/{asset_id}/process",
        json={
            "name": "E2E low-pass",
            "operations": [
                {"op": "filter", "params": {"family": "iir", "type": "lowpass", "cutoff_hz": 800, "order": 4}},
                {"op": "normalize", "params": {"target_dbfs": -1.0}},
            ],
        },
    )
    assert processed.status_code == 200, processed.text
    body = processed.json()
    out = body["asset"]
    assert out["id"] != asset_id
    assert out["kind"] == "processed"
    assert out["parent_id"] == asset_id
    assert out["operation"] == "filter -> normalize"
    # Original asset record remains untouched and still has its original peak.
    original_again = client.get(f"/api/audio/{asset_id}").json()
    assert abs(original_again["stats"]["overall"]["peak"] - 0.5) < 0.01
    # Processed audio is normalized to -1 dBFS (filtered 440 Hz tone passes the 800 Hz low-pass).
    assert out["sample_rate"] == 16000
    assert body["comparison"]["processed"]["peak_dbfs"] == pytest.approx(-1.0, abs=0.05)
    assert body["steps"][0]["ok"] is True and body["steps"][1]["ok"] is True
    # Export link downloads a valid new WAV file.
    download = client.get(f"/api/audio/{out['id']}/file?download=1")
    assert download.status_code == 200
    assert download.content[:4] == b"RIFF"
    assert "attachment" in download.headers.get("content-disposition", "").lower()
    # The processed asset can be analyzed again.
    assert client.get(f"/api/audio/{out['id']}/waveform").status_code == 200
    assert client.get("/api/audio").json()["count"] >= 2


def test_invalid_requests_return_clear_errors(client):
    bad_ext = client.post("/api/audio", files={"file": ("notes.txt", b"hello", "text/plain")})
    assert bad_ext.status_code == 400
    assert "Unsupported file type" in bad_ext.json()["detail"]
    empty = client.post("/api/audio", files={"file": ("empty.wav", b"", "audio/wav")})
    assert empty.status_code == 400
    missing = client.get("/api/audio/does-not-exist")
    assert missing.status_code == 404
    asset = upload_tone(client, name="invalid_filter.wav")
    bad = client.post(f"/api/audio/{asset['id']}/process", json={"operations": [{"op": "filter", "params": {"family": "iir", "type": "lowpass", "cutoff_hz": 99999, "order": 4}}]})
    assert bad.status_code == 400
    assert "failed" in bad.json()["detail"].lower()
    bad_spectrogram = client.get(f"/api/audio/{asset['id']}/spectrogram?scale=invalid")
    assert bad_spectrogram.status_code == 400
    bad_op = client.post(f"/api/audio/{asset['id']}/process", json={"operations": [{"op": "reverb", "params": {}}]})
    assert bad_op.status_code == 400


def test_pipeline_success_failure_and_save_reload(client):
    asset = upload_tone(client, freq=300, duration=1.2, name="pipeline_source.wav")
    definition = {
        "version": 1,
        "nodes": [
            {"id": "n1", "type": "resample", "params": {"target_sample_rate": 8000}},
            {"id": "n2", "type": "channels", "params": {"mode": "mono"}},
            {"id": "n3", "type": "filter", "params": {"family": "iir", "type": "highpass", "cutoff_hz": 100, "order": 4}},
            {"id": "n4", "type": "segment", "params": {"threshold_dbfs": -40, "min_silence_s": 0.15}},
            {"id": "n5", "type": "extract_features", "params": {"n_mfcc": 20}},
            {"id": "n6", "type": "export", "params": {}},
        ],
    }
    saved = client.post("/api/pipelines", json={"name": "E2E chain", "description": "synthetic test pipeline", "definition": definition})
    assert saved.status_code == 201, saved.text
    pipeline_id = saved.json()["id"]
    reloaded = client.get(f"/api/pipelines/{pipeline_id}").json()
    assert reloaded["definition"]["nodes"] == definition["nodes"]

    run = client.post("/api/pipelines/run", json={"asset_id": asset["id"], "pipeline_id": pipeline_id})
    assert run.status_code == 200, run.text
    body = run.json()
    assert body["status"] == "completed", body.get("error")
    assert [log["status"] for log in body["logs"]] == ["ok"] * 6
    assert body["analysis"]["features"]["dimension"] == 49
    assert body["analysis"]["segments"] is not None and len(body["analysis"]["segments"]) == 1
    assert body["output_asset"]["kind"] == "pipeline"
    assert body["output_asset"]["sample_rate"] == 8000
    assert client.get(f"/api/audio/{body['output_asset']['id']}/file").status_code == 200

    # A classification node fails clearly when YAMNet is not installed in the isolated test data dir.
    failing_def = {"nodes": [{"id": "f1", "type": "classify", "params": {"top_k": 3}}, {"id": "f2", "type": "export", "params": {}}]}
    failed = client.post("/api/pipelines/run", json={"asset_id": asset["id"], "definition": failing_def})
    assert failed.status_code == 200
    failed_body = failed.json()
    assert failed_body["status"] == "failed"
    assert failed_body["logs"][0]["status"] == "error"
    assert "YAMNet model is not installed" in failed_body["error"]
    assert failed_body["logs"][1]["status"] == "skipped"
    assert failed_body["output_asset"] is None

    # Unknown node type is rejected at save time.
    bad_save = client.post("/api/pipelines", json={"name": "Bad", "definition": {"nodes": [{"id": "x", "type": "magic", "params": {}}]}})
    assert bad_save.status_code == 400


def test_optional_models_report_unavailable_without_downloading(client):
    speech = client.get("/api/speech/status").json()
    assert speech["id"] == "faster-whisper"
    assert speech["installed"] is False
    assert all(m["installed"] is False for m in speech["models"])
    assert speech["languages"][0] == "bs"
    missing = client.post("/api/speech/transcribe/whatever", json={"model_size": "tiny"})
    assert missing.status_code == 409
    assert "not installed" in missing.json()["detail"]

    classification = client.get("/api/classification/status").json()
    assert classification["installed"] is False
    assert classification["labels_count"] == 0
    assert classification["size_mb_approx"] == 16
    missing_cls = client.post("/api/classification/classify/whatever", json={})
    assert missing_cls.status_code == 409
    assert "not installed" in missing_cls.json()["detail"]


def test_dataset_zip_import_and_training_api(client):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        rows = ["path,label"]
        for label, freq in (("low", 200), ("high", 2000)):
            for i in range(3):
                name = f"clips/{label}_{i}.wav"
                archive.writestr(name, wav_bytes(sine(freq, 0.3, 16000, 0.4), 16000))
                rows.append(f"{name},{label}")
        archive.writestr("manifest.csv", "\n".join(rows) + "\n")
    imported = client.post("/api/ml/datasets/import", files={"file": ("mini_dataset.zip", buffer.getvalue(), "application/zip")}, data={"name": "Mini zip", "description": "synthetic zip fixture"})
    assert imported.status_code == 201, imported.text
    dataset = imported.json()
    assert dataset["item_count"] == 6
    assert dataset["label_count"] == 2
    assert dataset["source"] == "zip:mini_dataset.zip"
    assert {c["label"] for c in dataset["class_distribution"]} == {"low", "high"}
    assert len(dataset["items"]) == 6
    stored = client.get(f"/api/ml/datasets/{dataset['id']}").json()
    assert stored["items"][0]["path"].startswith("audio/clips/")

    experiment = client.post(
        "/api/ml/experiments",
        json={"name": "API SVM", "dataset_id": dataset["id"], "model_type": "svm_rbf", "test_size": 0.34, "validation_size": 0.33, "random_state": 3},
    )
    assert experiment.status_code == 201, experiment.text
    body = experiment.json()
    assert body["status"] == "completed"
    assert body["results"]["test"]["accuracy"] >= 0.0
    assert body["results"]["labels"] == ["high", "low"]
    artifact = client.get(f"/api/ml/experiments/{body['id']}/artifact")
    assert artifact.status_code == 200
    assert len(artifact.content) > 100


def test_bosnian_and_privacy_endpoints(client):
    evaluated = client.post("/api/bosnian/evaluate", json={"reference": "Dobar dan, kako ste?", "hypothesis": "Dobar dan kako si"})
    assert evaluated.status_code == 200
    assert evaluated.json()["wer"]["percent"] == pytest.approx(25.0)
    assert "diacritics preserved" in evaluated.json()["normalization"]["rules"]

    benchmark = client.post(
        "/api/bosnian/benchmark",
        json={
            "dataset_name": "synthetic text fixture",
            "model_name": "hand-written hypothesis",
            "segments": [
                {"id": "a", "reference": "dobar dan kako ste", "hypothesis": "dobar dan kako si", "condition": "clean"},
                {"id": "b", "reference": "vidimo se sutra ujutro", "hypothesis": "vidimo se sutra ujutro", "condition": "noisy"},
            ],
        },
    )
    assert benchmark.status_code == 200, benchmark.text
    body = benchmark.json()
    # 8 reference words, 1 substitution -> 12.5% pooled corpus WER.
    assert body["metrics"]["corpus"]["wer_percent"] == pytest.approx(12.5)
    assert body["metrics"]["reference_type"].startswith("human-authored")
    assert body["metrics"]["by_condition"]["clean"]["segments"] == 1
    assert body["details"]["segments"][0]["error_operations"][0]["op"] == "replace"
    listed = client.get("/api/bosnian/benchmarks").json()
    assert any(item["id"] == body["id"] for item in listed["items"])
    rules = client.get("/api/bosnian/rules").json()
    assert "wer" in rules and "diacritics" in rules


def test_retention_cleanup_never_deletes_originals(client):
    asset = upload_tone(client, name="cleanup_original.wav")
    processed = client.post(f"/api/audio/{asset['id']}/process", json={"operations": [{"op": "gain", "params": {"gain_db": -3}}]}).json()["asset"]
    assert client.get(f"/api/audio/{processed['id']}/file").status_code == 200
    # Backdate the derived asset so the retention cutoff is unambiguous (no timing race in the test).
    from app.db import db

    with db() as conn:
        conn.execute("UPDATE assets SET created_at = ? WHERE id = ?", ("2000-01-01T00:00:00+00:00", processed["id"]))
    result = client.post("/api/maintenance/cleanup-derived", json={"max_age_hours": 1})
    assert result.status_code == 200
    assert result.json()["removed"] >= 1
    assert client.get(f"/api/audio/{processed['id']}/file").status_code == 404
    assert client.get(f"/api/audio/{asset['id']}/file").status_code == 200
    # The retained original can still be decoded and analyzed.
    assert client.get(f"/api/audio/{asset['id']}/stats").status_code == 200

def test_gzip_middleware_compresses_text_and_skips_streams():
    """Large text is gzipped, small bodies are not, and SSE streams pass through uncompressed."""
    from app.gzip import GZipMiddleware
    from fastapi import FastAPI
    from fastapi.responses import StreamingResponse
    from fastapi.testclient import TestClient

    tiny = FastAPI()
    tiny.add_middleware(GZipMiddleware, minimum_size=200)

    @tiny.get("/json")
    def _json():
        return {"payload": "x" * 400}

    @tiny.get("/small")
    def _small():
        return {"ok": True}

    @tiny.get("/events")
    def _events():
        def gen():
            yield b"event: update\ndata: " + b"y" * 400 + b"\n\n"

        return StreamingResponse(gen(), media_type="text/event-stream")

    local = TestClient(tiny)
    zipped = local.get("/json", headers={"Accept-Encoding": "gzip"})
    assert zipped.status_code == 200
    assert zipped.headers.get("content-encoding") == "gzip"
    assert "accept-encoding" in zipped.headers.get("vary", "").lower()
    assert zipped.json() == {"payload": "x" * 400}

    plain = local.get("/json", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers
    assert plain.json() == {"payload": "x" * 400}

    small = local.get("/small", headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in small.headers
    assert small.json() == {"ok": True}

    # A stream must never be compressed: the compressor would hold small events back.
    stream = local.get("/events", headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in stream.headers
    assert stream.text.startswith("event: update")


def test_api_is_gzipped_audio_is_not_and_spa_assets_are_cached(client):
    """The real app gzips JSON, leaves audio untouched and gives hashed SPA files a long cache."""
    from pathlib import Path

    system = client.get("/api/system", headers={"Accept-Encoding": "gzip"})
    assert system.status_code == 200
    assert system.headers.get("content-encoding") == "gzip"
    assert "jobs" in system.json()["counts"] and "jobs_active" in system.json()["counts"]

    asset = upload_tone(client, name="gzip_original.wav")
    audio = client.get(f"/api/audio/{asset['id']}/file", headers={"Accept-Encoding": "gzip"})
    assert audio.status_code == 200
    assert "content-encoding" not in audio.headers

    dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    if not (dist / "index.html").is_file():
        pytest.skip("frontend/dist is not built")
    index = client.get("/", headers={"Accept-Encoding": "gzip"})
    assert index.status_code == 200
    assert index.headers.get("cache-control") == "no-cache"
    # Pick the largest chunk: the smallest ones are below the middleware's size threshold and
    # are intentionally served uncompressed.
    script = max((dist / "assets").glob("*.js"), key=lambda file: file.stat().st_size)
    js = client.get("/assets/" + script.name, headers={"Accept-Encoding": "gzip"})
    assert js.status_code == 200
    assert js.headers.get("content-encoding") == "gzip"
    assert js.headers.get("cache-control") == "public, max-age=31536000, immutable"
