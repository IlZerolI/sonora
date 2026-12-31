"""Pydantic request/response models for the public API."""
from __future__ import annotations

from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field

from . import config


class FilterSpec(BaseModel):
    family: Literal["fir", "iir"] = "iir"
    type: Literal["lowpass", "highpass", "bandpass", "bandstop", "notch"] = "lowpass"
    cutoff_hz: float = 1000.0
    cutoff_low_hz: float = 300.0
    cutoff_high_hz: float = 3400.0
    order: int | None = None
    q: float = 8.0
    zero_phase: bool = True
    window: str = "hamming"


class FilterResponseRequest(FilterSpec):
    n_points: int = Field(default=400, ge=32, le=2000)


class ProcessOperation(BaseModel):
    op: str
    params: dict[str, Any] = Field(default_factory=dict)


class ProcessRequest(BaseModel):
    name: str | None = None
    operations: list[ProcessOperation] = Field(min_length=1)


class NoiseReference(BaseModel):
    noise_start_s: float | None = None
    noise_end_s: float | None = None


class SpeechRequest(BaseModel):
    model_size: Literal["tiny", "base", "small"] = "tiny"
    language: str | None = None
    beam_size: int = Field(default=5, ge=1, le=10)
    word_timestamps: bool = False


class SegmentInput(BaseModel):
    id: str | None = None
    reference: str
    hypothesis: str
    condition: str | None = None
    accent: str | None = None
    duration_s: float | None = None
    reference_start_s: float | None = None
    reference_end_s: float | None = None


class BosnianEvaluationRequest(BaseModel):
    reference: str
    hypothesis: str
    normalization: Literal["standard", "none"] = "standard"
    fold_diacritics: bool = False


class BenchmarkRequest(BaseModel):
    dataset_name: str = "unspecified"
    model_name: str = "unspecified"
    normalization: Literal["standard", "none"] = "standard"
    fold_diacritics: bool = False
    segments: list[SegmentInput] = Field(min_length=1)


class PipelineNode(BaseModel):
    id: str
    type: str
    label: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)


class PipelineDefinition(BaseModel):
    nodes: list[PipelineNode] = Field(default_factory=list)
    version: int = 1


class SavePipelineRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    definition: PipelineDefinition


class RunPipelineRequest(BaseModel):
    asset_id: str
    definition: PipelineDefinition | None = None
    pipeline_id: str | None = None
    name: str | None = None


class DatasetCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    source: Literal["synthetic"] = "synthetic"
    samples_per_class: int = Field(default=24, ge=8, le=200)
    seed: int = 1337


class ExperimentRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    dataset_id: str
    model_type: Literal["logistic_regression", "random_forest", "svm_rbf"] = "logistic_regression"
    test_size: float = Field(default=0.2, gt=0, lt=0.5)
    validation_size: float = Field(default=0.2, gt=0, lt=0.5)
    random_state: int = 42
    n_mfcc: int = Field(default=20, ge=13, le=40)
    hyperparameters: dict[str, Any] = Field(default_factory=dict)


class ClassifyRequest(BaseModel):
    top_k: int = Field(default=5, ge=1, le=12)
    timeline: bool = True
    window_s: float = Field(default=0.975, gt=0.1, le=10.0)
    hop_s: float = Field(default=0.48, gt=0.05, le=10.0)


# --------------------------------------------------------------------------- background jobs
# Each job type has its own parameter model (extra keys are rejected so typos fail fast at creation).
JobType = Literal["transcribe", "classify", "train_experiment", "batch_analysis", "pipeline"]
BatchAnalysisName = Literal["stats", "spectrum", "features", "segments"]


class TranscribeJobParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_id: str = Field(min_length=3, max_length=64)
    model_size: Literal["tiny", "base", "small"] = "tiny"
    language: str | None = Field(default=None, max_length=8)
    beam_size: int = Field(default=5, ge=1, le=10)
    word_timestamps: bool = False


class ClassifyJobParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_id: str = Field(min_length=3, max_length=64)
    top_k: int = Field(default=5, ge=1, le=12)
    timeline: bool = True
    window_s: float = Field(default=0.96, gt=0.1, le=10.0)
    hop_s: float = Field(default=0.48, gt=0.05, le=10.0)


class TrainJobParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    dataset_id: str = Field(min_length=3, max_length=64)
    model_type: Literal["logistic_regression", "random_forest", "svm_rbf"] = "logistic_regression"
    test_size: float = Field(default=0.2, gt=0, lt=0.5)
    validation_size: float = Field(default=0.2, gt=0, lt=0.5)
    random_state: int = Field(default=42, ge=0, le=2_147_483_647)
    n_mfcc: int = Field(default=20, ge=13, le=40)
    hyperparameters: dict[str, Any] = Field(default_factory=dict)


class BatchAnalysisJobParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_ids: list[str] = Field(min_length=1, max_length=config.JOB_BATCH_MAX_ASSETS)
    analyses: list[BatchAnalysisName] = Field(min_length=1, max_length=4)


class PipelineJobParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_id: str = Field(min_length=3, max_length=64)
    definition: PipelineDefinition | None = None
    pipeline_id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=160)


class TranscribeJobRequest(BaseModel):
    type: Literal["transcribe"]
    params: TranscribeJobParams
    dedupe: bool = True


class ClassifyJobRequest(BaseModel):
    type: Literal["classify"]
    params: ClassifyJobParams
    dedupe: bool = True


class TrainJobRequest(BaseModel):
    type: Literal["train_experiment"]
    params: TrainJobParams
    dedupe: bool = True


class BatchAnalysisJobRequest(BaseModel):
    type: Literal["batch_analysis"]
    params: BatchAnalysisJobParams
    dedupe: bool = True


class PipelineJobRequest(BaseModel):
    type: Literal["pipeline"]
    params: PipelineJobParams
    dedupe: bool = True


JobCreateRequest = Annotated[
    Union[TranscribeJobRequest, ClassifyJobRequest, TrainJobRequest, BatchAnalysisJobRequest, PipelineJobRequest],
    Field(discriminator="type"),
]


class JobWorkersRequest(BaseModel):
    workers: int = Field(ge=1, le=config.JOB_WORKERS_MAX)
