"""Audio asset import, metadata, streaming, waveform and processing endpoints."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Query, UploadFile
from fastapi.responses import FileResponse

from .. import config
from ..schemas import ProcessRequest
from ..services import analysis_service, audio_service, processing_service

router = APIRouter(prefix="/api/audio", tags=["audio"])


@router.get("")
def list_audio(kind: str | None = Query(default=None), limit: int = Query(default=200, ge=1, le=1000)) -> dict[str, Any]:
    assets = audio_service.list_assets(kind=kind, limit=limit)
    return {"items": assets, "count": len(assets)}


@router.post("", status_code=201)
async def upload_audio(file: UploadFile = File(...)) -> dict[str, Any]:
    asset = await audio_service.import_upload(file)
    return asset


@router.get("/{asset_id}")
def get_audio(asset_id: str, include_stats: bool = Query(default=True)) -> dict[str, Any]:
    return audio_service.asset_detail(asset_id, include_stats=include_stats)


@router.get("/{asset_id}/file")
def get_audio_file(asset_id: str, download: bool = Query(default=False)) -> FileResponse:
    asset = audio_service.get_asset(asset_id)
    path = audio_service.get_asset_path(asset_id)
    media_type = asset.get("media_type") or "application/octet-stream"
    if download:
        suffix = Path(path).suffix or ".wav"
        return FileResponse(path, media_type=media_type, filename=f"{asset['name']}{suffix}")
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "private, max-age=3600"})


@router.delete("/{asset_id}")
def delete_audio(asset_id: str) -> dict[str, Any]:
    """Permanently delete a recording, every derived version of it and the transcripts/classification runs attached to them."""
    return audio_service.delete_asset(asset_id)


@router.get("/{asset_id}/waveform")
def get_waveform(asset_id: str, buckets: int = Query(default=1600, ge=32, le=8000)) -> dict[str, Any]:
    return analysis_service.waveform(asset_id, buckets=buckets)


@router.post("/{asset_id}/process")
def process_audio(asset_id: str, request: ProcessRequest) -> dict[str, Any]:
    operations = [{"op": item.op, "params": item.params} for item in request.operations]
    return processing_service.process_asset(asset_id, operations, name=request.name)


@router.get("/{asset_id}/download-info")
def download_info(asset_id: str) -> dict[str, Any]:
    asset = audio_service.get_asset(asset_id)
    return {"download_url": asset["download_url"], "media_type": asset.get("media_type"), "note": "Original files are served unchanged; processed files are new 24-bit PCM WAV assets."}


_ = config
