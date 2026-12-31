"""SONORA digital signal processing engine.

Every function here is pure NumPy/SciPy and independently testable. No HTTP,
database or UI code is imported, so the same primitives are reused by the API,
pipeline engine, ML feature extraction and tests.

Conventions
-----------
* Audio arrays have shape (samples, channels) and dtype float32 unless noted.
* Frequencies are Hz, times are seconds, amplitudes are linear full-scale (1.0 = 0 dBFS).
* STFT frames are rows and frequency bins are columns.
"""
from __future__ import annotations

import math
from typing import Any, Iterable

import numpy as np
from scipy import fft as sp_fft
from scipy import signal as sp_signal
from scipy.signal import windows as sp_windows

EPS = 1e-12
CLIP_THRESHOLD = 0.999
FILTER_TYPES = {"lowpass", "highpass", "bandpass", "bandstop", "notch"}
FILTER_FAMILIES = {"fir", "iir"}
WINDOWS = {"hann", "hamming", "blackman", "rect", "blackmanharris"}


# ---------------------------------------------------------------------------
# Basic helpers
# ---------------------------------------------------------------------------
def as_2d(samples: np.ndarray) -> np.ndarray:
    data = np.asarray(samples, dtype=np.float32)
    if data.ndim == 1:
        data = data[:, None]
    if data.ndim != 2:
        raise ValueError("Audio must be a 1-D or 2-D (samples, channels) array.")
    return np.ascontiguousarray(data)


def to_mono(samples: np.ndarray) -> np.ndarray:
    data = np.asarray(samples, dtype=np.float64)
    if data.ndim == 1:
        return data
    if data.ndim == 2:
        return data.mean(axis=1)
    raise ValueError("Audio must be 1-D or 2-D.")


def db_from_amplitude(value: float | np.ndarray) -> float | np.ndarray:
    return 20.0 * np.log10(np.maximum(np.abs(value), EPS))


def amplitude_from_db(db: float) -> float:
    return float(10.0 ** (float(db) / 20.0))


def power_to_db(power: np.ndarray | float, floor_db: float | None = None) -> np.ndarray:
    db = 10.0 * np.log10(np.maximum(power, EPS))
    return np.maximum(db, floor_db) if floor_db is not None else db


def next_pow2(n: int) -> int:
    return 1 if n <= 1 else 1 << (int(n) - 1).bit_length()


def get_window(name: str, length: int, periodic: bool = True) -> np.ndarray:
    key = (name or "hann").lower()
    if key in {"rect", "rectangular", "boxcar"}:
        return np.ones(length, dtype=np.float64)
    if key not in WINDOWS:
        raise ValueError(f"Unknown window '{name}'. Choose one of: {', '.join(sorted(WINDOWS))}.")
    if key == "hann":
        return sp_windows.hann(length, sym=not periodic)
    if key == "hamming":
        return sp_windows.hamming(length, sym=not periodic)
    if key == "blackman":
        return sp_windows.blackman(length, sym=not periodic)
    return sp_windows.blackmanharris(length, sym=not periodic)


# ---------------------------------------------------------------------------
# Amplitude-domain analysis
# ---------------------------------------------------------------------------
def _frame_rms_nonoverlap(mono: np.ndarray, frame_len: int) -> np.ndarray:
    if mono.size == 0:
        return np.zeros(0, dtype=np.float64)
    frame_len = max(1, int(frame_len))
    n_frames = int(math.ceil(mono.size / frame_len))
    pad = n_frames * frame_len - mono.size
    if pad:
        mono = np.concatenate([mono, np.zeros(pad, dtype=mono.dtype)])
    frames = mono.reshape(n_frames, frame_len).astype(np.float64)
    return np.sqrt(np.mean(frames * frames, axis=1))


def _runs_from_mask(mask: np.ndarray) -> list[tuple[int, int]]:
    """Return half-open [start, end) index runs where mask is True."""
    runs: list[tuple[int, int]] = []
    start = None
    for i, value in enumerate(mask):
        if value and start is None:
            start = i
        elif not value and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(mask)))
    return runs


def _channel_amplitude_stats(mono: np.ndarray) -> dict[str, float | int]:
    n = int(mono.size)
    if n == 0:
        return {
            "peak": 0.0, "peak_dbfs": -240.0, "rms": 0.0, "rms_dbfs": -240.0,
            "mean": 0.0, "dc_offset": 0.0, "crest_factor": 0.0, "crest_factor_db": 0.0,
            "clipped_samples": 0, "clipped_ratio": 0.0,
        }
    peak = float(np.max(np.abs(mono)))
    rms = float(np.sqrt(np.mean(np.square(mono, dtype=np.float64))))
    mean = float(np.mean(mono))
    crest = peak / rms if rms > EPS else 0.0
    clipped = int(np.count_nonzero(np.abs(mono) >= CLIP_THRESHOLD))
    return {
        "peak": peak,
        "peak_dbfs": float(db_from_amplitude(peak)),
        "rms": rms,
        "rms_dbfs": float(db_from_amplitude(rms)),
        "mean": mean,
        "dc_offset": mean,
        "crest_factor": float(crest),
        "crest_factor_db": float(db_from_amplitude(crest)) if crest > 0 else 0.0,
        "clipped_samples": clipped,
        "clipped_ratio": float(clipped / n),
    }


