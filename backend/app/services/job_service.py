"""Persistent job state on SQLite.

This module is the single source of truth for job rows. API threads, worker threads and the
watchdog all mutate jobs through these functions; every write takes a process-wide lock so the
single SQLite writer is never contested inside this process. Claims additionally use
`BEGIN IMMEDIATE` so two backend processes sharing one database cannot execute the same job.

State machine:

    pending --claim--> running --ok--> completed
       |                  |--error--> failed
       |                  |--cancel signal--> cancelled
       |--cancel--> cancelled
       running --shutdown/worker lost--> pending (requeued, attempts+1) or failed (stale/restart)

Every claim generates a fresh `run_token`. Progress, logs and finalisation only apply while
`run_token` matches, so a stalled worker thread that wakes up late can never overwrite the state of
a job that was already recovered and re-claimed by another worker.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from .. import config
from ..db import connect, db, json_loads, utcnow
from ..errors import BadRequest, DuplicateJob, JobConflict, NotFound

JOB_TYPES = ("transcribe", "classify", "train_experiment", "batch_analysis", "pipeline")
ACTIVE_STATUSES = ("pending", "running")
TERMINAL_STATUSES = ("completed", "failed", "cancelled")
# Plain-language type names that the free-text search also matches, so "training" finds train_experiment.
_SEARCH_TYPE_LABELS = (
    ("transcribe", "transcription"),
    ("classify", "classification"),
    ("train_experiment", "training"),
    ("batch_analysis", "batch analysis"),
)

_LOCK = threading.RLock()
_COLUMNS = (
    "j.id, j.type, j.title, j.params_json, j.status, j.progress, j.stage, j.result_json, j.error, "
    "j.dedupe_key, j.worker_id, j.run_token, j.attempts, j.cancel_requested, j.created_at, j.started_at, "
    "j.finished_at, j.heartbeat_at, (SELECT COUNT(*) FROM job_logs l WHERE l.job_id = j.id) AS log_count"
)


# --------------------------------------------------------------------------- helpers
def _parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _seconds_between(start: str | None, end: str | None) -> float | None:
    a, b = _parse_ts(start), _parse_ts(end)
    if a is None or b is None:
        return None
    return round((b - a).total_seconds(), 3)


def _iso_cutoff(seconds_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(seconds=seconds_ago)).isoformat()


_WORKER_PID = re.compile(r"^p(\d+)-")


def _worker_pid(worker_id: str | None) -> int | None:
    """Extract the owning process id from a worker id such as 'p1234-w0' (None when unknown)."""
    match = _WORKER_PID.match(str(worker_id or ""))
    return int(match.group(1)) if match else None


def _pid_alive(pid: int) -> bool:
    """True when a process with this id currently exists. Used only to avoid stealing jobs from a live
    second backend process that shares the same data directory."""
    if pid <= 0:
        return False
    if pid == os.getpid():
        return True
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return int(code.value) == STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _fingerprint(job_type: str, params: dict[str, Any]) -> str:
    """Stable hash of a job's type and parameters, used to block duplicate active jobs."""
    canonical = json.dumps(params, sort_keys=True, separators=(",", ":"), default=str, ensure_ascii=True)
    return hashlib.sha256((job_type + "|" + canonical).encode("utf-8")).hexdigest()[:32]


