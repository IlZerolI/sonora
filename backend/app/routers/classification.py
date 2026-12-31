"""Sound classification endpoints backed by YAMNet ONNX."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ..schemas import ClassifyRequest
from ..services import classification_service

router = APIRouter(prefix="/api/classification", tags=["classification"])


@router.get("/status")
def status() -> dict[str, Any]:
    return classification_service.model_status()


@router.post("/models/install")
def install() -> dict[str, Any]:
    return classification_service.install_model()


@router.delete("/models")
def uninstall() -> dict[str, Any]:
    """Remove the downloaded YAMNet model files from data/models/yamnet."""
    return classification_service.uninstall_model()


@router.post("/classify/{asset_id}")
def classify(asset_id: str, request: ClassifyRequest | None = None) -> dict[str, Any]:
    req = request or ClassifyRequest()
    return classification_service.classify_asset(asset_id, top_k=req.top_k, timeline=req.timeline, window_s=req.window_s, hop_s=req.hop_s)


@router.get("/runs")
def list_runs(asset_id: str | None = None, limit: int = 20) -> dict[str, Any]:
    items = classification_service.list_runs(asset_id=asset_id, limit=limit)
    return {"items": items, "count": len(items)}