def amplitude_stats(samples: np.ndarray, sample_rate: int, noise_start_s: float | None = None, noise_end_s: float | None = None) -> dict[str, Any]:
    """Peak/RMS/crest/clipping/silence statistics and an honest SNR estimate.

    SNR is only a true SNR when a noise-only reference region is provided. Without
    one, a quiet-frame estimate is returned and explicitly labelled as an estimate.
    """
    data = as_2d(samples)
    sr = int(sample_rate)
    mono = data.mean(axis=1).astype(np.float64)
    n = mono.size
    overall = _channel_amplitude_stats(mono)
    channels = []
    for c in range(data.shape[1]):
        stats = _channel_amplitude_stats(data[:, c].astype(np.float64))
        channels.append({"channel": c, **stats})

    abs_mono = np.abs(mono)
    if n:
        peak = float(overall["peak"])
        rms = float(overall["rms"])
        p95 = float(np.percentile(abs_mono, 95))
        p10 = float(np.percentile(abs_mono, 10))
        dynamic_range = float(db_from_amplitude(p95) - db_from_amplitude(p10)) if p95 > EPS else 0.0
        peak_to_rms = float(db_from_amplitude(peak) - db_from_amplitude(rms)) if peak > EPS and rms > EPS else 0.0
    else:
        dynamic_range = 0.0
        peak_to_rms = 0.0

    # Silence: 20 ms non-overlapping frames below -60 dBFS RMS.
    frame_len = max(1, int(round(sr * 0.020)))
    frame_rms = _frame_rms_nonoverlap(mono, frame_len)
    silence_threshold_db = -60.0
    threshold_linear = amplitude_from_db(silence_threshold_db)
    silent_mask = frame_rms < threshold_linear
    frame_s = frame_len / sr
    intervals = []
    for a, b in _runs_from_mask(silent_mask):
        start_s = a * frame_s
        end_s = min(n / sr, b * frame_s)
        if end_s - start_s > 0:
            intervals.append([round(start_s, 4), round(end_s, 4)])
    silent_seconds = float(sum(b - a for a, b in intervals))

    # SNR estimate.
    positive = frame_rms[frame_rms > 0]
    noise_floor = float(np.percentile(positive, 10)) if positive.size else 0.0
    snr_method = "estimated_from_quietest_frames"
    noise_rms = noise_floor
    if noise_start_s is not None and noise_end_s is not None and noise_end_s > noise_start_s:
        a = max(0, int(round(noise_start_s * sr)))
        b = min(n, int(round(noise_end_s * sr)))
        if b <= a:
            raise ValueError("Noise reference region is outside the recording.")
        ref = data[a:b].astype(np.float64)
        noise_rms = float(np.sqrt(np.mean(ref ** 2)))
        snr_method = "noise_reference_region"
    if noise_rms > EPS and overall["rms"] > EPS:
        snr_db = float(db_from_amplitude(overall["rms"]) - db_from_amplitude(noise_rms))
    else:
        snr_db = None

    return {
        "sample_rate": sr,
        "duration": float(n / sr) if sr else 0.0,
        "overall": {
            **overall,
            "peak_to_rms_db": peak_to_rms,
            "dynamic_range_p95_p10_db": dynamic_range,
            "clipping_detected": bool(overall["clipped_samples"] > 0),
        },
        "channels": channels,
        "silence": {
            "threshold_dbfs": silence_threshold_db,
            "frame_ms": 20,
            "silent_seconds": silent_seconds,
            "silent_ratio": float(silent_seconds / (n / sr)) if n and sr else 0.0,
            "intervals": intervals,
        },
        "snr": {
            "estimate_db": snr_db,
            "method": snr_method if snr_db is not None else None,
            "noise_floor_dbfs": float(db_from_amplitude(noise_floor)) if noise_floor > 0 else None,
            "is_reference_based": snr_method == "noise_reference_region",
        },
    }


# ---------------------------------------------------------------------------
# Frequency-domain analysis
# ---------------------------------------------------------------------------
def dft(x: Iterable[float] | np.ndarray) -> np.ndarray:
    """Direct O(N^2) DFT used as an educational reference and to test the FFT path."""
    values = np.asarray(list(x) if not isinstance(x, np.ndarray) else x, dtype=np.float64)
    if values.ndim != 1:
        raise ValueError("dft() expects a one-dimensional signal.")
    n = values.size
    k = np.arange(n).reshape(-1, 1)
    sample = np.arange(n).reshape(1, -1)
    matrix = np.exp(-2j * np.pi * k * sample / n)
    return matrix @ values


