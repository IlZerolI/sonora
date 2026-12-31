"""Analysis orchestration: waveform envelopes, spectra, spectrograms and features."""
from __future__ import annotations

import math
from typing import Any

import numpy as np

from ..core import audio_io, dsp
from ..errors import BadRequest
from . import audio_service


def waveform(asset_id: str, buckets: int = 1600) -> dict[str, Any]:
    data, sr = audio_service.load_audio(asset_id)
    if not (32 <= int(buckets) <= 8000):
        raise BadRequest("buckets must be between 32 and 8000.")
    envelope = audio_io.peak_envelope(data, buckets=int(buckets))
    return {
        "asset_id": asset_id,
        "sample_rate": sr,
        "duration": data.shape[0] / sr,
        "channels_count": int(data.shape[1]),
        **envelope,
    }


def filter_response(asset_id: str, spec: dict[str, Any], n_points: int = 400) -> dict[str, Any]:
    """Frequency response of a filter design at the asset's sample rate (no audio is modified)."""
    asset = audio_service.get_asset(asset_id)
    sr = int(asset["sample_rate"])
    try:
        result = dsp.filter_response(spec, sr, n_points=int(n_points))
    except (ValueError, TypeError) as exc:
        raise BadRequest(str(exc)) from exc
    return {"asset_id": asset_id, "sample_rate": sr, **result}


def _downsample_linear(freqs: np.ndarray, magnitude: np.ndarray, points: int, f_min: float = 20.0) -> tuple[np.ndarray, np.ndarray]:
    mask = freqs >= f_min
    f = freqs[mask]
    m = magnitude[mask]
    if f.size <= points:
        return f, m
    edges = np.linspace(0, f.size, points + 1).astype(int)
    out_f = np.empty(points)
    out_m = np.empty(points)
    for i in range(points):
        a, b = int(edges[i]), max(int(edges[i]) + 1, int(edges[i + 1]))
        b = min(b, f.size)
        j = a + int(np.argmax(m[a:b]))
        out_f[i] = f[j]
        out_m[i] = m[j]
    return out_f, out_m


def spectrum(asset_id: str, n_fft: int | None = None, window: str = "hann", log_freq: bool = False, points: int = 1200) -> dict[str, Any]:
    data, sr = audio_service.load_audio(asset_id)
    if n_fft is not None and not (256 <= int(n_fft) <= 262144):
        raise BadRequest("n_fft must be between 256 and 262144 (or omit for automatic).")
    try:
        result = dsp.fft_spectrum(data, sr, window=window, n_fft=int(n_fft) if n_fft else None)
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    freqs = result["freqs"]
    magnitude = result["magnitude"]
    points = int(max(64, min(int(points), 4000)))
    f_min = 20.0

    if log_freq:
        upper = float(freqs[-1])
        lower = f_min
        target = np.geomspace(lower, upper, num=points)
        # Interpolate linear magnitude, then convert to dB, so peaks remain visible.
        sampled = np.interp(target, freqs, magnitude)
        out_freqs, out_mag = target, sampled
    else:
        out_freqs, out_mag = _downsample_linear(freqs, magnitude, points, f_min=f_min)

    out_db = np.asarray(dsp.db_from_amplitude(out_mag), dtype=float)
    return {
        "asset_id": asset_id,
        "sample_rate": sr,
        "freqs": out_freqs.astype(float).tolist(),
        "magnitude": out_mag.astype(float).tolist(),
        "magnitude_db": out_db.astype(float).tolist(),
        "peaks": result["peaks"],
        "n_fft": result["n_fft"],
        "window": result["window"],
        "frequency_resolution_hz": float(sr / result["n_fft"]),
        "log_freq": bool(log_freq),
        "points": int(out_freqs.size),
        "truncated": bool(result["truncated"]),
        "truncated_note": "Analyzed the first 4,000,000 samples to bound memory." if result["truncated"] else None,
        "unit": "dBFS",
    }


