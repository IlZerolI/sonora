"""Audio decoding, probing, WAV writing and waveform downsampling.

Decoding uses libsndfile (through soundfile) for WAV/FLAC/OGG/AIFF and falls
back to an FFmpeg pipe for compressed containers such as MP3, AAC and M4A.
Original files are never rewritten; processed audio is always written to a
new path by the service layer.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

SOUNDFILE_EXTENSIONS = {".wav", ".flac", ".ogg", ".aif", ".aiff"}
FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")


def _bit_depth_from_subtype(subtype: str | None) -> int | None:
    if not subtype:
        return None
    table = {"PCM_16": 16, "PCM_24": 24, "PCM_32": 32, "PCM_U8": 8, "PCM_S8": 8, "FLOAT": 32, "DOUBLE": 64}
    for key, value in table.items():
        if subtype.upper().startswith(key):
            return value
    return None


def _ffprobe(path: Path) -> dict[str, Any]:
    if not FFPROBE:
        return {}
    cmd = [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
        if proc.returncode != 0:
            return {}
        return json.loads(proc.stdout or "{}")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {}


def probe_audio(path: Path) -> dict[str, Any]:
    """Return codec/sample-rate/channel/duration information for an audio file."""
    path = Path(path)
    ext = path.suffix.lower().replace(".", "").upper() or "UNKNOWN"
    result: dict[str, Any] = {
        "format": ext,
        "encoding": None,
        "sample_rate": None,
        "channels": None,
        "duration": None,
        "num_samples": None,
        "bit_depth": None,
        "bit_rate": None,
    }

    # libsndfile gives reliable sample counts and subtype names for uncompressed/lossless files.
    try:
        with sf.SoundFile(str(path)) as handle:
            result.update(
                sample_rate=int(handle.samplerate),
                channels=int(handle.channels),
                num_samples=int(handle.frames),
                duration=float(handle.frames / handle.samplerate) if handle.samplerate else 0.0,
                encoding=handle.subtype,
                bit_depth=_bit_depth_from_subtype(handle.subtype),
                format=handle.format,
            )
    except Exception:
        pass

    meta = _ffprobe(path)
    streams = [s for s in meta.get("streams", []) if s.get("codec_type") == "audio"]
    stream = streams[0] if streams else {}
    fmt = meta.get("format", {})
    if stream:
        codec = stream.get("codec_name")
        long_name = stream.get("codec_long_name")
        if codec:
            result["encoding"] = long_name or codec
        try:
            result["bit_depth"] = result["bit_depth"] or int(stream.get("bits_per_raw_sample") or stream.get("bits_per_sample") or 0) or None
        except (TypeError, ValueError):
            pass
        if result["sample_rate"] is None and stream.get("sample_rate"):
            result["sample_rate"] = int(stream["sample_rate"])
        if result["channels"] is None and stream.get("channels"):
            result["channels"] = int(stream["channels"])
        if result["duration"] is None and stream.get("duration"):
            try:
                result["duration"] = float(stream["duration"])
            except (TypeError, ValueError):
                pass
        if stream.get("bit_rate"):
            try:
                result["bit_rate"] = int(stream["bit_rate"])
            except (TypeError, ValueError):
                pass
        if codec and result["format"] in {"UNKNOWN", "MOV", "MP4", "M4A"}:
            result["format"] = ext
        if result["encoding"] is None:
            result["encoding"] = codec

    # For lossy codecs a "bit depth" is not meaningful; report null rather than a misleading number.
    if result.get("encoding") and any(token in str(result["encoding"]).lower() for token in ("mp3", "aac", "vorbis", "opus", "mpeg")):
        result["bit_depth"] = None
        result["num_samples"] = result.get("num_samples")
    if result["duration"] is None and fmt.get("duration"):
        try:
            result["duration"] = float(fmt["duration"])
        except (TypeError, ValueError):
            pass
    if result["duration"] is not None and result["sample_rate"] and result["num_samples"] is None:
        result["num_samples"] = int(round(result["duration"] * result["sample_rate"]))
    if result["bit_rate"] is None and fmt.get("bit_rate"):
        try:
            result["bit_rate"] = int(fmt["bit_rate"])
        except (TypeError, ValueError):
            pass
    return result


def decode_audio(path: Path, channels_hint: int | None = None, sample_rate_hint: int | None = None) -> tuple[np.ndarray, int]:
    """Decode a file to float32 stereo/multi-channel samples shaped (samples, channels)."""
    path = Path(path)
    if path.suffix.lower() in SOUNDFILE_EXTENSIONS:
        try:
            data, sr = sf.read(str(path), dtype="float32", always_2d=True)
            return np.ascontiguousarray(data, dtype=np.float32), int(sr)
        except Exception:
            pass
    if not FFMPEG:
        raise RuntimeError(
            "This format needs FFmpeg for decoding, but ffmpeg was not found on PATH. "
            "Install FFmpeg or convert the file to WAV/FLAC/OGG."
        )
    channels = channels_hint
    sr = sample_rate_hint
    if not channels or not sr:
        info = probe_audio(path)
        channels = channels or info.get("channels") or 1
        sr = sr or info.get("sample_rate") or 44100
    cmd = [FFMPEG, "-v", "error", "-i", str(path), "-map", "0:a:0", "-f", "f32le", "-acodec", "pcm_f32le", "-ac", str(int(channels)), "-ar", str(int(sr)), "pipe:1"]
    proc = subprocess.run(cmd, capture_output=True, timeout=600, check=False)
    if proc.returncode != 0:
        message = proc.stderr.decode("utf-8", errors="replace").strip().splitlines()
        raise RuntimeError("FFmpeg could not decode the audio: " + (message[-1] if message else "unknown error"))
    data = np.frombuffer(proc.stdout, dtype="<f4")
    if data.size % int(channels) != 0:
        data = data[: data.size - (data.size % int(channels))]
    return np.ascontiguousarray(data.reshape(-1, int(channels)), dtype=np.float32), int(sr)


def write_wav(path: Path, samples: np.ndarray, sample_rate: int, subtype: str = "PCM_24") -> None:
    """Write float samples to a new WAV file. Existing files are overwritten only by explicit service calls."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.asarray(samples, dtype=np.float32)
    if data.ndim == 1:
        data = data[:, None]
    # libsndfile accepts FLOAT for full range; integer PCM clips to [-1, 1).
    sf.write(str(path), data, int(sample_rate), subtype=subtype, format="WAV")


