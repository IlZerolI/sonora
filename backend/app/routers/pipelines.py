"""Saved processing pipelines, execution and run history."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query

from ..schemas import RunPipelineRequest, SavePipelineRequest
from ..services import pipeline_service

router = APIRouter(prefix="/api/pipelines", tags=["pipelines"])


@router.get("")
def list_pipelines() -> dict[str, Any]:
    items = pipeline_service.list_pipelines()
    return {"items": items, "count": len(items)}


@router.post("", status_code=201)
def create_pipeline(request: SavePipelineRequest) -> dict[str, Any]:
    return pipeline_service.save_pipeline(request.name, request.description, request.definition.model_dump())


@router.get("/runs")
def list_runs(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    items = pipeline_service.list_runs(limit=limit)
    return {"items": items, "count": len(items)}


@router.post("/run")
def run_pipeline(request: RunPipelineRequest) -> dict[str, Any]:
    return pipeline_service.run_pipeline(
        request.asset_id,
        definition=request.definition.model_dump() if request.definition is not None else None,
        pipeline_id=request.pipeline_id,
        name=request.name,
    )


@router.get("/{pipeline_id}")
def get_pipeline(pipeline_id: str) -> dict[str, Any]:
    return pipeline_service.get_pipeline(pipeline_id)


@router.put("/{pipeline_id}")
def update_pipeline(pipeline_id: str, request: SavePipelineRequest) -> dict[str, Any]:
    return pipeline_service.save_pipeline(request.name, request.description, request.definition.model_dump(), pipeline_id=pipeline_id)


@router.delete("/{pipeline_id}")
def delete_pipeline(pipeline_id: str) -> dict[str, Any]:
    return pipeline_service.delete_pipeline(pipeline_id)