def fft_spectrum(samples: np.ndarray, sample_rate: int, window: str = "hann", n_fft: int | None = None, top_peaks: int = 6) -> dict[str, Any]:
    """Single-sided amplitude/power spectrum and PSD of the (mean-removed) signal."""
    sr = int(sample_rate)
    mono = to_mono(samples).astype(np.float64)
    if mono.size == 0:
        raise ValueError("Cannot analyse an empty recording.")
    # Bound memory on very long recordings; files remain untouched.
    max_samples = 4_000_000
    truncated = mono.size > max_samples
    if truncated:
        mono = mono[:max_samples]
    mono = mono - float(np.mean(mono))
    n = mono.size
    if n_fft is None:
        n_fft = max(4096, next_pow2(n))
        n_fft = min(n_fft, 1 << 21)
    n_fft = int(n_fft)
    if n_fft < 2:
        raise ValueError("n_fft must be at least 2.")
    win = get_window(window, n, periodic=False)
    spectrum = np.fft.rfft(mono * win, n=n_fft)
    magnitude = np.abs(spectrum) / max(win.sum(), EPS)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    # Scale non-DC, non-Nyquist bins by 2 for one-sided amplitude.
    if n_fft % 2 == 0:
        magnitude[1:-1] *= 2.0
    else:
        magnitude[1:] *= 2.0
    power = magnitude ** 2
    psd = (np.abs(spectrum) ** 2) / (sr * max(float(np.sum(win * win)), EPS))
    if n_fft % 2 == 0:
        psd[1:-1] *= 2.0
    else:
        psd[1:] *= 2.0

    peaks: list[dict[str, float]] = []
    if magnitude.size > 3:
        bin_width = sr / n_fft
        distance = max(1, int(20.0 / max(bin_width, EPS)))
        idx, _ = sp_signal.find_peaks(magnitude, distance=distance)
        idx = idx[freqs[idx] >= 20.0]
        if idx.size:
            order = np.argsort(magnitude[idx])[::-1][: max(1, int(top_peaks))]
            for i in idx[order]:
                peaks.append({
                    "frequency_hz": float(freqs[i]),
                    "magnitude": float(magnitude[i]),
                    "magnitude_db": float(db_from_amplitude(magnitude[i])),
                })
    return {
        "freqs": freqs,
        "magnitude": magnitude,
        "power": power,
        "psd": psd,
        "peaks": peaks,
        "n_fft": n_fft,
        "window": window,
        "truncated": truncated,
        "analysed_samples": int(n),
    }


def stft(samples: np.ndarray, sample_rate: int, n_fft: int = 2048, hop_length: int = 512, window: str = "hann", center: bool = True) -> np.ndarray:
    """Short-time Fourier transform returned as complex (frames, n_fft//2+1)."""
    mono = to_mono(samples).astype(np.float64)
    n_fft = int(n_fft)
    hop_length = int(hop_length)
    if n_fft < 16 or n_fft % 2:
        raise ValueError("n_fft must be an even integer of at least 16.")
    if hop_length < 1:
        raise ValueError("hop_length must be at least 1.")
    if mono.size == 0:
        mono = np.zeros(n_fft, dtype=np.float64)
    if center:
        pad = n_fft // 2
        mode = "reflect" if mono.size > pad else "constant"
        mono = np.pad(mono, (pad, pad), mode=mode)
    if mono.size < n_fft:
        mono = np.pad(mono, (0, n_fft - mono.size))
    win = get_window(window, n_fft, periodic=True)
    frames = np.lib.stride_tricks.sliding_window_view(mono, n_fft)[::hop_length]
    framed = frames * win
    return np.fft.rfft(framed, axis=1)


def stft_frequencies(sample_rate: int, n_fft: int) -> np.ndarray:
    return np.fft.rfftfreq(int(n_fft), d=1.0 / int(sample_rate))


def frame_times(num_frames: int, hop_length: int, sample_rate: int, center: bool = True) -> np.ndarray:
    offset = (int(hop_length) / 2.0 / int(sample_rate)) if center else 0.0
    return np.arange(int(num_frames), dtype=np.float64) * (int(hop_length) / int(sample_rate)) + offset


# ---------------------------------------------------------------------------
# Mel / MFCC
# ---------------------------------------------------------------------------
def hz_to_mel(freq: np.ndarray | float) -> np.ndarray | float:
    """HTK mel scale: m = 2595 * log10(1 + f / 700)."""
    return 2595.0 * np.log10(1.0 + np.asarray(freq, dtype=np.float64) / 700.0)


def mel_to_hz(mel: np.ndarray | float) -> np.ndarray | float:
    return 700.0 * (10.0 ** (np.asarray(mel, dtype=np.float64) / 2595.0) - 1.0)


def mel_filterbank(sample_rate: int, n_fft: int, n_mels: int = 64, fmin: float = 0.0, fmax: float | None = None) -> np.ndarray:
    """Triangular HTK mel filterbank, area-normalised (Slaney style), shape (n_mels, bins)."""
    sr = float(sample_rate)
    n_fft = int(n_fft)
    n_mels = int(n_mels)
    if n_mels < 1 or n_mels > 512:
        raise ValueError("n_mels must be between 1 and 512.")
    nyquist = sr / 2.0
    fmin = max(0.0, float(fmin))
    fmax = nyquist if fmax is None else float(fmax)
    if not (0.0 <= fmin < fmax <= nyquist):
        raise ValueError("Require 0 <= fmin < fmax <= Nyquist frequency.")
    fft_freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    mel_points = np.linspace(float(hz_to_mel(fmin)), float(hz_to_mel(fmax)), n_mels + 2)
    hz_points = mel_to_hz(mel_points)
    bins = np.clip(np.floor((n_fft + 1) * hz_points / sr).astype(int), 0, fft_freqs.size - 1)
    bank = np.zeros((n_mels, fft_freqs.size), dtype=np.float64)
    for m in range(1, n_mels + 1):
        left, center, right = int(bins[m - 1]), int(bins[m]), int(bins[m + 1])
        if center <= left:
            center = min(left + 1, fft_freqs.size - 1)
        if right <= center:
            right = min(center + 1, fft_freqs.size - 1)
        for k in range(left, center):
            bank[m - 1, k] = (fft_freqs[k] - fft_freqs[left]) / max(fft_freqs[center] - fft_freqs[left], EPS)
        for k in range(center, right):
            bank[m - 1, k] = (fft_freqs[right] - fft_freqs[k]) / max(fft_freqs[right] - fft_freqs[center], EPS)
        area = float(hz_points[m + 1] - hz_points[m - 1])
        if area > 0:
            bank[m - 1] *= 2.0 / area
    return bank


