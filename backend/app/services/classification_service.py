"""Sound event classification with YAMNet (ONNX Runtime, CPU).

Model: Google YAMNet (AudioSet, 521 classes) via the ONNX export at
huggingface.co/audiomagic/yamnet-onnx. Apache-2.0 upstream licence. Scores are
AudioSet sigmoid outputs; they are multi-label model scores, not calibrated
probabilities, and the model has no class for every real-world sound.
"""
from __future__ import annotations

import csv
import hashlib
import importlib.metadata
import json
import shutil
import threading
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

import numpy as np

from .. import config
from ..core import dsp
from ..db import db, row_to_dict, utcnow
from ..errors import BadRequest, JobCancelled, ModelUnavailable, NotFound, ResourceInUse
from . import audio_service

# Optional reporting hooks used by the background job engine. Synchronous callers leave them as None.
ProgressFn = Callable[[float, str | None], None]
CancelFn = Callable[[], bool]

MODEL_ID = "yamnet-onnx"
BASE_URL = "https://huggingface.co/audiomagic/yamnet-onnx/resolve/main/"
FILES = {"model": "yamnet.onnx", "labels": "yamnet_class_map.csv"}
APPROX_SIZE_MB = 16
MODEL_SHA256 = None  # computed after install and recorded in meta.json
_LOCK = threading.Lock()
_SESSION: Any = None
_LABELS: list[dict[str, Any]] | None = None
_INPUT_NAME = "waveform"


def _dir() -> Path:
    return config.MODEL_DIR / "yamnet"


def _paths() -> tuple[Path, Path, Path]:
    d = _dir()
    return d / FILES["model"], d / FILES["labels"], d / "meta.json"


def _version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def _runtime_available() -> bool:
    try:
        import onnxruntime  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def _files_present() -> bool:
    model, labels, _ = _paths()
    return model.is_file() and model.stat().st_size > 10_000_000 and labels.is_file()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def model_status() -> dict[str, Any]:
    model, labels, meta_path = _paths()
    installed = _files_present()
    meta = {}
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            meta = {}
    return {
        "id": MODEL_ID,
        "name": "YAMNet (AudioSet sound events, ONNX)",
        "provider": "local CPU (ONNX Runtime)",
        "runtime_installed": _runtime_available(),
        "runtime_version": _version("onnxruntime"),
        "installed": installed,
        "files_ok": installed,
        "model_path": str(model.relative_to(config.ROOT_DIR)) if model.is_relative_to(config.ROOT_DIR) else str(model),
        "size_mb_approx": APPROX_SIZE_MB,
        "installed_size_mb": round(model.stat().st_size / (1024 * 1024), 2) if model.is_file() else 0.0,
        "labels_count": sum(1 for _ in open(labels, encoding="utf-8")) - 1 if labels.is_file() else 0,
        "license": "Apache-2.0 (model and upstream code); AudioSet ontology labels CC BY 4.0",
        "source": "https://huggingface.co/audiomagic/yamnet-onnx",
        "upstream": "Google YAMNet (AudioSet, 521 classes), version 1",
        "meta": meta,
        "notes": [
            "YAMNet scores are AudioSet sigmoid outputs for 521 trained classes; they are not calibrated probabilities.",
            "AudioSet is broad and noisy; rare or regional sounds may be missing or mislabeled. Use output as a screening signal, not ground truth.",
            "Inference runs locally on CPU. Nothing is uploaded.",
        ],
        "recommended_pipeline_class_note": "A multi-label AudioSet model is not the same as a custom calibrated classifier; train a dataset-specific model in ML Lab for your own classes.",
    }


def install_model() -> dict[str, Any]:
    """Explicitly download YAMNet ONNX (~16 MB) and its label map from Hugging Face."""
    if not _runtime_available():
        raise ModelUnavailable("onnxruntime is not installed. Run: pip install -r backend/requirements-optional.txt")
    model, labels, meta_path = _paths()
    with _LOCK:
        _dir().mkdir(parents=True, exist_ok=True)
        downloaded = []
        for target, remote in ((model, FILES["model"]), (labels, FILES["labels"])):
            if target.is_file() and (target is not model or target.stat().st_size > 10_000_000):
                continue
            tmp = target.with_suffix(target.suffix + ".part")
            request = urllib.request.Request(BASE_URL + remote, headers={"User-Agent": "SONORA/0.1 (+local research workstation)"})
            try:
                with urllib.request.urlopen(request, timeout=120) as response, open(tmp, "wb") as out:
                    while True:
                        chunk = response.read(1024 * 256)
                        if not chunk:
                            break
                        out.write(chunk)
                tmp.replace(target)
                downloaded.append(remote)
            except Exception as exc:  # noqa: BLE001
                tmp.unlink(missing_ok=True)
                raise ModelUnavailable(f"Could not download {remote}: {exc}") from exc
        if not _files_present():
            raise ModelUnavailable("Downloaded YAMNet files look incomplete.")
        meta = {
            "model": "yamnet.onnx",
            "sha256": _sha256(model),
            "labels_sha256": _sha256(labels),
            "source": BASE_URL,
            "upstream": "https://tfhub.dev/google/yamnet/1 (version 1, Apache-2.0)",
            "license": "Apache-2.0; AudioSet labels CC BY 4.0",
            "installed_at": utcnow(),
            "downloaded_files": downloaded,
        }
        meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return {"installed": True, "status": model_status()}


