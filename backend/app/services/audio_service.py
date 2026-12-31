"""Audio asset storage and decoding service.

Originals live in data/audio and are never modified. Every processed result is
a new asset in data/derived. The database stores metadata only; PCM is decoded
on demand from the preserved source file.
"""
from __future__ import annotations

import re
import shutil
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import UploadFile

from .. import config
from ..core import audio_io, dsp
from ..db import db, row_to_dict, utcnow
from ..errors import BadRequest, NotFound, ResourceInUse
from .job_service import active_jobs_referencing


def _now_id() -> str:
    return uuid.uuid4().hex[:12]


def _media_type(ext: str) -> str:
    return config.MEDIA_TYPES.get(ext.lower(), "application/octet-stream")


def row_to_asset(row: Any) -> dict[str, Any]:
    asset = row_to_dict(row)
    if asset is None:
        raise NotFound("Audio asset not found.")
    asset["url"] = f"/api/audio/{asset['id']}/file"
    asset["download_url"] = f"/api/audio/{asset['id']}/file?download=1"
    return asset


def list_assets(kind: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
    with db() as conn:
        if kind:
            rows = conn.execute("SELECT * FROM assets WHERE kind = ? ORDER BY created_at DESC LIMIT ?", (kind, int(limit))).fetchall()
        else:
            rows = conn.execute("SELECT * FROM assets ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    return [row_to_asset(r) for r in rows]


def get_asset(asset_id: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
    if row is None:
        raise NotFound(f"Audio asset '{asset_id}' was not found.")
    return row_to_asset(row)


def get_asset_path(asset_id: str) -> Path:
    asset = get_asset(asset_id)
    base = (config.AUDIO_DIR if asset["kind"] == "original" else config.DERIVED_DIR).resolve()
    path = (config.DATA_DIR / asset["path"]).resolve() if not Path(asset["path"]).is_absolute() else Path(asset["path"]).resolve()
    try:
        path.relative_to(config.DATA_DIR.resolve())
    except ValueError as exc:
        raise BadRequest("Stored asset path escapes the SONORA data directory.") from exc
    if not path.is_file():
        raise NotFound(f"Audio file for asset '{asset_id}' is missing from storage.")
    del base
    return path


def _safe_filename(filename: str | None) -> str:
    name = Path(filename or "recording.wav").name
    name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name).strip(" .") or "recording.wav"
    return name[:180]


async def import_upload(upload: UploadFile) -> dict[str, Any]:
    """Validate, persist and register an uploaded recording without modifying the original bytes."""
    original_name = _safe_filename(upload.filename)
    ext = Path(original_name).suffix.lower()
    if ext not in config.ALLOWED_EXTENSIONS:
        raise BadRequest(
            f"Unsupported file type '{ext or 'none'}'. Supported: {', '.join(sorted(config.ALLOWED_EXTENSIONS))}."
        )
    asset_id = _now_id()
    final_path = config.AUDIO_DIR / f"{asset_id}{ext}"
    tmp_path = config.TEMP_DIR / f"upload_{asset_id}.part"
    config.ensure_dirs()
    total = 0
    try:
        with open(tmp_path, "wb") as out:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > config.MAX_UPLOAD_BYTES:
                    raise BadRequest(
                        f"File exceeds the {config.MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit. "
                        "Convert or split the recording, or raise SONORA_MAX_UPLOAD_MB deliberately."
                    )
                out.write(chunk)
        if total == 0:
            raise BadRequest("Uploaded file is empty.")
        shutil.move(str(tmp_path), str(final_path))
        info = audio_io.probe_audio(final_path)
        if not info.get("sample_rate") or not info.get("channels"):
            # Some containers only expose stream info through decoding; validate explicitly.
            try:
                data, sr = audio_io.decode_audio(final_path)
            except Exception as exc:  # noqa: BLE001
                raise BadRequest(f"Could not decode audio: {exc}") from exc
            info.update(sample_rate=int(sr), channels=int(data.shape[1]), num_samples=int(data.shape[0]), duration=float(data.shape[0] / sr))
        name = Path(original_name).stem or "Recording"
        record = {
            "id": asset_id,
            "name": name,
            "original_name": original_name,
            "path": str(final_path.relative_to(config.DATA_DIR)).replace("\\", "/"),
            "media_type": _media_type(ext),
            "format": info.get("format") or ext.replace(".", "").upper(),
            "encoding": info.get("encoding"),
            "sample_rate": info.get("sample_rate"),
            "channels": info.get("channels"),
            "duration": info.get("duration"),
            "num_samples": info.get("num_samples"),
            "bit_depth": info.get("bit_depth"),
            "size_bytes": total,
            "kind": "original",
            "parent_id": None,
            "operation": "import",
            "created_at": utcnow(),
        }
        with db() as conn:
            conn.execute(
                """INSERT INTO assets (id, name, original_name, path, media_type, format, encoding, sample_rate,
                   channels, duration, num_samples, bit_depth, size_bytes, kind, parent_id, operation, created_at)
                   VALUES (:id, :name, :original_name, :path, :media_type, :format, :encoding, :sample_rate,
                   :channels, :duration, :num_samples, :bit_depth, :size_bytes, :kind, :parent_id, :operation, :created_at)""",
                record,
            )
        return {**get_asset(asset_id), "bit_rate": info.get("bit_rate")}
    except Exception:
        for path in (tmp_path, final_path):
            try:
                if path.exists():
                    path.unlink()
            except OSError:
                pass
        raise
    finally:
        await upload.close()


def save_audio_asset(
    samples: np.ndarray,
    sample_rate: int,
    *,
    parent_id: str | None,
    operation: str,
    name: str,
    kind: str = "processed",
    subtype: str = "PCM_24",
) -> dict[str, Any]:
    """Persist derived audio as a new WAV asset and register it."""
    data = dsp.as_2d(samples)
    if data.size == 0:
        raise BadRequest("Refusing to save empty audio.")
    if not np.all(np.isfinite(data)):
        raise BadRequest("Processing produced non-finite samples; output was not saved.")
    sr = int(sample_rate)
    asset_id = _now_id()
    ext = ".wav"
    path = config.DERIVED_DIR / f"{asset_id}{ext}"
    config.ensure_dirs()
    try:
        audio_io.write_wav(path, data, sr, subtype=subtype)
    except Exception as exc:  # noqa: BLE001
        if path.exists():
            path.unlink(missing_ok=True)
        raise BadRequest(f"Could not write processed audio: {exc}") from exc
    info = audio_io.probe_audio(path)
    record = {
        "id": asset_id,
        "name": name[:160],
        "original_name": None,
        "path": str(path.relative_to(config.DATA_DIR)).replace("\\", "/"),
        "media_type": "audio/wav",
        "format": info.get("format") or "WAV",
        "encoding": info.get("encoding") or subtype,
        "sample_rate": sr,
        "channels": int(data.shape[1]),
        "duration": float(data.shape[0] / sr),
        "num_samples": int(data.shape[0]),
        "bit_depth": info.get("bit_depth") or 24,
        "size_bytes": path.stat().st_size,
        "kind": kind,
        "parent_id": parent_id,
        "operation": operation[:240],
        "created_at": utcnow(),
    }
    with db() as conn:
        conn.execute(
            """INSERT INTO assets (id, name, original_name, path, media_type, format, encoding, sample_rate,
               channels, duration, num_samples, bit_depth, size_bytes, kind, parent_id, operation, created_at)
               VALUES (:id, :name, :original_name, :path, :media_type, :format, :encoding, :sample_rate,
               :channels, :duration, :num_samples, :bit_depth, :size_bytes, :kind, :parent_id, :operation, :created_at)""",
            record,
        )
    return get_asset(asset_id)


def load_audio(asset_id: str, start_s: float | None = None, end_s: float | None = None) -> tuple[np.ndarray, int]:
    asset = get_asset(asset_id)
    path = get_asset_path(asset_id)
    try:
        data, sr = audio_io.decode_audio(path, channels_hint=asset.get("channels"), sample_rate_hint=asset.get("sample_rate"))
    except Exception as exc:  # noqa: BLE001
        raise BadRequest(f"Could not decode asset '{asset_id}': {exc}") from exc
    if start_s is not None or end_s is not None:
        try:
            data = audio_io.slice_time(data, sr, start_s, end_s)
        except ValueError as exc:
            raise BadRequest(str(exc)) from exc
    return data, sr


def asset_detail(asset_id: str, include_stats: bool = True) -> dict[str, Any]:
    asset = get_asset(asset_id)
    if include_stats:
        data, sr = load_audio(asset_id)
        asset["stats"] = dsp.amplitude_stats(data, sr)
    return asset


def cleanup_derived(max_age_hours: float) -> dict[str, Any]:
    """Remove processed/derived assets (never originals) older than the cutoff."""
    if max_age_hours <= 0:
        return {"removed": 0, "freed_bytes": 0}
    cutoff = datetime.now(timezone.utc) - timedelta(hours=float(max_age_hours))
    removed = 0
    freed = 0
    with db() as conn:
        rows = conn.execute("SELECT * FROM assets WHERE kind != 'original'").fetchall()
        for row in rows:
            try:
                created = datetime.fromisoformat(row["created_at"])
            except ValueError:
                continue
            if created.tzinfo is None:
                created = created.replace(tzinfo=timezone.utc)
            if created < cutoff:
                path = path_for_row(row)
                if path and path.is_file():
                    freed += path.stat().st_size
                    try:
                        path.unlink()
                    except OSError:
                        continue
                conn.execute("DELETE FROM assets WHERE id = ?", (row["id"],))
                removed += 1
    return {"removed": removed, "freed_bytes": freed}


# Job types whose parameters can point at a recording.
ASSET_JOB_TYPES = ("transcribe", "classify", "batch_analysis", "pipeline")


def _descendant_ids(conn: Any, root_id: str) -> list[str]:
    """Ids of every asset derived (directly or indirectly) from `root_id`, in breadth-first order."""
    seen = {root_id}
    ordered: list[str] = []
    frontier = [root_id]
    while frontier:
        marks = ", ".join("?" for _ in frontier)
        rows = conn.execute(f"SELECT id FROM assets WHERE parent_id IN ({marks}) ORDER BY created_at, id", frontier).fetchall()
        frontier = []
        for row in rows:
            if row["id"] not in seen:
                seen.add(row["id"])
                ordered.append(row["id"])
                frontier.append(row["id"])
    return ordered


def delete_asset(asset_id: str) -> dict[str, Any]:
    """Permanently remove a recording, every version derived from it and the runs attached to them.

    Files on disk are removed before the database rows, so a file that cannot be deleted (for
    example because another program has it open) leaves the records intact and can be retried.
    Refused with 409 while a queued/running job still references one of the recordings. Job history
    and pipeline run history are kept as history; datasets, experiments and pipelines are untouched.
    """
    asset = get_asset(asset_id)
    with db() as conn:
        descendants = _descendant_ids(conn, asset_id)
        ids = [asset_id] + descendants
        marks = ", ".join("?" for _ in ids)
        rows = conn.execute(f"SELECT * FROM assets WHERE id IN ({marks})", ids).fetchall()
    by_id = {row["id"]: row for row in rows}
    ordered = [by_id[i] for i in ids if i in by_id]
    removed_ids = [row["id"] for row in ordered]

    blockers: list[dict[str, str]] = []
    seen_jobs: set[str] = set()
    for item_id in removed_ids:
        for job in active_jobs_referencing(item_id, ASSET_JOB_TYPES):
            if job["id"] not in seen_jobs:
                seen_jobs.add(job["id"])
                blockers.append(job)
    if blockers:
        listed = ", ".join(f"'{job['title']}' ({job['id']})" for job in blockers[:3])
        more = f" and {len(blockers) - 3} more" if len(blockers) > 3 else ""
        raise ResourceInUse(
            f"Recording '{asset['name']}' is still in use by an active job: {listed}{more}. "
            "Wait for it to finish or cancel it in the Job Center first.",
            extra={"job_ids": [job["id"] for job in blockers]},
        )

    freed = 0
    missing = 0
    for row in ordered:
        path = path_for_row(row)
        if path is None:
            continue
        if not path.exists():
            missing += 1
            continue
        try:
            size = path.stat().st_size
            path.unlink()
            freed += size
        except OSError as exc:
            raise ResourceInUse(
                f"Could not remove the audio file for '{row['name']}': {exc}. Close any program using it and try again.",
                extra={"failed_asset_id": row["id"]},
            ) from exc

    with db() as conn:
        marks = ", ".join("?" for _ in removed_ids)
        speech_runs = conn.execute(f"DELETE FROM speech_runs WHERE asset_id IN ({marks})", removed_ids).rowcount
        classification_runs = conn.execute(f"DELETE FROM classification_runs WHERE asset_id IN ({marks})", removed_ids).rowcount
        assets_deleted = conn.execute(f"DELETE FROM assets WHERE id IN ({marks})", removed_ids).rowcount
    return {
        "deleted": True,
        "id": asset_id,
        "name": asset["name"],
        "deleted_asset_ids": removed_ids,
        "assets_deleted": assets_deleted,
        "speech_runs_deleted": speech_runs,
        "classification_runs_deleted": classification_runs,
        "freed_bytes": freed,
        "files_missing": missing,
        "note": "Audio files and the transcripts/classification results attached to them were removed. Job and pipeline run history are kept; datasets, experiments and saved pipelines are not affected.",
    }


def path_for_row(row: Any) -> Path | None:
    try:
        raw = row["path"]
        path = Path(raw).resolve() if Path(raw).is_absolute() else (config.DATA_DIR / raw).resolve()
        path.relative_to(config.DATA_DIR.resolve())
        return path
    except Exception:  # noqa: BLE001
        return None