def mel_center_frequencies(sample_rate: int, n_mels: int = 64, fmin: float = 0.0, fmax: float | None = None) -> np.ndarray:
    nyquist = int(sample_rate) / 2.0
    fmax = nyquist if fmax is None else min(float(fmax), nyquist)
    points = np.linspace(float(hz_to_mel(fmin)), float(hz_to_mel(fmax)), int(n_mels) + 2)
    return np.asarray(mel_to_hz(points[1:-1]), dtype=np.float64)


def mel_spectrogram(power: np.ndarray, sample_rate: int, n_fft: int, n_mels: int = 64, fmin: float = 0.0, fmax: float | None = None) -> np.ndarray:
    """Project an STFT power spectrogram (frames, bins) onto mel filters -> (frames, n_mels)."""
    bank = mel_filterbank(sample_rate, n_fft, n_mels=n_mels, fmin=fmin, fmax=fmax)
    return np.asarray(power, dtype=np.float64) @ bank.T


def mfcc(power: np.ndarray, sample_rate: int, n_fft: int, n_mfcc: int = 20, n_mels: int = 64, fmin: float = 0.0, fmax: float | None = None) -> np.ndarray:
    """Mel-frequency cepstral coefficients from an STFT power spectrogram -> (frames, n_mfcc)."""
    mel_power = mel_spectrogram(power, sample_rate, n_fft, n_mels=max(n_mels, n_mfcc), fmin=fmin, fmax=fmax)
    log_mel = np.log(np.maximum(mel_power, EPS))
    coeffs = sp_fft.dct(log_mel, type=2, axis=1, norm="ortho")
    return coeffs[:, : int(n_mfcc)]


# ---------------------------------------------------------------------------
# Spectral features
# ---------------------------------------------------------------------------
def spectral_features(magnitude: np.ndarray, sample_rate: int, n_fft: int, rolloff_percent: float = 0.85) -> dict[str, np.ndarray]:
    """Frame-wise centroid, bandwidth, rolloff, flatness and flux from a magnitude STFT."""
    mag = np.asarray(magnitude, dtype=np.float64)
    if mag.ndim != 2:
        raise ValueError("magnitude must have shape (frames, bins).")
    power = mag ** 2
    freqs = stft_frequencies(sample_rate, n_fft)
    total = np.sum(power, axis=1)
    safe_total = np.maximum(total, EPS)
    centroid = np.sum(power * freqs[None, :], axis=1) / safe_total
    deviation = freqs[None, :] - centroid[:, None]
    bandwidth = np.sqrt(np.sum(power * deviation ** 2, axis=1) / safe_total)
    cumulative = np.cumsum(power, axis=1)
    threshold = rolloff_percent * total
    rolloff_idx = np.argmax(cumulative >= threshold[:, None], axis=1)
    rolloff_idx = np.minimum(rolloff_idx, freqs.size - 1)
    rolloff = freqs[rolloff_idx]
    flatness = np.exp(np.mean(np.log(power + EPS), axis=1)) / np.maximum(np.mean(power + EPS, axis=1), EPS)
    # Normalised Euclidean spectral flux; first frame is zero.
    norms = np.maximum(np.sqrt(np.sum(power, axis=1, keepdims=True)), EPS)
    normalised = mag / norms
    flux = np.zeros(mag.shape[0], dtype=np.float64)
    if mag.shape[0] > 1:
        flux[1:] = np.sqrt(np.sum(np.diff(normalised, axis=0) ** 2, axis=1))
    return {
        "centroid": centroid,
        "bandwidth": bandwidth,
        "rolloff": rolloff,
        "flatness": flatness,
        "flux": flux,
    }


def zero_crossing_rate(samples: np.ndarray) -> float:
    mono = to_mono(samples)
    if mono.size < 2:
        return 0.0
    return float(np.count_nonzero(np.diff(np.signbit(mono))) / (mono.size - 1))


# ---------------------------------------------------------------------------
# Spectrogram display preparation
# ---------------------------------------------------------------------------
def _pool_axis(array: np.ndarray, target: int, axis: int, mode: str = "mean") -> np.ndarray:
    """Pool an array along an axis to at most target entries."""
    length = array.shape[axis]
    target = int(target)
    if length <= target or target < 1:
        return array
    edges = np.linspace(0, length, target + 1).astype(int)
    pieces = []
    for i in range(target):
        a, b = int(edges[i]), int(edges[i + 1])
        if b <= a:
            b = min(length, a + 1)
        segment = np.take(array, np.arange(a, b), axis=axis)
        pieces.append(np.max(segment, axis=axis, keepdims=True) if mode == "max" else np.mean(segment, axis=axis, keepdims=True))
    return np.concatenate(pieces, axis=axis)


