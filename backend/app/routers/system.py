"""Health, system information, model status and maintenance."""
from __future__ import annotations

import sys
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import config
from ..db import db, get_setting, set_setting
from ..services import audio_service, classification_service, job_service, ml_service, speech_service

router = APIRouter(prefix="/api", tags=["system"])


def _dir_size(path: Any) -> int:
    if not path.exists():
        return 0
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


# Every count that /api/system and /api/overview can report. The table names are a fixed
# whitelist so the helper never interpolates caller-supplied text into SQL.
_COUNT_QUERIES: dict[str, str] = {
    "assets": "SELECT COUNT(*) AS n FROM assets",
    "originals": "SELECT COUNT(*) AS n FROM assets WHERE kind = 'original'",
    "derived": "SELECT COUNT(*) AS n FROM assets WHERE kind <> 'original'",
    "datasets": "SELECT COUNT(*) AS n FROM datasets",
    "experiments": "SELECT COUNT(*) AS n FROM experiments",
    "pipelines": "SELECT COUNT(*) AS n FROM pipelines",
    "pipeline_runs": "SELECT COUNT(*) AS n FROM pipeline_runs",
    "speech_runs": "SELECT COUNT(*) AS n FROM speech_runs",
    "classification_runs": "SELECT COUNT(*) AS n FROM classification_runs",
    "benchmarks": "SELECT COUNT(*) AS n FROM benchmarks",
    "jobs": "SELECT COUNT(*) AS n FROM jobs",
}


def _table_counts(*names: str) -> dict[str, int]:
    """Run several COUNT(*) queries on one connection. A missing table counts as 0.

    One connection instead of one per count: opening SQLite costs a few milliseconds on Windows,
    and the app shell requests /api/system on every full page load.
    """
    output: dict[str, int] = {}
    try:
        with db() as conn:
            for name in names:
                try:
                    output[name] = int(conn.execute(_COUNT_QUERIES[name]).fetchone()["n"])
                except Exception:  # noqa: BLE001
                    output[name] = 0
    except Exception:  # noqa: BLE001
        for name in names:
            output.setdefault(name, 0)
    return output


@router.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "app": config.APP_NAME, "version": config.APP_VERSION, "local_first": True}


@router.get("/system")
def system_info() -> dict[str, Any]:
    from ..core import audio_io

    retention = int(float(get_setting("retention_hours", str(config.DEFAULT_RETENTION_HOURS)) or 0))
    return {
        "app": config.APP_NAME,
        "version": config.APP_VERSION,
        "local_first": True,
        "privacy": {
            "processing": "Audio is decoded and processed on this machine. No telemetry and no automatic uploads.",
            "external_requests": "Only explicit model downloads (Hugging Face) contact the network; audio is never part of those requests.",
            "retention": "Original uploads are kept until you remove them from disk. Derived outputs can be pruned by age below.",
        },
        "storage": {
            "data_dir": str(config.DATA_DIR),
            "audio_dir": str(config.AUDIO_DIR),
            "derived_dir": str(config.DERIVED_DIR),
            "models_dir": str(config.MODEL_DIR),
            "datasets_dir": str(config.DATASET_DIR),
            "experiments_dir": str(config.EXPERIMENT_DIR),
            "database": str(config.DB_PATH),
            "usage_mb": {
                "audio": round(_dir_size(config.AUDIO_DIR) / (1024 * 1024), 2),
                "derived": round(_dir_size(config.DERIVED_DIR) / (1024 * 1024), 2),
                "models": round(_dir_size(config.MODEL_DIR) / (1024 * 1024), 2),
                "datasets": round(_dir_size(config.DATASET_DIR) / (1024 * 1024), 2),
            },
        },
        "limits": {
            "max_upload_mb": config.MAX_UPLOAD_BYTES // (1024 * 1024),
            "allowed_extensions": sorted(config.ALLOWED_EXTENSIONS),
            "derived_retention_hours": retention,
        },
        "runtime": {
            "ffmpeg": bool(audio_io.FFMPEG),
            "ffprobe": bool(audio_io.FFPROBE),
            "ffmpeg_path": audio_io.FFMPEG,
            "ffprobe_path": audio_io.FFPROBE,
        },
        "counts": {
            **_table_counts(
                "assets",
                "originals",
                "derived",
                "datasets",
                "experiments",
                "pipelines",
                "pipeline_runs",
                "speech_runs",
                "classification_runs",
                "benchmarks",
                "jobs",
            ),
            "jobs_active": job_service.counts()["active"],
        },
        "models": {
            "speech": speech_service.model_status(),
            "classification": classification_service.model_status(),
        },
        "python": {
            "executable": sys.executable,
        },
    }


class RetentionRequest(BaseModel):
    hours: float = Field(ge=0, le=24 * 365)


class CleanupRequest(BaseModel):
    max_age_hours: float = Field(ge=0.01, le=24 * 365)


@router.post("/maintenance/retention")
def set_retention(request: RetentionRequest) -> dict[str, Any]:
    set_setting("retention_hours", str(float(request.hours)))
    return {"retention_hours": float(request.hours), "note": "Retention is applied when you run cleanup; nothing is deleted automatically."}


@router.post("/maintenance/cleanup-derived")
def cleanup_derived(request: CleanupRequest) -> dict[str, Any]:
    result = audio_service.cleanup_derived(float(request.max_age_hours))
    return {**result, "note": "Only processed/derived assets older than the cutoff were considered. Original imports are never deleted."}


@router.get("/overview")
def overview() -> dict[str, Any]:
    """Small dashboard payload with real counts and recent runs only."""
    return {
        "counts": {
            **_table_counts("assets", "datasets", "experiments", "pipelines", "benchmarks", "jobs"),
            "jobs_active": job_service.counts()["active"],
        },
        "recent_experiments": ml_service.list_experiments(limit=5),
    }