def _clamp_progress(value: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if number != number:  # NaN
        return 0.0
    return round(max(0.0, min(100.0, number)), 1)


def _row_to_job(row: Any, *, include_params: bool = True, include_result: bool = True) -> dict[str, Any]:
    data = dict(row)
    result_raw = data.pop("result_json", None)
    job: dict[str, Any] = {
        "id": data["id"],
        "type": data["type"],
        "title": data["title"],
        "status": data["status"],
        "progress": _clamp_progress(data.get("progress") or 0.0),
        "stage": data.get("stage") or "",
        "error": data.get("error"),
        "cancel_requested": bool(data.get("cancel_requested")),
        "worker": data.get("worker_id"),
        "attempts": int(data.get("attempts") or 0),
        "log_count": int(data.get("log_count") or 0),
        "dedupe_key": data.get("dedupe_key"),
        "created_at": data["created_at"],
        "started_at": data.get("started_at"),
        "finished_at": data.get("finished_at"),
        "heartbeat_at": data.get("heartbeat_at"),
        "duration_s": _seconds_between(data.get("started_at"), data.get("finished_at")),
        "queue_s": _seconds_between(data.get("created_at"), data.get("started_at")),
        "has_result": result_raw is not None,
    }
    if include_params:
        job["params"] = json_loads(data.get("params_json"), {}) or {}
    if include_result:
        job["result"] = json_loads(result_raw, None)
    return job


def _fetch_one(conn: Any, job_id: str) -> Any:
    return conn.execute(f"SELECT {_COLUMNS} FROM jobs j WHERE j.id = ?", (job_id,)).fetchone()


# --------------------------------------------------------------------------- reads
def get_job(job_id: str) -> dict[str, Any]:
    with db() as conn:
        row = _fetch_one(conn, job_id)
    if row is None:
        raise NotFound(f"Job '{job_id}' was not found. It may have been deleted from the history.")
    return _row_to_job(row)


def _contains_ci(haystack: Any, needle: str) -> int:
    """Unicode-aware case-insensitive substring test; registered on the connection for job search."""
    if haystack is None:
        return 0
    return 1 if str(needle).casefold() in str(haystack).casefold() else 0


def _search_condition(search: str) -> tuple[str, list[Any]]:
    """SQL condition (and its parameters) matching a job's title, id, type, stage or error."""
    parts = ["contains_ci(j.title, ?)", "contains_ci(j.id, ?)", "contains_ci(j.type, ?)", "contains_ci(j.stage, ?)", "contains_ci(j.error, ?)"]
    params: list[Any] = [search] * len(parts)
    folded = search.casefold()
    for job_type, label in _SEARCH_TYPE_LABELS:
        if folded in label:
            parts.append("j.type = ?")
            params.append(job_type)
    return "(" + " OR ".join(parts) + ")", params


def list_jobs(
    status: str | None = None,
    type: str | None = None,
    limit: int = 100,
    offset: int = 0,
    q: str | None = None,
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if status:
        if status == "active":
            clauses.append("j.status IN ('pending', 'running')")
        elif status in ("pending", "running", "completed", "failed", "cancelled"):
            clauses.append("j.status = ?")
            params.append(status)
        else:
            raise BadRequest("status must be pending, running, completed, failed, cancelled or active.")
    if type:
        if type not in JOB_TYPES:
            raise BadRequest("Unknown job type '" + str(type) + "'. Supported: " + ", ".join(JOB_TYPES) + ".")
        clauses.append("j.type = ?")
        params.append(type)
    # Free-text search: whitespace is collapsed, empty means "no search". The substring test runs in
    # Python so that non-ASCII text (e.g. "Šum") folds case correctly, which SQLite LIKE does not do.
    search = " ".join(str(q or "").split())[:200]
    if search:
        clause, search_params = _search_condition(search)
        clauses.append(clause)
        params.extend(search_params)
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    limit = max(1, min(int(limit), 500))
    offset = max(0, int(offset))
    with db() as conn:
        if search:
            conn.create_function("contains_ci", 2, _contains_ci, deterministic=True)
        total = int(conn.execute("SELECT COUNT(*) AS n FROM jobs j" + where, params).fetchone()["n"])
        rows = conn.execute(
            f"SELECT {_COLUMNS} FROM jobs j{where} ORDER BY j.created_at DESC, j.rowid DESC LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    items = [_row_to_job(row, include_params=True, include_result=False) for row in rows]
    return {"items": items, "count": len(items), "total": total, "limit": limit, "offset": offset}


def counts() -> dict[str, int]:
    with db() as conn:
        rows = conn.execute("SELECT status, COUNT(*) AS n FROM jobs GROUP BY status").fetchall()
    by_status = {str(row["status"]): int(row["n"]) for row in rows}
    output = {name: by_status.get(name, 0) for name in ("pending", "running", "completed", "failed", "cancelled")}
    output["active"] = output["pending"] + output["running"]
    output["total"] = sum(by_status.values())
    return output


def active_jobs_referencing(needle: str, job_types: tuple[str, ...] = ()) -> list[dict[str, str]]:
    """Return queued/running jobs whose stored params mention `needle` (an asset, dataset or pipeline id).

    Used by delete endpoints to refuse removing something an active job still depends on. Ids are
    short hex strings, so a LIKE match on params_json cannot collide with unrelated values; the
    optional `job_types` filter narrows the check to the job types that can reference that kind of id.
    """
    if not needle:
        return []
    sql = "SELECT id, type, title FROM jobs WHERE status IN ('pending', 'running') AND params_json LIKE ?"
    params: list[Any] = [f"%{needle}%"]
    if job_types:
        sql += " AND type IN (" + ", ".join("?" for _ in job_types) + ")"
        params.extend(job_types)
    try:
        with db() as conn:
            rows = conn.execute(sql + " ORDER BY created_at, id", params).fetchall()
    except sqlite3.OperationalError:
        return []  # A database created before the jobs table existed has no active jobs.
    return [{"id": str(row["id"]), "type": str(row["type"]), "title": str(row["title"])} for row in rows]


def progress_snapshot(job_id: str) -> dict[str, Any]:
    with db() as conn:
        row = _fetch_one(conn, job_id)
    if row is None:
        raise NotFound(f"Job '{job_id}' was not found.")
    job = _row_to_job(row, include_params=False, include_result=False)
    return {
        "id": job["id"],
        "status": job["status"],
        "progress": job["progress"],
        "stage": job["stage"],
        "error": job["error"],
        "cancel_requested": job["cancel_requested"],
        "log_count": job["log_count"],
        "created_at": job["created_at"],
        "started_at": job["started_at"],
        "finished_at": job["finished_at"],
        "heartbeat_at": job["heartbeat_at"],
        "duration_s": job["duration_s"],
        "queue_s": job["queue_s"],
    }


def get_logs(job_id: str, *, offset: int = 0, limit: int = 500, after_id: int | None = None) -> dict[str, Any]:
    limit = max(1, min(int(limit), 2000))
    offset = max(0, int(offset))
    with db() as conn:
        exists = conn.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if exists is None:
            raise NotFound(f"Job '{job_id}' was not found.")
        total = int(conn.execute("SELECT COUNT(*) AS n FROM job_logs WHERE job_id = ?", (job_id,)).fetchone()["n"])
        if after_id is not None:
            rows = conn.execute(
                "SELECT id, ts, level, message FROM job_logs WHERE job_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                (job_id, int(after_id), limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, ts, level, message FROM job_logs WHERE job_id = ? ORDER BY id ASC LIMIT ? OFFSET ?",
                (job_id, limit, offset),
            ).fetchall()
    items = [{"id": int(r["id"]), "ts": r["ts"], "level": r["level"], "message": r["message"]} for r in rows]
    return {"job_id": job_id, "items": items, "count": len(items), "total": total, "offset": offset, "limit": limit}


# --------------------------------------------------------------------------- creation
def create_job(job_type: str, params: dict[str, Any], title: str, *, dedupe: bool = True, dedupe_key: str | None = None) -> dict[str, Any]:
    """Insert a pending job. With dedupe enabled an identical active job raises DuplicateJob."""
    if job_type not in JOB_TYPES:
        raise BadRequest("Unknown job type '" + str(job_type) + "'. Supported: " + ", ".join(JOB_TYPES) + ".")
    clean_title = (title or job_type).strip()[:160] or job_type
    key = dedupe_key if dedupe_key is not None else (_fingerprint(job_type, params) if dedupe else None)
    now = utcnow()
    job_id = uuid.uuid4().hex[:12]
    with _LOCK:
        conn = connect()
        try:
            if key is not None:
                existing = conn.execute(
                    "SELECT id FROM jobs WHERE dedupe_key = ? AND status IN ('pending', 'running') ORDER BY created_at ASC LIMIT 1",
                    (key,),
                ).fetchone()
                if existing is not None:
                    raise DuplicateJob(str(existing["id"]))
            conn.execute(
                "INSERT INTO jobs (id, type, title, params_json, status, progress, stage, dedupe_key, created_at) VALUES (?, ?, ?, ?, 'pending', 0, 'Queued', ?, ?)",
                (job_id, job_type, clean_title, json.dumps(params, default=str), key, now),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    return get_job(job_id)


# --------------------------------------------------------------------------- worker transitions
def claim_next(worker_id: str, *, exclusive_types: tuple[str, ...] | list[str] = ()) -> dict[str, Any] | None:
    """Atomically move the oldest claimable pending job to running and return it with a fresh run token.

    A job is claimable when it is pending and no running job shares its type if that type is listed in
    `exclusive_types`. The BEGIN IMMEDIATE transaction makes the select+update atomic across processes.
    """
    token = uuid.uuid4().hex
    exclusive = [t for t in exclusive_types if t in JOB_TYPES]
    where = "status = 'pending'"
    params: list[Any] = []
    if exclusive:
        marks = ",".join("?" for _ in exclusive)
        where += f" AND type NOT IN (SELECT type FROM jobs WHERE status = 'running' AND type IN ({marks}))"
        params.extend(exclusive)
    with _LOCK:
        conn = connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(f"SELECT id FROM jobs WHERE {where} ORDER BY created_at ASC, rowid ASC LIMIT 1", params).fetchone()
            if row is None:
                conn.rollback()
                return None
            job_id = str(row["id"])
            now = utcnow()
            updated = conn.execute(
                "UPDATE jobs SET status = 'running', worker_id = ?, run_token = ?, attempts = attempts + 1, started_at = ?, heartbeat_at = ?, "
                "finished_at = NULL, error = NULL, result_json = NULL, stage = 'Starting', progress = 0 WHERE id = ? AND status = 'pending'",
                (worker_id, token, now, now, job_id),
            )
            if updated.rowcount != 1:
                conn.rollback()
                return None
            conn.commit()
            fresh = _fetch_one(conn, job_id)
            if fresh is None:  # pragma: no cover - cannot happen inside the transaction
                return None
            job = _row_to_job(fresh)
            # The run token is only ever returned here, to the worker that owns the claim. It is never
            # part of get_job()/list_jobs(), so API clients cannot see or forge it.
            job["run_token"] = token
            return job
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def update_progress(job_id: str, run_token: str, progress: float, stage: str | None = None) -> bool:
    now = utcnow()
    with _LOCK, db() as conn:
        cur = conn.execute(
            "UPDATE jobs SET progress = ?, stage = COALESCE(?, stage), heartbeat_at = ? WHERE id = ? AND run_token = ? AND status = 'running'",
            (_clamp_progress(progress), stage, now, job_id, run_token),
        )
    return cur.rowcount == 1


def append_log(job_id: str, run_token: str | None, message: str, level: str = "info") -> bool:
    """Append one log line for the current run. Capped at config.JOB_LOG_LIMIT lines per job."""
    clean = str(message).strip()
    if not clean:
        return False
    if len(clean) > 2000:
        clean = clean[:1997] + "..."
    lvl = level if level in ("info", "warn", "error") else "info"
    now = utcnow()
    with _LOCK, db() as conn:
        row = conn.execute("SELECT status, run_token FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None or row["status"] != "running":
            return False
        if run_token is not None and row["run_token"] != run_token:
            return False
        count = int(conn.execute("SELECT COUNT(*) AS n FROM job_logs WHERE job_id = ?", (job_id,)).fetchone()["n"])
        if count >= config.JOB_LOG_LIMIT:
            if count == config.JOB_LOG_LIMIT:
                conn.execute(
                    "INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'warn', ?)",
                    (job_id, now, f"Log limit of {config.JOB_LOG_LIMIT} lines reached; further lines for this job are not stored."),
                )
            return False
        conn.execute("INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, ?, ?)", (job_id, now, lvl, clean))
    return True


def touch_heartbeats(job_ids: list[str]) -> None:
    """Keep-alive for jobs whose handler is busy inside a long native call (e.g. model loading)."""
    if not job_ids:
        return
    now = utcnow()
    marks = ",".join("?" for _ in job_ids)
    with _LOCK, db() as conn:
        conn.execute(f"UPDATE jobs SET heartbeat_at = ? WHERE status = 'running' AND id IN ({marks})", [now, *job_ids])


def finish_job(
    job_id: str,
    run_token: str,
    status: str,
    *,
    result: Any = None,
    error: str | None = None,
    stage: str | None = None,
    progress: float | None = None,
    log_message: str | None = None,
    log_level: str = "info",
) -> dict[str, Any] | None:
    """Finalise a running job. Returns the updated job, or None if the job no longer belongs to this run."""
    if status not in TERMINAL_STATUSES:
        raise ValueError("finish_job status must be completed, failed or cancelled")
    now = utcnow()
    with _LOCK, db() as conn:
        row = conn.execute("SELECT status, run_token FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None or row["status"] != "running" or row["run_token"] != run_token:
            return None  # stale worker: recovered, requeued or deleted while this run was in flight
        if log_message:
            count = int(conn.execute("SELECT COUNT(*) AS n FROM job_logs WHERE job_id = ?", (job_id,)).fetchone()["n"])
            if count < config.JOB_LOG_LIMIT:
                conn.execute(
                    "INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, ?, ?)",
                    (job_id, now, log_level, log_message[:2000]),
                )
        if status == "completed":
            final_progress = 100.0
            final_stage = stage or "Completed"
            payload = json.dumps(result, default=str) if result is not None else None
            err = None
        elif status == "cancelled":
            final_progress = _clamp_progress(progress if progress is not None else 0.0)
            final_stage = stage or "Cancelled"
            payload = None
            err = None
        else:
            final_progress = _clamp_progress(progress if progress is not None else 0.0)
            final_stage = stage or "Failed"
            payload = None
            err = (error or "The job failed without an error message.")[:4000]
        cur = conn.execute(
            "UPDATE jobs SET status = ?, progress = ?, stage = ?, result_json = ?, error = ?, finished_at = ?, heartbeat_at = ?, "
            "cancel_requested = CASE WHEN ? = 'cancelled' THEN 1 ELSE cancel_requested END, run_token = NULL WHERE id = ? AND run_token = ? AND status = 'running'",
            (status, final_progress, final_stage, payload, err, now, now, status, job_id, run_token),
        )
        if cur.rowcount != 1:
            return None
        fresh = _fetch_one(conn, job_id)
    return _row_to_job(fresh) if fresh is not None else None


def requeue_job(job_id: str, run_token: str, *, stage: str = "Interrupted by shutdown; queued to run again on next start") -> bool:
    """Return a running job to pending (graceful shutdown or abandoned worker). Keeps its queue position."""
    now = utcnow()
    with _LOCK, db() as conn:
        cur = conn.execute(
            "UPDATE jobs SET status = 'pending', progress = 0, stage = ?, worker_id = NULL, run_token = NULL, cancel_requested = 0, "
            "started_at = NULL, heartbeat_at = NULL, finished_at = NULL WHERE id = ? AND run_token = ? AND status = 'running'",
            (stage, job_id, run_token),
        )
    return cur.rowcount == 1


# --------------------------------------------------------------------------- API state changes
def is_cancel_requested(job_id: str, run_token: str | None = None) -> bool:
    """True when a cancel was requested for the current run of this job."""
    with db() as conn:
        row = conn.execute("SELECT status, run_token, cancel_requested FROM jobs WHERE id = ?", (job_id,)).fetchone()
    if row is None or row["status"] != "running":
        return False
    if run_token is not None and row["run_token"] != run_token:
        return False
    return bool(int(row["cancel_requested"] or 0))


def request_cancel(job_id: str) -> dict[str, Any]:
    """Cancel a pending job immediately or flag a running job for cooperative cancellation."""
    now = utcnow()
    with _LOCK, db() as conn:
        row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise NotFound(f"Job '{job_id}' was not found.")
        status = str(row["status"])
        if status == "pending":
            conn.execute(
                "UPDATE jobs SET status = 'cancelled', cancel_requested = 1, stage = 'Cancelled before start', finished_at = ?, heartbeat_at = ? WHERE id = ? AND status = 'pending'",
                (now, now, job_id),
            )
        elif status == "running":
            conn.execute("UPDATE jobs SET cancel_requested = 1 WHERE id = ? AND status = 'running'", (job_id,))
        else:
            raise JobConflict(f"Job '{job_id}' is already {status}; only pending or running jobs can be cancelled.")
    return get_job(job_id)


def delete_job(job_id: str) -> dict[str, Any]:
    """Delete a finished job and its logs. Active jobs must be cancelled and finished first."""
    with _LOCK, db() as conn:
        row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise NotFound(f"Job '{job_id}' was not found.")
        status = str(row["status"])
        if status in ACTIVE_STATUSES:
            raise JobConflict(f"Job '{job_id}' is still {status}. Cancel it and wait until it stops before deleting it.")
        removed_logs = conn.execute("DELETE FROM job_logs WHERE job_id = ?", (job_id,)).rowcount
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
    return {"deleted": True, "id": job_id, "removed_log_lines": int(removed_logs)}


def delete_finished() -> dict[str, Any]:
    """Delete every job in a terminal state (completed, failed, cancelled) together with its logs."""
    with _LOCK:
        conn = connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute("SELECT id FROM jobs WHERE status IN ('completed', 'failed', 'cancelled')").fetchall()
            ids = [str(row["id"]) for row in rows]
            removed_lines = 0
            for job_id in ids:
                removed_lines += conn.execute("DELETE FROM job_logs WHERE job_id = ?", (job_id,)).rowcount
                conn.execute("DELETE FROM jobs WHERE id = ? AND status IN ('completed', 'failed', 'cancelled')", (job_id,))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    return {"deleted": len(ids), "job_ids": ids, "removed_log_lines": int(removed_lines), "skipped_active": counts()["active"]}


# --------------------------------------------------------------------------- recovery
def recover_on_startup() -> dict[str, Any]:
    """Bring the jobs table to a consistent state before workers start.

    * Jobs that were `running` when the previous process died are marked `failed` with an explicit
      interruption message. They are never auto-re-run: a crash may have happened after a side effect
      (a saved output file, a training artifact) but before the job row was finalised. The one exception
      is a running job owned by a *different, still alive* process (a second backend sharing this data
      directory) whose heartbeat is fresh: that job is left alone.
    * Jobs that were still `pending` stay pending and are picked up by the workers that start next.
    * Runs whose cancellation was requested before the restart but that never reached a cancellation
      point are finalised as `cancelled` so they are not executed after a restart.
    """
    now = utcnow()
    stale_cutoff = _iso_cutoff(config.JOB_STALE_SECONDS)
    recovered: list[str] = []
    cancelled: list[str] = []
    queued: list[str] = []
    left_for_other_worker: list[str] = []
    with _LOCK:
        conn = connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            running = conn.execute("SELECT id, type, attempts, cancel_requested, started_at, heartbeat_at, worker_id FROM jobs WHERE status = 'running'").fetchall()
            for row in running:
                fresh_heartbeat = bool(row["heartbeat_at"]) and str(row["heartbeat_at"]) >= stale_cutoff
                owner_pid = _worker_pid(row["worker_id"])
                if fresh_heartbeat and int(row["cancel_requested"] or 0) == 0 and owner_pid is not None and owner_pid != os.getpid() and _pid_alive(owner_pid):
                    # A different, live backend process (sharing this data directory) owns and heartbeats this job.
                    left_for_other_worker.append(str(row["id"]))
                    continue
                if int(row["cancel_requested"] or 0) == 1:
                    conn.execute(
                        "UPDATE jobs SET status = 'cancelled', stage = 'Cancelled', finished_at = ?, heartbeat_at = ?, run_token = NULL WHERE id = ? AND status = 'running'",
                        (now, now, row["id"]),
                    )
                    conn.execute(
                        "INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'warn', ?)",
                        (row["id"], now, "Cancellation was requested before the backend restarted; the job was finalised as cancelled without running again."),
                    )
                    cancelled.append(str(row["id"]))
                else:
                    message = (
                        "The backend stopped while this job was running (attempt "
                        + str(int(row["attempts"] or 1))
                        + "). It was marked failed and was not run again automatically because it may have been interrupted after a partial side effect. "
                        "Submit it again if you still need the result."
                    )
                    conn.execute(
                        "UPDATE jobs SET status = 'failed', stage = 'Interrupted', error = ?, finished_at = ?, heartbeat_at = ?, run_token = NULL "
                        "WHERE id = ? AND status = 'running'",
                        (message, now, now, row["id"]),
                    )
                    conn.execute("INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'error', ?)", (row["id"], now, message))
                    recovered.append(str(row["id"]))
            for row in conn.execute("SELECT id FROM jobs WHERE status = 'pending' ORDER BY created_at ASC").fetchall():
                queued.append(str(row["id"]))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    return {"interrupted": recovered, "cancel_confirmed": cancelled, "queued": queued, "left_for_other_worker": left_for_other_worker}


def fail_stale_running(stale_seconds: float | None = None, *, exclude: set[str] | None = None) -> list[str]:
    """Mark running jobs whose heartbeat is stale as failed (their owning worker is gone)."""
    threshold = float(stale_seconds if stale_seconds is not None else config.JOB_STALE_SECONDS)
    cutoff = _iso_cutoff(threshold)
    now = utcnow()
    failed: list[str] = []
    exclude = exclude or set()
    with _LOCK, db() as conn:
        rows = conn.execute(
            "SELECT id, run_token, worker_id, heartbeat_at, attempts FROM jobs WHERE status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < ?)",
            (cutoff,),
        ).fetchall()
        for row in rows:
            job_id = str(row["id"])
            if job_id in exclude:
                continue
            message = (
                f"The worker running this job stopped responding (no heartbeat since {row['heartbeat_at'] or 'start'}). "
                "The job was marked failed; it was not retried automatically."
            )
            cur = conn.execute(
                "UPDATE jobs SET status = 'failed', stage = 'Worker lost', error = ?, finished_at = ?, run_token = NULL WHERE id = ? AND run_token IS ? AND status = 'running'",
                (message, now, job_id, row["run_token"]),
            )
            if cur.rowcount == 1:
                conn.execute("INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'error', ?)", (job_id, now, message))
                failed.append(job_id)
    return failed


def fail_all_running(message: str, *, run_tokens: dict[str, str] | None = None) -> list[str]:
    """Used at the end of a hard shutdown for jobs whose threads did not stop within the grace period."""
    now = utcnow()
    failed: list[str] = []
    with _LOCK, db() as conn:
        rows = conn.execute("SELECT id, run_token FROM jobs WHERE status = 'running'").fetchall()
        for row in rows:
            job_id = str(row["id"])
            if run_tokens is not None and job_id in run_tokens and run_tokens[job_id] != row["run_token"]:
                continue  # already re-claimed by another process; not ours to touch
            conn.execute(
                "UPDATE jobs SET status = 'failed', stage = 'Interrupted', error = ?, finished_at = ?, run_token = NULL WHERE id = ? AND status = 'running' AND run_token IS ?",
                (message, now, job_id, row["run_token"]),
            )
            conn.execute("INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'error', ?)", (job_id, now, message))
            failed.append(job_id)
    return failed


def requeue_running_at_shutdown(stage: str) -> list[str]:
    """Return every still-running job to pending at shutdown so it runs again after restart."""
    now = utcnow()
    requeued: list[str] = []
    with _LOCK, db() as conn:
        rows = conn.execute("SELECT id FROM jobs WHERE status = 'running'").fetchall()
        for row in rows:
            job_id = str(row["id"])
            conn.execute(
                "UPDATE jobs SET status = 'pending', progress = 0, stage = ?, worker_id = NULL, run_token = NULL, cancel_requested = 0, "
                "started_at = NULL, heartbeat_at = NULL WHERE id = ? AND status = 'running'",
                (stage, job_id),
            )
            conn.execute("INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, 'warn', ?)", (job_id, now, stage))
            requeued.append(job_id)
    return requeued