def spectrogram_display(
    samples: np.ndarray,
    sample_rate: int,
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
    """Compute a compact, correctly labelled spectrogram matrix for the viewer.

    Returns data as [frequency][time] in display units plus the real axis
    values. Linear power is pooled first so dB averaging does not distort energy.
    """
    sr = int(sample_rate)
    mono = to_mono(samples).astype(np.float64)
    if mono.size == 0:
        raise ValueError("Cannot analyse an empty recording.")
    n_fft, hop_length = int(n_fft), int(hop_length)
    width, height, n_mels = int(width), int(height), int(n_mels)
    if not (16 <= width <= 4000 and 16 <= height <= 2000):
        raise ValueError("Display width/height out of range.")
    if not (32 <= n_fft <= 32768):
        raise ValueError("n_fft must be between 32 and 32768.")
    if not (1 <= hop_length <= 16384):
        raise ValueError("hop_length must be between 1 and 16384.")
    scale = (scale or "mel").lower()
    if scale not in {"linear", "log", "mel"}:
        raise ValueError("scale must be linear, log or mel.")
    representation = (representation or "db").lower()
    if representation not in {"db", "magnitude", "power"}:
        raise ValueError("representation must be db, magnitude or power.")
    nyquist = sr / 2.0
    fmin = max(0.0, float(fmin))
    if fmax is None or fmax <= 0:
        fmax = nyquist
    fmax = min(float(fmax), nyquist)
    if fmax <= fmin:
        raise ValueError("fmax must be greater than fmin and no higher than Nyquist.")

    spectrum = stft(mono, sr, n_fft=n_fft, hop_length=hop_length, window=window, center=True)
    power = np.abs(spectrum) ** 2
    duration = mono.size / sr
    linear_freqs = stft_frequencies(sr, n_fft)

    if scale == "mel":
        n_mels = max(8, min(n_mels, 256))
        power_2d = mel_spectrogram(power, sr, n_fft, n_mels=n_mels, fmin=fmin, fmax=fmax)
        freqs = mel_center_frequencies(sr, n_mels=n_mels, fmin=fmin, fmax=fmax)
        if n_mels > height:
            power_2d = _pool_axis(power_2d, height, axis=1, mode="max")
            freqs = _pool_axis(freqs[None, :], height, axis=1, mode="mean")[0]
    elif scale == "log":
        low = max(fmin, 20.0)
        if fmax <= low * 1.01:
            low = fmin
        target_freqs = np.geomspace(low, fmax, num=max(8, height))
        # Interpolate log-power so low-frequency detail is preserved.
        log_power = np.log(np.maximum(power, EPS))
        idx = np.searchsorted(linear_freqs, target_freqs)
        idx = np.clip(idx, 1, linear_freqs.size - 1)
        left_f = linear_freqs[idx - 1]
        right_f = linear_freqs[idx]
        frac = np.clip((target_freqs - left_f) / np.maximum(right_f - left_f, EPS), 0.0, 1.0)
        sampled = log_power[:, idx - 1] * (1 - frac)[None, :] + log_power[:, idx] * frac[None, :]
        power_2d = np.exp(sampled)
        freqs = target_freqs
    else:
        mask = (linear_freqs >= fmin) & (linear_freqs <= fmax)
        if not np.any(mask):
            mask = np.ones_like(linear_freqs, dtype=bool)
        power_2d = power[:, mask]
        freqs = linear_freqs[mask]
        if freqs.size > height:
            power_2d = _pool_axis(power_2d, height, axis=1, mode="max")
            freqs = _pool_axis(freqs[None, :], power_2d.shape[1], axis=1, mode="mean")[0]

    power_2d = _pool_axis(power_2d, width, axis=0, mode="mean")
    power_2d = np.maximum(power_2d, 0.0)

    if representation == "db":
        db = 10.0 * np.log10(np.maximum(power_2d, EPS))
        vmax = float(np.max(db)) if db.size else -120.0
        vmin = float(vmax - max(10.0, min(float(dynamic_range_db), 160.0)))
        display = np.clip(db, vmin, vmax)
    elif representation == "magnitude":
        display = np.sqrt(power_2d)
        vmin = 0.0
        vmax = float(np.max(display)) if display.size else 0.0
    else:
        display = power_2d
        vmin = 0.0
        vmax = float(np.max(display)) if display.size else 0.0
    display = display.T  # rows = frequency, columns = time
    out_times = np.linspace(0.0, duration, display.shape[1]) if display.shape[1] else np.zeros(0)
    return {
        "freqs": freqs.astype(float).tolist(),
        "times": out_times.astype(float).tolist(),
        "data": np.round(display, 5).tolist(),
        "vmin": round(vmin, 5),
        "vmax": round(vmax, 5),
        "unit": "dBFS" if representation == "db" else ("linear magnitude" if representation == "magnitude" else "linear power"),
        "scale": scale,
        "representation": representation,
        "n_fft": n_fft,
        "hop_length": hop_length,
        "window": window,
        "n_mels": n_mels if scale == "mel" else None,
        "fmin": fmin,
        "fmax": fmax,
        "frames": int(spectrum.shape[0]),
        "bins": int(spectrum.shape[1]),
        "display_shape": [int(display.shape[0]), int(display.shape[1])],
        "frequency_resolution_hz": float(sr / n_fft),
        "time_resolution_s": float(hop_length / sr),
        "window_duration_s": float(n_fft / sr),
    }


# ---------------------------------------------------------------------------
# Filter design and application
# ---------------------------------------------------------------------------
def normalize_filter_spec(spec: dict[str, Any], sample_rate: int) -> dict[str, Any]:
    sr = int(sample_rate)
    nyquist = sr / 2.0
    family = str(spec.get("family", "iir")).lower()
    ftype = str(spec.get("type", "lowpass")).lower()
    if family not in FILTER_FAMILIES:
        raise ValueError("Filter family must be 'fir' or 'iir'.")
    if ftype not in FILTER_TYPES:
        raise ValueError(f"Filter type must be one of: {', '.join(sorted(FILTER_TYPES))}.")
    order = int(spec.get("order", 4 if family == "iir" else 101))
    zero_phase = bool(spec.get("zero_phase", True))
    q = float(spec.get("q", 8.0))
    if not (q > 0.1):
        raise ValueError("Notch Q must be greater than 0.1.")

    if family == "iir":
        if not (1 <= order <= 12):
            raise ValueError("IIR order must be between 1 and 12 for numerical stability.")
        numtaps = None
    else:
        if not (3 <= order <= 4097):
            raise ValueError("FIR order (tap count) must be between 3 and 4097.")
        numtaps = order

    cutoff: float | list[float]
    if ftype in {"bandpass", "bandstop"}:
        low = float(spec.get("cutoff_low_hz", 300.0))
        high = float(spec.get("cutoff_high_hz", 3400.0))
        if not (0.0 < low < high < nyquist):
            raise ValueError(f"Band edges must satisfy 0 < low < high < Nyquist ({nyquist:.1f} Hz).")
        cutoff = [low, high]
        if family == "fir" and numtaps % 2 == 0:
            raise ValueError("FIR band filters require an odd tap count.")
    elif ftype == "notch":
        center = float(spec.get("cutoff_hz", 50.0))
        half_band = center / (2.0 * q)
        low = center - half_band
        high = center + half_band
        if not (0.0 < center < nyquist):
            raise ValueError(f"Notch centre must be between 0 and Nyquist ({nyquist:.1f} Hz).")
        if low <= 0.0 or high >= nyquist:
            raise ValueError("Notch bandwidth reaches 0 Hz or Nyquist; increase Q or change the centre frequency.")
        cutoff = [low, high]
        if family == "fir" and numtaps % 2 == 0:
            raise ValueError("FIR notch filters require an odd tap count.")
    else:
        center = float(spec.get("cutoff_hz", 1000.0))
        if not (0.0 < center < nyquist):
            raise ValueError(f"Cutoff must be between 0 and Nyquist ({nyquist:.1f} Hz).")
        cutoff = center

    window = str(spec.get("window", "hamming")).lower()
    if window not in {"hamming", "hann", "blackman", "kaiser"}:
        raise ValueError("FIR window must be hamming, hann, blackman or kaiser.")
    return {
        "family": family,
        "type": ftype,
        "order": order,
        "numtaps": numtaps,
        "cutoff": cutoff,
        "q": q,
        "zero_phase": zero_phase,
        "window": window,
    }


def _design_filter(spec: dict[str, Any], sample_rate: int) -> dict[str, Any]:
    norm = normalize_filter_spec(spec, sample_rate)
    sr = int(sample_rate)
    btype = {"lowpass": "lowpass", "highpass": "highpass", "bandpass": "bandpass", "bandstop": "bandstop", "notch": "bandstop"}[norm["type"]]
    if norm["family"] == "iir":
        sos = sp_signal.butter(norm["order"], norm["cutoff"], btype=btype, output="sos", fs=sr)
        return {**norm, "btype": btype, "sos": sos, "b": None}
    pass_zero = norm["type"] in {"lowpass", "bandstop", "notch"}
    window_arg: Any = norm["window"]
    if window_arg == "kaiser":
        window_arg = ("kaiser", 8.6)
    taps = sp_signal.firwin(norm["numtaps"], norm["cutoff"], pass_zero=pass_zero, window=window_arg, fs=sr)
    return {**norm, "btype": btype, "b": taps, "sos": None}


def apply_filter(samples: np.ndarray, sample_rate: int, spec: dict[str, Any]) -> np.ndarray:
    """Apply a designed FIR or IIR filter. Returns float32 with the same shape."""
    data = as_2d(samples).astype(np.float64)
    designed = _design_filter(spec, sample_rate)
    if designed["family"] == "iir":
        sos = designed["sos"]
        if designed["zero_phase"]:
            padlen = 3 * (2 * len(sos) + 1 - min((sos[:, 2] == 0).sum(), (sos[:, 5] == 0).sum()))
            if data.shape[0] > padlen:
                out = sp_signal.sosfiltfilt(sos, data, axis=0)
            else:
                out = sp_signal.sosfilt(sos, data, axis=0)
        else:
            out = sp_signal.sosfilt(sos, data, axis=0)
    else:
        b = designed["b"]
        if designed["zero_phase"] and data.shape[0] > 3 * len(b):
            out = sp_signal.filtfilt(b, [1.0], data, axis=0)
        else:
            out = sp_signal.lfilter(b, [1.0], data, axis=0)
    return np.ascontiguousarray(out, dtype=np.float32)


def filter_response(spec: dict[str, Any], sample_rate: int, n_points: int = 600, f_min: float = 10.0) -> dict[str, Any]:
    """Frequency response (dB and unwrapped phase) of the designed filter."""
    sr = int(sample_rate)
    designed = _design_filter(spec, sr)
    low = max(1.0, min(float(f_min), sr / 2.0 / 2.0))
    freqs = np.geomspace(low, sr / 2.0, int(n_points))
    if designed["family"] == "iir":
        _, h = sp_signal.sosfreqz(designed["sos"], worN=freqs, fs=sr)
    else:
        _, h = sp_signal.freqz(designed["b"], worN=freqs, fs=sr)
    magnitude = np.abs(h)
    phase = np.unwrap(np.angle(h))
    if designed["zero_phase"]:
        # Forward-backward filtering applies |H| twice and cancels the phase.
        magnitude = magnitude ** 2
        phase = np.zeros_like(phase)
    return {
        "freqs": freqs.astype(float).tolist(),
        "magnitude_db": (20.0 * np.log10(np.maximum(magnitude, EPS))).astype(float).tolist(),
        "phase_rad": phase.astype(float).tolist(),
        "spec": {k: v for k, v in designed.items() if k not in {"sos", "b"}},
        "coefficients": {
            "b": designed["b"].astype(float).tolist() if designed["b"] is not None else None,
            "sos": designed["sos"].astype(float).tolist() if designed["sos"] is not None else None,
        },
    }


# ---------------------------------------------------------------------------
# Time-domain transforms
# ---------------------------------------------------------------------------
def resample(samples: np.ndarray, sample_rate: int, target_sample_rate: int) -> np.ndarray:
    sr = int(sample_rate)
    target = int(target_sample_rate)
    if not (4000 <= target <= 192000):
        raise ValueError("Target sample rate must be between 4,000 and 192,000 Hz.")
    data = as_2d(samples)
    if target == sr:
        return data.copy()
    g = math.gcd(sr, target)
    out = sp_signal.resample_poly(data.astype(np.float64), target // g, sr // g, axis=0)
    return np.ascontiguousarray(out, dtype=np.float32)


def convert_channels(samples: np.ndarray, mode: str) -> np.ndarray:
    data = as_2d(samples)
    mode = (mode or "").lower()
    channels = data.shape[1]
    if mode == "mono":
        return np.ascontiguousarray(data.mean(axis=1, keepdims=True), dtype=np.float32)
    if mode == "stereo":
        if channels == 1:
            return np.ascontiguousarray(np.repeat(data, 2, axis=1), dtype=np.float32)
        if channels == 2:
            return data.copy()
        return np.ascontiguousarray(data[:, :2], dtype=np.float32)
    raise ValueError("Channel mode must be 'mono' or 'stereo'.")


def apply_gain(samples: np.ndarray, gain_db: float) -> np.ndarray:
    gain = amplitude_from_db(float(gain_db))
    return np.ascontiguousarray(as_2d(samples) * gain, dtype=np.float32)


def normalize_peak(samples: np.ndarray, target_dbfs: float = -1.0) -> np.ndarray:
    if not (-60.0 <= float(target_dbfs) <= 0.0):
        raise ValueError("Normalisation target must be between -60 and 0 dBFS.")
    data = as_2d(samples)
    peak = float(np.max(np.abs(data))) if data.size else 0.0
    if peak <= EPS:
        raise ValueError("Cannot normalise a silent signal (peak amplitude is zero).")
    gain = amplitude_from_db(float(target_dbfs)) / peak
    return np.ascontiguousarray(data * gain, dtype=np.float32)


def apply_fade(samples: np.ndarray, sample_rate: int, fade_in_s: float = 0.0, fade_out_s: float = 0.0) -> np.ndarray:
    data = as_2d(samples).copy()
    n = data.shape[0]
    sr = int(sample_rate)
    fade_in = max(0.0, float(fade_in_s))
    fade_out = max(0.0, float(fade_out_s))
    if fade_in + fade_out > n / sr + 1e-9:
        raise ValueError("Fade in + fade out cannot exceed the recording duration.")
    in_samples = int(round(fade_in * sr))
    out_samples = int(round(fade_out * sr))
    if in_samples > 0:
        ramp = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, in_samples, endpoint=True))
        data[:in_samples] *= ramp[:, None].astype(np.float32)
    if out_samples > 0:
        ramp = 0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, out_samples, endpoint=True))
        data[-out_samples:] *= ramp[:, None].astype(np.float32)
    return np.ascontiguousarray(data, dtype=np.float32)


