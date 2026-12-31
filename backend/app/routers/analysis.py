"""Analysis endpoints: amplitude statistics, spectrum, spectrogram, features and segments."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query

from ..schemas import FilterResponseRequest
from ..services import analysis_service

router = APIRouter(prefix="/api/audio", tags=["analysis"])


@router.post("/{asset_id}/filter-response")
def filter_response(asset_id: str, request: FilterResponseRequest) -> dict[str, Any]:
    spec = request.model_dump(exclude={"n_points"})
    return analysis_service.filter_response(asset_id, spec, n_points=request.n_points)


@router.get("/{asset_id}/stats")
def get_stats(
    asset_id: str,
    noise_start_s: float | None = Query(default=None, ge=0),
    noise_end_s: float | None = Query(default=None, ge=0),
) -> dict[str, Any]:
    return analysis_service.amplitude(asset_id, noise_start_s=noise_start_s, noise_end_s=noise_end_s)


@router.get("/{asset_id}/spectrum")
def get_spectrum(
    asset_id: str,
    n_fft: int | None = Query(default=None),
    window: str = Query(default="hann"),
    log_freq: bool = Query(default=False),
    points: int = Query(default=1200, ge=64, le=4000),
) -> dict[str, Any]:
    return analysis_service.spectrum(asset_id, n_fft=n_fft, window=window, log_freq=log_freq, points=points)


@router.get("/{asset_id}/spectrogram")
def get_spectrogram(
    asset_id: str,
    n_fft: int = Query(default=2048, ge=32, le=32768),
    hop_length: int = Query(default=512, ge=1, le=16384),
    window: str = Query(default="hann"),
    scale: str = Query(default="mel"),
    representation: str = Query(default="db"),
    n_mels: int = Query(default=96, ge=8, le=256),
    fmin: float = Query(default=0.0, ge=0),
    fmax: float | None = Query(default=None, ge=0),
    width: int = Query(default=1000, ge=16, le=4000),
    height: int = Query(default=320, ge=16, le=2000),
    dynamic_range_db: float = Query(default=80.0, ge=10, le=160),
) -> dict[str, Any]:
    return analysis_service.spectrogram(
        asset_id, n_fft=n_fft, hop_length=hop_length, window=window, scale=scale, representation=representation,
        n_mels=n_mels, fmin=fmin, fmax=fmax, width=width, height=height, dynamic_range_db=dynamic_range_db,
    )


@router.get("/{asset_id}/features")
def get_features(
    asset_id: str,
    n_fft: int = Query(default=2048, ge=256, le=16384),
    hop_length: int = Query(default=512, ge=32, le=16384),
    window: str = Query(default="hann"),
    n_mels: int = Query(default=64, ge=8, le=256),
    n_mfcc: int = Query(default=20, ge=8, le=64),
) -> dict[str, Any]:
    return analysis_service.features(asset_id, n_fft=n_fft, hop_length=hop_length, window=window, n_mels=n_mels, n_mfcc=n_mfcc)


@router.get("/{asset_id}/segments")
def get_segments(
    asset_id: str,
    threshold_dbfs: float = Query(default=-40.0, ge=-100, le=0),
    min_silence_s: float = Query(default=0.2, ge=0, le=10),
    min_segment_s: float = Query(default=0.1, ge=0, le=10),
) -> dict[str, Any]:
    return analysis_service.segments(asset_id, threshold_db=threshold_dbfs, min_silence_s=min_silence_s, min_segment_s=min_segment_s)
