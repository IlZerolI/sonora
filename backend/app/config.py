"""Runtime configuration and storage layout for SONORA.

All paths are local to the project. Override the data directory with the
SONORA_DATA_DIR environment variable (used by the test-suite and portable runs).
"""
from __future__ import annotations

import os
from pathlib import Path

APP_NAME = "SONORA"
APP_VERSION = "0.1.0"
ROOT_DIR = Path(__file__).resolve().parents[2]


def _data_dir() -> Path:
    configured = os.environ.get("SONORA_DATA_DIR")
    return Path(configured).expanduser().resolve() if configured else (ROOT_DIR / "data").resolve()


DATA_DIR = _data_dir()
AUDIO_DIR = DATA_DIR / "audio"
DERIVED_DIR = DATA_DIR / "derived"
MODEL_DIR = DATA_DIR / "models"
DATASET_DIR = DATA_DIR / "datasets"
EXPERIMENT_DIR = DATA_DIR / "experiments"
BENCHMARK_DIR = DATA_DIR / "benchmarks"
TEMP_DIR = DATA_DIR / "tmp"
DB_PATH = DATA_DIR / "sonora.db"

MAX_UPLOAD_BYTES = int(os.environ.get("SONORA_MAX_UPLOAD_MB", "200")) * 1024 * 1024
ALLOWED_EXTENSIONS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac", ".aif", ".aiff"}
MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
}
DEFAULT_RETENTION_HOURS = 0  # 0 = keep derived outputs until the user deletes them


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(maximum, value))


# --- background job engine ----------------------------------------------------
# Default worker count when neither the "job_workers" setting nor SONORA_JOB_WORKERS is set.
JOB_WORKERS_DEFAULT = 2
JOB_WORKERS_MAX = 8
# Default concurrency: the setting saved at runtime wins, then the environment variable.
JOB_WORKERS_ENV = os.environ.get("SONORA_JOB_WORKERS")
# A running job whose heartbeat is older than this is considered orphaned by a dead worker.
JOB_STALE_SECONDS = _env_int("SONORA_JOB_STALE_SECONDS", 45, 5, 3600)
# How long a graceful shutdown waits for running handlers to reach a cancellation point.
JOB_SHUTDOWN_GRACE_SECONDS = _env_int("SONORA_JOB_SHUTDOWN_GRACE_SECONDS", 6, 0, 60)
# Hard cap of log lines stored per job; further lines are dropped with a single marker entry.
JOB_LOG_LIMIT = _env_int("SONORA_JOB_LOG_LIMIT", 2000, 50, 50000)
# Largest number of assets accepted by one batch-analysis job.
JOB_BATCH_MAX_ASSETS = _env_int("SONORA_JOB_BATCH_MAX_ASSETS", 100, 1, 500)
# Stale-heartbeat watchdog interval.
JOB_WATCHDOG_INTERVAL_SECONDS = _env_int("SONORA_JOB_WATCHDOG_SECONDS", 5, 1, 120)


def ensure_dirs() -> None:
    # Called on every DB connection, so check first and only create what is missing.
    for path in (DATA_DIR, AUDIO_DIR, DERIVED_DIR, MODEL_DIR, DATASET_DIR, EXPERIMENT_DIR, BENCHMARK_DIR, TEMP_DIR):
        if not path.is_dir():
            path.mkdir(parents=True, exist_ok=True)