def trim(samples: np.ndarray, sample_rate: int, start_s: float = 0.0, end_s: float | None = None) -> np.ndarray:
    data = as_2d(samples)
    sr = int(sample_rate)
    n = data.shape[0]
    start = max(0, int(round(float(start_s) * sr)))
    end = n if end_s is None else int(round(float(end_s) * sr))
    end = min(n, end)
    if start >= n:
        raise ValueError("Trim start is beyond the end of the recording.")
    if end - start < 1:
        raise ValueError("Trim region is empty.")
    return np.ascontiguousarray(data[start:end], dtype=np.float32)


def segment_by_activity(
    samples: np.ndarray,
    sample_rate: int,
    threshold_dbfs: float = -40.0,
    min_silence_s: float = 0.2,
    min_segment_s: float = 0.1,
    frame_ms: float = 20.0,
) -> list[dict[str, float]]:
    """Split audio into active regions separated by silence (simple energy VAD)."""
    mono = to_mono(samples)
    sr = int(sample_rate)
    frame_len = max(1, int(round(sr * frame_ms / 1000.0)))
    rms = _frame_rms_nonoverlap(mono, frame_len)
    if rms.size == 0:
        return []
    active = rms >= amplitude_from_db(float(threshold_dbfs))
    runs = _runs_from_mask(active)
    if not runs:
        return []
    frame_s = frame_len / sr
    min_gap_frames = max(0, int(round(min_silence_s / frame_s)))
    merged: list[list[int]] = []
    for a, b in runs:
        if merged and a - merged[-1][1] < min_gap_frames:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    duration = mono.size / sr
    segments = []
    for a, b in merged:
        start_s = a * frame_s
        end_s = min(duration, b * frame_s)
        if end_s - start_s >= float(min_segment_s):
            segments.append({"start": round(start_s, 4), "end": round(end_s, 4), "duration": round(end_s - start_s, 4)})
    return segments