def peak_envelope(samples: np.ndarray, buckets: int = 1600) -> dict[str, Any]:
    """Min/max/RMS envelope for every channel. The frontend never receives full PCM."""
    data = np.asarray(samples)
    if data.ndim == 1:
        data = data[:, None]
    n, channels = data.shape
    buckets = int(max(16, min(int(buckets), max(16, n))))
    edges = np.linspace(0, n, buckets + 1).astype(np.int64)
    result = []
    for c in range(channels):
        mins = np.empty(buckets, dtype=np.float32)
        maxs = np.empty(buckets, dtype=np.float32)
        rms = np.empty(buckets, dtype=np.float32)
        col = data[:, c]
        for i in range(buckets):
            a, b = int(edges[i]), int(edges[i + 1])
            if b <= a:
                b = min(n, a + 1)
            seg = col[a:b]
            mins[i] = float(np.min(seg))
            maxs[i] = float(np.max(seg))
            rms[i] = float(np.sqrt(np.mean(np.square(seg, dtype=np.float64))))
        result.append({"min": mins.tolist(), "max": maxs.tolist(), "rms": rms.tolist()})
    return {"buckets": buckets, "num_samples": int(n), "channels": result}


def slice_time(samples: np.ndarray, sample_rate: int, start_s: float | None = None, end_s: float | None = None) -> np.ndarray:
    data = np.asarray(samples)
    n = data.shape[0]
    start = 0 if start_s is None else max(0, int(round(float(start_s) * sample_rate)))
    end = n if end_s is None else min(n, int(round(float(end_s) * sample_rate)))
    start = min(start, n)
    if end <= start:
        raise ValueError("Selection end must be after selection start and inside the recording.")
    return np.ascontiguousarray(data[start:end])


def audio_file_response_info(path: Path, ext: str | None = None) -> tuple[str, str]:
    extension = (ext or Path(path).suffix).lower()
    media = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".aif": "audio/aiff", ".aiff": "audio/aiff"}.get(extension, "application/octet-stream")
    return media, extension
