"""Background job endpoints: create, list, inspect, progress (polling + SSE), cancel, logs, delete."""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any, AsyncIterator

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from ..errors import BadRequest, JobConflict, NotFound
from ..schemas import (
    BatchAnalysisJobRequest,
    ClassifyJobRequest,
    JobCreateRequest,
    JobWorkersRequest,
    PipelineJobRequest,
    TrainJobRequest,
    TranscribeJobRequest,
)
from ..services import audio_service, job_engine, job_service, ml_service, pipeline_service, speech_service

router = APIRouter(prefix="/api/jobs", tags=["jobs"])

_SSE_HEADERS = {"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"}
_JOB_STREAM_MAX_SECONDS = 3600.0
_GLOBAL_STREAM_MAX_SECONDS = 3600.0


# Each stored job type maps to the request model its parameters were validated with at creation.
_RETRY_REQUEST_MODELS: dict[str, type[Any]] = {
    "transcribe": TranscribeJobRequest,
    "classify": ClassifyJobRequest,
    "train_experiment": TrainJobRequest,
    "batch_analysis": BatchAnalysisJobRequest,
    "pipeline": PipelineJobRequest,
}


# --------------------------------------------------------------------------- request helpers
def _retry_request(job: dict[str, Any]) -> Any:
    """Rebuild the original job request from a stored job so a retry goes through the same validation."""
    model = _RETRY_REQUEST_MODELS.get(str(job.get("type")))
    if model is None:
        raise BadRequest("Job '" + str(job.get("id")) + "' has unsupported type '" + str(job.get("type")) + "' and cannot be retried.")
    try:
        return model(type=job["type"], params=job.get("params") or {})
    except ValidationError as exc:
        first = exc.errors()[0] if exc.errors() else {"msg": "invalid parameters"}
        raise BadRequest("Stored parameters for job '" + str(job.get("id")) + "' are no longer valid: " + str(first.get("msg", "invalid parameters"))) from exc


def _prepare(request: Any) -> tuple[str, dict[str, Any], str]:
    """Validate a job request against existing services and return (type, params, title)."""
    if isinstance(request, TranscribeJobRequest):
        p = request.params
        language = p.language
        if language in ("", "auto"):
            language = None
        elif language is not None and language not in speech_service.SUPPORTED_LANGUAGES and not (len(language) == 2 and language.isalpha()):
            raise BadRequest("language must be a 2-letter ISO code such as bs, hr, sr or en (or auto).")
        asset = audio_service.get_asset(p.asset_id)
        params = {"asset_id": p.asset_id, "model_size": p.model_size, "language": language, "beam_size": p.beam_size, "word_timestamps": p.word_timestamps}
        return "transcribe", params, f"Transcribe '{asset['name']}' ({p.model_size})"
    if isinstance(request, ClassifyJobRequest):
        p = request.params
        asset = audio_service.get_asset(p.asset_id)
        params = {"asset_id": p.asset_id, "top_k": p.top_k, "timeline": p.timeline, "window_s": p.window_s, "hop_s": p.hop_s}
        return "classify", params, f"Classify '{asset['name']}'"
    if isinstance(request, TrainJobRequest):
        p = request.params
        params = {
            "name": p.name.strip(), "dataset_id": p.dataset_id, "model_type": p.model_type, "test_size": p.test_size,
            "validation_size": p.validation_size, "random_state": p.random_state, "n_mfcc": p.n_mfcc, "hyperparameters": p.hyperparameters,
        }
        if not params["name"]:
            raise BadRequest("Experiment name cannot be blank.")
        ml_service.get_dataset(p.dataset_id)
        return "train_experiment", params, f"Train '{params['name']}' ({p.model_type})"
    if isinstance(request, BatchAnalysisJobRequest):
        p = request.params
        asset_ids = list(dict.fromkeys(p.asset_ids))
        analyses = list(dict.fromkeys(p.analyses))
        for asset_id in asset_ids:
            audio_service.get_asset(asset_id)  # 404 names the missing asset before anything is queued
        params = {"asset_ids": asset_ids, "analyses": analyses}
        label = "recording" if len(asset_ids) == 1 else "recordings"
        return "batch_analysis", params, f"Batch analysis: {len(asset_ids)} {label} ({', '.join(analyses)})"
    if isinstance(request, PipelineJobRequest):
        p = request.params
        asset = audio_service.get_asset(p.asset_id)
        definition = p.definition.model_dump() if p.definition is not None else None
        label = (p.name or "").strip() or "Ad-hoc pipeline"
        if definition is None:
            if not p.pipeline_id:
                raise BadRequest("Provide a pipeline definition or a pipeline_id.")
            saved = pipeline_service.get_pipeline(p.pipeline_id)
            label = saved["name"]
        if definition is not None:
            nodes = definition.get("nodes") or []
            if not nodes:
                raise BadRequest("A pipeline job needs at least one node in its definition.")
            for node in nodes:
                if str(node.get("type") or "").lower() not in pipeline_service.NODE_TYPES:
                    raise BadRequest(f"Unknown pipeline node type '{node.get('type')}'. Supported: {', '.join(sorted(pipeline_service.NODE_TYPES))}.")
        params = {"asset_id": p.asset_id, "definition": definition, "pipeline_id": p.pipeline_id, "name": (p.name or "").strip() or None}
        return "pipeline", params, f"Pipeline '{label}' on '{asset['name']}'"
    raise BadRequest("Unsupported job type.")