def spectral_noise_reduce(
    samples: np.ndarray,
    sample_rate: int,
    noise_start_s: float = 0.0,
    noise_end_s: float = 0.3,
    reduction_db: float = 12.0,
    sensitivity: float = 1.5,
    n_fft: int = 1024,
    hop_length: int = 256,
) -> np.ndarray:
    """Experimental spectral-gating noise reducer.

    The noise profile comes from the selected region (assumed to contain noise
    only). Gain is floored at -reduction_db. This can reduce steady background
    noise but also removes quiet signal detail and may introduce musical noise.
    """
    data = as_2d(samples).astype(np.float64)
    sr = int(sample_rate)
    n = data.shape[0]
    start = max(0, int(round(float(noise_start_s) * sr)))
    end = min(n, int(round(float(noise_end_s) * sr)))
    if end <= start:
        raise ValueError("Noise profile region must be non-empty and inside the recording.")
    if not (0.0 <= float(reduction_db) <= 60.0):
        raise ValueError("reduction_db must be between 0 and 60 dB.")
    if float(sensitivity) <= 0:
        raise ValueError("sensitivity must be greater than 0.")
    floor = amplitude_from_db(-abs(float(reduction_db)))
    out = np.empty_like(data)
    for c in range(data.shape[1]):
        x = data[:, c]
        _, times, z = sp_signal.stft(
            x, fs=sr, window="hann", nperseg=int(n_fft), noverlap=int(n_fft) - int(hop_length), boundary="zeros", padded=True
        )
        # scipy.stft returns Zxx as (freq, frames); work in (frames, freq) for broadcasting.
        magnitude = np.abs(z).T
        noise_frames = (times >= noise_start_s) & (times < noise_end_s)
        if not np.any(noise_frames):
            nearest = int(np.argmin(np.abs(times - (noise_start_s + noise_end_s) / 2.0)))
            noise_profile = magnitude[nearest]
        else:
            noise_profile = np.mean(magnitude[noise_frames], axis=0)
        threshold = noise_profile * float(sensitivity)
        mask = (magnitude - threshold) / np.maximum(magnitude, EPS)
        mask = np.clip(mask, floor, 1.0)
        # boundary=True mirrors the zero padding added by stft, so the inverse is well defined (NOLA holds).
        _, y = sp_signal.istft(z * mask.T, fs=sr, window="hann", nperseg=int(n_fft), noverlap=int(n_fft) - int(hop_length), boundary=True)
        if y.size < n:
            y = np.pad(y, (0, n - y.size))
        out[:, c] = y[:n]
    return np.ascontiguousarray(out, dtype=np.float32)


