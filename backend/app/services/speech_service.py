"""Local speech recognition through faster-whisper (CPU, int8).

The backend package is optional at runtime; models are never downloaded on
startup. The user explicitly installs a size from Settings, which downloads only
that model into data/models/whisper/<size>.
"""
from __future__ import annotations

import importlib.metadata
import json
import shutil
import threading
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

WHISPER_MODELS = {
    "tiny": {"size_mb": 75, "params": "39M", "note": "Fastest CPU option; lowest accuracy, including for Bosnian."},
    "base": {"size_mb": 145, "params": "74M", "note": "Moderate CPU cost; modest multilingual improvement."},
    "small": {"size_mb": 484, "params": "244M", "note": "Better multilingual accuracy on many recordings; slower on CPU."},
}
SUPPORTED_LANGUAGES = ["bs", "hr", "sr", "en", "de", "fr", "es", "it", "tr", "ar", "ru", "zh", "ja"]
_MODEL_LOCK = threading.Lock()
_LOADED: dict[str, Any] = {}


def _model_dir(size: str) -> Path:
    return config.MODEL_DIR / "whisper" / size


def _dir_size_mb(path: Path) -> float:
    if not path.exists():
        return 0.0
    total = 0
    for item in path.rglob("*"):
        if item.is_file():
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return round(total / (1024 * 1024), 1)


def _package_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def backend_available() -> bool:
    try:
        import faster_whisper  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def model_status() -> dict[str, Any]:
    available = backend_available()
    models = []
    for size, meta in WHISPER_MODELS.items():
        path = _model_dir(size)
        installed = path.is_dir() and any(p.is_file() for p in path.rglob("*")) and (path / "model.bin").is_file()
        models.append({
            "id": size,
            "size_mb_approx": meta["size_mb"],
            "params": meta["params"],
            "note": meta["note"],
            "installed": installed,
            "installed_size_mb": _dir_size_mb(path),
            "download_estimate_mb": meta["size_mb"],
            "path": str(path.relative_to(config.ROOT_DIR)) if path.is_relative_to(config.ROOT_DIR) else str(path),
        })
    return {
        "id": "faster-whisper",
        "name": "faster-whisper (Whisper family, CTranslate2)",
        "provider": "local CPU (CTranslate2 int8)",
        "backend_installed": available,
        "backend_version": _package_version("faster-whisper"),
        "runtime_version": _package_version("ctranslate2"),
        "license": "MIT (faster-whisper); MIT (OpenAI Whisper weights)",
        "source": "https://github.com/SYSTRAN/faster-whisper",
        "installed": any(m["installed"] for m in models),
        "models": models,
        "languages": SUPPORTED_LANGUAGES,
        "notes": [
            "Models are downloaded only when you press Install; startup never downloads anything.",
            "The first request using a model loads it into memory; keep recordings short on low-RAM laptops.",
            "Whisper's avg_logprob is a model score, not a calibrated probability of correctness.",
            "Bosnian is not a dedicated Whisper training language; bs/hr/sr Latin output often overlaps. Evaluate on your own references.",
        ],
    }


def install_model(size: str) -> dict[str, Any]:
    size = (size or "").lower()
    if size not in WHISPER_MODELS:
        raise BadRequest(f"Unknown Whisper size '{size}'. Choose tiny, base or small.")
    if not backend_available():
        raise ModelUnavailable("faster-whisper is not installed. Run: pip install -r backend/requirements-optional.txt")
    with _MODEL_LOCK:
        target = _model_dir(size)
        target.mkdir(parents=True, exist_ok=True)
        try:
            from faster_whisper.utils import download_model
            download_model(size, output_dir=str(target), local_files_only=False)
        except Exception as exc:  # noqa: BLE001
            raise ModelUnavailable(f"Model download failed: {exc}") from exc
    status = model_status()
    return {"installed": True, "size": size, "status": status}