def _sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


# --------------------------------------------------------------------------- CRUD
@router.get("")
def list_jobs(
    status: str | None = Query(default=None, description="pending, running, completed, failed, cancelled or active"),
    type: str | None = Query(default=None, description="Job type filter"),
    q: str | None = Query(default=None, max_length=200, description="Free-text search in title, id, type, stage and error (case-insensitive)"),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    return job_service.list_jobs(status=status, type=type, limit=limit, offset=offset, q=q)


@router.post("", status_code=201)
def create_job(request: JobCreateRequest) -> dict[str, Any]:
    job_type, params, title = _prepare(request)
    return job_engine.engine.enqueue(job_type, params, title, dedupe=bool(request.dedupe))


@router.get("/stats")
def job_stats() -> dict[str, Any]:
    return {"counts": job_service.counts(), "engine": job_engine.engine.status()}


@router.put("/workers")
def set_workers(request: JobWorkersRequest) -> dict[str, Any]:
    status = job_engine.engine.resize_workers(request.workers)
    return {"engine": status, "counts": job_service.counts()}


@router.delete("/finished")
def delete_finished_jobs() -> dict[str, Any]:
    return job_service.delete_finished()


@router.get("/events")
async def global_events(request: Request) -> StreamingResponse:
    """Server-Sent Events stream of queue counts and active job summaries."""
    return StreamingResponse(_global_event_stream(), media_type="text/event-stream", headers=_SSE_HEADERS)


async def _global_event_stream() -> AsyncIterator[str]:
    started = time.monotonic()
    last_signature: str | None = None
    last_ping = started
    try:
        while True:
            counts = await asyncio.to_thread(job_service.counts)
            engine = job_engine.engine.status()
            payload = {
                "counts": counts,
                "workers": engine["workers"],
                "active": [{"id": item["id"], "type": item["type"], "stage": item["stage"], "progress": item["progress"]} for item in engine["active_jobs"]],
            }
            signature = json.dumps(payload, sort_keys=True)
            if signature != last_signature:
                last_signature = signature
                yield _sse("update", payload)
            now = time.monotonic()
            if now - last_ping >= 15.0:
                last_ping = now
                yield ": keep-alive\n\n"
            if now - started >= _GLOBAL_STREAM_MAX_SECONDS:
                break
            await asyncio.sleep(0.75)
    except asyncio.CancelledError:  # client disconnected
        return


# --------------------------------------------------------------------------- per-job actions
@router.get("/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    return job_service.get_job(job_id)


@router.get("/{job_id}/progress")
def job_progress(job_id: str) -> dict[str, Any]:
    return job_service.progress_snapshot(job_id)


@router.get("/{job_id}/logs")
def job_logs(
    job_id: str,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=500, ge=1, le=2000),
    after_id: int | None = Query(default=None, ge=0),
) -> dict[str, Any]:
    return job_service.get_logs(job_id, offset=offset, limit=limit, after_id=after_id)


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str) -> dict[str, Any]:
    return job_engine.engine.request_cancel(job_id)


@router.post("/{job_id}/retry", status_code=201)
def retry_job(job_id: str) -> dict[str, Any]:
    """Queue a fresh copy of a finished job from its stored type and parameters."""
    job = job_service.get_job(job_id)
    if job["status"] not in job_service.TERMINAL_STATUSES:
        raise JobConflict(
            "Job '" + job_id + "' is still " + str(job["status"]) + ". Only finished jobs can be retried; wait for it to finish or cancel it first."
        )
    try:
        request = _retry_request(job)
        job_type, params, title = _prepare(request)
    except NotFound as exc:
        # The job's inputs (recording, dataset or saved pipeline) were deleted after it ran.
        raise NotFound("Cannot retry job '" + job_id + "': " + exc.message) from exc
    return job_engine.engine.enqueue(job_type, params, title, dedupe=True)


@router.delete("/{job_id}")
def delete_job(job_id: str) -> dict[str, Any]:
    return job_service.delete_job(job_id)


@router.get("/{job_id}/events")
async def job_events(job_id: str, request: Request) -> StreamingResponse:
    """Server-Sent Events stream of one job's progress. Ends after an `end` event."""
    job_service.progress_snapshot(job_id)  # 404 before the stream starts
    return StreamingResponse(_job_event_stream(job_id), media_type="text/event-stream", headers=_SSE_HEADERS)


async def _job_event_stream(job_id: str) -> AsyncIterator[str]:
    started = time.monotonic()
    last_signature: str | None = None
    last_ping = started
    try:
        while True:
            try:
                snapshot = await asyncio.to_thread(job_service.progress_snapshot, job_id)
            except NotFound:
                yield _sse("error", {"detail": "The job was deleted."})
                break
            signature = json.dumps(snapshot, sort_keys=True)
            if signature != last_signature:
                last_signature = signature
                yield _sse("progress", snapshot)
            if snapshot["status"] in job_service.TERMINAL_STATUSES:
                yield _sse("end", snapshot)
                break
            now = time.monotonic()
            if now - last_ping >= 15.0:
                last_ping = now
                yield ": keep-alive\n\n"
            if now - started >= _JOB_STREAM_MAX_SECONDS:
                break
            await asyncio.sleep(0.35)
    except asyncio.CancelledError:  # client disconnected
        return