def uninstall_model() -> dict[str, Any]:
    """Delete the downloaded YAMNet files (data/models/yamnet) and forget the in-memory session.

    Saved classification runs are kept. An incomplete or half-downloaded folder can be removed too.
    """
    global _SESSION, _LABELS
    target = _dir()
    with _LOCK:
        if not target.exists():
            raise NotFound("The YAMNet model is not installed, so there is nothing to remove.")
        _SESSION = None
        _LABELS = None
        freed_mb = 0.0
        for item in target.rglob("*"):
            try:
                if item.is_file():
                    freed_mb += item.stat().st_size / (1024 * 1024)
            except OSError:
                continue
        try:
            shutil.rmtree(target)
        except OSError as exc:
            raise ResourceInUse(
                f"Could not remove the YAMNet model files: {exc}. Stop any running classification and try again."
            ) from exc
    return {"uninstalled": True, "freed_mb": round(freed_mb, 2), "status": model_status()}


def _load() -> tuple[Any, list[dict[str, Any]]]:
    global _SESSION, _LABELS
    if _SESSION is not None and _LABELS is not None:
        return _SESSION, _LABELS
    model, labels_path, _ = _paths()
    if not _files_present():
        raise ModelUnavailable("YAMNet model is not installed. Open Settings > Models and press Install (~16 MB).")
    if not _runtime_available():
        raise ModelUnavailable("onnxruntime is not installed in this Python environment.")
    import onnxruntime as ort

    try:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailable(f"Could not load YAMNet ONNX model: {exc}") from exc
    labels: list[dict[str, Any]] = []
    with open(labels_path, encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            try:
                labels.append({"index": int(row["index"]), "mid": row.get("mid", ""), "name": row.get("display_name", "")})
            except (KeyError, ValueError):
                continue
    labels.sort(key=lambda x: x["index"])
    if len(labels) != 521:
        raise ModelUnavailable(f"YAMNet label map has {len(labels)} entries; expected 521.")
    _SESSION, _LABELS = session, labels
    return session, labels


def _resample_16k(data: np.ndarray, sr: int) -> np.ndarray:
    mono = dsp.to_mono(data).astype(np.float32)
    if sr != 16000:
        mono = dsp.resample(mono[:, None], sr, 16000)[:, 0]
    if not np.all(np.isfinite(mono)):
        mono = np.nan_to_num(mono, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(mono))) if mono.size else 0.0
    if peak > 1.0:
        mono = mono / peak * 0.98
    return np.ascontiguousarray(mono, dtype=np.float32)


def _run(session: Any, waveform: np.ndarray) -> np.ndarray:
    outputs = session.run(None, {_INPUT_NAME: waveform.astype(np.float32)})
    scores = np.asarray(outputs[0], dtype=np.float64)
    if scores.ndim == 1:
        scores = scores[None, :]
    return scores


def _top(scores: np.ndarray, labels: list[dict[str, Any]], k: int = 5) -> list[dict[str, Any]]:
    order = np.argsort(scores)[::-1][: int(k)]
    return [
        {"index": int(i), "mid": labels[int(i)]["mid"], "label": labels[int(i)]["name"], "score": float(scores[int(i)])}
        for i in order
    ]