def uninstall_model(size: str) -> dict[str, Any]:
    """Delete a downloaded Whisper model folder from data/models/whisper/<size> (`DELETE` is idempotent per folder).

    The in-memory copy is dropped first; the recorded transcripts are kept. Nothing outside the
    Whisper model directory can be removed, and an unknown size is rejected before any file access.
    """
    size = (size or "").lower()
    if size not in WHISPER_MODELS:
        raise BadRequest(f"Unknown Whisper size '{size}'. Choose tiny, base or small.")
    target = _model_dir(size)
    root = (config.MODEL_DIR / "whisper").resolve()
    resolved = target.resolve()
    if resolved == root or not resolved.is_relative_to(root):
        raise BadRequest("Refusing to remove a folder outside the Whisper model directory.")
    with _MODEL_LOCK:
        if not target.exists():
            raise NotFound(f"whisper-{size} is not installed, so there is nothing to remove.")
        _LOADED.pop(size, None)
        freed_mb = _dir_size_mb(target)
        try:
            shutil.rmtree(target)
        except OSError as exc:
            raise ResourceInUse(
                f"Could not remove the whisper-{size} model files: {exc}. Stop any running transcription and try again."
            ) from exc
    status = model_status()
    return {"uninstalled": True, "size": size, "freed_mb": freed_mb, "status": status}


def _get_model(size: str) -> Any:
    path = _model_dir(size)
    if not (path / "model.bin").is_file():
        raise ModelUnavailable(
            f"The {size} Whisper model is not installed. Open Settings > Models and press Install (~{WHISPER_MODELS[size]['size_mb']} MB)."
        )
    if not backend_available():
        raise ModelUnavailable("faster-whisper is not installed in this Python environment.")
    if size in _LOADED:
        return _LOADED[size]
    from faster_whisper import WhisperModel

    # Keep at most one model resident so switching sizes does not leak RAM.
    _LOADED.clear()
    try:
        model = WhisperModel(str(path), device="cpu", compute_type="int8", cpu_threads=0, local_files_only=True)
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailable(f"Could not load the {size} Whisper model: {exc}") from exc
    _LOADED[size] = model
    return model


def _select_audio(data: np.ndarray, sr: int) -> np.ndarray:
    mono = dsp.to_mono(data).astype(np.float32)
    if sr != 16000:
        mono = dsp.resample(mono[:, None], sr, 16000)[:, 0]
    peak = float(np.max(np.abs(mono))) if mono.size else 0.0
    if peak > 1.0:
        mono = mono / peak * 0.98
    return np.ascontiguousarray(mono, dtype=np.float32)


def _cancelled(should_cancel: CancelFn | None) -> bool:
    return bool(should_cancel is not None and should_cancel())