# ---------------------------------------------------------------------------
# Feature extraction for ML
# ---------------------------------------------------------------------------
def extract_feature_vector(samples: np.ndarray, sample_rate: int, n_mfcc: int = 20, n_mels: int = 64, n_fft: int = 2048, hop_length: int = 512) -> np.ndarray:
    """Fixed-size acoustic feature vector: MFCC mean/std (skip c0) + spectral summaries.

    This is intentionally a compact, deterministic baseline representation for
    classical ML experiments, not a learned embedding.
    """
    sr = int(sample_rate)
    if sr != 22050:
        data = resample(samples, sr, 22050)
        sr = 22050
    else:
        data = as_2d(samples)
    mono = to_mono(data)
    if mono.size < 256:
        mono = np.pad(mono, (0, 256 - mono.size))
    spec = stft(mono, sr, n_fft=n_fft, hop_length=hop_length)
    mag = np.abs(spec)
    power = mag ** 2
    coeffs = mfcc(power, sr, n_fft, n_mfcc=max(n_mfcc, 13), n_mels=max(n_mels, 32))
    feats = spectral_features(mag, sr, n_fft)
    vector: list[float] = []
    for c in range(1, max(n_mfcc, 13)):
        vector.append(float(np.mean(coeffs[:, c])))
        vector.append(float(np.std(coeffs[:, c])))
    vector.extend([
        float(np.mean(feats["centroid"])), float(np.std(feats["centroid"])),
        float(np.mean(feats["bandwidth"])), float(np.std(feats["bandwidth"])),
        float(np.mean(feats["rolloff"])), float(np.std(feats["rolloff"])),
        float(np.mean(feats["flatness"])), float(np.std(feats["flatness"])),
        float(np.mean(feats["flux"])), float(np.std(feats["flux"])),
        zero_crossing_rate(mono),
    ])
    vec = np.nan_to_num(np.asarray(vector, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)
    return vec
