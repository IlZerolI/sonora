"""Deterministic, non-destructive audio processing operations."""
from __future__ import annotations

from typing import Any

import numpy as np

from ..core import dsp
from ..errors import BadRequest
from . import audio_service

TRANSFORM_OPS = ("gain", "normalize", "fade", "trim", "resample", "channels", "filter", "noise_reduce")


def _apply_one(data: np.ndarray, sr: int, op: str, params: dict[str, Any]) -> tuple[np.ndarray, int]:
    op = (op or "").lower()
    p = params or {}
    if op == "gain":
        return dsp.apply_gain(data, float(p.get("gain_db", 0.0))), sr
    if op == "normalize":
        return dsp.normalize_peak(data, float(p.get("target_dbfs", -1.0))), sr
    if op == "fade":
        return dsp.apply_fade(data, sr, float(p.get("fade_in_s", 0.0)), float(p.get("fade_out_s", 0.0))), sr
    if op == "trim":
        end_s = p.get("end_s")
        return dsp.trim(data, sr, float(p.get("start_s", 0.0)), float(end_s) if end_s is not None else None), sr
    if op == "resample":
        target = int(p.get("target_sample_rate", 16000))
        return dsp.resample(data, sr, target), target
    if op == "channels":
        return dsp.convert_channels(data, str(p.get("mode", "mono"))), sr
    if op == "filter":
        return dsp.apply_filter(data, sr, p), sr
    if op == "noise_reduce":
        return dsp.spectral_noise_reduce(
            data, sr,
            noise_start_s=float(p.get("noise_start_s", 0.0)),
            noise_end_s=float(p.get("noise_end_s", 0.3)),
            reduction_db=float(p.get("reduction_db", 12.0)),
            sensitivity=float(p.get("sensitivity", 1.5)),
            n_fft=int(p.get("n_fft", 1024)),
            hop_length=int(p.get("hop_length", 256)),
        ), sr
    raise BadRequest(f"Unknown processing operation '{op}'. Supported: {', '.join(TRANSFORM_OPS)}.")


def _brief(data: np.ndarray, sr: int) -> dict[str, Any]:
    data = dsp.as_2d(data)
    peak = float(np.max(np.abs(data))) if data.size else 0.0
    rms = float(np.sqrt(np.mean(np.square(data, dtype=np.float64)))) if data.size else 0.0
    return {
        "sample_rate": int(sr),
        "channels": int(data.shape[1]),
        "num_samples": int(data.shape[0]),
        "duration": float(data.shape[0] / sr) if sr else 0.0,
        "peak": peak,
        "peak_dbfs": float(dsp.db_from_amplitude(peak)),
        "rms": rms,
        "rms_dbfs": float(dsp.db_from_amplitude(rms)),
    }


def apply_operations(data: np.ndarray, sr: int, operations: list[dict[str, Any]]) -> tuple[np.ndarray, int, list[dict[str, Any]]]:
    """Run operations in order and return (audio, sample_rate, step_logs).

    Every step is validated and applied to the in-memory working copy only.
    """
    if not operations:
        raise BadRequest("At least one processing operation is required.")
    current = dsp.as_2d(data).copy()
    current_sr = int(sr)
    logs: list[dict[str, Any]] = []
    for index, item in enumerate(operations):
        op = str(item.get("op", "")).lower()
        params = item.get("params") or {}
        before_sr = current_sr
        try:
            current, current_sr = _apply_one(current, current_sr, op, params)
        except BadRequest:
            raise
        except (ValueError, TypeError, KeyError) as exc:
            raise BadRequest(f"Operation {index + 1} ({op or 'unknown'}) failed: {exc}") from exc
        current = dsp.as_2d(current)
        summary = _brief(current, current_sr)
        logs.append({"index": index, "op": op, "params": params, "ok": True, "input_sample_rate": before_sr, **summary})
    return current, current_sr, logs


def process_asset(asset_id: str, operations: list[dict[str, Any]], name: str | None = None) -> dict[str, Any]:
    source = audio_service.get_asset(asset_id)
    data, sr = audio_service.load_audio(asset_id)
    original = _brief(data, sr)
    processed, out_sr, logs = apply_operations(data, sr, operations)
    operation_summary = " -> ".join(step["op"] for step in logs)
    result_name = (name or f"{source['name']} (processed)").strip()
    output = audio_service.save_audio_asset(
        processed, out_sr, parent_id=asset_id, operation=operation_summary, name=result_name, kind="processed"
    )
    after = _brief(processed, out_sr)
    delta = {key: after[key] - original[key] for key in ("peak_dbfs", "rms_dbfs", "duration", "sample_rate", "channels", "num_samples")}
    return {
        "source_asset_id": asset_id,
        "asset": output,
        "steps": logs,
        "comparison": {
            "original": original,
            "processed": after,
            "delta": delta,
            "original_asset_id": asset_id,
            "processed_asset_id": output["id"],
        },
        "note": "A new WAV file was written; the original recording was not modified.",
    }