def spectrogram(
    asset_id: str,
    n_fft: int = 2048,
    hop_length: int = 512,
    window: str = "hann",
    scale: str = "mel",
    representation: str = "db",
    n_mels: int = 96,
    fmin: float = 0.0,
    fmax: float | None = None,
    width: int = 1000,
    height: int = 320,
    dynamic_range_db: float = 80.0,
) -> dict[str, Any]:
    asset = audio_service.get_asset(asset_id)
    data, sr = audio_service.load_audio(asset_id)
    n = data.shape[0]
    n_fft = int(n_fft)
    if not (32 <= n_fft <= 32768) or n_fft % 2:
        raise BadRequest("n_fft must be an even integer between 32 and 32768.")
    if not (1 <= int(hop_length) <= 16384):
        raise BadRequest("hop_length must be between 1 and 16384.")
    # Memory-aware cap: the complex STFT never exceeds about 15M values (~240 MB).
    max_frames = min(16000, max(500, 15_000_000 // (n_fft // 2 + 1)))
    estimated_frames = int(math.ceil(n / int(hop_length))) + 1
    effective_hop = int(hop_length)
    hop_adjusted = False
    if estimated_frames > max_frames:
        effective_hop = int(math.ceil(n / max(1, max_frames - 1)))
        effective_hop = int(min(16384, max(effective_hop, int(hop_length))))
        hop_adjusted = effective_hop != int(hop_length)
    try:
        result = dsp.spectrogram_display(
            data,
            sr,
            n_fft=n_fft,
            hop_length=effective_hop,
            window=window,
            scale=scale,
            representation=representation,
            n_mels=int(n_mels),
            fmin=float(fmin),
            fmax=float(fmax) if fmax not in (None, 0) else None,
            width=int(width),
            height=int(height),
            dynamic_range_db=float(dynamic_range_db),
        )
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    result.update({
        "asset_id": asset_id,
        "requested_hop_length": int(hop_length),
        "effective_hop_length": effective_hop,
        "hop_adjusted": hop_adjusted,
        "hop_note": (
            f"Hop length raised from {hop_length} to {effective_hop} samples to keep this long recording within the "
            "memory budget. Reduce n_fft or analyze a trimmed region for finer time steps."
            if hop_adjusted else None
        ),
        "duration": float(n / sr),
        "sample_rate": sr,
    })
    del asset
    return result


def _series(values: np.ndarray, times: np.ndarray, max_points: int = 160) -> dict[str, list[float]]:
    n = values.size
    if n <= max_points:
        return {"time": times.astype(float).tolist(), "value": values.astype(float).tolist()}
    idx = np.linspace(0, n - 1, max_points).astype(int)
    return {"time": times[idx].astype(float).tolist(), "value": values[idx].astype(float).tolist()}


def features(
    asset_id: str,
    n_fft: int = 2048,
    hop_length: int = 512,
    window: str = "hann",
    n_mels: int = 64,
    n_mfcc: int = 20,
) -> dict[str, Any]:
    """Spectral feature summary and MFCC statistics using configurable STFT parameters."""
    data, sr = audio_service.load_audio(asset_id)
    if not (256 <= int(n_fft) <= 16384) or int(n_fft) % 2:
        raise BadRequest("n_fft must be an even integer between 256 and 16384.")
    if not (32 <= int(hop_length) <= int(n_fft)):
        raise BadRequest("hop_length must be between 32 and n_fft (overlap is allowed).")
    if not (8 <= int(n_mels) <= 256 and 8 <= int(n_mfcc) <= 64):
        raise BadRequest("n_mels must be 8-256 and n_mfcc 8-64.")
    try:
        spec = dsp.stft(data, sr, n_fft=int(n_fft), hop_length=int(hop_length), window=window)
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    mag = np.abs(spec)
    power = mag ** 2
    feats = dsp.spectral_features(mag, sr, int(n_fft))
    coeffs = dsp.mfcc(power, sr, int(n_fft), n_mfcc=int(n_mfcc), n_mels=max(int(n_mels), int(n_mfcc)))
    times = dsp.frame_times(spec.shape[0], int(hop_length), sr, center=True)

    def stat(values: np.ndarray) -> dict[str, float]:
        return {
            "mean": float(np.mean(values)),
            "std": float(np.std(values)),
            "min": float(np.min(values)),
            "max": float(np.max(values)),
        }

    return {
        "asset_id": asset_id,
        "sample_rate": sr,
        "duration": float(data.shape[0] / sr),
        "frames": int(spec.shape[0]),
        "bins": int(spec.shape[1]),
        "n_fft": int(n_fft),
        "hop_length": int(hop_length),
        "window": window,
        "parameters": {"n_fft": int(n_fft), "hop_length": int(hop_length), "window": window, "n_mels": int(n_mels), "n_mfcc": int(n_mfcc)},
        "spectral": {
            "centroid_hz": stat(feats["centroid"]),
            "bandwidth_hz": stat(feats["bandwidth"]),
            "rolloff85_hz": stat(feats["rolloff"]),
            "flatness": stat(feats["flatness"]),
            "flux": stat(feats["flux"]),
        },
        "zero_crossing_rate": dsp.zero_crossing_rate(data),
        "centroid_series": _series(feats["centroid"], times),
        "flatness_series": _series(feats["flatness"], times),
        "mfcc": [
            {"index": i, "mean": float(np.mean(coeffs[:, i])), "std": float(np.std(coeffs[:, i]))}
            for i in range(coeffs.shape[1])
        ],
        "units": {
            "centroid_hz": "Hz", "bandwidth_hz": "Hz", "rolloff85_hz": "Hz",
            "flatness": "ratio 0..1", "flux": "normalised L2 change", "zero_crossing_rate": "crossings per sample",
            "mfcc": "cepstral coefficient (dimensionless)",
        },
    }


def amplitude(asset_id: str, noise_start_s: float | None = None, noise_end_s: float | None = None) -> dict[str, Any]:
    data, sr = audio_service.load_audio(asset_id)
    try:
        return {"asset_id": asset_id, **dsp.amplitude_stats(data, sr, noise_start_s=noise_start_s, noise_end_s=noise_end_s)}
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc


def segments(asset_id: str, threshold_db: float = -40.0, min_silence_s: float = 0.2, min_segment_s: float = 0.1) -> dict[str, Any]:
    data, sr = audio_service.load_audio(asset_id)
    regions = dsp.segment_by_activity(data, sr, threshold_dbfs=float(threshold_db), min_silence_s=float(min_silence_s), min_segment_s=float(min_segment_s))
    return {
        "asset_id": asset_id,
        "threshold_dbfs": float(threshold_db),
        "min_silence_s": float(min_silence_s),
        "min_segment_s": float(min_segment_s),
        "method": "energy_vad_20ms_frames",
        "segments": regions,
        "count": len(regions),
    }