def transcribe(
    asset_id: str,
    model_size: str = "tiny",
    language: str | None = None,
    beam_size: int = 5,
    word_timestamps: bool = False,
    *,
    progress: ProgressFn | None = None,
    should_cancel: CancelFn | None = None,
) -> dict[str, Any]:
    size = (model_size or "tiny").lower()
    if size not in WHISPER_MODELS:
        raise BadRequest("model_size must be tiny, base or small.")
    if language in (None, "", "auto"):
        language = None
    elif language not in SUPPORTED_LANGUAGES:
        # Whisper accepts more codes, but keep validation honest for the UI list.
        if not (len(language) == 2 and language.isalpha()):
            raise BadRequest("language must be a 2-letter ISO code such as bs, hr, sr or en (or auto).")
    if _cancelled(should_cancel):
        raise JobCancelled()
    if progress is not None:
        progress(0.01, "Loading model")
    model = _get_model(size)
    if _cancelled(should_cancel):
        raise JobCancelled()
    if progress is not None:
        progress(0.04, "Loading audio")
    data, sr = audio_service.load_audio(asset_id)
    audio = _select_audio(data, sr)
    if audio.size < 1600:
        raise BadRequest("Recording is too short for transcription (under 0.1 s).")
    audio_duration = max(1e-6, float(audio.size) / 16000.0)
    if _cancelled(should_cancel):
        raise JobCancelled()
    if progress is not None:
        progress(0.08, "Transcribing")
    try:
        segment_iter, info = model.transcribe(
            audio, language=language, beam_size=int(beam_size), word_timestamps=bool(word_timestamps),
            vad_filter=False, condition_on_previous_text=True,
        )
        segments = []
        for index, seg in enumerate(segment_iter):
            # Cooperative cancellation: checked before each decoded segment (Whisper decodes sequentially).
            if _cancelled(should_cancel):
                raise JobCancelled()
            item: dict[str, Any] = {
                "index": index,
                "id": int(getattr(seg, "id", index)),
                "start": float(seg.start),
                "end": float(seg.end),
                "text": str(seg.text).strip(),
                "avg_logprob": float(seg.avg_logprob) if seg.avg_logprob is not None else None,
                "no_speech_prob": float(seg.no_speech_prob) if seg.no_speech_prob is not None else None,
                "compression_ratio": float(seg.compression_ratio) if getattr(seg, "compression_ratio", None) is not None else None,
            }
            words = getattr(seg, "words", None)
            if words:
                item["words"] = [
                    {"start": float(w.start), "end": float(w.end), "word": w.word, "probability": float(w.probability) if getattr(w, "probability", None) is not None else None}
                    for w in words
                ]
            segments.append(item)
            if progress is not None:
                fraction = 0.08 + 0.88 * min(1.0, max(0.0, float(seg.end)) / audio_duration)
                progress(min(0.97, fraction), "Transcribing")
    except JobCancelled:
        raise
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailable(f"Transcription failed: {exc}") from exc
    if _cancelled(should_cancel):
        raise JobCancelled()
    segments.sort(key=lambda s: (s["start"], s["end"]))
    text = " ".join(s["text"] for s in segments if s["text"]).strip()
    if progress is not None:
        progress(0.98, "Saving transcript")
    if _cancelled(should_cancel):
        raise JobCancelled()
    run_id = uuid.uuid4().hex[:12]
    created = utcnow()
    language_out = getattr(info, "language", None) or language
    language_prob = getattr(info, "language_probability", None)
    duration = float(getattr(info, "duration", None) or data.shape[0] / sr)
    with db() as conn:
        conn.execute(
            """INSERT INTO speech_runs (id, asset_id, model, language, language_probability, duration, segments_json, text, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (run_id, asset_id, f"faster-whisper/{size}", language_out, float(language_prob) if language_prob is not None else None,
             duration, json.dumps(segments), text, created),
        )
    return {
        "id": run_id,
        "asset_id": asset_id,
        "model": f"faster-whisper/{size}",
        "model_size": size,
        "device": "cpu",
        "compute_type": "int8",
        "language": language_out,
        "language_probability": float(language_prob) if language_prob is not None else None,
        "language_probability_note": "Model-provided language identification score; not an accuracy metric.",
        "duration": duration,
        "duration_after_vad": float(getattr(info, "duration_after_vad", None) or duration),
        "segments": segments,
        "text": text,
        "confidence_note": "avg_logprob is Whisper's average log-probability for a segment. It is not a calibrated confidence or a measured word accuracy.",
        "created_at": created,
    }


def list_runs(asset_id: str | None = None, limit: int = 30) -> list[dict[str, Any]]:
    with db() as conn:
        if asset_id:
            rows = conn.execute("SELECT * FROM speech_runs WHERE asset_id = ? ORDER BY created_at DESC LIMIT ?", (asset_id, int(limit))).fetchall()
        else:
            rows = conn.execute("SELECT * FROM speech_runs ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    output = []
    for row in rows:
        item = row_to_dict(row)
        assert item is not None
        segments = json.loads(item.pop("segments_json") or "[]")
        item["segments"] = segments
        item["segment_count"] = len(segments)
        output.append(item)
    return output


def get_run(run_id: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute("SELECT * FROM speech_runs WHERE id = ?", (run_id,)).fetchone()
    if row is None:
        raise NotFound(f"Speech run '{run_id}' was not found.")
    item = row_to_dict(row)
    assert item is not None
    item["segments"] = json.loads(item.pop("segments_json") or "[]")
    item["confidence_note"] = "avg_logprob is a model log-probability, not a calibrated accuracy measure."
    return item
