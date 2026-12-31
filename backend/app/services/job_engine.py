"""Background job engine: worker threads, cooperative progress/cancellation, built-in handlers.

Design notes
------------
* SQLite is the queue. Workers claim jobs atomically through `job_service.claim_next`; there is no
  in-memory queue that could disagree with the database after a crash.
* One engine instance lives in the FastAPI lifespan (`start()` / `stop()`). Tests can stop and
  restart it to simulate an application restart.
* Concurrency is a fixed pool of worker threads (configurable at runtime through the
  `job_workers` setting / `POST /api/jobs/workers`). Expensive model-bound types
  (`EXCLUSIVE_TYPES`) run at most one at a time per type so two Whisper runs cannot load and
  evict each other's resident model; pipelines and batch analysis use the whole pool.
* Cancellation and shutdown are cooperative: handlers receive `should_cancel` callbacks and raise
  `JobCancelled` between work units. A user cancel finalises the job as `cancelled`; a graceful
  shutdown returns it to `pending` so it runs again after the next start.
* A watchdog thread refreshes `heartbeat_at` for jobs that are alive in this process and marks jobs
  from a dead process as `failed` once their heartbeat is older than `JOB_STALE_SECONDS`.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any, Callable

from .. import config
from ..db import get_setting, set_setting, utcnow
from ..errors import BadRequest, JobCancelled
from . import job_service

logger = logging.getLogger("sonora.jobs")

# Heavy model runtimes: at most one running job of each type at a time, across all workers.
EXCLUSIVE_TYPES: tuple[str, ...] = ("transcribe", "classify", "train_experiment")

Handler = Callable[["JobContext"], Any]

# Filled at the bottom of this module.
HANDLERS: dict[str, Handler] = {}


class JobContext:
    """Handle passed to a job handler. All reporting goes through here so it is run-token guarded."""

    def __init__(self, engine: "JobEngine", job: dict[str, Any], worker_id: str):
        self.engine = engine
        self.job_id: str = job["id"]
        self.run_token: str = str(job.get("run_token") or "")
        self.type: str = job["type"]
        self.params: dict[str, Any] = job.get("params") or {}
        self.worker_id = worker_id
        self.cancel_event = threading.Event()
        self.cancel_reason: str | None = "user" if job.get("cancel_requested") else None
        self.percent = 0.0
        self.stage = "Starting"
        self._last_write = 0.0
        self.started_monotonic = time.monotonic()
        self.finished = False

    # ---- reporting ---------------------------------------------------------
    def progress(self, fraction: float, stage: str | None = None) -> None:
        """Report completion of the current stage as a 0..1 fraction with an optional stage label."""
        try:
            value = float(fraction)
        except (TypeError, ValueError):
            return
        if value != value:
            return
        clamped = max(0.0, min(1.0, value))
        percent = round(clamped * 100.0, 1)
        now = time.monotonic()
        stage_changed = stage is not None and stage != self.stage
        # Progress must never move backwards within a run.
        if percent < self.percent and not stage_changed:
            return
        self.percent = max(self.percent, percent)
        if stage is not None:
            self.stage = stage
        if stage_changed or percent >= 100.0 or now - self._last_write >= 0.2:
            self._last_write = now
            try:
                job_service.update_progress(self.job_id, self.run_token, self.percent, self.stage if stage is not None else None)
            except Exception:  # noqa: BLE001 - progress reporting must never kill the job
                logger.exception("Could not persist progress for job %s", self.job_id)

    def log(self, message: str, level: str = "info") -> None:
        try:
            job_service.append_log(self.job_id, self.run_token, message, level)
        except Exception:  # noqa: BLE001
            logger.exception("Could not persist log line for job %s", self.job_id)

    # ---- cancellation ------------------------------------------------------
    def should_cancel(self) -> bool:
        """True when a user cancel or a shutdown was requested. Handlers poll this between work units."""
        return self.cancel_event.is_set()

    def check_cancelled(self) -> None:
        if self.cancel_event.is_set():
            raise JobCancelled()

    def elapsed_s(self) -> float:
        return time.monotonic() - self.started_monotonic


def _describe_error(exc: BaseException) -> str:
    from ..errors import SonoraError

    if isinstance(exc, SonoraError):
        return exc.message
    text = str(exc).strip()
    name = type(exc).__name__
    if not text:
        return name
    return f"{name}: {text}" if name not in ("RuntimeError", "ValueError", "Exception") else text


class JobEngine:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._condition = threading.Condition(self._lock)
        self._stop = threading.Event()
        self._started = False
        self._target = 0
        self._workers: dict[int, threading.Thread] = {}
        self._contexts: dict[str, JobContext] = {}
        self._watchdog: threading.Thread | None = None
        self._watchdog_stop = threading.Event()
        self._requeued: list[str] = []  # jobs workers returned to pending during the current stop()
        self._idle_wait = 0.25

    # ---- lifecycle ---------------------------------------------------------
    def resolve_workers(self) -> int:
        raw = get_setting("job_workers", None)
        if raw is None:
            raw = config.JOB_WORKERS_ENV if config.JOB_WORKERS_ENV is not None else str(config.JOB_WORKERS_DEFAULT)
        try:
            value = int(str(raw).strip())
        except (TypeError, ValueError):
            value = config.JOB_WORKERS_DEFAULT
        return max(1, min(config.JOB_WORKERS_MAX, value))

    def start(self, workers: int | None = None) -> dict[str, Any]:
        """Recover stale state and start the worker pool and watchdog."""
        with self._lock:
            if self._started:
                return self.status()
            # Reconcile jobs left behind by a previous process before any worker can claim work.
            recovery = job_service.recover_on_startup()
            if recovery["interrupted"] or recovery["cancel_confirmed"]:
                logger.warning("Job recovery on start: interrupted=%s cancel_confirmed=%s queued=%s", recovery["interrupted"], recovery["cancel_confirmed"], recovery["queued"])
            self._stop.clear()
            self._watchdog_stop.clear()
            self._contexts.clear()
            self._workers.clear()
            self._target = max(1, min(config.JOB_WORKERS_MAX, int(workers))) if workers is not None else self.resolve_workers()
            self._started = True
            for index in range(self._target):
                self._spawn_locked(index)
            self._watchdog = threading.Thread(target=self._watchdog_main, name="sonora-job-watchdog", daemon=True)
            self._watchdog.start()
            self._condition.notify_all()
        return self.status()

    def stop(self, grace_s: float | None = None) -> dict[str, Any]:
        """Stop the pool. Running handlers are asked to cancel; whatever is still running after the
        grace period is returned to `pending` so it runs again on the next start."""
        grace = float(config.JOB_SHUTDOWN_GRACE_SECONDS if grace_s is None else grace_s)
        with self._lock:
            if not self._started:
                return {"stopped": True, "requeued": [], "stragglers": []}
            self._started = False
            self._target = 0
            self._stop.set()
            self._watchdog_stop.set()
            self._requeued = []
            threads = list(self._workers.values())
            self._workers.clear()
            for ctx in list(self._contexts.values()):
                if ctx.cancel_reason is None:
                    ctx.cancel_reason = "shutdown"
                ctx.cancel_event.set()
            watchdog = self._watchdog
            self._watchdog = None
            self._condition.notify_all()
        deadline = time.monotonic() + max(0.0, grace)
        for thread in threads:
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
        if watchdog is not None:
            watchdog.join(timeout=1.0)
        stragglers: list[str] = []
        with self._lock:
            requeued: list[str] = list(self._requeued)
            self._requeued = []
            leftover = list(self._contexts.values())
        for ctx in leftover:
            ctx.finished = True  # the worker, if it wakes up later, must not write any more state
            if ctx.cancel_reason == "shutdown":
                try:
                    # A user cancel that arrived while the job was being shut down still wins.
                    if job_service.is_cancel_requested(ctx.job_id, ctx.run_token):
                        ctx.cancel_reason = "user"
                        job_service.finish_job(ctx.job_id, ctx.run_token, "cancelled", progress=ctx.percent, stage="Cancelled", log_message="Job cancelled by request.", log_level="warn")
                        continue
                    if job_service.requeue_job(ctx.job_id, ctx.run_token, stage="Interrupted by shutdown; queued to run again after restart"):
                        requeued.append(ctx.job_id)
                except Exception:  # noqa: BLE001
                    logger.exception("Could not requeue job %s during shutdown", ctx.job_id)
            else:
                # A user cancellation that never reached a cancellation point: leave it flagged; the
                # next startup finalises jobs whose cancel was requested (see recover_on_startup).
                stragglers.append(ctx.job_id)
        with self._lock:
            self._contexts.clear()
            self._requeued = []
        return {"stopped": True, "requeued": requeued, "stragglers": stragglers}

    def resize_workers(self, workers: int) -> dict[str, Any]:
        """Change the pool size at runtime and persist the preference in settings."""
        if not isinstance(workers, int) or isinstance(workers, bool) or not (1 <= workers <= config.JOB_WORKERS_MAX):
            raise BadRequest(f"workers must be an integer between 1 and {config.JOB_WORKERS_MAX}.")
        set_setting("job_workers", str(workers))
        with self._lock:
            if self._started:
                self._target = workers
                for index in range(workers):
                    if index not in self._workers or not self._workers[index].is_alive():
                        self._spawn_locked(index)
            self._condition.notify_all()
        return self.status()

    def status(self) -> dict[str, Any]:
        with self._lock:
            alive = sorted(index for index, thread in self._workers.items() if thread.is_alive())
            active = [
                {"id": ctx.job_id, "type": ctx.type, "worker": ctx.worker_id, "stage": ctx.stage, "progress": ctx.percent}
                for ctx in self._contexts.values()
            ]
            return {
                "running": self._started,
                "workers": self._target if self._started else 0,
                "worker_threads_alive": len(alive),
                "worker_slots": [i for i in range(self._target if self._started else 0)],
                "active_jobs": active,
                "max_workers": config.JOB_WORKERS_MAX,
                "stale_after_s": config.JOB_STALE_SECONDS,
                "shutdown_grace_s": config.JOB_SHUTDOWN_GRACE_SECONDS,
                "exclusive_types": list(EXCLUSIVE_TYPES),
                "log_limit": config.JOB_LOG_LIMIT,
            }

    def _spawn_locked(self, index: int) -> None:
        thread = threading.Thread(target=self._worker_main, args=(index,), name=f"sonora-job-worker-{index}", daemon=True)
        self._workers[index] = thread
        thread.start()

    # ---- public actions ----------------------------------------------------
    def enqueue(self, job_type: str, params: dict[str, Any], title: str, *, dedupe: bool = True) -> dict[str, Any]:
        job = job_service.create_job(job_type, params, title, dedupe=dedupe)
        self.notify()
        return job

    def notify(self) -> None:
        with self._condition:
            self._condition.notify_all()

    def request_cancel(self, job_id: str) -> dict[str, Any]:
        job = job_service.request_cancel(job_id)
        if job["status"] == "running":
            with self._lock:
                ctx = self._contexts.get(job_id)
                if ctx is not None and not ctx.finished:
                    if ctx.cancel_reason is None:
                        ctx.cancel_reason = "user"
                    ctx.cancel_event.set()
        return job

    # ---- worker loop -------------------------------------------------------
    def _worker_main(self, index: int) -> None:
        worker_id = f"p{os.getpid()}-w{index}"
        while not self._stop.is_set():
            with self._lock:
                if index >= self._target:
                    self._workers.pop(index, None)
                    break
            try:
                job = job_service.claim_next(worker_id, exclusive_types=EXCLUSIVE_TYPES)
            except Exception:  # noqa: BLE001 - a transient SQLite error must not kill the worker
                logger.exception("Worker %s could not claim a job", worker_id)
                self._stop.wait(0.5)
                continue
            if job is None:
                with self._condition:
                    if self._stop.is_set():
                        break
                    if index < self._target:
                        self._condition.wait(timeout=self._idle_wait)
                continue
            self._run_job(job, worker_id)

    def _run_job(self, job: dict[str, Any], worker_id: str) -> None:
        job_id = str(job["id"])
        run_token = str(job.get("run_token") or "")
        ctx = JobContext(self, job, worker_id)
        with self._lock:
            self._contexts[job_id] = ctx
            # A cancel request may have arrived after claim_next() committed but before the context was
            # registered: request_cancel() could not see the context then, so pick the flag up here.
            # Holding the engine lock across both steps means no cancel request can fall between them.
            if job_service.is_cancel_requested(job_id, run_token):
                if ctx.cancel_reason is None:
                    ctx.cancel_reason = "user"
                ctx.cancel_event.set()
        try:
            handler = HANDLERS.get(ctx.type)
            if handler is None:
                raise RuntimeError(f"No handler is registered for job type '{ctx.type}'.")
            ctx.log(f"Worker {worker_id} started the job (attempt {job.get('attempts', 1)}).")
            ctx.progress(0.0, "Starting")
            ctx.check_cancelled()
            # No cancellation check after the handler returns: handlers check cancellation at every point
            # before a side effect, so a returned result is a complete result (a late cancel is a no-op).
            result = handler(ctx)
            job_service.finish_job(job_id, run_token, "completed", result=result, log_message="Job completed.")
        except JobCancelled:
            ctx.finished = True
            if ctx.cancel_reason == "shutdown":
                if job_service.requeue_job(job_id, run_token, stage="Interrupted by shutdown; queued to run again after restart"):
                    with self._lock:
                        self._requeued.append(job_id)
            else:
                job_service.finish_job(job_id, run_token, "cancelled", progress=ctx.percent, stage="Cancelled", log_message="Job cancelled by request.", log_level="warn")
        except Exception as exc:  # noqa: BLE001 - every handler failure becomes a failed job with a message
            ctx.finished = True
            message = _describe_error(exc)
            logger.warning("Job %s (%s) failed: %s", job_id, ctx.type, message)
            try:
                job_service.finish_job(job_id, run_token, "failed", error=message, progress=ctx.percent, stage="Failed", log_message="Job failed: " + message, log_level="error")
            except Exception:  # noqa: BLE001
                logger.exception("Could not persist failure for job %s", job_id)
        finally:
            ctx.finished = True
            with self._lock:
                if self._contexts.get(job_id) is ctx:
                    self._contexts.pop(job_id, None)
            self.notify()  # an exclusive slot may have been freed; wake idle workers

    def _watchdog_main(self) -> None:
        interval = float(config.JOB_WATCHDOG_INTERVAL_SECONDS)
        while not self._watchdog_stop.wait(interval):
            try:
                with self._lock:
                    active_ids = [job_id for job_id, ctx in self._contexts.items() if not ctx.finished]
                job_service.touch_heartbeats(active_ids)
                failed = job_service.fail_stale_running(exclude=set(active_ids))
                if failed:
                    logger.warning("Marked stale running job(s) as failed: %s", ", ".join(failed))
            except Exception:  # noqa: BLE001
                logger.exception("Job watchdog iteration failed")


# --------------------------------------------------------------------------- built-in handlers
# Imported lazily inside each handler so importing the engine never pulls optional ML stacks.
def _handle_transcribe(ctx: JobContext) -> dict[str, Any]:
    from . import speech_service

    p = ctx.params
    ctx.progress(0.01, "Loading model")
    ctx.log(f"Transcribing with faster-whisper/{p['model_size']} (language: {p.get('language') or 'auto'}, beam {p.get('beam_size', 5)}).")
    result = speech_service.transcribe(
        p["asset_id"],
        model_size=p["model_size"],
        language=p.get("language"),
        beam_size=int(p.get("beam_size", 5)),
        word_timestamps=bool(p.get("word_timestamps", False)),
        progress=ctx.progress,
        should_cancel=ctx.should_cancel,
    )
    ctx.log(f"Transcribed {len(result.get('segments', []))} segment(s); detected language: {result.get('language') or 'unknown'}.")
    return result


def _handle_classify(ctx: JobContext) -> dict[str, Any]:
    from . import classification_service

    p = ctx.params
    ctx.progress(0.01, "Loading YAMNet model")
    ctx.log("Classifying with YAMNet" + (" (clip + timeline)." if p.get("timeline", True) else " (clip scores only)."))
    result = classification_service.classify_asset(
        p["asset_id"],
        top_k=int(p.get("top_k", 5)),
        timeline=bool(p.get("timeline", True)),
        window_s=float(p.get("window_s", 0.96)),
        hop_s=float(p.get("hop_s", 0.48)),
        progress=ctx.progress,
        should_cancel=ctx.should_cancel,
    )
    top = result.get("top") or []
    if top:
        ctx.log(f"Top label: {top[0]['label']} (score {top[0]['score']:.3f}; uncalibrated AudioSet score).")
    ctx.log(f"Analysed {len(result.get('timeline', []))} timeline window(s).")
    return result


def _handle_train_experiment(ctx: JobContext) -> dict[str, Any]:
    from . import ml_service

    p = ctx.params
    ctx.log(f"Training {p.get('model_type', 'logistic_regression')} on dataset {p['dataset_id']} (random_state {p.get('random_state', 42)}, n_mfcc {p.get('n_mfcc', 20)}).")
    result = ml_service.train_experiment(
        name=p["name"],
        dataset_id=p["dataset_id"],
        model_type=p.get("model_type", "logistic_regression"),
        test_size=float(p.get("test_size", 0.2)),
        validation_size=float(p.get("validation_size", 0.2)),
        random_state=int(p.get("random_state", 42)),
        n_mfcc=int(p.get("n_mfcc", 20)),
        hyperparameters=p.get("hyperparameters") or {},
        progress=ctx.progress,
        should_cancel=ctx.should_cancel,
    )
    test = (result.get("results") or {}).get("test") or {}
    accuracy = test.get("accuracy")
    if accuracy is not None:
        ctx.log(f"Experiment {result['id']} saved. Held-out test accuracy {float(accuracy) * 100:.1f}% (dataset-specific; see notes).")
    return result


def _handle_pipeline(ctx: JobContext) -> dict[str, Any]:
    from . import pipeline_service

    p = ctx.params
    ctx.log("Running pipeline" + (f" '{p.get('pipeline_id')}'" if p.get("pipeline_id") else " definition") + " on asset " + p["asset_id"] + ".")
    result = pipeline_service.run_pipeline(
        p["asset_id"],
        definition=p.get("definition"),
        pipeline_id=p.get("pipeline_id"),
        name=p.get("name"),
        progress=ctx.progress,
        log=ctx.log,
        should_cancel=ctx.should_cancel,
    )
    # Keep the stored job result bounded: the full run row (with all segments) lives in pipeline_runs.
    analysis = result.get("analysis") or {}
    segments = analysis.get("segments")
    if isinstance(segments, list) and len(segments) > 1000:
        analysis = {**analysis, "segments": segments[:1000], "segments_truncated": True, "segments_total": len(segments)}
        result = {**result, "analysis": analysis}
    if result.get("status") == "completed":
        out = result.get("output_asset") or {}
        ctx.log(f"Pipeline completed; output asset {out.get('id')} ('{out.get('name')}').")
        return result
    # The failed run is already recorded in pipeline_runs (with per-node logs); fail the job with its error.
    from ..errors import PipelineFailure

    raise PipelineFailure(str(result.get("error") or "Pipeline failed."))


def _handle_batch_analysis_impl(ctx: JobContext) -> dict[str, Any]:
    from ..errors import SonoraError
    from . import analysis_service, audio_service

    p = ctx.params
    asset_ids: list[str] = list(p["asset_ids"])
    analyses: list[str] = list(p["analyses"])
    total_steps = max(1, len(asset_ids) * len(analyses))
    done = 0
    items: list[dict[str, Any]] = []
    succeeded = 0
    partial_failures = 0
    ctx.log(f"Batch analysis of {len(asset_ids)} recording(s) with: {', '.join(analyses)}.")
    for asset_id in asset_ids:
        ctx.check_cancelled()
        ctx.progress(done / total_steps * 0.97, f"Loading {asset_id}")
        entry: dict[str, Any] = {"asset_id": asset_id, "name": None, "ok": True, "analyses": {}, "errors": {}}
        try:
            asset = audio_service.get_asset(asset_id)
            entry["name"] = asset["name"]
            entry["duration"] = asset["duration"]
            entry["sample_rate"] = asset["sample_rate"]
        except SonoraError as exc:
            entry["ok"] = False
            entry["errors"]["asset"] = exc.message
            partial_failures += 1
            done += len(analyses)
            items.append(entry)
            ctx.log(f"Asset {asset_id} skipped: {exc.message}", "warn")
            continue
        # Load the samples once per asset; each analysis function below re-reads from disk, which keeps
        # the code path identical to the synchronous endpoints and avoids holding many arrays in memory.
        for name in analyses:
            ctx.check_cancelled()
            ctx.progress(done / total_steps * 0.97, f"{entry['name']}: {name}")
            try:
                if name == "stats":
                    result = analysis_service.amplitude(asset_id)
                    intervals = (result.get("silence") or {}).get("intervals") or []
                    if len(intervals) > 200:
                        result["silence"] = {**(result.get("silence") or {}), "intervals": intervals[:200], "intervals_truncated": True, "intervals_total": len(intervals)}
                    entry["analyses"][name] = {"overall": result.get("overall"), "snr": result.get("snr"), "silence": result.get("silence")}
                elif name == "spectrum":
                    result = analysis_service.spectrum(asset_id)
                    entry["analyses"][name] = {
                        "peaks": result.get("peaks"), "n_fft": result.get("n_fft"), "window": result.get("window"),
                        "frequency_resolution_hz": result.get("frequency_resolution_hz"), "truncated": result.get("truncated"),
                        "truncated_note": result.get("truncated_note"), "unit": result.get("unit"),
                        "note": "Curve arrays are omitted in batch results; open Signal Analysis for the full spectrum.",
                    }
                elif name == "features":
                    result = analysis_service.features(asset_id)
                    entry["analyses"][name] = {
                        "spectral": result.get("spectral"), "zero_crossing_rate": result.get("zero_crossing_rate"),
                        "mfcc": result.get("mfcc"), "frames": result.get("frames"), "bins": result.get("bins"),
                        "parameters": result.get("parameters"), "units": result.get("units"),
                        "note": "Series arrays are omitted in batch results; open Signal Analysis for the full feature summary.",
                    }
                elif name == "segments":
                    result = analysis_service.segments(asset_id)
                    regions = result.get("segments") or []
                    entry["analyses"][name] = {
                        "count": result.get("count"), "segments": regions[:500],
                        "segments_truncated": len(regions) > 500, "segments_total": len(regions),
                        "threshold_dbfs": result.get("threshold_dbfs"), "min_silence_s": result.get("min_silence_s"),
                        "min_segment_s": result.get("min_segment_s"), "method": result.get("method"),
                    }
                else:  # pragma: no cover - schema validation prevents this
                    raise BadRequest(f"Unknown analysis '{name}'.")
                succeeded += 1
            except SonoraError as exc:
                entry["errors"][name] = exc.message
                partial_failures += 1
            done += 1
            ctx.log(f"{entry['name']}: {name} {'ok' if name not in entry['errors'] else 'failed - ' + entry['errors'][name]}", "info" if name not in entry["errors"] else "warn")
        if entry["errors"]:
            entry["ok"] = False
        items.append(entry)
    ctx.progress(0.99, "Writing summary")
    summary = {
        "assets": len(asset_ids),
        "analyses": analyses,
        "steps_ok": succeeded,
        "steps_failed": partial_failures,
        "assets_ok": sum(1 for item in items if item["ok"]),
        "assets_with_errors": sum(1 for item in items if not item["ok"]),
        "note": "Each recording is analysed independently. Curves and long lists are summarised in batch results; original audio is never modified.",
    }
    ctx.log(f"Batch finished: {summary['assets_ok']}/{summary['assets']} recording(s) fully analysed, {summary['steps_failed']} step failure(s).")
    return {"summary": summary, "items": items}


HANDLERS.update(
    {
        "transcribe": _handle_transcribe,
        "classify": _handle_classify,
        "train_experiment": _handle_train_experiment,
        "pipeline": _handle_pipeline,
        "batch_analysis": _handle_batch_analysis_impl,
    }
)

# Process-wide engine used by the FastAPI lifespan and the jobs router.
engine = JobEngine()
