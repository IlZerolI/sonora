"""Datasets and reproducible machine-learning experiment endpoints."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, File, Form, Query, UploadFile
from fastapi.responses import FileResponse

from ..schemas import DatasetCreateRequest, ExperimentRequest
from ..services import ml_service

router = APIRouter(prefix="/api/ml", tags=["ml"])


@router.get("/datasets")
def list_datasets() -> dict[str, Any]:
    items = ml_service.list_datasets()
    return {"items": items, "count": len(items)}


@router.post("/datasets/synthetic", status_code=201)
def create_synthetic(request: DatasetCreateRequest) -> dict[str, Any]:
    return ml_service.create_synthetic_dataset(request.name, request.description, request.samples_per_class, request.seed)


@router.post("/datasets/import", status_code=201)
async def import_dataset(
    file: UploadFile = File(...),
    name: str | None = Form(default=None),
    description: str = Form(default=""),
) -> dict[str, Any]:
    return await ml_service.import_dataset_zip(file, name=name, description=description)


@router.get("/datasets/{dataset_id}")
def get_dataset(dataset_id: str) -> dict[str, Any]:
    return ml_service.get_dataset(dataset_id, include_manifest=True)


@router.delete("/datasets/{dataset_id}")
def delete_dataset(dataset_id: str) -> dict[str, Any]:
    """Delete a dataset folder and record. Refused with 409 while experiments or an active training job use it."""
    return ml_service.delete_dataset(dataset_id)


@router.get("/experiments")
def list_experiments(dataset_id: str | None = None, limit: int = Query(default=100, ge=1, le=500)) -> dict[str, Any]:
    items = ml_service.list_experiments(dataset_id=dataset_id, limit=limit)
    return {"items": items, "count": len(items)}


@router.post("/experiments", status_code=201)
def train(request: ExperimentRequest) -> dict[str, Any]:
    return ml_service.train_experiment(
        name=request.name, dataset_id=request.dataset_id, model_type=request.model_type,
        test_size=request.test_size, validation_size=request.validation_size, random_state=request.random_state,
        n_mfcc=request.n_mfcc, hyperparameters=request.hyperparameters,
    )


@router.get("/experiments/{experiment_id}")
def get_experiment(experiment_id: str) -> dict[str, Any]:
    return ml_service.get_experiment(experiment_id)


@router.delete("/experiments/{experiment_id}")
def delete_experiment(experiment_id: str) -> dict[str, Any]:
    """Delete an experiment record and its exported model artifact folder."""
    return ml_service.delete_experiment(experiment_id)


@router.post("/experiments/{experiment_id}/reproduce", status_code=201)
def reproduce(experiment_id: str) -> dict[str, Any]:
    return ml_service.reproduce_experiment(experiment_id)


@router.get("/experiments/{experiment_id}/artifact")
def artifact(experiment_id: str) -> FileResponse:
    path = ml_service.experiment_artifact_path(experiment_id)
    return FileResponse(path, media_type="application/octet-stream", filename=f"sonora-{experiment_id}-model.joblib")


@router.post("/experiments/{experiment_id}/predict/{asset_id}")
def predict(experiment_id: str, asset_id: str) -> dict[str, Any]:
    return ml_service.predict_with_experiment(experiment_id, asset_id)