def classify_samples(
    data: np.ndarray,
    sample_rate: int,
    top_k: int = 5,
    timeline: bool = True,
    window_s: float = 0.96,
    hop_s: float = 0.48,
    *,
    progress: ProgressFn | None = None,
    should_cancel: CancelFn | None = None,
) -> dict[str, Any]:
    def cancelled() -> bool:
        return bool(should_cancel is not None and should_cancel())

    if cancelled():
        raise JobCancelled()
    if progress is not None:
        progress(0.01, "Loading YAMNet model")
    session, labels = _load()
    if cancelled():
        raise JobCancelled()
    sr = int(sample_rate)
    mono16 = _resample_16k(data, sr)
    duration = float(data.shape[0] / sr) if sr else 0.0
    if mono16.size == 0:
        raise BadRequest("Recording is empty.")
    max_clip_samples = 16000 * 30
    clip_audio = mono16[:max_clip_samples]
    clip_truncated = mono16.size > max_clip_samples
    if clip_audio.size < 15600:
        clip_audio = np.pad(clip_audio, (0, 15600 - clip_audio.size))
    if cancelled():
        raise JobCancelled()
    if progress is not None:
        progress(0.05, "Scoring clip")
    try:
        clip_scores = _run(session, clip_audio)
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailable(f"YAMNet inference failed: {exc}") from exc
    mean_scores = np.mean(clip_scores, axis=0)
    top_k = int(max(1, min(int(top_k), 12)))
    top = _top(mean_scores, labels, top_k)
    if progress is not None:
        progress(0.12, "Scoring timeline" if timeline else "Summarising scores")

    timeline_items: list[dict[str, Any]] = []
    if timeline:
        win = max(1600, int(round(float(window_s) * 16000)))
        hop = max(800, int(round(float(hop_s) * 16000)))
        max_seconds = 300.0
        analysis_end = min(mono16.size, int(max_seconds * 16000))
        # Upper bound of the number of windows the loop below can visit, for progress reporting.
        total_windows = max(1, (max(1, analysis_end) + hop - 1) // hop)
        windows_done = 0
        for start in range(0, max(1, analysis_end), hop):
            # Cooperative cancellation: one inference per window, so this is checked at most ~0.5 s apart.
            if cancelled():
                raise JobCancelled()
            chunk = mono16[start:start + win]
            if chunk.size < 1600 and start > 0:
                break
            if chunk.size < 15600:
                chunk = np.pad(chunk, (0, 15600 - chunk.size))
            try:
                frame_scores = np.mean(_run(session, chunk), axis=0)
            except Exception as exc:  # noqa: BLE001
                raise ModelUnavailable(f"YAMNet timeline inference failed: {exc}") from exc
            best = _top(frame_scores, labels, 3)
            timeline_items.append({
                "start": round(start / 16000.0, 3),
                "end": round(min(duration, (start + win) / 16000.0), 3),
                "top": best[0],
                "alternatives": best[1:],
            })
            windows_done += 1
            if progress is not None:
                progress(min(0.97, 0.12 + 0.85 * windows_done / total_windows), f"Scoring timeline window {windows_done}/{total_windows}")
            if start + win >= analysis_end:
                break
    return {
        "model": "YAMNet (AudioSet, 521 classes) via ONNX Runtime",
        "model_id": MODEL_ID,
        "model_version": "yamnet v1 ONNX export (audiomagic/yamnet-onnx)",
        "license": "Apache-2.0; AudioSet labels CC BY 4.0",
        "top": top,
        "timeline": timeline_items,
        "frames_analyzed": int(clip_scores.shape[0]),
        "model_frames": int(clip_scores.shape[0]),
        "duration": duration,
        "duration_analyzed_s": round(float(clip_audio.size / 16000.0), 3),
        "clip_truncated": bool(clip_truncated),
        "timeline_truncated": bool(timeline and mono16.size > 300 * 16000),
        "window_s": float(window_s),
        "hop_s": float(hop_s),
        "score_note": "Scores are AudioSet sigmoid outputs in [0, 1] for 521 trained classes. They are multi-label model scores, not calibrated probabilities or a guarantee that the class is present.",
        "runtime": {"provider": "CPUExecutionProvider", "onnxruntime": _version("onnxruntime")},
    }


def classify_asset(
    asset_id: str,
    top_k: int = 5,
    timeline: bool = True,
    window_s: float = 0.96,
    hop_s: float = 0.48,
    *,
    progress: ProgressFn | None = None,
    should_cancel: CancelFn | None = None,
) -> dict[str, Any]:
    def cancelled() -> bool:
        return bool(should_cancel is not None and should_cancel())

    # Report a missing model (409) before touching the asset, so the UI can offer the install action.
    if progress is not None:
        progress(0.005, "Loading YAMNet model")
    _load()
    if cancelled():
        raise JobCancelled()
    if progress is not None:
        progress(0.008, "Loading audio")
    data, sr = audio_service.load_audio(asset_id)
    result = classify_samples(data, sr, top_k=top_k, timeline=timeline, window_s=window_s, hop_s=hop_s, progress=progress, should_cancel=should_cancel)
    if cancelled():
        raise JobCancelled()
    if progress is not None:
        progress(0.99, "Saving classification")
    if cancelled():
        raise JobCancelled()
    run_id = uuid.uuid4().hex[:12]
    created = utcnow()
    # Persist compact result (timeline keeps top-3 per hop).
    with db() as conn:
        conn.execute(
            "INSERT INTO classification_runs (id, asset_id, model, results_json, created_at) VALUES (?, ?, ?, ?, ?)",
            (run_id, asset_id, result["model"], json.dumps(result), created),
        )
    return {"id": run_id, "asset_id": asset_id, "created_at": created, **result}


def list_runs(asset_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
    with db() as conn:
        if asset_id:
            rows = conn.execute("SELECT * FROM classification_runs WHERE asset_id = ? ORDER BY created_at DESC LIMIT ?", (asset_id, int(limit))).fetchall()
        else:
            rows = conn.execute("SELECT * FROM classification_runs ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    output = []
    for row in rows:
        item = row_to_dict(row)
        assert item is not None
        result = json.loads(item.pop("results_json") or "{}")
        item["top"] = result.get("top", [])
        item["score_note"] = result.get("score_note")
        item["frame_count"] = len(result.get("timeline", []))
        output.append(item)
    return output
