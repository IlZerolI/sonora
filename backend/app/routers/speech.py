"""Speech Lab endpoints backed by optional faster-whisper models."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ..schemas import SpeechRequest
from ..services import speech_service

router = APIRouter(prefix="/api/speech", tags=["speech"])


@router.get("/status")
def status() -> dict[str, Any]:
    return speech_service.model_status()


@router.post("/models/{size}/install")
def install(size: str) -> dict[str, Any]:
    return speech_service.install_model(size)


@router.delete("/models/{size}")
def uninstall(size: str) -> dict[str, Any]:
    """Remove a downloaded Whisper model folder from data/models/whisper."""
    return speech_service.uninstall_model(size)


@router.post("/transcribe/{asset_id}")
def transcribe(asset_id: str, request: SpeechRequest | None = None) -> dict[str, Any]:
    req = request or SpeechRequest()
    return speech_service.transcribe(asset_id, model_size=req.model_size, language=req.language, beam_size=req.beam_size, word_timestamps=req.word_timestamps)


@router.get("/runs")
def list_runs(asset_id: str | None = None, limit: int = 30) -> dict[str, Any]:
    items = speech_service.list_runs(asset_id=asset_id, limit=limit)
    for item in items:
        item.pop("segments", None)
    return {"items": items, "count": len(items)}


@router.get("/runs/{run_id}")
def get_run(run_id: str) -> dict[str, Any]:
    return speech_service.get_run(run_id)
